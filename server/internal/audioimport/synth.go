package audioimport

import (
	"fmt"
	"math"
)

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

// SynthesizeSlot generates a deterministic, original procedural audio clip
// for a slot. It never reads external samples.
func SynthesizeSlot(spec SlotSpec) (*Clip, []ProcessingStep, error) {
	if err := ValidateSlotSpec(spec); err != nil {
		return nil, nil, err
	}
	const sampleRate = 22050
	recipe := spec.Synth
	if recipe == "" {
		recipe = spec.ID
	}
	seed := fnv64(spec.ID)
	var samples []float32
	var recipeSummary string

	switch recipe {
	case "ui_click":
		samples = synthClick(sampleRate, 0.06, 1450, seed)
		recipeSummary = "two-part transient click (1450 Hz decaying sine + noise tick)"
	case "ui_confirm":
		samples = synthTwoTone(sampleRate, 0.18, 660, 880, 6, seed)
		recipeSummary = "two ascending tones (660 Hz -> 880 Hz)"
	case "ui_error":
		samples = synthTwoTone(sampleRate, 0.22, 420, 280, 8, seed)
		recipeSummary = "two descending tones (420 Hz -> 280 Hz)"
	case "weapon_fire_rifle":
		samples = synthGunshot(sampleRate, 0.30, 95, 0.085, 1250, 0.055, seed)
		recipeSummary = "noise burst low-passed + 95 Hz body thump with saturation"
	case "weapon_fire_pistol":
		samples = synthGunshot(sampleRate, 0.20, 140, 0.045, 2100, 0.032, seed)
		recipeSummary = "short noise burst + 140 Hz body thump"
	case "weapon_reload":
		samples = synthReload(sampleRate, 0.36, seed)
		recipeSummary = "two mechanical clicks and magazine slide noise"
	case "weapon_dry_fire":
		samples = synthClick(sampleRate, 0.045, 1850, seed)
		recipeSummary = "dry-fire metallic click"
	case "player_footstep":
		samples = synthFootstep(sampleRate, 0.12, 72, 900, seed)
		recipeSummary = "soft low-passed noise footfall with 72 Hz thump"
	case "player_jump":
		samples = synthSweep(sampleRate, 0.16, 210, 440, seed)
		recipeSummary = "short rising body movement sweep (210 Hz -> 440 Hz)"
	case "hit_marker":
		samples = synthHitMarker(sampleRate, 0.07, seed)
		recipeSummary = "crisp dual-tone hit confirmation (1900 Hz + 2600 Hz)"
	case "damage_taken":
		samples = synthDamage(sampleRate, 0.22, seed)
		recipeSummary = "low impact thud (62 Hz) with filtered noise"
	case "explosion":
		samples = synthExplosion(sampleRate, 0.80, seed)
		recipeSummary = "low-passed noise blast with 45 Hz boom and saturation"
	case "vehicle_engine":
		samples = synthEngineLoop(sampleRate, 1.0, 75)
		recipeSummary = "seamless loop of integer-cycle harmonics (75/150/225 Hz)"
	case "ambience_wind":
		samples = synthWindLoop(sampleRate, 1.0)
		recipeSummary = "seamless loop of integer-cycle sine partials with slow modulation"
	case "weapon_fire_carbine":
		samples = synthGunshot(sampleRate, 0.26, 110, 0.07, 1600, 0.045, seed)
		recipeSummary = "carbine noise burst + 110 Hz body thump"
	case "weapon_fire_pdw":
		samples = synthGunshot(sampleRate, 0.17, 165, 0.038, 2400, 0.028, seed)
		recipeSummary = "compact PDW high-frequency crack + 165 Hz body"
	case "weapon_fire_smg":
		samples = synthGunshot(sampleRate, 0.18, 155, 0.04, 2200, 0.03, seed)
		recipeSummary = "SMG short crack + 155 Hz body"
	case "weapon_fire_lsg":
		samples = synthGunshot(sampleRate, 0.38, 75, 0.09, 900, 0.08, seed)
		recipeSummary = "heavy LSG shotgun boom with wide noise tail"
	case "weapon_fire_lmg":
		samples = synthGunshot(sampleRate, 0.32, 88, 0.09, 1150, 0.06, seed)
		recipeSummary = "LMG heavy shot with 88 Hz body and longer tail"
	case "weapon_fire_dmr":
		samples = synthGunshot(sampleRate, 0.42, 80, 0.1, 1500, 0.07, seed)
		recipeSummary = "DMR sharp crack with 80 Hz body"
	case "weapon_fire_sniper":
		samples = synthGunshot(sampleRate, 0.65, 62, 0.14, 1000, 0.11, seed)
		recipeSummary = "sniper rifle crack with long decay and 62 Hz boom"
	case "weapon_switch":
		samples = synthTwoClicks(sampleRate, 0.22, 760, 1080, seed)
		recipeSummary = "weapon switch two-stage mechanical clack"
	case "weapon_ads":
		samples = synthClick(sampleRate, 0.05, 2400, seed)
		recipeSummary = "ADS sight click"
	case "player_footstep_alt":
		samples = synthFootstep(sampleRate, 0.11, 66, 1050, seed)
		recipeSummary = "alternate footfall low-passed noise with 66 Hz thump"
	case "player_sprint":
		samples = synthFootstep(sampleRate, 0.13, 80, 1400, seed)
		recipeSummary = "heavier sprint footfall with 80 Hz thump"
	case "player_land":
		samples = synthFootstep(sampleRate, 0.18, 58, 800, seed)
		recipeSummary = "landing thump with 58 Hz body"
	case "headshot_marker":
		samples = synthChime(sampleRate, 0.10, 2200, 3300, seed)
		recipeSummary = "bright headshot confirmation chime (2200/3300 Hz)"
	case "kill_confirm":
		samples = synthChime(sampleRate, 0.16, 1320, 1760, seed)
		recipeSummary = "kill confirmation two-tone chime (1320/1760 Hz)"
	case "player_death":
		samples = synthSweep(sampleRate, 0.55, 320, 90, seed)
		recipeSummary = "descending player death sweep (320 Hz -> 90 Hz)"
	case "bullet_impact_world":
		samples = synthFootstep(sampleRate, 0.09, 180, 3000, seed)
		recipeSummary = "hard surface bullet impact tick"
	case "bullet_impact_flesh":
		samples = synthFootstep(sampleRate, 0.08, 110, 700, seed)
		recipeSummary = "soft body bullet impact thud"
	case "grenade_throw":
		samples = synthSweep(sampleRate, 0.22, 500, 900, seed)
		recipeSummary = "grenade throw whoosh sweep (500 Hz -> 900 Hz)"
	case "grenade_bounce":
		samples = synthClick(sampleRate, 0.07, 1250, seed)
		recipeSummary = "grenade bounce metallic clink"
	case "medical_bandage_use":
		samples = synthSweep(sampleRate, 0.28, 300, 520, seed)
		recipeSummary = "bandage wrap rising sweep (300 Hz -> 520 Hz)"
	case "medical_revive":
		samples = synthTwoTone(sampleRate, 0.40, 440, 660, 10, seed)
		recipeSummary = "revive ascending reassuring tones (440 Hz -> 660 Hz)"
	case "medical_kit_place":
		samples = synthTwoClicks(sampleRate, 0.25, 540, 820, seed)
		recipeSummary = "medic kit placement two-part click"
	case "player_downed":
		samples = synthTwoTone(sampleRate, 0.45, 330, 220, 8, seed)
		recipeSummary = "downed warning descending tones (330 Hz -> 220 Hz)"
	case "part_damaged":
		samples = synthFootstep(sampleRate, 0.10, 95, 1500, seed)
		recipeSummary = "destructible part damaged impact"
	case "part_destroyed":
		samples = synthCrunch(sampleRate, 0.28, 900, 70, seed)
		recipeSummary = "destructible part destroyed crack and thud"
	case "structure_collapsed":
		samples = synthCollapse(sampleRate, 1.40, seed)
		recipeSummary = "building collapse low rumble with crackling debris"
	case "rubble_debris":
		samples = synthRubble(sampleRate, 1.0, seed)
		recipeSummary = "scattering rubble granular noise"
	case "vehicle_engine_heli":
		samples = synthRotorLoop(sampleRate, 1.0, 42)
		recipeSummary = "seamless helicopter rotor loop with 18 Hz blade modulation"
	case "vehicle_horn":
		samples = synthHorn(sampleRate, 0.55, 280, 350, seed)
		recipeSummary = "dual-tone vehicle horn (280/350 Hz)"
	case "vehicle_collision":
		samples = synthCrunch(sampleRate, 0.30, 700, 65, seed)
		recipeSummary = "vehicle collision crunch with 65 Hz thump"
	case "vehicle_weapon":
		samples = synthGunshot(sampleRate, 0.22, 120, 0.05, 1700, 0.035, seed)
		recipeSummary = "vehicle mounted weapon shot"
	case "ui_countdown":
		samples = synthChime(sampleRate, 0.12, 880, 880, seed)
		recipeSummary = "countdown tick tone (880 Hz)"
	case "ui_announce":
		samples = synthChime(sampleRate, 0.35, 523, 659, seed)
		recipeSummary = "announcement chime (523/659 Hz)"
	case "ui_capture":
		samples = synthChime(sampleRate, 0.45, 440, 660, seed)
		recipeSummary = "control point captured chime (440/660 Hz)"
	case "ui_score":
		samples = synthChime(sampleRate, 0.20, 988, 1319, seed)
		recipeSummary = "score chime (988/1319 Hz)"
	case "ui_match_end":
		samples = synthChime(sampleRate, 0.60, 392, 523, seed)
		recipeSummary = "match ended result chime (392/523 Hz)"
	default:
		samples = synthFallback(sampleRate, 0.15, spec.Category, seed)
		recipeSummary = "generic category-shaped DSP fallback"
	}

	clip := &Clip{SampleRate: sampleRate, Samples: samples}
	// Normalize to -1 dBFS so every generated asset has consistent headroom.
	if peak := clip.Peak(); peak > 0 {
		target := math.Pow(10, -1.0/20)
		applyGain(clip, target/peak)
	}
	steps := []ProcessingStep{
		{
			Step:    "procedural_dsp_synthesis",
			Summary: fmt.Sprintf("original deterministic DSP synthesis (recipe %s: %s); no external samples", recipe, recipeSummary),
		},
	}
	if !spec.Loop {
		fadeSamples := int(math.Round(0.002 * float64(sampleRate)))
		applyEdgeFades(clip.Samples, fadeSamples, fadeSamples)
		steps = append(steps, ProcessingStep{Step: "fade", Summary: "2ms cosine fade-in/out to avoid clicks"})
	}
	steps = append(steps,
		ProcessingStep{Step: "normalize_peak", Summary: "peak normalized to -1.0 dBFS"},
		ProcessingStep{Step: "encode_pcm16_wav", Summary: "encoded as 16-bit PCM mono WAV 22050 Hz"},
	)
	return clip, steps, nil
}

func synthClick(sr int, dur, freq float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		env := math.Exp(-t / 0.009)
		tone := math.Sin(2 * math.Pi * freq * t)
		noise := 0.35 * rng.nextFloat() * math.Exp(-t/0.002)
		out[i] = float32(0.9*env*tone + noise)
	}
	return out
}

func synthTwoTone(sr int, dur, f1, f2, crossMs float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	mid := n / 2
	cross := int(math.Round(crossMs / 1000 * float64(sr)))
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		var s float64
		if i < mid-cross {
			s = math.Sin(2 * math.Pi * f1 * t)
		} else if i >= mid+cross {
			s = math.Sin(2 * math.Pi * f2 * t)
		} else {
			w := float64(i-(mid-cross)) / float64(2*cross)
			s = math.Sin(2*math.Pi*f1*t)*(1-w) + math.Sin(2*math.Pi*f2*t)*w
		}
		env := math.Exp(-t / (dur * 0.55))
		attack := math.Min(1, float64(i)/(0.003*float64(sr)))
		out[i] = float32(s * env * attack * (0.98 + 0.02*rng.nextFloat()))
	}
	return out
}

func synthGunshot(sr int, dur, bodyFreq, bodyDecay, lpCutoff, noiseDecay float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	// One-pole low-pass filtering on noise.
	alpha := 1 - math.Exp(-2*math.Pi*lpCutoff/float64(sr))
	lp := 0.0
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		noise := rng.nextFloat()
		lp += alpha * (noise - lp)
		crack := 0.9 * lp * math.Exp(-t/noiseDecay)
		body := 0.65 * math.Sin(2*math.Pi*bodyFreq*t) * math.Exp(-t/bodyDecay)
		s := math.Tanh(2.2*(crack+body)) / math.Tanh(2.2)
		out[i] = float32(s)
	}
	return out
}

func synthReload(sr int, dur float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	events := []struct {
		at    float64
		freq  float64
		decay float64
		gain  float64
	}{
		{0.015, 920, 0.015, 0.75},
		{0.17, 680, 0.02, 0.85},
		{0.31, 1200, 0.01, 0.6},
	}
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		var s float64
		for _, e := range events {
			if t >= e.at {
				dt := t - e.at
				s += e.gain * math.Exp(-dt/e.decay) * math.Sin(2*math.Pi*e.freq*dt)
			}
		}
		// Magazine slide noise between clicks.
		if t > 0.06 && t < 0.18 {
			s += 0.12 * rng.nextFloat()
		}
		out[i] = float32(math.Tanh(s))
	}
	return out
}

func synthFootstep(sr int, dur, thumpFreq, lpCutoff float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	alpha := 1 - math.Exp(-2*math.Pi*lpCutoff/float64(sr))
	lp := 0.0
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		lp += alpha * (rng.nextFloat() - lp)
		env := math.Exp(-t / 0.035)
		thump := math.Sin(2*math.Pi*thumpFreq*t) * math.Exp(-t/0.045)
		out[i] = float32(env * (0.45*lp + 0.55*thump))
	}
	return out
}

func synthSweep(sr int, dur, f0, f1 float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	var phase float64
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		u := t / dur
		freq := f0 * math.Pow(f1/f0, u)
		phase += 2 * math.Pi * freq / float64(sr)
		env := math.Sin(math.Pi * u)
		s := 0.75*math.Sin(phase) + 0.12*rng.nextFloat()*env
		out[i] = float32(env * s)
	}
	return out
}

func synthHitMarker(sr int, dur float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		env := math.Exp(-t / 0.018)
		s := 0.5*math.Sin(2*math.Pi*1900*t) + 0.5*math.Sin(2*math.Pi*2600*t)
		out[i] = float32(env * s)
	}
	return out
}

func synthDamage(sr int, dur float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	alpha := 1 - math.Exp(-2*math.Pi*500/float64(sr))
	lp := 0.0
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		lp += alpha * (rng.nextFloat() - lp)
		env := math.Exp(-t / 0.06)
		s := 0.7*math.Sin(2*math.Pi*62*t)*env + 0.35*lp*math.Exp(-t/0.03)
		out[i] = float32(s)
	}
	return out
}

func synthExplosion(sr int, dur float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	alpha := 1 - math.Exp(-2*math.Pi*600/float64(sr))
	lp := 0.0
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		lp += alpha * (rng.nextFloat() - lp)
		noise := lp * math.Exp(-t/0.22)
		boom := math.Sin(2*math.Pi*45*t) * math.Exp(-t/0.28)
		s := math.Tanh(2.5*(0.8*noise+0.7*boom)) / math.Tanh(2.5)
		out[i] = float32(s)
	}
	return out
}

func synthEngineLoop(sr int, dur, baseFreq float64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		s := 0.5*math.Sin(2*math.Pi*baseFreq*t) +
			0.28*math.Sin(2*math.Pi*baseFreq*2*t) +
			0.14*math.Sin(2*math.Pi*baseFreq*3*t) +
			0.08*math.Sin(2*math.Pi*baseFreq*4*t)
		mod := 0.85 + 0.15*math.Sin(2*math.Pi*8*t)
		out[i] = float32(s * mod)
	}
	return out
}

func synthWindLoop(sr int, dur float64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		s := 0.45*math.Sin(2*math.Pi*110*t) +
			0.30*math.Sin(2*math.Pi*137*t) +
			0.18*math.Sin(2*math.Pi*183*t) +
			0.07*math.Sin(2*math.Pi*251*t)
		mod := 0.7 + 0.3*math.Sin(2*math.Pi*2*t)
		out[i] = float32(s * mod)
	}
	return out
}

func synthFallback(sr int, dur float64, category string, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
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
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		env := math.Min(1, t/0.003) * math.Exp(-t/(dur*0.4))
		s := math.Sin(2*math.Pi*freq*t) + 0.2*rng.nextFloat()
		out[i] = float32(env * s)
	}
	return out
}

func synthTwoClicks(sr int, dur, f1, f2 float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	events := []struct {
		at, freq, decay, gain float64
	}{
		{0.01, f1, 0.018, 0.8},
		{dur * 0.55, f2, 0.014, 0.7},
	}
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		var s float64
		for _, e := range events {
			if t >= e.at {
				dt := t - e.at
				s += e.gain * math.Exp(-dt/e.decay) * math.Sin(2*math.Pi*e.freq*dt)
			}
		}
		s += 0.08 * rng.nextFloat() * math.Exp(-t/(dur*0.5))
		out[i] = float32(math.Tanh(s))
	}
	return out
}

func synthChime(sr int, dur, f1, f2 float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		env := math.Exp(-t / (dur * 0.4))
		attack := math.Min(1, float64(i)/(0.002*float64(sr)))
		s := 0.55*math.Sin(2*math.Pi*f1*t) + 0.35*math.Sin(2*math.Pi*f2*t)
		if f1 == f2 {
			s = 0.8 * math.Sin(2*math.Pi*f1*t) * math.Exp(-t/0.04)
		}
		s += 0.02 * rng.nextFloat()
		out[i] = float32(s * env * attack)
	}
	return out
}

func synthCrunch(sr int, dur, lpCutoff, thumpFreq float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	alpha := 1 - math.Exp(-2*math.Pi*lpCutoff/float64(sr))
	lp := 0.0
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		lp += alpha * (rng.nextFloat() - lp)
		noise := lp * math.Exp(-t/0.06)
		thump := math.Sin(2*math.Pi*thumpFreq*t) * math.Exp(-t/0.08)
		s := math.Tanh(2.0*(0.9*noise+0.6*thump)) / math.Tanh(2.0)
		out[i] = float32(s)
	}
	return out
}

func synthCollapse(sr int, dur float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	alpha := 1 - math.Exp(-2*math.Pi*350/float64(sr))
	lp := 0.0
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		lp += alpha * (rng.nextFloat() - lp)
		env := math.Min(1, t/0.04) * math.Exp(-t/0.55)
		rumble := math.Sin(2*math.Pi*35*t) + 0.5*math.Sin(2*math.Pi*52*t)
		crackle := 0.35 * lp * math.Exp(-t/0.22)
		s := math.Tanh(2.2*(0.7*rumble*env+0.8*crackle)) / math.Tanh(2.2)
		out[i] = float32(s)
	}
	return out
}

func synthRubble(sr int, dur float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	rng := newRNG(seed)
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		env := math.Exp(-t / (dur * 0.35))
		// Sparse granular crackle decaying over time.
		grain := rng.nextFloat()
		if grain > 0.82 {
			grain *= env
		} else {
			grain *= 0.15 * env
		}
		out[i] = float32(grain)
	}
	return out
}

func synthRotorLoop(sr int, dur, baseFreq float64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		s := 0.45*math.Sin(2*math.Pi*baseFreq*t) +
			0.25*math.Sin(2*math.Pi*baseFreq*2*t) +
			0.12*math.Sin(2*math.Pi*baseFreq*3*t)
		blade := 0.65 + 0.35*math.Sin(2*math.Pi*18*t)
		out[i] = float32(s * blade)
	}
	return out
}

func synthHorn(sr int, dur, f1, f2 float64, seed uint64) []float32 {
	n := int(math.Round(dur * float64(sr)))
	out := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		attack := math.Min(1, t/0.02)
		release := math.Min(1, (dur-t)/0.05)
		env := attack * release
		s := 0.5*math.Sin(2*math.Pi*f1*t) +
			0.3*math.Sin(2*math.Pi*f2*t) +
			0.2*math.Sin(2*math.Pi*f1*2*t) +
			0.1*math.Sin(2*math.Pi*f2*2*t)
		out[i] = float32(math.Tanh(1.5*s) * env)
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
