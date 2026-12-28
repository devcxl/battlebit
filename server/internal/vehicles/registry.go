// Package vehicles implements the server-authoritative simplified ground
// vehicle model (T30): extensible vehicle type definitions, deterministic
// 60Hz ground physics (throttle/brake/steering, slope/ground constraint and
// swept collision), seat layouts and reserved armor/damage hooks for T31/T32.
package vehicles

import "fmt"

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

// WeaponSlot is a reserved mounted weapon definition (T31/T32).
type WeaponSlot struct {
	Name    string
	Seat    int
	Mounted string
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
		MaxForwardSpeed:     18.0,
		MaxReverseSpeed:     8.0,
		Acceleration:        6.0,
		BrakeDeceleration:   10.0,
		RollingDeceleration: 4.0,
		SteerRate:           1.2,
		SteerFullSpeed:      8.0,
		SlopeGravityFactor:  0.4,
		CollisionHalfWidth:  1.6,
		CollisionHeight:     2.4,
		MaxStep:             0.45,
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
			Implemented:     false, // T31
			CooldownSeconds: 120, Physics: apcPhysics,
			WeaponSlots: []WeaponSlot{{Name: "25mm_autocannon", Seat: 0, Mounted: "turret"}},
		},
		"helicopter": {
			Type: "helicopter", DisplayName: "直升机", ModelKey: "vehicle:helicopter",
			Seats: heliSeats, ArmorClass: ArmorLight, MaxHealth: 350,
			Implemented:     false, // T32
			CooldownSeconds: 240, Physics: heliPhysics,
			WeaponSlots: []WeaponSlot{
				{Name: "m134_left", Seat: 2, Mounted: "door_left"},
				{Name: "m134_right", Seat: 3, Mounted: "door_right"},
			},
		},
	}
}

// DefaultDefs returns a deep copy of the built-in vehicle definitions
// (truck implemented; apc/helicopter layouts reserved for T31/T32).
func DefaultDefs() map[string]Def {
	out := make(map[string]Def, len(defaultDefs))
	for k, v := range defaultDefs {
		cp := v
		cp.Seats = append([]Seat(nil), v.Seats...)
		cp.WeaponSlots = append([]WeaponSlot(nil), v.WeaponSlots...)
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
	cp.WeaponSlots = append([]WeaponSlot(nil), d.WeaponSlots...)
	return cp, true
}
