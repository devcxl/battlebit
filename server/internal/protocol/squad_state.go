package protocol

import "math"

// Squad request actions carried in SquadRequest.Action.
const (
	SquadActionAutoJoin uint32 = 0 // join an open squad of own team or create one
	SquadActionCreate   uint32 = 1 // create a new squad (becomes leader)
	SquadActionJoin     uint32 = 2 // join the specific squad id
	SquadActionLeave    uint32 = 3 // leave the current squad
)

// SquadMember is one authoritative squad member status in SquadState.
//
// Protobuf fields:
//
//	1 player_id uint32
//	2 team uint32
//	3 leader bool
//	4 alive bool
//	5 downed bool (reserved for T20 medical; currently always false)
//	6 health uint32
//	7 pos_x double
//	8 pos_y double
//	9 pos_z double
//	10 yaw double
//	11 class_id string (T17 five-class id, e.g. "assault")
type SquadMember struct {
	PlayerID uint32  `json:"playerId"`
	Team     uint32  `json:"team"`
	Leader   bool    `json:"leader"`
	Alive    bool    `json:"alive"`
	Downed   bool    `json:"downed"`
	Health   uint32  `json:"health"`
	PosX     float64 `json:"posX"`
	PosY     float64 `json:"posY"`
	PosZ     float64 `json:"posZ"`
	Yaw      float64 `json:"yaw"`
	ClassID  string  `json:"classId"`
}

// SquadSummary describes one squad of the receiving player's team so the HUD
// can list joinable squads.
//
// Protobuf fields:
//
//	1 id string
//	2 team uint32
//	3 leader_id uint32
//	4 member_count uint32
//	5 max_members uint32
//	6 full bool
type SquadSummary struct {
	ID          string `json:"id"`
	Team        uint32 `json:"team"`
	LeaderID    uint32 `json:"leaderId"`
	MemberCount uint32 `json:"memberCount"`
	MaxMembers  uint32 `json:"maxMembers"`
	Full        bool   `json:"full"`
}

// SquadState is the personalized authoritative squad state sent to a player
// (own squad membership/member statuses plus same-team squad summaries). It is
// append-only within protocol version 1.
//
// Protobuf fields:
//
//	1 tick uint32
//	2 squad_id string (empty when not in a squad)
//	3 team uint32
//	4 leader_id uint32
//	5 members repeated SquadMember
//	6 squads repeated SquadSummary
type SquadState struct {
	Tick     uint32         `json:"tick"`
	SquadID  string         `json:"squadId"`
	Team     uint32         `json:"team"`
	LeaderID uint32         `json:"leaderId"`
	Members  []SquadMember  `json:"members"`
	Squads   []SquadSummary `json:"squads"`
}

// SquadRequest asks the server to create/join/leave a squad.
//
// Protobuf fields:
//
//	1 action uint32 (0 auto, 1 create, 2 join, 3 leave)
//	2 squad_id string
type SquadRequest struct {
	Action  uint32 `json:"action"`
	SquadID string `json:"squadId"`
}

func encodeSquadMember(m SquadMember) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, m.PlayerID)
	payload = appendUint32Field(payload, 2, m.Team)
	payload = appendBoolField(payload, 3, m.Leader)
	payload = appendBoolField(payload, 4, m.Alive)
	payload = appendBoolField(payload, 5, m.Downed)
	payload = appendUint32Field(payload, 6, m.Health)
	payload = appendDoubleField(payload, 7, m.PosX)
	payload = appendDoubleField(payload, 8, m.PosY)
	payload = appendDoubleField(payload, 9, m.PosZ)
	payload = appendDoubleField(payload, 10, m.Yaw)
	payload = appendStringField(payload, 11, m.ClassID)
	return payload
}

func decodeSquadMember(data []byte) (SquadMember, error) {
	var m SquadMember
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return m, err
		}
		switch field {
		case 1, 2, 6:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return m, err
			}
			v, err := r.readVarint()
			if err != nil {
				return m, err
			}
			u := uint32(v)
			switch field {
			case 1:
				m.PlayerID = u
			case 2:
				m.Team = u
			case 6:
				m.Health = u
			}
		case 11:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return m, err
			}
			b, err := r.readBytes()
			if err != nil {
				return m, err
			}
			m.ClassID = string(b)
		case 3, 4, 5:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return m, err
			}
			v, err := r.readVarint()
			if err != nil {
				return m, err
			}
			switch field {
			case 3:
				m.Leader = v != 0
			case 4:
				m.Alive = v != 0
			case 5:
				m.Downed = v != 0
			}
		case 7, 8, 9, 10:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return m, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return m, err
			}
			f := math.Float64frombits(v)
			switch field {
			case 7:
				m.PosX = f
			case 8:
				m.PosY = f
			case 9:
				m.PosZ = f
			case 10:
				m.Yaw = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return m, err
			}
		}
	}
	return m, nil
}

func encodeSquadSummary(s SquadSummary) []byte {
	var payload []byte
	payload = appendStringField(payload, 1, s.ID)
	payload = appendUint32Field(payload, 2, s.Team)
	payload = appendUint32Field(payload, 3, s.LeaderID)
	payload = appendUint32Field(payload, 4, s.MemberCount)
	payload = appendUint32Field(payload, 5, s.MaxMembers)
	payload = appendBoolField(payload, 6, s.Full)
	return payload
}

func decodeSquadSummary(data []byte) (SquadSummary, error) {
	var s SquadSummary
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			s.ID = string(b)
		case 2, 3, 4, 5:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			u := uint32(v)
			switch field {
			case 2:
				s.Team = u
			case 3:
				s.LeaderID = u
			case 4:
				s.MemberCount = u
			case 5:
				s.MaxMembers = u
			}
		case 6:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Full = v != 0
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

// EncodeSquadState encodes a SquadState frame (including its type byte).
func EncodeSquadState(s SquadState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.Tick)
	payload = appendStringField(payload, 2, s.SquadID)
	payload = appendUint32Field(payload, 3, s.Team)
	payload = appendUint32Field(payload, 4, s.LeaderID)
	for _, m := range s.Members {
		payload = appendMessageField(payload, 5, encodeSquadMember(m))
	}
	for _, sm := range s.Squads {
		payload = appendMessageField(payload, 6, encodeSquadSummary(sm))
	}
	return frame(MessageSquadState, payload)
}

// DecodeSquadState decodes a SquadState frame (including its type byte).
func DecodeSquadState(data []byte) (SquadState, error) {
	payload, err := unframe(data, MessageSquadState)
	if err != nil {
		return SquadState{}, err
	}
	var s SquadState
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return s, err
		}
		switch field {
		case 1, 3, 4:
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
			case 3:
				s.Team = u
			case 4:
				s.LeaderID = u
			}
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			s.SquadID = string(b)
		case 5:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			m, err := decodeSquadMember(b)
			if err != nil {
				return s, err
			}
			s.Members = append(s.Members, m)
		case 6:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			sm, err := decodeSquadSummary(b)
			if err != nil {
				return s, err
			}
			s.Squads = append(s.Squads, sm)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

// EncodeSquadRequest encodes a SquadRequest frame (including its type byte).
func EncodeSquadRequest(req SquadRequest) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, req.Action)
	payload = appendStringField(payload, 2, req.SquadID)
	return frame(MessageSquadRequest, payload)
}

// DecodeSquadRequest decodes a SquadRequest frame (including its type byte).
func DecodeSquadRequest(data []byte) (SquadRequest, error) {
	payload, err := unframe(data, MessageSquadRequest)
	if err != nil {
		return SquadRequest{}, err
	}
	var req SquadRequest
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return req, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return req, err
			}
			v, err := r.readVarint()
			if err != nil {
				return req, err
			}
			req.Action = uint32(v)
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return req, err
			}
			b, err := r.readBytes()
			if err != nil {
				return req, err
			}
			req.SquadID = string(b)
		default:
			if err := r.skip(wire); err != nil {
				return req, err
			}
		}
	}
	return req, nil
}
