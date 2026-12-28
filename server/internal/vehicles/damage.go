package vehicles

import "math"

// ArmorMultiplier returns the incoming damage multiplier for an armor class.
// Values are tunable design parameters; only the interface is exercised in T30
// and full anti-vehicle balance lands in T31.
func ArmorMultiplier(class ArmorClass) float64 {
	switch class {
	case ArmorHeavy:
		return 0.5
	default:
		return 1.0
	}
}

// ApplyArmor converts raw incoming damage into final vehicle health damage.
func ApplyArmor(rawDamage float64, class ArmorClass) int {
	if rawDamage <= 0 || math.IsNaN(rawDamage) || math.IsInf(rawDamage, 0) {
		return 0
	}
	return int(math.Round(rawDamage * ArmorMultiplier(class)))
}
