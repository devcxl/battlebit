package protocol

import (
	"fmt"
	"math"
)

// Special equipment action codes (T25 append-only messages 29/30).
const (
	SpecialActionShieldSet      uint32 = 0
	SpecialActionMeleeSwing     uint32 = 1
	SpecialActionGrappleFire    uint32 = 2
	SpecialActionGrappleRelease uint32 = 3
	SpecialActionAmmoKitPlace   uint32 = 4
)

// SpecialCommand is a reliable client request for T25 special equipment:
// toggling the Riot Shield, swinging Sledge Hammer/Pickaxe, firing/releasing
// the Grappling Hook or placing an Ammo Kit. The server derives all hit,
// anchor, direction and placement results from authoritative player state.
//
// Protobuf fields (message type 30, C -> S):
//
//	1 action uint32
//	2 variant string (tool id / ammo kit kind, optional)
//	3 active bool (Riot Shield desired state)
//	4 target_id uint32 (reserved)
type SpecialCommand struct {
	Action   uint32 `json:"action"`
	Variant  string `json:"variant"`
	Active   bool   `json:"active"`
	TargetID uint32 `json:"targetId"`
}

// AmmoKitState is one replicated active ammo kit.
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
//	8 radius double
//	9 charges uint32
//	10 max_charges uint32
//	11 remaining_ms uint32
type AmmoKitState struct {
	ID          uint32  `json:"id"`
	Kind        string  `json:"kind"`
	OwnerID     uint32  `json:"ownerId"`
	Team        uint32  `json:"team"`
	PosX        float64 `json:"posX"`
	PosY        float64 `json:"posY"`
	PosZ        float64 `json:"posZ"`
	Radius      float64 `json:"radius"`
	Charges     uint32  `json:"charges"`
	MaxCharges  uint32  `json:"maxCharges"`
	RemainingMs uint32  `json:"remainingMs"`
}

// SpecialState is the authoritative personalized T25 special equipment state
// (message type 29, S -> C reliable). It drives the HUD (active gadget, shield
// state, cooldown/uses, grapple anchor, ammo kits) and acknowledges commands.
//
// Protobuf fields:
//
//	1 accepted bool
//	2 reason string
//	3 class_id string
//	4 gadget string
//	5 shield_active bool
//	6 shield_cooldown double
//	7 swing_cooldown double
//	8 swing_tool string
//	9 grapple_active bool
//	10 grapple_anchor_x double
//	11 grapple_anchor_y double
//	12 grapple_anchor_z double
//	13 grapple_cooldown double
//	14 grapple_uses uint32
//	15 grapple_max_uses uint32
//	16 ammo_kit_kind string
//	17 ammo_kit_uses uint32
//	18 ammo_kit_max_uses uint32
//	19 ammo_kit_cooldown double
//	20 repeated ammo_kits AmmoKitState
//	21 grenades uint32
//	22 max_grenades uint32
//	23 explosives uint32
//	24 max_explosives uint32
//	25 ammo_reserve uint32
type SpecialState struct {
	Accepted        bool           `json:"accepted"`
	Reason          string         `json:"reason"`
	ClassID         string         `json:"classId"`
	Gadget          string         `json:"gadget"`
	ShieldActive    bool           `json:"shieldActive"`
	ShieldCooldown  float64        `json:"shieldCooldown"`
	SwingCooldown   float64        `json:"swingCooldown"`
	SwingTool       string         `json:"swingTool"`
	GrappleActive   bool           `json:"grappleActive"`
	GrappleAnchorX  float64        `json:"grappleAnchorX"`
	GrappleAnchorY  float64        `json:"grappleAnchorY"`
	GrappleAnchorZ  float64        `json:"grappleAnchorZ"`
	GrappleCooldown float64        `json:"grappleCooldown"`
	GrappleUses     uint32         `json:"grappleUses"`
	GrappleMaxUses  uint32         `json:"grappleMaxUses"`
	AmmoKitKind     string         `json:"ammoKitKind"`
	AmmoKitUses     uint32         `json:"ammoKitUses"`
	AmmoKitMaxUses  uint32         `json:"ammoKitMaxUses"`
	AmmoKitCooldown float64        `json:"ammoKitCooldown"`
	AmmoKits        []AmmoKitState `json:"ammoKits"`
	Grenades        uint32         `json:"grenades"`
	MaxGrenades     uint32         `json:"maxGrenades"`
	Explosives      uint32         `json:"explosives"`
	MaxExplosives   uint32         `json:"maxExplosives"`
	AmmoReserve     uint32         `json:"ammoReserve"`
}

func encodeAmmoKitState(k AmmoKitState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, k.ID)
	payload = appendStringField(payload, 2, k.Kind)
	payload = appendUint32Field(payload, 3, k.OwnerID)
	payload = appendUint32Field(payload, 4, k.Team)
	payload = appendDoubleField(payload, 5, k.PosX)
	payload = appendDoubleField(payload, 6, k.PosY)
	payload = appendDoubleField(payload, 7, k.PosZ)
	payload = appendDoubleField(payload, 8, k.Radius)
	payload = appendUint32Field(payload, 9, k.Charges)
	payload = appendUint32Field(payload, 10, k.MaxCharges)
	payload = appendUint32Field(payload, 11, k.RemainingMs)
	return payload
}

func decodeAmmoKitState(data []byte) (AmmoKitState, error) {
	var k AmmoKitState
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return k, err
		}
		switch field {
		case 1, 3, 4, 9, 10, 11:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return k, err
			}
			n, err := r.readVarint()
			if err != nil {
				return k, err
			}
			switch field {
			case 1:
				k.ID = uint32(n)
			case 3:
				k.OwnerID = uint32(n)
			case 4:
				k.Team = uint32(n)
			case 9:
				k.Charges = uint32(n)
			case 10:
				k.MaxCharges = uint32(n)
			case 11:
				k.RemainingMs = uint32(n)
			}
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return k, err
			}
			b, err := r.readBytes()
			if err != nil {
				return k, err
			}
			k.Kind = string(b)
		case 5, 6, 7, 8:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return k, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return k, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 5:
				k.PosX = f
			case 6:
				k.PosY = f
			case 7:
				k.PosZ = f
			case 8:
				k.Radius = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return k, err
			}
		}
	}
	return k, nil
}

// EncodeSpecialCommand encodes a SpecialCommand frame (including type byte).
func EncodeSpecialCommand(cmd SpecialCommand) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, cmd.Action)
	payload = appendStringField(payload, 2, cmd.Variant)
	payload = appendBoolField(payload, 3, cmd.Active)
	payload = appendUint32Field(payload, 4, cmd.TargetID)
	return frame(MessageSpecialCommand, payload)
}

// DecodeSpecialCommand decodes a SpecialCommand frame.
func DecodeSpecialCommand(data []byte) (SpecialCommand, error) {
	payload, err := unframe(data, MessageSpecialCommand)
	if err != nil {
		return SpecialCommand{}, err
	}
	var cmd SpecialCommand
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
			n, err := r.readVarint()
			if err != nil {
				return cmd, err
			}
			switch field {
			case 1:
				cmd.Action = uint32(n)
			case 3:
				cmd.Active = n != 0
			case 4:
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
			cmd.Variant = string(b)
		default:
			if err := r.skip(wire); err != nil {
				return cmd, err
			}
		}
	}
	return cmd, nil
}

// ValidateSpecialCommand checks structural command validity before the room
// adjudicates class/loadout/cooldown/business rules.
func ValidateSpecialCommand(cmd SpecialCommand) error {
	switch cmd.Action {
	case SpecialActionShieldSet, SpecialActionMeleeSwing, SpecialActionGrappleFire,
		SpecialActionGrappleRelease, SpecialActionAmmoKitPlace:
		return nil
	default:
		return fmt.Errorf("invalid special action %d", cmd.Action)
	}
}

// EncodeSpecialState encodes a SpecialState frame (including type byte).
func EncodeSpecialState(s SpecialState) []byte {
	var payload []byte
	payload = appendBoolField(payload, 1, s.Accepted)
	payload = appendStringField(payload, 2, s.Reason)
	payload = appendStringField(payload, 3, s.ClassID)
	payload = appendStringField(payload, 4, s.Gadget)
	payload = appendBoolField(payload, 5, s.ShieldActive)
	payload = appendDoubleField(payload, 6, s.ShieldCooldown)
	payload = appendDoubleField(payload, 7, s.SwingCooldown)
	payload = appendStringField(payload, 8, s.SwingTool)
	payload = appendBoolField(payload, 9, s.GrappleActive)
	payload = appendDoubleField(payload, 10, s.GrappleAnchorX)
	payload = appendDoubleField(payload, 11, s.GrappleAnchorY)
	payload = appendDoubleField(payload, 12, s.GrappleAnchorZ)
	payload = appendDoubleField(payload, 13, s.GrappleCooldown)
	payload = appendUint32Field(payload, 14, s.GrappleUses)
	payload = appendUint32Field(payload, 15, s.GrappleMaxUses)
	payload = appendStringField(payload, 16, s.AmmoKitKind)
	payload = appendUint32Field(payload, 17, s.AmmoKitUses)
	payload = appendUint32Field(payload, 18, s.AmmoKitMaxUses)
	payload = appendDoubleField(payload, 19, s.AmmoKitCooldown)
	for _, k := range s.AmmoKits {
		payload = appendMessageField(payload, 20, encodeAmmoKitState(k))
	}
	payload = appendUint32Field(payload, 21, s.Grenades)
	payload = appendUint32Field(payload, 22, s.MaxGrenades)
	payload = appendUint32Field(payload, 23, s.Explosives)
	payload = appendUint32Field(payload, 24, s.MaxExplosives)
	payload = appendUint32Field(payload, 25, s.AmmoReserve)
	return frame(MessageSpecialState, payload)
}

// DecodeSpecialState decodes a SpecialState frame.
func DecodeSpecialState(data []byte) (SpecialState, error) {
	payload, err := unframe(data, MessageSpecialState)
	if err != nil {
		return SpecialState{}, err
	}
	var s SpecialState
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1, 5, 9:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			n, err := r.readVarint()
			if err != nil {
				return s, err
			}
			switch field {
			case 1:
				s.Accepted = n != 0
			case 5:
				s.ShieldActive = n != 0
			case 9:
				s.GrappleActive = n != 0
			}
		case 2, 3, 4, 8, 16:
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
				s.ClassID = string(b)
			case 4:
				s.Gadget = string(b)
			case 8:
				s.SwingTool = string(b)
			case 16:
				s.AmmoKitKind = string(b)
			}
		case 14, 15, 17, 18, 21, 22, 23, 24, 25:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			n, err := r.readVarint()
			if err != nil {
				return s, err
			}
			switch field {
			case 14:
				s.GrappleUses = uint32(n)
			case 15:
				s.GrappleMaxUses = uint32(n)
			case 17:
				s.AmmoKitUses = uint32(n)
			case 18:
				s.AmmoKitMaxUses = uint32(n)
			case 21:
				s.Grenades = uint32(n)
			case 22:
				s.MaxGrenades = uint32(n)
			case 23:
				s.Explosives = uint32(n)
			case 24:
				s.MaxExplosives = uint32(n)
			case 25:
				s.AmmoReserve = uint32(n)
			}
		case 6, 7, 10, 11, 12, 13, 19:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return s, err
			}
			bits, err := r.readFixed64()
			if err != nil {
				return s, err
			}
			f := math.Float64frombits(bits)
			switch field {
			case 6:
				s.ShieldCooldown = f
			case 7:
				s.SwingCooldown = f
			case 10:
				s.GrappleAnchorX = f
			case 11:
				s.GrappleAnchorY = f
			case 12:
				s.GrappleAnchorZ = f
			case 13:
				s.GrappleCooldown = f
			case 19:
				s.AmmoKitCooldown = f
			}
		case 20:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			k, err := decodeAmmoKitState(b)
			if err != nil {
				return s, err
			}
			s.AmmoKits = append(s.AmmoKits, k)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	if s.AmmoKits == nil {
		s.AmmoKits = []AmmoKitState{}
	}
	return s, nil
}
