// Package recon loads shared/data/recon.json (T26) and exposes tunable design
// parameters for Recon-exclusive Air Drone, marker bonus and sniper-vs-vehicle
// damage rules.
package recon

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

// FormatVersion is the supported recon.json schema version.
const FormatVersion = 1

// ClassesConfig lists class ids allowed per equipment family.
type ClassesConfig struct {
	AirDrone    []string `json:"air_drone"`
	MarkerBonus []string `json:"marker_bonus"`
}

// AirDroneConfig carries Air Drone design parameters.
type AirDroneConfig struct {
	ID                    string  `json:"id"`
	DisplayName           string  `json:"displayName"`
	GadgetID              string  `json:"gadgetId"`
	NumericID             uint32  `json:"numericId"`
	MaxDeployments        int     `json:"maxDeployments"`
	MaxActivePerPlayer    int     `json:"maxActivePerPlayer"`
	CooldownSeconds       float64 `json:"cooldownSeconds"`
	LifetimeSeconds       float64 `json:"lifetimeSeconds"`
	Health                int     `json:"health"`
	Speed                 float64 `json:"speed"`
	VerticalSpeed         float64 `json:"verticalSpeed"`
	TurnRateRadPerSec     float64 `json:"turnRateRadPerSec"`
	MinAltitude           float64 `json:"minAltitude"`
	MaxAltitude           float64 `json:"maxAltitude"`
	MaxDistanceFromOwner  float64 `json:"maxDistanceFromOwner"`
	CollisionRadius       float64 `json:"collisionRadius"`
	CollisionHeight       float64 `json:"collisionHeight"`
	ScanEnabled           bool    `json:"scanEnabled"`
	ScanRadius            float64 `json:"scanRadius"`
	ScanIntervalSeconds   float64 `json:"scanIntervalSeconds"`
	ScanMaxTargets        int     `json:"scanMaxTargets"`
	AutoMark              bool    `json:"autoMark"`
	DetonateEnabled       bool    `json:"detonateEnabled"`
	DetonateRadius        float64 `json:"detonateRadius"`
	DetonateDamage        float64 `json:"detonateDamage"`
	DetonateVehicleDamage float64 `json:"detonateVehicleDamage"`
	DetonateOnExpire      bool    `json:"detonateOnExpire"`
	AudioSlot             string  `json:"audioSlot"`
}

// MarkerBonusConfig carries Recon marker bonus design parameters.
type MarkerBonusConfig struct {
	TTLMultiplier      float64 `json:"ttlMultiplier"`
	CooldownMultiplier float64 `json:"cooldownMultiplier"`
	MaxPerPlayer       int     `json:"maxPerPlayer"`
	RangeMultiplier    float64 `json:"rangeMultiplier"`
}

// SniperVehicleConfig carries recoil-free sniper/DMR anti-vehicle params.
type SniperVehicleConfig struct {
	AmmoType            string  `json:"ammoType"`
	UseFalloff          bool    `json:"useFalloff"`
	DMRLightArmorDamage float64 `json:"dmrLightArmorDamage"`
	DMRHeavyArmorDamage float64 `json:"dmrHeavyArmorDamage"`
}

// Config mirrors shared/data/recon.json.
type Config struct {
	FormatVersion    int                 `json:"formatVersion"`
	Comment          string              `json:"comment,omitempty"`
	Source           string              `json:"source"`
	DesignParameters []string            `json:"designParameters"`
	Classes          ClassesConfig       `json:"classes"`
	AirDrone         AirDroneConfig      `json:"airDrone"`
	MarkerBonus      MarkerBonusConfig   `json:"markerBonus"`
	SniperVehicle    SniperVehicleConfig `json:"sniperVehicle"`
}

// DefaultConfig returns the baseline design parameters.
func DefaultConfig() *Config {
	return &Config{
		FormatVersion:    FormatVersion,
		Source:           "BattleBit facts baseline + design parameters",
		DesignParameters: []string{"all numeric values are design parameters"},
		Classes: ClassesConfig{
			AirDrone:    []string{"recon"},
			MarkerBonus: []string{"recon"},
		},
		AirDrone: AirDroneConfig{
			ID: "air_drone", DisplayName: "空中无人机", GadgetID: "air_drone", NumericID: 250,
			MaxDeployments: 2, MaxActivePerPlayer: 1, CooldownSeconds: 5, LifetimeSeconds: 30,
			Health: 60, Speed: 9, VerticalSpeed: 4, TurnRateRadPerSec: 2.2,
			MinAltitude: 1.5, MaxAltitude: 25, MaxDistanceFromOwner: 90,
			CollisionRadius: 0.35, CollisionHeight: 0.7,
			ScanEnabled: true, ScanRadius: 22, ScanIntervalSeconds: 0.5, ScanMaxTargets: 8,
			AutoMark: true, DetonateEnabled: true, DetonateRadius: 6,
			DetonateDamage: 70, DetonateVehicleDamage: 80, AudioSlot: "drone_scan",
		},
		MarkerBonus: MarkerBonusConfig{
			TTLMultiplier: 1.5, CooldownMultiplier: 0.5, MaxPerPlayer: 6, RangeMultiplier: 1.5,
		},
		SniperVehicle: SniperVehicleConfig{
			AmmoType: "sniper", UseFalloff: true,
		},
	}
}

// LoadConfig parses and validates a recon.json document.
func LoadConfig(data []byte) (*Config, error) {
	var cfg Config
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&cfg); err != nil {
		return nil, fmt.Errorf("recon: decode config: %w", err)
	}
	if cfg.FormatVersion != FormatVersion {
		return nil, fmt.Errorf("recon: unsupported formatVersion %d", cfg.FormatVersion)
	}
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	return &cfg, nil
}

// LoadConfigFile reads a recon.json file.
func LoadConfigFile(path string) (*Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("recon: read %s: %w", path, err)
	}
	return LoadConfig(data)
}

// FindConfigPath locates shared/data/recon.json.
func FindConfigPath() string {
	rel := filepath.Join("shared", "data", "recon.json")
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

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }

// Validate rejects malformed parameters and missing provenance annotations.
func (c *Config) Validate() error {
	if c.FormatVersion != FormatVersion {
		return fmt.Errorf("recon: unsupported formatVersion %d", c.FormatVersion)
	}
	if strings.TrimSpace(c.Source) == "" || len(c.DesignParameters) == 0 {
		return errors.New("recon: source/designParameters annotations are required")
	}
	if err := validateClasses(c.Classes); err != nil {
		return err
	}
	d := &c.AirDrone
	if d.ID == "" || d.GadgetID == "" || d.NumericID == 0 {
		return errors.New("recon: airDrone id/gadgetId/numericId required")
	}
	if d.MaxDeployments <= 0 || d.MaxActivePerPlayer <= 0 || d.Health <= 0 {
		return errors.New("recon: airDrone limits/health must be positive")
	}
	if d.CooldownSeconds <= 0 || d.LifetimeSeconds <= 0 || d.Speed <= 0 ||
		d.VerticalSpeed <= 0 || d.TurnRateRadPerSec <= 0 || !finite(d.CooldownSeconds) {
		return errors.New("recon: airDrone cooldown/lifetime/speed invalid")
	}
	if d.MinAltitude < 0 || d.MaxAltitude <= d.MinAltitude || d.MaxDistanceFromOwner <= 0 ||
		d.CollisionRadius <= 0 || d.CollisionHeight <= 0 {
		return errors.New("recon: airDrone altitude/distance/collision invalid")
	}
	if d.ScanEnabled {
		if d.ScanRadius <= 0 || d.ScanIntervalSeconds <= 0 || d.ScanMaxTargets <= 0 {
			return errors.New("recon: airDrone scan parameters invalid")
		}
	}
	if d.DetonateEnabled {
		if d.DetonateRadius <= 0 || d.DetonateDamage <= 0 || d.DetonateVehicleDamage < 0 {
			return errors.New("recon: airDrone detonate parameters invalid")
		}
	}
	m := &c.MarkerBonus
	if m.TTLMultiplier <= 0 || m.CooldownMultiplier <= 0 || m.RangeMultiplier <= 0 ||
		m.MaxPerPlayer <= 0 || !finite(m.TTLMultiplier) {
		return errors.New("recon: markerBonus multipliers invalid")
	}
	s := &c.SniperVehicle
	if strings.TrimSpace(s.AmmoType) == "" {
		return errors.New("recon: sniperVehicle ammoType required")
	}
	if s.DMRLightArmorDamage < 0 || s.DMRHeavyArmorDamage < 0 ||
		!finite(s.DMRLightArmorDamage) || !finite(s.DMRHeavyArmorDamage) {
		return errors.New("recon: sniperVehicle dmr damage invalid")
	}
	return nil
}

func validateClasses(c ClassesConfig) error {
	for _, list := range [][]string{c.AirDrone, c.MarkerBonus} {
		if len(list) == 0 {
			return errors.New("recon: class permission list required")
		}
		for _, id := range list {
			switch strings.ToLower(strings.TrimSpace(id)) {
			case "assault", "medic", "engineer", "support", "recon":
			default:
				return fmt.Errorf("recon: unknown class %q", id)
			}
		}
	}
	return nil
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
