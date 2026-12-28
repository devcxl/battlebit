package vehicles

import "errors"

// Config configures room-level vehicle behavior and optionally overrides or
// extends built-in vehicle type definitions (tests/debug).
type Config struct {
	// EnterRange is the maximum distance (meters) from a player to the vehicle
	// center allowed for entering (design parameter).
	EnterRange float64
	// DefaultCooldownSeconds is used when a map spawn point omits
	// cooldownSeconds (design parameter; spec §7.4 refresh 2-3 min).
	DefaultCooldownSeconds int
	// StateInterval is the tick cadence for periodic VehiclesState frames
	// (default 6 = 10Hz at 60Hz); changes also force an immediate send.
	StateInterval uint32
	// InputHoldTicks keeps a driver's last received control input active for
	// up to this many ticks when no newer input arrived (smooths low client
	// frame rates / jitter; default 8 ≈ 133ms at 60Hz).
	InputHoldTicks uint32
	// Defs optionally augments/replaces built-in vehicle definitions by type.
	Defs map[string]Def

	// T32 helicopter boarding/exit constraints (design parameters).
	EnterHeightRange float64 // max vertical difference allowed to board (m)
	BoardMaxAltitude float64 // max altitude above terrain allowed to board/exit (m)
	// T32 base repair station parameters (derived from team spawn zones).
	RepairStationMargin float64 // AABB margin around the spawn zone (m)
	RepairMaxAltitude   float64 // max altitude above terrain to receive repairs (m)
	RepairRate          float64 // vehicle health repaired per second
	ResupplyRate        float64 // M134 rounds resupplied per second
	RepairDelaySeconds  float64 // delay after damage before repair resumes
	FallDamageThreshold float64 // airborne destruction fall height with no damage (m)
	FallDamagePerMeter  float64 // fall damage per meter beyond threshold

	// T31 APC/non-amphibious water line (0 = maps have no water volumes).
	WaterLevel float64
	// T31 infantry crush parameters (server-authoritative, deterministic).
	CrushMinSpeed        float64 // minimum |speed| m/s to crush infantry
	CrushPadding         float64 // extra radius beyond CollisionHalfWidth (m)
	CrushHalfLength      float64 // crush footprint half length along forward axis (m)
	CrushBaseDamage      float64 // base damage at CrushMinSpeed
	CrushSpeedDamage     float64 // extra damage per m/s above CrushMinSpeed
	CrushCooldownSeconds float64
	CrushFriendlyFire    bool
}

// DefaultConfig returns the baseline vehicle config.
func DefaultConfig() Config {
	return Config{
		EnterRange:             5.0,
		DefaultCooldownSeconds: 180,
		StateInterval:          6,
		InputHoldTicks:         8,
		EnterHeightRange:       3.0,
		BoardMaxAltitude:       1.5,
		RepairStationMargin:    20.0,
		RepairMaxAltitude:      4.0,
		RepairRate:             50.0,
		ResupplyRate:           120.0,
		RepairDelaySeconds:     3.0,
		FallDamageThreshold:    3.0,
		FallDamagePerMeter:     10.0,
		WaterLevel:             0,
		CrushMinSpeed:          3.0,
		CrushPadding:           0.6,
		CrushHalfLength:        2.8,
		CrushBaseDamage:        80,
		CrushSpeedDamage:       15,
		CrushCooldownSeconds:   1.0,
		CrushFriendlyFire:      false,
	}
}

// Normalize fills default values and validates ranges.
func (c Config) Normalize() (Config, error) {
	d := DefaultConfig()
	if c.EnterRange == 0 {
		c.EnterRange = d.EnterRange
	}
	if c.DefaultCooldownSeconds == 0 {
		c.DefaultCooldownSeconds = d.DefaultCooldownSeconds
	}
	if c.StateInterval == 0 {
		c.StateInterval = d.StateInterval
	}
	if c.InputHoldTicks == 0 {
		c.InputHoldTicks = d.InputHoldTicks
	}
	if c.EnterHeightRange == 0 {
		c.EnterHeightRange = d.EnterHeightRange
	}
	if c.BoardMaxAltitude == 0 {
		c.BoardMaxAltitude = d.BoardMaxAltitude
	}
	if c.RepairStationMargin == 0 {
		c.RepairStationMargin = d.RepairStationMargin
	}
	if c.RepairMaxAltitude == 0 {
		c.RepairMaxAltitude = d.RepairMaxAltitude
	}
	if c.RepairRate == 0 {
		c.RepairRate = d.RepairRate
	}
	if c.ResupplyRate == 0 {
		c.ResupplyRate = d.ResupplyRate
	}
	if c.RepairDelaySeconds == 0 {
		c.RepairDelaySeconds = d.RepairDelaySeconds
	}
	if c.FallDamageThreshold == 0 {
		c.FallDamageThreshold = d.FallDamageThreshold
	}
	if c.FallDamagePerMeter == 0 {
		c.FallDamagePerMeter = d.FallDamagePerMeter
	}
	if c.CrushMinSpeed == 0 {
		c.CrushMinSpeed = d.CrushMinSpeed
	}
	if c.CrushPadding == 0 {
		c.CrushPadding = d.CrushPadding
	}
	if c.CrushHalfLength == 0 {
		c.CrushHalfLength = d.CrushHalfLength
	}
	if c.CrushBaseDamage == 0 {
		c.CrushBaseDamage = d.CrushBaseDamage
	}
	if c.CrushSpeedDamage == 0 {
		c.CrushSpeedDamage = d.CrushSpeedDamage
	}
	if c.CrushCooldownSeconds == 0 {
		c.CrushCooldownSeconds = d.CrushCooldownSeconds
	}
	if c.EnterRange < 0 {
		return c, errors.New("vehicles: enter range must not be negative")
	}
	if c.DefaultCooldownSeconds < 0 {
		return c, errors.New("vehicles: default cooldown must not be negative")
	}
	return c, nil
}

// Definitions returns the merged vehicle definitions (built-ins + overrides).
func (c Config) Definitions() map[string]Def {
	defs := DefaultDefs()
	for name, def := range c.Defs {
		cp := def
		cp.Seats = append([]Seat(nil), def.Seats...)
		cp.WeaponSlots = copyWeaponSlots(def.WeaponSlots)
		if cp.Type == "" {
			cp.Type = name
		}
		if cp.ModelKey == "" {
			cp.ModelKey = "vehicle:" + name
		}
		defs[name] = cp
	}
	return defs
}
