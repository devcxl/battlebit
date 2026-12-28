// Package medical holds configuration and pure helpers for the T20 medical
// system: downed/bleeding, drag, bandage revive/self-heal, Medic Kit and
// deployable healing packs. All numeric values are tunable design parameters.
package medical

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
)

const FormatVersion = 1

// Config contains all medical/downed/spawn design parameters. JSON field
// names are shared with shared/data/medical.json.
type Config struct {
	FormatVersion int `json:"formatVersion"`

	BleedDurationSeconds   float64 `json:"bleedDurationSeconds"`
	ReviveSeconds          float64 `json:"reviveSeconds"`
	ReviveHealth           uint8   `json:"reviveHealth"`
	ReviveRange            float64 `json:"reviveRange"`
	BandageSelfHeal        uint8   `json:"bandageSelfHeal"`
	BandageSelfSeconds     float64 `json:"bandageSelfSeconds"`
	BandageCooldownSeconds float64 `json:"bandageCooldownSeconds"`

	DragRange           float64 `json:"dragRange"`
	DragBreakDistance   float64 `json:"dragBreakDistance"`
	DragSpeedMultiplier float64 `json:"dragSpeedMultiplier"`

	MedicKitHealPerSecond      float64 `json:"medicKitHealPerSecond"`
	MedicKitRange              float64 `json:"medicKitRange"`
	MedicKitDurationSeconds    float64 `json:"medicKitDurationSeconds"`
	MedicKitCooldownSeconds    float64 `json:"medicKitCooldownSeconds"`
	MedicKitPlaceHealPerSecond float64 `json:"medicKitPlaceHealPerSecond"`
	MedicKitPlaceRadius        float64 `json:"medicKitPlaceRadius"`
	MedicKitPlaceDurationSecs  float64 `json:"medicKitPlaceDurationSeconds"`
	MedicKitPlaceCooldownSecs  float64 `json:"medicKitPlaceCooldownSeconds"`
	MedicKitMaxActive          int     `json:"medicKitMaxActive"`
	MedicKitHealth             uint16  `json:"medicKitHealth"`

	SquadSpawnCombatBlockSeconds float64 `json:"squadSpawnCombatBlockSeconds"`
	SquadSpawnBlockWhileBusy     bool    `json:"squadSpawnBlockWhileBusy"`
	// T28 squad spawn beacon design parameters.
	SquadBeaconCooldownSeconds float64 `json:"squadBeaconCooldownSeconds"`
	SquadBeaconHealth          int     `json:"squadBeaconHealth"`
	SquadBeaconLifetimeSeconds float64 `json:"squadBeaconLifetimeSeconds"` // 0 = no natural expiry
	SquadBeaconPlaceRange      float64 `json:"squadBeaconPlaceRange"`
	SquadBeaconRadius          float64 `json:"squadBeaconRadius"`
	SquadBeaconHeight          float64 `json:"squadBeaconHeight"`
	BeaconDemo                 bool    `json:"beaconDemo"`
	VehicleDemo                  bool    `json:"vehicleDemo"`
}

// DefaultConfig returns documented baseline design parameters matching
// shared/data/medical.json.
func DefaultConfig() Config {
	return Config{
		FormatVersion:                FormatVersion,
		BleedDurationSeconds:         30,
		ReviveSeconds:                4,
		ReviveHealth:                 50,
		ReviveRange:                  3,
		BandageSelfHeal:              40,
		BandageSelfSeconds:           2,
		BandageCooldownSeconds:       1,
		DragRange:                    3,
		DragBreakDistance:            5,
		DragSpeedMultiplier:          0.55,
		MedicKitHealPerSecond:        10,
		MedicKitRange:                6,
		MedicKitDurationSeconds:      15,
		MedicKitCooldownSeconds:      15,
		MedicKitPlaceHealPerSecond:   15,
		MedicKitPlaceRadius:          5,
		MedicKitPlaceDurationSecs:    30,
		MedicKitPlaceCooldownSecs:    15,
		MedicKitMaxActive:            2,
		MedicKitHealth:               100,
		SquadSpawnCombatBlockSeconds: 0,
		SquadSpawnBlockWhileBusy:     true,
		SquadBeaconCooldownSeconds:   120,
		SquadBeaconHealth:            150,
		SquadBeaconLifetimeSeconds:   0,
		SquadBeaconPlaceRange:        3,
		SquadBeaconRadius:            0.5,
		SquadBeaconHeight:            1.5,
		BeaconDemo:                   false,
		VehicleDemo:                  false,
	}
}

// Normalize fills missing numeric fields with defaults and validates bounds.
func (c Config) Normalize() (Config, error) {
	d := DefaultConfig()
	if c.FormatVersion == 0 {
		c.FormatVersion = d.FormatVersion
	}
	if c.FormatVersion != FormatVersion {
		return c, fmt.Errorf("medical: unsupported formatVersion %d", c.FormatVersion)
	}
	if c.BleedDurationSeconds == 0 {
		c.BleedDurationSeconds = d.BleedDurationSeconds
	}
	if c.ReviveSeconds == 0 {
		c.ReviveSeconds = d.ReviveSeconds
	}
	if c.ReviveHealth == 0 {
		c.ReviveHealth = d.ReviveHealth
	}
	if c.ReviveRange == 0 {
		c.ReviveRange = d.ReviveRange
	}
	if c.BandageSelfHeal == 0 {
		c.BandageSelfHeal = d.BandageSelfHeal
	}
	if c.BandageSelfSeconds == 0 {
		c.BandageSelfSeconds = d.BandageSelfSeconds
	}
	if c.BandageCooldownSeconds == 0 {
		c.BandageCooldownSeconds = d.BandageCooldownSeconds
	}
	if c.DragRange == 0 {
		c.DragRange = d.DragRange
	}
	if c.DragBreakDistance == 0 {
		c.DragBreakDistance = d.DragBreakDistance
	}
	if c.DragSpeedMultiplier == 0 {
		c.DragSpeedMultiplier = d.DragSpeedMultiplier
	}
	if c.MedicKitHealPerSecond == 0 {
		c.MedicKitHealPerSecond = d.MedicKitHealPerSecond
	}
	if c.MedicKitRange == 0 {
		c.MedicKitRange = d.MedicKitRange
	}
	if c.MedicKitDurationSeconds == 0 {
		c.MedicKitDurationSeconds = d.MedicKitDurationSeconds
	}
	if c.MedicKitCooldownSeconds == 0 {
		c.MedicKitCooldownSeconds = d.MedicKitCooldownSeconds
	}
	if c.MedicKitPlaceHealPerSecond == 0 {
		c.MedicKitPlaceHealPerSecond = d.MedicKitPlaceHealPerSecond
	}
	if c.MedicKitPlaceRadius == 0 {
		c.MedicKitPlaceRadius = d.MedicKitPlaceRadius
	}
	if c.MedicKitPlaceDurationSecs == 0 {
		c.MedicKitPlaceDurationSecs = d.MedicKitPlaceDurationSeconds()
	}
	if c.MedicKitPlaceCooldownSecs == 0 {
		c.MedicKitPlaceCooldownSecs = d.MedicKitPlaceCooldownSecs
	}
	if c.MedicKitMaxActive == 0 {
		c.MedicKitMaxActive = d.MedicKitMaxActive
	}
	if c.MedicKitHealth == 0 {
		c.MedicKitHealth = d.MedicKitHealth
	}
	if c.SquadBeaconCooldownSeconds == 0 {
		c.SquadBeaconCooldownSeconds = d.SquadBeaconCooldownSeconds
	}
	if c.SquadBeaconHealth == 0 {
		c.SquadBeaconHealth = d.SquadBeaconHealth
	}
	if c.SquadBeaconPlaceRange == 0 {
		c.SquadBeaconPlaceRange = d.SquadBeaconPlaceRange
	}
	if c.SquadBeaconRadius == 0 {
		c.SquadBeaconRadius = d.SquadBeaconRadius
	}
	if c.SquadBeaconHeight == 0 {
		c.SquadBeaconHeight = d.SquadBeaconHeight
	}
	if err := c.Validate(); err != nil {
		return c, err
	}
	return c, nil
}

// MedicKitPlaceDurationSeconds is a small helper kept for readability.
func (c Config) MedicKitPlaceDurationSeconds() float64 {
	return DefaultConfig().MedicKitPlaceDurationSecs
}

// Validate checks parameter bounds.
func (c Config) Validate() error {
	positive := []struct {
		name string
		v    float64
	}{
		{"bleedDurationSeconds", c.BleedDurationSeconds},
		{"reviveSeconds", c.ReviveSeconds},
		{"reviveRange", c.ReviveRange},
		{"bandageSelfSeconds", c.BandageSelfSeconds},
		{"dragRange", c.DragRange},
		{"dragBreakDistance", c.DragBreakDistance},
		{"medicKitHealPerSecond", c.MedicKitHealPerSecond},
		{"medicKitRange", c.MedicKitRange},
		{"medicKitDurationSeconds", c.MedicKitDurationSeconds},
		{"medicKitPlaceHealPerSecond", c.MedicKitPlaceHealPerSecond},
		{"medicKitPlaceRadius", c.MedicKitPlaceRadius},
		{"medicKitPlaceDurationSeconds", c.MedicKitPlaceDurationSecs},
		{"squadBeaconCooldownSeconds", c.SquadBeaconCooldownSeconds},
		{"squadBeaconPlaceRange", c.SquadBeaconPlaceRange},
		{"squadBeaconRadius", c.SquadBeaconRadius},
		{"squadBeaconHeight", c.SquadBeaconHeight},
	}
	for _, item := range positive {
		if item.v <= 0 {
			return fmt.Errorf("medical: %s must be positive", item.name)
		}
	}
	if c.DragSpeedMultiplier <= 0 || c.DragSpeedMultiplier > 1 {
		return errors.New("medical: dragSpeedMultiplier must be in (0,1]")
	}
	if c.DragBreakDistance < c.DragRange {
		return errors.New("medical: dragBreakDistance must be >= dragRange")
	}
	if c.BandageCooldownSeconds < 0 || c.MedicKitCooldownSeconds < 0 || c.MedicKitPlaceCooldownSecs < 0 ||
		c.SquadSpawnCombatBlockSeconds < 0 {
		return errors.New("medical: cooldown/block durations must not be negative")
	}
	if c.MedicKitMaxActive < 1 {
		return errors.New("medical: medicKitMaxActive must be >= 1")
	}
	if c.MedicKitHealth == 0 {
		return errors.New("medical: medicKitHealth must be positive")
	}
	if c.SquadBeaconHealth <= 0 {
		return errors.New("medical: squadBeaconHealth must be positive")
	}
	if c.SquadBeaconLifetimeSeconds < 0 {
		return errors.New("medical: squadBeaconLifetimeSeconds must not be negative")
	}
	return nil
}

// Overlay applies non-zero override fields on top of base. Boolean overrides
// can only be enabled (false leaves base unchanged).
func (c Config) Overlay(o Config) Config {
	if o.BleedDurationSeconds != 0 {
		c.BleedDurationSeconds = o.BleedDurationSeconds
	}
	if o.ReviveSeconds != 0 {
		c.ReviveSeconds = o.ReviveSeconds
	}
	if o.ReviveHealth != 0 {
		c.ReviveHealth = o.ReviveHealth
	}
	if o.ReviveRange != 0 {
		c.ReviveRange = o.ReviveRange
	}
	if o.BandageSelfHeal != 0 {
		c.BandageSelfHeal = o.BandageSelfHeal
	}
	if o.BandageSelfSeconds != 0 {
		c.BandageSelfSeconds = o.BandageSelfSeconds
	}
	if o.BandageCooldownSeconds != 0 {
		c.BandageCooldownSeconds = o.BandageCooldownSeconds
	}
	if o.DragRange != 0 {
		c.DragRange = o.DragRange
	}
	if o.DragBreakDistance != 0 {
		c.DragBreakDistance = o.DragBreakDistance
	}
	if o.DragSpeedMultiplier != 0 {
		c.DragSpeedMultiplier = o.DragSpeedMultiplier
	}
	if o.MedicKitHealPerSecond != 0 {
		c.MedicKitHealPerSecond = o.MedicKitHealPerSecond
	}
	if o.MedicKitRange != 0 {
		c.MedicKitRange = o.MedicKitRange
	}
	if o.MedicKitDurationSeconds != 0 {
		c.MedicKitDurationSeconds = o.MedicKitDurationSeconds
	}
	if o.MedicKitCooldownSeconds != 0 {
		c.MedicKitCooldownSeconds = o.MedicKitCooldownSeconds
	}
	if o.MedicKitPlaceHealPerSecond != 0 {
		c.MedicKitPlaceHealPerSecond = o.MedicKitPlaceHealPerSecond
	}
	if o.MedicKitPlaceRadius != 0 {
		c.MedicKitPlaceRadius = o.MedicKitPlaceRadius
	}
	if o.MedicKitPlaceDurationSecs != 0 {
		c.MedicKitPlaceDurationSecs = o.MedicKitPlaceDurationSecs
	}
	if o.MedicKitPlaceCooldownSecs != 0 {
		c.MedicKitPlaceCooldownSecs = o.MedicKitPlaceCooldownSecs
	}
	if o.MedicKitMaxActive != 0 {
		c.MedicKitMaxActive = o.MedicKitMaxActive
	}
	if o.MedicKitHealth != 0 {
		c.MedicKitHealth = o.MedicKitHealth
	}
	if o.SquadSpawnCombatBlockSeconds != 0 {
		c.SquadSpawnCombatBlockSeconds = o.SquadSpawnCombatBlockSeconds
	}
	if o.SquadSpawnBlockWhileBusy {
		c.SquadSpawnBlockWhileBusy = true
	}
	if o.SquadBeaconCooldownSeconds != 0 {
		c.SquadBeaconCooldownSeconds = o.SquadBeaconCooldownSeconds
	}
	if o.SquadBeaconHealth != 0 {
		c.SquadBeaconHealth = o.SquadBeaconHealth
	}
	if o.SquadBeaconLifetimeSeconds != 0 {
		c.SquadBeaconLifetimeSeconds = o.SquadBeaconLifetimeSeconds
	}
	if o.SquadBeaconPlaceRange != 0 {
		c.SquadBeaconPlaceRange = o.SquadBeaconPlaceRange
	}
	if o.SquadBeaconRadius != 0 {
		c.SquadBeaconRadius = o.SquadBeaconRadius
	}
	if o.SquadBeaconHeight != 0 {
		c.SquadBeaconHeight = o.SquadBeaconHeight
	}
	if o.BeaconDemo {
		c.BeaconDemo = true
	}
	if o.VehicleDemo {
		c.VehicleDemo = true
	}
	return c
}

// LoadConfigFile reads and normalizes shared/data/medical.json.
func LoadConfigFile(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}, fmt.Errorf("medical: read %s: %w", path, err)
	}
	cfg := DefaultConfig()
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Config{}, fmt.Errorf("medical: decode %s: %w", path, err)
	}
	return cfg.Normalize()
}

// FindConfigPath locates shared/data/medical.json across common working
// directories and source-tree layouts.
func FindConfigPath() string {
	rel := filepath.Join("shared", "data", "medical.json")
	candidates := []string{
		rel,
		filepath.Join("..", rel),
		filepath.Join("..", "..", rel),
		filepath.Join("..", "..", "..", rel),
		filepath.Join("/app", rel),
	}
	if _, file, _, ok := runtime.Caller(0); ok {
		root := filepath.Dir(file)
		for i := 0; i < 5; i++ {
			root = filepath.Dir(root)
		}
		candidates = append(candidates, filepath.Join(root, rel))
	}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

// Ticks converts seconds to whole room ticks (rounded up, deterministic).
func Ticks(seconds float64, tickRate int) uint32 {
	if seconds <= 0 {
		return 0
	}
	if tickRate <= 0 {
		tickRate = 60
	}
	t := seconds * float64(tickRate)
	// Avoid floating point ceilings for exact multiples (e.g. 2.0*60).
	rounded := float64(int64(t))
	if t-rounded > 1e-9 {
		return uint32(rounded) + 1
	}
	return uint32(rounded)
}
