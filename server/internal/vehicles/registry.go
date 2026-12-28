// Package vehicles implements the server-authoritative simplified ground
// vehicle model (T30): extensible vehicle type definitions, deterministic
// 60Hz ground physics (throttle/brake/steering, slope/ground constraint and
// swept collision), seat layouts and reserved armor/damage hooks for T31/T32.
package vehicles

import (
	"fmt"
	"math"
)

// ArmorClass is the vehicle armor category used by the damage interface.
// Spec §7.2: light vehicles (helicopter/truck placeholder) use L-Armor,
// APC uses H-Armor (T31 full anti-vehicle loop).
type ArmorClass string

const (
	ArmorLight ArmorClass = "L-Armor"
	ArmorHeavy ArmorClass = "H-Armor"
)

// Seat describes one seat in a vehicle's local frame.
// Local axes follow the shared convention: +X right, +Y up, -Z forward.
type Seat struct {
	Index      int
	Name       string
	Offset     [3]float64
	IsDriver   bool
	WeaponSlot string // reserved weapon slot id (empty for unarmed seats)
}

// WeaponSlot is a mounted vehicle weapon definition (T31/T32). T32 implements
// helicopter door-mounted M134 guns.
type WeaponSlot struct {
	Name           string
	Seat           int
	Mounted        string
	MountYawOffset float64 // outward aim yaw relative to vehicle yaw (radians)
	Gun            GunConfig
}

// GunConfig carries tunable design parameters for a mounted vehicle gun.
type GunConfig struct {
	Damage                float64
	FireRate              float64 // shots per second
	MagazineSize          int
	ReserveAmmo           int
	ReloadTime            float64 // seconds
	MuzzleVelocity        float64 // m/s
	Lifetime              float64 // seconds
	MaxRange              float64 // meters
	Gravity               float64 // x9.81 m/s^2 (0 = flat)
	Spread                float64 // radians deterministic server spread
	Falloff               []FalloffPoint
	HeadshotMultiplier    float64
	ArmorDamageMultiplier float64
	// T31 25mm autocannon explosive shell parameters (zero for M134 bullets).
	ExplosionRadius float64 // shell blast radius (m), 0 = direct only
	ExplosionDamage float64 // player/structure blast base damage
	VehicleDamage   float64 // vehicle blast base damage (before L/H armor table)
	VehicleAmmoType string  // ammoTypes key in vehicles-damage.json
	HeatPerShot     float64
	MaxHeat         float64
	CoolRate        float64 // heat per second
	OverheatRecover float64 // heat threshold to clear overheat lock
	AimArc          float64 // total relative yaw arc around the mount (radians)
	PitchMin        float64 // min aim pitch (radians, negative = down)
	PitchMax        float64 // max aim pitch (radians)
	NumericID       uint32  // protocol/event weapon id for damage events
}

// FalloffPoint is one piecewise-linear distance falloff sample.
type FalloffPoint struct {
	Distance   float64
	Multiplier float64
}

// Physics carries all tunable physics parameters (design parameters; not
// official BattleBit facts). Every value is configurable per vehicle type.
type Physics struct {
	MaxForwardSpeed     float64
	MaxReverseSpeed     float64
	Acceleration        float64
	BrakeDeceleration   float64
	RollingDeceleration float64
	SteerRate           float64 // max yaw rate (rad/s) at full steering authority
	SteerFullSpeed      float64 // speed (m/s) at which full steering authority applies
	SlopeGravityFactor  float64 // uphill deceleration factor (×9.81×grade)
	CollisionHalfWidth  float64
	CollisionHeight     float64
	MaxStep             float64
	// T32 simplified flight model parameters (helicopter; zero for ground).
	Flight               bool
	MaxTilt              float64 // max forward/back nose pitch (radians)
	PitchRate            float64 // attitude response (rad/s)
	MaxRoll              float64 // visual bank angle at full steering
	RollRate             float64 // bank response (rad/s)
	VerticalAcceleration float64
	MaxClimbSpeed        float64
	MaxDescentSpeed      float64
	VerticalDamping      float64 // vertical speed damping when no input (m/s^2)
	MaxAltitude          float64 // max altitude above terrain (m)
	// T31 amphibious flag: false = ground-only, water blocks movement.
	Amphibious bool
}

// Def is the immutable definition of one vehicle type.
type Def struct {
	Type            string
	DisplayName     string
	ModelKey        string
	Seats           []Seat
	ArmorClass      ArmorClass
	MaxHealth       int
	Implemented     bool // false = reserved type (T31/T32) not spawned yet
	WeaponSlots     []WeaponSlot
	Physics         Physics
	CooldownSeconds int // default respawn cooldown when spawn point omits it
}

// SeatCount returns the number of seats.
func (d *Def) SeatCount() int { return len(d.Seats) }

// DriverSeat returns the seat index of the driver, or -1 if unarmed/no driver.
func (d *Def) DriverSeat() int {
	for _, s := range d.Seats {
		if s.IsDriver {
			return s.Index
		}
	}
	return -1
}

// SeatByIndex returns the seat definition at index.
func (d *Def) SeatByIndex(idx int) (Seat, bool) {
	if idx < 0 || idx >= len(d.Seats) {
		return Seat{}, false
	}
	return d.Seats[idx], true
}

// SetSeats replaces the seat layout (used by tests/debug config overrides).
func (d *Def) SetSeats(seats []Seat) { d.Seats = seats }

var defaultDefs = map[string]Def{}

func init() {
	registerDefaults()
}

func registerDefaults() {
	truckPhysics := Physics{
		MaxForwardSpeed:     14.0,
		MaxReverseSpeed:     6.0,
		Acceleration:        7.0,
		BrakeDeceleration:   14.0,
		RollingDeceleration: 3.5,
		SteerRate:           1.5,
		SteerFullSpeed:      6.0,
		SlopeGravityFactor:  0.8,
		CollisionHalfWidth:  1.2,
		CollisionHeight:     2.2,
		MaxStep:             0.45,
	}
	truckSeats := []Seat{
		{Index: 0, Name: "driver", Offset: [3]float64{-0.45, 0.55, -1.3}, IsDriver: true},
		{Index: 1, Name: "front_passenger", Offset: [3]float64{0.45, 0.55, -1.3}},
		{Index: 2, Name: "rear_left_1", Offset: [3]float64{-0.55, 0.55, 0.2}},
		{Index: 3, Name: "rear_right_1", Offset: [3]float64{0.55, 0.55, 0.2}},
		{Index: 4, Name: "rear_left_2", Offset: [3]float64{-0.55, 0.55, 1.4}},
		{Index: 5, Name: "rear_right_2", Offset: [3]float64{0.55, 0.55, 1.4}},
	}
	apcPhysics := truckPhysics
	apcPhysics.MaxForwardSpeed = 12.0
	apcPhysics.Acceleration = 5.5
	apcPhysics.SteerRate = 1.1
	apcPhysics.CollisionHalfWidth = 1.5
	apcPhysics.CollisionHeight = 2.6
	apcSeats := make([]Seat, 0, 9)
	apcSeats = append(apcSeats,
		Seat{Index: 0, Name: "driver", Offset: [3]float64{-0.5, 0.7, -1.6}, IsDriver: true, WeaponSlot: "25mm_autocannon"},
		Seat{Index: 1, Name: "commander", Offset: [3]float64{0.5, 0.7, -1.6}},
	)
	for i := 2; i < 9; i++ {
		apcSeats = append(apcSeats, Seat{
			Index:  i,
			Name:   fmt.Sprintf("passenger_%d", i-1),
			Offset: [3]float64{float64((i%2)*2-1) * 0.6, 0.7, 0.2 + float64((i-2)/2)*0.9},
		})
	}
	heliPhysics := Physics{
		MaxForwardSpeed:      18.0,
		MaxReverseSpeed:      8.0,
		Acceleration:         6.0,
		BrakeDeceleration:    10.0,
		RollingDeceleration:  3.5,
		SteerRate:            1.4,
		SteerFullSpeed:       8.0,
		SlopeGravityFactor:   0.0,
		CollisionHalfWidth:   1.6,
		CollisionHeight:      2.4,
		MaxStep:              0.0,
		Flight:               true,
		MaxTilt:              0.35,
		PitchRate:            1.4,
		MaxRoll:              0.22,
		RollRate:             2.0,
		VerticalAcceleration: 10.0,
		MaxClimbSpeed:        6.0,
		MaxDescentSpeed:      8.0,
		VerticalDamping:      8.0,
		MaxAltitude:          120.0,
	}
	heliSeats := []Seat{
		{Index: 0, Name: "pilot", Offset: [3]float64{-0.5, 0.8, -1.4}, IsDriver: true},
		{Index: 1, Name: "copilot", Offset: [3]float64{0.5, 0.8, -1.4}},
		{Index: 2, Name: "door_left", Offset: [3]float64{-0.9, 0.7, -0.2}, WeaponSlot: "m134_left"},
		{Index: 3, Name: "door_right", Offset: [3]float64{0.9, 0.7, -0.2}, WeaponSlot: "m134_right"},
		{Index: 4, Name: "passenger_1", Offset: [3]float64{-0.5, 0.7, 0.8}},
		{Index: 5, Name: "passenger_2", Offset: [3]float64{0.5, 0.7, 0.8}},
		{Index: 6, Name: "passenger_3", Offset: [3]float64{-0.5, 0.7, 1.6}},
		{Index: 7, Name: "passenger_4", Offset: [3]float64{0.5, 0.7, 1.6}},
	}
	defaultDefs = map[string]Def{
		"truck": {
			Type: "truck", DisplayName: "运输卡车", ModelKey: "vehicle:truck",
			Seats: truckSeats, ArmorClass: ArmorLight, MaxHealth: 300,
			Implemented: true, CooldownSeconds: 180, Physics: truckPhysics,
		},
		"apc": {
			Type: "apc", DisplayName: "装甲车", ModelKey: "vehicle:apc",
			Seats: apcSeats, ArmorClass: ArmorHeavy, MaxHealth: 600,
			Implemented:     true, // T31
			CooldownSeconds: 120, Physics: apcPhysics,
			WeaponSlots: []WeaponSlot{{
				Name: "25mm_autocannon", Seat: 0, Mounted: "turret",
				MountYawOffset: 0, Gun: default25mmGun(),
			}},
		},
		"helicopter": {
			Type: "helicopter", DisplayName: "直升机", ModelKey: "vehicle:helicopter",
			Seats: heliSeats, ArmorClass: ArmorLight, MaxHealth: 350,
			Implemented:     true, // T32
			CooldownSeconds: 240, Physics: heliPhysics,
			WeaponSlots: []WeaponSlot{
				{Name: "m134_left", Seat: 2, Mounted: "door_left", MountYawOffset: math.Pi / 2, Gun: defaultM134Gun()},
				{Name: "m134_right", Seat: 3, Mounted: "door_right", MountYawOffset: -math.Pi / 2, Gun: defaultM134Gun()},
			},
		},
	}
}

func defaultM134Gun() GunConfig {
	return GunConfig{
		Damage:                22,
		FireRate:              20, // 1200 rpm design parameter
		MagazineSize:          400,
		ReserveAmmo:           800,
		ReloadTime:            4.0,
		MuzzleVelocity:        850,
		Lifetime:              1.2,
		MaxRange:              500,
		Gravity:               0,
		Spread:                0.012,
		Falloff:               []FalloffPoint{{Distance: 0, Multiplier: 1.0}, {Distance: 120, Multiplier: 0.8}, {Distance: 300, Multiplier: 0.55}},
		HeadshotMultiplier:    1.2,
		ArmorDamageMultiplier: 1.0,
		HeatPerShot:           0.012,
		MaxHeat:               1.0,
		CoolRate:              0.45,
		OverheatRecover:       0.35,
		AimArc:                200 * math.Pi / 180,
		PitchMin:              -65 * math.Pi / 180,
		PitchMax:              45 * math.Pi / 180,
		NumericID:             900,
	}
}

// default25mmGun returns the APC driver-operated 25mm autocannon design
// parameters. All values are tunable design parameters (not official data).
func default25mmGun() GunConfig {
	return GunConfig{
		Damage:                55,
		FireRate:              2.5, // 150 rpm design parameter
		MagazineSize:          50,
		ReserveAmmo:           150,
		ReloadTime:            5.0,
		MuzzleVelocity:        650,
		Lifetime:              3.0,
		MaxRange:              1200,
		Gravity:               1.0,
		Spread:                0.009,
		Falloff:               []FalloffPoint{{Distance: 0, Multiplier: 1.0}, {Distance: 200, Multiplier: 0.8}, {Distance: 500, Multiplier: 0.5}},
		HeadshotMultiplier:    1.5,
		ArmorDamageMultiplier: 1.0,
		ExplosionRadius:       5.0,
		ExplosionDamage:       140,
		VehicleDamage:         140,
		VehicleAmmoType:       "autocannon_25mm",
		HeatPerShot:           0.025,
		MaxHeat:               1.0,
		CoolRate:              0.35,
		OverheatRecover:       0.3,
		AimArc:                0, // full 360° turret traverse
		PitchMin:              -15 * math.Pi / 180,
		PitchMax:              45 * math.Pi / 180,
		NumericID:             901,
	}
}

func copyWeaponSlots(in []WeaponSlot) []WeaponSlot {
	out := make([]WeaponSlot, len(in))
	for i, slot := range in {
		out[i] = slot
		if slot.Gun.Falloff != nil {
			out[i].Gun.Falloff = append([]FalloffPoint(nil), slot.Gun.Falloff...)
		}
	}
	return out
}

// DefaultDefs returns a deep copy of the built-in vehicle definitions
// (truck implemented; apc/helicopter layouts reserved for T31/T32).
func DefaultDefs() map[string]Def {
	out := make(map[string]Def, len(defaultDefs))
	for k, v := range defaultDefs {
		cp := v
		cp.Seats = append([]Seat(nil), v.Seats...)
		cp.WeaponSlots = copyWeaponSlots(v.WeaponSlots)
		out[k] = cp
	}
	return out
}

// Lookup returns the built-in definition for a vehicle type.
func Lookup(vehicleType string) (Def, bool) {
	d, ok := defaultDefs[vehicleType]
	if !ok {
		return Def{}, false
	}
	cp := d
	cp.Seats = append([]Seat(nil), d.Seats...)
	cp.WeaponSlots = copyWeaponSlots(d.WeaponSlots)
	return cp, true
}
