// Package destruction implements deterministic server-authoritative
// part-level destruction, explosion LOS attenuation and collapse/rubble rules.
//
// Every numeric parameter in shared/data/destruction.json is a tunable design
// parameter (BattleBit does not publish exact official values).
package destruction

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
)

// MaterialConfig is the per-material damage table entry.
type MaterialConfig struct {
	ProjectileMultiplier float64 `json:"projectileMultiplier"`
	ExplosionMultiplier  float64 `json:"explosionMultiplier"`
	FlatResistance       float64 `json:"flatResistance"`
}

// FalloffPoint is one point of the piecewise-linear explosion distance curve.
// Fraction is normalized distance/radius in [0,1].
type FalloffPoint struct {
	Fraction   float64 `json:"fraction"`
	Multiplier float64 `json:"multiplier"`
}

// ExplosionConfig configures the generic explosion API.
type ExplosionConfig struct {
	DefaultRadius        float64        `json:"defaultRadius"`
	DefaultDamage        float64        `json:"defaultDamage"`
	FalloffCurve         []FalloffPoint `json:"falloffCurve"`
	LosBlockedMultiplier float64        `json:"losBlockedMultiplier"`
}

// RubbleConfig controls simplified rubble collision box generation.
type RubbleConfig struct {
	HeightFraction     float64 `json:"heightFraction"`
	MinHeight          float64 `json:"minHeight"`
	MaxHeight          float64 `json:"maxHeight"`
	MaxFootprintExtent float64 `json:"maxFootprintExtent"`
}

// Config mirrors shared/data/destruction.json.
type Config struct {
	CollapseThreshold        float64                   `json:"collapseThreshold"`
	MinPartsForRatioCollapse int                       `json:"minPartsForRatioCollapse"`
	CriticalPartCollapse     bool                      `json:"criticalPartCollapse"`
	WeightedRatio            bool                      `json:"weightedRatio"`
	KeyframeIntervalTicks    uint32                    `json:"keyframeIntervalTicks"`
	Materials                map[string]MaterialConfig `json:"materials"`
	Explosion                ExplosionConfig           `json:"explosion"`
	Rubble                   RubbleConfig              `json:"rubble"`
}

// DefaultConfig returns the baseline destruction design parameters.
func DefaultConfig() Config {
	return Config{
		CollapseThreshold:        0.6,
		MinPartsForRatioCollapse: 2,
		CriticalPartCollapse:     true,
		WeightedRatio:            true,
		KeyframeIntervalTicks:    300,
		Materials: map[string]MaterialConfig{
			"concrete": {ProjectileMultiplier: 1.0, ExplosionMultiplier: 1.0, FlatResistance: 0},
			"wood":     {ProjectileMultiplier: 1.5, ExplosionMultiplier: 1.4, FlatResistance: 0},
			"metal":    {ProjectileMultiplier: 0.7, ExplosionMultiplier: 0.9, FlatResistance: 0},
			"foliage":  {ProjectileMultiplier: 1.5, ExplosionMultiplier: 1.5, FlatResistance: 0},
			"default":  {ProjectileMultiplier: 1.0, ExplosionMultiplier: 1.0, FlatResistance: 0},
		},
		Explosion: ExplosionConfig{
			DefaultRadius: 8,
			DefaultDamage: 150,
			FalloffCurve: []FalloffPoint{
				{Fraction: 0, Multiplier: 1.0},
				{Fraction: 0.5, Multiplier: 0.55},
				{Fraction: 1.0, Multiplier: 0.15},
			},
			LosBlockedMultiplier: 0.35,
		},
		Rubble: RubbleConfig{
			HeightFraction:     0.3,
			MinHeight:          0.6,
			MaxHeight:          1.6,
			MaxFootprintExtent: 12,
		},
	}
}

// Normalize fills zero/empty fields with defaults and validates the config.
func (c Config) Normalize() (Config, error) {
	d := DefaultConfig()
	if c.CollapseThreshold == 0 {
		c.CollapseThreshold = d.CollapseThreshold
	}
	if c.MinPartsForRatioCollapse == 0 {
		c.MinPartsForRatioCollapse = d.MinPartsForRatioCollapse
	}
	if c.KeyframeIntervalTicks == 0 {
		c.KeyframeIntervalTicks = d.KeyframeIntervalTicks
	}
	if len(c.Materials) == 0 {
		c.Materials = d.Materials
	} else {
		merged := make(map[string]MaterialConfig, len(d.Materials)+len(c.Materials))
		for k, v := range d.Materials {
			merged[k] = v
		}
		for k, v := range c.Materials {
			merged[k] = v
		}
		if _, ok := merged["default"]; !ok {
			merged["default"] = d.Materials["default"]
		}
		c.Materials = merged
	}
	if c.Explosion.DefaultRadius == 0 {
		c.Explosion.DefaultRadius = d.Explosion.DefaultRadius
	}
	if c.Explosion.DefaultDamage == 0 {
		c.Explosion.DefaultDamage = d.Explosion.DefaultDamage
	}
	if len(c.Explosion.FalloffCurve) == 0 {
		c.Explosion.FalloffCurve = d.Explosion.FalloffCurve
	}
	if c.Explosion.LosBlockedMultiplier == 0 {
		c.Explosion.LosBlockedMultiplier = d.Explosion.LosBlockedMultiplier
	}
	if c.Rubble.HeightFraction == 0 {
		c.Rubble.HeightFraction = d.Rubble.HeightFraction
	}
	if c.Rubble.MinHeight == 0 {
		c.Rubble.MinHeight = d.Rubble.MinHeight
	}
	if c.Rubble.MaxHeight == 0 {
		c.Rubble.MaxHeight = d.Rubble.MaxHeight
	}
	if c.Rubble.MaxFootprintExtent == 0 {
		c.Rubble.MaxFootprintExtent = d.Rubble.MaxFootprintExtent
	}
	if err := c.Validate(); err != nil {
		return c, err
	}
	return c, nil
}

// Validate checks parameter bounds.
func (c Config) Validate() error {
	if !finite(c.CollapseThreshold) || c.CollapseThreshold <= 0 || c.CollapseThreshold > 1 {
		return errors.New("destruction: collapseThreshold must be in (0,1]")
	}
	if c.MinPartsForRatioCollapse < 1 {
		return errors.New("destruction: minPartsForRatioCollapse must be >= 1")
	}
	if c.KeyframeIntervalTicks == 0 {
		return errors.New("destruction: keyframeIntervalTicks must be positive")
	}
	if len(c.Materials) == 0 {
		return errors.New("destruction: materials table is empty")
	}
	for name, m := range c.Materials {
		if !finite(m.ProjectileMultiplier) || !finite(m.ExplosionMultiplier) || !finite(m.FlatResistance) {
			return fmt.Errorf("destruction: material %q contains non-finite value", name)
		}
		if m.ProjectileMultiplier < 0 || m.ExplosionMultiplier < 0 || m.FlatResistance < 0 {
			return fmt.Errorf("destruction: material %q multipliers/resistance must not be negative", name)
		}
	}
	if !finite(c.Explosion.DefaultRadius) || c.Explosion.DefaultRadius <= 0 {
		return errors.New("destruction: explosion.defaultRadius must be positive")
	}
	if !finite(c.Explosion.DefaultDamage) || c.Explosion.DefaultDamage <= 0 {
		return errors.New("destruction: explosion.defaultDamage must be positive")
	}
	if !finite(c.Explosion.LosBlockedMultiplier) || c.Explosion.LosBlockedMultiplier < 0 || c.Explosion.LosBlockedMultiplier > 1 {
		return errors.New("destruction: explosion.losBlockedMultiplier must be in [0,1]")
	}
	if len(c.Explosion.FalloffCurve) == 0 {
		return errors.New("destruction: explosion falloffCurve is empty")
	}
	for i, p := range c.Explosion.FalloffCurve {
		if !finite(p.Fraction) || !finite(p.Multiplier) || p.Fraction < 0 || p.Fraction > 1 || p.Multiplier < 0 {
			return fmt.Errorf("destruction: invalid explosion falloff point %d", i)
		}
		if i > 0 && p.Fraction < c.Explosion.FalloffCurve[i-1].Fraction {
			return errors.New("destruction: explosion falloff fractions must be ascending")
		}
	}
	if !finite(c.Rubble.HeightFraction) || c.Rubble.HeightFraction <= 0 || c.Rubble.HeightFraction > 1 {
		return errors.New("destruction: rubble.heightFraction must be in (0,1]")
	}
	if !finite(c.Rubble.MinHeight) || c.Rubble.MinHeight < 0 {
		return errors.New("destruction: rubble.minHeight must not be negative")
	}
	if !finite(c.Rubble.MaxHeight) || c.Rubble.MaxHeight < c.Rubble.MinHeight {
		return errors.New("destruction: rubble.maxHeight must be >= minHeight")
	}
	if !finite(c.Rubble.MaxFootprintExtent) || c.Rubble.MaxFootprintExtent <= 0 {
		return errors.New("destruction: rubble.maxFootprintExtent must be positive")
	}
	return nil
}

// Overlay applies non-zero override fields on top of base. Bool flags can only
// be enabled through an overlay; use LoadConfigFile for an explicit false.
func (c Config) Overlay(override Config) Config {
	if override.CollapseThreshold != 0 {
		c.CollapseThreshold = override.CollapseThreshold
	}
	if override.MinPartsForRatioCollapse != 0 {
		c.MinPartsForRatioCollapse = override.MinPartsForRatioCollapse
	}
	if override.CriticalPartCollapse {
		c.CriticalPartCollapse = true
	}
	if override.WeightedRatio {
		c.WeightedRatio = true
	}
	if override.KeyframeIntervalTicks != 0 {
		c.KeyframeIntervalTicks = override.KeyframeIntervalTicks
	}
	if len(override.Materials) > 0 {
		if c.Materials == nil {
			c.Materials = make(map[string]MaterialConfig)
		}
		for k, v := range override.Materials {
			c.Materials[k] = v
		}
	}
	if override.Explosion.DefaultRadius != 0 {
		c.Explosion.DefaultRadius = override.Explosion.DefaultRadius
	}
	if override.Explosion.DefaultDamage != 0 {
		c.Explosion.DefaultDamage = override.Explosion.DefaultDamage
	}
	if override.Explosion.LosBlockedMultiplier != 0 {
		c.Explosion.LosBlockedMultiplier = override.Explosion.LosBlockedMultiplier
	}
	if len(override.Explosion.FalloffCurve) > 0 {
		c.Explosion.FalloffCurve = append([]FalloffPoint(nil), override.Explosion.FalloffCurve...)
	}
	if override.Rubble.HeightFraction != 0 {
		c.Rubble.HeightFraction = override.Rubble.HeightFraction
	}
	if override.Rubble.MinHeight != 0 {
		c.Rubble.MinHeight = override.Rubble.MinHeight
	}
	if override.Rubble.MaxHeight != 0 {
		c.Rubble.MaxHeight = override.Rubble.MaxHeight
	}
	if override.Rubble.MaxFootprintExtent != 0 {
		c.Rubble.MaxFootprintExtent = override.Rubble.MaxFootprintExtent
	}
	return c
}

// LoadConfigFile reads and normalizes a destruction JSON file. Missing fields
// keep their defaults; an explicit false for criticalPartCollapse/weightedRatio
// overrides the default true.
func LoadConfigFile(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}, fmt.Errorf("destruction: read %s: %w", path, err)
	}
	cfg := DefaultConfig()
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Config{}, fmt.Errorf("destruction: decode %s: %w", path, err)
	}
	return cfg.Normalize()
}

// FindConfigPath locates shared/data/destruction.json across common working
// directories and source-tree layouts.
func FindConfigPath() string {
	rel := filepath.Join("shared", "data", "destruction.json")
	candidates := []string{
		rel,
		filepath.Join("..", rel),
		filepath.Join("..", "..", rel),
		filepath.Join("..", "..", "..", rel),
		filepath.Join("/app", rel),
	}
	if _, file, _, ok := runtime.Caller(0); ok {
		root := filepath.Dir(file)
		for i := 0; i < 4; i++ {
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

func finite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}
