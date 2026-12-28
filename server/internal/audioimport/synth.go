package audioimport

import (
	"fmt"
	"math"
)

const synthSampleRate = 22050

type xorshift struct {
	state uint64
}

func newRNG(seed uint64) *xorshift {
	if seed == 0 {
		seed = 0x9e3779b97f4a7c15
	}
	return &xorshift{state: seed}
}

func (r *xorshift) next() uint64 {
	x := r.state
	x ^= x << 13
	x ^= x >> 7
	x ^= x << 17
	r.state = x
	return x
}

// nextFloat returns a deterministic pseudo-random value in [-1, 1).
func (r *xorshift) nextFloat() float64 {
	return float64(r.next()>>11)/(float64(1<<53))*2 - 1
}

// iirState is a transposed direct-form-I biquad used by layered synthesis.
type iirState struct {
	b0, b1, b2 float64
	a1, a2     float64
	x1, x2     float64
	y1, y2     float64
}

func newBiquad(kind string, sr int, freq, q float64) iirState {
	if freq < 20 {
		freq = 20
	}
	if nyq := float64(sr) / 2 * 0.92; freq > nyq {
		freq = nyq
	}
	q = normalizeQ(q)
	w0 := 2 * math.Pi * freq / float64(sr)
	cosW := math.Cos(w0)
	sinW := math.Sin(w0)
	alpha := sinW / (2 * q)
	var b0, b1, b2, a0, a1, a2 float64
	switch kind {
	case "lowpass":
		b0 = (1 - cosW) / 2
		b1 = 1 - cosW
		b2 = (1 - cosW) / 2
		a0 = 1 + alpha
		a1 = -2 * cosW
		a2 = 1 - alpha
	case "highpass":
		b0 = (1 + cosW) / 2
		b1 = -(1 + cosW)
		b2 = (1 + cosW) / 2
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
		b0, b1, b2 = 1, 0, 0
		a0, a1, a2 = 1, 0, 0
	}
	return iirState{
		b0: b0 / a0, b1: b1 / a0, b2: b2 / a0,
		a1: a1 / a0, a2: a2 / a0,
	}
}

func (s *iirState) process(x float64) float64 {
	y := s.b0*x + s.b1*s.x1 + s.b2*s.x2 - s.a1*s.y1 - s.a2*s.y2
	s.x2, s.x1 = s.x1, x
	s.y2, s.y1 = s.y1, y
	return y
}

func samplesFor(sr int, dur float64) int {
	n := int(math.Round(dur * float64(sr)))
	if n < 1 {
		n = 1
	}
	return n
}

func attackEnv(t, attack, decay float64) float64 {
	a := 1.0
	if attack > 0 && t < attack {
		a = t / attack
	}
	return a * math.Exp(-math.Max(0, t)/decay)
}

func snapCycles(freq, dur float64) float64 {
	if dur <= 0 {
		return freq
	}
	return math.Round(freq*dur) / dur
}

// SynthesizeSlot generates a deterministic, original procedural audio clip
// for a slot. It never reads external samples. All recipes are layered
// (transient/crack/body/tail or tone/air/decay) and are loudness-normalized to
// LoudnessTargetLUFS with a true-peak ceiling.
func SynthesizeSlot(spec SlotSpec) (*Clip, []ProcessingStep, error) {
	if err := ValidateSlotSpec(spec); err != nil {
		return nil, nil, err
	}
	const sr = synthSampleRate
	recipe := spec.Synth
	if recipe == "" {
		recipe = spec.ID
	}
	seed := fnv64(spec.ID)
	var samples []float32
	var recipeSummary string

	switch recipe {
	case "ui_click":
		samples = synthClick(sr, 0.06, 1450, seed)
		recipeSummary = "layered transient click (noise tick + 1450 Hz decaying tone + inharmonic partial)"
	case "ui_confirm":
		samples = synthNotes(sr, 0.22, []noteSpec{
			{at: 0.0, dur: 0.10, freq: 660, amp: 0.85, decay: 0.09, attack: 0.004},
			{at: 0.075, dur: 0.13, freq: 880, amp: 0.80, decay: 0.11, attack: 0.004},
		}, seed, 0.55, 0.25)
		recipeSummary = "ascending two-note key confirmation (660 Hz -> 880 Hz) with harmonics, air transient and soft tail"
	case "ui_error":
		samples = synthNotes(sr, 0.24, []noteSpec{
			{at: 0.0, dur: 0.10, freq: 420, amp: 0.8, decay: 0.075, attack: 0.003},
			{at: 0.08, dur: 0.14, freq: 300, amp: 0.85, decay: 0.10, attack: 0.003},
		}, seed, 0.35, 0.15)
		recipeSummary = "descending two-note denial buzzer (420 Hz -> 300 Hz) with odd harmonics and clipped decay"
	case "ui_ticket_warning":
		samples = synthNotes(sr, 0.48, []noteSpec{
			{at: 0.0, dur: 0.07, freq: 880, amp: 0.85, decay: 0.05, attack: 0.003},
			{at: 0.10, dur: 0.07, freq: 880, amp: 0.85, decay: 0.05, attack: 0.003},
			{at: 0.20, dur: 0.07, freq: 880, amp: 0.9, decay: 0.055, attack: 0.003},
			{at: 0.33, dur: 0.12, freq: 660, amp: 0.7, decay: 0.09, attack: 0.004},
		}, seed, 0.4, 0.2)
		recipeSummary = "three urgent 880 Hz warning beeps followed by a 660 Hz low-ticket tone"
	case "ui_victory":
		samples = synthNotes(sr, 0.85, []noteSpec{
			{at: 0.0, dur: 0.16, freq: 523.25, amp: 0.75, decay: 0.16, attack: 0.004},
			{at: 0.13, dur: 0.16, freq: 659.25, amp: 0.78, decay: 0.17, attack: 0.004},
			{at: 0.26, dur: 0.18, freq: 783.99, amp: 0.82, decay: 0.20, attack: 0.004},
			{at: 0.40, dur: 0.38, freq: 1046.5, amp: 0.9, decay: 0.30, attack: 0.005},
		}, seed, 0.6, 0.15)
		recipeSummary = "ascending major arpeggio victory sting (C5-E5-G5-C6) with bright harmonics and long tail"
	case "ui_defeat":
		samples = synthNotes(sr, 0.80, []noteSpec{
			{at: 0.0, dur: 0.16, freq: 392.0, amp: 0.78, decay: 0.16, attack: 0.006},
			{at: 0.14, dur: 0.16, freq: 329.63, amp: 0.8, decay: 0.17, attack: 0.006},
			{at: 0.28, dur: 0.18, freq: 261.63, amp: 0.82, decay: 0.19, attack: 0.006},
			{at: 0.42, dur: 0.36, freq: 196.0, amp: 0.88, decay: 0.32, attack: 0.008},
		}, seed, 0.25, 0.12)
		recipeSummary = "descending minor defeat sting (G4-E4-C4-G3) with dark harmonic decay"
	case "weapon_fire_rifle":
		samples = synthGunshot(sr, gunParams{dur: 0.34, bodyFreq: 92, bodyDecay: 0.085, crackCutoff: 1350, crackDecay: 0.055, tailTail: 0.16, tailLevel: 0.45, drive: 2.2, snap: 0.55}, seed)
		recipeSummary = "layered rifle shot: high-pass snap + band-limited crack + pitch-dropping 92 Hz body + filtered noise tail with saturation"
	case "weapon_fire_pistol":
		samples = synthGunshot(sr, gunParams{dur: 0.22, bodyFreq: 145, bodyDecay: 0.045, crackCutoff: 2200, crackDecay: 0.032, tailTail: 0.09, tailLevel: 0.35, drive: 1.8, snap: 0.7}, seed)
		recipeSummary = "layered pistol shot: short bright crack + 145 Hz thump + tight tail"
	case "weapon_fire_carbine":
		samples = synthGunshot(sr, gunParams{dur: 0.28, bodyFreq: 108, bodyDecay: 0.07, crackCutoff: 1650, crackDecay: 0.045, tailTail: 0.13, tailLevel: 0.4, drive: 2.0, snap: 0.6}, seed)
		recipeSummary = "layered carbine shot: mid crack + 108 Hz body + medium tail"
	case "weapon_fire_pdw":
		samples = synthGunshot(sr, gunParams{dur: 0.19, bodyFreq: 172, bodyDecay: 0.036, crackCutoff: 2500, crackDecay: 0.026, tailTail: 0.08, tailLevel: 0.3, drive: 1.7, snap: 0.75}, seed)
		recipeSummary = "layered PDW shot: fast high-frequency crack + 172 Hz body"
	case "weapon_fire_smg":
		samples = synthGunshot(sr, gunParams{dur: 0.20, bodyFreq: 155, bodyDecay: 0.038, crackCutoff: 2200, crackDecay: 0.03, tailTail: 0.09, tailLevel: 0.32, drive: 1.8, snap: 0.7}, seed)
		recipeSummary = "layered SMG shot: compact crack + 155 Hz body"
	case "weapon_fire_lsg":
		samples = synthGunshot(sr, gunParams{dur: 0.42, bodyFreq: 68, bodyDecay: 0.095, crackCutoff: 850, crackDecay: 0.085, tailTail: 0.22, tailLevel: 0.65, drive: 2.6, snap: 0.45}, seed)
		recipeSummary = "layered LSG shotgun blast: wide low crack + deep 68 Hz boom + long tail"
	case "weapon_fire_lmg":
		samples = synthGunshot(sr, gunParams{dur: 0.35, bodyFreq: 85, bodyDecay: 0.095, crackCutoff: 1100, crackDecay: 0.065, tailTail: 0.18, tailLevel: 0.5, drive: 2.4, snap: 0.5}, seed)
		recipeSummary = "layered LMG shot: heavy 85 Hz body + dense crack + longer tail"
	case "weapon_fire_dmr":
		samples = synthGunshot(sr, gunParams{dur: 0.46, bodyFreq: 78, bodyDecay: 0.105, crackCutoff: 1500, crackDecay: 0.075, tailTail: 0.22, tailLevel: 0.55, drive: 2.3, snap: 0.7}, seed)
		recipeSummary = "layered DMR shot: sharp crack + 78 Hz body + medium-long decay"
	case "weapon_fire_sniper":
		samples = synthGunshot(sr, gunParams{dur: 0.72, bodyFreq: 58, bodyDecay: 0.15, crackCutoff: 950, crackDecay: 0.12, tailTail: 0.34, tailLevel: 0.6, drive: 2.5, snap: 0.8}, seed)
		recipeSummary = "layered sniper shot: sharp snap + crack + 58 Hz boom + long low tail"
	case "weapon_reload":
		samples = synthMechanical(sr, 0.48, []mechEvent{
			{at: 0.015, freq: 920, decay: 0.018, amp: 0.7, noise: 0.7, scrape: 0.25, scrapeDur: 0.08},
			{at: 0.13, freq: 680, decay: 0.022, amp: 0.8, noise: 0.8, scrape: 0.18, scrapeDur: 0.10},
			{at: 0.27, freq: 1180, decay: 0.012, amp: 0.65, noise: 0.6},
			{at: 0.36, freq: 540, decay: 0.03, amp: 0.85, noise: 0.7},
		}, seed)
		recipeSummary = "four-stage reload sequence: magazine release, slide scrape, insert clunk, bolt lock"
	case "weapon_dry_fire":
		samples = synthClick(sr, 0.055, 1850, seed)
		recipeSummary = "dry-fire metallic click with noise tick and inharmonic ring"
	case "weapon_switch":
		samples = synthMechanical(sr, 0.28, []mechEvent{
			{at: 0.01, freq: 760, decay: 0.018, amp: 0.8, noise: 0.6, scrape: 0.15, scrapeDur: 0.05},
			{at: 0.14, freq: 1080, decay: 0.014, amp: 0.7, noise: 0.5},
		}, seed)
		recipeSummary = "two-stage weapon switch clack with cloth scrape"
	case "weapon_ads":
		samples = synthClick(sr, 0.06, 2400, seed)
		recipeSummary = "ADS sight click with soft cloth noise layer"
	case "player_footstep":
		samples = synthFootstepLayered(sr, 0.14, 72, 900, 0.04, seed)
		recipeSummary = "layered footstep: 72 Hz pitch-dropping thump + band-passed scuff noise + gravel grains + short tail"
	case "player_footstep_alt":
		samples = synthFootstepLayered(sr, 0.13, 66, 1080, 0.036, seed)
		recipeSummary = "alternate footstep: 66 Hz thump + brighter 1080 Hz scuff + gravel grains"
	case "player_sprint":
		samples = synthFootstepLayered(sr, 0.15, 80, 1400, 0.042, seed)
		recipeSummary = "heavier sprint footstep with 80 Hz thump and stronger scuff"
	case "player_land":
		samples = synthFootstepLayered(sr, 0.22, 56, 750, 0.065, seed)
		recipeSummary = "landing impact: deep 56 Hz body + low scuff + debris tail"
	case "player_jump":
		samples = synthSweep(sr, 0.19, 210, 460, 0.35, seed)
		recipeSummary = "jump/vault whoosh: band-limited noise sweep plus rising tone"
	case "hit_marker":
		samples = synthHitMarker(sr, 0.075, seed)
		recipeSummary = "crisp dual-tone hit marker (1900/2600 Hz) with transient click and bright decay"
	case "headshot_marker":
		samples = synthNotes(sr, 0.13, []noteSpec{
			{at: 0.0, dur: 0.11, freq: 2200, amp: 0.8, decay: 0.045, attack: 0.001},
			{at: 0.0, dur: 0.11, freq: 3300, amp: 0.7, decay: 0.038, attack: 0.001},
			{at: 0.0, dur: 0.08, freq: 4400, amp: 0.35, decay: 0.025, attack: 0.001},
		}, seed, 0.3, 0.12)
		recipeSummary = "bright headshot chime (2200/3300/4400 Hz) with tick transient"
	case "kill_confirm":
		samples = synthNotes(sr, 0.24, []noteSpec{
			{at: 0.0, dur: 0.09, freq: 1320, amp: 0.85, decay: 0.07, attack: 0.002},
			{at: 0.07, dur: 0.16, freq: 1760, amp: 0.85, decay: 0.12, attack: 0.002},
		}, seed, 0.5, 0.1)
		recipeSummary = "kill confirmation two-note chime (1320 -> 1760 Hz) with harmonics and tail"
	case "damage_taken":
		samples = synthDamage(sr, 0.24, seed)
		recipeSummary = "damage thud: 62 Hz sub body + mid crunch + filtered noise burst"
	case "player_death":
		samples = synthSweep(sr, 0.60, 320, 85, 0.5, seed)
		recipeSummary = "player death descending sweep (320 -> 85 Hz) with noise breath and low fall body"
	case "explosion":
		samples = synthExplosionLayered(sr, 0.85, seed)
		recipeSummary = "layered explosion: high-pass crack + band-limited mid blast + pitch-dropping 44 Hz sub boom + 0.42s low tail with saturation"
	case "grenade_throw":
		samples = synthSweep(sr, 0.24, 500, 900, 0.6, seed)
		recipeSummary = "grenade throw whoosh with band-limited noise and rising tone"
	case "grenade_bounce":
		samples = synthMechanical(sr, 0.09, []mechEvent{
			{at: 0.0, freq: 1250, decay: 0.016, amp: 0.8, noise: 0.7},
			{at: 0.035, freq: 1820, decay: 0.008, amp: 0.35, noise: 0.3},
		}, seed)
		recipeSummary = "grenade bounce metallic clink with inharmonic ring"
	case "bullet_impact_world":
		samples = synthImpactWorld(sr, 0.11, seed)
		recipeSummary = "hard-surface bullet impact: high-pass tick + resonant ping + short filtered tail"
	case "bullet_impact_flesh":
		samples = synthFootstepLayered(sr, 0.10, 105, 650, 0.028, seed)
		recipeSummary = "soft body bullet impact: low thud + low-passed squelch noise"
	case "medical_bandage_use":
		samples = synthCloth(sr, 0.34, 520, seed)
		recipeSummary = "bandage cloth rustle with band-limited noise and rising tone"
	case "medical_revive":
		samples = synthNotes(sr, 0.45, []noteSpec{
			{at: 0.0, dur: 0.22, freq: 440, amp: 0.8, decay: 0.18, attack: 0.006},
			{at: 0.17, dur: 0.26, freq: 660, amp: 0.85, decay: 0.20, attack: 0.006},
		}, seed, 0.4, 0.1)
		recipeSummary = "revive ascending reassuring tones (440 -> 660 Hz) with soft air and tail"
	case "medical_kit_place":
		samples = synthMechanical(sr, 0.30, []mechEvent{
			{at: 0.015, freq: 540, decay: 0.02, amp: 0.75, noise: 0.6, scrape: 0.2, scrapeDur: 0.08},
			{at: 0.16, freq: 820, decay: 0.015, amp: 0.7, noise: 0.5},
		}, seed)
		recipeSummary = "medic kit placement: two mechanical clicks with cloth scrape"
	case "player_downed":
		samples = synthNotes(sr, 0.50, []noteSpec{
			{at: 0.0, dur: 0.18, freq: 330, amp: 0.8, decay: 0.16, attack: 0.004},
			{at: 0.14, dur: 0.30, freq: 220, amp: 0.85, decay: 0.22, attack: 0.004},
		}, seed, 0.3, 0.08)
		recipeSummary = "downed warning descending tones (330 -> 220 Hz) with dark harmonic tail"
	case "part_damaged":
		samples = synthCrunchSimple(sr, 0.12, 1400, 92, seed)
		recipeSummary = "destructible part damaged: band-passed impact crunch + 92 Hz thud + transient"
	case "part_destroyed":
		samples = synthCrunchSimple(sr, 0.32, 900, 68, seed)
		recipeSummary = "destructible part destroyed: crack transient + band-passed debris crunch + 68 Hz thump"
	case "structure_collapsed":
		samples = synthCollapse(sr, 1.45, seed)
		recipeSummary = "layered building collapse: low rumble bed + multi-event crack transients + debris tail"
	case "rubble_debris":
		samples = synthRubble(sr, 1.05, seed)
		recipeSummary = "scattering rubble: granular band-passed grains + low debris bed"
	case "ambience_wind":
		samples = synthWindLoop(sr, 1.0, seed)
		recipeSummary = "seamless 1s wind loop: integer-cycle partials + low body + slow 1/3 Hz modulation"
	case "vehicle_engine":
		samples = synthEngineLoop(sr, 1.0, 75, seed, false)
		recipeSummary = "seamless 1s engine loop: 75/150/225 Hz harmonics + periodic noise texture + 8/16 Hz modulation"
	case "vehicle_engine_heli":
		samples = synthEngineLoop(sr, 1.0, 42, seed, true)
		recipeSummary = "seamless 1s helicopter loop: 42/84/126 Hz rotor harmonics + periodic noise + 18 Hz blade chop"
	case "vehicle_horn":
		samples = synthHorn(sr, 0.60, 280, 350, seed)
		recipeSummary = "dual-tone vehicle horn (280/350 Hz) with harmonics, slight vibrato and release tail"
	case "vehicle_collision":
		samples = synthVehicleCollision(sr, 0.34, seed)
		recipeSummary = "vehicle collision: broadband crunch + 65 Hz thump + inharmonic metal partials"
	case "vehicle_weapon":
		samples = synthGunshot(sr, gunParams{dur: 0.27, bodyFreq: 112, bodyDecay: 0.06, crackCutoff: 1500, crackDecay: 0.05, tailTail: 0.14, tailLevel: 0.45, drive: 2.4, snap: 0.65}, seed)
		recipeSummary = "layered vehicle mounted weapon shot with heavy body and tail"
	case "ui_countdown":
		samples = synthClick(sr, 0.14, 880, seed)
		recipeSummary = "countdown tick: transient click + 880 Hz decaying tone with harmonic"
	case "ui_announce":
		samples = synthNotes(sr, 0.42, []noteSpec{
			{at: 0.0, dur: 0.16, freq: 523.25, amp: 0.72, decay: 0.16, attack: 0.004},
			{at: 0.08, dur: 0.20, freq: 659.25, amp: 0.78, decay: 0.19, attack: 0.004},
			{at: 0.17, dur: 0.24, freq: 783.99, amp: 0.75, decay: 0.22, attack: 0.004},
		}, seed, 0.4, 0.1)
		recipeSummary = "announcement chord arpeggio (523/659/784 Hz) with harmonics and tail"
	case "ui_capture":
		samples = synthNotes(sr, 0.52, []noteSpec{
			{at: 0.0, dur: 0.16, freq: 440, amp: 0.75, decay: 0.15, attack: 0.004},
			{at: 0.11, dur: 0.16, freq: 554.37, amp: 0.78, decay: 0.16, attack: 0.004},
			{at: 0.22, dur: 0.30, freq: 659.25, amp: 0.88, decay: 0.25, attack: 0.005},
		}, seed, 0.5, 0.1)
		recipeSummary = "control point captured ascending arpeggio (A4-C#5-E5) with harmonics and tail"
	case "ui_score":
		samples = synthNotes(sr, 0.26, []noteSpec{
			{at: 0.0, dur: 0.09, freq: 987.77, amp: 0.8, decay: 0.07, attack: 0.002},
			{at: 0.065, dur: 0.18, freq: 1318.5, amp: 0.85, decay: 0.13, attack: 0.002},
		}, seed, 0.55, 0.1)
		recipeSummary = "score chime two-note (B5-E6) with bright harmonics"
	case "ui_match_end":
		samples = synthNotes(sr, 0.70, []noteSpec{
			{at: 0.0, dur: 0.20, freq: 392, amp: 0.78, decay: 0.18, attack: 0.005},
			{at: 0.14, dur: 0.22, freq: 523.25, amp: 0.8, decay: 0.20, attack: 0.005},
			{at: 0.28, dur: 0.24, freq: 659.25, amp: 0.82, decay: 0.22, attack: 0.005},
			{at: 0.42, dur: 0.30, freq: 783.99, amp: 0.85, decay: 0.28, attack: 0.005},
		}, seed, 0.45, 0.1)
		recipeSummary = "match ended four-note result sting (G4-C5-E5-G5) with harmonics and tail"
	default:
		samples = synthFallback(sr, 0.18, spec.Category, seed)
		recipeSummary = "generic category-shaped layered DSP fallback"
	}

	clip := &Clip{SampleRate: sr, Samples: samples}
	steps := []ProcessingStep{
		{
			Step:    "procedural_dsp_synthesis",
			Summary: fmt.Sprintf("original deterministic layered DSP synthesis (recipe %s: %s); no external samples", recipe, recipeSummary),
		},
	}
	if !spec.Loop {
		fadeSamples := int(math.Round(0.002 * float64(sr)))
		applyEdgeFades(clip.Samples, fadeSamples, fadeSamples)
		steps = append(steps, ProcessingStep{Step: "fade", Summary: "2ms cosine fade-in/out to avoid clicks"})
	}
	norm := NormalizeLoudness(clip, LoudnessTargetLUFS, MaxTruePeakDBTP)
	steps = append(steps,
		ProcessingStep{
			Step: "loudness_normalize_lufs",
			Summary: fmt.Sprintf(
				"integrated loudness normalized to %.1f LUFS (measured %.2f LUFS, %s; short-clip single block when < 400ms), true-peak ceiling %.1f dBTP (measured %.2f dBTP, 4x oversampled sinc); gain %+.2f dB",
				LoudnessTargetLUFS, norm.After.IntegratedLUFS, LoudnessMethod, MaxTruePeakDBTP, norm.After.TruePeakDB, norm.GainDB),
		},
		ProcessingStep{Step: "encode_pcm16_wav", Summary: "encoded as 16-bit PCM mono WAV 22050 Hz"},
	)
	return clip, steps, nil
}

type gunParams struct {
	dur         float64
	bodyFreq    float64
	bodyDecay   float64
	crackCutoff float64
	crackDecay  float64
	tailTail    float64
	tailLevel   float64
	drive       float64
	snap        float64
}

func synthGunshot(sr int, p gunParams, seed uint64) []float32 {
	n := samplesFor(sr, p.dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	snapHP := newBiquad("highpass", sr, 2600, 0.7)
	crackLP := newBiquad("lowpass", sr, p.crackCutoff, 0.8)
	crackBP := newBiquad("bandpass", sr, p.crackCutoff*0.9, 0.9)
	tailLP := newBiquad("lowpass", sr, math.Min(520, p.crackCutoff*0.32), 0.7)
	var bodyPhase float64
	dropTau := math.Max(0.008, p.bodyDecay*0.35)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		snapSig := (0.9*snapHP.process(rng.nextFloat()) + 0.5*math.Sin(2*math.Pi*5200*t)*math.Exp(-t/0.0012)) * math.Exp(-t/0.0032)
		crackSig := (0.65*crackLP.process(rng.nextFloat()) + 0.5*crackBP.process(rng.nextFloat())) * math.Exp(-t/p.crackDecay)
		f := p.bodyFreq * (1 + 0.75*math.Exp(-t/dropTau))
		bodyPhase += 2 * math.Pi * f / float64(sr)
		bodySig := math.Sin(bodyPhase) * math.Exp(-t/p.bodyDecay)
		tailSig := tailLP.process(rng.nextFloat()) * attackEnv(t, 0.006, p.tailTail) * p.tailLevel
		s := 0.85*bodySig + 0.85*crackSig + p.snap*snapSig + 0.55*tailSig
		out[i] = float32(math.Tanh(p.drive * s))
	}
	return out
}

func synthClick(sr int, dur, freq float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	hp := newBiquad("highpass", sr, 1700, 0.8)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		tick := hp.process(rng.nextFloat()) * math.Exp(-t/0.0022) * 0.55
		tone := 0.85*math.Sin(2*math.Pi*freq*t)*math.Exp(-t/0.0075) +
			0.32*math.Sin(2*math.Pi*freq*1.61*t)*math.Exp(-t/0.004)
		// Gentle cloth/air layer for UI click realism.
		air := 0.12 * rng.nextFloat() * attackEnv(t, 0.001, 0.012)
		out[i] = float32(math.Tanh(1.2 * (tone + tick + air)))
	}
	return out
}

type noteSpec struct {
	at     float64
	dur    float64
	freq   float64
	amp    float64
	decay  float64
	attack float64
}

func synthNotes(sr int, dur float64, notes []noteSpec, seed uint64, bright, air float64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	tailLP := newBiquad("lowpass", sr, 2200, 0.7)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		var s float64
		for _, nt := range notes {
			if t < nt.at {
				continue
			}
			dt := t - nt.at
			env := 1.0
			if nt.attack > 0 && dt < nt.attack {
				env = dt / nt.attack
			}
			env *= math.Exp(-dt / nt.decay)
			if dt > nt.dur {
				rel := 1 - (dt-nt.dur)/0.03
				if rel <= 0 {
					continue
				}
				env *= rel * rel
			}
			phase := 2 * math.Pi * nt.freq * dt
			tone := math.Sin(phase) +
				bright*0.34*math.Sin(2*phase) +
				bright*0.13*math.Sin(3*phase)
			s += nt.amp * env * tone
		}
		if air > 0 {
			s += air * rng.nextFloat() * math.Exp(-t/0.012)
			s += air * 0.35 * tailLP.process(rng.nextFloat()) * attackEnv(t, 0.01, dur*0.35)
		}
		out[i] = float32(math.Tanh(0.95 * s))
	}
	return out
}

type mechEvent struct {
	at        float64
	freq      float64
	decay     float64
	amp       float64
	noise     float64
	scrape    float64
	scrapeDur float64
}

func synthMechanical(sr int, dur float64, events []mechEvent, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	scrapeBP := newBiquad("bandpass", sr, 1400, 0.9)
	hp := newBiquad("highpass", sr, 2400, 0.8)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		var s float64
		for _, e := range events {
			if t < e.at {
				continue
			}
			dt := t - e.at
			if dt > e.decay*8 && (e.scrapeDur == 0 || dt > e.scrapeDur) {
				continue
			}
			env := math.Exp(-dt / e.decay)
			s += e.amp * env * (math.Sin(2*math.Pi*e.freq*dt) +
				0.38*math.Sin(2*math.Pi*e.freq*1.71*dt) +
				0.2*math.Sin(2*math.Pi*e.freq*2.43*dt))
			if e.noise > 0 {
				s += e.noise * 0.55 * hp.process(rng.nextFloat()) * math.Exp(-dt/0.004)
			}
			if e.scrape > 0 && e.scrapeDur > 0 && dt < e.scrapeDur {
				s += e.scrape * scrapeBP.process(rng.nextFloat()) * math.Sin(math.Pi*dt/e.scrapeDur)
			}
		}
		out[i] = float32(math.Tanh(1.35 * s))
	}
	return out
}

func synthFootstepLayered(sr int, dur, thumpFreq, scuffFreq, decay float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	scuffBP := newBiquad("bandpass", sr, scuffFreq, 0.75)
	gravelHP := newBiquad("highpass", sr, 1900, 0.7)
	lowLP := newBiquad("lowpass", sr, math.Max(160, thumpFreq*3.5), 0.7)
	var phase float64
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		f := thumpFreq * (1 + 0.85*math.Exp(-t/0.014))
		phase += 2 * math.Pi * f / float64(sr)
		thump := math.Sin(phase) * attackEnv(t, 0.004, decay)
		scuff := scuffBP.process(rng.nextFloat()) * attackEnv(t, 0.005, decay*0.7)
		grain := gravelHP.process(rng.nextFloat())
		if rng.nextFloat() < 0.2 {
			grain *= 0.25
		}
		gravel := grain * 0.22 * math.Exp(-t/(decay*0.6))
		tail := lowLP.process(rng.nextFloat()) * 0.22 * attackEnv(t, 0.008, decay*1.3)
		s := 0.8*thump + 0.75*scuff + gravel + tail
		out[i] = float32(math.Tanh(1.45 * s))
	}
	return out
}

func synthSweep(sr int, dur, f0, f1, noiseLevel float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	bp := newBiquad("bandpass", sr, (f0+f1)*0.5, 0.8)
	lowLP := newBiquad("lowpass", sr, math.Min(f0, f1)*1.4, 0.7)
	var phase float64
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		u := t / dur
		freq := f0 * math.Pow(f1/f0, u)
		phase += 2 * math.Pi * freq / float64(sr)
		env := math.Pow(math.Max(0, math.Sin(math.Pi*u)), 0.8)
		tone := math.Sin(phase) + 0.25*math.Sin(2*phase)
		body := lowLP.process(rng.nextFloat()) * 0.4
		air := bp.process(rng.nextFloat()) * noiseLevel
		out[i] = float32(math.Tanh(0.9 * env * (0.7*tone + air + body)))
	}
	return out
}

func synthCloth(sr int, dur, toneFreq float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	bp := newBiquad("bandpass", sr, 1500, 0.8)
	bp2 := newBiquad("bandpass", sr, 3200, 0.8)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		u := t / dur
		env := math.Sin(math.Pi * u)
		rustle := (bp.process(rng.nextFloat()) + 0.45*bp2.process(rng.nextFloat())) * (0.55 + 0.45*math.Sin(2*math.Pi*14*t))
		tone := math.Sin(2*math.Pi*toneFreq*t) * 0.55
		out[i] = float32(math.Tanh(1.1 * env * (0.65*rustle + 0.5*tone)))
	}
	return out
}

func synthHitMarker(sr int, dur float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	hp := newBiquad("highpass", sr, 2800, 0.8)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		env := math.Exp(-t / 0.018)
		tone := 0.5*math.Sin(2*math.Pi*1900*t)*env +
			0.45*math.Sin(2*math.Pi*2600*t)*math.Exp(-t/0.014) +
			0.18*math.Sin(2*math.Pi*3900*t)*math.Exp(-t/0.009)
		tick := hp.process(rng.nextFloat()) * math.Exp(-t/0.0015) * 0.3
		out[i] = float32(math.Tanh(1.2 * (tone + tick)))
	}
	return out
}

func synthDamage(sr int, dur float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	midBP := newBiquad("bandpass", sr, 420, 0.7)
	lowLP := newBiquad("lowpass", sr, 240, 0.7)
	var phase float64
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		f := 62 * (1 + 0.6*math.Exp(-t/0.02))
		phase += 2 * math.Pi * f / float64(sr)
		sub := math.Sin(phase) * attackEnv(t, 0.003, 0.07)
		crunch := (0.7*midBP.process(rng.nextFloat()) + 0.5*lowLP.process(rng.nextFloat())) * attackEnv(t, 0.004, 0.035)
		out[i] = float32(math.Tanh(1.7 * (0.85*sub + 0.75*crunch)))
	}
	return out
}

func synthExplosionLayered(sr int, dur float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	crackHP := newBiquad("highpass", sr, 1800, 0.7)
	midLP := newBiquad("lowpass", sr, 900, 0.7)
	midBP := newBiquad("bandpass", sr, 420, 0.6)
	tailLP := newBiquad("lowpass", sr, 220, 0.7)
	var boomPhase float64
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		crack := (crackHP.process(rng.nextFloat()) + 0.5*rng.nextFloat()) * math.Exp(-t/0.012)
		mid := (0.7*midLP.process(rng.nextFloat()) + 0.6*midBP.process(rng.nextFloat())) * attackEnv(t, 0.004, 0.16)
		f := 44 * (1 + 0.9*math.Exp(-t/0.06))
		boomPhase += 2 * math.Pi * f / float64(sr)
		boom := math.Sin(boomPhase) * attackEnv(t, 0.003, 0.30)
		tail := tailLP.process(rng.nextFloat()) * attackEnv(t, 0.02, 0.42)
		s := 0.5*crack + 0.9*mid + 1.0*boom + 0.55*tail
		out[i] = float32(math.Tanh(2.4 * s))
	}
	return out
}

func synthCrunchSimple(sr int, dur, lpCutoff, thumpFreq float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	bp := newBiquad("bandpass", sr, lpCutoff, 0.8)
	lp := newBiquad("lowpass", sr, lpCutoff*0.5, 0.7)
	hp := newBiquad("highpass", sr, 1800, 0.8)
	var phase float64
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		crack := (0.75*bp.process(rng.nextFloat()) + 0.45*lp.process(rng.nextFloat())) * math.Exp(-t/(dur*0.35))
		transient := hp.process(rng.nextFloat()) * math.Exp(-t/0.005) * 0.5
		f := thumpFreq * (1 + 0.5*math.Exp(-t/0.02))
		phase += 2 * math.Pi * f / float64(sr)
		thump := math.Sin(phase) * math.Exp(-t/(dur*0.45))
		out[i] = float32(math.Tanh(1.7 * (0.9*crack + 0.55*transient + 0.7*thump)))
	}
	return out
}

func synthCollapse(sr int, dur float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	rumbleLP := newBiquad("lowpass", sr, 160, 0.7)
	tailLP := newBiquad("lowpass", sr, 120, 0.7)
	crackBP := newBiquad("bandpass", sr, 900, 0.8)
	debrisHP := newBiquad("highpass", sr, 2200, 0.7)
	cracks := []struct{ at, amp, decay, freq float64 }{
		{0.04, 0.85, 0.06, 310},
		{0.14, 0.65, 0.05, 520},
		{0.29, 0.8, 0.07, 240},
		{0.47, 0.55, 0.05, 680},
		{0.66, 0.5, 0.08, 190},
		{0.92, 0.35, 0.09, 150},
	}
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		rumble := (0.8*math.Sin(2*math.Pi*35*t) + 0.5*math.Sin(2*math.Pi*52*t) + 0.3*math.Sin(2*math.Pi*71*t)) * attackEnv(t, 0.05, 0.55)
		bed := (0.65*rumbleLP.process(rng.nextFloat()) + 0.35*tailLP.process(rng.nextFloat())) * attackEnv(t, 0.08, 0.6)
		crackle := crackBP.process(rng.nextFloat()) * attackEnv(t, 0.02, 0.28)
		debris := debrisHP.process(rng.nextFloat()) * math.Exp(-t/0.25)
		if rng.nextFloat() < 0.55 {
			debris *= 0.3
		}
		var crk float64
		for _, c := range cracks {
			if t >= c.at {
				dt := t - c.at
				crk += c.amp * math.Exp(-dt/c.decay) * math.Sin(2*math.Pi*c.freq*dt)
			}
		}
		s := 0.55*rumble + 0.5*bed + 0.55*crackle + 0.3*debris + 0.85*crk
		out[i] = float32(math.Tanh(2.0 * s))
	}
	return out
}

func synthRubble(sr int, dur float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	bp1 := newBiquad("bandpass", sr, 1800, 0.8)
	bp2 := newBiquad("bandpass", sr, 700, 0.8)
	lp := newBiquad("lowpass", sr, 250, 0.7)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		env := attackEnv(t, 0.01, dur*0.35)
		gate := 0.18
		if rng.nextFloat() > 0.45 {
			gate = 1.0
		}
		gran := (0.6*bp1.process(rng.nextFloat()) + 0.4*bp2.process(rng.nextFloat())) * gate
		bed := lp.process(rng.nextFloat()) * 0.4
		out[i] = float32(math.Tanh(1.5 * env * (gran + bed)))
	}
	return out
}

func synthEngineLoop(sr int, dur, baseFreq float64, seed uint64, rotor bool) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	// Periodic noise texture built from integer-cycle partials so the loop is
	// seamless regardless of sample count alignment.
	type partial struct {
		f, amp, phase float64
	}
	partials := make([]partial, 0, 24)
	for k := 0; k < 24; k++ {
		f := snapCycles(90+float64(k)*67, dur)
		if f >= float64(sr)*0.45 {
			break
		}
		partials = append(partials, partial{f: f, amp: 1 / math.Sqrt(f/100+1), phase: (rng.nextFloat() + 1) * math.Pi})
	}
	base := snapCycles(baseFreq, dur)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		harm := 0.5*math.Sin(2*math.Pi*base*t) +
			0.28*math.Sin(2*math.Pi*base*2*t) +
			0.14*math.Sin(2*math.Pi*base*3*t) +
			0.08*math.Sin(2*math.Pi*base*4*t)
		var tex float64
		for _, p := range partials {
			tex += p.amp * math.Sin(2*math.Pi*p.f*t+p.phase)
		}
		tex /= 4.5
		var mod float64
		if rotor {
			mod = 0.55 + 0.45*math.Sin(2*math.Pi*18*t) + 0.08*math.Sin(2*math.Pi*36*t)
		} else {
			mod = 0.82 + 0.18*math.Sin(2*math.Pi*8*t) + 0.06*math.Sin(2*math.Pi*16*t)
		}
		s := 0.7*harm + 0.38*tex
		s *= mod
		out[i] = float32(math.Tanh(1.45 * s))
	}
	return out
}

func synthWindLoop(sr int, dur float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	type partial struct {
		f, amp, phase float64
	}
	partials := make([]partial, 0, 32)
	for k := 0; k < 32; k++ {
		f := snapCycles(50+float64(k)*43, dur)
		if f >= float64(sr)*0.4 {
			break
		}
		partials = append(partials, partial{f: f, amp: 1 / math.Pow(f/100+1, 0.7), phase: (rng.nextFloat() + 1) * math.Pi})
	}
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		var s float64
		for _, p := range partials {
			s += p.amp * math.Sin(2*math.Pi*p.f*t+p.phase)
		}
		s /= 4.0
		mod := 0.7 + 0.2*math.Sin(2*math.Pi*1*t) + 0.1*math.Sin(2*math.Pi*3*t)
		low := 0.45*math.Sin(2*math.Pi*110*t) + 0.3*math.Sin(2*math.Pi*137*t) + 0.18*math.Sin(2*math.Pi*183*t)
		out[i] = float32(math.Tanh(1.2 * mod * (0.55*s + 0.45*low)))
	}
	return out
}

func synthHorn(sr int, dur, f1, f2 float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		attack := math.Min(1, t/0.018)
		release := math.Min(1, (dur-t)/0.06)
		env := attack * release
		vib := 1 + 0.004*math.Sin(2*math.Pi*6*t)
		phase := 2 * math.Pi * t * vib
		s := 0.5*math.Sin(phase*f1) +
			0.3*math.Sin(phase*f2) +
			0.2*math.Sin(phase*f1*2) +
			0.1*math.Sin(phase*f2*2) +
			0.08*math.Sin(phase*f1*3)
		air := 0.04 * rng.nextFloat() * env
		out[i] = float32(math.Tanh(1.5*s)*env + air)
	}
	return out
}

func synthVehicleCollision(sr int, dur float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	bp := newBiquad("bandpass", sr, 1100, 0.75)
	lp := newBiquad("lowpass", sr, 420, 0.7)
	hp := newBiquad("highpass", sr, 2400, 0.8)
	metalFreqs := []float64{410, 730, 1180, 1690}
	var phase float64
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		crunch := (0.7*bp.process(rng.nextFloat()) + 0.5*lp.process(rng.nextFloat())) * math.Exp(-t/0.05)
		transient := hp.process(rng.nextFloat()) * math.Exp(-t/0.005) * 0.65
		f := 65 * (1 + 0.5*math.Exp(-t/0.02))
		phase += 2 * math.Pi * f / float64(sr)
		thump := math.Sin(phase) * math.Exp(-t/0.08)
		var metal float64
		for idx, mf := range metalFreqs {
			metal += (1 / float64(idx+2)) * math.Exp(-t/(0.09+0.03*float64(idx))) * math.Sin(2*math.Pi*mf*t)
		}
		out[i] = float32(math.Tanh(1.8 * (0.9*crunch + 0.6*transient + 0.75*thump + 0.5*metal)))
	}
	return out
}

func synthImpactWorld(sr int, dur float64, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	hp := newBiquad("highpass", sr, 2300, 0.8)
	ping := newBiquad("bandpass", sr, 3400, 1.2)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		tick := hp.process(rng.nextFloat()) * math.Exp(-t/0.003)
		res := ping.process(rng.nextFloat()) * math.Exp(-t/0.014) * 0.6
		ring := 0.4 * math.Sin(2*math.Pi*1250*t) * math.Exp(-t/0.02)
		out[i] = float32(math.Tanh(1.3 * (0.8*tick + res + ring)))
	}
	return out
}

func synthFallback(sr int, dur float64, category string, seed uint64) []float32 {
	n := samplesFor(sr, dur)
	rng := newRNG(seed)
	out := make([]float32, n)
	freq := 440.0
	switch category {
	case CategoryUI:
		freq = 880
	case CategoryWeapon:
		freq = 180
	case CategoryMovement:
		freq = 120
	case CategoryCombat:
		freq = 240
	case CategoryVehicle:
		freq = 90
	case CategoryAmbient:
		freq = 160
	}
	lp := newBiquad("lowpass", sr, freq*4, 0.7)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		env := attackEnv(t, 0.003, dur*0.4)
		s := math.Sin(2*math.Pi*freq*t) + 0.45*math.Sin(2*math.Pi*freq*2*t) + 0.3*lp.process(rng.nextFloat())
		out[i] = float32(math.Tanh(0.9 * env * s))
	}
	return out
}

func applyEdgeFades(samples []float32, fadeIn, fadeOut int) {
	if fadeIn > len(samples) {
		fadeIn = len(samples)
	}
	if fadeOut > len(samples) {
		fadeOut = len(samples)
	}
	for i := 0; i < fadeIn; i++ {
		w := 0.5 - 0.5*math.Cos(math.Pi*float64(i)/float64(fadeIn))
		samples[i] = float32(float64(samples[i]) * w)
	}
	start := len(samples) - fadeOut
	for i := 0; i < fadeOut; i++ {
		w := 0.5 + 0.5*math.Cos(math.Pi*float64(i)/float64(fadeOut))
		samples[start+i] = float32(float64(samples[start+i]) * w)
	}
}

// SynthesizeFixture materializes a deterministic synthetic raw WAV fixture
// (for conversion tests and manual CLI examples). It never reads game files.
func SynthesizeFixture(spec FixtureSpec) (*Clip, error) {
	if spec.SchemaVersion != FixtureSchemaVersion {
		return nil, fmt.Errorf("fixture schemaVersion = %q, want %q", spec.SchemaVersion, FixtureSchemaVersion)
	}
	if spec.SampleRate <= 0 || spec.SampleRate > 192000 {
		return nil, fmt.Errorf("fixture sampleRate %d is invalid", spec.SampleRate)
	}
	if spec.Channels != 1 {
		return nil, fmt.Errorf("fixture channels = %d, want 1 (mono synthetic fixture)", spec.Channels)
	}
	if !isFinite(spec.DurationSeconds) || spec.DurationSeconds <= 0 {
		return nil, fmt.Errorf("fixture durationSeconds must be > 0")
	}
	if !isFinite(spec.Frequency) || spec.Frequency <= 0 || spec.Frequency >= float64(spec.SampleRate)/2 {
		return nil, fmt.Errorf("fixture frequency must be in (0, Nyquist)")
	}
	amplitude := spec.Amplitude
	if amplitude == 0 {
		amplitude = 0.6
	}
	if amplitude < 0 || amplitude > 1 {
		return nil, fmt.Errorf("fixture amplitude must be in (0, 1]")
	}
	fade := spec.FadeSeconds
	if fade < 0 {
		return nil, fmt.Errorf("fixture fadeSeconds must be >= 0")
	}
	if spec.SilenceLeadSeconds < 0 || spec.SilenceTailSeconds < 0 || spec.NoiseTailStartSeconds < 0 {
		return nil, fmt.Errorf("fixture silence/noise offsets must be >= 0")
	}
	if spec.NoiseTailLevel < 0 || spec.NoiseTailLevel > 1 {
		return nil, fmt.Errorf("fixture noiseTailLevel must be in [0, 1]")
	}
	n := int(math.Round(spec.DurationSeconds * float64(spec.SampleRate)))
	out := make([]float32, n)
	rng := newRNG(fnv64("fixture:" + spec.Description))
	lead := int(math.Round(spec.SilenceLeadSeconds * float64(spec.SampleRate)))
	tailSilence := int(math.Round(spec.SilenceTailSeconds * float64(spec.SampleRate)))
	noiseStart := spec.DurationSeconds
	if spec.NoiseTailStartSeconds > 0 {
		noiseStart = spec.NoiseTailStartSeconds
	}
	toneSamples := n - lead - tailSilence
	if toneSamples <= 0 {
		return nil, fmt.Errorf("fixture lead/tail silence leaves no room for tone")
	}
	for i := 0; i < n; i++ {
		t := float64(i) / float64(spec.SampleRate)
		var s float64
		if i >= lead && i < lead+toneSamples {
			localT := float64(i-lead) / float64(spec.SampleRate)
			env := 1.0
			if fade > 0 {
				remaining := float64(toneSamples-(i-lead)) / float64(spec.SampleRate)
				if localT < fade {
					env = localT / fade
				}
				if remaining < fade {
					env = math.Min(env, remaining/fade)
				}
			}
			s = amplitude * env * math.Sin(2*math.Pi*spec.Frequency*localT)
		}
		if spec.NoiseTailLevel > 0 && t >= noiseStart {
			s += spec.NoiseTailLevel * rng.nextFloat()
		}
		out[i] = float32(s)
	}
	clip := &Clip{SampleRate: spec.SampleRate, Samples: out}
	if clip.Peak() == 0 {
		return nil, fmt.Errorf("fixture produced silence")
	}
	return clip, nil
}

func fnv64(s string) uint64 {
	var h uint64 = 1469598103934665603
	for i := 0; i < len(s); i++ {
		h ^= uint64(s[i])
		h *= 1099511628211
	}
	if h == 0 {
		return 1
	}
	return h
}

// DescribeFixture returns a short human summary for fixture materialization.
func DescribeFixture(spec FixtureSpec) string {
	return fmt.Sprintf("%.2fs %.0fHz synthetic tone (sr=%d, %dch, noise tail %.2fs..%.2fs @%.2f)", spec.DurationSeconds, spec.Frequency, spec.SampleRate, spec.Channels, spec.NoiseTailStartSeconds, spec.DurationSeconds, spec.NoiseTailLevel)
}
