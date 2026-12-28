package protocol

import (
	"fmt"
	"math"
)

// ToolCommand action codes (T23 append-only message type 23).
const (
	ToolActionSelectVariant uint32 = 0
	ToolActionRepair        uint32 = 1
)

// Repair target kind codes carried in ToolCommand.TargetKind.
const (
	RepairTargetVehicle   uint32 = 0
	RepairTargetStructure uint32 = 1
)

// ToolCommand is a reliable client request for engineer tool actions:
// selecting an RPG-7 ammunition variant or requesting a repair application.
//
// Protobuf fields (message type 23, C -> S):
//
//	1 action uint32 (0 select_variant, 1 repair)
//	2 variant string (select_variant)
//	3 target_id uint32 (repair vehicle id)
//	4 target_kind uint32 (0 vehicle, 1 structure)
//	5 target_text string (repair structure part id)
type ToolCommand struct {
	Action     uint32 `json:"action"`
	Variant    string `json:"variant"`
	TargetID   uint32 `json:"targetId"`
	TargetKind uint32 `json:"targetKind"`
	TargetText string `json:"targetText"`
}

// ToolVariantAmmo reports loaded/reserve ammo for one RPG variant.
//
// Protobuf fields: 1 id string, 2 ammo uint32, 3 reserve uint32.
type ToolVariantAmmo struct {
	ID      string `json:"id"`
	Ammo    uint32 `json:"ammo"`
	Reserve uint32 `json:"reserve"`
}

// ToolState is the authoritative personalized engineer tool state (message
// type 24, S -> C reliable). It acknowledges tool commands and drives the HUD
// (variant/ammo/cooldown and last repair target health).
//
// Protobuf fields:
//
//	1 accepted bool
//	2 reason string
//	3 tool_id string
//	4 variant string
//	5 repeated variant_ammo ToolVariantAmmo
//	6 cooldown double (remaining seconds)
//	7 repairing bool
//	8 target_id uint32
//	9 target_health uint32
//	10 target_max_health uint32
type ToolState struct {
	Accepted        bool              `json:"accepted"`
	Reason          string            `json:"reason"`
	ToolID          string            `json:"toolId"`
	Variant         string            `json:"variant"`
	Variants        []ToolVariantAmmo `json:"variants"`
	Cooldown        float64           `json:"cooldown"`
	Repairing       bool              `json:"repairing"`
	TargetID        uint32            `json:"targetId"`
	TargetHealth    uint32            `json:"targetHealth"`
	TargetMaxHealth uint32            `json:"targetMaxHealth"`
}

// EncodeToolCommand encodes a ToolCommand frame (including type byte).
func EncodeToolCommand(cmd ToolCommand) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, cmd.Action)
	payload = appendStringField(payload, 2, cmd.Variant)
	payload = appendUint32Field(payload, 3, cmd.TargetID)
	payload = appendUint32Field(payload, 4, cmd.TargetKind)
	payload = appendStringField(payload, 5, cmd.TargetText)
	return frame(MessageToolCommand, payload)
}

// DecodeToolCommand decodes a ToolCommand frame.
func DecodeToolCommand(data []byte) (ToolCommand, error) {
	payload, err := unframe(data, MessageToolCommand)
	if err != nil {
		return ToolCommand{}, err
	}
	var cmd ToolCommand
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return cmd, err
		}
		switch field {
		case 1, 3, 4:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return cmd, err
			}
			v, err := r.readVarint()
			if err != nil {
				return cmd, err
			}
			switch field {
			case 1:
				cmd.Action = uint32(v)
			case 3:
				cmd.TargetID = uint32(v)
			case 4:
				cmd.TargetKind = uint32(v)
			}
		case 2, 5:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return cmd, err
			}
			b, err := r.readBytes()
			if err != nil {
				return cmd, err
			}
			if field == 2 {
				cmd.Variant = string(b)
			} else {
				cmd.TargetText = string(b)
			}
		default:
			if err := r.skip(wire); err != nil {
				return cmd, err
			}
		}
	}
	return cmd, nil
}

func encodeToolVariantAmmo(v ToolVariantAmmo) []byte {
	var payload []byte
	payload = appendStringField(payload, 1, v.ID)
	payload = appendUint32Field(payload, 2, v.Ammo)
	payload = appendUint32Field(payload, 3, v.Reserve)
	return payload
}

func decodeToolVariantAmmo(data []byte) (ToolVariantAmmo, error) {
	var v ToolVariantAmmo
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return v, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return v, err
			}
			b, err := r.readBytes()
			if err != nil {
				return v, err
			}
			v.ID = string(b)
		case 2, 3:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return v, err
			}
			n, err := r.readVarint()
			if err != nil {
				return v, err
			}
			if field == 2 {
				v.Ammo = uint32(n)
			} else {
				v.Reserve = uint32(n)
			}
		default:
			if err := r.skip(wire); err != nil {
				return v, err
			}
		}
	}
	return v, nil
}

// EncodeToolState encodes a ToolState frame (including type byte).
func EncodeToolState(s ToolState) []byte {
	var payload []byte
	payload = appendBoolField(payload, 1, s.Accepted)
	payload = appendStringField(payload, 2, s.Reason)
	payload = appendStringField(payload, 3, s.ToolID)
	payload = appendStringField(payload, 4, s.Variant)
	for _, v := range s.Variants {
		payload = appendMessageField(payload, 5, encodeToolVariantAmmo(v))
	}
	payload = appendDoubleField(payload, 6, s.Cooldown)
	payload = appendBoolField(payload, 7, s.Repairing)
	payload = appendUint32Field(payload, 8, s.TargetID)
	payload = appendUint32Field(payload, 9, s.TargetHealth)
	payload = appendUint32Field(payload, 10, s.TargetMaxHealth)
	return frame(MessageToolState, payload)
}

// DecodeToolState decodes a ToolState frame.
func DecodeToolState(data []byte) (ToolState, error) {
	payload, err := unframe(data, MessageToolState)
	if err != nil {
		return ToolState{}, err
	}
	var s ToolState
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1, 7:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			if field == 1 {
				s.Accepted = v != 0
			} else {
				s.Repairing = v != 0
			}
		case 2, 3, 4:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			switch field {
			case 2:
				s.Reason = string(b)
			case 3:
				s.ToolID = string(b)
			case 4:
				s.Variant = string(b)
			}
		case 5:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			v, err := decodeToolVariantAmmo(b)
			if err != nil {
				return s, err
			}
			s.Variants = append(s.Variants, v)
		case 6:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return s, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return s, err
			}
			s.Cooldown = math.Float64frombits(bits)
		case 8, 9, 10:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			n, err := r.readVarint()
			if err != nil {
				return s, err
			}
			switch field {
			case 8:
				s.TargetID = uint32(n)
			case 9:
				s.TargetHealth = uint32(n)
			case 10:
				s.TargetMaxHealth = uint32(n)
			}
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

// ValidateToolCommand checks action/kind fields before room adjudication.
func ValidateToolCommand(cmd ToolCommand) error {
	if cmd.Action > ToolActionRepair {
		return fmt.Errorf("invalid tool action %d", cmd.Action)
	}
	if cmd.TargetKind > RepairTargetStructure {
		return fmt.Errorf("invalid repair target kind %d", cmd.TargetKind)
	}
	return nil
}
