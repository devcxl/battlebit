// Package protocol implements the shared BattleBit multiplayer wire protocol.
//
// Two encodings are defined:
//   - Bit-packed binary for high-frequency messages (client input, snapshots).
//   - Deterministic protobuf wire encoding for control/event messages
//     (handshake, handshake ack, error, event).
//
// Every message starts with a one-byte message type tag.
package protocol

import "fmt"

// ProtocolVersion is the only protocol version accepted by this build.
// Any incompatible schema change must bump this value. Within a version,
// schemas and field numbers may only grow (append-only).
const ProtocolVersion uint32 = 1

// MessageType identifies the wire payload following the leading type byte.
type MessageType uint8

const (
	MessageHandshake      MessageType = 1
	MessageHandshakeAck   MessageType = 2
	MessageError          MessageType = 3
	MessageEvent          MessageType = 4
	MessageClientInput    MessageType = 5
	MessageSnapshot       MessageType = 6
	MessageAuthorityState MessageType = 7
	MessageSnapshotAck    MessageType = 8
	MessageVoice          MessageType = 9
	// T14 append-only Conquest messages.
	MessageMatchState     MessageType = 10
	MessageRespawnRequest MessageType = 11
	// T21 append-only destruction keyframe message.
	MessageDestructionState MessageType = 12
	// T17 append-only class/loadout selection messages.
	MessageLoadoutRequest MessageType = 13
	MessageLoadoutState   MessageType = 14
	// T27 append-only squad state/request messages (after T17 numbering).
	MessageSquadState   MessageType = 15
	MessageSquadRequest MessageType = 16
	// T30 append-only vehicle state/command messages (17/18 after T17/T27).
	MessageVehiclesState  MessageType = 17
	MessageVehicleCommand MessageType = 18
	// T29 append-only social chat/marker messages (after T27 numbering).
	MessageChatSend      MessageType = 19
	MessageChatMessage   MessageType = 20
	MessageMarkerRequest MessageType = 21
	MessageMarkerState   MessageType = 22
	// T23 append-only engineer tool command/state messages (after T29).
	MessageToolCommand MessageType = 23
	MessageToolState   MessageType = 24
	// T20 append-only medical/downed request/state messages.
	MessageMedicalRequest MessageType = 25
	MessageMedicalState   MessageType = 26
	// T24 append-only placeables/fortifications state/command messages (after T20).
	MessagePlaceablesState   MessageType = 27
	MessagePlaceablesCommand MessageType = 28
	// T28 append-only squad spawn beacon request/state messages (after T24).
	MessageBeaconRequest MessageType = 29
	MessageBeaconState   MessageType = 30
	// T25 append-only assault/support special equipment state/command messages (after T28).
	MessageSpecialState   MessageType = 31
	MessageSpecialCommand MessageType = 32
	// T26 append-only recon (Air Drone) state/command messages (after T25).
	MessageReconState   MessageType = 33
	MessageReconCommand MessageType = 34
)

// ErrorCode is a stable, recognizable handshake/control rejection reason.
type ErrorCode uint32

const (
	ErrorOK                      ErrorCode = 0
	ErrorProtocolVersionMismatch ErrorCode = 1
	ErrorAuthenticationFailed    ErrorCode = 2
	ErrorRateLimited             ErrorCode = 3
	ErrorMessageTooLarge         ErrorCode = 4
	ErrorIdleTimeout             ErrorCode = 5
	ErrorInvalidMessage          ErrorCode = 6
	ErrorServerFull              ErrorCode = 7
	ErrorRoomNotFound            ErrorCode = 8
	ErrorInvalidLoadout          ErrorCode = 9
	ErrorTooManySessions         ErrorCode = 10
)

// ProtocolError is returned when handshake or codec validation fails.
type ProtocolError struct {
	Code    ErrorCode
	Message string
}

func (e *ProtocolError) Error() string {
	return fmt.Sprintf("protocol error %d: %s", e.Code, e.Message)
}

// MessageTypeOf returns the leading message type tag, or 0 if data is empty.
func MessageTypeOf(data []byte) MessageType {
	if len(data) == 0 {
		return 0
	}
	return MessageType(data[0])
}
