package loadtest

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"math"
	"os"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
)

// Config configures a load test run.
type Config struct {
	// Transport is "ws" (WebSocket fallback) or "wt" (WebTransport).
	Transport string
	// URL is the gateway endpoint (ws://.../ws or https://.../webtransport).
	URL string
	// RoomID optionally pins all clients to one official room.
	RoomID string
	// Clients is the number of concurrent virtual clients (default 1).
	Clients int
	// ClientOffset offsets token/account indices for multi-machine runs so
	// separate loadtest processes use distinct virtual accounts.
	ClientOffset int
	// Duration is the measured run length; 0 means use the parent ctx.
	Duration time.Duration
	// Ramp spreads client connections over this duration (0 = all at once).
	Ramp time.Duration
	// InputHz is the per-client ClientInput rate (default 20).
	InputHz int
	// ClientVersion is the handshake client version string.
	ClientVersion string
	// InsecureSkipVerify accepts the gateway's self-signed dev certificate.
	InsecureSkipVerify bool
	// Tokens supplies per-client access tokens.
	Tokens TokenProvider
	// Stats polls server-side /internal/stats (optional).
	Stats StatsSource
	// SampleInterval is the server stats sampling period (default 1s).
	SampleInterval time.Duration
	// Reconnect reconnects a client after a transport error (default true via
	// DisableReconnect=false).
	DisableReconnect bool
	// BudgetLimits overrides the default per-room budget thresholds.
	BudgetLimits BudgetLimits
	// Mode labels the report ("headless" or "room-sim").
	Mode string
	// SimBots records the in-room bot count for room-sim reports.
	SimBots int
	// AuthMode labels the report ("jwt-key" or "api").
	AuthMode string
	// Preset records the official room preset/map used for the run.
	Preset string
	// MapID optionally loads control points for objective steering/spreading.
	MapID string
	// SteerObjectives makes headless clients move toward control points
	// instead of circling near spawn, emulating a spread-out 2km match.
	SteerObjectives bool
	// AutoRespawn automatically sends a RespawnRequest once a client sees a
	// dead MatchState with canRespawn=true and an available spawn (T14).
	AutoRespawn bool
}

func (c Config) normalize() (Config, error) {
	if c.Mode == "" {
		c.Mode = "headless"
	}
	if c.Mode == "headless" {
		if c.Transport == "" {
			c.Transport = "ws"
		}
		if c.Transport != "ws" && c.Transport != "wt" {
			return c, fmt.Errorf("unknown transport %q (use ws or wt)", c.Transport)
		}
		if c.URL == "" {
			return c, errors.New("loadtest URL is required")
		}
		if c.Clients < 0 {
			return c, errors.New("clients must not be negative")
		}
		if c.Clients > 0 && c.Tokens == nil {
			return c, errors.New("token provider is required")
		}
		if c.InputHz == 0 {
			c.InputHz = 20
		}
		if c.InputHz < 1 || c.InputHz > 60 {
			return c, fmt.Errorf("inputHz %d out of range (1-60)", c.InputHz)
		}
	}
	if c.ClientVersion == "" {
		c.ClientVersion = "loadtest-0.1.0"
	}
	if c.SampleInterval <= 0 {
		c.SampleInterval = time.Second
	}
	if c.Ramp < 0 {
		c.Ramp = 0
	}
	if c.BudgetLimits == (BudgetLimits{}) {
		c.BudgetLimits = DefaultBudgetLimits()
	}
	return c, nil
}

// Runner executes a load test.
type Runner struct {
	cfg          Config
	steerPoints  []mapbake.Vec3
	steerTargets []mapbake.Vec3

	current atomic.Int64
	peak    atomic.Int64

	roomsMu sync.Mutex
	rooms   map[string]struct{}

	fatalMu sync.Mutex
	fatal   error
}

// NewRunner validates config and creates a runner.
func NewRunner(cfg Config) (*Runner, error) {
	normalized, err := cfg.normalize()
	if err != nil {
		return nil, err
	}
	return &Runner{cfg: normalized, rooms: make(map[string]struct{})}, nil
}

type sendRecord struct {
	seq uint32
	at  time.Time
}

type sessionState struct {
	mu     sync.Mutex
	ring   [1024]sendRecord
	pos    [3]float64
	hasPos bool
}

func (s *sessionState) setPos(x, y, z float64) {
	s.mu.Lock()
	s.pos = [3]float64{x, y, z}
	s.hasPos = true
	s.mu.Unlock()
}

func (s *sessionState) getPos() ([3]float64, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.pos, s.hasPos
}

func (s *sessionState) store(seq uint32, at time.Time) {
	s.mu.Lock()
	s.ring[seq%1024] = sendRecord{seq: seq, at: at}
	s.mu.Unlock()
}

func (s *sessionState) consume(seq uint32, now time.Time) (float64, bool) {
	if seq == 0 {
		return 0, false
	}
	s.mu.Lock()
	rec := s.ring[seq%1024]
	if rec.seq == seq {
		s.ring[seq%1024] = sendRecord{}
	}
	s.mu.Unlock()
	if rec.seq != seq || rec.at.IsZero() {
		return 0, false
	}
	return float64(now.Sub(rec.at)) / float64(time.Millisecond), true
}

type workerResult struct {
	inputLatency     tracker
	snapshotInterval tracker

	inputsSent    uint64
	snapshots     uint64
	keyframes     uint64
	deltas        uint64
	decodeErrors  uint64
	missed        uint64
	reconnects    uint64
	connectErrors uint64
	disconnects   uint64
	errors        uint64
	heartbeats    uint64
	bytesSent     uint64
	bytesReceived uint64
	firstError    string

	respawnsSent uint64
	matchEnded   bool
	matchWinner  uint32
	matchReason  string
}

func (w *workerResult) recordError(err error) {
	if err == nil {
		return
	}
	w.errors++
	if w.firstError == "" {
		w.firstError = err.Error()
	}
}

type serverSample struct {
	t              time.Time
	cpuSeconds     float64
	memoryBytes    uint64
	txBytes        uint64
	rxBytes        uint64
	roomTxBytes    uint64
	tickP95        float64
	tickP99        float64
	tickMax        float64
	snapshotAvg    float64
	snapshotMax    uint32
	goroutines     int
	activeSessions int
	rooms          []game.RoomStats
}

// Run executes the load test until Duration elapses or ctx is cancelled.
func (r *Runner) Run(ctx context.Context) (*Report, error) {
	if r.cfg.SteerObjectives && r.cfg.MapID != "" {
		if path := simroom.FindMapPath(r.cfg.MapID); path != "" {
			if data, err := os.ReadFile(path); err == nil {
				if world, err := mapcollision.LoadCollision(data); err == nil {
					for _, cp := range world.ControlPoints() {
						r.steerPoints = append(r.steerPoints, cp.Position)
					}
					// Spread clients across a deterministic grid over the
					// playable area to emulate the 2km map's sparse population
					// assumption instead of bunching at spawn.
					playable := world.PlayableSize()
					if playable > 0 && r.cfg.Clients > 0 {
						cols := int(math.Ceil(math.Sqrt(float64(r.cfg.Clients))))
						usable := playable * 0.72
						step := usable / float64(cols)
						for i := 0; i < r.cfg.Clients; i++ {
							col := i % cols
							row := i / cols
							x := -usable/2 + (float64(col)+0.5)*step
							z := -usable/2 + (float64(row)+0.5)*step
							r.steerTargets = append(r.steerTargets, mapbake.Vec3{x, 0, z})
						}
					}
				}
			}
		}
	}
	started := time.Now()
	runCtx := ctx
	var cancel context.CancelFunc
	if r.cfg.Duration > 0 {
		runCtx, cancel = context.WithTimeout(ctx, r.cfg.Duration)
	} else {
		runCtx, cancel = context.WithCancel(ctx)
	}
	defer cancel()

	var samples []serverSample
	var statsErrors int
	sampleDone := make(chan struct{})
	if r.cfg.Stats != nil {
		go func() {
			defer close(sampleDone)
			r.sampleOnce(runCtx, &samples, &statsErrors)
			ticker := time.NewTicker(r.cfg.SampleInterval)
			defer ticker.Stop()
			for {
				select {
				case <-runCtx.Done():
					return
				case <-ticker.C:
					r.sampleOnce(runCtx, &samples, &statsErrors)
				}
			}
		}()
	} else {
		close(sampleDone)
	}

	clients := r.cfg.Clients
	workers := make([]*workerResult, clients)
	var wg sync.WaitGroup
	for i := 0; i < clients; i++ {
		w := &workerResult{}
		workers[i] = w
		var delay time.Duration
		if r.cfg.Ramp > 0 && clients > 1 {
			delay = r.cfg.Ramp * time.Duration(i) / time.Duration(clients-1)
		}
		wg.Add(1)
		go func(index int, w *workerResult, delay time.Duration) {
			defer wg.Done()
			if delay > 0 {
				timer := time.NewTimer(delay)
				select {
				case <-runCtx.Done():
					timer.Stop()
					return
				case <-timer.C:
				}
			}
			if err := r.worker(runCtx, index, w); err != nil {
				r.setFatal(err)
				cancel()
			}
		}(i, w, delay)
	}
	wg.Wait()
	if clients == 0 && r.cfg.Duration > 0 {
		<-runCtx.Done()
	}
	cancel()
	<-sampleDone
	if r.cfg.Stats != nil {
		// Give the server a brief moment to reap closed sessions so the final
		// sample reflects post-run cleanup (used for leak/cleanup reporting).
		deadline := time.Now().Add(time.Second)
		for time.Now().Before(deadline) {
			pctx, pc := context.WithTimeout(context.Background(), 200*time.Millisecond)
			st, err := r.cfg.Stats.Collect(pctx)
			pc()
			if err == nil && st.ActiveSessions == 0 && st.TotalPlayers == 0 {
				break
			}
			time.Sleep(20 * time.Millisecond)
		}
		fctx, fc := context.WithTimeout(context.Background(), 2*time.Second)
		r.sampleOnce(fctx, &samples, &statsErrors)
		fc()
	}

	if fatal := r.getFatal(); fatal != nil {
		return nil, fatal
	}

	ended := time.Now()
	duration := ended.Sub(started).Seconds()
	if duration <= 0 {
		duration = 1e-9
	}
	report := r.buildReport(started, ended, duration, workers, samples, statsErrors)
	return report, nil
}

func (r *Runner) setFatal(err error) {
	r.fatalMu.Lock()
	if r.fatal == nil {
		r.fatal = err
	}
	r.fatalMu.Unlock()
}

func (r *Runner) getFatal() error {
	r.fatalMu.Lock()
	defer r.fatalMu.Unlock()
	return r.fatal
}

func (r *Runner) recordRoom(id string) {
	if id == "" {
		return
	}
	r.roomsMu.Lock()
	r.rooms[id] = struct{}{}
	r.roomsMu.Unlock()
}

func (r *Runner) addConnected(delta int64) {
	cur := r.current.Add(delta)
	if delta > 0 {
		for {
			peak := r.peak.Load()
			if cur <= peak || r.peak.CompareAndSwap(peak, cur) {
				break
			}
		}
	}
}

func (r *Runner) worker(ctx context.Context, index int, w *workerResult) error {
	backoff := 150 * time.Millisecond
	everConnected := false
	for {
		if ctx.Err() != nil {
			return nil
		}
		token, err := r.cfg.Tokens.Token(ctx, r.cfg.ClientOffset+index)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			if isFatalTokenError(err) {
				return fmt.Errorf("client %d token: %w", index, err)
			}
			w.connectErrors++
			w.recordError(err)
			if !r.sleepCtx(ctx, backoff) {
				return nil
			}
			backoff = nextBackoff(backoff)
			continue
		}
		c, err := r.dial(ctx, token)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			var hsErr *client.HandshakeError
			if errors.As(err, &hsErr) {
				return fmt.Errorf("client %d handshake rejected code=%d: %s", index, hsErr.Ack.ErrorCode, hsErr.Ack.Message)
			}
			w.connectErrors++
			w.recordError(err)
			if !r.sleepCtx(ctx, backoff) {
				return nil
			}
			backoff = nextBackoff(backoff)
			continue
		}
		backoff = 150 * time.Millisecond
		if everConnected {
			w.reconnects++
		}
		everConnected = true
		r.addConnected(1)
		sessErr := r.runSession(ctx, c, index, w)
		w.bytesSent += c.BytesSent()
		w.bytesReceived += c.BytesReceived()
		w.heartbeats += c.HeartbeatsReceived()
		_ = c.Close()
		r.addConnected(-1)
		if ctx.Err() != nil {
			return nil
		}
		if sessErr != nil {
			w.recordError(sessErr)
		}
		if r.cfg.DisableReconnect {
			return nil
		}
		w.disconnects++
		if !r.sleepCtx(ctx, 200*time.Millisecond) {
			return nil
		}
	}
}

func isFatalTokenError(err error) bool {
	// API auth registration/login failures are configuration errors; retrying
	// would spin forever. Context cancellation is handled by the caller.
	return err != nil && err != context.Canceled && err != context.DeadlineExceeded
}

func nextBackoff(d time.Duration) time.Duration {
	d *= 2
	if d > 2*time.Second {
		return 2 * time.Second
	}
	return d
}

func (r *Runner) sleepCtx(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (r *Runner) dial(ctx context.Context, token string) (*client.Client, error) {
	opts := client.Options{
		AccessToken:   token,
		ClientVersion: r.cfg.ClientVersion,
		RoomID:        r.cfg.RoomID,
	}
	dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	switch r.cfg.Transport {
	case "ws":
		return client.DialWebSocket(dialCtx, r.cfg.URL, opts)
	case "wt":
		opts.TLSConfig = &tls.Config{InsecureSkipVerify: r.cfg.InsecureSkipVerify}
		return client.DialWebTransport(dialCtx, r.cfg.URL, opts)
	default:
		return nil, fmt.Errorf("unknown transport %q", r.cfg.Transport)
	}
}

func (r *Runner) runSession(parent context.Context, c *client.Client, index int, w *workerResult) error {
	ack := c.Ack()
	if ack.Queued {
		room, err := r.waitRoomAssigned(parent, c)
		if err != nil {
			return err
		}
		r.recordRoom(room)
	} else {
		r.recordRoom(ack.RoomID)
	}

	sessCtx, cancel := context.WithCancel(parent)
	defer cancel()
	state := &sessionState{}
	errCh := make(chan error, 2)
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if err := r.recvLoop(sessCtx, c, state, w); err != nil && sessCtx.Err() == nil {
			select {
			case errCh <- err:
			default:
			}
		}
	}()
	go func() {
		defer wg.Done()
		if err := r.sendLoop(sessCtx, c, state, index, w); err != nil && sessCtx.Err() == nil {
			select {
			case errCh <- err:
			default:
			}
		}
	}()

	var err error
	select {
	case <-parent.Done():
	case err = <-errCh:
	}
	cancel()
	wg.Wait()
	if parent.Err() != nil {
		return nil
	}
	return err
}

func (r *Runner) waitRoomAssigned(ctx context.Context, c *client.Client) (string, error) {
	for {
		frame, err := c.Recv(ctx)
		if err != nil {
			return "", err
		}
		switch protocol.MessageTypeOf(frame) {
		case protocol.MessageEvent:
			ev, err := protocol.DecodeEvent(frame)
			if err != nil {
				return "", err
			}
			if ev.Kind == protocol.EventRoomAssigned {
				return ev.Text, nil
			}
		case protocol.MessageError:
			msg, _ := protocol.DecodeErrorMessage(frame)
			return "", fmt.Errorf("server error code=%d: %s", msg.Code, msg.Message)
		}
	}
}

func (r *Runner) sendLoop(ctx context.Context, c *client.Client, state *sessionState, index int, w *workerResult) error {
	interval := time.Second / time.Duration(r.cfg.InputHz)
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	var seq uint32
	for {
		select {
		case <-ctx.Done():
			return nil
		case <-ticker.C:
			seq++
			now := time.Now()
			in := buildClientInput(index, seq, r.cfg.InputHz)
			r.steerInput(&in, index, seq, state)
			state.store(seq, now)
			w.inputsSent++
			sendCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			err := c.SendInput(sendCtx, in)
			cancel()
			if err != nil {
				if ctx.Err() != nil {
					return nil
				}
				return fmt.Errorf("send input: %w", err)
			}
		}
	}
}

func (r *Runner) steerInput(in *protocol.ClientInput, index int, seq uint32, state *sessionState) {
	if len(r.steerTargets) == 0 {
		return
	}
	pos, ok := state.getPos()
	if !ok {
		return
	}
	var target mapbake.Vec3
	if index < len(r.steerTargets) {
		target = r.steerTargets[index]
	} else {
		target = r.steerTargets[index%len(r.steerTargets)]
	}
	// Deterministic per-client offset inside the objective radius so clients
	// spread around the point instead of stacking on one coordinate.
	phase := float64(index) * 0.61803398875
	ang := float64(index%16) / 16.0 * 2 * math.Pi
	ox := math.Cos(ang) * 22
	oz := math.Sin(ang) * 22
	tx, tz := target[0]+ox, target[2]+oz
	dx := tx - pos[0]
	dz := tz - pos[2]
	dist := math.Hypot(dx, dz)
	if dist > 6 {
		in.Yaw = math.Atan2(-dx, -dz)
		in.MoveX = 0
		in.MoveZ = -1
		in.Buttons |= protocol.ButtonSprint
	} else if len(r.steerPoints) > 0 {
		cp := r.steerPoints[index%len(r.steerPoints)]
		dx2 := cp[0] - pos[0]
		dz2 := cp[2] - pos[2]
		if math.Hypot(dx2, dz2) > 8 {
			in.Yaw = math.Atan2(-dx2, -dz2)
			in.MoveZ = -1
			in.Buttons |= protocol.ButtonSprint
		} else {
			theta := phase + float64(seq)/float64(r.cfg.InputHz)*0.6
			in.Yaw = math.Atan2(-math.Cos(theta), -math.Sin(theta))
			in.MoveX = 0.35
			in.MoveZ = -1
		}
	} else {
		// Orbit/wander near the target while keeping combat inputs active.
		theta := phase + float64(seq)/float64(r.cfg.InputHz)*0.6
		in.Yaw = math.Atan2(-math.Cos(theta), -math.Sin(theta))
		in.MoveX = 0.35
		in.MoveZ = -1
	}
}

func buildClientInput(index int, seq uint32, inputHz int) protocol.ClientInput {
	tickRate := 60.0
	clientTick := uint32(float64(seq)*tickRate/float64(inputHz)) + 1
	phase := float64(seq) / float64(inputHz)
	yaw := math.Mod(float64(index)*0.37+phase*0.15, 2*math.Pi)
	in := protocol.ClientInput{
		Seq:        seq,
		ClientTick: clientTick,
		Yaw:        yaw,
	}
	switch index % 4 {
	case 0:
		in.MoveZ = -1
		if index%8 == 0 {
			in.Buttons |= protocol.ButtonSprint
		}
	case 1:
		in.MoveX = 0.6
		in.MoveZ = -0.8
	case 2:
		in.Yaw = math.Mod(yaw+math.Pi/2, 2*math.Pi)
		in.MoveZ = -1
	default:
		in.MoveX = -0.5
		in.MoveZ = -0.5
	}
	if seq%45 < 3 {
		in.Buttons |= protocol.ButtonJump
	}
	if (seq+uint32(index))%15 == 0 {
		in.Buttons |= protocol.ButtonFire
	}
	if seq%10 == 0 {
		in.Buttons |= protocol.ButtonInteract
	}
	if seq%60 == 0 {
		in.Buttons |= protocol.ButtonReload
	}
	if seq%180 == 0 {
		in.Buttons |= protocol.ButtonADS
	}
	return in
}

func (r *Runner) recvLoop(ctx context.Context, c *client.Client, state *sessionState, w *workerResult) error {
	history := make(map[uint32]protocol.Snapshot)
	var lastSnapTick uint32
	var lastSnapAt time.Time
	respawnRequested := false
	for {
		frame, err := c.Recv(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return err
		}
		switch protocol.MessageTypeOf(frame) {
		case protocol.MessageEvent:
			ev, derr := protocol.DecodeEvent(frame)
			if derr == nil {
				switch ev.Kind {
				case protocol.EventRoomAssigned:
					r.recordRoom(ev.Text)
				case protocol.EventMatchEnded:
					w.matchEnded = true
					w.matchWinner = ev.ActorID
					w.matchReason = ev.Text
				}
			}
		case protocol.MessageMatchState:
			ms, derr := protocol.DecodeMatchState(frame)
			if derr != nil {
				w.decodeErrors++
				continue
			}
			if ms.Status == protocol.MatchStatusFinished {
				w.matchEnded = true
				w.matchWinner = ms.Winner
				w.matchReason = ms.Reason
			}
			if !ms.Dead {
				respawnRequested = false
				continue
			}
			if r.cfg.AutoRespawn && ms.CanRespawn && !respawnRequested {
				for _, sp := range ms.Spawns {
					if !sp.Available {
						continue
					}
					sendCtx, sendCancel := context.WithTimeout(ctx, time.Second)
					reqErr := c.SendRespawnRequest(sendCtx, protocol.RespawnRequest{SpawnID: sp.ID})
					sendCancel()
					if reqErr != nil && ctx.Err() == nil {
						return reqErr
					}
					respawnRequested = true
					w.respawnsSent++
					break
				}
			}
		case protocol.MessageError:
			msg, _ := protocol.DecodeErrorMessage(frame)
			return fmt.Errorf("server error code=%d: %s", msg.Code, msg.Message)
		case protocol.MessageSnapshot:
			tick, baseTick, herr := protocol.SnapshotHeader(frame)
			if herr != nil {
				w.decodeErrors++
				continue
			}
			var basePtr *protocol.Snapshot
			if baseTick != 0 {
				if base, ok := history[baseTick]; ok {
					basePtr = &base
				} else {
					w.decodeErrors++
					ackCtx, cancel := context.WithTimeout(ctx, time.Second)
					_ = c.SendSnapshotAck(ackCtx, protocol.SnapshotAck{Flags: protocol.SnapshotAckFlagKeyframeRequest})
					cancel()
					continue
				}
			}
			snap, derr := protocol.DecodeSnapshot(frame, basePtr)
			if derr != nil {
				w.decodeErrors++
				ackCtx, cancel := context.WithTimeout(ctx, time.Second)
				_ = c.SendSnapshotAck(ackCtx, protocol.SnapshotAck{Flags: protocol.SnapshotAckFlagKeyframeRequest})
				cancel()
				continue
			}
			if baseTick == 0 {
				w.keyframes++
			} else {
				w.deltas++
			}
			w.snapshots++
			history[snap.Tick] = snap
			if len(history) > 64 {
				for id := range history {
					if id+64 < snap.Tick {
						delete(history, id)
					}
				}
			}
			now := time.Now()
			if !lastSnapAt.IsZero() {
				w.snapshotInterval.observe(float64(now.Sub(lastSnapAt)) / float64(time.Millisecond))
			}
			lastSnapAt = now
			if lastSnapTick > 0 && tick > lastSnapTick {
				if delta := tick - lastSnapTick; delta > 6 {
					w.missed += uint64((delta - 1) / 6)
				}
			}
			lastSnapTick = tick
			ackCtx, cancel := context.WithTimeout(ctx, time.Second)
			ackErr := c.SendSnapshotAck(ackCtx, protocol.SnapshotAck{Tick: snap.Tick})
			cancel()
			if ackErr != nil {
				if ctx.Err() != nil {
					return nil
				}
				return fmt.Errorf("send snapshot ack: %w", ackErr)
			}
		case protocol.MessageAuthorityState:
			st, derr := protocol.DecodeAuthorityState(frame)
			if derr != nil {
				w.decodeErrors++
				continue
			}
			state.setPos(st.Pos.X, st.Pos.Y, st.Pos.Z)
			if latency, ok := state.consume(st.LastProcessedSeq, time.Now()); ok {
				w.inputLatency.observe(latency)
			}
		}
	}
}

func (r *Runner) sampleOnce(ctx context.Context, samples *[]serverSample, errs *int) {
	if r.cfg.Stats == nil {
		return
	}
	st, err := r.cfg.Stats.Collect(ctx)
	if err != nil {
		*errs = *errs + 1
		return
	}
	s := serverSample{
		t:              time.Now(),
		cpuSeconds:     st.Runtime.CPUSeconds,
		memoryBytes:    st.Runtime.MemoryBytes,
		txBytes:        st.TxBytes,
		rxBytes:        st.RxBytes,
		tickP95:        st.TickP95Ms,
		tickP99:        st.TickP99Ms,
		tickMax:        st.TickMaxMs,
		snapshotAvg:    st.SnapshotAvgBytes,
		snapshotMax:    st.SnapshotMaxBytes,
		goroutines:     st.Runtime.Goroutines,
		activeSessions: st.ActiveSessions,
		rooms:          append([]game.RoomStats(nil), st.Rooms...),
	}
	for _, room := range st.Rooms {
		s.roomTxBytes += room.TxBytes
	}
	*samples = append(*samples, s)
}

func (r *Runner) buildReport(started, ended time.Time, duration float64, workers []*workerResult, samples []serverSample, statsErrors int) *Report {
	report := &Report{
		Mode:            r.cfg.Mode,
		Transport:       r.cfg.Transport,
		URL:             r.cfg.URL,
		RoomIDRequested: r.cfg.RoomID,
		AuthMode:        r.cfg.AuthMode,
		RoomPreset:      r.cfg.Preset,
		ClientVersion:   r.cfg.ClientVersion,
		ClientsTarget:   r.cfg.Clients,
		ClientsPeak:     int(r.peak.Load()),
		SimBots:         r.cfg.SimBots,
		InputHz:         r.cfg.InputHz,
		RampSeconds:     r.cfg.Ramp.Seconds(),
		StartedAt:       started,
		EndedAt:         ended,
		DurationSeconds: duration,
	}
	if r.cfg.AuthMode == "" {
		report.AuthMode = "jwt-key"
	}

	// Client-side aggregation.
	latencyTrackers := make([]*tracker, 0, len(workers))
	intervalTrackers := make([]*tracker, 0, len(workers))
	for _, w := range workers {
		latencyTrackers = append(latencyTrackers, &w.inputLatency)
		intervalTrackers = append(intervalTrackers, &w.snapshotInterval)
		report.Client.InputsSent += w.inputsSent
		report.Client.SnapshotsReceived += w.snapshots
		report.Client.KeyframesReceived += w.keyframes
		report.Client.DeltasReceived += w.deltas
		report.Client.DecodeErrors += w.decodeErrors
		report.Client.MissedSnapshotsApprox += w.missed
		report.Client.Reconnects += w.reconnects
		report.Client.ConnectErrors += w.connectErrors
		report.Client.Disconnects += w.disconnects
		report.Client.Errors += w.errors
		report.Client.HeartbeatsReceived += w.heartbeats
		report.Client.BytesSent += w.bytesSent
		report.Client.BytesReceived += w.bytesReceived
		report.Client.RespawnsSent += w.respawnsSent
		if w.matchEnded {
			report.Client.MatchEnded = true
			report.Client.MatchWinner = w.matchWinner
			report.Client.MatchReason = w.matchReason
		}
		if report.Client.FirstError == "" && w.firstError != "" {
			report.Client.FirstError = w.firstError
		}
	}
	report.Client.InputLatencyMs = mergeTrackers(latencyTrackers)
	report.Client.SnapshotIntervalMs = mergeTrackers(intervalTrackers)
	denom := report.Client.SnapshotsReceived + report.Client.MissedSnapshotsApprox
	if denom > 0 {
		report.Client.SnapshotLossPct = 100 * float64(report.Client.MissedSnapshotsApprox) / float64(denom)
	}
	if report.ClientsTarget > 0 {
		report.Client.ReconnectRatePerClient = float64(report.Client.Reconnects) / float64(report.ClientsTarget)
	}
	report.Client.BytesSentPerSec = float64(report.Client.BytesSent) / duration
	report.Client.BytesReceivedPerSec = float64(report.Client.BytesReceived) / duration
	report.Client.UpMbps = report.Client.BytesSentPerSec * 8 / 1e6
	report.Client.DownMbps = report.Client.BytesReceivedPerSec * 8 / 1e6

	r.roomsMu.Lock()
	for room := range r.rooms {
		report.Client.AssignedRooms = append(report.Client.AssignedRooms, room)
	}
	r.roomsMu.Unlock()
	sort.Strings(report.Client.AssignedRooms)

	report.Server = summarizeServer(samples, statsErrors, duration)
	report.evaluateBudget(r.cfg.BudgetLimits)
	return report
}

func summarizeServer(samples []serverSample, statsErrors int, duration float64) ServerReport {
	out := ServerReport{Available: len(samples) > 0, Samples: len(samples), StatsErrors: statsErrors}
	if len(samples) == 0 {
		return out
	}
	first := samples[0]
	last := samples[len(samples)-1]
	out.TickP95Ms = last.tickP95
	out.TickP99Ms = last.tickP99
	out.TickMaxMs = last.tickMax
	out.SnapshotAvgBytes = last.snapshotAvg
	out.GoroutinesLast = last.goroutines
	out.ActiveSessionsLast = last.activeSessions
	out.RoomsLast = last.rooms
	out.SnapshotMaxBytes = last.snapshotMax

	var memSum float64
	for i, s := range samples {
		if s.tickP95 > out.TickP95MaxMs {
			out.TickP95MaxMs = s.tickP95
		}
		if s.tickP99 > out.TickP99MaxMs {
			out.TickP99MaxMs = s.tickP99
		}
		if s.tickMax > out.TickMaxMs {
			out.TickMaxMs = s.tickMax
		}
		if s.snapshotAvg > out.SnapshotAvgBytesMax {
			out.SnapshotAvgBytesMax = s.snapshotAvg
		}
		if s.snapshotMax > out.SnapshotMaxBytes {
			out.SnapshotMaxBytes = s.snapshotMax
		}
		if s.goroutines > out.GoroutinesMax {
			out.GoroutinesMax = s.goroutines
		}
		mb := float64(s.memoryBytes) / (1024 * 1024)
		memSum += mb
		if mb > out.MemoryPeakMB {
			out.MemoryPeakMB = mb
		}
		if i > 0 {
			dt := s.t.Sub(samples[i-1].t).Seconds()
			// Skip tiny intervals (e.g. final sample right after a ticker
			// sample) that would otherwise produce noisy peak rates.
			if dt >= 0.05 {
				prev := samples[i-1]
				if s.txBytes >= prev.txBytes {
					rate := float64(s.txBytes-prev.txBytes) / dt
					mbps := rate * 8 / 1e6
					if mbps > out.TxPeakMbps {
						out.TxPeakMbps = mbps
					}
				}
				if s.rxBytes >= prev.rxBytes {
					rate := float64(s.rxBytes-prev.rxBytes) / dt
					mbps := rate * 8 / 1e6
					if mbps > out.RxPeakMbps {
						out.RxPeakMbps = mbps
					}
				}
				if s.cpuSeconds >= prev.cpuSeconds {
					cores := (s.cpuSeconds - prev.cpuSeconds) / dt
					if cores > out.CPUPeakCores {
						out.CPUPeakCores = cores
					}
				}
			}
		}
	}
	out.MemoryAvgMB = memSum / float64(len(samples))
	out.MemoryFirstMB = float64(first.memoryBytes) / (1024 * 1024)
	out.MemoryLastMB = float64(last.memoryBytes) / (1024 * 1024)

	// Memory growth baseline: sample after the first ~10% of the run (skips
	// connection ramp allocations), falling back to the first sample.
	baseline := first
	warmThreshold := first.t.Add(time.Duration(duration * 0.1 * float64(time.Second)))
	for _, s := range samples {
		if !s.t.Before(warmThreshold) {
			baseline = s
			break
		}
	}
	out.MemoryBaselineMB = float64(baseline.memoryBytes) / (1024 * 1024)
	growth := out.MemoryLastMB - out.MemoryBaselineMB
	if growth < 0 {
		growth = 0
	}
	out.MemoryGrowthMB = growth
	if out.MemoryBaselineMB > 0 {
		out.MemoryGrowthPct = 100 * growth / out.MemoryBaselineMB
	}

	elapsed := last.t.Sub(first.t).Seconds()
	if elapsed > 1e-6 {
		if last.txBytes >= first.txBytes {
			rate := float64(last.txBytes-first.txBytes) / elapsed
			out.TxAvgBytesPerSec = rate
			out.TxAvgMbps = rate * 8 / 1e6
		}
		if last.rxBytes >= first.rxBytes {
			rate := float64(last.rxBytes-first.rxBytes) / elapsed
			out.RxAvgBytesPerSec = rate
			out.RxAvgMbps = rate * 8 / 1e6
		}
		if last.roomTxBytes >= first.roomTxBytes {
			out.TxAvgMbpsRoom = float64(last.roomTxBytes-first.roomTxBytes) / elapsed * 8 / 1e6
		}
		if last.cpuSeconds >= first.cpuSeconds {
			out.CPUAvgCores = (last.cpuSeconds - first.cpuSeconds) / elapsed
		}
	}
	if out.CPUAvgCores < 0 {
		out.CPUAvgCores = 0
	}
	if out.CPUPeakCores < out.CPUAvgCores {
		out.CPUPeakCores = out.CPUAvgCores
	}
	out.CPUAvgPercent = out.CPUAvgCores * 100
	out.CPUPeakPercent = out.CPUPeakCores * 100
	return out
}
