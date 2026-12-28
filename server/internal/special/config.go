// Package special loads shared/data/special-equipment.json (T25) and exposes
// the tunable design parameters for Assault/Support exclusive equipment:
// Riot Shield, Sledge Hammer/Pickaxe, Grappling Hook and Ammo Kits.
package special

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

// FormatVersion is the supported special-equipment.json schema version.
const FormatVersion = 1

// ClassesConfig lists class ids allowed per equipment family.
type ClassesConfig struct {
	RiotShield    []string `json:"riot_shield"`
	SledgeHammer  []string `json:"sledge_hammer"`
	Pickaxe       []string `json:"pickaxe"`
	GrapplingHook []string `json:"grappling_hook"`
	SmallAmmoKit  []string `json:"small_ammo_kit"`
	HeavyAmmoKit  []string `json:"heavy_ammo_kit"`
}

// RiotShieldConfig carries shield design parameters.
type RiotShieldConfig struct {
	ID                    string  `json:"id"`
	DisplayName           string  `json:"displayName"`
	GadgetID              string  `json:"gadgetId"`
	NumericID             uint32  `json:"numericId"`
	FrontDamageReduction  float64 `json:"frontDamageReduction"`
	FrontHalfAngleDeg     float64 `json:"frontHalfAngleDeg"`
	MoveSpeedMultiplier   float64 `json:"moveSpeedMultiplier"`
	SprintAllowed         bool    `json:"sprintAllowed"`
	WeaponsDisabled       bool    `json:"weaponsDisabled"`
	SwitchCooldownSeconds float64 `json:"switchCooldownSeconds"`
}

// ToolConfig describes a melee breaking tool (Sledge Hammer / Pickaxe).
type ToolConfig struct {
	ID                   string             `json:"id"`
	DisplayName          string             `json:"displayName"`
	GadgetID             string             `json:"gadgetId"`
	NumericID            uint32             `json:"numericId"`
	SwingCooldownSeconds float64            `json:"swingCooldownSeconds"`
	Range                float64            `json:"range"`
	PlayerDamage         float64            `json:"playerDamage"`
	PartDamage           float64            `json:"partDamage"`
	FortDamage           float64            `json:"fortDamage"`
	PlayerHalfAngleDeg   float64            `json:"playerHalfAngleDeg"`
	AllowedPartTypes     []string           `json:"allowedPartTypes"`
	PartTypeMultipliers  map[string]float64 `json:"partTypeMultipliers"`
	AudioSlot            string             `json:"audioSlot"`
	Notes                string             `json:"notes,omitempty"`
}

// AllowsPartType reports whether the tool can damage the given part type.
func (t ToolConfig) AllowsPartType(partType string) bool {
	if len(t.AllowedPartTypes) == 0 {
		return true
	}
	for _, allowed := range t.AllowedPartTypes {
		if strings.EqualFold(allowed, partType) {
			return true
		}
	}
	return false
}

// PartTypeMultiplier returns the configured multiplier for a part type.
func (t ToolConfig) PartTypeMultiplier(partType string) float64 {
	if m, ok := t.PartTypeMultipliers[strings.ToLower(strings.TrimSpace(partType))]; ok && m > 0 {
		return m
	}
	if m, ok := t.PartTypeMultipliers["default"]; ok && m > 0 {
		return m
	}
	return 1
}

// GrappleConfig describes the grappling hook.
type GrappleConfig struct {
	ID              string   `json:"id"`
	DisplayName     string   `json:"displayName"`
	GadgetID        string   `json:"gadgetId"`
	NumericID       uint32   `json:"numericId"`
	MaxDistance     float64  `json:"maxDistance"`
	MinDistance     float64  `json:"minDistance"`
	PullSpeed       float64  `json:"pullSpeed"`
	StopDistance    float64  `json:"stopDistance"`
	MaxPullSeconds  float64  `json:"maxPullSeconds"`
	CooldownSeconds float64  `json:"cooldownSeconds"`
	MaxUses         int      `json:"maxUses"`
	AllowedSurfaces []string `json:"allowedSurfaces"`
	AudioSlot       string   `json:"audioSlot"`
}

// AllowsSurface reports whether a raycast surface can anchor the hook.
func (g GrappleConfig) AllowsSurface(kind string) bool {
	for _, s := range g.AllowedSurfaces {
		if s == kind {
			return true
		}
	}
	return false
}

// AmmoKitConfig describes one ammo kit type (Small Assault / Heavy Support).
type AmmoKitConfig struct {
	ID                   string  `json:"id"`
	DisplayName          string  `json:"displayName"`
	GadgetID             string  `json:"gadgetId"`
	NumericID            uint32  `json:"numericId"`
	MaxActivePerPlayer   int     `json:"maxActivePerPlayer"`
	MaxDeployments       int     `json:"maxDeployments"`
	CooldownSeconds      float64 `json:"cooldownSeconds"`
	DurationSeconds      float64 `json:"durationSeconds"`
	Radius               float64 `json:"radius"`
	PulseIntervalSeconds float64 `json:"pulseIntervalSeconds"`
	MaxCharges           int     `json:"maxCharges"`
	PlaceDistance        float64 `json:"placeDistance"`
	AmmoFraction         float64 `json:"ammoFraction"`
	ThrowablesAmount     int     `json:"throwablesAmount"`
	ExplosivesAmount     int     `json:"explosivesAmount"`
	BandagesAmount       int     `json:"bandagesAmount"`
	ClearOnOwnerDeath    bool    `json:"clearOnOwnerDeath"`
	AudioSlot            string  `json:"audioSlot"`
}

// LargeHescoConfig documents the T24 fortification linkage.
type LargeHescoConfig struct {
	FortificationKind string `json:"fortificationKind"`
	RequiredClass     string `json:"requiredClass"`
	PlaceablesConfig  string `json:"placeablesConfig"`
}

// Config mirrors shared/data/special-equipment.json.
type Config struct {
	FormatVersion     int                   `json:"formatVersion"`
	Comment           string                `json:"comment,omitempty"`
	Source            string                `json:"source"`
	DesignParameters  []string              `json:"designParameters"`
	Classes           ClassesConfig         `json:"classes"`
	DefaultGrenades   int                   `json:"defaultGrenades"`
	DefaultExplosives int                   `json:"defaultExplosives"`
	RiotShield        RiotShieldConfig      `json:"riotShield"`
	Tools             map[string]ToolConfig `json:"tools"`
	ToolOrder         []string              `json:"-"`
	GrapplingHook     GrappleConfig         `json:"grapplingHook"`
	AmmoKits          []AmmoKitConfig       `json:"ammoKits"`
	Support           struct {
		LargeHescoWall LargeHescoConfig `json:"largeHescoWall"`
	} `json:"support"`
	byID map[string]*AmmoKitConfig
}

// DefaultConfig returns the repository baseline design parameters.
func DefaultConfig() *Config {
	cfg := loadDefaultConfig()
	return &cfg
}

func loadDefaultConfig() Config {
	cfg := Config{
		FormatVersion:     FormatVersion,
		Source:            "BattleBit facts baseline + design parameters",
		DesignParameters:  []string{"all numeric values are design parameters"},
		DefaultGrenades:   2,
		DefaultExplosives: 1,
		Classes: ClassesConfig{
			RiotShield:    []string{"assault"},
			SledgeHammer:  []string{"assault"},
			Pickaxe:       []string{"assault"},
			GrapplingHook: []string{"assault", "recon"},
			SmallAmmoKit:  []string{"assault"},
			HeavyAmmoKit:  []string{"support"},
		},
		RiotShield: RiotShieldConfig{
			ID: "riot_shield", DisplayName: "防暴盾", GadgetID: "riot_shield", NumericID: 210,
			FrontDamageReduction: 0.65, FrontHalfAngleDeg: 60, MoveSpeedMultiplier: 0.65,
			SprintAllowed: false, WeaponsDisabled: true, SwitchCooldownSeconds: 0.75,
		},
		Tools: map[string]ToolConfig{
			"sledge_hammer": {
				ID: "sledge_hammer", DisplayName: "大锤", GadgetID: "sledge_hammer", NumericID: 220,
				SwingCooldownSeconds: 0.9, Range: 2.6, PlayerDamage: 18, PartDamage: 90, FortDamage: 80,
				PlayerHalfAngleDeg:  35,
				AllowedPartTypes:    []string{"wall", "window", "door", "roof", "floor", "crate", "cover", "building", "platform", "column", "stairs"},
				PartTypeMultipliers: map[string]float64{"wall": 1.5, "window": 1.3, "door": 1.4, "crate": 1.2, "cover": 1.1, "building": 1.0, "default": 1.0},
				AudioSlot:           "part_damaged",
			},
			"pickaxe": {
				ID: "pickaxe", DisplayName: "镐", GadgetID: "sledge_hammer", NumericID: 221,
				SwingCooldownSeconds: 0.55, Range: 2.2, PlayerDamage: 12, PartDamage: 55, FortDamage: 40,
				PlayerHalfAngleDeg:  30,
				AllowedPartTypes:    []string{"wall", "window", "door", "crate", "cover", "building", "platform", "column", "stairs"},
				PartTypeMultipliers: map[string]float64{"wall": 1.25, "window": 1.2, "door": 1.1, "crate": 1.0, "cover": 1.0, "building": 0.9, "default": 1.0},
				AudioSlot:           "part_damaged",
			},
		},
		GrapplingHook: GrappleConfig{
			ID: "grappling_hook", DisplayName: "抓钩", GadgetID: "grappling_hook", NumericID: 230,
			MaxDistance: 28, MinDistance: 1.5, PullSpeed: 12, StopDistance: 1.6,
			MaxPullSeconds: 3.5, CooldownSeconds: 2.0, MaxUses: 3,
			AllowedSurfaces: []string{"box", "terrain"}, AudioSlot: "grapple_fire",
		},
		AmmoKits: []AmmoKitConfig{
			{
				ID: "small_ammo_kit", DisplayName: "小型弹药包", GadgetID: "small_ammo_kit", NumericID: 240,
				MaxActivePerPlayer: 1, MaxDeployments: 2, CooldownSeconds: 8, DurationSeconds: 12,
				Radius: 4, PulseIntervalSeconds: 1, MaxCharges: 4, PlaceDistance: 1.2,
				AmmoFraction: 0.5, ThrowablesAmount: 0, ExplosivesAmount: 0, BandagesAmount: 1,
				ClearOnOwnerDeath: true, AudioSlot: "ammo_kit_place",
			},
			{
				ID: "heavy_ammo_kit", DisplayName: "重型弹药包", GadgetID: "heavy_ammo_kit", NumericID: 241,
				MaxActivePerPlayer: 1, MaxDeployments: 2, CooldownSeconds: 10, DurationSeconds: 15,
				Radius: 5, PulseIntervalSeconds: 1, MaxCharges: 6, PlaceDistance: 1.2,
				AmmoFraction: 0.5, ThrowablesAmount: 2, ExplosivesAmount: 1, BandagesAmount: 0,
				ClearOnOwnerDeath: true, AudioSlot: "ammo_kit_place",
			},
		},
	}
	return cfg
}

// LoadConfig parses and validates a special-equipment.json document.
func LoadConfig(data []byte) (*Config, error) {
	var cfg Config
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		return nil, fmt.Errorf("special: decode config: %w", err)
	}
	if cfg.FormatVersion != FormatVersion {
		return nil, fmt.Errorf("special: unsupported formatVersion %d", cfg.FormatVersion)
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	cfg.buildIndex()
	return &cfg, nil
}

// LoadConfigFile reads a special equipment config from disk.
func LoadConfigFile(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("special: read %s: %w", path, err)
	}
	return LoadConfig(data)
}

// FindConfigPath locates shared/data/special-equipment.json.
func FindConfigPath() string {
	rel := filepath.Join("shared", "data", "special-equipment.json")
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

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// Validate rejects malformed design parameters.
func (c *Config) Validate() error {
	if c.FormatVersion != FormatVersion {
		return fmt.Errorf("special: unsupported formatVersion %d", c.FormatVersion)
	}
	if strings.TrimSpace(c.Source) == "" || len(c.DesignParameters) == 0 {
		return errors.New("special: source/designParameters annotations are required")
	}
	if c.DefaultGrenades < 0 || c.DefaultExplosives < 0 {
		return errors.New("special: default grenades/explosives must be non-negative")
	}
	if err := validateClasses(c.Classes); err != nil {
		return err
	}
	rs := &c.RiotShield
	if rs.ID == "" || rs.GadgetID == "" || rs.NumericID == 0 {
		return errors.New("special: riotShield id/gadgetId/numericId required")
	}
	if rs.FrontDamageReduction < 0 || rs.FrontDamageReduction > 0.9 || !finite(rs.FrontDamageReduction) {
		return errors.New("special: riotShield frontDamageReduction out of range")
	}
	if rs.FrontHalfAngleDeg <= 0 || rs.FrontHalfAngleDeg > 180 || !finite(rs.FrontHalfAngleDeg) {
		return errors.New("special: riotShield frontHalfAngleDeg out of range")
	}
	if rs.MoveSpeedMultiplier <= 0 || rs.MoveSpeedMultiplier > 1.5 || !finite(rs.MoveSpeedMultiplier) {
		return errors.New("special: riotShield moveSpeedMultiplier out of range")
	}
	if rs.SwitchCooldownSeconds < 0 || !finite(rs.SwitchCooldownSeconds) {
		return errors.New("special: riotShield switchCooldownSeconds invalid")
	}
	if len(c.Tools) == 0 {
		return errors.New("special: tools required")
	}
	c.ToolOrder = make([]string, 0, len(c.Tools))
	for id, t := range c.Tools {
		if t.ID != id || t.ID == "" || t.GadgetID == "" || t.NumericID == 0 {
			return fmt.Errorf("special: tool %q id/gadgetId/numericId invalid", id)
		}
		if t.SwingCooldownSeconds <= 0 || t.Range <= 0 || t.PartDamage <= 0 || t.FortDamage < 0 ||
			t.PlayerDamage < 0 || !finite(t.SwingCooldownSeconds) || !finite(t.Range) {
			return fmt.Errorf("special: tool %q invalid cooldown/range/damage", id)
		}
		if t.PlayerHalfAngleDeg <= 0 || t.PlayerHalfAngleDeg > 180 {
			return fmt.Errorf("special: tool %q invalid playerHalfAngleDeg", id)
		}
		if len(t.PartTypeMultipliers) == 0 {
			return fmt.Errorf("special: tool %q partTypeMultipliers required", id)
		}
		for pt, mult := range t.PartTypeMultipliers {
			if mult <= 0 || !finite(mult) {
				return fmt.Errorf("special: tool %q invalid multiplier for %q", id, pt)
			}
		}
		c.ToolOrder = append(c.ToolOrder, id)
	}
	// Deterministic tool order independent of map iteration.
	sortStrings(c.ToolOrder)
	g := &c.GrapplingHook
	if g.ID == "" || g.GadgetID == "" || g.NumericID == 0 {
		return errors.New("special: grapplingHook id/gadgetId/numericId required")
	}
	if g.MaxDistance <= g.MinDistance || g.MinDistance < 0 || !finite(g.MaxDistance) || !finite(g.MinDistance) {
		return errors.New("special: grapplingHook distance range invalid")
	}
	if g.PullSpeed <= 0 || g.StopDistance <= 0 || g.MaxPullSeconds <= 0 ||
		g.CooldownSeconds <= 0 || g.MaxUses <= 0 || !finite(g.PullSpeed) {
		return errors.New("special: grapplingHook pull/cooldown/uses invalid")
	}
	if len(g.AllowedSurfaces) == 0 {
		return errors.New("special: grapplingHook allowedSurfaces required")
	}
	for _, s := range g.AllowedSurfaces {
		if s != "box" && s != "terrain" {
			return fmt.Errorf("special: grapplingHook unknown surface %q", s)
		}
	}
	if len(c.AmmoKits) == 0 {
		return errors.New("special: ammoKits required")
	}
	seen := make(map[string]bool)
	for i := range c.AmmoKits {
		k := &c.AmmoKits[i]
		if k.ID == "" || k.GadgetID == "" || k.NumericID == 0 {
			return fmt.Errorf("special: ammoKit #%d id/gadgetId/numericId invalid", i)
		}
		if seen[k.ID] {
			return fmt.Errorf("special: duplicate ammoKit %q", k.ID)
		}
		seen[k.ID] = true
		if k.MaxActivePerPlayer <= 0 || k.MaxDeployments <= 0 || k.MaxCharges <= 0 {
			return fmt.Errorf("special: ammoKit %q limits must be positive", k.ID)
		}
		if k.CooldownSeconds <= 0 || k.DurationSeconds <= 0 || k.Radius <= 0 ||
			k.PulseIntervalSeconds <= 0 || k.PlaceDistance <= 0 || !finite(k.Radius) {
			return fmt.Errorf("special: ammoKit %q cooldown/duration/radius invalid", k.ID)
		}
		if k.AmmoFraction <= 0 || k.AmmoFraction > 1 || k.ThrowablesAmount < 0 ||
			k.ExplosivesAmount < 0 || k.BandagesAmount < 0 {
			return fmt.Errorf("special: ammoKit %q resupply amounts invalid", k.ID)
		}
	}
	cfgCopy := *c
	cfgCopy.buildIndex()
	for _, cls := range uniqueClasses(c.Classes) {
		_ = cls
	}
	return nil
}

func validateClasses(c ClassesConfig) error {
	lists := [][]string{
		c.RiotShield, c.SledgeHammer, c.Pickaxe, c.GrapplingHook, c.SmallAmmoKit, c.HeavyAmmoKit,
	}
	for _, list := range lists {
		if len(list) == 0 {
			return errors.New("special: class permission list required")
		}
		for _, id := range list {
			switch strings.ToLower(strings.TrimSpace(id)) {
			case "assault", "medic", "engineer", "support", "recon":
			default:
				return fmt.Errorf("special: unknown class %q", id)
			}
		}
	}
	return nil
}

func uniqueClasses(c ClassesConfig) []string {
	seen := map[string]bool{}
	var out []string
	for _, list := range [][]string{c.RiotShield, c.SledgeHammer, c.Pickaxe, c.GrapplingHook, c.SmallAmmoKit, c.HeavyAmmoKit} {
		for _, id := range list {
			if !seen[id] {
				seen[id] = true
				out = append(out, id)
			}
		}
	}
	return out
}

func (c *Config) buildIndex() {
	c.byID = make(map[string]*AmmoKitConfig, len(c.AmmoKits))
	for i := range c.AmmoKits {
		k := &c.AmmoKits[i]
		c.byID[k.ID] = k
	}
}

// AmmoKit looks up an ammo kit definition by id or gadget id.
func (c *Config) AmmoKit(id string) (*AmmoKitConfig, bool) {
	if c == nil {
		return nil, false
	}
	if c.byID == nil {
		c.buildIndex()
	}
	if k, ok := c.byID[id]; ok {
		return k, true
	}
	for i := range c.AmmoKits {
		k := &c.AmmoKits[i]
		if k.ID == id || k.GadgetID == id {
			return k, true
		}
	}
	return nil, false
}

// Tool looks up a melee tool by id.
func (c *Config) Tool(id string) (ToolConfig, bool) {
	if c == nil {
		return ToolConfig{}, false
	}
	t, ok := c.Tools[id]
	return t, ok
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

func sortStrings(list []string) {
	for i := 1; i < len(list); i++ {
		for j := i; j > 0 && list[j] < list[j-1]; j-- {
			list[j], list[j-1] = list[j-1], list[j]
		}
	}
}
