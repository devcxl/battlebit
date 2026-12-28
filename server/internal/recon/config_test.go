package recon

import (
	"strings"
	"testing"
)

func TestLoadConfigFileValidatesDefaultsAndAnnotations(t *testing.T) {
	path := FindConfigPath()
	if path == "" {
		t.Fatal("recon.json not found")
	}
	cfg, err := LoadConfigFile(path)
	if err != nil {
		t.Fatalf("LoadConfigFile: %v", err)
	}
	if !ClassAllowed("recon", cfg.Classes.AirDrone) || ClassAllowed("assault", cfg.Classes.AirDrone) {
		t.Fatalf("air drone class permissions = %+v", cfg.Classes)
	}
	if !ClassAllowed("recon", cfg.Classes.MarkerBonus) || ClassAllowed("medic", cfg.Classes.MarkerBonus) {
		t.Fatalf("marker bonus class permissions = %+v", cfg.Classes)
	}
	d := cfg.AirDrone
	if d.ID != "air_drone" || d.GadgetID != "air_drone" || d.MaxActivePerPlayer < 1 ||
		d.ScanRadius <= 0 || d.DetonateRadius <= 0 || d.MaxDistanceFromOwner <= 0 {
		t.Fatalf("airDrone config = %+v", d)
	}
	if cfg.MarkerBonus.TTLMultiplier <= 1 || cfg.MarkerBonus.CooldownMultiplier >= 1 ||
		cfg.MarkerBonus.MaxPerPlayer <= 4 || cfg.MarkerBonus.RangeMultiplier <= 1 {
		t.Fatalf("markerBonus config = %+v", cfg.MarkerBonus)
	}
	if cfg.SniperVehicle.AmmoType == "" || len(cfg.DesignParameters) == 0 || cfg.Source == "" {
		t.Fatalf("annotations missing: %+v", cfg)
	}
}

func TestLoadConfigRejectsInvalidValues(t *testing.T) {
	base, err := LoadConfigFile(FindConfigPath())
	if err != nil {
		t.Fatalf("load base: %v", err)
	}
	cases := []struct {
		name string
		edit func(*Config)
		want string
	}{
		{"max_altitude", func(c *Config) { c.AirDrone.MaxAltitude = c.AirDrone.MinAltitude }, "altitude"},
		{"scan_radius", func(c *Config) { c.AirDrone.ScanRadius = 0 }, "scan"},
		{"detonate_radius", func(c *Config) { c.AirDrone.DetonateRadius = 0 }, "detonate"},
		{"ttl", func(c *Config) { c.MarkerBonus.TTLMultiplier = 0 }, "markerBonus"},
		{"ammo_type", func(c *Config) { c.SniperVehicle.AmmoType = "" }, "ammoType"},
		{"class", func(c *Config) { c.Classes.AirDrone = []string{"squad_leader"} }, "unknown class"},
		{"annotations", func(c *Config) { c.Source = "" }, "source/designParameters"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			bad := *base
			bad.Classes = base.Classes
			bad.AirDrone = base.AirDrone
			bad.MarkerBonus = base.MarkerBonus
			bad.SniperVehicle = base.SniperVehicle
			bad.DesignParameters = append([]string(nil), base.DesignParameters...)
			tc.edit(&bad)
			err := bad.Validate()
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("Validate = %v, want substring %q", err, tc.want)
			}
		})
	}
}
