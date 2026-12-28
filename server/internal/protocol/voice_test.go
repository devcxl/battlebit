package protocol

import (
	"bytes"
	"testing"
)

func TestVoiceFrameRoundTrip(t *testing.T) {
	frame := VoiceFrame{
		Channel:   VoiceChannelSquad,
		FrameType: VoiceFrameOpus,
		Seq:       1234,
		Timestamp: 96000,
		SpeakerID: 55,
		Payload:   []byte{0x01, 0x02, 0x03, 0xfe, 0xff},
	}
	wire, err := EncodeVoiceFrame(frame)
	if err != nil {
		t.Fatalf("encode: %v", err)
	}
	if len(wire) != VoiceHeaderBytes+len(frame.Payload) {
		t.Fatalf("wire length = %d, want %d", len(wire), VoiceHeaderBytes+len(frame.Payload))
	}
	if MessageType(wire[0]) != MessageVoice {
		t.Fatalf("message type = %d, want %d", wire[0], MessageVoice)
	}
	dec, err := DecodeVoiceFrame(wire)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if dec.Channel != frame.Channel || dec.FrameType != frame.FrameType ||
		dec.Seq != frame.Seq || dec.Timestamp != frame.Timestamp ||
		dec.SpeakerID != frame.SpeakerID || !bytes.Equal(dec.Payload, frame.Payload) {
		t.Fatalf("decoded = %+v, want %+v", dec, frame)
	}
}

func TestVoiceFrameRejectsInvalid(t *testing.T) {
	valid := VoiceFrame{Channel: VoiceChannelSpatial, FrameType: VoiceFrameOpus, Seq: 1, Timestamp: 960, SpeakerID: 2, Payload: []byte{1}}
	wire, err := EncodeVoiceFrame(valid)
	if err != nil {
		t.Fatalf("encode: %v", err)
	}

	if _, err := EncodeVoiceFrame(VoiceFrame{Channel: 2, FrameType: VoiceFrameOpus}); err == nil {
		t.Fatal("expected invalid channel error")
	}
	if _, err := EncodeVoiceFrame(VoiceFrame{Channel: VoiceChannelSpatial, FrameType: 1}); err == nil {
		t.Fatal("expected invalid frame type error")
	}
	if _, err := EncodeVoiceFrame(VoiceFrame{Channel: VoiceChannelSpatial, FrameType: VoiceFrameOpus, Payload: make([]byte, MaxVoicePayloadBytes+1)}); err == nil {
		t.Fatal("expected payload too large error")
	}
	if _, err := DecodeVoiceFrame(nil); err == nil {
		t.Fatal("expected empty frame error")
	}
	if _, err := DecodeVoiceFrame(wire[:len(wire)-1]); err == nil {
		t.Fatal("expected truncated payload error")
	}
	if _, err := DecodeVoiceFrame(append(append([]byte{}, wire...), 0)); err == nil {
		t.Fatal("expected trailing byte error")
	}
	badType := append([]byte{}, wire...)
	badType[0] = byte(MessageClientInput)
	if _, err := DecodeVoiceFrame(badType); err == nil {
		t.Fatal("expected wrong message type error")
	}
}
