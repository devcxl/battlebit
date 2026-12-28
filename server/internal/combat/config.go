// Package combat implements the data-driven weapon configuration, damage
// formulas, weapon state machine, authoritative projectile ballistics and
// lag-compensation pose history used by the room simulation.
package combat

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"sort"
)

// FormatVersion is the supported weapons.json schema version.
const FormatVersion = 1

// Spread groups hip-fire and ADS angular spread (radians, design parameters).
type Spread struct {
	Hip float64 `json:"hip"`
	ADS float64 `json:"ads"`
}

// Recoil groups per-shot visual/authoritative recoil impulses.
type Recoil struct {
	Pitch float64 `json:"pitch"`
	Yaw   float64 `json:"yaw"`
}

// FalloffPoint is one point of the piecewise-linear damage falloff curve.
type FalloffPoint struct {
	Distance   float64 `json:"distance"`
	Multiplier float64 `json:"multiplier"`
}

// Weapon is the complete parameter set for one weapon. All numbers are
// design parameters (shared/data/weapons.json) and are intentionally
// extensible for the full 47-weapon catalog (T18).
type Weapon struct {
	ID                    string         `json:"id"`
	NumericID             uint32         `json:"numericId"`
	Name                  string         `json:"name"`
	Category              string         `json:"category"`
	Slot                  string         `json:"slot"`
	AudioSlot             string         `json:"audioSlot"`
	Damage                float64        `json:"damage"`
	FireRate              float64        `json:"fireRate"` // rounds per second
	MagazineSize          int            `json:"magazineSize"`
	ReserveAmmo           int            `json:"reserveAmmo"`
	ReloadTime            float64        `json:"reloadTime"`
	ADSTime               float64        `json:"adsTime"`
	SwitchTime            float64        `json:"switchTime"`
	MuzzleVelocity        float64        `json:"muzzleVelocity"` // m/s
	Lifetime              float64        `json:"lifetime"`       // seconds
	MaxRange              float64        `json:"maxRange"`       // meters
	Gravity               float64        `json:"gravity"`        // multiplier of 9.81 m/s^2; 0 = straight line
	Spread                Spread         `json:"spread"`
	Recoil                Recoil         `json:"recoil"`
	ArmorDamageMultiplier float64        `json:"armorDamageMultiplier"`
	HeadshotMultiplier    float64        `json:"headshotMultiplier"`
	LightArmorDamage      float64        `json:"lightArmorDamage"` // L-Armor (light vehicles) damage design parameter
	HeavyArmorDamage      float64        `json:"heavyArmorDamage"` // H-Armor (APC/tank) damage design parameter
	SoundSpread           float64        `json:"soundSpread"`      // muzzle sound radius multiplier (1.0 default)
	LargeCaliber          bool           `json:"largeCaliber,omitempty"`
	Falloff               []FalloffPoint `json:"falloff"`
	// Provenance / tunable annotations (T18 schema requirement).
	AllowedClasses   []string `json:"allowedClasses"`
	Source           string   `json:"source"`
	DesignParameters []string `json:"designParameters"`
	Notes            string   `json:"notes"`
}

// UnlockPolicy documents that every weapon/attachment is unlocked by default;
// the game has no level, currency or inventory progression.
type UnlockPolicy struct {
	Enabled            bool   `json:"enabled"`
	AllDefaultUnlocked bool   `json:"allDefaultUnlocked"`
	Note               string `json:"note,omitempty"`
}

// Registry is the immutable weapon table loaded from shared/data/weapons.json.
type Registry struct {
	FormatVersion       int          `json:"formatVersion"`
	Comment             string       `json:"comment,omitempty"`
	OfficialWeaponCount int          `json:"officialWeaponCount"`
	Unlocks             UnlockPolicy `json:"unlocks"`
	DefaultLoadout      []string     `json:"defaultLoadout"`
	Weapons             []Weapon     `json:"weapons"`
	byID                map[string]*Weapon
	byNumeric           map[uint32]*Weapon
}

// StandardWeaponCategories is the canonical nine-category BattleBit catalog.
var StandardWeaponCategories = []string{"ar", "carbine", "pdw", "smg", "lsg", "lmg", "dmr", "sniper", "pistol"}

// OfficialWeaponCount is the required number of T18 official weapons (excluding
// the two T13 compatibility trial weapons).
const OfficialWeaponCount = 47

// ExpectedCategoryCounts maps each of the nine categories to its official
// weapon count (sums to 47; model manifest ids 100-146).
var ExpectedCategoryCounts = map[string]int{
	"ar": 13, "carbine": 2, "pdw": 3, "smg": 6, "lsg": 2, "lmg": 2, "dmr": 5, "sniper": 7, "pistol": 7,
}

// ValidClassIDs are the five playable class ids used by allowedClasses.
var ValidClassIDs = []string{"assault", "medic", "engineer", "support", "recon"}

var audioSlotByCategory = map[string]string{
	"ar": "weapon_fire_rifle", "carbine": "weapon_fire_carbine", "pdw": "weapon_fire_pdw",
	"smg": "weapon_fire_smg", "lsg": "weapon_fire_lsg", "lmg": "weapon_fire_lmg",
	"dmr": "weapon_fire_dmr", "sniper": "weapon_fire_sniper", "pistol": "weapon_fire_pistol",
}

// LoadRegistry parses and validates a weapon registry JSON document. Unknown
// fields (including any legacy unlock/level/currency/inventory field) are
// rejected by the strict decoder.
func LoadRegistry(data []byte) (*Registry, error) {
	var reg Registry
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&reg); err != nil {
		return nil, fmt.Errorf("combat: decode weapons: %w", err)
	}
	if reg.FormatVersion != FormatVersion {
		return nil, fmt.Errorf("combat: unsupported weapons formatVersion %d", reg.FormatVersion)
	}
	if reg.Unlocks.Enabled || !reg.Unlocks.AllDefaultUnlocked {
		return nil, errors.New("combat: weapons must all be unlocked by default (unlocks.enabled=false, allDefaultUnlocked=true)")
	}
	if len(reg.Weapons) == 0 {
		return nil, errors.New("combat: weapons registry is empty")
	}
	if reg.OfficialWeaponCount != OfficialWeaponCount {
		return nil, fmt.Errorf("combat: officialWeaponCount = %d, want %d", reg.OfficialWeaponCount, OfficialWeaponCount)
	}
	reg.byID = make(map[string]*Weapon, len(reg.Weapons))
	reg.byNumeric = make(map[uint32]*Weapon, len(reg.Weapons))
	official := 0
	catCounts := make(map[string]int)
	for i := range reg.Weapons {
		w := &reg.Weapons[i]
		if w.ID == "" {
			return nil, fmt.Errorf("combat: weapon[%d] missing id", i)
		}
		if _, dup := reg.byID[w.ID]; dup {
			return nil, fmt.Errorf("combat: duplicate weapon id %q", w.ID)
		}
		if w.NumericID == 0 {
			return nil, fmt.Errorf("combat: weapon %q numericId must be positive", w.ID)
		}
		if _, dup := reg.byNumeric[w.NumericID]; dup {
			return nil, fmt.Errorf("combat: duplicate weapon numericId %d", w.NumericID)
		}
		if err := validateWeapon(w); err != nil {
			return nil, fmt.Errorf("combat: weapon %q: %w", w.ID, err)
		}
		sort.Slice(w.Falloff, func(a, b int) bool { return w.Falloff[a].Distance < w.Falloff[b].Distance })
		if err := validateWeaponMetadata(w); err != nil {
			return nil, fmt.Errorf("combat: weapon %q: %w", w.ID, err)
		}
		if !isTrialWeapon(w) {
			official++
			catCounts[w.Category]++
			if err := validateWeaponFacts(w); err != nil {
				return nil, fmt.Errorf("combat: weapon %q: %w", w.ID, err)
			}
		}
		reg.byID[w.ID] = w
		reg.byNumeric[w.NumericID] = w
	}
	if official != OfficialWeaponCount {
		return nil, fmt.Errorf("combat: official weapon count = %d, want %d", official, OfficialWeaponCount)
	}
	for _, cat := range StandardWeaponCategories {
		want := ExpectedCategoryCounts[cat]
		if got := catCounts[cat]; got != want {
			return nil, fmt.Errorf("combat: category %q weapon count = %d, want %d", cat, got, want)
		}
	}
	if len(reg.DefaultLoadout) == 0 {
		reg.DefaultLoadout = []string{reg.Weapons[0].ID}
	}
	for _, id := range reg.DefaultLoadout {
		if _, ok := reg.byID[id]; !ok {
			return nil, fmt.Errorf("combat: defaultLoadout references unknown weapon %q", id)
		}
	}
	return &reg, nil
}

func isTrialWeapon(w *Weapon) bool {
	return w != nil && w.NumericID < 100
}

func validateWeaponMetadata(w *Weapon) error {
	if !containsString(StandardWeaponCategories, w.Category) {
		return fmt.Errorf("unknown category %q", w.Category)
	}
	wantSlot := "primary"
	if w.Category == "pistol" {
		wantSlot = "secondary"
	}
	if w.Slot != wantSlot {
		return fmt.Errorf("slot %q does not match category %q", w.Slot, w.Category)
	}
	if w.AudioSlot != audioSlotByCategory[w.Category] {
		return fmt.Errorf("audioSlot %q does not match category %q audio slot %q", w.AudioSlot, w.Category, audioSlotByCategory[w.Category])
	}
	if w.Source == "" || w.Notes == "" || len(w.DesignParameters) == 0 {
		return errors.New("source/notes/designParameters provenance annotations are required")
	}
	if len(w.AllowedClasses) == 0 {
		return errors.New("allowedClasses is required")
	}
	seen := make(map[string]bool)
	for _, c := range w.AllowedClasses {
		if !containsString(ValidClassIDs, c) {
			return fmt.Errorf("unknown allowed class %q", c)
		}
		if seen[c] {
			return fmt.Errorf("duplicate allowed class %q", c)
		}
		seen[c] = true
	}
	if w.Category == "pistol" && len(w.AllowedClasses) != len(ValidClassIDs) {
		return errors.New("pistols must be allowed for all five classes")
	}
	return nil
}

func validateWeaponFacts(w *Weapon) error {
	// Headshot multipliers follow the facts baseline:
	// SMG and non-large-caliber pistols x1.2, sniper x1.9, everything else x1.5.
	wantHeadshot := 1.5
	switch w.Category {
	case "smg":
		wantHeadshot = 1.2
	case "pistol":
		if !w.LargeCaliber {
			wantHeadshot = 1.2
		}
	case "sniper":
		wantHeadshot = 1.9
	}
	if math.Abs(w.HeadshotMultiplier-wantHeadshot) > 1e-9 {
		return fmt.Errorf("headshotMultiplier = %v, want %v for category %s (largeCaliber=%v)", w.HeadshotMultiplier, wantHeadshot, w.Category, w.LargeCaliber)
	}
	switch w.Category {
	case "sniper", "dmr":
		if w.Gravity <= 0 {
			return fmt.Errorf("gravity must be > 0 for %s (ballistic drop enabled)", w.Category)
		}
	default:
		if w.Gravity != 0 {
			return fmt.Errorf("gravity = %v, want 0 (no drop) for category %s", w.Gravity, w.Category)
		}
	}
	if w.Category == "sniper" {
		last := w.Falloff[len(w.Falloff)-1].Multiplier
		if last <= w.Falloff[0].Multiplier || last <= 1.0 {
			return fmt.Errorf("sniper falloff must increase damage at long range (got first=%v last=%v)", w.Falloff[0].Multiplier, last)
		}
	}
	if w.Category == "dmr" {
		for _, p := range w.Falloff {
			if p.Multiplier < 0.8 {
				return fmt.Errorf("dmr falloff must be nearly flat (multiplier %v < 0.8)", p.Multiplier)
			}
		}
	}
	return nil
}

func containsString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

func validateWeapon(w *Weapon) error {
	if w.Damage <= 0 || !finite(w.Damage) {
		return errors.New("damage must be positive")
	}
	if w.FireRate <= 0 || !finite(w.FireRate) {
		return errors.New("fireRate must be positive")
	}
	if w.MagazineSize <= 0 || w.ReserveAmmo < 0 {
		return errors.New("invalid magazine/reserve ammo")
	}
	if w.ReloadTime <= 0 || !finite(w.ReloadTime) {
		return errors.New("reloadTime must be positive")
	}
	if w.ADSTime < 0 || w.SwitchTime < 0 {
		return errors.New("adsTime/switchTime must not be negative")
	}
	if w.MuzzleVelocity <= 0 || w.Lifetime <= 0 || w.MaxRange <= 0 {
		return errors.New("muzzleVelocity/lifetime/maxRange must be positive")
	}
	if w.Gravity < 0 || !finite(w.Gravity) {
		return errors.New("gravity must not be negative")
	}
	if w.Spread.Hip < 0 || w.Spread.ADS < 0 {
		return errors.New("spread must not be negative")
	}
	if w.ArmorDamageMultiplier <= 0 || !finite(w.ArmorDamageMultiplier) {
		return errors.New("armorDamageMultiplier must be positive")
	}
	if w.HeadshotMultiplier <= 0 || !finite(w.HeadshotMultiplier) {
		return errors.New("headshotMultiplier must be positive")
	}
	if w.LightArmorDamage < 0 || !finite(w.LightArmorDamage) || w.HeavyArmorDamage < 0 || !finite(w.HeavyArmorDamage) {
		return errors.New("lightArmorDamage/heavyArmorDamage must not be negative")
	}
	if w.SoundSpread <= 0 || !finite(w.SoundSpread) {
		return errors.New("soundSpread must be positive")
	}
	if w.Recoil.Pitch < 0 || w.Recoil.Yaw < 0 || !finite(w.Recoil.Pitch) || !finite(w.Recoil.Yaw) {
		return errors.New("recoil must not be negative")
	}
	if len(w.Falloff) == 0 {
		return errors.New("falloff curve is empty")
	}
	if w.Falloff[0].Multiplier <= 0 {
		return errors.New("falloff first multiplier must be positive")
	}
	for i, p := range w.Falloff {
		if p.Distance < 0 || !finite(p.Distance) || p.Multiplier < 0 || !finite(p.Multiplier) {
			return fmt.Errorf("invalid falloff point %d", i)
		}
		if i > 0 && p.Distance < w.Falloff[i-1].Distance {
			return errors.New("falloff distances must be ascending")
		}
	}
	return nil
}

// LoadRegistryFile reads a weapon registry from disk.
func LoadRegistryFile(path string) (*Registry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("combat: read weapons %s: %w", path, err)
	}
	return LoadRegistry(data)
}

// DefaultWeaponsPath locates shared/data/weapons.json across common working
// directories and source-tree layouts (mirrors room.DefaultMapPath).
func DefaultWeaponsPath() string {
	rel := filepath.Join("shared", "data", "weapons.json")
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

// WeaponByID returns a weapon by string id.
func (r *Registry) WeaponByID(id string) (*Weapon, bool) {
	if r == nil {
		return nil, false
	}
	w, ok := r.byID[id]
	return w, ok
}

// WeaponByNumericID returns a weapon by its stable numeric protocol id.
func (r *Registry) WeaponByNumericID(id uint32) (*Weapon, bool) {
	if r == nil {
		return nil, false
	}
	w, ok := r.byNumeric[id]
	return w, ok
}

// Config configures the combat subsystem: lag compensation history,
// projectile integration and hitbox approximations. Values are design
// parameters and injectable for deterministic tests.
type Config struct {
	// Registry is an already-loaded weapon table; when nil, WeaponsPath or
	// shared/data/weapons.json is loaded.
	Registry *Registry
	// WeaponsPath overrides the default weapons.json location.
	WeaponsPath string
	// Attachments is an already-loaded attachment table; when nil,
	// AttachmentsPath or shared/data/attachments.json is loaded.
	Attachments *AttachmentRegistry
	// AttachmentsPath overrides the default attachments.json location.
	AttachmentsPath string

	// MaxRewindMs bounds lag compensation and the pose history window (default 200ms).
	MaxRewindMs float64
	// DefaultRTTMs is the default shooter RTT used for rewind when no explicit
	// per-player RTT was injected/estimated (default 0).
	DefaultRTTMs float64
	// FireRateTolerance accepts small timing jitter on trigger-press timing
	// before treating a shot as illegal fast fire (default 0.02s).
	FireRateTolerance float64
	// EyeHeight is the bullet spawn height above player feet (default 1.5m).
	EyeHeight float64
	// HeadHeight is the top hitbox zone height (headshot zone, default 0.3m).
	HeadHeight float64
	// HeadRadiusScale narrows the head AABB relative to the body radius.
	HeadRadiusScale float64
	// GravityAcceleration is the unit gravity for projectile drop (default 9.81 m/s^2).
	GravityAcceleration float64
	// ProjectileSubstep is the fixed projectile integration substep (default 0.01s).
	ProjectileSubstep float64
}

// DefaultConfig returns the baseline combat configuration.
func DefaultConfig() Config {
	return Config{
		MaxRewindMs:         200,
		DefaultRTTMs:        0,
		FireRateTolerance:   0.005,
		EyeHeight:           1.4,
		HeadHeight:          0.25,
		HeadRadiusScale:     0.65,
		GravityAcceleration: 9.81,
		ProjectileSubstep:   0.01,
	}
}

// Normalize fills defaults, validates values and loads the weapon registry.
func (c Config) Normalize() (Config, error) {
	d := DefaultConfig()
	if c.Registry == nil {
		path := c.WeaponsPath
		if path == "" {
			path = DefaultWeaponsPath()
		}
		if path == "" {
			return c, errors.New("combat: default weapons configuration not found")
		}
		reg, err := LoadRegistryFile(path)
		if err != nil {
			return c, err
		}
		c.Registry = reg
		c.WeaponsPath = path
	}
	if c.Attachments == nil {
		path := c.AttachmentsPath
		if path == "" {
			path = DefaultAttachmentsPath()
		}
		if path == "" {
			return c, errors.New("combat: default attachments configuration not found")
		}
		att, err := LoadAttachmentRegistryFile(path)
		if err != nil {
			return c, err
		}
		c.Attachments = att
		c.AttachmentsPath = path
	}
	if err := c.Attachments.ValidateAgainst(c.Registry); err != nil {
		return c, err
	}
	if c.MaxRewindMs == 0 {
		c.MaxRewindMs = d.MaxRewindMs
	}
	if c.FireRateTolerance == 0 {
		c.FireRateTolerance = d.FireRateTolerance
	}
	if c.EyeHeight == 0 {
		c.EyeHeight = d.EyeHeight
	}
	if c.HeadHeight == 0 {
		c.HeadHeight = d.HeadHeight
	}
	if c.HeadRadiusScale == 0 {
		c.HeadRadiusScale = d.HeadRadiusScale
	}
	if c.GravityAcceleration == 0 {
		c.GravityAcceleration = d.GravityAcceleration
	}
	if c.ProjectileSubstep == 0 {
		c.ProjectileSubstep = d.ProjectileSubstep
	}
	if c.MaxRewindMs < 0 || c.FireRateTolerance < 0 || c.EyeHeight <= 0 ||
		c.HeadHeight <= 0 || c.HeadRadiusScale <= 0 || c.HeadRadiusScale > 1 ||
		c.GravityAcceleration <= 0 || c.ProjectileSubstep <= 0 || c.DefaultRTTMs < 0 {
		return c, errors.New("combat: invalid combat configuration")
	}
	return c, nil
}

func finite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}
