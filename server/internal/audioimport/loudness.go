package audioimport

import (
	"math"
	"sync"
)

const (
	// LoudnessTargetLUFS is the integrated loudness target for project SFX
	// (console/PC/TV guidance: -24 LUFS ±2).
	LoudnessTargetLUFS = -24.0
	// LoudnessToleranceLU is the allowed deviation around LoudnessTargetLUFS.
	LoudnessToleranceLU = 2.0
	// MaxTruePeakDBTP is the true-peak ceiling for every project SFX asset.
	MaxTruePeakDBTP = -1.0
	// LoudnessMethod names the measurement implementation recorded in manifest
	// entries. The algorithm is BS.1770-inspired (K-weighting + 400ms/100ms
	// gating) with a short-clip fallback and 4x oversampled sinc true peak; it
	// is a pure-Go approximation, not a certified reference meter.
	LoudnessMethod = "bs1770-style-k-weighting-400ms-gating-4x-sinc-true-peak"
)

// True-peak internal ceiling margin (dB) so 16-bit quantization overshoot can
// never push the encoded file above the declared ceiling.
const truePeakQuantizeMarginDB = 0.05

// LoudnessReport is the measured loudness and true peak of a clip.
type LoudnessReport struct {
	IntegratedLUFS float64 `json:"integratedLufs"`
	TruePeakDB     float64 `json:"truePeakDb"`
	ShortClip      bool    `json:"shortClip,omitempty"`
	Method         string  `json:"method"`
}

// CompliantWithTarget reports whether the report satisfies the project
// loudness policy (integrated -24±2 LUFS and true peak <= -1 dBTP).
func (r LoudnessReport) CompliantWithTarget() bool {
	if r.TruePeakDB > MaxTruePeakDBTP+1e-6 {
		return false
	}
	return r.IntegratedLUFS >= LoudnessTargetLUFS-LoudnessToleranceLU &&
		r.IntegratedLUFS <= LoudnessTargetLUFS+LoudnessToleranceLU
}

// LoudnessNormalization records the outcome of NormalizeLoudness.
type LoudnessNormalization struct {
	Before            LoudnessReport
	After             LoudnessReport
	GainDB            float64
	LimitedByTruePeak bool
}

type biquadCoeffs struct {
	b0, b1, b2 float64
	a1, a2     float64
}

func (f biquadCoeffs) process(x []float64) []float64 {
	y := make([]float64, len(x))
	var x1, x2, y1, y2 float64
	for i, x0 := range x {
		y0 := f.b0*x0 + f.b1*x1 + f.b2*x2 - f.a1*y1 - f.a2*y2
		x2, x1 = x1, x0
		y2, y1 = y1, y0
		y[i] = y0
	}
	return y
}

// kWeightFilters derives the two BS.1770 K-weighting stages (high shelf +
// high-pass) for an arbitrary sample rate via bilinear transform (same
// parameterization used by libebur128).
func kWeightFilters(sr int) (shelf, highpass biquadCoeffs) {
	fs := float64(sr)
	f0 := 1681.974450955533
	g := 3.999843853973347
	q := 0.7071752369554196
	k := math.Tan(math.Pi * f0 / fs)
	vh := math.Pow(10, g/20)
	vb := math.Pow(vh, 0.4996667741545416)
	a0 := 1 + k/q + k*k
	shelf = biquadCoeffs{
		b0: (vh + vb*k/q + k*k) / a0,
		b1: 2 * (k*k - vh) / a0,
		b2: (vh - vb*k/q + k*k) / a0,
		a1: 2 * (k*k - 1) / a0,
		a2: (1 - k/q + k*k) / a0,
	}

	f0 = 38.13547087602444
	q = 0.5003270373238773
	k = math.Tan(math.Pi * f0 / fs)
	a0 = 1 + k/q + k*k
	highpass = biquadCoeffs{
		b0: 1 / a0,
		b1: -2 / a0,
		b2: 1 / a0,
		a1: 2 * (k*k - 1) / a0,
		a2: (1 - k/q + k*k) / a0,
	}
	return shelf, highpass
}

// MeasureLoudness measures integrated loudness (BS.1770-style K-weighting with
// 400ms/100ms blocks, absolute -70 LUFS gate and relative -10 LU gate) and a
// 4x oversampled windowed-sinc true peak. For clips shorter than one 400ms
// block the whole clip is treated as one block (honest short-clip
// approximation; recorded in LoudnessReport.ShortClip).
func MeasureLoudness(clip *Clip) LoudnessReport {
	report := LoudnessReport{IntegratedLUFS: -120, TruePeakDB: -120, Method: LoudnessMethod}
	if clip == nil || clip.SampleRate <= 0 || len(clip.Samples) == 0 {
		return report
	}
	sr := clip.SampleRate
	raw := make([]float64, len(clip.Samples))
	for i, s := range clip.Samples {
		raw[i] = float64(s)
	}
	shelf, hp := kWeightFilters(sr)
	filtered := hp.process(shelf.process(raw))

	blockSize := int(math.Round(0.4 * float64(sr)))
	if blockSize < 1 {
		blockSize = 1
	}
	step := int(math.Round(0.1 * float64(sr)))
	if step < 1 {
		step = 1
	}
	var blockMS []float64
	if len(filtered) < blockSize {
		report.ShortClip = true
		blockMS = append(blockMS, meanSquare(filtered[0:len(filtered)]))
	} else {
		for start := 0; start+blockSize <= len(filtered); start += step {
			blockMS = append(blockMS, meanSquare(filtered[start:start+blockSize]))
		}
	}

	const absGateLUFS = -70.0
	var absSum, absCount float64
	for _, ms := range blockMS {
		l := loudnessFromMeanSquare(ms)
		if l > absGateLUFS {
			absSum += ms
			absCount++
		}
	}
	if absCount > 0 {
		relGate := loudnessFromMeanSquare(absSum/absCount) - 10.0
		var relSum, relCount float64
		for _, ms := range blockMS {
			l := loudnessFromMeanSquare(ms)
			if l > absGateLUFS && l > relGate {
				relSum += ms
				relCount++
			}
		}
		if relCount > 0 {
			report.IntegratedLUFS = round4(loudnessFromMeanSquare(relSum / relCount))
		}
	}
	report.TruePeakDB = round4(linearToDB(truePeak(clip.Samples)))
	return report
}

func meanSquare(x []float64) float64 {
	if len(x) == 0 {
		return 0
	}
	var sum float64
	for _, v := range x {
		sum += v * v
	}
	return sum / float64(len(x))
}

func loudnessFromMeanSquare(ms float64) float64 {
	if ms <= 0 {
		return -120
	}
	return -0.691 + 10*math.Log10(ms)
}

func linearToDB(v float64) float64 {
	if v <= 1e-12 {
		return -120
	}
	return 20 * math.Log10(v)
}

// NormalizeLoudness scales clip in place to targetLUFS and caps the true peak
// at maxTruePeakDB. A small internal margin is kept below the ceiling so the
// 16-bit PCM encoding cannot overshoot it. targetLUFS <= -100 is treated as
// "only apply the true-peak ceiling".
func NormalizeLoudness(clip *Clip, targetLUFS, maxTruePeakDB float64) LoudnessNormalization {
	res := LoudnessNormalization{
		Before: MeasureLoudness(clip),
	}
	if clip == nil || len(clip.Samples) == 0 {
		return res
	}
	if maxTruePeakDB == 0 {
		maxTruePeakDB = MaxTruePeakDBTP
	}
	ceiling := maxTruePeakDB - truePeakQuantizeMarginDB
	totalGainDB := 0.0
	if targetLUFS > -100 && targetLUFS != 0 && res.Before.IntegratedLUFS > -119 {
		for iter := 0; iter < 3; iter++ {
			cur := MeasureLoudness(clip)
			if cur.IntegratedLUFS <= -119 {
				break
			}
			diff := targetLUFS - cur.IntegratedLUFS
			if math.Abs(diff) <= 0.02 {
				break
			}
			applyGain(clip, math.Pow(10, diff/20))
			totalGainDB += diff
			if iter == 0 {
				// Linear gain is exact outside gate crossings; one pass is
				// usually enough, the second guards absolute-gate changes.
				cur = MeasureLoudness(clip)
				if math.Abs(targetLUFS-cur.IntegratedLUFS) <= 0.05 {
					break
				}
			}
		}
	}
	cur := MeasureLoudness(clip)
	if cur.TruePeakDB > ceiling {
		diff := ceiling - cur.TruePeakDB
		applyGain(clip, math.Pow(10, diff/20))
		totalGainDB += diff
		res.LimitedByTruePeak = true
	}
	res.GainDB = round4(totalGainDB)
	res.After = MeasureLoudness(clip)
	return res
}

var (
	tpKernelOnce sync.Once
	tpKernels    [4][]float64
)

const (
	tpHalfTaps = 4
	tpPhases   = 4
)

func initTruePeakKernels() {
	tpKernelOnce.Do(func() {
		for p := 0; p < tpPhases; p++ {
			f := float64(p) / float64(tpPhases)
			k := make([]float64, 0, 2*tpHalfTaps)
			var sum float64
			for m := -tpHalfTaps + 1; m <= tpHalfTaps; m++ {
				t := float64(m) - f
				var w float64
				if math.Abs(t) < float64(tpHalfTaps) {
					w = 0.5 + 0.5*math.Cos(math.Pi*t/float64(tpHalfTaps))
				}
				v := sinc(t) * w
				k = append(k, v)
				sum += v
			}
			if math.Abs(sum) > 1e-12 {
				for i := range k {
					k[i] /= sum
				}
			}
			tpKernels[p] = k
		}
	})
}

func sinc(v float64) float64 {
	if math.Abs(v) < 1e-12 {
		return 1
	}
	p := math.Pi * v
	return math.Sin(p) / p
}

// truePeak estimates the inter-sample peak using 4x windowed-sinc
// interpolation (8-tap kernel, zero-padded outside the clip).
func truePeak(samples []float32) float64 {
	if len(samples) == 0 {
		return 0
	}
	initTruePeakKernels()
	peak := 0.0
	for _, s := range samples {
		if a := math.Abs(float64(s)); a > peak {
			peak = a
		}
	}
	n := len(samples)
	at := func(idx int) float64 {
		if idx < 0 || idx >= n {
			return 0
		}
		return float64(samples[idx])
	}
	for i := 0; i < n-1; i++ {
		for p := 1; p < tpPhases; p++ {
			k := tpKernels[p]
			var acc float64
			for m := -tpHalfTaps + 1; m <= tpHalfTaps; m++ {
				// Kernel index corresponds to m = -tpHalfTaps+1 ... tpHalfTaps.
				acc += at(i+m) * k[m+tpHalfTaps-1]
			}
			if a := math.Abs(acc); a > peak {
				peak = a
			}
		}
	}
	return peak
}

// LoudnessSummary aggregates manifest loudness fields for verify reporting.
type LoudnessSummary struct {
	Measured       int
	MinLUFS        float64
	MaxLUFS        float64
	MaxTruePeakDB  float64
	AllTargetMet   bool
	AllTruePeakMet bool
}

// SummarizeManifestLoudness aggregates recorded loudness fields in a manifest.
func SummarizeManifestLoudness(m *Manifest) LoudnessSummary {
	sum := LoudnessSummary{
		MinLUFS:        120,
		MaxLUFS:        -120,
		MaxTruePeakDB:  -120,
		AllTargetMet:   true,
		AllTruePeakMet: true,
	}
	if m == nil {
		return sum
	}
	for _, e := range m.Slots {
		f := e.Asset.Format
		if f.LoudnessMethod == "" {
			continue
		}
		sum.Measured++
		if f.IntegratedLUFS < sum.MinLUFS {
			sum.MinLUFS = f.IntegratedLUFS
		}
		if f.IntegratedLUFS > sum.MaxLUFS {
			sum.MaxLUFS = f.IntegratedLUFS
		}
		if f.TruePeakDB > sum.MaxTruePeakDB {
			sum.MaxTruePeakDB = f.TruePeakDB
		}
		if f.IntegratedLUFS < LoudnessTargetLUFS-LoudnessToleranceLU || f.IntegratedLUFS > LoudnessTargetLUFS+LoudnessToleranceLU {
			sum.AllTargetMet = false
		}
		if f.TruePeakDB > MaxTruePeakDBTP+1e-6 {
			sum.AllTruePeakMet = false
		}
	}
	if sum.Measured == 0 {
		sum.MinLUFS, sum.MaxLUFS = 0, 0
	}
	return sum
}

// TruePeakDB returns the 4x oversampled true peak of a clip in dBTP.
func TruePeakDB(clip *Clip) float64 {
	if clip == nil {
		return -120
	}
	return round4(linearToDB(truePeak(clip.Samples)))
}
