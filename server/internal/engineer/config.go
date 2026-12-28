// Package engineer implements the T23 Engineer toolchain configuration and
// deterministic RPG-7 projectile ballistics shared by the room simulation.
// All numeric values are tunable design parameters (shared/data/engineer.json).
package engineer

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
)

// FormatVersion is the supported engineer.json schema version.
const FormatVersion = 1

// FalloffPoint is one point of a normalized distance falloff curve.
type FalloffPoint struct {
	Fraction   float64 `json:"fraction"`
	Multiplier float64 `json:"multiplier"`
}

// Variant is one RPG-7 ammunition variant (HEAT/FRAG/TANDEM).
type Variant struct {
	ID               string         `json:"id"`
	Name             string         `json:"name"`
	AmmoType         string         `json:"ammoType"`
	MagazineSize     int            `json:"magazineSize"`
	ReserveAmmo      int            `json:"reserveAmmo"`
	MuzzleVelocity   float64        `json:"muzzleVelocity"`
	Gravity          float64        `json:"gravity"`
	Lifetime         float64        `json:"lifetime"`
	MaxRange         float64        `json:"maxRange"`
	ExplosionRadius  float64        `json:"explosionRadius"`
	ExplosionFalloff []FalloffPoint `json:"explosionFalloff"`
	PlayerDamage     float64        `json:"playerDamage"`
	StructureDamage  float64        `json:"structureDamage"`
	VehicleDamage    float64        `json:"vehicleDamage"`
	Notes            string         `json:"notes,omitempty"`
}

// RPG7 is the Engineer rocket launcher definition.
type RPG7 struct {
	ID             string    `json:"id"`
	Name           string    `json:"name"`
	NumericID      uint32    `json:"numericId"`
	RequiredClass  string    `json:"requiredClass"`
	Slot           string    `json:"slot"`
	AudioSlot      string    `json:"audioSlot"`
	FireRate       float64   `json:"fireRate"`
	ReloadTime     float64   `json:"reloadTime"`
	SwitchTime     float64   `json:"switchTime"`
	Spread         float64   `json:"spread"`
	DefaultVariant string    `json:"defaultVariant"`
	VariantOrder   []string  `json:"variantOrder"`
	Variants       []Variant `json:"variants"`
	byID           map[string]*Variant
}

// RepairTool is the Engineer repair tool definition.
type RepairTool struct {
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	RequiredClass   string   `json:"requiredClass"`
	Slot            string   `json:"slot"`
	Range           float64  `json:"range"`
	RatePerSecond   float64  `json:"ratePerSecond"`
	IntervalSeconds float64  `json:"intervalSeconds"`
	Targets         []string `json:"targets"`
	AudioSlot       string   `json:"audioSlot"`
}

// Config is the parsed engineer.json document.
type Config struct {
	FormatVersion    int        `json:"formatVersion"`
	Comment          string     `json:"comment,omitempty"`
	Source           string     `json:"source,omitempty"`
	DesignParameters []string   `json:"designParameters,omitempty"`
	RPG7             RPG7       `json:"rpg7"`
	RepairTool       RepairTool `json:"repairTool"`
}

// LoadConfig parses and validates an engineer.json document.
func LoadConfig(data []byte) (*Config, error) {
	var cfg Config
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		return nil, fmt.Errorf("engineer: decode config: %w", err)
	}
	if cfg.FormatVersion != FormatVersion {
		return nil, fmt.Errorf("engineer: unsupported formatVersion %d", cfg.FormatVersion)
	}
	if len(cfg.DesignParameters) == 0 || cfg.Source == "" {
		return nil, errors.New("engineer: source/designParameters annotations are required")
	}
	if cfg.RPG7.ID == "" || cfg.RPG7.NumericID == 0 {
		return nil, errors.New("engineer: rpg7 id/numericId required")
	}
	if cfg.RPG7.RequiredClass == "" || cfg.RPG7.FireRate <= 0 || cfg.RPG7.ReloadTime <= 0 {
		return nil, errors.New("engineer: rpg7 requiredClass/fireRate/reloadTime invalid")
	}
	if cfg.RPG7.NumericID < 100 || cfg.RPG7.NumericID > 999 {
		return nil, fmt.Errorf("engineer: rpg7 numericId %d out of reserved range", cfg.RPG7.NumericID)
	}
	if cfg.RPG7.Spread < 0 || !finite(cfg.RPG7.Spread) || cfg.RPG7.SwitchTime < 0 || !finite(cfg.RPG7.SwitchTime) {
		return nil, errors.New("engineer: rpg7 spread/switchTime invalid")
	}
	if len(cfg.RPG7.Variants) == 0 {
		return nil, errors.New("engineer: rpg7 has no variants")
	}
	cfg.RPG7.byID = make(map[string]*Variant, len(cfg.RPG7.Variants))
	for i := range cfg.RPG7.Variants {
		v := &cfg.RPG7.Variants[i]
		if err := validateVariant(v); err != nil {
			return nil, fmt.Errorf("engineer: variant %q: %w", v.ID, err)
		}
		if _, dup := cfg.RPG7.byID[v.ID]; dup {
			return nil, fmt.Errorf("engineer: duplicate variant %q", v.ID)
		}
		cfg.RPG7.byID[v.ID] = v
	}
	if _, ok := cfg.RPG7.byID[cfg.RPG7.DefaultVariant]; !ok {
		return nil, fmt.Errorf("engineer: defaultVariant %q not found", cfg.RPG7.DefaultVariant)
	}
	if len(cfg.RPG7.VariantOrder) == 0 {
		cfg.RPG7.VariantOrder = make([]string, 0, len(cfg.RPG7.Variants))
		for _, v := range cfg.RPG7.Variants {
			cfg.RPG7.VariantOrder = append(cfg.RPG7.VariantOrder, v.ID)
		}
	}
	seen := make(map[string]bool)
	for _, id := range cfg.RPG7.VariantOrder {
		if _, ok := cfg.RPG7.byID[id]; !ok {
			return nil, fmt.Errorf("engineer: variantOrder references unknown variant %q", id)
		}
		if seen[id] {
			return nil, fmt.Errorf("engineer: duplicate variantOrder %q", id)
		}
		seen[id] = true
	}
	if len(seen) != len(cfg.RPG7.Variants) {
		return nil, errors.New("engineer: variantOrder must list every variant")
	}
	rt := &cfg.RepairTool
	if rt.ID == "" || rt.RequiredClass == "" || rt.Range <= 0 || rt.RatePerSecond <= 0 || rt.IntervalSeconds <= 0 {
		return nil, errors.New("engineer: repairTool fields invalid")
	}
	if len(rt.Targets) == 0 {
		return nil, errors.New("engineer: repairTool targets required")
	}
	for _, t := range rt.Targets {
		if t != "vehicle" && t != "structure" {
			return nil, fmt.Errorf("engineer: unknown repair target %q", t)
		}
	}
	return &cfg, nil
}

func validateVariant(v *Variant) error {
	if v.ID == "" || v.Name == "" || v.AmmoType == "" {
		return errors.New("id/name/ammoType required")
	}
	if v.MagazineSize <= 0 || v.ReserveAmmo < 0 {
		return errors.New("invalid magazine/reserve ammo")
	}
	if v.MuzzleVelocity <= 0 || v.Gravity < 0 || v.Lifetime <= 0 || v.MaxRange <= 0 || v.ExplosionRadius <= 0 {
		return errors.New("projectile/explosion parameters must be positive")
	}
	if !finite(v.MuzzleVelocity) || !finite(v.Gravity) || !finite(v.Lifetime) || !finite(v.MaxRange) || !finite(v.ExplosionRadius) {
		return errors.New("non-finite projectile/explosion parameter")
	}
	if v.PlayerDamage <= 0 || v.StructureDamage <= 0 || v.VehicleDamage <= 0 {
		return errors.New("damage values must be positive")
	}
	if !finite(v.PlayerDamage) || !finite(v.StructureDamage) || !finite(v.VehicleDamage) {
		return errors.New("non-finite damage value")
	}
	if len(v.ExplosionFalloff) < 2 {
		return errors.New("explosionFalloff needs at least 2 points")
	}
	for i, p := range v.ExplosionFalloff {
		if p.Fraction < 0 || p.Fraction > 1 || !finite(p.Fraction) || p.Multiplier < 0 || !finite(p.Multiplier) {
			return fmt.Errorf("invalid explosionFalloff point %d", i)
		}
		if i > 0 && p.Fraction < v.ExplosionFalloff[i-1].Fraction {
			return errors.New("explosionFalloff fractions must be ascending")
		}
	}
	return nil
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// VariantByID returns an RPG variant by id.
func (r *RPG7) VariantByID(id string) (*Variant, bool) {
	if r == nil || r.byID == nil {
		return nil, false
	}
	v, ok := r.byID[id]
	return v, ok
}

// VariantIndex returns the stable index of a variant id, or -1.
func (r *RPG7) VariantIndex(id string) int {
	if r == nil {
		return -1
	}
	for i, v := range r.Variants {
		if v.ID == id {
			return i
		}
	}
	return -1
}

// VariantByIndex returns a variant by stable index.
func (r *RPG7) VariantByIndex(idx int) (*Variant, bool) {
	if r == nil || idx < 0 || idx >= len(r.Variants) {
		return nil, false
	}
	return &r.Variants[idx], true
}

// FalloffMultiplier evaluates a normalized falloff curve at fraction t.
func FalloffMultiplier(curve []FalloffPoint, t float64) float64 {
	if len(curve) == 0 {
		return 1
	}
	if t < 0 {
		t = 0
	}
	if t > 1 {
		t = 1
	}
	if t <= curve[0].Fraction {
		return curve[0].Multiplier
	}
	for i := 1; i < len(curve); i++ {
		a, b := curve[i-1], curve[i]
		if t <= b.Fraction {
			span := b.Fraction - a.Fraction
			if span <= 0 {
				return b.Multiplier
			}
			f := (t - a.Fraction) / span
			return a.Multiplier + (b.Multiplier-a.Multiplier)*f
		}
	}
	return curve[len(curve)-1].Multiplier
}

// ExplosionFactor returns the distance falloff multiplier at distance.
func (v *Variant) ExplosionFactor(distance float64) float64 {
	if v == nil || v.ExplosionRadius <= 0 || distance > v.ExplosionRadius+1e-9 {
		return 0
	}
	t := distance / v.ExplosionRadius
	if t < 0 {
		t = 0
	}
	return FalloffMultiplier(v.ExplosionFalloff, t)
}

// PlayerExplosionDamage returns configured player blast damage at distance
// (without LOS attenuation; the room applies destruction LOS multiplier).
func (v *Variant) PlayerExplosionDamage(distance float64) float64 {
	if v == nil {
		return 0
	}
	return v.PlayerDamage * v.ExplosionFactor(distance)
}

// StructureExplosionDamage returns configured structure blast base damage.
// T21 destruction applies its own material table and explosion curve.
func (v *Variant) StructureExplosionDamage() float64 {
	if v == nil {
		return 0
	}
	return v.StructureDamage
}

// LoadConfigFile reads shared/data/engineer.json.
func LoadConfigFile(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("engineer: read config %s: %w", path, err)
	}
	return LoadConfig(data)
}

// DefaultEngineerPath locates shared/data/engineer.json.
func DefaultEngineerPath() string {
	rel := filepath.Join("shared", "data", "engineer.json")
	candidates := []string{
		rel,
		filepath.Join("..", rel),
		filepath.Join("..", "..", rel),
		filepath.Join("..", "..", "..", rel),
		filepath.Join("/app", rel),
	}
	if _, file, _, ok := runtime.Caller(0); ok {
		root := filepath.Dir(file)
		for i := 0; i < 3; i++ {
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

// DefaultConfig loads the repository default engineer config (used by room).
func DefaultConfig() (*Config, error) {
	path := DefaultEngineerPath()
	if path == "" {
		return nil, errors.New("engineer: default engineer.json not found")
	}
	return LoadConfigFile(path)
}
