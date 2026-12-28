package game

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
)

// Session is one authenticated game connection.
type Session struct {
	server    *Server
	transport transport
	room      *Room

	id       string
	playerID atomic.Uint32
	userID   string
	tokenSID string

	limiter  *tokenBucket
	lastSeen atomic.Int64

	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	graceful  atomic.Bool
	closeOnce sync.Once
}

func newSession(parent context.Context, srv *Server, tr transport, claims *auth.Claims) *Session {
	ctx, cancel := context.WithCancel(parent)
	sess := &Session{
		server:    srv,
		transport: tr,
		room:      srv.room,
		id:        fmt.Sprintf("s%d", srv.nextSessionID.Add(1)),
		userID:    claims.Subject,
		tokenSID:  claims.SessionID,
		limiter:   newTokenBucket(srv.cfg.Limits.RateBurst, srv.cfg.Limits.RatePerSecond, time.Now()),
		ctx:       ctx,
		cancel:    cancel,
		done:      make(chan struct{}),
	}
	sess.lastSeen.Store(time.Now().UnixNano())
	return sess
}

// PlayerID returns the session's room entity id.
func (s *Session) PlayerID() uint32 { return s.playerID.Load() }

// UserID returns the authenticated account id (JWT subject).
func (s *Session) UserID() string { return s.userID }

// TransportName returns the transport used by this session.
func (s *Session) TransportName() string { return s.transport.Name() }

// Done is closed when the session has been torn down.
func (s *Session) Done() <-chan struct{} { return s.done }

// Close tears the session down exactly once. It is safe to call from any
// goroutine.
func (s *Session) Close() {
	s.closeOnce.Do(func() {
		s.cancel()
		if s.graceful.Load() {
			if gc, ok := s.transport.(interface{ CloseGraceful(time.Duration) error }); ok {
				_ = gc.CloseGraceful(150 * time.Millisecond)
			} else {
				_ = s.transport.Close()
			}
		} else {
			_ = s.transport.Close()
		}
		s.server.unregister(s)
		s.room.leave(s.playerID.Load())
		close(s.done)
	})
}

func (s *Session) sendReliable(frame []byte) error {
	ctx, cancel := context.WithTimeout(s.ctx, s.server.cfg.WriteTimeout)
	defer cancel()
	return s.transport.SendReliable(ctx, frame)
}

func (s *Session) sendReliableTimeout(frame []byte, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(s.ctx, timeout)
	defer cancel()
	return s.transport.SendReliable(ctx, frame)
}

func (s *Session) sendDatagramTimeout(frame []byte, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(s.ctx, timeout)
	defer cancel()
	return s.transport.SendDatagram(ctx, frame)
}

func (s *Session) sendError(code protocol.ErrorCode, msg string) {
	s.graceful.Store(true)
	_ = s.sendReliable(protocol.EncodeErrorMessage(protocol.ErrorMessage{Code: code, Message: msg}))
}

func (s *Session) sendHeartbeat() {
	ctx, cancel := context.WithTimeout(s.ctx, s.server.cfg.WriteTimeout)
	defer cancel()
	_ = s.transport.SendDatagram(ctx, nil)
}

func (s *Session) loop() {
	heartbeat := time.NewTicker(s.server.cfg.HeartbeatInterval)
	defer heartbeat.Stop()

	checkInterval := s.server.cfg.IdleTimeout / 4
	if checkInterval < 5*time.Millisecond {
		checkInterval = 5 * time.Millisecond
	}
	if checkInterval > time.Second {
		checkInterval = time.Second
	}
	idleCheck := time.NewTicker(checkInterval)
	defer idleCheck.Stop()

	incoming := s.transport.Incoming()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-heartbeat.C:
			s.sendHeartbeat()
		case now := <-idleCheck.C:
			last := time.Unix(0, s.lastSeen.Load())
			if now.Sub(last) > s.server.cfg.IdleTimeout {
				s.sendError(protocol.ErrorIdleTimeout, "idle timeout")
				return
			}
		case in := <-incoming:
			if in.err != nil {
				switch {
				case errors.Is(in.err, errMessageTooLarge):
					s.sendError(protocol.ErrorMessageTooLarge, "message too large")
				case errors.Is(in.err, errInvalidMessage):
					s.sendError(protocol.ErrorInvalidMessage, "invalid message")
				}
				return
			}
			if !s.handleInbound(in) {
				return
			}
		}
	}
}

// handleRoomInput submits a decoded input to the authoritative room and maps
// validation failures to protocol errors. Stale duplicates are ignored.
func (s *Session) handleRoomInput(input protocol.ClientInput) bool {
	err := s.room.recordInput(s.playerID.Load(), input)
	if err == nil {
		return true
	}
	switch {
	case errors.Is(err, simroom.ErrStaleInput):
		return true
	case errors.Is(err, simroom.ErrInputRateLimited):
		s.sendError(protocol.ErrorRateLimited, "input rate limit exceeded")
		return false
	case errors.Is(err, simroom.ErrInvalidInput):
		s.sendError(protocol.ErrorInvalidMessage, "invalid client input")
		return false
	default:
		s.sendError(protocol.ErrorInvalidMessage, "invalid client input")
		return false
	}
}

// handleInbound processes one message and reports whether the session should
// stay alive.
func (s *Session) handleInbound(in inbound) bool {
	s.lastSeen.Store(time.Now().UnixNano())

	if len(in.data) == 0 {
		// Heartbeat / pong frame; activity already recorded above.
		return true
	}
	if in.datagram {
		if len(in.data) > s.server.cfg.Limits.MaxDatagramMessage {
			s.sendError(protocol.ErrorMessageTooLarge, "datagram too large")
			return false
		}
	} else if len(in.data) > s.server.cfg.Limits.MaxReliableMessage {
		s.sendError(protocol.ErrorMessageTooLarge, "reliable message too large")
		return false
	}
	if !s.limiter.allow(time.Now()) {
		s.sendError(protocol.ErrorRateLimited, "message rate limit exceeded")
		return false
	}

	if in.datagram {
		if protocol.MessageTypeOf(in.data) != protocol.MessageClientInput {
			s.sendError(protocol.ErrorInvalidMessage, "unexpected datagram message type")
			return false
		}
		input, err := protocol.DecodeInput(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid client input")
			return false
		}
		return s.handleRoomInput(input)
	}

	switch protocol.MessageTypeOf(in.data) {
	case protocol.MessageClientInput:
		input, err := protocol.DecodeInput(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid client input")
			return false
		}
		if !s.handleRoomInput(input) {
			return false
		}
	case protocol.MessageSnapshotAck:
		ack, err := protocol.DecodeSnapshotAck(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid snapshot ack")
			return false
		}
		s.room.ackSnapshot(
			s.playerID.Load(),
			ack.Tick,
			ack.Flags&protocol.SnapshotAckFlagKeyframeRequest != 0,
		)
	case protocol.MessageError:
		// Client-side error notices are tolerated and ignored after auth.
	default:
		s.sendError(protocol.ErrorInvalidMessage, "unexpected reliable message")
		return false
	}
	return true
}

// acceptHandshake validates the first frame (protocol version + EdDSA token),
// reserves a session slot, and writes the HandshakeAck. It returns the
// authenticated session on success.
func (s *Server) acceptHandshake(tr transport, firstFrame []byte) (*Session, bool) {
	now := time.Now()
	writeAck := func(ack protocol.HandshakeAck) {
		ctx, cancel := context.WithTimeout(context.Background(), s.cfg.WriteTimeout)
		defer cancel()
		_ = tr.SendReliable(ctx, protocol.EncodeHandshakeAck(ack))
	}
	writeErr := func(code protocol.ErrorCode, msg string) {
		ctx, cancel := context.WithTimeout(context.Background(), s.cfg.WriteTimeout)
		defer cancel()
		_ = tr.SendReliable(ctx, protocol.EncodeErrorMessage(protocol.ErrorMessage{Code: code, Message: msg}))
	}

	if len(firstFrame) > s.cfg.Limits.MaxReliableMessage {
		writeErr(protocol.ErrorMessageTooLarge, "handshake frame too large")
		return nil, false
	}
	req, err := protocol.DecodeHandshake(firstFrame)
	if err != nil {
		writeErr(protocol.ErrorInvalidMessage, "expected Handshake as first frame")
		return nil, false
	}
	ack, perr := protocol.NegotiateHandshake(req, uint64(now.UnixMilli()))
	if perr != nil {
		writeAck(ack)
		s.totalRejected.Add(1)
		return nil, false
	}
	claims, err := s.verifier.Verify(req.AccessToken)
	if err != nil {
		writeAck(protocol.HandshakeAck{
			Accepted:        false,
			ErrorCode:       protocol.ErrorAuthenticationFailed,
			ProtocolVersion: protocol.ProtocolVersion,
			Message:         "invalid access token",
			ServerTimeMs:    uint64(now.UnixMilli()),
		})
		s.totalRejected.Add(1)
		return nil, false
	}
	if _, err := strconv.ParseInt(claims.Subject, 10, 64); err != nil {
		writeAck(protocol.HandshakeAck{
			Accepted:        false,
			ErrorCode:       protocol.ErrorAuthenticationFailed,
			ProtocolVersion: protocol.ProtocolVersion,
			Message:         "invalid access token subject",
			ServerTimeMs:    uint64(now.UnixMilli()),
		})
		s.totalRejected.Add(1)
		return nil, false
	}

	sess, ok := s.reserveSession(tr, claims)
	if !ok {
		writeAck(protocol.HandshakeAck{
			Accepted:        false,
			ErrorCode:       protocol.ErrorServerFull,
			ProtocolVersion: protocol.ProtocolVersion,
			Message:         "server full",
			ServerTimeMs:    uint64(now.UnixMilli()),
		})
		s.totalRejected.Add(1)
		return nil, false
	}
	accepted := protocol.HandshakeAck{
		Accepted:        true,
		ErrorCode:       protocol.ErrorOK,
		ProtocolVersion: protocol.ProtocolVersion,
		Message:         "ok",
		ServerTimeMs:    uint64(now.UnixMilli()),
	}
	writeAck(accepted)
	return sess, true
}

// reserveSession adds the session to the active set before the ack is sent so
// capacity is enforced strictly.
func (s *Server) reserveSession(tr transport, claims *auth.Claims) (*Session, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || len(s.sessions) >= s.cfg.MaxSessions {
		return nil, false
	}
	sess := newSession(context.Background(), s, tr, claims)
	s.sessions[sess.id] = sess
	s.totalAccepted.Add(1)
	s.wg.Add(1)
	log.Printf("gateway: session %s accepted user=%s transport=%s", sess.id, sess.userID, tr.Name())
	return sess, true
}

func (s *Server) runSession(sess *Session) {
	defer s.wg.Done()
	sess.transport.Start()
	sess.room.join(sess)
	sess.loop()
	sess.Close()
	log.Printf("gateway: session %s closed user=%s transport=%s", sess.id, sess.userID, sess.transport.Name())
}
