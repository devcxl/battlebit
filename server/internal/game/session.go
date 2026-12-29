package game

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
)

// Session is one authenticated game connection.
type Session struct {
	server    *Server
	transport transport

	roomMu            sync.Mutex
	room              *Room
	announced         bool
	queuedAtHandshake bool

	id       string
	playerID atomic.Uint32
	userID   string
	tokenSID string
	loadout  classes.Loadout

	limiter      *tokenBucket
	voiceLimiter *tokenBucket
	voiceOut     chan []byte
	voiceWg      sync.WaitGroup
	outCh        chan outboundFrame
	outWg        sync.WaitGroup
	droppedOut   atomic.Uint64
	lastSeen     atomic.Int64

	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	graceful  atomic.Bool
	closeOnce sync.Once
}

func newSession(parent context.Context, srv *Server, tr transport, claims *auth.Claims) *Session {
	ctx, cancel := context.WithCancel(parent)
	sess := &Session{
		server:       srv,
		transport:    tr,
		id:           fmt.Sprintf("s%d", srv.nextSessionID.Add(1)),
		userID:       claims.Subject,
		tokenSID:     claims.SessionID,
		limiter:      newTokenBucket(srv.cfg.Limits.RateBurst, srv.cfg.Limits.RatePerSecond, time.Now()),
		voiceLimiter: newTokenBucket(srv.cfg.Voice.RateBurst, srv.cfg.Voice.RatePerSecond, time.Now()),
		voiceOut:     make(chan []byte, srv.cfg.Voice.QueueSize),
		outCh:        make(chan outboundFrame, 1024),
		ctx:          ctx,
		cancel:       cancel,
		done:         make(chan struct{}),
	}
	sess.lastSeen.Store(time.Now().UnixNano())
	sess.voiceWg.Add(1)
	go sess.voiceSender()
	sess.outWg.Add(1)
	go sess.outWriter()
	return sess
}

// PlayerID returns the session's room entity id.
func (s *Session) PlayerID() uint32 { return s.playerID.Load() }

func (s *Session) setRoom(room *Room) {
	s.roomMu.Lock()
	if s.room != room {
		s.announced = false
	}
	s.room = room
	s.roomMu.Unlock()
}

func (s *Session) getRoom() *Room {
	s.roomMu.Lock()
	defer s.roomMu.Unlock()
	return s.room
}

// announceJoin broadcasts PlayerJoined exactly once for the current room.
func (s *Session) announceJoin() {
	s.roomMu.Lock()
	room := s.room
	if room == nil || s.announced {
		s.roomMu.Unlock()
		return
	}
	s.announced = true
	playerID := s.playerID.Load()
	s.roomMu.Unlock()
	room.announceJoin(playerID)
}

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
		s.outWg.Wait()
		s.voiceWg.Wait()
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
		s.server.pool.release(s)
		close(s.done)
	})
}

type outboundFrame struct {
	data     []byte
	reliable bool
}

// enqueueReliable queues a room outbound frame for this session's dedicated
// writer goroutine. The tick loop never blocks on socket writes; frames are
// dropped only when the bounded queue is saturated (slow/congested client).
func (s *Session) enqueueOutbound(data []byte, reliable bool) bool {
	select {
	case s.outCh <- outboundFrame{data: data, reliable: reliable}:
		return true
	default:
		s.droppedOut.Add(1)
		return false
	}
}

// outWriter drains queued outbound frames in FIFO order. It uses the session
// context (no per-frame timer allocation) so a slow socket only stalls its
// own writer, never the authoritative tick loop; closing the session cancels
// the context and unblocks writes.
func (s *Session) outWriter() {
	defer s.outWg.Done()
	for {
		select {
		case <-s.ctx.Done():
			return
		case f := <-s.outCh:
			var err error
			if f.reliable {
				err = s.transport.SendReliable(s.ctx, f.data)
			} else {
				err = s.transport.SendDatagram(s.ctx, f.data)
			}
			if err != nil {
				continue
			}
			s.server.countTx(f.data)
		}
	}
}

func (s *Session) sendReliable(frame []byte) error {
	ctx, cancel := context.WithTimeout(s.ctx, s.server.cfg.WriteTimeout)
	defer cancel()
	if err := s.transport.SendReliable(ctx, frame); err != nil {
		return err
	}
	s.server.countTx(frame)
	return nil
}

func (s *Session) sendReliableTimeout(frame []byte, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(s.ctx, timeout)
	defer cancel()
	if err := s.transport.SendReliable(ctx, frame); err != nil {
		return err
	}
	s.server.countTx(frame)
	return nil
}

func (s *Session) sendDatagramTimeout(frame []byte, timeout time.Duration) error {
	ctx, cancel := context.WithTimeout(s.ctx, timeout)
	defer cancel()
	if err := s.transport.SendDatagram(ctx, frame); err != nil {
		return err
	}
	s.server.countTx(frame)
	return nil
}

func (s *Session) sendError(code protocol.ErrorCode, msg string) {
	s.graceful.Store(true)
	_ = s.sendReliable(protocol.EncodeErrorMessage(protocol.ErrorMessage{Code: code, Message: msg}))
}

func (s *Session) sendHeartbeat() {
	ctx, cancel := context.WithTimeout(s.ctx, s.server.cfg.WriteTimeout)
	defer cancel()
	if err := s.transport.SendDatagram(ctx, nil); err == nil {
		s.server.countTx(nil)
	}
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
				s.server.security.idleTimeout.Add(1)
				s.server.auditKick(s, "idle_timeout")
				s.sendError(protocol.ErrorIdleTimeout, "idle timeout")
				return
			}
		case in := <-incoming:
			if in.err != nil {
				if s.ctx.Err() != nil {
					return
				}
				switch {
				case errors.Is(in.err, errMessageTooLarge):
					s.server.security.messageTooLarge.Add(1)
					s.server.auditKick(s, "message_too_large")
					s.sendError(protocol.ErrorMessageTooLarge, "message too large")
				case errors.Is(in.err, errInvalidMessage):
					s.server.security.invalidMessage.Add(1)
					s.server.auditKick(s, "invalid_message")
					s.sendError(protocol.ErrorInvalidMessage, "invalid message")
				default:
					s.server.auditKick(s, "transport_error")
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
	room := s.getRoom()
	if room == nil {
		// Queued sessions may send inputs before assignment; ignore them.
		return true
	}
	err := room.recordInput(s.playerID.Load(), input)
	if err == nil {
		return true
	}
	switch {
	case errors.Is(err, simroom.ErrStaleInput):
		return true
	case errors.Is(err, simroom.ErrInputRateLimited):
		s.server.security.inputRateLimited.Add(1)
		s.server.auditKick(s, "input_rate_limited")
		s.sendError(protocol.ErrorRateLimited, "input rate limit exceeded")
		return false
	case errors.Is(err, simroom.ErrInvalidInput):
		s.server.security.invalidMessage.Add(1)
		s.server.auditKick(s, "invalid_input")
		s.sendError(protocol.ErrorInvalidMessage, "invalid client input")
		return false
	default:
		s.server.security.invalidMessage.Add(1)
		s.server.auditKick(s, "invalid_input")
		s.sendError(protocol.ErrorInvalidMessage, "invalid client input")
		return false
	}
}

// handleInbound processes one message and reports whether the session should
// stay alive.
func (s *Session) handleInbound(in inbound) bool {
	s.lastSeen.Store(time.Now().UnixNano())
	s.server.countRx(in.data)

	if len(in.data) == 0 {
		// Heartbeat / pong frame; activity already recorded above.
		return true
	}
	if in.datagram {
		if len(in.data) > s.server.cfg.Limits.MaxDatagramMessage {
			s.server.security.messageTooLarge.Add(1)
			s.server.auditKick(s, "datagram_too_large")
			s.sendError(protocol.ErrorMessageTooLarge, "datagram too large")
			return false
		}
	} else if len(in.data) > s.server.cfg.Limits.MaxReliableMessage {
		s.server.security.messageTooLarge.Add(1)
		s.server.auditKick(s, "reliable_message_too_large")
		s.sendError(protocol.ErrorMessageTooLarge, "reliable message too large")
		return false
	}
	if protocol.MessageTypeOf(in.data) == protocol.MessageVoice {
		// Voice has its own dedicated rate limit and is always dropped (never
		// disconnects) when invalid, oversized, forged or over budget.
		return s.handleVoice(in.data)
	}
	if !s.limiter.allow(time.Now()) {
		s.server.security.rateLimited.Add(1)
		s.server.auditKick(s, "message_rate_limited")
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
		if room := s.getRoom(); room != nil {
			room.ackSnapshot(
				s.playerID.Load(),
				ack.Tick,
				ack.Flags&protocol.SnapshotAckFlagKeyframeRequest != 0,
			)
		}
	case protocol.MessageRespawnRequest:
		req, err := protocol.DecodeRespawnRequest(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid respawn request")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Rejections are audited by the room and returned as
			// EventRespawnDenied; they never disconnect the session.
			_ = room.requestRespawn(s.playerID.Load(), req.SpawnID)
		}
	case protocol.MessageLoadoutRequest:
		req, err := protocol.DecodeLoadoutRequest(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid loadout request")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Invalid loadouts are audited and acknowledged with
			// LoadoutState{accepted=false,reason=...}; no disconnect.
			_ = room.requestLoadout(s.playerID.Load(), classes.Loadout{
				ClassID: req.ClassID, Primary: req.Primary, Secondary: req.Secondary,
				Gadget: req.Gadget, Armor: req.Armor, Attachments: req.Attachments,
			})
		}
	case protocol.MessageMedicalRequest:
		req, err := protocol.DecodeMedicalRequest(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid medical request")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Rejections are audited and returned as EventMedicalDenied.
			_ = room.requestMedicalAction(s.playerID.Load(), req.Action, req.TargetID)
		}
	case protocol.MessageSquadRequest:
		req, err := protocol.DecodeSquadRequest(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid squad request")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Squad rejections are audited by the room and returned as
			// EventSquadRequestDenied; they never disconnect the session.
			_ = room.requestSquad(s.playerID.Load(), req.Action, req.SquadID)
		}
	case protocol.MessageBeaconRequest:
		req, err := protocol.DecodeBeaconRequest(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid beacon request")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Beacon rejections are audited by the room and returned as
			// EventBeaconDenied; they never disconnect the session.
			_ = room.requestSquadBeacon(s.playerID.Load(), req)
		}
	case protocol.MessageVehicleCommand:
		cmd, err := protocol.DecodeVehicleCommand(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid vehicle command")
			return false
		}
		if err := protocol.ValidateVehicleCommand(cmd); err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid vehicle command")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Rejections are audited by the room and returned as
			// EventVehicleDenied; they never disconnect the session.
			_ = room.requestVehicleCommand(s.playerID.Load(), cmd)
		}
	case protocol.MessageToolCommand:
		cmd, err := protocol.DecodeToolCommand(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid tool command")
			return false
		}
		if err := protocol.ValidateToolCommand(cmd); err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid tool command")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Rejections are audited and returned via EventToolDenied/ToolState;
			// the connection is never disconnected for illegal tool requests.
			_ = room.requestToolCommand(s.playerID.Load(), cmd)
		}
	case protocol.MessageChatSend:
		req, err := protocol.DecodeChatSend(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid chat send")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Chat rejections are audited by the room and returned as
			// targeted EventChatRejected; they never disconnect the session.
			_ = room.requestChat(s.playerID.Load(), req.Channel, req.Text)
		}
	case protocol.MessageMarkerRequest:
		req, err := protocol.DecodeMarkerRequest(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid marker request")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Marker rejections are audited by the room and returned as targeted
			// EventMarkerRejected; they never disconnect the session.
			_ = room.requestMarker(s.playerID.Load(), req)
		}
	case protocol.MessagePlaceablesCommand:
		cmd, err := protocol.DecodePlaceablesCommand(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid placeables command")
			return false
		}
		if err := protocol.ValidatePlaceablesCommand(cmd); err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid placeables command")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Rejections are audited by the room and returned as
			// EventPlaceableDenied; they never disconnect the session.
			_ = room.requestPlaceablesCommand(s.playerID.Load(), cmd)
		}
	case protocol.MessageSpecialCommand:
		cmd, err := protocol.DecodeSpecialCommand(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid special command")
			return false
		}
		if err := protocol.ValidateSpecialCommand(cmd); err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid special command")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Rejections are audited and returned via EventSpecialDenied /
			// SpecialState; the connection is never disconnected.
			_ = room.requestSpecialCommand(s.playerID.Load(), cmd)
		}
	case protocol.MessageReconCommand:
		cmd, err := protocol.DecodeReconCommand(in.data)
		if err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid recon command")
			return false
		}
		if err := protocol.ValidateReconCommand(cmd); err != nil {
			s.sendError(protocol.ErrorInvalidMessage, "invalid recon command")
			return false
		}
		if room := s.getRoom(); room != nil {
			// Rejections are audited and returned via EventDroneDenied /
			// ReconState; the connection is never disconnected.
			_ = room.requestReconCommand(s.playerID.Load(), cmd)
		}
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
		s.security.protocolMismatch.Add(1)
		s.auditReject("protocol_mismatch", "remote", tr.Name())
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
		s.security.authFailed.Add(1)
		s.auditReject("authentication_failed", "remote", tr.Name())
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
		s.security.authFailed.Add(1)
		s.auditReject("authentication_failed", "reason_detail", "invalid_subject", "remote", tr.Name())
		return nil, false
	}

	loadout := classes.Loadout{
		ClassID: req.ClassID, Primary: req.Primary, Secondary: req.Secondary,
		Gadget: req.Gadget, Armor: req.Armor, Attachments: req.Attachments,
	}
	sess, roomID, mapID, queued, queuePos, rejectCode, rejectMsg := s.reserveSession(tr, claims, req.RoomID, loadout)
	if sess == nil {
		if rejectMsg == "" {
			rejectMsg = "server full"
		}
		ack := protocol.HandshakeAck{
			Accepted:        false,
			ErrorCode:       rejectCode,
			ProtocolVersion: protocol.ProtocolVersion,
			Message:         rejectMsg,
			ServerTimeMs:    uint64(now.UnixMilli()),
		}
		if rejectCode == protocol.ErrorRoomNotFound {
			ack.Message = "room not found"
		}
		if rejectCode != protocol.ErrorServerFull && rejectCode != protocol.ErrorTooManySessions {
			s.auditReject("handshake_rejected", "code", int(rejectCode), "user_id", claims.Subject, "remote", tr.Name())
		}
		writeAck(ack)
		s.totalRejected.Add(1)
		return nil, false
	}
	message := "ok"
	if queued {
		message = "queued"
	}
	accepted := protocol.HandshakeAck{
		Accepted:        true,
		ErrorCode:       protocol.ErrorOK,
		ProtocolVersion: protocol.ProtocolVersion,
		Message:         message,
		ServerTimeMs:    uint64(now.UnixMilli()),
		RoomID:          roomID,
		Queued:          queued,
		QueuePosition:   queuePos,
		MapID:           mapID,
	}
	writeAck(accepted)
	return sess, true
}

// reserveSession adds the session to the active set and assigns it to a room
// (or the queue) before the ack is sent so capacity is enforced strictly.
func (s *Server) reserveSession(tr transport, claims *auth.Claims, requestedRoom string, loadout classes.Loadout) (*Session, string, string, bool, uint32, protocol.ErrorCode, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || len(s.sessions) >= s.cfg.MaxSessions {
		s.security.serverFull.Add(1)
		s.auditReject("server_full", "user_id", claims.Subject)
		return nil, "", "", false, 0, protocol.ErrorServerFull, ""
	}
	if s.cfg.MaxSessionsPerAccount > 0 {
		active := 0
		for _, existing := range s.sessions {
			if existing.userID == claims.Subject {
				active++
			}
		}
		if active >= s.cfg.MaxSessionsPerAccount {
			s.security.accountLimit.Add(1)
			s.auditReject("account_session_limit", "user_id", claims.Subject,
				"active", active, "limit", s.cfg.MaxSessionsPerAccount)
			return nil, "", "", false, 0, protocol.ErrorTooManySessions, "too many concurrent sessions for account"
		}
	}
	sess := newSession(context.Background(), s, tr, claims)
	sess.loadout = loadout
	roomID, queued, queuePos, err := s.pool.assign(sess, requestedRoom)
	if err != nil {
		if errors.Is(err, ErrRoomNotFound) {
			return nil, "", "", false, 0, protocol.ErrorRoomNotFound, ""
		}
		var verr *classes.ValidationError
		if errors.As(err, &verr) {
			return nil, "", "", false, 0, protocol.ErrorInvalidLoadout, "invalid loadout: " + verr.Error()
		}
		slog.Error("gateway room assign failed", "event", "gateway.assign_failed", "error", err)
		return nil, "", "", false, 0, protocol.ErrorServerFull, ""
	}
	sess.queuedAtHandshake = queued
	s.sessions[sess.id] = sess
	s.totalAccepted.Add(1)
	s.wg.Add(1)
	slog.Info("gateway session accepted", "event", "gateway.session_accepted", "session_id", sess.id,
		"user_id", sess.userID, "transport", tr.Name(), "player_id", sess.PlayerID(), "room_id", roomID, "queued", queued)
	mapRoomID := roomID
	if mapRoomID == "" {
		// Queued for a specific room (e.g. training): keep the target room map.
		mapRoomID = requestedRoom
	}
	return sess, roomID, s.pool.MapIDForRoom(mapRoomID), queued, queuePos, protocol.ErrorOK, ""
}

func (s *Server) runSession(sess *Session) {
	defer s.wg.Done()
	sess.transport.Start()
	if !sess.queuedAtHandshake {
		sess.announceJoin()
	}
	sess.loop()
	sess.Close()
	slog.Info("gateway session closed", "event", "gateway.session_closed", "session_id", sess.id,
		"user_id", sess.userID, "transport", sess.transport.Name())
}
