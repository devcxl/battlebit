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
}

// DefaultConfig returns the baseline vehicle config.
func DefaultConfig() Config {
	return Config{
		EnterRange:             5.0,
		DefaultCooldownSeconds: 180,
		StateInterval:          6,
		InputHoldTicks:         8,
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
		cp.WeaponSlots = append([]WeaponSlot(nil), def.WeaponSlots...)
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
