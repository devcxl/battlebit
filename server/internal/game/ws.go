package game

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// wsTransport adapts a WebSocket connection to the session transport
// interface. WebSocket is the reliable fallback: every protocol frame is one
// binary WebSocket message, including inputs/snapshots that would use
// datagrams on WebTransport.
type wsTransport struct {
	conn   *websocket.Conn
	limits Limits

	incoming chan inbound
	ctx      context.Context
	cancel   context.CancelFunc
	writeMu  sync.Mutex
	wg       sync.WaitGroup

	closeOnce sync.Once
}

func newWSTransport(parent context.Context, conn *websocket.Conn, limits Limits) *wsTransport {
	ctx, cancel := context.WithCancel(parent)
	return &wsTransport{
		conn:     conn,
		limits:   limits,
		incoming: make(chan inbound, 64),
		ctx:      ctx,
		cancel:   cancel,
	}
}

func (t *wsTransport) Name() string             { return "websocket" }
func (t *wsTransport) SupportsDatagrams() bool  { return false }
func (t *wsTransport) Incoming() <-chan inbound { return t.incoming }

func (t *wsTransport) Start() {
	t.wg.Add(1)
	go t.readLoop()
}

func (t *wsTransport) deliver(in inbound) bool {
	select {
	case t.incoming <- in:
		return true
	case <-t.ctx.Done():
		return false
	}
}

func (t *wsTransport) readLoop() {
	defer t.wg.Done()
	for {
		typ, data, err := t.conn.Read(t.ctx)
		if err != nil {
			if t.ctx.Err() == nil {
				if errors.Is(err, websocket.ErrMessageTooBig) {
					t.deliver(inbound{err: fmt.Errorf("%w: %v", errMessageTooLarge, err)})
				} else {
					t.deliver(inbound{err: err})
				}
			}
			return
		}
		if typ != websocket.MessageBinary {
			t.deliver(inbound{err: fmt.Errorf("%w: text frames are not supported", errInvalidMessage)})
			return
		}
		if len(data) > t.limits.MaxReliableMessage {
			t.deliver(inbound{err: fmt.Errorf("%w: %d bytes exceeds max %d", errMessageTooLarge, len(data), t.limits.MaxReliableMessage)})
			return
		}
		if !t.deliver(inbound{data: data}) {
			return
		}
	}
}

func (t *wsTransport) SendReliable(ctx context.Context, frame []byte) error {
	if len(frame) > t.limits.MaxReliableMessage {
		return fmt.Errorf("%w: frame length %d exceeds max %d", errMessageTooLarge, len(frame), t.limits.MaxReliableMessage)
	}
	t.writeMu.Lock()
	defer t.writeMu.Unlock()
	return t.conn.Write(ctx, websocket.MessageBinary, frame)
}

// SendDatagram on WebSocket writes the frame as a reliable binary message.
// Heartbeats are zero-length binary messages.
func (t *wsTransport) SendDatagram(ctx context.Context, frame []byte) error {
	return t.SendReliable(ctx, frame)
}

// SendVoice is the low-priority voice writer for the WS fallback. It never
// waits behind game state writes: when another reliable writer holds the
// connection, voice frames are dropped as congested so snapshots/events win.
func (t *wsTransport) SendVoice(ctx context.Context, frame []byte) error {
	if len(frame) > t.limits.MaxReliableMessage {
		return fmt.Errorf("%w: frame length %d exceeds max %d", errMessageTooLarge, len(frame), t.limits.MaxReliableMessage)
	}
	// A single game-state write holds writeMu only briefly; retry for a short
	// bounded window so sporadic voice frames are not lost to a transient
	// collision, while still yielding/dropping when game state keeps the
	// connection busy (game state always has priority).
	deadline := time.Now().Add(2 * time.Millisecond)
	for {
		if t.writeMu.TryLock() {
			defer t.writeMu.Unlock()
			return t.conn.Write(ctx, websocket.MessageBinary, frame)
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if time.Now().After(deadline) {
			return errVoiceCongested
		}
		time.Sleep(100 * time.Microsecond)
	}
}

func (t *wsTransport) Close() error {
	t.closeOnce.Do(func() {
		t.cancel()
		_ = t.conn.Close(websocket.StatusNormalClosure, "session closed")
		t.wg.Wait()
	})
	return nil
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	if !s.originAllowed(r) {
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
	if err != nil {
		return
	}
	// Allow the library to reject oversized frames before allocating them.
	conn.SetReadLimit(int64(s.cfg.Limits.MaxReliableMessage))

	hsCtx, cancel := context.WithTimeout(context.Background(), s.cfg.HandshakeTimeout)
	typ, first, err := conn.Read(hsCtx)
	cancel()
	if err != nil {
		_ = conn.Close(websocket.StatusPolicyViolation, "handshake failed")
		return
	}
	if typ != websocket.MessageBinary {
		_ = conn.Close(websocket.StatusPolicyViolation, "binary handshake required")
		return
	}

	tr := newWSTransport(context.Background(), conn, s.cfg.Limits)
	sess, ok := s.acceptHandshake(tr, first)
	if !ok {
		_ = tr.Close()
		return
	}
	s.runSession(sess)
}
