package protocol

import "fmt"

// SnapshotAck is sent by the client after successfully decoding a snapshot
// (keyframe or delta). It confirms the client's new full-state baseline tick
// and can request a fresh keyframe (e.g. after losing a baseline).
//
// Wire layout (48 bits = 6 bytes, LSB-first):
//
//	type 8 | tick 32 | flags 8
type SnapshotAck struct {
	Tick  uint32 `json:"tick"`
	Flags uint8  `json:"flags"`
}

// SnapshotAckFlags bitmask values.
const (
	SnapshotAckFlagKeyframeRequest uint8 = 1 << 0
)

// EncodeSnapshotAck encodes a SnapshotAck frame (including its type byte).
func EncodeSnapshotAck(a SnapshotAck) []byte {
	w := &bitWriter{}
	w.writeBits(uint64(MessageSnapshotAck), 8)
	w.writeBits(uint64(a.Tick), 32)
	w.writeBits(uint64(a.Flags), 8)
	return w.bytes()
}

// DecodeSnapshotAck decodes and validates a SnapshotAck frame.
func DecodeSnapshotAck(data []byte) (SnapshotAck, error) {
	if len(data) == 0 || MessageType(data[0]) != MessageSnapshotAck {
		return SnapshotAck{}, fmt.Errorf("not a snapshot ack message")
	}
	r := &bitReader{data: data}
	if _, err := r.readBits(8); err != nil {
		return SnapshotAck{}, err
	}
	tickBits, err := r.readBits(32)
	if err != nil {
		return SnapshotAck{}, err
	}
	flagsBits, err := r.readBits(8)
	if err != nil {
		return SnapshotAck{}, err
	}
	if r.bitPos != len(data)*8 {
		return SnapshotAck{}, fmt.Errorf("trailing %d bits in snapshot ack", len(data)*8-r.bitPos)
	}
	return SnapshotAck{Tick: uint32(tickBits), Flags: uint8(flagsBits)}, nil
}

// SnapshotHeader decodes the common snapshot header (type, tick and baseline
// tick) without decoding entities. baselineTick == 0 indicates a keyframe.
func SnapshotHeader(data []byte) (tick uint32, baselineTick uint32, err error) {
	if len(data) == 0 || MessageType(data[0]) != MessageSnapshot {
		return 0, 0, fmt.Errorf("not a snapshot message")
	}
	r := &bitReader{data: data}
	if _, err := r.readBits(8); err != nil {
		return 0, 0, err
	}
	t, err := r.readBits(32)
	if err != nil {
		return 0, 0, err
	}
	b, err := r.readBits(32)
	if err != nil {
		return 0, 0, err
	}
	return uint32(t), uint32(b), nil
}
