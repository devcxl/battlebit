// Package placeables loads shared/data/placeables.json and exposes the
// tunable design parameters for C4, anti-vehicle mines and fortifications.
package placeables

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// FormatVersion is the supported placeables.json schema version.
const FormatVersion = 1

// ClassesConfig lists allowed player classes per placeable family. Values
// follow shared/data/classes.json gadget/tool pools (Engineer: c4/landmine/
// repair_tool; Support: large_hesco_wall/sandbag + build passive).
type ClassesConfig struct {
	C4            []string `json:"c4"`
	Mine          []string `json:"mine"`
	Fortification []string `json:"fortification"`
	Repair        []string `json:"repair"`
}

// C4Config carries all C4 design parameters.
type C4Config struct {
	ID                      string   `json:"id"`
	DisplayName             string   `json:"displayName"`
	MaxPerPlayer            int      `json:"maxPerPlayer"`
	MaxPerTeam              int      `json:"maxPerTeam"`
	CooldownSeconds         float64  `json:"cooldownSeconds"`
	StickRange              float64  `json:"stickRange"`
	MinDistance             float64  `json:"minDistance"`
	AllowedSurfaces         []string `json:"allowedSurfaces"`
	Health                  int      `json:"health"`
	Material                string   `json:"material"`
	DetonateCooldownSeconds float64  `json:"detonateCooldownSeconds"`
	ExplosionRadius         float64  `json:"explosionRadius"`
	ExplosionDamage         float64  `json:"explosionDamage"`
	VehicleDamage           float64  `json:"vehicleDamage"`
	ClearOnOwnerDeath       bool     `json:"clearOnOwnerDeath"`
	DesignParameters        []string `json:"designParameters"`
}

// MineConfig carries all anti-vehicle mine design parameters.
type MineConfig struct {
	ID                    string   `json:"id"`
	DisplayName           string   `json:"displayName"`
	MaxPerPlayer          int      `json:"maxPerPlayer"`
	MaxPerTeam            int      `json:"maxPerTeam"`
	CooldownSeconds       float64  `json:"cooldownSeconds"`
	PlaceDistance         float64  `json:"placeDistance"`
	MinDistance           float64  `json:"minDistance"`
	Health                int      `json:"health"`
	Material              string   `json:"material"`
	TriggerRadius         float64  `json:"triggerRadius"`
	TriggerOnVehiclesOnly bool     `json:"triggerOnVehiclesOnly"`
	ExplosionRadius       float64  `json:"explosionRadius"`
	ExplosionDamage       float64  `json:"explosionDamage"`
	VehicleDamage         float64  `json:"vehicleDamage"`
	ClearOnOwnerDeath     bool     `json:"clearOnOwnerDeath"`
	DesignParameters      []string `json:"designParameters"`
}

// RepairConfig controls repair start cooldown and progress event cadence.
type RepairConfig struct {
	StartCooldownSeconds  float64  `json:"startCooldownSeconds"`
	ProgressIntervalTicks uint32   `json:"progressIntervalTicks"`
	DesignParameters      []string `json:"designParameters"`
}

// PlacementConfig controls global placement validation tolerances.
type PlacementConfig struct {
	MaxGroundHeightDiff float64  `json:"maxGroundHeightDiff"`
	MinSeparation       float64  `json:"minSeparation"`
	DesignParameters    []string `json:"designParameters"`
}

// RubbleConfig controls placeable fortification rubble box generation
// (shared by server and client so visuals/collision stay aligned).
type RubbleConfig struct {
	HeightFraction float64 `json:"heightFraction"`
	MinHeight      float64 `json:"minHeight"`
	MaxHeight      float64 `json:"maxHeight"`
}

// FortificationDef describes one placeable fortification type.
type FortificationDef struct {
	Kind             string   `json:"kind"`
	DisplayName      string   `json:"displayName"`
	Prefab           string   `json:"prefab"`
	Health           int      `json:"health"`
	Material         string   `json:"material"`
	Width            float64  `json:"width"`
	Depth            float64  `json:"depth"`
	Height           float64  `json:"height"`
	MaxPerPlayer     int      `json:"maxPerPlayer"`
	MaxPerTeam       int      `json:"maxPerTeam"`
	PlaceDistance    float64  `json:"placeDistance"`
	MinPlaceDistance float64  `json:"minPlaceDistance"`
	CooldownSeconds  float64  `json:"cooldownSeconds"`
	Repairable       bool     `json:"repairable"`
	RepairRate       float64  `json:"repairRate"`
	RepairRange      float64  `json:"repairRange"`
	DesignParameters []string `json:"designParameters"`
}

// Config mirrors shared/data/placeables.json.
type Config struct {
	FormatVersion         int                `json:"formatVersion"`
	Comment               string             `json:"comment,omitempty"`
	Classes               ClassesConfig      `json:"classes"`
	KeyframeIntervalTicks uint32             `json:"keyframeIntervalTicks"`
	C4                    C4Config           `json:"c4"`
	Mine                  MineConfig         `json:"mine"`
	Repair                RepairConfig       `json:"repair"`
	Placement             PlacementConfig    `json:"placement"`
	Rubble                RubbleConfig       `json:"rubble"`
	Fortifications        []FortificationDef `json:"fortifications"`
}

// DefaultConfig returns the repository baseline design parameters.
func DefaultConfig() Config {
	return Config{
		FormatVersion: FormatVersion,
		Classes: ClassesConfig{
			C4:            []string{"engineer"},
			Mine:          []string{"engineer"},
			Fortification: []string{"support"},
			Repair:        []string{"engineer", "support"},
		},
		KeyframeIntervalTicks: 300,
		C4: C4Config{
			ID: "c4", DisplayName: "C4 炸药", MaxPerPlayer: 6, MaxPerTeam: 24,
			CooldownSeconds: 0.5, StickRange: 3.5, MinDistance: 0.25,
			AllowedSurfaces: []string{"box", "terrain"}, Health: 20, Material: "metal",
			DetonateCooldownSeconds: 0.5, ExplosionRadius: 9, ExplosionDamage: 300,
			VehicleDamage: 320, ClearOnOwnerDeath: true,
		},
		Mine: MineConfig{
			ID: "landmine", DisplayName: "反载具雷", MaxPerPlayer: 4, MaxPerTeam: 16,
			CooldownSeconds: 1, PlaceDistance: 1.8, MinDistance: 0.5,
			Health: 60, Material: "metal", TriggerRadius: 3, TriggerOnVehiclesOnly: true,
			ExplosionRadius: 7, ExplosionDamage: 220, VehicleDamage: 800,
			ClearOnOwnerDeath: false,
		},
		Repair:    RepairConfig{StartCooldownSeconds: 0.25, ProgressIntervalTicks: 6},
		Placement: PlacementConfig{MaxGroundHeightDiff: 0.8, MinSeparation: 0.4},
		Rubble:    RubbleConfig{HeightFraction: 0.35, MinHeight: 0.35, MaxHeight: 1.2},
		Fortifications: []FortificationDef{
			{
				Kind: "large_hesco_wall", DisplayName: "大型 Hesco 墙", Prefab: "hesco",
				Health: 600, Material: "concrete", Width: 3, Depth: 1, Height: 2.2,
				MaxPerPlayer: 4, MaxPerTeam: 12, PlaceDistance: 3.2, MinPlaceDistance: 1.5,
				CooldownSeconds: 3, Repairable: true, RepairRate: 60, RepairRange: 4,
			},
			{
				Kind: "sandbag", DisplayName: "沙袋工事", Prefab: "sandbag",
				Health: 350, Material: "concrete", Width: 2.4, Depth: 0.9, Height: 1.1,
				MaxPerPlayer: 4, MaxPerTeam: 16, PlaceDistance: 2.8, MinPlaceDistance: 1.2,
				CooldownSeconds: 2, Repairable: true, RepairRate: 50, RepairRange: 4,
			},
		},
	}
}

// LoadConfig parses and validates a placeables.json document.
func LoadConfig(data []byte) (Config, error) {
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Config{}, fmt.Errorf("placeables: decode: %w", err)
	}
	if cfg.FormatVersion != FormatVersion {
		return Config{}, fmt.Errorf("placeables: unsupported formatVersion %d", cfg.FormatVersion)
	}
	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}
	return cfg, nil
}

// LoadConfigFile reads a placeables config from disk.
func LoadConfigFile(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}, fmt.Errorf("placeables: read %s: %w", path, err)
	}
	return LoadConfig(data)
}

// FindConfigPath locates shared/data/placeables.json across common working
// directories and source-tree layouts.
func FindConfigPath() string {
	rel := filepath.Join("shared", "data", "placeables.json")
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

// Overlay applies non-zero override fields on top of a loaded/default config.
func (c Config) Overlay(o Config) Config {
	if o.FormatVersion != 0 {
		c.FormatVersion = o.FormatVersion
	}
	if o.KeyframeIntervalTicks != 0 {
		c.KeyframeIntervalTicks = o.KeyframeIntervalTicks
	}
	if len(o.Classes.C4) > 0 {
		c.Classes.C4 = o.Classes.C4
	}
	if len(o.Classes.Mine) > 0 {
		c.Classes.Mine = o.Classes.Mine
	}
	if len(o.Classes.Fortification) > 0 {
		c.Classes.Fortification = o.Classes.Fortification
	}
	if len(o.Classes.Repair) > 0 {
		c.Classes.Repair = o.Classes.Repair
	}
	if o.C4.MaxPerPlayer != 0 {
		c.C4.MaxPerPlayer = o.C4.MaxPerPlayer
	}
	if o.C4.MaxPerTeam != 0 {
		c.C4.MaxPerTeam = o.C4.MaxPerTeam
	}
	if o.C4.CooldownSeconds != 0 {
		c.C4.CooldownSeconds = o.C4.CooldownSeconds
	}
	if o.C4.StickRange != 0 {
		c.C4.StickRange = o.C4.StickRange
	}
	if o.C4.MinDistance != 0 {
		c.C4.MinDistance = o.C4.MinDistance
	}
	if len(o.C4.AllowedSurfaces) > 0 {
		c.C4.AllowedSurfaces = o.C4.AllowedSurfaces
	}
	if o.C4.Health != 0 {
		c.C4.Health = o.C4.Health
	}
	if o.C4.Material != "" {
		c.C4.Material = o.C4.Material
	}
	if o.C4.DetonateCooldownSeconds != 0 {
		c.C4.DetonateCooldownSeconds = o.C4.DetonateCooldownSeconds
	}
	if o.C4.ExplosionRadius != 0 {
		c.C4.ExplosionRadius = o.C4.ExplosionRadius
	}
	if o.C4.ExplosionDamage != 0 {
		c.C4.ExplosionDamage = o.C4.ExplosionDamage
	}
	if o.C4.VehicleDamage != 0 {
		c.C4.VehicleDamage = o.C4.VehicleDamage
	}
	if o.Mine.MaxPerPlayer != 0 {
		c.Mine.MaxPerPlayer = o.Mine.MaxPerPlayer
	}
	if o.Mine.MaxPerTeam != 0 {
		c.Mine.MaxPerTeam = o.Mine.MaxPerTeam
	}
	if o.Mine.CooldownSeconds != 0 {
		c.Mine.CooldownSeconds = o.Mine.CooldownSeconds
	}
	if o.Mine.PlaceDistance != 0 {
		c.Mine.PlaceDistance = o.Mine.PlaceDistance
	}
	if o.Mine.MinDistance != 0 {
		c.Mine.MinDistance = o.Mine.MinDistance
	}
	if o.Mine.Health != 0 {
		c.Mine.Health = o.Mine.Health
	}
	if o.Mine.Material != "" {
		c.Mine.Material = o.Mine.Material
	}
	if o.Mine.TriggerRadius != 0 {
		c.Mine.TriggerRadius = o.Mine.TriggerRadius
	}
	if o.Mine.ExplosionRadius != 0 {
		c.Mine.ExplosionRadius = o.Mine.ExplosionRadius
	}
	if o.Mine.ExplosionDamage != 0 {
		c.Mine.ExplosionDamage = o.Mine.ExplosionDamage
	}
	if o.Mine.VehicleDamage != 0 {
		c.Mine.VehicleDamage = o.Mine.VehicleDamage
	}
	if o.Repair.StartCooldownSeconds != 0 {
		c.Repair.StartCooldownSeconds = o.Repair.StartCooldownSeconds
	}
	if o.Repair.ProgressIntervalTicks != 0 {
		c.Repair.ProgressIntervalTicks = o.Repair.ProgressIntervalTicks
	}
	if o.Placement.MaxGroundHeightDiff != 0 {
		c.Placement.MaxGroundHeightDiff = o.Placement.MaxGroundHeightDiff
	}
	if o.Placement.MinSeparation != 0 {
		c.Placement.MinSeparation = o.Placement.MinSeparation
	}
	if o.Rubble.HeightFraction != 0 {
		c.Rubble.HeightFraction = o.Rubble.HeightFraction
	}
	if o.Rubble.MinHeight != 0 {
		c.Rubble.MinHeight = o.Rubble.MinHeight
	}
	if o.Rubble.MaxHeight != 0 {
		c.Rubble.MaxHeight = o.Rubble.MaxHeight
	}
	if len(o.Fortifications) > 0 {
		merged := append([]FortificationDef(nil), c.Fortifications...)
		for _, def := range o.Fortifications {
			found := false
			for i := range merged {
				if merged[i].Kind == def.Kind {
					merged[i] = def
					found = true
					break
				}
			}
			if !found {
				merged = append(merged, def)
			}
		}
		c.Fortifications = merged
	}
	return c
}

// Normalize fills zero values with defaults and validates the config.
func (c Config) Normalize() (Config, error) {
	d := DefaultConfig()
	if c.FormatVersion == 0 {
		c.FormatVersion = d.FormatVersion
	}
	if c.KeyframeIntervalTicks == 0 {
		c.KeyframeIntervalTicks = d.KeyframeIntervalTicks
	}
	if len(c.Classes.C4) == 0 {
		c.Classes.C4 = d.Classes.C4
	}
	if len(c.Classes.Mine) == 0 {
		c.Classes.Mine = d.Classes.Mine
	}
	if len(c.Classes.Fortification) == 0 {
		c.Classes.Fortification = d.Classes.Fortification
	}
	if len(c.Classes.Repair) == 0 {
		c.Classes.Repair = d.Classes.Repair
	}
	if c.C4.ID == "" {
		c.C4.ID = d.C4.ID
	}
	if c.C4.DisplayName == "" {
		c.C4.DisplayName = d.C4.DisplayName
	}
	if c.C4.MaxPerPlayer == 0 {
		c.C4.MaxPerPlayer = d.C4.MaxPerPlayer
	}
	if c.C4.MaxPerTeam == 0 {
		c.C4.MaxPerTeam = d.C4.MaxPerTeam
	}
	if c.C4.CooldownSeconds == 0 {
		c.C4.CooldownSeconds = d.C4.CooldownSeconds
	}
	if c.C4.StickRange == 0 {
		c.C4.StickRange = d.C4.StickRange
	}
	if c.C4.MinDistance == 0 {
		c.C4.MinDistance = d.C4.MinDistance
	}
	if len(c.C4.AllowedSurfaces) == 0 {
		c.C4.AllowedSurfaces = d.C4.AllowedSurfaces
	}
	if c.C4.Health == 0 {
		c.C4.Health = d.C4.Health
	}
	if c.C4.Material == "" {
		c.C4.Material = d.C4.Material
	}
	if c.C4.DetonateCooldownSeconds == 0 {
		c.C4.DetonateCooldownSeconds = d.C4.DetonateCooldownSeconds
	}
	if c.C4.ExplosionRadius == 0 {
		c.C4.ExplosionRadius = d.C4.ExplosionRadius
	}
	if c.C4.ExplosionDamage == 0 {
		c.C4.ExplosionDamage = d.C4.ExplosionDamage
	}
	if c.C4.VehicleDamage == 0 {
		c.C4.VehicleDamage = d.C4.VehicleDamage
	}
	if c.Mine.ID == "" {
		c.Mine.ID = d.Mine.ID
	}
	if c.Mine.DisplayName == "" {
		c.Mine.DisplayName = d.Mine.DisplayName
	}
	if c.Mine.MaxPerPlayer == 0 {
		c.Mine.MaxPerPlayer = d.Mine.MaxPerPlayer
	}
	if c.Mine.MaxPerTeam == 0 {
		c.Mine.MaxPerTeam = d.Mine.MaxPerTeam
	}
	if c.Mine.CooldownSeconds == 0 {
		c.Mine.CooldownSeconds = d.Mine.CooldownSeconds
	}
	if c.Mine.PlaceDistance == 0 {
		c.Mine.PlaceDistance = d.Mine.PlaceDistance
	}
	if c.Mine.MinDistance == 0 {
		c.Mine.MinDistance = d.Mine.MinDistance
	}
	if c.Mine.Health == 0 {
		c.Mine.Health = d.Mine.Health
	}
	if c.Mine.Material == "" {
		c.Mine.Material = d.Mine.Material
	}
	if c.Mine.TriggerRadius == 0 {
		c.Mine.TriggerRadius = d.Mine.TriggerRadius
	}
	if c.Mine.ExplosionRadius == 0 {
		c.Mine.ExplosionRadius = d.Mine.ExplosionRadius
	}
	if c.Mine.ExplosionDamage == 0 {
		c.Mine.ExplosionDamage = d.Mine.ExplosionDamage
	}
	if c.Mine.VehicleDamage == 0 {
		c.Mine.VehicleDamage = d.Mine.VehicleDamage
	}
	if c.Repair.StartCooldownSeconds == 0 {
		c.Repair.StartCooldownSeconds = d.Repair.StartCooldownSeconds
	}
	if c.Repair.ProgressIntervalTicks == 0 {
		c.Repair.ProgressIntervalTicks = d.Repair.ProgressIntervalTicks
	}
	if c.Placement.MaxGroundHeightDiff == 0 {
		c.Placement.MaxGroundHeightDiff = d.Placement.MaxGroundHeightDiff
	}
	if c.Placement.MinSeparation == 0 {
		c.Placement.MinSeparation = d.Placement.MinSeparation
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
	if len(c.Fortifications) == 0 {
		c.Fortifications = d.Fortifications
	}
	if err := c.Validate(); err != nil {
		return Config{}, err
	}
	return c, nil
}

// Validate rejects malformed design parameters.
func (c Config) Validate() error {
	if c.FormatVersion != FormatVersion {
		return fmt.Errorf("placeables: unsupported formatVersion %d", c.FormatVersion)
	}
	if c.KeyframeIntervalTicks == 0 {
		return errors.New("placeables: keyframeIntervalTicks must be positive")
	}
	if c.C4.MaxPerPlayer <= 0 || c.C4.MaxPerTeam <= 0 {
		return errors.New("placeables: c4 limits must be positive")
	}
	if c.C4.CooldownSeconds <= 0 || c.C4.StickRange <= 0 || c.C4.MinDistance < 0 {
		return errors.New("placeables: invalid c4 placement parameters")
	}
	if c.C4.Health <= 0 || c.C4.ExplosionRadius <= 0 || c.C4.ExplosionDamage <= 0 || c.C4.VehicleDamage <= 0 {
		return errors.New("placeables: invalid c4 damage parameters")
	}
	if c.C4.DetonateCooldownSeconds < 0 {
		return errors.New("placeables: invalid c4 detonate cooldown")
	}
	if len(c.C4.AllowedSurfaces) == 0 {
		return errors.New("placeables: c4 allowedSurfaces required")
	}
	for _, s := range c.C4.AllowedSurfaces {
		if s != "box" && s != "terrain" {
			return fmt.Errorf("placeables: unknown c4 surface %q", s)
		}
	}
	if c.Mine.MaxPerPlayer <= 0 || c.Mine.MaxPerTeam <= 0 {
		return errors.New("placeables: mine limits must be positive")
	}
	if c.Mine.CooldownSeconds <= 0 || c.Mine.PlaceDistance <= 0 || c.Mine.MinDistance < 0 {
		return errors.New("placeables: invalid mine placement parameters")
	}
	if c.Mine.Health <= 0 || c.Mine.TriggerRadius <= 0 || c.Mine.ExplosionRadius <= 0 ||
		c.Mine.ExplosionDamage <= 0 || c.Mine.VehicleDamage <= 0 {
		return errors.New("placeables: invalid mine damage parameters")
	}
	if c.Repair.StartCooldownSeconds < 0 || c.Repair.ProgressIntervalTicks == 0 {
		return errors.New("placeables: invalid repair parameters")
	}
	if c.Placement.MaxGroundHeightDiff < 0 || c.Placement.MinSeparation < 0 {
		return errors.New("placeables: invalid placement tolerances")
	}
	if c.Rubble.HeightFraction <= 0 || c.Rubble.MinHeight <= 0 || c.Rubble.MaxHeight < c.Rubble.MinHeight {
		return errors.New("placeables: invalid rubble parameters")
	}
	seen := make(map[string]bool)
	for _, def := range c.Fortifications {
		if strings.TrimSpace(def.Kind) == "" {
			return errors.New("placeables: fortification missing kind")
		}
		if seen[def.Kind] {
			return fmt.Errorf("placeables: duplicate fortification kind %q", def.Kind)
		}
		seen[def.Kind] = true
		if def.Health <= 0 || def.Width <= 0 || def.Depth <= 0 || def.Height <= 0 {
			return fmt.Errorf("placeables: fortification %q invalid dimensions/health", def.Kind)
		}
		if def.MaxPerPlayer <= 0 || def.MaxPerTeam <= 0 {
			return fmt.Errorf("placeables: fortification %q limits must be positive", def.Kind)
		}
		if def.CooldownSeconds <= 0 || def.PlaceDistance <= 0 || def.MinPlaceDistance < 0 ||
			def.MinPlaceDistance > def.PlaceDistance {
			return fmt.Errorf("placeables: fortification %q invalid placement distance/cooldown", def.Kind)
		}
		if def.RepairRate <= 0 || def.RepairRange <= 0 {
			return fmt.Errorf("placeables: fortification %q invalid repair parameters", def.Kind)
		}
		if math.IsNaN(def.Width) || math.IsInf(def.Width, 0) || math.IsNaN(def.Height) || math.IsInf(def.Height, 0) {
			return fmt.Errorf("placeables: fortification %q non-finite values", def.Kind)
		}
	}
	return nil
}

// Fortification looks up a fortification definition by kind.
func (c Config) Fortification(kind string) (FortificationDef, bool) {
	for _, def := range c.Fortifications {
		if def.Kind == kind {
			return def, true
		}
	}
	return FortificationDef{}, false
}

// ClassAllowed reports whether classID is in the permission list.
func ClassAllowed(classID string, list []string) bool {
	for _, id := range list {
		if strings.EqualFold(strings.TrimSpace(id), strings.TrimSpace(classID)) {
			return true
		}
	}
	return false
}

// AllowsSurface reports whether a C4 raycast surface kind is valid.
func (c C4Config) AllowsSurface(kind string) bool {
	for _, s := range c.AllowedSurfaces {
		if s == kind {
			return true
		}
	}
	return false
}
