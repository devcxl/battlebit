package protocol

import (
	"fmt"
	"math"
)

// Placeable action codes carried in PlaceablesCommand.Action (append-only).
const (
	PlaceableActionPlace       uint32 = 0
	PlaceableActionDetonate    uint32 = 1
	PlaceableActionRepairStart uint32 = 2
	PlaceableActionRepairStop  uint32 = 3
)

// Placeable state values carried in PlaceableState.State.
const (
	PlaceableStateActive    uint32 = 0
	PlaceableStateDestroyed uint32 = 1
)

// PlaceableState is the replicated authoritative state of one active or
// destroyed fortification placeable.
//
// Protobuf fields:
//
//	1 id uint32
//	2 kind string
//	3 owner_id uint32
//	4 team uint32
//	5 pos_x double
//	6 pos_y double
//	7 pos_z double
//	8 normal_x double
//	9 normal_y double
//	10 normal_z double
//	11 yaw double
//	12 health uint32
//	13 max_health uint32
//	14 state uint32 (0 active, 1 destroyed/rubble)
//	15 repairing bool
type PlaceableState struct {
	ID        uint32  `json:"id"`
	Kind      string  `json:"kind"`
	OwnerID   uint32  `json:"ownerId"`
	Team      uint32  `json:"team"`
	PosX      float64 `json:"posX"`
	PosY      float64 `json:"posY"`
	PosZ      float64 `json:"posZ"`
	NormalX   float64 `json:"normalX"`
	NormalY   float64 `json:"normalY"`
	NormalZ   float64 `json:"normalZ"`
	Yaw       float64 `json:"yaw"`
	Health    uint32  `json:"health"`
	MaxHealth uint32  `json:"maxHealth"`
	State     uint32  `json:"state"`
	Repairing bool    `json:"repairing"`
}

// PlaceablesState is the full/forced authoritative placeable keyframe
// (message type 19, reliable S -> C, append-only).
//
// Protobuf fields:
//
//	1 tick uint32
//	2 placeables repeated PlaceableState
type PlaceablesState struct {
	Tick       uint32           `json:"tick"`
	Placeables []PlaceableState `json:"placeables"`
}

// PlaceablesCommand is a reliable client request to place/detonate/repair a
// placeable (message type 20, C -> S, append-only).
//
// Protobuf fields:
//
//	1 action uint32 (0 place, 1 detonate, 2 repair start, 3 repair stop)
//	2 kind string
//	3 target_id uint32
type PlaceablesCommand struct {
	Action   uint32 `json:"action"`
	Kind     string `json:"kind"`
	TargetID uint32 `json:"targetId"`
}

func encodePlaceableState(p PlaceableState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, p.ID)
	payload = appendStringField(payload, 2, p.Kind)
	payload = appendUint32Field(payload, 3, p.OwnerID)
	payload = appendUint32Field(payload, 4, p.Team)
	payload = appendDoubleField(payload, 5, p.PosX)
	payload = appendDoubleField(payload, 6, p.PosY)
	payload = appendDoubleField(payload, 7, p.PosZ)
	payload = appendDoubleField(payload, 8, p.NormalX)
	payload = appendDoubleField(payload, 9, p.NormalY)
	payload = appendDoubleField(payload, 10, p.NormalZ)
	payload = appendDoubleField(payload, 11, p.Yaw)
	payload = appendUint32Field(payload, 12, p.Health)
	payload = appendUint32Field(payload, 13, p.MaxHealth)
	payload = appendUint32Field(payload, 14, p.State)
	payload = appendBoolField(payload, 15, p.Repairing)
	return payload
}

func decodePlaceableState(data []byte) (PlaceableState, error) {
	var p PlaceableState
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return p, err
		}
		switch field {
		case 1, 3, 4, 12, 13, 14:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return p, err
			}
			n, err := r.readVarint()
			if err != nil {
				return p, err
			}
			switch field {
			case 1:
				p.ID = uint32(n)
			case 3:
				p.OwnerID = uint32(n)
			case 4:
				p.Team = uint32(n)
			case 12:
				p.Health = uint32(n)
			case 13:
				p.MaxHealth = uint32(n)
			case 14:
				p.State = uint32(n)
			}
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return p, err
			}
			b, err := r.readBytes()
			if err != nil {
				return p, err
			}
			p.Kind = string(b)
		case 5, 6, 7, 8, 9, 10, 11:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return p, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return p, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 5:
				p.PosX = f
			case 6:
				p.PosY = f
			case 7:
				p.PosZ = f
			case 8:
				p.NormalX = f
			case 9:
				p.NormalY = f
			case 10:
				p.NormalZ = f
			case 11:
				p.Yaw = f
			}
		case 15:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return p, err
			}
			n, err := r.readVarint()
			if err != nil {
				return p, err
			}
			p.Repairing = n != 0
		default:
			if err := r.skip(wire); err != nil {
				return p, err
			}
		}
	}
	return p, nil
}

// EncodePlaceablesState encodes a PlaceablesState frame (including type byte).
func EncodePlaceablesState(s PlaceablesState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.Tick)
	for _, p := range s.Placeables {
		payload = appendMessageField(payload, 2, encodePlaceableState(p))
	}
	return frame(MessagePlaceablesState, payload)
}

// DecodePlaceablesState decodes a PlaceablesState frame.
func DecodePlaceablesState(data []byte) (PlaceablesState, error) {
	payload, err := unframe(data, MessagePlaceablesState)
	if err != nil {
		return PlaceablesState{}, err
	}
	var s PlaceablesState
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
			p, err := decodePlaceableState(b)
			if err != nil {
				return s, err
			}
			s.Placeables = append(s.Placeables, p)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	if s.Placeables == nil {
		s.Placeables = []PlaceableState{}
	}
	return s, nil
}

// EncodePlaceablesCommand encodes a PlaceablesCommand frame.
func EncodePlaceablesCommand(cmd PlaceablesCommand) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, cmd.Action)
	payload = appendStringField(payload, 2, cmd.Kind)
	payload = appendUint32Field(payload, 3, cmd.TargetID)
	return frame(MessagePlaceablesCommand, payload)
}

// DecodePlaceablesCommand decodes a PlaceablesCommand frame.
func DecodePlaceablesCommand(data []byte) (PlaceablesCommand, error) {
	payload, err := unframe(data, MessagePlaceablesCommand)
	if err != nil {
		return PlaceablesCommand{}, err
	}
	var cmd PlaceablesCommand
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return cmd, err
		}
		switch field {
		case 1, 3:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return cmd, err
			}
			n, err := r.readVarint()
			if err != nil {
				return cmd, err
			}
			if field == 1 {
				cmd.Action = uint32(n)
			} else {
				cmd.TargetID = uint32(n)
			}
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return cmd, err
			}
			b, err := r.readBytes()
			if err != nil {
				return cmd, err
			}
			cmd.Kind = string(b)
		default:
			if err := r.skip(wire); err != nil {
				return cmd, err
			}
		}
	}
	return cmd, nil
}

// ValidatePlaceablesCommand checks structural command validity before the room
// adjudicates permission/cooldown/placement business rules.
func ValidatePlaceablesCommand(cmd PlaceablesCommand) error {
	if cmd.Action > PlaceableActionRepairStop {
		return fmt.Errorf("invalid placeables action %d", cmd.Action)
	}
	switch cmd.Action {
	case PlaceableActionPlace:
		if cmd.Kind == "" {
			return fmt.Errorf("placeables place requires kind")
		}
	case PlaceableActionDetonate, PlaceableActionRepairStart, PlaceableActionRepairStop:
		// kind is optional; room resolves target by id or owned C4.
	}
	return nil
}
