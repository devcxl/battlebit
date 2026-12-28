package protocol

import "math"

// LoadoutRequest asks the server to validate/select a class loadout for the
// sender (T17 append-only message type 13). It is applied on the next respawn.
//
// Protobuf fields:
//
//	1 class_id string
//	2 primary string
//	3 secondary string
//	4 gadget string
//	5 armor string
//	6 attachments string (T18 append-only canonical "primary=id,secondary=id")
type LoadoutRequest struct {
	ClassID     string `json:"classId"`
	Primary     string `json:"primary"`
	Secondary   string `json:"secondary"`
	Gadget      string `json:"gadget"`
	Armor       string `json:"armor"`
	Attachments string `json:"attachments"`
}

// LoadoutState is the authoritative personalized loadout state (message type
// 14). It both acknowledges a selection (accepted/reason) and reports applied
// class stats/passives used by HUD/UI.
//
// Protobuf fields:
//
//	1 accepted bool
//	2 reason string
//	3 class_id string
//	4 primary string
//	5 secondary string
//	6 gadget string
//	7 armor string
//	8 bandages uint32
//	9 max_armor uint32
//	10 max_health uint32
//	11 move_speed_multiplier double
//	12 damage_reduction double
//	13 is_captain bool
//	14 player_id uint32
//	15 applied bool
//	16 attachments string (T18 append-only canonical selection)
//	17 effective_stats string (T19 append-only JSON effective weapon params)
type LoadoutState struct {
	Accepted            bool    `json:"accepted"`
	Reason              string  `json:"reason"`
	ClassID             string  `json:"classId"`
	Primary             string  `json:"primary"`
	Secondary           string  `json:"secondary"`
	Gadget              string  `json:"gadget"`
	Armor               string  `json:"armor"`
	Bandages            uint32  `json:"bandages"`
	MaxArmor            uint32  `json:"maxArmor"`
	MaxHealth           uint32  `json:"maxHealth"`
	MoveSpeedMultiplier float64 `json:"moveSpeedMultiplier"`
	DamageReduction     float64 `json:"damageReduction"`
	IsCaptain           bool    `json:"isCaptain"`
	PlayerID            uint32  `json:"playerId"`
	Applied             bool    `json:"applied"`
	Attachments         string  `json:"attachments"`
	EffectiveStats      string  `json:"effectiveStats,omitempty"`
}

// EncodeLoadoutRequest encodes a LoadoutRequest frame (including type byte).
func EncodeLoadoutRequest(req LoadoutRequest) []byte {
	var payload []byte
	payload = appendStringField(payload, 1, req.ClassID)
	payload = appendStringField(payload, 2, req.Primary)
	payload = appendStringField(payload, 3, req.Secondary)
	payload = appendStringField(payload, 4, req.Gadget)
	payload = appendStringField(payload, 5, req.Armor)
	payload = appendStringField(payload, 6, req.Attachments)
	return frame(MessageLoadoutRequest, payload)
}

// DecodeLoadoutRequest decodes a LoadoutRequest frame.
func DecodeLoadoutRequest(data []byte) (LoadoutRequest, error) {
	payload, err := unframe(data, MessageLoadoutRequest)
	if err != nil {
		return LoadoutRequest{}, err
	}
	var req LoadoutRequest
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return req, err
		}
		switch field {
		case 1, 2, 3, 4, 5, 6:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return req, err
			}
			b, err := r.readBytes()
			if err != nil {
				return req, err
			}
			switch field {
			case 1:
				req.ClassID = string(b)
			case 2:
				req.Primary = string(b)
			case 3:
				req.Secondary = string(b)
			case 4:
				req.Gadget = string(b)
			case 5:
				req.Armor = string(b)
			case 6:
				req.Attachments = string(b)
			}
		default:
			if err := r.skip(wire); err != nil {
				return req, err
			}
		}
	}
	return req, nil
}

// EncodeLoadoutState encodes a LoadoutState frame (including type byte).
func EncodeLoadoutState(s LoadoutState) []byte {
	var payload []byte
	payload = appendBoolField(payload, 1, s.Accepted)
	payload = appendStringField(payload, 2, s.Reason)
	payload = appendStringField(payload, 3, s.ClassID)
	payload = appendStringField(payload, 4, s.Primary)
	payload = appendStringField(payload, 5, s.Secondary)
	payload = appendStringField(payload, 6, s.Gadget)
	payload = appendStringField(payload, 7, s.Armor)
	payload = appendUint32Field(payload, 8, s.Bandages)
	payload = appendUint32Field(payload, 9, s.MaxArmor)
	payload = appendUint32Field(payload, 10, s.MaxHealth)
	payload = appendDoubleField(payload, 11, s.MoveSpeedMultiplier)
	payload = appendDoubleField(payload, 12, s.DamageReduction)
	payload = appendBoolField(payload, 13, s.IsCaptain)
	payload = appendUint32Field(payload, 14, s.PlayerID)
	payload = appendBoolField(payload, 15, s.Applied)
	payload = appendStringField(payload, 16, s.Attachments)
	payload = appendStringField(payload, 17, s.EffectiveStats)
	return frame(MessageLoadoutState, payload)
}

// DecodeLoadoutState decodes a LoadoutState frame.
func DecodeLoadoutState(data []byte) (LoadoutState, error) {
	payload, err := unframe(data, MessageLoadoutState)
	if err != nil {
		return LoadoutState{}, err
	}
	var s LoadoutState
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1, 13, 15:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			switch field {
			case 1:
				s.Accepted = v != 0
			case 13:
				s.IsCaptain = v != 0
			case 15:
				s.Applied = v != 0
			}
		case 2, 3, 4, 5, 6, 7, 16, 17:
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
				s.Primary = string(b)
			case 5:
				s.Secondary = string(b)
			case 6:
				s.Gadget = string(b)
			case 7:
				s.Armor = string(b)
			case 16:
				s.Attachments = string(b)
			case 17:
				s.EffectiveStats = string(b)
			}
		case 8, 9, 10, 14:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			u := uint32(v)
			switch field {
			case 8:
				s.Bandages = u
			case 9:
				s.MaxArmor = u
			case 10:
				s.MaxHealth = u
			case 14:
				s.PlayerID = u
			}
		case 11, 12:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return s, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return s, err
			}
			f := math.Float64frombits(v)
			if field == 11 {
				s.MoveSpeedMultiplier = f
			} else {
				s.DamageReduction = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}
