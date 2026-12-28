package protocol

import (
	"fmt"
	"math"
)

// Handshake is the first frame sent by a client after connecting.
// Field structure (protobuf):
//
//	1 version uint32
//	2 access_token string (EdDSA JWT, verification is a placeholder here)
//	3 client_version string
//	4 capabilities uint64 (bitmask, reserved)
//	5 nonce uint64 (reserved)
//	6 room_id string (optional requested official room; empty = any available)
//	7..11 appended T17 loadout selection: class_id, primary, secondary,
//	      gadget, armor (empty fields use class defaults; all empty = legacy join)
//	12 appended T18 attachment selection string "primary=id,primary=id2,secondary=id"
type Handshake struct {
	Version       uint32 `json:"version"`
	AccessToken   string `json:"accessToken"`
	ClientVersion string `json:"clientVersion"`
	Capabilities  uint64 `json:"capabilities"`
	Nonce         uint64 `json:"nonce"`
	RoomID        string `json:"roomId"`
	ClassID       string `json:"classId"`
	Primary       string `json:"primary"`
	Secondary     string `json:"secondary"`
	Gadget        string `json:"gadget"`
	Armor         string `json:"armor"`
	Attachments   string `json:"attachments"`
}

// HandshakeAck rejects or accepts a handshake.
//
//	1 accepted bool
//	2 error_code uint32 (ErrorCode)
//	3 protocol_version uint32 (server's version)
//	4 message string
//	5 server_time_ms uint64
//	6 room_id string (assigned room when accepted, empty while queued)
//	7 queued bool (accepted but waiting for a slot)
//	8 queue_position uint32 (1-based position while queued)
//	9 map_id string (authoritative room map id; append-only, empty when rejected)
type HandshakeAck struct {
	Accepted        bool      `json:"accepted"`
	ErrorCode       ErrorCode `json:"errorCode"`
	ProtocolVersion uint32    `json:"protocolVersion"`
	Message         string    `json:"message"`
	ServerTimeMs    uint64    `json:"serverTimeMs"`
	RoomID          string    `json:"roomId"`
	Queued          bool      `json:"queued"`
	QueuePosition   uint32    `json:"queuePosition"`
	MapID           string    `json:"mapId"`
}

// ErrorMessage is a generic control/stream error.
//
//	1 code uint32
//	2 message string
type ErrorMessage struct {
	Code    ErrorCode `json:"code"`
	Message string    `json:"message"`
}

// EventKind enumerates reliable game events carried in Event messages.
type EventKind uint32

const (
	EventPlayerJoined    EventKind = 1
	EventPlayerLeft      EventKind = 2
	EventPlayerDied      EventKind = 3
	EventPlayerSpawned   EventKind = 4
	EventShotFired       EventKind = 5
	EventReloadStarted   EventKind = 6
	EventWeaponSwitched  EventKind = 7
	EventGrenadeThrown   EventKind = 8
	EventPartDestroyed   EventKind = 9
	EventCaptureProgress EventKind = 10
	EventChat            EventKind = 11
	EventKillFeed        EventKind = 12
	EventRoomAssigned    EventKind = 13
	// T13 combat events (append-only numbering).
	EventCombatDamage   EventKind = 14
	EventBulletImpact   EventKind = 15
	EventReloadFinished EventKind = 16
	// T14 Conquest events (append-only numbering).
	EventMatchEnded    EventKind = 17
	EventRespawnDenied EventKind = 18
	// T21 destruction events (append-only numbering). EventPartDestroyed (9)
	// is reused for part destruction.
	EventPartDamaged        EventKind = 19
	EventStructureCollapsed EventKind = 20
	// T17 append-only class/loadout changed event (actorId=player, text=classId,
	// param1=primary numeric weapon id, param2=secondary numeric weapon id,
	// value=current armor points).
	EventPlayerLoadoutChanged EventKind = 21
	// T27 squad events (append-only numbering, after T17).
	EventSquadJoined        EventKind = 22
	EventSquadLeft          EventKind = 23
	EventSquadLeaderChanged EventKind = 24
	EventSquadRequestDenied EventKind = 25
	// T30 vehicle events (append-only numbering after T17/T27).
	EventVehicleEntered     EventKind = 26
	EventVehicleExited      EventKind = 27
	EventVehicleSeatChanged EventKind = 28
	EventVehicleDamaged     EventKind = 29
	EventVehicleDestroyed   EventKind = 30
	EventVehicleDenied      EventKind = 31
	EventVehicleSpawned     EventKind = 32
	// T29 social events (targeted to the requesting player, append-only).
	EventChatRejected   EventKind = 33
	EventMarkerRejected EventKind = 34
	// T23 engineer toolchain events (append-only numbering after T29).
	EventRPGExploded        EventKind = 35
	EventAmmoVariantChanged EventKind = 36
	EventRepairState        EventKind = 37
	EventToolDenied         EventKind = 38
	// T32 append-only helicopter M134 events (after T23 numbering).
	EventVehicleGunFired          EventKind = 39
	EventVehicleGunReloadStarted  EventKind = 40
	EventVehicleGunReloadFinished EventKind = 41
	// T20 medical/downed events (append-only numbering after T32).
	EventPlayerDowned    EventKind = 42
	EventPlayerRevived   EventKind = 43
	EventBandageUsed     EventKind = 44
	EventDragChanged     EventKind = 45
	EventMedicalHeal     EventKind = 46
	EventMedicKitPlaced  EventKind = 47
	EventMedicKitRemoved EventKind = 48
	EventMedicalDenied   EventKind = 49
	// T24 placeables/fortifications events (append-only numbering after T20).
	EventPlaceablePlaced          EventKind = 50
	EventPlaceableDetonated       EventKind = 51
	EventPlaceableTriggered       EventKind = 52
	EventPlaceableDestroyed       EventKind = 53
	EventPlaceableDamaged         EventKind = 54
	EventPlaceableRepairStarted   EventKind = 55
	EventPlaceableRepairProgress  EventKind = 56
	EventPlaceableRepairCompleted EventKind = 57
	EventPlaceableCleared         EventKind = 58
	EventPlaceableDenied          EventKind = 59
	// T28 append-only squad spawn beacon events (after T24).
	EventBeaconPlaced    EventKind = 60
	EventBeaconDamaged   EventKind = 61
	EventBeaconDestroyed EventKind = 62
	EventBeaconRemoved   EventKind = 63
	EventBeaconDenied    EventKind = 64
	// T25 assault/support special equipment events (append-only numbering after T28).
	EventShieldState       EventKind = 65
	EventShieldBlocked     EventKind = 66
	EventMeleeSwing        EventKind = 67
	EventMeleeHit          EventKind = 68
	EventGrappleFired      EventKind = 69
	EventGrappleReleased   EventKind = 70
	EventAmmoKitPlaced     EventKind = 71
	EventAmmoKitResupplied EventKind = 72
	EventAmmoKitRemoved    EventKind = 73
	EventSpecialDenied     EventKind = 74
	// T31 append-only APC 25mm shell explosion event (after T28/T25 numbering).
	// actor=gunner, target=vehicle, text=slot, param1=seat, value=blast radius,
	// pos=impact point.
	EventVehicleShellExploded EventKind = 75
	// T26 recon Air Drone events (append-only numbering after T31).
	EventDroneDeployed  EventKind = 76
	EventDroneDetected  EventKind = 77
	EventDroneDetonated EventKind = 78
	EventDroneRemoved   EventKind = 79
	EventDroneDenied    EventKind = 80
)

// Event is a reliable event/control message.
//
//	1 kind uint32
//	2 tick uint32
//	3 actor_id uint32
//	4 target_id uint32
//	5 text string
//	6 param1 uint32
//	7 param2 uint32
//	8 value double
type Event struct {
	Kind     EventKind `json:"kind"`
	Tick     uint32    `json:"tick"`
	ActorID  uint32    `json:"actorId"`
	TargetID uint32    `json:"targetId"`
	Text     string    `json:"text"`
	Param1   uint32    `json:"param1"`
	Param2   uint32    `json:"param2"`
	Value    float64   `json:"value"`
	// T13 append-only positional fields (protobuf fields 9..14) used by
	// ShotFired/BulletImpact for visual echo (muzzle origin/direction/impact).
	PosX float64 `json:"posX"`
	PosY float64 `json:"posY"`
	PosZ float64 `json:"posZ"`
	DirX float64 `json:"dirX"`
	DirY float64 `json:"dirY"`
	DirZ float64 `json:"dirZ"`
}

// EncodeHandshake encodes a handshake frame (type byte + protobuf payload).
func EncodeHandshake(h Handshake) []byte {
	payload := []byte{}
	payload = appendUint32Field(payload, 1, h.Version)
	payload = appendStringField(payload, 2, h.AccessToken)
	payload = appendStringField(payload, 3, h.ClientVersion)
	payload = appendUint64Field(payload, 4, h.Capabilities)
	payload = appendUint64Field(payload, 5, h.Nonce)
	payload = appendStringField(payload, 6, h.RoomID)
	payload = appendStringField(payload, 7, h.ClassID)
	payload = appendStringField(payload, 8, h.Primary)
	payload = appendStringField(payload, 9, h.Secondary)
	payload = appendStringField(payload, 10, h.Gadget)
	payload = appendStringField(payload, 11, h.Armor)
	payload = appendStringField(payload, 12, h.Attachments)
	return frame(MessageHandshake, payload)
}

func DecodeHandshake(data []byte) (Handshake, error) {
	payload, err := unframe(data, MessageHandshake)
	if err != nil {
		return Handshake{}, err
	}
	var h Handshake
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return h, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return h, err
			}
			v, err := r.readVarint()
			if err != nil {
				return h, err
			}
			h.Version = uint32(v)
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return h, err
			}
			b, err := r.readBytes()
			if err != nil {
				return h, err
			}
			h.AccessToken = string(b)
		case 3:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return h, err
			}
			b, err := r.readBytes()
			if err != nil {
				return h, err
			}
			h.ClientVersion = string(b)
		case 4:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return h, err
			}
			v, err := r.readVarint()
			if err != nil {
				return h, err
			}
			h.Capabilities = v
		case 5:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return h, err
			}
			v, err := r.readVarint()
			if err != nil {
				return h, err
			}
			h.Nonce = v
		case 6, 7, 8, 9, 10, 11, 12:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return h, err
			}
			b, err := r.readBytes()
			if err != nil {
				return h, err
			}
			switch field {
			case 6:
				h.RoomID = string(b)
			case 7:
				h.ClassID = string(b)
			case 8:
				h.Primary = string(b)
			case 9:
				h.Secondary = string(b)
			case 10:
				h.Gadget = string(b)
			case 11:
				h.Armor = string(b)
			case 12:
				h.Attachments = string(b)
			}
		default:
			if err := r.skip(wire); err != nil {
				return h, err
			}
		}
	}
	return h, nil
}

// EncodeHandshakeAck encodes a handshake ack frame.
func EncodeHandshakeAck(a HandshakeAck) []byte {
	payload := []byte{}
	payload = appendBoolField(payload, 1, a.Accepted)
	payload = appendUint32Field(payload, 2, uint32(a.ErrorCode))
	payload = appendUint32Field(payload, 3, a.ProtocolVersion)
	payload = appendStringField(payload, 4, a.Message)
	payload = appendUint64Field(payload, 5, a.ServerTimeMs)
	payload = appendStringField(payload, 6, a.RoomID)
	payload = appendBoolField(payload, 7, a.Queued)
	payload = appendUint32Field(payload, 8, a.QueuePosition)
	payload = appendStringField(payload, 9, a.MapID)
	return frame(MessageHandshakeAck, payload)
}

func DecodeHandshakeAck(data []byte) (HandshakeAck, error) {
	payload, err := unframe(data, MessageHandshakeAck)
	if err != nil {
		return HandshakeAck{}, err
	}
	var a HandshakeAck
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return a, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return a, err
			}
			v, err := r.readVarint()
			if err != nil {
				return a, err
			}
			a.Accepted = v != 0
		case 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return a, err
			}
			v, err := r.readVarint()
			if err != nil {
				return a, err
			}
			a.ErrorCode = ErrorCode(v)
		case 3:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return a, err
			}
			v, err := r.readVarint()
			if err != nil {
				return a, err
			}
			a.ProtocolVersion = uint32(v)
		case 4:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return a, err
			}
			b, err := r.readBytes()
			if err != nil {
				return a, err
			}
			a.Message = string(b)
		case 5:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return a, err
			}
			v, err := r.readVarint()
			if err != nil {
				return a, err
			}
			a.ServerTimeMs = v
		case 6:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return a, err
			}
			b, err := r.readBytes()
			if err != nil {
				return a, err
			}
			a.RoomID = string(b)
		case 7:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return a, err
			}
			v, err := r.readVarint()
			if err != nil {
				return a, err
			}
			a.Queued = v != 0
		case 8:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return a, err
			}
			v, err := r.readVarint()
			if err != nil {
				return a, err
			}
			a.QueuePosition = uint32(v)
		case 9:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return a, err
			}
			b, err := r.readBytes()
			if err != nil {
				return a, err
			}
			a.MapID = string(b)
		default:
			if err := r.skip(wire); err != nil {
				return a, err
			}
		}
	}
	return a, nil
}

// EncodeErrorMessage encodes a control error frame.
func EncodeErrorMessage(e ErrorMessage) []byte {
	payload := []byte{}
	payload = appendUint32Field(payload, 1, uint32(e.Code))
	payload = appendStringField(payload, 2, e.Message)
	return frame(MessageError, payload)
}

func DecodeErrorMessage(data []byte) (ErrorMessage, error) {
	payload, err := unframe(data, MessageError)
	if err != nil {
		return ErrorMessage{}, err
	}
	var e ErrorMessage
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return e, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return e, err
			}
			v, err := r.readVarint()
			if err != nil {
				return e, err
			}
			e.Code = ErrorCode(v)
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return e, err
			}
			b, err := r.readBytes()
			if err != nil {
				return e, err
			}
			e.Message = string(b)
		default:
			if err := r.skip(wire); err != nil {
				return e, err
			}
		}
	}
	return e, nil
}

// EncodeEvent encodes an event frame.
func EncodeEvent(ev Event) []byte {
	payload := []byte{}
	payload = appendUint32Field(payload, 1, uint32(ev.Kind))
	payload = appendUint32Field(payload, 2, ev.Tick)
	payload = appendUint32Field(payload, 3, ev.ActorID)
	payload = appendUint32Field(payload, 4, ev.TargetID)
	payload = appendStringField(payload, 5, ev.Text)
	payload = appendUint32Field(payload, 6, ev.Param1)
	payload = appendUint32Field(payload, 7, ev.Param2)
	payload = appendDoubleField(payload, 8, ev.Value)
	payload = appendDoubleField(payload, 9, ev.PosX)
	payload = appendDoubleField(payload, 10, ev.PosY)
	payload = appendDoubleField(payload, 11, ev.PosZ)
	payload = appendDoubleField(payload, 12, ev.DirX)
	payload = appendDoubleField(payload, 13, ev.DirY)
	payload = appendDoubleField(payload, 14, ev.DirZ)
	return frame(MessageEvent, payload)
}

func DecodeEvent(data []byte) (Event, error) {
	payload, err := unframe(data, MessageEvent)
	if err != nil {
		return Event{}, err
	}
	var ev Event
	r := &protoReader{data: payload}
	for r.pos < len(r.data) {
		field, wire, err := r.readTag()
		if err != nil {
			return ev, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return ev, err
			}
			v, err := r.readVarint()
			if err != nil {
				return ev, err
			}
			ev.Kind = EventKind(v)
		case 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return ev, err
			}
			v, err := r.readVarint()
			if err != nil {
				return ev, err
			}
			ev.Tick = uint32(v)
		case 3:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return ev, err
			}
			v, err := r.readVarint()
			if err != nil {
				return ev, err
			}
			ev.ActorID = uint32(v)
		case 4:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return ev, err
			}
			v, err := r.readVarint()
			if err != nil {
				return ev, err
			}
			ev.TargetID = uint32(v)
		case 5:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return ev, err
			}
			b, err := r.readBytes()
			if err != nil {
				return ev, err
			}
			ev.Text = string(b)
		case 6:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return ev, err
			}
			v, err := r.readVarint()
			if err != nil {
				return ev, err
			}
			ev.Param1 = uint32(v)
		case 7:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return ev, err
			}
			v, err := r.readVarint()
			if err != nil {
				return ev, err
			}
			ev.Param2 = uint32(v)
		case 8:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return ev, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return ev, err
			}
			ev.Value = math.Float64frombits(v)
		case 9, 10, 11, 12, 13, 14:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return ev, err
			}
			v, err := r.readFixed64()
			if err != nil {
				return ev, err
			}
			f := math.Float64frombits(v)
			switch field {
			case 9:
				ev.PosX = f
			case 10:
				ev.PosY = f
			case 11:
				ev.PosZ = f
			case 12:
				ev.DirX = f
			case 13:
				ev.DirY = f
			case 14:
				ev.DirZ = f
			}
		default:
			if err := r.skip(wire); err != nil {
				return ev, err
			}
		}
	}
	return ev, nil
}

// NegotiateHandshake enforces strict protocol version equality and checks the
// placeholder authentication fields. It always returns the ack frame to send
// back; when rejected it also returns a *ProtocolError with the same code.
func NegotiateHandshake(req Handshake, serverTimeMs uint64) (HandshakeAck, error) {
	if req.Version != ProtocolVersion {
		ack := HandshakeAck{
			Accepted:        false,
			ErrorCode:       ErrorProtocolVersionMismatch,
			ProtocolVersion: ProtocolVersion,
			Message:         fmt.Sprintf("protocol version mismatch: client=%d server=%d", req.Version, ProtocolVersion),
			ServerTimeMs:    serverTimeMs,
		}
		return ack, &ProtocolError{Code: ack.ErrorCode, Message: ack.Message}
	}
	if req.AccessToken == "" {
		ack := HandshakeAck{
			Accepted:        false,
			ErrorCode:       ErrorAuthenticationFailed,
			ProtocolVersion: ProtocolVersion,
			Message:         "access token required",
			ServerTimeMs:    serverTimeMs,
		}
		return ack, &ProtocolError{Code: ack.ErrorCode, Message: ack.Message}
	}
	ack := HandshakeAck{
		Accepted:        true,
		ErrorCode:       ErrorOK,
		ProtocolVersion: ProtocolVersion,
		Message:         "ok",
		ServerTimeMs:    serverTimeMs,
	}
	return ack, nil
}

func frame(msgType MessageType, payload []byte) []byte {
	out := make([]byte, 0, 1+len(payload))
	out = append(out, byte(msgType))
	return append(out, payload...)
}

func unframe(data []byte, want MessageType) ([]byte, error) {
	if len(data) == 0 {
		return nil, fmt.Errorf("empty protocol frame")
	}
	if MessageType(data[0]) != want {
		return nil, fmt.Errorf("unexpected message type %d, want %d", data[0], want)
	}
	return data[1:], nil
}
