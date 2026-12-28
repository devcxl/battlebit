package protocol

import "math"

// Chat channels (ChatSend.Channel / ChatMessage.Channel).
const (
	ChatChannelAll   uint32 = 0
	ChatChannelTeam  uint32 = 1
	ChatChannelSquad uint32 = 2
)

// Marker request actions (MarkerRequest.Action).
const (
	MarkerActionPlace  uint32 = 0
	MarkerActionDelete uint32 = 1
)

// Marker visibility scopes (MarkerRequest.Scope / Marker.Scope).
const (
	MarkerScopeTeam  uint32 = 0 // visible to all same-team players
	MarkerScopeSquad uint32 = 1 // visible to same-squad members only
)

// Basic marker types; new types are appended within protocol version 1.
const (
	MarkerTypeEnemy    uint32 = 1
	MarkerTypeLocation uint32 = 2
	MarkerTypeAttack   uint32 = 3
	MarkerTypeDefend   uint32 = 4
)

// ChatSend is a client-to-server reliable chat message request.
//
// Protobuf fields:
//
//	1 channel uint32 (0 All, 1 Team, 2 Squad)
//	2 text string
type ChatSend struct {
	Channel uint32 `json:"channel"`
	Text    string `json:"text"`
}

// ChatMessage is a server-to-client reliable chat delivery. The server
// authoritatively fills sender, team/squad context and timestamp.
//
// Protobuf fields:
//
//	1 tick uint32
//	2 channel uint32
//	3 sender_id uint32
//	4 text string
//	5 team uint32 (sender team)
//	6 squad_id string (sender squad id, empty when not in a squad)
//	7 timestamp_ms uint64
type ChatMessage struct {
	Tick        uint32 `json:"tick"`
	Channel     uint32 `json:"channel"`
	SenderID    uint32 `json:"senderId"`
	Text        string `json:"text"`
	Team        uint32 `json:"team"`
	SquadID     string `json:"squadId"`
	TimestampMs uint64 `json:"timestampMs"`
}

// MarkerRequest asks the server to place or delete a marker.
//
// Protobuf fields:
//
//	1 action uint32 (0 place, 1 delete)
//	2 marker_type uint32 (1 enemy, 2 location, 3 attack, 4 defend)
//	3 scope uint32 (0 team, 1 squad)
//	4 pos_x double
//	5 pos_y double
//	6 pos_z double
//	7 yaw double
//	8 marker_id uint32 (delete target; 0 on place)
type MarkerRequest struct {
	Action     uint32  `json:"action"`
	MarkerType uint32  `json:"markerType"`
	Scope      uint32  `json:"scope"`
	PosX       float64 `json:"posX"`
	PosY       float64 `json:"posY"`
	PosZ       float64 `json:"posZ"`
	Yaw        float64 `json:"yaw"`
	MarkerID   uint32  `json:"markerId"`
}

// Marker is one authoritative world marker in MarkerState.
//
// Protobuf fields:
//
//	1 id uint32
//	2 owner_id uint32
//	3 team uint32
//	4 squad_id string
//	5 type uint32
//	6 scope uint32
//	7 pos_x double
//	8 pos_y double
//	9 pos_z double
//	10 yaw double
//	11 created_tick uint32
//	12 expire_tick uint32
//	13 recon_bonus bool (T26 append-only: Recon enhanced marker)
type Marker struct {
	ID          uint32  `json:"id"`
	OwnerID     uint32  `json:"ownerId"`
	Team        uint32  `json:"team"`
	SquadID     string  `json:"squadId"`
	Type        uint32  `json:"type"`
	Scope       uint32  `json:"scope"`
	PosX        float64 `json:"posX"`
	PosY        float64 `json:"posY"`
	PosZ        float64 `json:"posZ"`
	Yaw         float64 `json:"yaw"`
	CreatedTick uint32  `json:"createdTick"`
	ExpireTick  uint32  `json:"expireTick"`
	Bonus       bool    `json:"bonus,omitempty"`
}

// MarkerState is the personalized authoritative snapshot of all markers
// visible to the receiving player (sent on join/change/periodically).
//
// Protobuf fields:
//
//	1 tick uint32
//	2 markers repeated Marker
type MarkerState struct {
	Tick    uint32   `json:"tick"`
	Markers []Marker `json:"markers"`
}

// EncodeChatSend encodes a ChatSend frame.
func EncodeChatSend(req ChatSend) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, req.Channel)
	payload = appendStringField(payload, 2, req.Text)
	return frame(MessageChatSend, payload)
}

// DecodeChatSend decodes a ChatSend frame.
func DecodeChatSend(data []byte) (ChatSend, error) {
	payload, err := unframe(data, MessageChatSend)
	if err != nil {
		return ChatSend{}, err
	}
	var req ChatSend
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
			req.Channel = uint32(v)
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return req, err
			}
			b, err := r.readBytes()
			if err != nil {
				return req, err
			}
			req.Text = string(b)
		default:
			if err := r.skip(wire); err != nil {
				return req, err
			}
		}
	}
	return req, nil
}

// EncodeChatMessage encodes a ChatMessage frame.
func EncodeChatMessage(msg ChatMessage) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, msg.Tick)
	payload = appendUint32Field(payload, 2, msg.Channel)
	payload = appendUint32Field(payload, 3, msg.SenderID)
	payload = appendStringField(payload, 4, msg.Text)
	payload = appendUint32Field(payload, 5, msg.Team)
	payload = appendStringField(payload, 6, msg.SquadID)
	payload = appendUint64Field(payload, 7, msg.TimestampMs)
	return frame(MessageChatMessage, payload)
}

// DecodeChatMessage decodes a ChatMessage frame.
func DecodeChatMessage(data []byte) (ChatMessage, error) {
	payload, err := unframe(data, MessageChatMessage)
	if err != nil {
		return ChatMessage{}, err
	}
	var msg ChatMessage
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return msg, err
		}
		switch field {
		case 1, 2, 3, 5:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return msg, err
			}
			v, err := r.readVarint()
			if err != nil {
				return msg, err
			}
			u := uint32(v)
			switch field {
			case 1:
				msg.Tick = u
			case 2:
				msg.Channel = u
			case 3:
				msg.SenderID = u
			case 5:
				msg.Team = u
			}
		case 7:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return msg, err
			}
			v, err := r.readVarint()
			if err != nil {
				return msg, err
			}
			msg.TimestampMs = v
		case 4, 6:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return msg, err
			}
			b, err := r.readBytes()
			if err != nil {
				return msg, err
			}
			if field == 4 {
				msg.Text = string(b)
			} else {
				msg.SquadID = string(b)
			}
		default:
			if err := r.skip(wire); err != nil {
				return msg, err
			}
		}
	}
	return msg, nil
}

// EncodeMarkerRequest encodes a MarkerRequest frame.
func EncodeMarkerRequest(req MarkerRequest) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, req.Action)
	payload = appendUint32Field(payload, 2, req.MarkerType)
	payload = appendUint32Field(payload, 3, req.Scope)
	payload = appendDoubleField(payload, 4, req.PosX)
	payload = appendDoubleField(payload, 5, req.PosY)
	payload = appendDoubleField(payload, 6, req.PosZ)
	payload = appendDoubleField(payload, 7, req.Yaw)
	payload = appendUint32Field(payload, 8, req.MarkerID)
	return frame(MessageMarkerRequest, payload)
}

// DecodeMarkerRequest decodes a MarkerRequest frame.
func DecodeMarkerRequest(data []byte) (MarkerRequest, error) {
	payload, err := unframe(data, MessageMarkerRequest)
	if err != nil {
		return MarkerRequest{}, err
	}
	var req MarkerRequest
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return req, err
		}
		switch field {
		case 1, 2, 3, 8:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return req, err
			}
			v, err := r.readVarint()
			if err != nil {
				return req, err
			}
			u := uint32(v)
			switch field {
			case 1:
				req.Action = u
			case 2:
				req.MarkerType = u
			case 3:
				req.Scope = u
			case 8:
				req.MarkerID = u
			}
		case 4, 5, 6, 7:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return req, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return req, err
			}
			f := math.Float64frombits(v)
			switch field {
			case 4:
				req.PosX = f
			case 5:
				req.PosY = f
			case 6:
				req.PosZ = f
			case 7:
				req.Yaw = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return req, err
			}
		}
	}
	return req, nil
}

func encodeMarker(m Marker) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, m.ID)
	payload = appendUint32Field(payload, 2, m.OwnerID)
	payload = appendUint32Field(payload, 3, m.Team)
	payload = appendStringField(payload, 4, m.SquadID)
	payload = appendUint32Field(payload, 5, m.Type)
	payload = appendUint32Field(payload, 6, m.Scope)
	payload = appendDoubleField(payload, 7, m.PosX)
	payload = appendDoubleField(payload, 8, m.PosY)
	payload = appendDoubleField(payload, 9, m.PosZ)
	payload = appendDoubleField(payload, 10, m.Yaw)
	payload = appendUint32Field(payload, 11, m.CreatedTick)
	payload = appendUint32Field(payload, 12, m.ExpireTick)
	payload = appendBoolField(payload, 13, m.Bonus)
	return payload
}

func decodeMarker(data []byte) (Marker, error) {
	var m Marker
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return m, err
		}
		switch field {
		case 1, 2, 3, 5, 6, 11, 12:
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
				m.ID = u
			case 2:
				m.OwnerID = u
			case 3:
				m.Team = u
			case 5:
				m.Type = u
			case 6:
				m.Scope = u
			case 11:
				m.CreatedTick = u
			case 12:
				m.ExpireTick = u
			}
		case 13:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return m, err
			}
			v, err := r.readVarint()
			if err != nil {
				return m, err
			}
			m.Bonus = v != 0
		case 4:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return m, err
			}
			b, err := r.readBytes()
			if err != nil {
				return m, err
			}
			m.SquadID = string(b)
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

// EncodeMarkerState encodes a MarkerState frame.
func EncodeMarkerState(s MarkerState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.Tick)
	for _, m := range s.Markers {
		payload = appendMessageField(payload, 2, encodeMarker(m))
	}
	return frame(MessageMarkerState, payload)
}

// DecodeMarkerState decodes a MarkerState frame.
func DecodeMarkerState(data []byte) (MarkerState, error) {
	payload, err := unframe(data, MessageMarkerState)
	if err != nil {
		return MarkerState{}, err
	}
	var s MarkerState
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
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Tick = uint32(v)
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			m, err := decodeMarker(b)
			if err != nil {
				return s, err
			}
			s.Markers = append(s.Markers, m)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}
