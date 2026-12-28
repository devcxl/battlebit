package game

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/devcxl/battlebit/server/internal/aoi"
	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/matches"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
	"github.com/devcxl/battlebit/server/internal/rules"
	"github.com/devcxl/battlebit/server/internal/voice"
)

// Room wraps the authoritative simulation with session membership, the fixed
// 60Hz tick goroutine and reliable event broadcasts, plus official room pool
// capacity/lifecycle metadata.
type Room struct {
	name       string
	mapName    string
	mode       string
	maxPlayers int

	sim *simroom.Room

	mu         sync.Mutex
	members    map[uint32]*Session
	joined     map[uint32]bool
	emptySince time.Time
	started    bool
	closed     bool
	stopCh     chan struct{}
	doneCh     chan struct{}

	bots       []botState
	tickStats  *tickHistogram
	txBytes    atomic.Uint64
	txMessages atomic.Uint64

	voiceMu     sync.Mutex
	voiceActive map[uint32]time.Time
	voiceCfg    voice.Config

	reporter      *matchReporter
	matchStartMu  sync.Mutex
	matchStarted  time.Time
	matchReported bool
}

type botState struct {
	playerID uint32
	seq      uint32
}

func newRoom(tmpl RoomTemplate, name, mapPath, weaponsPath, rulesPath string, rulesCfg rules.Config, destructionPath string, destructionCfg destruction.Config, classesPath, medicalPath string, medicalCfg medical.Config, seed int64, placeholders int, inputLimits simroom.InputLimits, aoiCfg aoi.Config, chatCfg simroom.ChatConfig, markerCfg simroom.MarkerConfig, voiceCfg voice.Config, reporter *matchReporter) (*Room, error) {
	sim, err := simroom.New(simroom.Config{
		Name:            name,
		Seed:            seed,
		MapPath:         mapPath,
		WeaponsPath:     weaponsPath,
		RulesPath:       rulesPath,
		Rules:           rulesCfg,
		DestructionPath: destructionPath,
		Destruction:     destructionCfg,
		ClassesPath:     classesPath,
		MedicalPath:     medicalPath,
		Medical:         medicalCfg,
		Placeholders:    placeholders,
		Input:           inputLimits,
		AOI:             aoiCfg,
		Chat:            chatCfg,
		Marker:          markerCfg,
	})
	if err != nil {
		return nil, err
	}
	room := &Room{
		name:        name,
		mapName:     tmpl.Map,
		mode:        tmpl.Mode,
		maxPlayers:  tmpl.MaxPlayers,
		sim:         sim,
		members:     make(map[uint32]*Session),
		joined:      make(map[uint32]bool),
		voiceActive: make(map[uint32]time.Time),
		voiceCfg:    voice.NormalizeConfig(voiceCfg),
		emptySince:  time.Now(),
		stopCh:      make(chan struct{}),
		doneCh:      make(chan struct{}),
		tickStats:   newTickHistogram(4096),
		reporter:    reporter,
	}
	for i := 0; i < tmpl.Bots; i++ {
		id, err := sim.Join()
		if err != nil {
			return nil, err
		}
		room.bots = append(room.bots, botState{playerID: id})
	}
	if len(room.bots) > 0 {
		room.started = true
		go room.tickLoop()
	}
	return room, nil
}

// Name returns the room name.
func (r *Room) Name() string { return r.name }

func (r *Room) ensureStartedLocked() {
	if r.started {
		return
	}
	r.started = true
	go r.tickLoop()
}

func (r *Room) tickLoop() {
	defer close(r.doneCh)
	ticker := time.NewTicker(time.Second / 60)
	defer ticker.Stop()
	var tick uint32
	for {
		select {
		case <-r.stopCh:
			return
		case <-ticker.C:
			start := time.Now()
			tick++
			if len(r.bots) > 0 && tick%3 == 0 {
				r.submitBotInputs(tick)
			}
			frames := r.sim.Step()
			r.dispatch(frames)
			r.checkMatchReport()
			r.tickStats.record(time.Since(start))
		}
	}
}

// submitBotInputs generates deterministic 20Hz inputs for local bot players.
// Bots never touch the network; they only exercise the authoritative
// simulation and snapshot encoding, mirroring the spec's in-room simulation
// mode.
func (r *Room) submitBotInputs(tick uint32) {
	for i := range r.bots {
		b := &r.bots[i]
		b.seq++
		in := botInput(i, tick, b.seq)
		_ = r.sim.SubmitInput(b.playerID, in)
	}
}

func botInput(index int, tick, seq uint32) protocol.ClientInput {
	phase := float64(tick) / 60.0
	angle := float64(index)*0.37 + phase*0.15
	in := protocol.ClientInput{
		Seq:        seq,
		ClientTick: tick,
		Yaw:        math.Mod(angle, 2*math.Pi),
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
		in.Yaw = math.Mod(angle+math.Pi/2, 2*math.Pi)
		in.MoveZ = -1
	default:
		in.MoveX = -0.5
		in.MoveZ = -0.5
	}
	if tick%90 < 6 {
		in.Buttons |= protocol.ButtonJump
	}
	if (tick+uint32(index))%30 == 0 {
		in.Buttons |= protocol.ButtonFire
	}
	if tick%120 == uint32(index%120) {
		in.Buttons |= protocol.ButtonInteract
	}
	if tick%180 < 3 {
		in.Buttons |= protocol.ButtonCrouch
	}
	return in
}

func (r *Room) dispatch(frames []simroom.Outbound) {
	if len(frames) == 0 {
		return
	}
	r.mu.Lock()
	targets := make(map[uint32]*Session, len(r.members))
	for id, s := range r.members {
		if r.joined[id] {
			targets[id] = s
		}
	}
	r.mu.Unlock()
	const sendTimeout = 100 * time.Millisecond
	for _, f := range frames {
		sess := targets[f.PlayerID]
		if sess == nil {
			continue
		}
		var err error
		if f.Reliable {
			err = sess.sendReliableTimeout(f.Data, sendTimeout)
		} else {
			err = sess.sendDatagramTimeout(f.Data, sendTimeout)
		}
		if err == nil {
			r.txBytes.Add(uint64(len(f.Data)))
			r.txMessages.Add(1)
		}
	}
}

// reserve adds a session if capacity allows: it validates/allocates a stable
// entity slot from the simulation and reserves the room member without
// broadcasting PlayerJoined. Callers must hold the pool lock so capacity and
// queue decisions are atomic. A loadout validation error is returned separately
// from capacity failures (ok=false, err!=nil).
func (r *Room) reserve(s *Session, loadout classes.Loadout, hasLoadout bool) (bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if hasLoadout {
		if err := r.sim.ValidateLoadout(loadout); err != nil {
			return false, err
		}
	}
	if r.closed || len(r.members) >= r.maxPlayers {
		return false, nil
	}
	uid, _ := strconv.ParseInt(s.UserID(), 10, 64)
	var (
		id  uint32
		err error
	)
	if hasLoadout {
		id, err = r.sim.JoinWithUserAndLoadout(uid, loadout)
	} else {
		id, err = r.sim.JoinWithUser(uid)
	}
	if err != nil {
		return false, err
	}
	s.playerID.Store(id)
	r.members[id] = s
	r.joined[id] = false
	r.emptySince = time.Time{}
	r.matchStartMu.Lock()
	if r.matchStarted.IsZero() {
		r.matchStarted = time.Now()
	}
	r.matchStartMu.Unlock()
	r.ensureStartedLocked()
	return true, nil
}

// checkMatchReport enqueues the finished match report once per room. It never
// blocks the tick goroutine; delivery/retries happen in matchReporter.
func (r *Room) checkMatchReport() {
	if r.reporter == nil {
		return
	}
	res := r.sim.MatchResult()
	if res.Status != rules.StatusFinished {
		return
	}
	r.matchStartMu.Lock()
	if r.matchReported {
		r.matchStartMu.Unlock()
		return
	}
	r.matchReported = true
	started := r.matchStarted
	r.matchStartMu.Unlock()
	if started.IsZero() {
		started = time.Now()
	}
	ended := time.Now()
	participants := r.sim.MatchParticipants()
	report := matches.MatchReport{
		MatchID:      fmt.Sprintf("%s-%d", r.name, started.UTC().UnixMilli()),
		Map:          r.mapName,
		Mode:         r.mode,
		Winner:       uint8(res.Winner),
		Reason:       res.Reason,
		BlueTickets:  res.BlueTickets,
		RedTickets:   res.RedTickets,
		DurationMs:   int64(math.Round(res.ElapsedSeconds * 1000)),
		StartedAt:    started.UTC(),
		EndedAt:      ended.UTC(),
		Participants: make([]matches.ParticipantReport, 0, len(participants)),
	}
	for _, p := range participants {
		report.Participants = append(report.Participants, matches.ParticipantReport{
			UserID:   p.UserID,
			Team:     p.Team,
			Class:    p.Class,
			Kills:    p.Kills,
			Deaths:   p.Deaths,
			Score:    p.Score,
			Captures: p.Captures,
		})
	}
	r.reporter.Submit(report)
}

func (r *Room) hasSpace() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return !r.closed && len(r.members) < r.maxPlayers
}

// announceJoin marks a reserved member as joined and broadcasts PlayerJoined to
// all joined members. Members reserved before their HandshakeAck is written are
// not exposed to broadcasts until they are announced.
func (r *Room) announceJoin(playerID uint32) {
	r.mu.Lock()
	if _, ok := r.members[playerID]; !ok {
		r.mu.Unlock()
		return
	}
	r.joined[playerID] = true
	members := make([]*Session, 0, len(r.members))
	for id, m := range r.members {
		if r.joined[id] {
			members = append(members, m)
		}
	}
	r.mu.Unlock()

	frame := protocol.EncodeEvent(protocol.Event{
		Kind:    protocol.EventPlayerJoined,
		ActorID: playerID,
	})
	for _, m := range members {
		_ = m.sendReliable(frame)
	}
}

// removeMember removes a session, frees its simulation slot and returns the
// remaining joined members. The caller broadcasts PlayerLeft after releasing
// locks.
func (r *Room) removeMember(playerID uint32, now time.Time) ([]*Session, bool) {
	if playerID == 0 {
		return nil, false
	}
	r.mu.Lock()
	if _, ok := r.members[playerID]; !ok {
		r.mu.Unlock()
		return nil, false
	}
	delete(r.members, playerID)
	delete(r.joined, playerID)
	r.voiceMu.Lock()
	delete(r.voiceActive, playerID)
	r.voiceMu.Unlock()
	if len(r.members) == 0 {
		r.emptySince = now
	}
	members := make([]*Session, 0, len(r.members))
	for id, m := range r.members {
		if r.joined[id] {
			members = append(members, m)
		}
	}
	r.mu.Unlock()

	r.sim.Leave(playerID)
	return members, true
}

func (r *Room) recordInput(playerID uint32, in protocol.ClientInput) error {
	return r.sim.SubmitInput(playerID, in)
}

func (r *Room) ackSnapshot(playerID, tick uint32, keyframeRequest bool) {
	r.sim.AckSnapshot(playerID, tick, keyframeRequest)
}

func (r *Room) requestRespawn(playerID uint32, spawnID string) error {
	return r.sim.RequestRespawn(playerID, spawnID)
}

func (r *Room) requestLoadout(playerID uint32, req classes.Loadout) error {
	return r.sim.RequestLoadout(playerID, req)
}

func (r *Room) requestSquad(playerID uint32, action uint32, squadID string) error {
	return r.sim.RequestSquad(playerID, action, squadID)
}

func (r *Room) requestMedicalAction(playerID uint32, action, targetID uint32) error {
	return r.sim.RequestMedicalAction(playerID, action, targetID)
}

func (r *Room) requestSquadBeacon(playerID uint32, req protocol.BeaconRequest) error {
	return r.sim.RequestSquadBeacon(playerID, req)
}

func (r *Room) requestVehicleCommand(playerID uint32, cmd protocol.VehicleCommand) error {
	return r.sim.RequestVehicleCommand(playerID, cmd)
}

func (r *Room) requestToolCommand(playerID uint32, cmd protocol.ToolCommand) error {
	return r.sim.RequestToolCommand(playerID, cmd)
}

func (r *Room) requestChat(playerID, channel uint32, text string) error {
	return r.sim.RequestChat(playerID, channel, text)
}

func (r *Room) requestMarker(playerID uint32, req protocol.MarkerRequest) error {
	return r.sim.RequestMarker(playerID, req)
}

func (r *Room) requestPlaceablesCommand(playerID uint32, cmd protocol.PlaceablesCommand) error {
	return r.sim.RequestPlaceablesCommand(playerID, cmd)
}

func (r *Room) requestSpecialCommand(playerID uint32, cmd protocol.SpecialCommand) error {
	return r.sim.RequestSpecialCommand(playerID, cmd)
}

func (r *Room) requestReconCommand(playerID uint32, cmd protocol.ReconCommand) error {
	return r.sim.RequestReconCommand(playerID, cmd)
}

func (r *Room) memberCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.members)
}

func (r *Room) hasBots() bool { return len(r.bots) > 0 }

func (r *Room) emptySinceTime() time.Time {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.emptySince
}

func (r *Room) stats() roomStats {
	simStats := r.sim.Stats()
	r.mu.Lock()
	players := len(r.members)
	status := "open"
	switch {
	case players == 0:
		status = "empty"
	case players >= r.maxPlayers:
		status = "full"
	}
	r.mu.Unlock()
	return roomStats{
		ID:         r.name,
		Name:       r.name,
		Map:        r.mapName,
		Mode:       r.mode,
		Players:    players,
		MaxPlayers: r.maxPlayers,
		Status:     status,
		Inputs:     simStats.Inputs,
		Rejected:   simStats.Rejected,
		Tick:       simStats.Tick,
	}
}

// Simulation exposes the underlying room simulation (used by tests).
func (r *Room) Simulation() *simroom.Room { return r.sim }

func (r *Room) close() {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return
	}
	r.closed = true
	started := r.started
	r.mu.Unlock()
	if started {
		close(r.stopCh)
		<-r.doneCh
	}
}

type roomStats struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	Map        string `json:"map"`
	Mode       string `json:"mode"`
	Players    int    `json:"players"`
	MaxPlayers int    `json:"maxPlayers"`
	Status     string `json:"status"`
	Queue      int    `json:"queue"`
	Bots       int    `json:"bots,omitempty"`
	Inputs     uint64 `json:"inputs"`
	Rejected   uint64 `json:"rejected,omitempty"`
	Tick       uint32 `json:"tick,omitempty"`
}

// tickHistogram keeps a bounded ring of recent tick durations and computes
// percentiles on demand for the stats endpoint.
type tickHistogram struct {
	mu      sync.Mutex
	samples []time.Duration
	idx     int
	filled  bool
	count   uint64
}

func newTickHistogram(capacity int) *tickHistogram {
	if capacity <= 0 {
		capacity = 1024
	}
	return &tickHistogram{samples: make([]time.Duration, capacity)}
}

func (h *tickHistogram) record(d time.Duration) {
	h.mu.Lock()
	h.samples[h.idx] = d
	h.idx++
	if h.idx >= len(h.samples) {
		h.idx = 0
		h.filled = true
	}
	h.count++
	h.mu.Unlock()
}

func (h *tickHistogram) snapshot() TickStats {
	h.mu.Lock()
	n := h.idx
	if h.filled {
		n = len(h.samples)
	}
	buf := append([]time.Duration(nil), h.samples[:n]...)
	count := h.count
	h.mu.Unlock()
	out := TickStats{Count: count}
	if len(buf) == 0 {
		return out
	}
	sortDurations(buf)
	out.MinMs = durationMs(buf[0])
	out.MaxMs = durationMs(buf[len(buf)-1])
	var sum float64
	for _, d := range buf {
		sum += durationMs(d)
	}
	out.AvgMs = sum / float64(len(buf))
	out.P50Ms = durationMs(percentileDuration(buf, 0.50))
	out.P95Ms = durationMs(percentileDuration(buf, 0.95))
	out.P99Ms = durationMs(percentileDuration(buf, 0.99))
	return out
}

func sortDurations(in []time.Duration) {
	// insertion sort is fine for small windows; use sort.Slice for large ones.
	if len(in) > 32 {
		sort.Slice(in, func(i, j int) bool { return in[i] < in[j] })
		return
	}
	for i := 1; i < len(in); i++ {
		for j := i; j > 0 && in[j] < in[j-1]; j-- {
			in[j], in[j-1] = in[j-1], in[j]
		}
	}
}

func percentileDuration(sorted []time.Duration, q float64) time.Duration {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil(q*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

func durationMs(d time.Duration) float64 {
	return float64(d) / float64(time.Millisecond)
}

func (r *Room) detailedStats(queue int) RoomStats {
	simStats := r.sim.Stats()
	r.mu.Lock()
	players := len(r.members)
	status := "open"
	switch {
	case players == 0:
		status = "empty"
	case players >= r.maxPlayers:
		status = "full"
	}
	r.mu.Unlock()
	tick := r.tickStats.snapshot()
	var avgSnap float64
	if simStats.SnapshotFrames > 0 {
		avgSnap = float64(simStats.SnapshotBytes) / float64(simStats.SnapshotFrames)
	}
	return RoomStats{
		ID:               r.name,
		Name:             r.name,
		Map:              r.mapName,
		Mode:             r.mode,
		Players:          players,
		Bots:             len(r.bots),
		MaxPlayers:       r.maxPlayers,
		Status:           status,
		Queue:            queue,
		Inputs:           simStats.Inputs,
		Rejected:         simStats.Rejected,
		Tick:             simStats.Tick,
		TickMs:           tick,
		TxBytes:          r.txBytes.Load(),
		TxMessages:       r.txMessages.Load(),
		OutboundFrames:   simStats.OutboundFrames,
		OutboundBytes:    simStats.OutboundBytes,
		SnapshotFrames:   simStats.SnapshotFrames,
		SnapshotBytes:    simStats.SnapshotBytes,
		SnapshotMaxBytes: simStats.SnapshotMaxBytes,
		SnapshotAvgBytes: avgSnap,
		AuthorityFrames:  simStats.AuthorityFrames,
	}
}
