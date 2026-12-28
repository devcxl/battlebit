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
	"strings"
)

// AttachmentsFormatVersion is the supported attachments.json schema version.
const AttachmentsFormatVersion = 1

// Attachment rejection reasons (stable for loadout audit/log/tests).
const (
	AttachmentReasonInvalidSelection = "invalid_attachment_selection"
	AttachmentReasonUnknown          = "unknown_attachment"
	AttachmentReasonDuplicateSlot    = "duplicate_attachment_slot"
	AttachmentReasonNotCompatible    = "attachment_not_compatible"
)

// AttachmentError is a deterministic invalid attachment selection error.
type AttachmentError struct {
	Reason  string
	Message string
}

func (e *AttachmentError) Error() string {
	if e.Message == "" {
		return e.Reason
	}
	return e.Reason + ": " + e.Message
}

func attErr(reason, format string, args ...any) *AttachmentError {
	return &AttachmentError{Reason: reason, Message: fmt.Sprintf(format, args...)}
}

// AttachmentSlot is one BattleBit attachment category.
type AttachmentSlot struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	NameEn string `json:"nameEn"`
	Note   string `json:"note,omitempty"`
}

// Modifier is one additive/multiplicative parameter modifier.
type Modifier struct {
	Stat  string  `json:"stat"`
	Op    string  `json:"op"` // "add" | "mul"
	Value float64 `json:"value"`
}

// Attachment is one default-unlocked attachment definition.
type Attachment struct {
	ID                   string     `json:"id"`
	Name                 string     `json:"name"`
	Slot                 string     `json:"slot"`
	CompatibleCategories []string   `json:"compatibleCategories"`
	CompatibleWeapons    []string   `json:"compatibleWeapons,omitempty"`
	Modifiers            []Modifier `json:"modifiers"`
	AudioSlot            string     `json:"audioSlot,omitempty"`
	Source               string     `json:"source"`
	Notes                string     `json:"notes"`
}

// AttachmentRegistry is the immutable attachment table loaded from
// shared/data/attachments.json.
type AttachmentRegistry struct {
	FormatVersion int              `json:"formatVersion"`
	Comment       string           `json:"comment,omitempty"`
	Unlocks       UnlockPolicy     `json:"unlocks"`
	Slots         []AttachmentSlot `json:"slots"`
	Attachments   []Attachment     `json:"attachments"`
	byID          map[string]*Attachment
	slotOrder     map[string]int
}

// WeaponAttachments is a parsed selection of attachment ids per weapon slot.
type WeaponAttachments struct {
	Primary   []string
	Secondary []string
}

var supportedModifierStats = map[string]bool{
	"damage": true, "fireRate": true, "magazineSize": true, "reserveAmmo": true,
	"reloadTime": true, "adsTime": true, "switchTime": true, "muzzleVelocity": true,
	"lifetime": true, "maxRange": true, "gravity": true, "spreadHip": true,
	"spreadADS": true, "recoilPitch": true, "recoilYaw": true,
	"armorDamageMultiplier": true, "headshotMultiplier": true,
	"lightArmorDamage": true, "heavyArmorDamage": true, "soundSpread": true,
}

// LoadAttachmentRegistry parses and validates attachments.json strictly.
func LoadAttachmentRegistry(data []byte) (*AttachmentRegistry, error) {
	var reg AttachmentRegistry
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&reg); err != nil {
		return nil, fmt.Errorf("combat: decode attachments: %w", err)
	}
	if reg.FormatVersion != AttachmentsFormatVersion {
		return nil, fmt.Errorf("combat: unsupported attachments formatVersion %d", reg.FormatVersion)
	}
	if reg.Unlocks.Enabled || !reg.Unlocks.AllDefaultUnlocked {
		return nil, errors.New("combat: attachments must all be unlocked by default")
	}
	if len(reg.Slots) == 0 || len(reg.Attachments) == 0 {
		return nil, errors.New("combat: attachments registry is empty")
	}
	reg.byID = make(map[string]*Attachment, len(reg.Attachments))
	reg.slotOrder = make(map[string]int, len(reg.Slots))
	for i, slot := range reg.Slots {
		if slot.ID == "" {
			return nil, fmt.Errorf("combat: attachment slot[%d] missing id", i)
		}
		if _, dup := reg.slotOrder[slot.ID]; dup {
			return nil, fmt.Errorf("combat: duplicate attachment slot %q", slot.ID)
		}
		reg.slotOrder[slot.ID] = i
	}
	for i := range reg.Attachments {
		a := &reg.Attachments[i]
		if a.ID == "" {
			return nil, fmt.Errorf("combat: attachment[%d] missing id", i)
		}
		if _, dup := reg.byID[a.ID]; dup {
			return nil, fmt.Errorf("combat: duplicate attachment id %q", a.ID)
		}
		if _, ok := reg.slotOrder[a.Slot]; !ok {
			return nil, fmt.Errorf("combat: attachment %q has unknown slot %q", a.ID, a.Slot)
		}
		if len(a.CompatibleCategories) == 0 && len(a.CompatibleWeapons) == 0 {
			return nil, fmt.Errorf("combat: attachment %q has no compatible categories/weapons", a.ID)
		}
		for _, cat := range a.CompatibleCategories {
			if !containsString(StandardWeaponCategories, cat) {
				return nil, fmt.Errorf("combat: attachment %q unknown category %q", a.ID, cat)
			}
		}
		if a.Source == "" || a.Notes == "" {
			return nil, fmt.Errorf("combat: attachment %q requires source/notes", a.ID)
		}
		if len(a.Modifiers) == 0 && a.AudioSlot == "" {
			return nil, fmt.Errorf("combat: attachment %q has no modifiers or audioSlot", a.ID)
		}
		for j, m := range a.Modifiers {
			if !supportedModifierStats[m.Stat] {
				return nil, fmt.Errorf("combat: attachment %q modifier[%d] unknown stat %q", a.ID, j, m.Stat)
			}
			if m.Op != "add" && m.Op != "mul" {
				return nil, fmt.Errorf("combat: attachment %q modifier[%d] unknown op %q", a.ID, j, m.Op)
			}
			if math.IsNaN(m.Value) || math.IsInf(m.Value, 0) {
				return nil, fmt.Errorf("combat: attachment %q modifier[%d] non-finite value", a.ID, j)
			}
			if m.Op == "mul" && m.Value <= 0 {
				return nil, fmt.Errorf("combat: attachment %q modifier[%d] mul value must be positive", a.ID, j)
			}
		}
		reg.byID[a.ID] = a
	}
	return &reg, nil
}

// LoadAttachmentRegistryFile reads an attachment registry from disk.
func LoadAttachmentRegistryFile(path string) (*AttachmentRegistry, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("combat: read attachments %s: %w", path, err)
	}
	return LoadAttachmentRegistry(data)
}

// DefaultAttachmentsPath locates shared/data/attachments.json across common
// working directories and source-tree layouts.
func DefaultAttachmentsPath() string {
	rel := filepath.Join("shared", "data", "attachments.json")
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

// AttachmentByID returns an attachment definition by id.
func (r *AttachmentRegistry) AttachmentByID(id string) (*Attachment, bool) {
	if r == nil {
		return nil, false
	}
	a, ok := r.byID[id]
	return a, ok
}

// ValidateAgainst checks weapon references and category compatibility against a
// loaded weapon registry (cross-table schema validation).
func (r *AttachmentRegistry) ValidateAgainst(weapons *Registry) error {
	if r == nil || weapons == nil {
		return nil
	}
	for _, a := range r.Attachments {
		for _, wid := range a.CompatibleWeapons {
			if _, ok := weapons.WeaponByID(wid); !ok {
				return fmt.Errorf("combat: attachment %q references unknown weapon %q", a.ID, wid)
			}
		}
	}
	return nil
}

// Compatible reports whether an attachment can be mounted on a weapon.
func (a *Attachment) Compatible(w *Weapon) bool {
	if a == nil || w == nil {
		return false
	}
	if containsString(a.CompatibleWeapons, w.ID) {
		return true
	}
	return containsString(a.CompatibleCategories, w.Category)
}

// ParseAttachmentSelection parses the canonical protocol/localStorage string
// "primary=id,primary=id2,secondary=id". Empty string means no attachments.
func ParseAttachmentSelection(encoded string) (WeaponAttachments, error) {
	var out WeaponAttachments
	encoded = strings.TrimSpace(encoded)
	if encoded == "" {
		return out, nil
	}
	for _, raw := range strings.Split(encoded, ",") {
		entry := strings.TrimSpace(raw)
		if entry == "" {
			return out, attErr(AttachmentReasonInvalidSelection, "empty attachment entry")
		}
		parts := strings.SplitN(entry, "=", 2)
		if len(parts) != 2 {
			return out, attErr(AttachmentReasonInvalidSelection, "malformed attachment entry %q (want weaponSlot=attachmentId)", entry)
		}
		weaponSlot := strings.TrimSpace(parts[0])
		id := strings.TrimSpace(parts[1])
		if id == "" {
			return out, attErr(AttachmentReasonInvalidSelection, "empty attachment id in %q", entry)
		}
		switch weaponSlot {
		case "primary":
			out.Primary = append(out.Primary, id)
		case "secondary":
			out.Secondary = append(out.Secondary, id)
		default:
			return out, attErr(AttachmentReasonInvalidSelection, "unknown weapon slot %q (want primary|secondary)", weaponSlot)
		}
	}
	return out, nil
}

// FormatAttachmentSelection encodes a canonical string sorted by weapon slot
// then attachment id (order independent of client submission).
func FormatAttachmentSelection(primary, secondary []string) string {
	var entries []string
	for _, id := range primary {
		entries = append(entries, "primary="+id)
	}
	for _, id := range secondary {
		entries = append(entries, "secondary="+id)
	}
	sort.Strings(entries)
	return strings.Join(entries, ",")
}

// ValidateSelection validates attachment ids for one weapon: unknown ids,
// duplicate attachment slots, and weapon/category compatibility are rejected.
// The returned attachments are ordered deterministically by slot registry order.
func (r *AttachmentRegistry) ValidateSelection(w *Weapon, ids []string) ([]*Attachment, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	if r == nil {
		return nil, attErr(AttachmentReasonInvalidSelection, "attachment registry unavailable")
	}
	if w == nil {
		return nil, attErr(AttachmentReasonInvalidSelection, "weapon unavailable")
	}
	selected := make([]*Attachment, 0, len(ids))
	usedSlots := make(map[string]string, len(ids))
	for _, id := range ids {
		a, ok := r.byID[id]
		if !ok {
			return nil, attErr(AttachmentReasonUnknown, "unknown attachment %q", id)
		}
		if prev, dup := usedSlots[a.Slot]; dup {
			return nil, attErr(AttachmentReasonDuplicateSlot, "attachment slot %q already used by %q (conflicts with %q)", a.Slot, prev, a.ID)
		}
		if !a.Compatible(w) {
			return nil, attErr(AttachmentReasonNotCompatible, "attachment %q (%s) is not compatible with weapon %q (%s)", a.ID, a.Slot, w.ID, w.Category)
		}
		usedSlots[a.Slot] = a.ID
		selected = append(selected, a)
	}
	sort.SliceStable(selected, func(i, j int) bool {
		si, sj := r.slotOrder[selected[i].Slot], r.slotOrder[selected[j].Slot]
		if si != sj {
			return si < sj
		}
		return selected[i].ID < selected[j].ID
	})
	return selected, nil
}

// EffectiveWeapon returns a deep copy of base with the selected attachment
// modifiers applied deterministically. Invalid combinations return an
// *AttachmentError; effective values are re-validated against the weapon schema.
func (r *AttachmentRegistry) EffectiveWeapon(base *Weapon, ids []string) (*Weapon, []string, error) {
	if base == nil {
		return nil, nil, attErr(AttachmentReasonInvalidSelection, "weapon unavailable")
	}
	selected, err := r.ValidateSelection(base, ids)
	if err != nil {
		return nil, nil, err
	}
	eff := cloneWeapon(base)
	canonical := make([]string, 0, len(selected))
	for _, a := range selected {
		canonical = append(canonical, a.ID)
		for _, m := range a.Modifiers {
			if err := applyModifier(eff, m); err != nil {
				return nil, nil, attErr(AttachmentReasonInvalidSelection, "attachment %q: %v", a.ID, err)
			}
		}
		if a.AudioSlot != "" {
			eff.AudioSlot = a.AudioSlot
		}
	}
	if err := validateWeapon(eff); err != nil {
		return nil, nil, attErr(AttachmentReasonInvalidSelection, "effective weapon %q invalid: %v", base.ID, err)
	}
	return eff, canonical, nil
}

func cloneWeapon(w *Weapon) *Weapon {
	cp := *w
	cp.Falloff = append([]FalloffPoint(nil), w.Falloff...)
	cp.AllowedClasses = append([]string(nil), w.AllowedClasses...)
	cp.DesignParameters = append([]string(nil), w.DesignParameters...)
	return &cp
}

func applyModifier(w *Weapon, m Modifier) error {
	get := func() float64 {
		switch m.Stat {
		case "damage":
			return w.Damage
		case "fireRate":
			return w.FireRate
		case "magazineSize":
			return float64(w.MagazineSize)
		case "reserveAmmo":
			return float64(w.ReserveAmmo)
		case "reloadTime":
			return w.ReloadTime
		case "adsTime":
			return w.ADSTime
		case "switchTime":
			return w.SwitchTime
		case "muzzleVelocity":
			return w.MuzzleVelocity
		case "lifetime":
			return w.Lifetime
		case "maxRange":
			return w.MaxRange
		case "gravity":
			return w.Gravity
		case "spreadHip":
			return w.Spread.Hip
		case "spreadADS":
			return w.Spread.ADS
		case "recoilPitch":
			return w.Recoil.Pitch
		case "recoilYaw":
			return w.Recoil.Yaw
		case "armorDamageMultiplier":
			return w.ArmorDamageMultiplier
		case "headshotMultiplier":
			return w.HeadshotMultiplier
		case "lightArmorDamage":
			return w.LightArmorDamage
		case "heavyArmorDamage":
			return w.HeavyArmorDamage
		case "soundSpread":
			return w.SoundSpread
		}
		return 0
	}
	next := get()
	switch m.Op {
	case "add":
		next += m.Value
	case "mul":
		next *= m.Value
	default:
		return fmt.Errorf("unknown op %q", m.Op)
	}
	set := func() error {
		roundInt := func(v float64) (int, error) {
			if math.IsNaN(v) || math.IsInf(v, 0) {
				return 0, errors.New("non-finite integer value")
			}
			return int(math.Round(v)), nil
		}
		switch m.Stat {
		case "damage":
			w.Damage = next
		case "fireRate":
			w.FireRate = next
		case "magazineSize":
			v, err := roundInt(next)
			if err != nil {
				return err
			}
			w.MagazineSize = v
		case "reserveAmmo":
			v, err := roundInt(next)
			if err != nil {
				return err
			}
			w.ReserveAmmo = v
		case "reloadTime":
			w.ReloadTime = next
		case "adsTime":
			w.ADSTime = next
		case "switchTime":
			w.SwitchTime = next
		case "muzzleVelocity":
			w.MuzzleVelocity = next
		case "lifetime":
			w.Lifetime = next
		case "maxRange":
			w.MaxRange = next
		case "gravity":
			w.Gravity = next
		case "spreadHip":
			w.Spread.Hip = next
		case "spreadADS":
			w.Spread.ADS = next
		case "recoilPitch":
			w.Recoil.Pitch = next
		case "recoilYaw":
			w.Recoil.Yaw = next
		case "armorDamageMultiplier":
			w.ArmorDamageMultiplier = next
		case "headshotMultiplier":
			w.HeadshotMultiplier = next
		case "lightArmorDamage":
			w.LightArmorDamage = next
		case "heavyArmorDamage":
			w.HeavyArmorDamage = next
		case "soundSpread":
			w.SoundSpread = next
		default:
			return fmt.Errorf("unknown stat %q", m.Stat)
		}
		return nil
	}
	return set()
}
