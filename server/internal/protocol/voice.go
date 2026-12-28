package protocol

import "fmt"

// VoiceChannel identifies which voice routing channel a frame belongs to.
type VoiceChannel uint8

const (
	VoiceChannelSpatial VoiceChannel = 0 // 25m proximity voice
	VoiceChannelSquad   VoiceChannel = 1 // whole-squad voice
)

// Voice frame types. Only Opus is defined today; new values are append-only.
const (
	VoiceFrameOpus uint8 = 0
)

// Voice payload limits. A WebTransport datagram is capped at 1024B; the voice
// header is 11 bytes, so payloads are limited to 1000B.
const (
	MaxVoicePayloadBytes = 1000
	VoiceHeaderBytes     = 11
)

// VoiceFrame is a small self-describing Opus voice frame.
//
// Wire layout (LSB-first bit packing, 88-bit header + raw payload):
//
//	type 8 | channel 2 | frameType 2 | seq 16 | timestamp 32
//	| speakerId 16 | payloadLength 10 | reserved 2 | payload bytes
//
// timestamp is the 48kHz sample position of the first sample in the frame;
// 20ms Opus frames advance it by 960. The same frame is carried as one
// WebTransport datagram or, as WS fallback, as one binary WebSocket message.
type VoiceFrame struct {
	Channel   VoiceChannel `json:"channel"`
	FrameType uint8        `json:"frameType"`
	Seq       uint16       `json:"seq"`
	Timestamp uint32       `json:"timestamp"`
	SpeakerID uint16       `json:"speakerId"`
	Payload   []byte       `json:"payload"`
}

// EncodeVoiceFrame encodes a voice frame including its leading type byte.
func EncodeVoiceFrame(f VoiceFrame) ([]byte, error) {
	if f.Channel != VoiceChannelSpatial && f.Channel != VoiceChannelSquad {
		return nil, fmt.Errorf("invalid voice channel %d", f.Channel)
	}
	if f.FrameType != VoiceFrameOpus {
		return nil, fmt.Errorf("unsupported voice frame type %d", f.FrameType)
	}
	if len(f.Payload) > MaxVoicePayloadBytes {
		return nil, fmt.Errorf("voice payload too large: %d > %d", len(f.Payload), MaxVoicePayloadBytes)
	}
	w := &bitWriter{}
	w.writeBits(uint64(MessageVoice), 8)
	w.writeBits(uint64(f.Channel), 2)
	w.writeBits(uint64(f.FrameType), 2)
	w.writeBits(uint64(f.Seq), 16)
	w.writeBits(uint64(f.Timestamp), 32)
	w.writeBits(uint64(f.SpeakerID), 16)
	w.writeBits(uint64(len(f.Payload)), 10)
	w.writeBits(0, 2) // reserved, keeps the payload byte-aligned
	for _, b := range f.Payload {
		w.writeBits(uint64(b), 8)
	}
	return w.bytes(), nil
}

// DecodeVoiceFrame decodes a voice frame (including the leading type byte).
// Trailing bytes and unsupported channels/frame types are rejected.
func DecodeVoiceFrame(data []byte) (VoiceFrame, error) {
	if len(data) == 0 || MessageType(data[0]) != MessageVoice {
		return VoiceFrame{}, fmt.Errorf("not a voice frame message")
	}
	if len(data) < VoiceHeaderBytes {
		return VoiceFrame{}, fmt.Errorf("voice frame too short: %d bytes", len(data))
	}
	r := &bitReader{data: data}
	if _, err := r.readBits(8); err != nil {
		return VoiceFrame{}, err
	}
	channel, err := r.readBits(2)
	if err != nil {
		return VoiceFrame{}, err
	}
	frameType, err := r.readBits(2)
	if err != nil {
		return VoiceFrame{}, err
	}
	seq, err := r.readBits(16)
	if err != nil {
		return VoiceFrame{}, err
	}
	ts, err := r.readBits(32)
	if err != nil {
		return VoiceFrame{}, err
	}
	speaker, err := r.readBits(16)
	if err != nil {
		return VoiceFrame{}, err
	}
	payloadLen, err := r.readBits(10)
	if err != nil {
		return VoiceFrame{}, err
	}
	reserved, err := r.readBits(2)
	if err != nil {
		return VoiceFrame{}, err
	}
	if channel != uint64(VoiceChannelSpatial) && channel != uint64(VoiceChannelSquad) {
		return VoiceFrame{}, fmt.Errorf("invalid voice channel %d", channel)
	}
	if frameType != uint64(VoiceFrameOpus) {
		return VoiceFrame{}, fmt.Errorf("unsupported voice frame type %d", frameType)
	}
	if reserved != 0 {
		return VoiceFrame{}, fmt.Errorf("voice reserved bits must be zero, got %d", reserved)
	}
	if payloadLen > MaxVoicePayloadBytes {
		return VoiceFrame{}, fmt.Errorf("voice payload too large: %d", payloadLen)
	}
	if len(data) != VoiceHeaderBytes+int(payloadLen) {
		return VoiceFrame{}, fmt.Errorf("voice frame length mismatch: got %d bytes, header says %d payload", len(data), payloadLen)
	}
	payload := make([]byte, payloadLen)
	for i := range payload {
		b, err := r.readBits(8)
		if err != nil {
			return VoiceFrame{}, err
		}
		payload[i] = byte(b)
	}
	return VoiceFrame{
		Channel:   VoiceChannel(channel),
		FrameType: uint8(frameType),
		Seq:       uint16(seq),
		Timestamp: uint32(ts),
		SpeakerID: uint16(speaker),
		Payload:   payload,
	}, nil
}
