// Package classes loads the shared five-class definition (shared/data/classes.json)
// and validates/resolves player loadouts against the weapon registry.
//
// BattleBit facts baseline (docs/dev/research/battlebit-facts.md §2): five
// playable classes (Assault/Medic/Engineer/Support/Recon), Squad Leader is a
// captain identity rather than a class. Values not published by the official
// game are tunable design parameters documented in docs/dev/classes.md.
package classes

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/devcxl/battlebit/server/internal/combat"
)

// FormatVersion is the supported classes.json schema version.
const FormatVersion = 1

// Loadout validation rejection reasons (stable for audit/log/tests).
const (
	ReasonInvalidClass     = "invalid_class"
	ReasonUnknownWeapon    = "unknown_weapon"
	ReasonInvalidSlot      = "invalid_slot"
	ReasonWeaponNotAllowed = "weapon_not_allowed"
	ReasonInvalidGadget    = "invalid_gadget"
	ReasonInvalidArmor     = "invalid_armor"
	// T18 attachment validation reasons (mirrors combat.AttachmentError reasons).
	ReasonInvalidAttachmentSelection = combat.AttachmentReasonInvalidSelection
	ReasonUnknownAttachment          = combat.AttachmentReasonUnknown
	ReasonDuplicateAttachmentSlot    = combat.AttachmentReasonDuplicateSlot
	ReasonAttachmentNotCompatible    = combat.AttachmentReasonNotCompatible
)

// ValidationError carries a machine-readable reason and a readable message.
type ValidationError struct {
	Reason  string
	Message string
}

func (e *ValidationError) Error() string {
	if e.Message == "" {
		return e.Reason
	}
	return e.Reason + ": " + e.Message
}

// Loadout is a player's class selection and legal loadout slots. Fields left
// empty resolve to the class defaults. Attachments/extra slots can be appended
// by later tickets without changing the wire fields already defined.
type Loadout struct {
	ClassID   string `json:"classId"`
	Primary   string `json:"primary"`
	Secondary string `json:"secondary"`
	Gadget    string `json:"gadget"`
	Armor     string `json:"armor"`
	// Attachments is the canonical attachment selection string
	// "primary=id,primary=id2,secondary=id" (empty = no attachments).
	Attachments string `json:"attachments,omitempty"`
}

// Empty reports whether no loadout fields were provided (legacy join path).
func (l Loadout) Empty() bool {
	return strings.TrimSpace(l.ClassID) == "" &&
		strings.TrimSpace(l.Primary) == "" &&
		strings.TrimSpace(l.Secondary) == "" &&
		strings.TrimSpace(l.Gadget) == "" &&
		strings.TrimSpace(l.Armor) == "" &&
		strings.TrimSpace(l.Attachments) == ""
}

// ArmorOption describes a class-specific armor choice. MaxArmor feeds the
// existing combat armor pool (bullets consume armor before health);
// DamageReduction is an optional multiplicative reduction applied before the
// armor pool, configurable per armor option (design parameter).
type ArmorOption struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	MaxArmor        uint8   `json:"maxArmor"`
	DamageReduction float64 `json:"damageReduction"`
}

// Passives groups class passive modifiers. Multipliers default to 1 when zero
// after normalization. Fields not yet consumed by this ticket are reserved for
// T20 (medical), T23 (tools/fortifications), T24/T25/T26.
type Passives struct {
	ReloadSpeedMultiplier     float64 `json:"reloadSpeedMultiplier"`
	ADSSpeedMultiplier        float64 `json:"adsSpeedMultiplier"`
	SwitchSpeedMultiplier     float64 `json:"switchSpeedMultiplier"`
	BandageUseSpeedMultiplier float64 `json:"bandageUseSpeedMultiplier"`
	ReviveSpeedMultiplier     float64 `json:"reviveSpeedMultiplier"`
	RepairSpeedMultiplier     float64 `json:"repairSpeedMultiplier"`
	BuildSpeedMultiplier      float64 `json:"buildSpeedMultiplier"`
	MarkDurationMultiplier    float64 `json:"markDurationMultiplier"`
	SuppressionResistance     float64 `json:"suppressionResistance"`
	ExplosiveResistance       float64 `json:"explosiveResistance"`
	ExtraGrenade              int     `json:"extraGrenade"`
}

// Definition is one playable class entry from classes.json.
type Definition struct {
	ID                  string        `json:"id"`
	Name                string        `json:"name"`
	DisplayName         string        `json:"displayName"`
	Role                string        `json:"role"`
	WeaponCategories    []string      `json:"weaponCategories"`
	AllowedWeapons      []string      `json:"allowedWeapons"`
	Bandages            int           `json:"bandages"`
	BaseHealth          uint8         `json:"baseHealth"`
	MoveSpeedMultiplier float64       `json:"moveSpeedMultiplier"`
	DefaultPrimary      string        `json:"defaultPrimary"`
	DefaultSecondary    string        `json:"defaultSecondary"`
	DefaultGadget       string        `json:"defaultGadget"`
	DefaultArmor        string        `json:"defaultArmor"`
	Gadgets             []string      `json:"gadgets"`
	ArmorOptions        []ArmorOption `json:"armorOptions"`
	Passives            Passives      `json:"passives"`
	Kit                 string        `json:"kit"`
	Tools               []string      `json:"tools"`
	SpecialEquipment    []string      `json:"specialEquipment"`
	DesignNotes         string        `json:"designNotes,omitempty"`
}

// Catalog is the immutable five-class registry.
type Catalog struct {
	FormatVersion int          `json:"formatVersion"`
	Comment       string       `json:"comment,omitempty"`
	Captain       any          `json:"captain,omitempty"`
	Classes       []Definition `json:"classes"`
	byID          map[string]*Definition
}

// StandardClassIDs is the canonical five-class order.
var StandardClassIDs = []string{"assault", "medic", "engineer", "support", "recon"}

// LoadCatalog parses and validates a classes.json document.
func LoadCatalog(data []byte) (*Catalog, error) {
	var cat Catalog
	if err := json.Unmarshal(data, &cat); err != nil {
		return nil, fmt.Errorf("classes: decode classes: %w", err)
	}
	if cat.FormatVersion != FormatVersion {
		return nil, fmt.Errorf("classes: unsupported classes formatVersion %d", cat.FormatVersion)
	}
	if len(cat.Classes) == 0 {
		return nil, errors.New("classes: catalog is empty")
	}
	cat.byID = make(map[string]*Definition, len(cat.Classes))
	seen := make(map[string]bool)
	for i := range cat.Classes {
		def := &cat.Classes[i]
		def.ID = strings.ToLower(strings.TrimSpace(def.ID))
		if def.ID == "" {
			return nil, fmt.Errorf("classes: class[%d] missing id", i)
		}
		if _, dup := cat.byID[def.ID]; dup {
			return nil, fmt.Errorf("classes: duplicate class id %q", def.ID)
		}
		if err := validateDefinition(def); err != nil {
			return nil, fmt.Errorf("classes: class %q: %w", def.ID, err)
		}
		seen[def.ID] = true
		cat.byID[def.ID] = def
	}
	for _, id := range StandardClassIDs {
		if !seen[id] {
			return nil, fmt.Errorf("classes: missing required class %q", id)
		}
	}
	return &cat, nil
}

func validateDefinition(d *Definition) error {
	if len(d.WeaponCategories) == 0 && len(d.AllowedWeapons) == 0 {
		return errors.New("weapon pool is empty")
	}
	if d.Bandages < 0 {
		return errors.New("bandages must not be negative")
	}
	if d.BaseHealth == 0 {
		return errors.New("baseHealth must be positive")
	}
	if d.MoveSpeedMultiplier <= 0 {
		return errors.New("moveSpeedMultiplier must be positive")
	}
	if len(d.ArmorOptions) == 0 {
		return errors.New("armorOptions is empty")
	}
	armorSeen := make(map[string]bool)
	for _, a := range d.ArmorOptions {
		if a.ID == "" {
			return errors.New("armor option missing id")
		}
		if armorSeen[a.ID] {
			return fmt.Errorf("duplicate armor option %q", a.ID)
		}
		if a.DamageReduction < 0 || a.DamageReduction >= 1 {
			return fmt.Errorf("armor %q damageReduction out of range", a.ID)
		}
		armorSeen[a.ID] = true
	}
	if !armorSeen[d.DefaultArmor] {
		return fmt.Errorf("defaultArmor %q is not defined", d.DefaultArmor)
	}
	if len(d.Gadgets) == 0 && d.DefaultGadget != "" {
		return errors.New("gadgets empty but defaultGadget set")
	}
	if d.DefaultGadget != "" && !contains(d.Gadgets, d.DefaultGadget) {
		return fmt.Errorf("defaultGadget %q is not in gadgets", d.DefaultGadget)
	}
	if d.DefaultPrimary == "" || d.DefaultSecondary == "" {
		return errors.New("default primary/secondary required")
	}
	return nil
}

// LoadCatalogFile reads a classes catalog from disk.
func LoadCatalogFile(path string) (*Catalog, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("classes: read %s: %w", path, err)
	}
	return LoadCatalog(data)
}

// DefaultClassesPath locates shared/data/classes.json across common working
// directories and source-tree layouts (mirrors combat.DefaultWeaponsPath).
func DefaultClassesPath() string {
	rel := filepath.Join("shared", "data", "classes.json")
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

// ClassByID returns a class definition by id (case-insensitive).
func (c *Catalog) ClassByID(id string) (*Definition, bool) {
	if c == nil {
		return nil, false
	}
	def, ok := c.byID[strings.ToLower(strings.TrimSpace(id))]
	return def, ok
}

// ArmorOption returns the armor option with id for a class.
func (d *Definition) ArmorOption(id string) (ArmorOption, bool) {
	if d == nil {
		return ArmorOption{}, false
	}
	for _, a := range d.ArmorOptions {
		if a.ID == id {
			return a, true
		}
	}
	return ArmorOption{}, false
}

// AllowsWeapon reports whether a weapon is legal for the class primary pool.
func (d *Definition) AllowsPrimary(w *combat.Weapon) bool {
	if d == nil || w == nil {
		return false
	}
	if w.Slot != "primary" {
		return false
	}
	if contains(d.AllowedWeapons, w.ID) {
		return true
	}
	return contains(d.WeaponCategories, w.Category)
}

// AllowsGadget reports whether the gadget id belongs to the class gadget pool.
func (d *Definition) AllowsGadget(id string) bool {
	if d == nil {
		return false
	}
	return contains(d.Gadgets, id)
}

// Resolved is a fully populated, validated loadout with its class/armor data.
type Resolved struct {
	Loadout Loadout
	Class   *Definition
	Armor   ArmorOption
	Primary *combat.Weapon
	Second  *combat.Weapon
	// Effective (base + attachment modifiers) weapon configs and canonical ids.
	EffectivePrimary     *combat.Weapon
	EffectiveSecondary   *combat.Weapon
	PrimaryAttachments   []string
	SecondaryAttachments []string
}

// Resolve fills class defaults and validates every slot against the class pool
// and the weapon registry. Empty loadout fields use class defaults; an
// unknown/illegal non-empty value is rejected with a stable reason.
func (c *Catalog) Resolve(l Loadout, weapons *combat.Registry, attachmentRegs ...*combat.AttachmentRegistry) (Resolved, error) {
	if c == nil {
		return Resolved{}, &ValidationError{Reason: ReasonInvalidClass, Message: "class catalog unavailable"}
	}
	classID := strings.ToLower(strings.TrimSpace(l.ClassID))
	def, ok := c.ClassByID(classID)
	if !ok {
		return Resolved{}, &ValidationError{Reason: ReasonInvalidClass, Message: fmt.Sprintf("unknown class %q", l.ClassID)}
	}
	res := Resolved{Class: def}
	res.Loadout.ClassID = def.ID

	// Primary weapon: required category and primary slot.
	primaryID := strings.TrimSpace(l.Primary)
	if primaryID == "" {
		primaryID = def.DefaultPrimary
	}
	primary, ok := weapons.WeaponByID(primaryID)
	if !ok {
		return Resolved{}, &ValidationError{Reason: ReasonUnknownWeapon, Message: fmt.Sprintf("unknown primary weapon %q", primaryID)}
	}
	if primary.Slot != "primary" {
		return Resolved{}, &ValidationError{Reason: ReasonInvalidSlot, Message: fmt.Sprintf("weapon %q is not a primary slot weapon", primary.ID)}
	}
	if !def.AllowsPrimary(primary) {
		return Resolved{}, &ValidationError{Reason: ReasonWeaponNotAllowed, Message: fmt.Sprintf("weapon %q (%s) is not allowed for class %s", primary.ID, primary.Category, def.ID)}
	}
	res.Primary = primary
	res.Loadout.Primary = primary.ID

	// Secondary weapon: pistol slot, available to all classes.
	secondaryID := strings.TrimSpace(l.Secondary)
	if secondaryID == "" {
		secondaryID = def.DefaultSecondary
	}
	secondary, ok := weapons.WeaponByID(secondaryID)
	if !ok {
		return Resolved{}, &ValidationError{Reason: ReasonUnknownWeapon, Message: fmt.Sprintf("unknown secondary weapon %q", secondaryID)}
	}
	if secondary.Slot != "secondary" || secondary.Category != "pistol" {
		return Resolved{}, &ValidationError{Reason: ReasonInvalidSlot, Message: fmt.Sprintf("weapon %q is not a secondary pistol", secondary.ID)}
	}
	res.Second = secondary
	res.Loadout.Secondary = secondary.ID

	// Gadget slot: class-specific allowed pool.
	gadget := strings.TrimSpace(l.Gadget)
	if gadget == "" {
		gadget = def.DefaultGadget
	}
	if gadget != "" && !def.AllowsGadget(gadget) {
		return Resolved{}, &ValidationError{Reason: ReasonInvalidGadget, Message: fmt.Sprintf("gadget %q is not available for class %s", gadget, def.ID)}
	}
	res.Loadout.Gadget = gadget

	// Armor option: class-specific.
	armorID := strings.TrimSpace(l.Armor)
	if armorID == "" {
		armorID = def.DefaultArmor
	}
	armor, ok := def.ArmorOption(armorID)
	if !ok {
		return Resolved{}, &ValidationError{Reason: ReasonInvalidArmor, Message: fmt.Sprintf("armor %q is not available for class %s", armorID, def.ID)}
	}
	res.Armor = armor
	res.Loadout.Armor = armor.ID

	// T18 attachments: parse canonical selection, validate per weapon slot
	// (unknown id, duplicate attachment slot, weapon/category compatibility)
	// and compute server-authoritative effective weapon parameters.
	var attReg *combat.AttachmentRegistry
	for _, reg := range attachmentRegs {
		if reg != nil {
			attReg = reg
			break
		}
	}
	selection, err := combat.ParseAttachmentSelection(l.Attachments)
	if err != nil {
		return Resolved{}, attachmentValidationError(err)
	}
	if len(selection.Primary) > 0 || len(selection.Secondary) > 0 {
		if attReg == nil {
			return Resolved{}, &ValidationError{Reason: ReasonInvalidAttachmentSelection, Message: "attachment registry unavailable"}
		}
	}
	res.EffectivePrimary = primary
	res.EffectiveSecondary = secondary
	if attReg != nil {
		effPrimary, primaryIDs, err := attReg.EffectiveWeapon(primary, selection.Primary)
		if err != nil {
			return Resolved{}, attachmentValidationError(err)
		}
		effSecondary, secondaryIDs, err := attReg.EffectiveWeapon(secondary, selection.Secondary)
		if err != nil {
			return Resolved{}, attachmentValidationError(err)
		}
		res.EffectivePrimary = effPrimary
		res.EffectiveSecondary = effSecondary
		res.PrimaryAttachments = primaryIDs
		res.SecondaryAttachments = secondaryIDs
	}
	res.Loadout.Attachments = combat.FormatAttachmentSelection(res.PrimaryAttachments, res.SecondaryAttachments)
	return res, nil
}

func attachmentValidationError(err error) *ValidationError {
	var aerr *combat.AttachmentError
	if errors.As(err, &aerr) {
		return &ValidationError{Reason: aerr.Reason, Message: aerr.Message}
	}
	return &ValidationError{Reason: ReasonInvalidAttachmentSelection, Message: err.Error()}
}

// ValidateWeaponCatalog cross-checks the weapon data table against the class
// catalog: every weapon's allowedClasses must equal the classes whose primary
// pool allows its category (all classes for secondary pistols), every primary
// weapon must be usable by at least one class, and every class default weapon
// must exist and be legal for that class.
func (c *Catalog) ValidateWeaponCatalog(reg *combat.Registry) error {
	if c == nil || reg == nil {
		return errors.New("classes: catalog or weapon registry unavailable")
	}
	allowed := func(w *combat.Weapon) []string {
		if w.Slot == "secondary" {
			out := make([]string, 0, len(c.Classes))
			for _, def := range c.Classes {
				out = append(out, def.ID)
			}
			return out
		}
		var out []string
		for _, def := range c.Classes {
			if contains(def.WeaponCategories, w.Category) || contains(def.AllowedWeapons, w.ID) {
				out = append(out, def.ID)
			}
		}
		return out
	}
	sameSet := func(a, b []string) bool {
		if len(a) != len(b) {
			return false
		}
		seen := make(map[string]bool, len(a))
		for _, x := range a {
			if seen[x] {
				return false
			}
			seen[x] = true
		}
		for _, x := range b {
			if !seen[x] {
				return false
			}
		}
		return true
	}
	for i := range reg.Weapons {
		w := &reg.Weapons[i]
		want := allowed(w)
		if len(want) == 0 {
			return fmt.Errorf("classes: weapon %q (%s) is not usable by any class", w.ID, w.Category)
		}
		if !sameSet(w.AllowedClasses, want) {
			return fmt.Errorf("classes: weapon %q allowedClasses=%v, want %v derived from classes.json", w.ID, w.AllowedClasses, want)
		}
	}
	for _, def := range c.Classes {
		primary, ok := reg.WeaponByID(def.DefaultPrimary)
		if !ok {
			return fmt.Errorf("classes: %s defaultPrimary %q unknown", def.ID, def.DefaultPrimary)
		}
		if !def.AllowsPrimary(primary) {
			return fmt.Errorf("classes: %s defaultPrimary %q not allowed by class pool", def.ID, def.DefaultPrimary)
		}
		secondary, ok := reg.WeaponByID(def.DefaultSecondary)
		if !ok {
			return fmt.Errorf("classes: %s defaultSecondary %q unknown", def.ID, def.DefaultSecondary)
		}
		if secondary.Slot != "secondary" || secondary.Category != "pistol" {
			return fmt.Errorf("classes: %s defaultSecondary %q is not a secondary pistol", def.ID, def.DefaultSecondary)
		}
	}
	return nil
}

func contains(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}
