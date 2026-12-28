package game

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
)

var (
	errMessageTooLarge = errors.New("message too large")
	errInvalidMessage  = errors.New("invalid message")
	errVoiceCongested  = errors.New("voice congestion: game state has priority")
)

// inbound is a single message delivered by a transport to a session.
// data is the raw protocol frame (including its leading type byte).
type inbound struct {
	data     []byte
	datagram bool
	err      error
}

// transport abstracts the two game session transports (WebTransport and the
// WebSocket fallback) for the shared session logic.
type transport interface {
	// Name identifies the transport for logs/stats.
	Name() string
	// SupportsDatagrams reports whether datagram semantics are native.
	SupportsDatagrams() bool
	// SendReliable sends a reliable ordered protocol frame.
	SendReliable(ctx context.Context, frame []byte) error
	// SendDatagram sends a best-effort frame. On WebSocket it is sent as a
	// binary message (reliable ordered) to preserve the same protocol frames.
	SendDatagram(ctx context.Context, frame []byte) error
	// Incoming delivers reliable frames, datagrams and read errors.
	Incoming() <-chan inbound
	// Start begins the transport read pumps.
	Start()
	// Close releases transport resources and waits for read pumps to exit.
	Close() error
}

// Reliable stream framing (WebTransport bidirectional stream only):
// 4-byte big-endian length prefix followed by the protocol frame bytes.
// A length of 0 is reserved for heartbeats.
const reliableHeaderSize = 4

func appendReliableFrame(dst, frame []byte) []byte {
	dst = binary.BigEndian.AppendUint32(dst, uint32(len(frame)))
	return append(dst, frame...)
}

func readReliableFrame(r io.Reader, maxSize int) ([]byte, error) {
	var hdr [reliableHeaderSize]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil {
		return nil, err
	}
	n := int(binary.BigEndian.Uint32(hdr[:]))
	if n < 0 || n > maxSize {
		return nil, fmt.Errorf("%w: reliable frame length %d exceeds max %d", errMessageTooLarge, n, maxSize)
	}
	frame := make([]byte, n)
	if _, err := io.ReadFull(r, frame); err != nil {
		return nil, err
	}
	return frame, nil
}
