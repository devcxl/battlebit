package protocol

import (
	"math"
)

// Match status values carried in MatchState.Status.
const (
	MatchStatusRunning  uint32 = 1
	MatchStatusFinished uint32 = 2
)

// Spawn kind values carried in MatchState.Spawns.
const (
	SpawnKindBase         uint32 = 0
	SpawnKindControlPoint uint32 = 1
	// T20 appended spawn kinds.
	SpawnKindSquadMember uint32 = 2
	SpawnKindBeacon      uint32 = 3
	SpawnKindVehicle     uint32 = 4
)

// CapturePointState is the replicated state of one Conquest control point.
//
// Protobuf fields:
//
//	1 id string
//	2 owner uint32 (0 neutral, 1 blue, 2 red)
//	3 progress double (0..1 capture progress of progress_team)
//	4 progress_team uint32 (0 none, 1 blue, 2 red)
//	5 spawn_locked bool
//	6 pos_x double
//	7 pos_y double
//	8 pos_z double
//	9 radius double
//	10 name string
type CapturePointState struct {
	ID           string  `json:"id"`
	Owner        uint32  `json:"owner"`
	Progress     float64 `json:"progress"`
	ProgressTeam uint32  `json:"progressTeam"`
	SpawnLocked  bool    `json:"spawnLocked"`
	PosX         float64 `json:"posX"`
	PosY         float64 `json:"posY"`
	PosZ         float64 `json:"posZ"`
	Radius       float64 `json:"radius"`
	Name         string  `json:"name"`
}

// SpawnOption describes a selectable respawn point for the receiving player.
//
// Protobuf fields:
//
//	1 id string
//	2 kind uint32 (0 base, 1 control point)
//	3 available bool
//	4 locked bool
//	5 reason string (T20: unavailable/locked reason)
//	6 name string (T20: display label/hint)
type SpawnOption struct {
	ID        string `json:"id"`
	Kind      uint32 `json:"kind"`
	Available bool   `json:"available"`
	Locked    bool   `json:"locked"`
	Reason    string `json:"reason,omitempty"`
	Name      string `json:"name,omitempty"`
}

// MatchState is the authoritative Conquest state sent to each player (match
// common state plus that player's respawn state/spawn choices). It is
// append-only within protocol version 1.
//
// Protobuf fields:
//
//	1 status uint32 (1 running, 2 finished)
//	2 blue_tickets double
//	3 red_tickets double
//	4 time_remaining_ms uint32
//	5 elapsed_ms uint32
//	6 duration_ms uint32
//	7 winner uint32 (0 draw)
//	8 reason string
//	9 points repeated CapturePointState
//	10 spawns repeated SpawnOption
//	11 dead bool
//	12 respawn_remaining_ms uint32
//	13 can_respawn bool
//	14 team uint32
//	15 tick uint32
type MatchState struct {
	Status             uint32              `json:"status"`
	BlueTickets        float64             `json:"blueTickets"`
	RedTickets         float64             `json:"redTickets"`
	TimeRemainingMs    uint32              `json:"timeRemainingMs"`
	ElapsedMs          uint32              `json:"elapsedMs"`
	DurationMs         uint32              `json:"durationMs"`
	Winner             uint32              `json:"winner"`
	Reason             string              `json:"reason"`
	Points             []CapturePointState `json:"points"`
	Spawns             []SpawnOption       `json:"spawns"`
	Dead               bool                `json:"dead"`
	RespawnRemainingMs uint32              `json:"respawnRemainingMs"`
	CanRespawn         bool                `json:"canRespawn"`
	Team               uint32              `json:"team"`
	Tick               uint32              `json:"tick"`
	// T20 appended medical/downed state.
	Downed           bool   `json:"downed,omitempty"`
	BleedRemainingMs uint32 `json:"bleedRemainingMs,omitempty"`
}

// RespawnRequest asks the server to respawn the sender at spawnId.
//
// Protobuf fields:
//
//	1 spawn_id string
type RespawnRequest struct {
	SpawnID string `json:"spawnId"`
}

func appendMessageField(buf []byte, field int, payload []byte) []byte {
	if len(payload) == 0 {
		return buf
	}
	buf = appendTag(buf, field, wireBytes)
	buf = appendVarint(buf, uint64(len(payload)))
	return append(buf, payload...)
}

func encodeCapturePointState(p CapturePointState) []byte {
	var payload []byte
	payload = appendStringField(payload, 1, p.ID)
	payload = appendUint32Field(payload, 2, p.Owner)
	payload = appendDoubleField(payload, 3, p.Progress)
	payload = appendUint32Field(payload, 4, p.ProgressTeam)
	payload = appendBoolField(payload, 5, p.SpawnLocked)
	payload = appendDoubleField(payload, 6, p.PosX)
	payload = appendDoubleField(payload, 7, p.PosY)
	payload = appendDoubleField(payload, 8, p.PosZ)
	payload = appendDoubleField(payload, 9, p.Radius)
	payload = appendStringField(payload, 10, p.Name)
	return payload
}

func decodeCapturePointState(data []byte) (CapturePointState, error) {
	var p CapturePointState
	r := &protoReader{data: data}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return p, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return p, err
			}
			b, err := r.readBytes()
			if err != nil {
				return p, err
			}
			p.ID = string(b)
		case 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return p, err
			}
			v, err := r.readVarint()
			if err != nil {
				return p, err
			}
			p.Owner = uint32(v)
		case 3:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return p, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return p, err
			}
			p.Progress = math.Float64frombits(v)
		case 4:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return p, err
			}
			v, err := r.readVarint()
			if err != nil {
				return p, err
			}
			p.ProgressTeam = uint32(v)
		case 5:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return p, err
			}
			v, err := r.readVarint()
			if err != nil {
				return p, err
			}
			p.SpawnLocked = v != 0
		case 6, 7, 8, 9:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return p, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return p, err
			}
			f := math.Float64frombits(v)
			switch field {
			case 6:
				p.PosX = f
			case 7:
				p.PosY = f
			case 8:
				p.PosZ = f
			case 9:
				p.Radius = f
			}
		case 10:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return p, err
			}
			b, err := r.readBytes()
			if err != nil {
				return p, err
			}
			p.Name = string(b)
		default:
			if err := r.skip(wire); err != nil {
				return p, err
			}
		}
	}
	return p, nil
}

func encodeSpawnOption(s SpawnOption) []byte {
	var payload []byte
	payload = appendStringField(payload, 1, s.ID)
	payload = appendUint32Field(payload, 2, s.Kind)
	payload = appendBoolField(payload, 3, s.Available)
	payload = appendBoolField(payload, 4, s.Locked)
	payload = appendStringField(payload, 5, s.Reason)
	payload = appendStringField(payload, 6, s.Name)
	return payload
}

func decodeSpawnOption(data []byte) (SpawnOption, error) {
	var s SpawnOption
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
		case 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Kind = uint32(v)
		case 3:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Available = v != 0
		case 4:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Locked = v != 0
		case 5, 6:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			if field == 5 {
				s.Reason = string(b)
			} else {
				s.Name = string(b)
			}
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

// EncodeMatchState encodes a MatchState frame (including its type byte).
func EncodeMatchState(s MatchState) []byte {
	var payload []byte
	payload = appendUint32Field(payload, 1, s.Status)
	payload = appendDoubleField(payload, 2, s.BlueTickets)
	payload = appendDoubleField(payload, 3, s.RedTickets)
	payload = appendUint32Field(payload, 4, s.TimeRemainingMs)
	payload = appendUint32Field(payload, 5, s.ElapsedMs)
	payload = appendUint32Field(payload, 6, s.DurationMs)
	payload = appendUint32Field(payload, 7, s.Winner)
	payload = appendStringField(payload, 8, s.Reason)
	for _, p := range s.Points {
		payload = appendMessageField(payload, 9, encodeCapturePointState(p))
	}
	for _, sp := range s.Spawns {
		payload = appendMessageField(payload, 10, encodeSpawnOption(sp))
	}
	payload = appendBoolField(payload, 11, s.Dead)
	payload = appendUint32Field(payload, 12, s.RespawnRemainingMs)
	payload = appendBoolField(payload, 13, s.CanRespawn)
	payload = appendUint32Field(payload, 14, s.Team)
	payload = appendUint32Field(payload, 15, s.Tick)
	payload = appendBoolField(payload, 16, s.Downed)
	payload = appendUint32Field(payload, 17, s.BleedRemainingMs)
	return frame(MessageMatchState, payload)
}

// DecodeMatchState decodes a MatchState frame (including its type byte).
func DecodeMatchState(data []byte) (MatchState, error) {
	payload, err := unframe(data, MessageMatchState)
	if err != nil {
		return MatchState{}, err
	}
	var s MatchState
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
			s.Status = uint32(v)
		case 2, 3:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return s, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return s, err
			}
			f := math.Float64frombits(v)
			if field == 2 {
				s.BlueTickets = f
			} else {
				s.RedTickets = f
			}
		case 4, 5, 6, 7, 12, 14, 15:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			u := uint32(v)
			switch field {
			case 4:
				s.TimeRemainingMs = u
			case 5:
				s.ElapsedMs = u
			case 6:
				s.DurationMs = u
			case 7:
				s.Winner = u
			case 12:
				s.RespawnRemainingMs = u
			case 14:
				s.Team = u
			case 15:
				s.Tick = u
			}
		case 8:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			s.Reason = string(b)
		case 9:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			p, err := decodeCapturePointState(b)
			if err != nil {
				return s, err
			}
			s.Points = append(s.Points, p)
		case 10:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return s, err
			}
			b, err := r.readBytes()
			if err != nil {
				return s, err
			}
			sp, err := decodeSpawnOption(b)
			if err != nil {
				return s, err
			}
			s.Spawns = append(s.Spawns, sp)
		case 11:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Dead = v != 0
		case 13:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.CanRespawn = v != 0
		case 16:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.Downed = v != 0
		case 17:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return s, err
			}
			v, err := r.readVarint()
			if err != nil {
				return s, err
			}
			s.BleedRemainingMs = uint32(v)
		default:
			if err := r.skip(wire); err != nil {
				return s, err
			}
		}
	}
	return s, nil
}

// EncodeRespawnRequest encodes a RespawnRequest frame (including type byte).
func EncodeRespawnRequest(req RespawnRequest) []byte {
	var payload []byte
	payload = appendStringField(payload, 1, req.SpawnID)
	return frame(MessageRespawnRequest, payload)
}

// DecodeRespawnRequest decodes a RespawnRequest frame (including type byte).
func DecodeRespawnRequest(data []byte) (RespawnRequest, error) {
	payload, err := unframe(data, MessageRespawnRequest)
	if err != nil {
		return RespawnRequest{}, err
	}
	var req RespawnRequest
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return req, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return req, err
			}
			b, err := r.readBytes()
			if err != nil {
				return req, err
			}
			req.SpawnID = string(b)
		default:
			if err := r.skip(wire); err != nil {
				return req, err
			}
		}
	}
	return req, nil
}
