package combat

import "encoding/json"

// EffectiveStatsWeapon is the compact authoritative effective-weapon payload
// appended to LoadoutState (field 17). It carries the gameplay parameters that
// the client displays and uses for first-person feedback so the client and
// server agree on base + attachment-modified values. Provenance fields
// (source/notes/allowedClasses/designParameters) are omitted to keep the
// reliable frame small.
type EffectiveStatsWeapon struct {
	ID                    string         `json:"id"`
	NumericID             uint32         `json:"numericId"`
	Name                  string         `json:"name"`
	Category              string         `json:"category"`
	Slot                  string         `json:"slot"`
	AudioSlot             string         `json:"audioSlot"`
	Damage                float64        `json:"damage"`
	FireRate              float64        `json:"fireRate"`
	MagazineSize          int            `json:"magazineSize"`
	ReserveAmmo           int            `json:"reserveAmmo"`
	ReloadTime            float64        `json:"reloadTime"`
	ADSTime               float64        `json:"adsTime"`
	SwitchTime            float64        `json:"switchTime"`
	MuzzleVelocity        float64        `json:"muzzleVelocity"`
	Lifetime              float64        `json:"lifetime"`
	MaxRange              float64        `json:"maxRange"`
	Gravity               float64        `json:"gravity"`
	Spread                Spread         `json:"spread"`
	Recoil                Recoil         `json:"recoil"`
	ArmorDamageMultiplier float64        `json:"armorDamageMultiplier"`
	HeadshotMultiplier    float64        `json:"headshotMultiplier"`
	LightArmorDamage      float64        `json:"lightArmorDamage"`
	HeavyArmorDamage      float64        `json:"heavyArmorDamage"`
	SoundSpread           float64        `json:"soundSpread"`
	LargeCaliber          bool           `json:"largeCaliber,omitempty"`
	Falloff               []FalloffPoint `json:"falloff"`
}

// EffectiveStats groups effective primary/secondary weapon stats.
type EffectiveStats struct {
	Primary   *EffectiveStatsWeapon `json:"primary,omitempty"`
	Secondary *EffectiveStatsWeapon `json:"secondary,omitempty"`
}

// EffectiveWeaponStats converts a combat weapon to its compact wire payload.
func EffectiveWeaponStats(w *Weapon) *EffectiveStatsWeapon {
	if w == nil {
		return nil
	}
	falloff := make([]FalloffPoint, len(w.Falloff))
	copy(falloff, w.Falloff)
	return &EffectiveStatsWeapon{
		ID:                    w.ID,
		NumericID:             w.NumericID,
		Name:                  w.Name,
		Category:              w.Category,
		Slot:                  w.Slot,
		AudioSlot:             w.AudioSlot,
		Damage:                w.Damage,
		FireRate:              w.FireRate,
		MagazineSize:          w.MagazineSize,
		ReserveAmmo:           w.ReserveAmmo,
		ReloadTime:            w.ReloadTime,
		ADSTime:               w.ADSTime,
		SwitchTime:            w.SwitchTime,
		MuzzleVelocity:        w.MuzzleVelocity,
		Lifetime:              w.Lifetime,
		MaxRange:              w.MaxRange,
		Gravity:               w.Gravity,
		Spread:                w.Spread,
		Recoil:                w.Recoil,
		ArmorDamageMultiplier: w.ArmorDamageMultiplier,
		HeadshotMultiplier:    w.HeadshotMultiplier,
		LightArmorDamage:      w.LightArmorDamage,
		HeavyArmorDamage:      w.HeavyArmorDamage,
		SoundSpread:           w.SoundSpread,
		LargeCaliber:          w.LargeCaliber,
		Falloff:               falloff,
	}
}

// BuildEffectiveStats builds the payload for a resolved loadout.
func BuildEffectiveStats(primary, secondary *Weapon) EffectiveStats {
	return EffectiveStats{
		Primary:   EffectiveWeaponStats(primary),
		Secondary: EffectiveWeaponStats(secondary),
	}
}

// MarshalEffectiveStats returns canonical JSON for LoadoutState.effectiveStats.
// Empty payloads return "".
func MarshalEffectiveStats(primary, secondary *Weapon) string {
	stats := BuildEffectiveStats(primary, secondary)
	if stats.Primary == nil && stats.Secondary == nil {
		return ""
	}
	data, err := json.Marshal(stats)
	if err != nil {
		return ""
	}
	return string(data)
}
