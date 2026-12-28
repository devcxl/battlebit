package audioimport

import (
	"fmt"
	"math"
	"strings"
)

// EQBand is a single biquad EQ band.
type EQBand struct {
	Type      string  `json:"type"` // peak, lowshelf, highshelf, highpass, lowpass
	Frequency float64 `json:"frequency"`
	GainDB    float64 `json:"gainDb"`
	Q         float64 `json:"q"`
}

// ProcessConfig controls the converted-original audio processing pipeline.
// Zero values disable a stage. The order of operations is fixed:
// trim -> trim_tail -> pitch_shift -> eq -> normalize -> fade -> resample.
type ProcessConfig struct {
	TrimStartSeconds   float64  `json:"trimStartSeconds"`
	TrimEndSeconds     float64  `json:"trimEndSeconds"`
	TailThresholdDB    float64  `json:"tailThresholdDb"`
	TailPaddingMs      float64  `json:"tailPaddingMs"`
	PitchSemitones     float64  `json:"pitchSemitones"`
	EQ                 []EQBand `json:"eq"`
	NormalizePeakDB    float64  `json:"normalizePeakDb"`
	NormalizeRMSDB     float64  `json:"normalizeRmsDb"`
	MaxPeakDB          float64  `json:"maxPeakDb"`
	TargetLoudnessLUFS float64  `json:"targetLoudnessLufs"`
	MaxTruePeakDB      float64  `json:"maxTruePeakDb"`
	FadeInMs           float64  `json:"fadeInMs"`
	FadeOutMs          float64  `json:"fadeOutMs"`
	TargetSampleRate   int      `json:"targetSampleRate"`
	Rename             string   `json:"rename"`
}

// Validate checks config invariants.
func (c ProcessConfig) Validate() error {
	if c.TrimStartSeconds < 0 {
		return fmt.Errorf("trimStartSeconds must be >= 0")
	}
	if c.TrimEndSeconds < 0 {
		return fmt.Errorf("trimEndSeconds must be >= 0")
	}
	if c.TrimEndSeconds > 0 && c.TrimEndSeconds <= c.TrimStartSeconds {
		return fmt.Errorf("trimEndSeconds must be > trimStartSeconds")
	}
	if c.TailThresholdDB > 0 {
		return fmt.Errorf("tailThresholdDb must be <= 0 (dBFS threshold, 0 disables)")
	}
	if c.TailPaddingMs < 0 {
		return fmt.Errorf("tailPaddingMs must be >= 0")
	}
	if c.TailPaddingMs > 5000 {
		return fmt.Errorf("tailPaddingMs is unreasonably large")
	}
	if math.IsNaN(c.PitchSemitones) || math.IsInf(c.PitchSemitones, 0) || math.Abs(c.PitchSemitones) > 24 {
		return fmt.Errorf("pitchSemitones must be finite and within [-24, 24]")
	}
	for i, band := range c.EQ {
		switch strings.ToLower(band.Type) {
		case "peak", "lowshelf", "highshelf", "highpass", "lowpass", "bandpass":
		default:
			return fmt.Errorf("eq[%d]: unsupported type %q", i, band.Type)
		}
		if !isFinite(band.Frequency) || band.Frequency <= 0 || band.Frequency >= 24000 {
			return fmt.Errorf("eq[%d]: frequency must be in (0, 24000)", i)
		}
		if !isFinite(band.GainDB) || math.Abs(band.GainDB) > 48 {
			return fmt.Errorf("eq[%d]: gainDb must be finite and within [-48, 48]", i)
		}
		if band.Q != 0 && (!isFinite(band.Q) || band.Q <= 0 || band.Q > 100) {
			return fmt.Errorf("eq[%d]: Q must be in (0, 100]", i)
		}
	}
	if c.NormalizePeakDB > 0 || c.NormalizeRMSDB > 0 {
		return fmt.Errorf("normalizePeakDb/normalizeRmsDb must be <= 0 dBFS (0 disables)")
	}
	if c.MaxPeakDB > 0 {
		return fmt.Errorf("maxPeakDb must be <= 0 dBFS")
	}
	if c.TargetLoudnessLUFS != 0 {
		if !isFinite(c.TargetLoudnessLUFS) || c.TargetLoudnessLUFS < -40 || c.TargetLoudnessLUFS > -8 {
			return fmt.Errorf("targetLoudnessLufs must be in [-40, -8] LUFS (0 disables)")
		}
	}
	if c.MaxTruePeakDB != 0 {
		if !isFinite(c.MaxTruePeakDB) || c.MaxTruePeakDB > 0 || c.MaxTruePeakDB < -20 {
			return fmt.Errorf("maxTruePeakDb must be in [-20, 0] dBTP (0 uses -1 dBTP default)")
		}
	}
	if c.FadeInMs < 0 || c.FadeOutMs < 0 {
		return fmt.Errorf("fade durations must be >= 0")
	}
	if c.TargetSampleRate < 0 {
		return fmt.Errorf("targetSampleRate must be >= 0")
	}
	if c.TargetSampleRate > 0 && (c.TargetSampleRate < 4000 || c.TargetSampleRate > 192000) {
		return fmt.Errorf("targetSampleRate %d is out of range", c.TargetSampleRate)
	}
	if c.Rename != "" {
		if strings.ContainsAny(c.Rename, "/\\") || strings.Contains(c.Rename, "..") {
			return fmt.Errorf("rename %q must be a simple file name", c.Rename)
		}
	}
	return nil
}

// ProcessResult is the processed clip plus per-stage change records.
type ProcessResult struct {
	Clip  *Clip
	Steps []ProcessingStep
}

// ApplyProcess runs the conversion pipeline on a clip.
func ApplyProcess(in *Clip, cfg ProcessConfig) (*ProcessResult, error) {
	if in == nil {
		return nil, fmt.Errorf("clip is nil")
	}
	if len(in.Samples) == 0 {
		return nil, fmt.Errorf("clip has no samples")
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	clip := in.Clone()
	var steps []ProcessingStep
	add := func(step, summary string) {
		steps = append(steps, ProcessingStep{Step: step, Summary: summary})
	}

	// 1. Trim start/end.
	if cfg.TrimStartSeconds > 0 || cfg.TrimEndSeconds > 0 {
		if clip.SampleRate <= 0 {
			return nil, fmt.Errorf("invalid sample rate")
		}
		start := int(math.Round(cfg.TrimStartSeconds * float64(clip.SampleRate)))
		end := len(clip.Samples)
		if cfg.TrimEndSeconds > 0 {
			end = int(math.Round(cfg.TrimEndSeconds * float64(clip.SampleRate)))
		}
		if start < 0 {
			start = 0
		}
		if end > len(clip.Samples) {
			end = len(clip.Samples)
		}
		if start >= end {
			return nil, fmt.Errorf("trim window %.3fs..%.3fs is outside clip duration %.3fs", cfg.TrimStartSeconds, cfg.TrimEndSeconds, in.DurationSeconds())
		}
		before := clip.DurationSeconds()
		clip.Samples = append([]float32(nil), clip.Samples[start:end]...)
		add("trim", fmt.Sprintf("trimmed %.3fs..%.3fs (%.3fs -> %.3fs)", cfg.TrimStartSeconds, cfg.TrimEndSeconds, before, clip.DurationSeconds()))
	}

	// 2. Tail trim (remove low-level tail after last meaningful sample).
	if cfg.TailThresholdDB < 0 {
		threshold := math.Pow(10, cfg.TailThresholdDB/20)
		last := -1
		for i := len(clip.Samples) - 1; i >= 0; i-- {
			if math.Abs(float64(clip.Samples[i])) >= threshold {
				last = i
				break
			}
		}
		if last < 0 {
			return nil, fmt.Errorf("trim_tail: no sample above %.1f dBFS", cfg.TailThresholdDB)
		}
		end := last + 1 + int(math.Round(cfg.TailPaddingMs/1000*float64(clip.SampleRate)))
		if end > len(clip.Samples) {
			end = len(clip.Samples)
		}
		removed := clip.DurationSeconds() - float64(end)/float64(clip.SampleRate)
		if end < len(clip.Samples) {
			clip.Samples = append([]float32(nil), clip.Samples[:end]...)
			add("trim_tail", fmt.Sprintf("trimmed %.3fs below %.1f dBFS threshold (kept %dms padding)", removed, cfg.TailThresholdDB, int(cfg.TailPaddingMs)))
		}
	}

	// 3. Pitch shift via varispeed resampling.
	if cfg.PitchSemitones != 0 {
		ratio := math.Pow(2, cfg.PitchSemitones/12)
		before := clip.DurationSeconds()
		resampled, err := resampleLinear(clip.Samples, ratio)
		if err != nil {
			return nil, fmt.Errorf("pitch_shift: %w", err)
		}
		clip.Samples = resampled
		add("pitch_shift", fmt.Sprintf("varispeed pitch shift %+.2f semitones (ratio %.4f, duration %.3fs -> %.3fs)", cfg.PitchSemitones, ratio, before, clip.DurationSeconds()))
	}

	// 4. EQ.
	if len(cfg.EQ) > 0 {
		var bands []string
		for _, band := range cfg.EQ {
			if band.Frequency >= float64(clip.SampleRate)/2 {
				return nil, fmt.Errorf("eq frequency %.1fHz must be below Nyquist %.1fHz", band.Frequency, float64(clip.SampleRate)/2)
			}
			if err := applyEQBand(clip.Samples, clip.SampleRate, band); err != nil {
				return nil, err
			}
			if band.GainDB != 0 || strings.EqualFold(band.Type, "highpass") || strings.EqualFold(band.Type, "lowpass") || strings.EqualFold(band.Type, "bandpass") {
				bands = append(bands, fmt.Sprintf("%s@%.0fHz(%+.1fdB,Q=%.2f)", strings.ToLower(band.Type), band.Frequency, band.GainDB, normalizeQ(band.Q)))
			}
		}
		if len(bands) > 0 {
			add("eq", "biquad EQ: "+strings.Join(bands, ", "))
		}
	}

	// 5. Loudness normalization / peak normalization (true-peak aware).
	if cfg.TargetLoudnessLUFS != 0 {
		maxTP := cfg.MaxTruePeakDB
		if maxTP == 0 {
			maxTP = MaxTruePeakDBTP
		}
		norm := NormalizeLoudness(clip, cfg.TargetLoudnessLUFS, maxTP)
		add("loudness_normalize_lufs", fmt.Sprintf(
			"integrated loudness normalized from %.2f to %.2f LUFS (target %.1f LUFS, %s), true peak %.2f dBTP (ceiling %.1f dBTP, inter-sample cap %v)",
			norm.Before.IntegratedLUFS, norm.After.IntegratedLUFS, cfg.TargetLoudnessLUFS, LoudnessMethod,
			norm.After.TruePeakDB, maxTP, norm.LimitedByTruePeak))
	}
	if cfg.NormalizeRMSDB < 0 {
		rms := clip.RMS()
		if rms > 0 {
			targetRMS := math.Pow(10, cfg.NormalizeRMSDB/20)
			applyGain(clip, targetRMS/rms)
			maxPeakDB := cfg.MaxPeakDB
			if maxPeakDB == 0 {
				maxPeakDB = MaxTruePeakDBTP
			}
			ceiling := maxPeakDB - truePeakQuantizeMarginDB
			tp := TruePeakDB(clip)
			if tp > ceiling {
				applyGain(clip, math.Pow(10, (ceiling-tp)/20))
			}
			add("loudness_normalize", fmt.Sprintf("RMS normalized to %.1f dBFS with true-peak ceiling %.1f dBTP (peak now %.2f dBFS, true peak %.2f dBTP)", cfg.NormalizeRMSDB, maxPeakDB, 20*math.Log10(math.Max(clip.Peak(), 1e-9)), TruePeakDB(clip)))
		}
	}
	if cfg.NormalizePeakDB < 0 {
		tp := TruePeakDB(clip)
		if tp > -119 {
			ceiling := cfg.NormalizePeakDB - truePeakQuantizeMarginDB
			applyGain(clip, math.Pow(10, (ceiling-tp)/20))
			add("normalize_peak", fmt.Sprintf("true peak normalized from %.2f dBTP to %.1f dBTP ceiling (sample peak now %.2f dBFS)", tp, cfg.NormalizePeakDB, 20*math.Log10(math.Max(clip.Peak(), 1e-9))))
		}
	}

	// 6. Edge fades.
	if cfg.FadeInMs > 0 || cfg.FadeOutMs > 0 {
		var parts []string
		if cfg.FadeInMs > 0 {
			n := int(math.Round(cfg.FadeInMs / 1000 * float64(clip.SampleRate)))
			if n > len(clip.Samples) {
				n = len(clip.Samples)
			}
			for i := 0; i < n; i++ {
				w := 0.5 - 0.5*math.Cos(math.Pi*float64(i)/float64(n))
				clip.Samples[i] = float32(float64(clip.Samples[i]) * w)
			}
			parts = append(parts, fmt.Sprintf("fade-in %dms", int(cfg.FadeInMs)))
		}
		if cfg.FadeOutMs > 0 {
			n := int(math.Round(cfg.FadeOutMs / 1000 * float64(clip.SampleRate)))
			if n > len(clip.Samples) {
				n = len(clip.Samples)
			}
			start := len(clip.Samples) - n
			for i := 0; i < n; i++ {
				w := 0.5 + 0.5*math.Cos(math.Pi*float64(i)/float64(n))
				clip.Samples[start+i] = float32(float64(clip.Samples[start+i]) * w)
			}
			parts = append(parts, fmt.Sprintf("fade-out %dms", int(cfg.FadeOutMs)))
		}
		add("fade", strings.Join(parts, ", "))
	}

	// 7. Resample.
	if cfg.TargetSampleRate > 0 && cfg.TargetSampleRate != clip.SampleRate {
		ratio := float64(clip.SampleRate) / float64(cfg.TargetSampleRate)
		resampled, err := resampleLinear(clip.Samples, ratio)
		if err != nil {
			return nil, fmt.Errorf("resample: %w", err)
		}
		from := clip.SampleRate
		clip.SampleRate = cfg.TargetSampleRate
		clip.Samples = resampled
		add("reencode_resample", fmt.Sprintf("resampled %dHz -> %dHz", from, cfg.TargetSampleRate))
	}

	// Final true-peak safety ceiling after fades/resampling if a normalization
	// stage was requested.
	ceilingDB := 0.0
	haveCeiling := false
	if cfg.TargetLoudnessLUFS != 0 || cfg.NormalizeRMSDB < 0 || cfg.NormalizePeakDB < 0 {
		ceilingDB = cfg.MaxTruePeakDB
		if ceilingDB == 0 {
			ceilingDB = MaxTruePeakDBTP
		}
		if cfg.MaxPeakDB < 0 && cfg.MaxPeakDB < ceilingDB {
			ceilingDB = cfg.MaxPeakDB
		}
		if cfg.NormalizePeakDB < 0 && cfg.NormalizePeakDB < ceilingDB {
			ceilingDB = cfg.NormalizePeakDB
		}
		haveCeiling = true
	}
	if haveCeiling {
		ceiling := ceilingDB - truePeakQuantizeMarginDB
		tp := TruePeakDB(clip)
		if tp > ceiling {
			applyGain(clip, math.Pow(10, (ceiling-tp)/20))
			add("true_peak_limit", fmt.Sprintf("true-peak safety ceiling %.1f dBTP applied after fade/resample (was %.2f dBTP, now %.2f dBTP)", ceilingDB, tp, TruePeakDB(clip)))
		}
	}
	if cfg.Rename != "" {
		add("rename", "renamed output to "+cfg.Rename)
	}
	return &ProcessResult{Clip: clip, Steps: steps}, nil
}

func applyGain(clip *Clip, gain float64) {
	for i := range clip.Samples {
		clip.Samples[i] = float32(float64(clip.Samples[i]) * gain)
	}
}

func resampleLinear(in []float32, step float64) ([]float32, error) {
	if len(in) == 0 {
		return nil, fmt.Errorf("input is empty")
	}
	if step <= 0 || math.IsNaN(step) || math.IsInf(step, 0) {
		return nil, fmt.Errorf("invalid resample step %v", step)
	}
	outLen := int(math.Round(float64(len(in)) / step))
	if outLen < 1 {
		outLen = 1
	}
	out := make([]float32, outLen)
	maxIdx := len(in) - 1
	for i := 0; i < outLen; i++ {
		src := float64(i) * step
		i0 := int(math.Floor(src))
		if i0 > maxIdx {
			i0 = maxIdx
		}
		i1 := i0 + 1
		if i1 > maxIdx {
			i1 = maxIdx
		}
		frac := src - float64(i0)
		if frac < 0 {
			frac = 0
		}
		if frac > 1 {
			frac = 1
		}
		out[i] = float32(float64(in[i0])*(1-frac) + float64(in[i1])*frac)
	}
	return out, nil
}

func normalizeQ(q float64) float64 {
	if q <= 0 {
		return 0.7071067811865476
	}
	return q
}

func applyEQBand(samples []float32, sampleRate int, band EQBand) error {
	typ := strings.ToLower(band.Type)
	f := band.Frequency
	fs := float64(sampleRate)
	w0 := 2 * math.Pi * f / fs
	cosW := math.Cos(w0)
	sinW := math.Sin(w0)
	q := normalizeQ(band.Q)
	alpha := sinW / (2 * q)
	a := math.Pow(10, band.GainDB/40)

	var b0, b1, b2, a0, a1, a2 float64
	switch typ {
	case "peak":
		b0 = 1 + alpha*a
		b1 = -2 * cosW
		b2 = 1 - alpha*a
		a0 = 1 + alpha/a
		a1 = -2 * cosW
		a2 = 1 - alpha/a
	case "lowshelf":
		// RBJ low shelf with slope S=1 derived alpha.
		shelfAlpha := sinW / 2 * math.Sqrt(2)
		s := math.Sqrt(a)
		b0 = a * ((a + 1) - (a-1)*cosW + 2*s*shelfAlpha)
		b1 = 2 * a * ((a - 1) - (a+1)*cosW)
		b2 = a * ((a + 1) - (a-1)*cosW - 2*s*shelfAlpha)
		a0 = (a + 1) + (a-1)*cosW + 2*s*shelfAlpha
		a1 = -2 * ((a - 1) + (a+1)*cosW)
		a2 = (a + 1) + (a-1)*cosW - 2*s*shelfAlpha
	case "highshelf":
		shelfAlpha := sinW / 2 * math.Sqrt(2)
		s := math.Sqrt(a)
		b0 = a * ((a + 1) + (a-1)*cosW + 2*s*shelfAlpha)
		b1 = -2 * a * ((a - 1) + (a+1)*cosW)
		b2 = a * ((a + 1) + (a-1)*cosW - 2*s*shelfAlpha)
		a0 = (a + 1) - (a-1)*cosW + 2*s*shelfAlpha
		a1 = 2 * ((a - 1) - (a+1)*cosW)
		a2 = (a + 1) - (a-1)*cosW - 2*s*shelfAlpha
	case "highpass":
		b0 = (1 + cosW) / 2
		b1 = -(1 + cosW)
		b2 = (1 + cosW) / 2
		a0 = 1 + alpha
		a1 = -2 * cosW
		a2 = 1 - alpha
	case "lowpass":
		b0 = (1 - cosW) / 2
		b1 = 1 - cosW
		b2 = (1 - cosW) / 2
		a0 = 1 + alpha
		a1 = -2 * cosW
		a2 = 1 - alpha
	case "bandpass":
		b0 = alpha
		b1 = 0
		b2 = -alpha
		a0 = 1 + alpha
		a1 = -2 * cosW
		a2 = 1 - alpha
	default:
		return fmt.Errorf("unsupported eq type %q", band.Type)
	}
	if a0 == 0 || math.IsNaN(a0) {
		return fmt.Errorf("invalid eq coefficients")
	}
	b0 /= a0
	b1 /= a0
	b2 /= a0
	a1 /= a0
	a2 /= a0

	// Direct form I biquad.
	var x1, x2, y1, y2 float64
	for i, s := range samples {
		x0 := float64(s)
		y0 := b0*x0 + b1*x1 + b2*x2 - a1*y1 - a2*y2
		x2, x1 = x1, x0
		y2, y1 = y1, y0
		samples[i] = float32(y0)
	}
	return nil
}
