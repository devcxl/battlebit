package vehicles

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

// DamageFormatVersion is the supported vehicles-damage.json schema version.
const DamageFormatVersion = 1

// ArmorClassConfig holds the armor-class damage multiplier.
type ArmorClassConfig struct {
	DamageMultiplier float64 `json:"damageMultiplier"`
}

// DamageTable is the parameterized generic L-Armor/H-Armor damage model.
// Final damage = raw * ammoType[armorClass] * armorClass.DamageMultiplier.
// It is intentionally generic so RPGs, C4, anti-vehicle mines and mounted
// weapons can all route through one interface.
type DamageTable struct {
	FormatVersion    int                           `json:"formatVersion"`
	Comment          string                        `json:"comment,omitempty"`
	Source           string                        `json:"source,omitempty"`
	DesignParameters []string                      `json:"designParameters,omitempty"`
	ArmorClasses     map[string]ArmorClassConfig   `json:"armorClasses"`
	AmmoTypes        map[string]map[string]float64 `json:"ammoTypes"`
}

// DamageInput describes one incoming hit against a vehicle.
type DamageInput struct {
	RawDamage  float64
	ArmorClass ArmorClass
	AmmoType   string
}

// LoadDamageTable parses and validates a vehicles-damage.json document.
func LoadDamageTable(data []byte) (*DamageTable, error) {
	var t DamageTable
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&t); err != nil {
		return nil, fmt.Errorf("vehicles: decode damage table: %w", err)
	}
	if t.FormatVersion != DamageFormatVersion {
		return nil, fmt.Errorf("vehicles: unsupported damage formatVersion %d", t.FormatVersion)
	}
	if len(t.DesignParameters) == 0 || t.Source == "" {
		return nil, errors.New("vehicles: damage table source/designParameters required")
	}
	if len(t.ArmorClasses) == 0 || len(t.AmmoTypes) == 0 {
		return nil, errors.New("vehicles: damage table armorClasses/ammoTypes required")
	}
	for name, ac := range t.ArmorClasses {
		if ac.DamageMultiplier <= 0 || math.IsNaN(ac.DamageMultiplier) || math.IsInf(ac.DamageMultiplier, 0) {
			return nil, fmt.Errorf("vehicles: armor class %q invalid multiplier", name)
		}
	}
	for name, table := range t.AmmoTypes {
		if len(table) == 0 {
			return nil, fmt.Errorf("vehicles: ammo type %q has no armor entries", name)
		}
		for armor, mult := range table {
			if _, ok := t.ArmorClasses[armor]; !ok {
				return nil, fmt.Errorf("vehicles: ammo type %q references unknown armor %q", name, armor)
			}
			if mult < 0 || math.IsNaN(mult) || math.IsInf(mult, 0) {
				return nil, fmt.Errorf("vehicles: ammo type %q armor %q invalid multiplier", name, armor)
			}
		}
	}
	if _, ok := t.AmmoTypes["default"]; !ok {
		return nil, errors.New("vehicles: damage table requires default ammo type")
	}
	return &t, nil
}

// DefaultDamageTable returns the baseline T30-compatible table (L-Armor 1.0,
// H-Armor 0.5, default ammo multipliers 1.0).
func DefaultDamageTable() *DamageTable {
	return &DamageTable{
		FormatVersion: DamageFormatVersion,
		Source:        "T23 default design parameters",
		DesignParameters: []string{
			"armorClasses", "ammoTypes",
		},
		ArmorClasses: map[string]ArmorClassConfig{
			string(ArmorLight): {DamageMultiplier: 1.0},
			string(ArmorHeavy): {DamageMultiplier: 0.5},
		},
		AmmoTypes: map[string]map[string]float64{
			"default": {
				string(ArmorLight): 1.0,
				string(ArmorHeavy): 1.0,
			},
		},
	}
}

// LoadDefaultDamageTable loads shared/data/vehicles-damage.json, falling back
// to DefaultDamageTable when the file is missing.
func LoadDefaultDamageTable() (*DamageTable, error) {
	path := DefaultDamageTablePath()
	if path == "" {
		return DefaultDamageTable(), nil
	}
	return LoadDamageTableFile(path)
}

// LoadDamageTableFile reads a vehicles-damage.json file.
func LoadDamageTableFile(path string) (*DamageTable, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("vehicles: read damage table %s: %w", path, err)
	}
	return LoadDamageTable(data)
}

// DefaultDamageTablePath locates shared/data/vehicles-damage.json.
func DefaultDamageTablePath() string {
	rel := filepath.Join("shared", "data", "vehicles-damage.json")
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
	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c
		}
	}
	return ""
}

// Multiplier returns the combined ammo-type and armor-class multiplier.
// Unknown ammo types fall back to "default"; unknown armor classes return 0.
func (t *DamageTable) Multiplier(armor ArmorClass, ammoType string) float64 {
	if t == nil {
		return 0
	}
	ac, ok := t.ArmorClasses[string(armor)]
	if !ok || ac.DamageMultiplier <= 0 {
		return 0
	}
	table, ok := t.AmmoTypes[ammoType]
	if !ok {
		table = t.AmmoTypes["default"]
	}
	if table == nil {
		return 0
	}
	ammoMult, ok := table[string(armor)]
	if !ok {
		return 0
	}
	return ammoMult * ac.DamageMultiplier
}

// ApplyDamage computes final integer damage for one incoming hit. It is the
// generic L-Armor/H-Armor entry point used by RPGs and later anti-vehicle
// weapons/tools.
func (t *DamageTable) ApplyDamage(in DamageInput) int {
	if in.RawDamage <= 0 || math.IsNaN(in.RawDamage) || math.IsInf(in.RawDamage, 0) {
		return 0
	}
	mult := t.Multiplier(in.ArmorClass, in.AmmoType)
	if mult <= 0 {
		return 0
	}
	return int(math.Round(in.RawDamage * mult))
}

// ValidateArmor checks that an armor class exists in the table.
func (t *DamageTable) ValidateArmor(armor ArmorClass) bool {
	if t == nil {
		return false
	}
	_, ok := t.ArmorClasses[string(armor)]
	return ok
}
