package protocol

import "math"

// BeaconAction codes carried in BeaconRequest.Action.
const (
	BeaconActionPlace uint32 = 0
)

// BeaconRequest asks the server to place the squad leader's spawn beacon
// (T28, append-only message type 27). HasPos selects whether the optional
// requested position (validated against range/bounds/collision) is used;
// otherwise the server places at the leader's authoritative position.
//
// Protobuf fields:
//
//	1 action uint32
//	2 has_pos bool
//	3 pos_x double
//	4 pos_y double
//	5 pos_z double
type BeaconRequest struct {
	Action uint32  `json:"action"`
	HasPos bool    `json:"hasPos"`
	PosX   float64 `json:"posX"`
	PosY   float64 `json:"posY"`
	PosZ   float64 `json:"posZ"`
}

// BeaconInfo describes one active squad spawn beacon in BeaconState.Beacons.
//
// Protobuf fields:
//
//	1 id string
//	2 squad_id string
//	3 team uint32
//	4 owner_id uint32
//	5 pos_x double
//	6 pos_y double
//	7 pos_z double
//	8 yaw double
//	9 health uint32
//	10 max_health uint32
//	11 remaining_ms uint32 (0 = no configured natural expiry)
type BeaconInfo struct {
	ID          string  `json:"id"`
	SquadID     string  `json:"squadId"`
	Team        uint32  `json:"team"`
	OwnerID     uint32  `json:"ownerId"`
	PosX        float64 `json:"posX"`
	PosY        float64 `json:"posY"`
	PosZ        float64 `json:"posZ"`
	Yaw         float64 `json:"yaw"`
	Health      uint32  `json:"health"`
	MaxHealth   uint32  `json:"maxHealth"`
	RemainingMs uint32  `json:"remainingMs"`
}

// BeaconState is the authoritative beacon state sent to every client (all
// teams see all active beacons since enemies can destroy them; the cooldown /
// placement flags are personalized for the receiving player).
//
// Protobuf fields:
//
//	1 tick uint32
//	2 cooldown_remaining_ms uint32
//	3 cooldown_total_ms uint32
//	4 can_place bool
//	5 has_active_beacon bool
//	6 active_beacon_id string
//	7 beacons repeated BeaconInfo
type BeaconState struct {
	Tick                uint32       `json:"tick"`
	CooldownRemainingMs uint32       `json:"cooldownRemainingMs"`
	CooldownTotalMs     uint32       `json:"cooldownTotalMs"`
	CanPlace            bool         `json:"canPlace"`
	HasActiveBeacon     bool         `json:"hasActiveBeacon"`
	ActiveBeaconID      string       `json:"activeBeaconId"`
	Beacons             []BeaconInfo `json:"beacons"`
}

func encodeBeaconInfo(b BeaconInfo) []byte {
	var payload []byte
	payload = appendStringField(payload, 1, b.ID)
	payload = appendStringField(payload, 2, b.SquadID)
	payload = appendUint32Field(payload, 3, b.Team)
	payload = appendUint32Field(payload, 4, b.OwnerID)
	payload = appendDoubleField(payload, 5, b.PosX)
	payload = appendDoubleField(payload, 6, b.PosY)
	payload = appendDoubleField(payload, 7, b.PosZ)
	payload = appendDoubleField(payload, 8, b.Yaw)
	payload = appendUint32Field(payload, 9, b.Health)
	payload = appendUint32Field(payload, 10, b.MaxHealth)
	payload = appendUint32Field(payload, 11, b.RemainingMs)
	return payload
}

func decodeBeaconInfo(data []byte) (BeaconInfo, error) {
	var b BeaconInfo
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return b, err
		}
		switch field {
		case 1, 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return b, err
			}
			s, err := r.readBytes()
			if err != nil {
				return b, err
			}
			if field == 1 {
				b.ID = string(s)
			} else {
				b.SquadID = string(s)
			}
		case 5, 6, 7, 8:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return b, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return b, err
			}
			f := math.Float64frombits(v)
			switch field {
			case 5:
				b.PosX = f
			case 6:
				b.PosY = f
			case 7:
				b.PosZ = f
			case 8:
				b.Yaw = f
			}
		case 3, 4, 9, 10, 11:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return b, err
			}
			v, err := r.readVarint()
			if err != nil {
				return b, err
			}
			u := uint32(v)
			switch field {
			case 3:
				b.Team = u
			case 4:
				b.OwnerID = u
			case 9:
				b.Health = u
			case 10:
				b.MaxHealth = u
			case 11:
				b.RemainingMs = u
			}
		default:
			if err := r.skip(wire); err != nil {
				return b, err
			}
		}
	}
	return b, nil
}

// EncodeBeaconRequest encodes a BeaconRequest frame (including type byte).
func EncodeBeaconRequest(req BeaconRequest) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, req.Action)
	payload = appendBoolField(payload, 2, req.HasPos)
	payload = appendDoubleField(payload, 3, req.PosX)
	payload = appendDoubleField(payload, 4, req.PosY)
	payload = appendDoubleField(payload, 5, req.PosZ)
	return frame(MessageBeaconRequest, payload)
}

// DecodeBeaconRequest decodes a BeaconRequest frame.
func DecodeBeaconRequest(data []byte) (BeaconRequest, error) {
	payload, err := unframe(data, MessageBeaconRequest)
	if err != nil {
		return BeaconRequest{}, err
	}
	var req BeaconRequest
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return req, err
		}
		switch field {
		case 1, 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return req, err
			}
			v, err := r.readVarint()
			if err != nil {
				return req, err
			}
			if field == 1 {
				req.Action = uint32(v)
			} else {
				req.HasPos = v != 0
			}
		case 3, 4, 5:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return req, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return req, err
			}
			f := math.Float64frombits(v)
			switch field {
			case 3:
				req.PosX = f
			case 4:
				req.PosY = f
			case 5:
				req.PosZ = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return req, err
			}
		}
	}
	return req, nil
}

// EncodeBeaconState encodes a BeaconState frame (including type byte).
func EncodeBeaconState(s BeaconState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.Tick)
	payload = appendUint32Field(payload, 2, s.CooldownRemainingMs)
	payload = appendUint32Field(payload, 3, s.CooldownTotalMs)
	payload = appendBoolField(payload, 4, s.CanPlace)
	payload = appendBoolField(payload, 5, s.HasActiveBeacon)
	payload = appendStringField(payload, 6, s.ActiveBeaconID)
	for _, b := range s.Beacons {
		payload = appendMessageField(payload, 7, encodeBeaconInfo(b))
	}
	return frame(MessageBeaconState, payload)
}

// DecodeBeaconState decodes a BeaconState frame.
func DecodeBeaconState(data []byte) (BeaconState, error) {
	payload, err := unframe(data, MessageBeaconState)
	if err != nil {
		return BeaconState{}, err
	}
	s := BeaconState{Beacons: []BeaconInfo{}}
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1, 2, 3:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			u := uint32(v)
			switch field {
			case 1:
				s.Tick = u
			case 2:
				s.CooldownRemainingMs = u
			case 3:
				s.CooldownTotalMs = u
			}
		case 4, 5:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			if field == 4 {
				s.CanPlace = v != 0
			} else {
				s.HasActiveBeacon = v != 0
			}
		case 6:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			s.ActiveBeaconID = string(b)
		case 7:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			info, err := decodeBeaconInfo(b)
			if err != nil {
				return s, err
			}
			s.Beacons = append(s.Beacons, info)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}
