package combat

import "math"

// FalloffMultiplier evaluates the piecewise-linear distance falloff curve.
// Distances before the first point use the first multiplier; distances after
// the last point clamp to the last multiplier.
func FalloffMultiplier(w *Weapon, distance float64) float64 {
	if w == nil || len(w.Falloff) == 0 {
		return 1
	}
	if distance <= w.Falloff[0].Distance {
		return w.Falloff[0].Multiplier
	}
	for i := 1; i < len(w.Falloff); i++ {
		a, b := w.Falloff[i-1], w.Falloff[i]
		if distance <= b.Distance {
			span := b.Distance - a.Distance
			if span <= 0 {
				return b.Multiplier
			}
			t := (distance - a.Distance) / span
			return a.Multiplier + (b.Multiplier-a.Multiplier)*t
		}
	}
	return w.Falloff[len(w.Falloff)-1].Multiplier
}

// RawDamage computes base * falloff * headshot multiplier before rounding.
func RawDamage(w *Weapon, distance float64, headshot bool) float64 {
	if w == nil {
		return 0
	}
	d := w.Damage * FalloffMultiplier(w, distance)
	if headshot {
		d *= w.HeadshotMultiplier
	}
	return d
}

// DamageResult is the deterministic outcome of applying one bullet to a
// player's armor/health pools. Armor is consumed before health.
type DamageResult struct {
	Damage       int // final rounded incoming damage
	ArmorDamage  int // armor points removed
	HealthDamage int // health points removed
	NewArmor     uint8
	NewHealth    uint8
	Headshot     bool
	Killed       bool
	Falloff      float64
}

// ApplyDamage computes and applies the damage formula. Rounded total damage is
// applied to armor first (scaled by Weapon.ArmorDamageMultiplier); overflow is
// applied to health. Damage is clamped to non-negative values.
func ApplyDamage(w *Weapon, distance float64, headshot bool, health, armor uint8) DamageResult {
	return ApplyDamageWithReduction(w, distance, headshot, health, armor, 0)
}

// ApplyDamageWithReduction is ApplyDamage with an optional armor/class damage
// reduction multiplier in [0, 0.9) applied to incoming damage before the armor
// pool absorbs it (T17 armor option design parameter). Passing 0 matches the
// legacy formula exactly.
func ApplyDamageWithReduction(w *Weapon, distance float64, headshot bool, health, armor uint8, reduction float64) DamageResult {
	return applyDamageScaled(w, distance, headshot, health, armor, reduction, 1)
}

// ApplyDamageWithReductionScaled applies ApplyDamageWithReduction and then an
// extra multiplicative scale in [0, 1] (T25 Riot Shield frontal reduction).
// Passing scale=1 matches ApplyDamageWithReduction exactly.
func ApplyDamageWithReductionScaled(w *Weapon, distance float64, headshot bool, health, armor uint8, reduction float64, scale float64) DamageResult {
	if scale < 0 {
		scale = 0
	}
	if scale > 1 {
		scale = 1
	}
	return applyDamageScaled(w, distance, headshot, health, armor, reduction, scale)
}

func applyDamageScaled(w *Weapon, distance float64, headshot bool, health, armor uint8, reduction float64, scale float64) DamageResult {
	res := DamageResult{NewArmor: armor, NewHealth: health, Headshot: headshot}
	if w == nil {
		return res
	}
	if reduction < 0 {
		reduction = 0
	}
	if reduction > 0.9 {
		reduction = 0.9
	}
	if scale < 0 {
		scale = 0
	}
	if scale > 1 {
		scale = 1
	}
	res.Falloff = FalloffMultiplier(w, distance)
	raw := RawDamage(w, distance, headshot)
	if reduction > 0 {
		raw *= 1 - reduction
	}
	if scale < 1 {
		raw *= scale
	}
	total := int(math.Round(raw))
	if total < 0 {
		total = 0
	}
	if reduction > 0 && total == 0 && raw > 0 {
		total = 1
	}
	res.Damage = total
	if total == 0 {
		return res
	}
	remaining := total
	armorLeft := int(armor)
	if armorLeft > 0 {
		armorHit := int(math.Round(float64(total) * w.ArmorDamageMultiplier))
		if armorHit < 0 {
			armorHit = 0
		}
		absorbed := armorHit
		if absorbed > armorLeft {
			absorbed = armorLeft
		}
		if absorbed > 0 {
			// Convert armor points back into neutralized incoming damage.
			neutralized := int(math.Round(float64(absorbed) / w.ArmorDamageMultiplier))
			if neutralized > remaining {
				neutralized = remaining
			}
			remaining -= neutralized
		}
		armorLeft -= absorbed
		if armorLeft < 0 {
			armorLeft = 0
		}
	}
	healthLeft := int(health)
	if remaining > 0 {
		healthLeft -= remaining
		if healthLeft < 0 {
			healthLeft = 0
		}
	}
	res.ArmorDamage = int(armor) - armorLeft
	res.HealthDamage = int(health) - healthLeft
	res.NewArmor = uint8(armorLeft)
	res.NewHealth = uint8(healthLeft)
	res.Killed = healthLeft == 0 && int(health) > 0
	return res
}
