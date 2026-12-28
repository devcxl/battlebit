package protocol

import (
	"fmt"
	"math"
)

// Vehicle action codes carried in VehicleCommand.Action.
const (
	VehicleActionEnter      uint32 = 0
	VehicleActionExit       uint32 = 1
	VehicleActionSwitchSeat uint32 = 2
	// T32 append-only mounted gun actions (M134 door guns).
	VehicleActionGunFire   uint32 = 3
	VehicleActionGunReload uint32 = 4
)

// SeatAuto asks the server to pick the first free seat (preferring driver).
const SeatAuto uint32 = math.MaxUint32

// VehicleSeat is one occupied seat entry in VehicleState.Seats.
//
// Protobuf fields:
//
//	1 seat uint32
//	2 player_id uint32
type VehicleSeat struct {
	Seat     uint32 `json:"seat"`
	PlayerID uint32 `json:"playerId"`
}

// VehicleWeaponState is one mounted weapon's replicated state (T32 M134).
//
// Protobuf fields:
//
//	1 seat uint32
//	2 slot string
//	3 ammo uint32
//	4 reserve uint32
//	5 heat double (0..1)
//	6 overheated bool
//	7 reloading bool
//	8 cooldown double (T31 remaining fire-rate cooldown seconds)
//	9 aim_yaw double (T31 turret yaw relative to vehicle yaw radians)
//	10 aim_pitch double (T31 turret pitch radians)
type VehicleWeaponState struct {
	Seat       uint32  `json:"seat"`
	Slot       string  `json:"slot"`
	Ammo       uint32  `json:"ammo"`
	Reserve    uint32  `json:"reserve"`
	Heat       float64 `json:"heat"`
	Overheated bool    `json:"overheated"`
	Reloading  bool    `json:"reloading"`
	Cooldown   float64 `json:"cooldown,omitempty"`
	AimYaw     float64 `json:"aimYaw,omitempty"`
	AimPitch   float64 `json:"aimPitch,omitempty"`
}

// VehicleState is the replicated authoritative state of one vehicle.
//
// Protobuf fields:
//
//	1 id uint32
//	2 type string
//	3 team uint32
//	4 pos_x double
//	5 pos_y double
//	6 pos_z double
//	7 yaw double
//	8 speed double (signed forward speed m/s)
//	9 health uint32
//	10 max_health uint32
//	11 alive bool
//	12 seats repeated VehicleSeat
//	13 seat_count uint32
//	14 vertical_speed double (T32 flight vertical speed m/s)
//	15 pitch double (T32 flight nose-down tilt radians)
//	16 roll double (T32 flight bank angle radians)
//	17 weapons repeated VehicleWeaponState (T32 mounted guns)
type VehicleState struct {
	ID        uint32        `json:"id"`
	Type      string        `json:"type"`
	Team      uint32        `json:"team"`
	PosX      float64       `json:"posX"`
	PosY      float64       `json:"posY"`
	PosZ      float64       `json:"posZ"`
	Yaw       float64       `json:"yaw"`
	Speed     float64       `json:"speed"`
	Health    uint32        `json:"health"`
	MaxHealth uint32        `json:"maxHealth"`
	Alive     bool          `json:"alive"`
	Seats     []VehicleSeat `json:"seats"`
	SeatCount uint32        `json:"seatCount"`
	// T32 append-only fields (zero values omitted on the wire).
	VerticalSpeed float64              `json:"verticalSpeed,omitempty"`
	Pitch         float64              `json:"pitch,omitempty"`
	Roll          float64              `json:"roll,omitempty"`
	Weapons       []VehicleWeaponState `json:"weapons,omitempty"`
}

// VehiclesState is the periodic/forced authoritative vehicle snapshot
// (message type 13, reliable S -> C, append-only).
//
// Protobuf fields:
//
//	1 tick uint32
//	2 vehicles repeated VehicleState
type VehiclesState struct {
	Tick     uint32         `json:"tick"`
	Vehicles []VehicleState `json:"vehicles"`
}

// VehicleCommand is a reliable client request to enter/exit/switch seats
// (message type 14, C -> S, append-only).
//
// Protobuf fields:
//
//	1 action uint32 (0 enter, 1 exit, 2 switch seat)
//	2 vehicle_id uint32
//	3 seat uint32 (SeatAuto = pick first free seat)
type VehicleCommand struct {
	Action    uint32 `json:"action"`
	VehicleID uint32 `json:"vehicleId"`
	Seat      uint32 `json:"seat"`
}

func encodeVehicleSeat(s VehicleSeat) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.Seat)
	payload = appendUint32Field(payload, 2, s.PlayerID)
	return payload
}

func decodeVehicleSeat(data []byte) (VehicleSeat, error) {
	var s VehicleSeat
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Seat = uint32(v)
		case 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.PlayerID = uint32(v)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

func encodeVehicleWeaponState(w VehicleWeaponState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, w.Seat)
	payload = appendStringField(payload, 2, w.Slot)
	payload = appendUint32Field(payload, 3, w.Ammo)
	payload = appendUint32Field(payload, 4, w.Reserve)
	payload = appendDoubleField(payload, 5, w.Heat)
	payload = appendBoolField(payload, 6, w.Overheated)
	payload = appendBoolField(payload, 7, w.Reloading)
	payload = appendDoubleField(payload, 8, w.Cooldown)
	payload = appendDoubleField(payload, 9, w.AimYaw)
	payload = appendDoubleField(payload, 10, w.AimPitch)
	return payload
}

func decodeVehicleWeaponState(data []byte) (VehicleWeaponState, error) {
	var w VehicleWeaponState
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return w, err
		}
		switch field {
		case 1, 3, 4:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return w, err
			}
			n, err := r.readVarint()
			if err != nil {
				return w, err
			}
			switch field {
			case 1:
				w.Seat = uint32(n)
			case 3:
				w.Ammo = uint32(n)
			case 4:
				w.Reserve = uint32(n)
			}
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return w, err
			}
			b, err := r.readBytes()
			if err != nil {
				return w, err
			}
			w.Slot = string(b)
		case 5:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return w, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return w, err
			}
			w.Heat = math.Float64frombits(bits)
		case 6, 7:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return w, err
			}
			n, err := r.readVarint()
			if err != nil {
				return w, err
			}
			if field == 6 {
				w.Overheated = n != 0
			} else {
				w.Reloading = n != 0
			}
		case 8, 9, 10:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return w, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return w, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 8:
				w.Cooldown = f
			case 9:
				w.AimYaw = f
			case 10:
				w.AimPitch = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return w, err
			}
		}
	}
	return w, nil
}

func encodeVehicleState(v VehicleState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, v.ID)
	payload = appendStringField(payload, 2, v.Type)
	payload = appendUint32Field(payload, 3, v.Team)
	payload = appendDoubleField(payload, 4, v.PosX)
	payload = appendDoubleField(payload, 5, v.PosY)
	payload = appendDoubleField(payload, 6, v.PosZ)
	payload = appendDoubleField(payload, 7, v.Yaw)
	payload = appendDoubleField(payload, 8, v.Speed)
	payload = appendUint32Field(payload, 9, v.Health)
	payload = appendUint32Field(payload, 10, v.MaxHealth)
	payload = appendBoolField(payload, 11, v.Alive)
	for _, seat := range v.Seats {
		payload = appendMessageField(payload, 12, encodeVehicleSeat(seat))
	}
	payload = appendUint32Field(payload, 13, v.SeatCount)
	payload = appendDoubleField(payload, 14, v.VerticalSpeed)
	payload = appendDoubleField(payload, 15, v.Pitch)
	payload = appendDoubleField(payload, 16, v.Roll)
	for _, weapon := range v.Weapons {
		payload = appendMessageField(payload, 17, encodeVehicleWeaponState(weapon))
	}
	return payload
}

func decodeVehicleState(data []byte) (VehicleState, error) {
	var v VehicleState
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return v, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return v, err
			}
			n, err := r.readVarint()
			if err != nil {
				return v, err
			}
			v.ID = uint32(n)
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return v, err
			}
			b, err := r.readBytes()
			if err != nil {
				return v, err
			}
			v.Type = string(b)
		case 3:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return v, err
			}
			n, err := r.readVarint()
			if err != nil {
				return v, err
			}
			v.Team = uint32(n)
		case 4, 5, 6, 7, 8:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return v, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return v, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 4:
				v.PosX = f
			case 5:
				v.PosY = f
			case 6:
				v.PosZ = f
			case 7:
				v.Yaw = f
			case 8:
				v.Speed = f
			}
		case 9, 10:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return v, err
			}
			n, err := r.readVarint()
			if err != nil {
				return v, err
			}
			if field == 9 {
				v.Health = uint32(n)
			} else {
				v.MaxHealth = uint32(n)
			}
		case 11:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return v, err
			}
			n, err := r.readVarint()
			if err != nil {
				return v, err
			}
			v.Alive = n != 0
		case 12:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return v, err
			}
			b, err := r.readBytes()
			if err != nil {
				return v, err
			}
			seat, err := decodeVehicleSeat(b)
			if err != nil {
				return v, err
			}
			v.Seats = append(v.Seats, seat)
		case 13:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return v, err
			}
			n, err := r.readVarint()
			if err != nil {
				return v, err
			}
			v.SeatCount = uint32(n)
		case 14, 15, 16:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return v, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return v, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 14:
				v.VerticalSpeed = f
			case 15:
				v.Pitch = f
			case 16:
				v.Roll = f
			}
		case 17:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return v, err
			}
			b, err := r.readBytes()
			if err != nil {
				return v, err
			}
			weapon, err := decodeVehicleWeaponState(b)
			if err != nil {
				return v, err
			}
			v.Weapons = append(v.Weapons, weapon)
		default:
			if err := r.skip(wire); err != nil {
				return v, err
			}
		}
	}
	return v, nil
}

// EncodeVehiclesState encodes a VehiclesState frame (including type byte).
func EncodeVehiclesState(s VehiclesState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.Tick)
	for _, v := range s.Vehicles {
		payload = appendMessageField(payload, 2, encodeVehicleState(v))
	}
	return frame(MessageVehiclesState, payload)
}

// DecodeVehiclesState decodes a VehiclesState frame.
func DecodeVehiclesState(data []byte) (VehiclesState, error) {
	payload, err := unframe(data, MessageVehiclesState)
	if err != nil {
		return VehiclesState{}, err
	}
	var s VehiclesState
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			n, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Tick = uint32(n)
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			v, err := decodeVehicleState(b)
			if err != nil {
				return s, err
			}
			s.Vehicles = append(s.Vehicles, v)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

// EncodeVehicleCommand encodes a VehicleCommand frame (including type byte).
func EncodeVehicleCommand(cmd VehicleCommand) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, cmd.Action)
	payload = appendUint32Field(payload, 2, cmd.VehicleID)
	payload = appendUint32Field(payload, 3, cmd.Seat)
	return frame(MessageVehicleCommand, payload)
}

// DecodeVehicleCommand decodes a VehicleCommand frame.
func DecodeVehicleCommand(data []byte) (VehicleCommand, error) {
	payload, err := unframe(data, MessageVehicleCommand)
	if err != nil {
		return VehicleCommand{}, err
	}
	var cmd VehicleCommand
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return cmd, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return cmd, err
			}
			n, err := r.readVarint()
			if err != nil {
				return cmd, err
			}
			cmd.Action = uint32(n)
		case 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return cmd, err
			}
			n, err := r.readVarint()
			if err != nil {
				return cmd, err
			}
			cmd.VehicleID = uint32(n)
		case 3:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return cmd, err
			}
			n, err := r.readVarint()
			if err != nil {
				return cmd, err
			}
			cmd.Seat = uint32(n)
		default:
			if err := r.skip(wire); err != nil {
				return cmd, err
			}
		}
	}
	return cmd, nil
}

// ValidateVehicleCommand checks action/seat fields for obviously invalid client
// input before the room adjudicates business rules.
func ValidateVehicleCommand(cmd VehicleCommand) error {
	if cmd.Action > VehicleActionGunReload {
		return fmt.Errorf("invalid vehicle action %d", cmd.Action)
	}
	return nil
}
