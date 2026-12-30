package game

import (
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/devcxl/battlebit/server/internal/aoi"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/protocol"
	simroom "github.com/devcxl/battlebit/server/internal/room"
	"github.com/devcxl/battlebit/server/internal/rules"
	"github.com/devcxl/battlebit/server/internal/voice"
)

// FullPolicy controls what happens when every official room is full.
type FullPolicy string

const (
	// FullPolicyQueue puts the player into a FIFO waiting queue.
	FullPolicyQueue FullPolicy = "queue"
	// FullPolicyNewRoom creates another room up to MaxRooms, then queues.
	FullPolicyNewRoom FullPolicy = "new_room"
)

// Official room presets. Both are configurable and can be overridden through
// environment variables or Config.RoomPool.
const (
	// RoomPresetDebug400m keeps the legacy 400m map as a <=32 player debug room.
	RoomPresetDebug400m = "debug-400m"
	// RoomPresetConquest256 is the official 128v128 (256-player) conquest room
	// on the 2km saltline map.
	RoomPresetConquest256 = "conquest-256"
	// RoomPresetGolden is the compact 2-minute golden-path quick-play mode on
	// the golden-frontline map: close spawns, dense cover, 8 bots per team and
	// short 5-minute / 120-ticket rules. Existing presets are unchanged.
	RoomPresetGolden = "golden"
	// TrainingRoomID is the reserved requested room id that lazily creates the
	// optional training-400m practice room (separate from official rooms).
	TrainingRoomID = "training"
)

const (
	legacyDebugMap        = "training-400m"
	officialConquestMap   = "saltline-2km"
	goldenFrontlineMap    = "golden-frontline"
	conquest256Mode       = "conquest-256"
	goldenMode            = "golden"
	legacyDebugMaxPlayers = 32
	officialConquestMax   = 256
	trainingMaxPlayers    = 8
	trainingBotsPerTeam   = 2
	goldenMaxPlayers      = 16
	goldenBotsPerTeam     = 8
)

// Golden path quick-play rule parameters (only applied to the golden preset;
// rules.json defaults and conquest-256 / debug-400m keep 500 tickets / 30 min).
const (
	goldenInitialTickets    = 120
	goldenMatchDurationSecs = 300
	goldenRespawnDelaySecs  = 3
	goldenCaptureRate       = 0.125
)

// RoomTemplate configures an official room pool template.
type RoomTemplate struct {
	Map               string
	MapPath           string // optional collision package path override
	Mode              string
	MaxPlayers        int
	FullPolicy        FullPolicy
	MaxRooms          int
	InitialRooms      int
	EmptyReclaimDelay time.Duration
	// Bots enables the in-room no-network simulation mode: each room spawns
	// Bots local simulation players that generate deterministic AI inputs every
	// tick, used to benchmark simulation CPU without any network traffic.
	// When Bots > 0 it takes precedence over BotsPerTeam auto-fill.
	Bots int
	// BotsPerTeam keeps each team filled with up to N server-authoritative AI
	// bots (yielding as human players join that team). Official conquest-256
	// rooms default to 6 per team (12 total); 0 disables auto-fill.
	BotsPerTeam int
	// Rules overlays non-zero Conquest rule fields for this template on top of
	// the global rules file/env config (env GAME_* overrides still win).
	Rules rules.Config
	// BotTuning overrides bot AI aggression/timing for this template; zero
	// fields keep the baseline solo-bot tuning.
	BotTuning simroom.BotTuning
}

// RoomPoolConfig configures room lifecycle management.
type RoomPoolConfig struct {
	Template RoomTemplate
	// Training optionally configures a dedicated training-400m practice room
	// created on demand when a client requests room id "training". It is not
	// part of quick-join order, official capacity or the 256-player preset.
	// Zero Map disables the training room.
	Training             RoomTemplate
	IDPrefix             string
	ReclaimCheckInterval time.Duration
}

// DefaultTrainingRoomTemplate returns the optional training-400m practice room
// template: existing debug map, conquest rules, 8 slots, 2 bots per team for
// immediate shooting targets. Formal 30-minute/500-ticket rules stay unchanged.
func DefaultTrainingRoomTemplate() RoomTemplate {
	return RoomTemplate{
		Map:               legacyDebugMap,
		Mode:              "conquest",
		MaxPlayers:        trainingMaxPlayers,
		FullPolicy:        FullPolicyQueue,
		MaxRooms:          1,
		InitialRooms:      0,
		EmptyReclaimDelay: 30 * time.Second,
		BotsPerTeam:       trainingBotsPerTeam,
	}
}

// DefaultRoomPoolConfig returns the default official room pool configuration:
// one training-400m conquest debug room with 32 slots, queue-on-full and 30s
// empty-room reclaim delay.
func DefaultRoomPoolConfig() RoomPoolConfig {
	return RoomPoolConfig{
		Template: RoomTemplate{
			Map:               legacyDebugMap,
			Mode:              "conquest",
			MaxPlayers:        legacyDebugMaxPlayers,
			FullPolicy:        FullPolicyQueue,
			MaxRooms:          8,
			InitialRooms:      1,
			EmptyReclaimDelay: 30 * time.Second,
		},
		Training: DefaultTrainingRoomTemplate(),
		IDPrefix: "room",
	}
}

// DefaultConquest256RoomPoolConfig returns the official 128v128 (256-player)
// Conquest room template on saltline-2km. It expands rooms up to MaxRooms
// before queueing; map path is resolved from shared/maps/<map>/baked.
func DefaultConquest256RoomPoolConfig() RoomPoolConfig {
	return RoomPoolConfig{
		Template: RoomTemplate{
			Map:               officialConquestMap,
			Mode:              conquest256Mode,
			MaxPlayers:        officialConquestMax,
			FullPolicy:        FullPolicyNewRoom,
			MaxRooms:          4,
			InitialRooms:      1,
			EmptyReclaimDelay: 30 * time.Second,
			BotsPerTeam:       6,
		},
		Training: DefaultTrainingRoomTemplate(),
		IDPrefix: "room",
	}
}

// DefaultGoldenRoomPoolConfig returns the compact quick-play golden-path
// preset: golden-frontline map, 16 slots, 8 bots per team and short 5-minute
// / 120-ticket rules with a 3s respawn delay. It is opt-in via
// GAME_ROOM_PRESET=golden; debug-400m/conquest-256 defaults are untouched.
func DefaultGoldenRoomPoolConfig() RoomPoolConfig {
	return RoomPoolConfig{
		Template: RoomTemplate{
			Map:               goldenFrontlineMap,
			Mode:              goldenMode,
			MaxPlayers:        goldenMaxPlayers,
			FullPolicy:        FullPolicyQueue,
			MaxRooms:          1,
			InitialRooms:      1,
			EmptyReclaimDelay: 30 * time.Second,
			BotsPerTeam:       goldenBotsPerTeam,
			Rules: rules.Config{
				InitialTickets:               goldenInitialTickets,
				MatchDurationSeconds:         goldenMatchDurationSecs,
				TicketBleedPerPointPerSecond: 0.5,
				DeathTicketCost:              1,
				CaptureRatePerSecond:         goldenCaptureRate,
				ExtraPlayerCaptureBonus:      0.5,
				MaxCaptureSpeedMultiplier:    2,
				RespawnDelaySeconds:          goldenRespawnDelaySecs,
				TieRule:                      rules.TieRuleDraw,
			},
			BotTuning: simroom.BotTuning{
				SenseRange:              80,
				AimErrorYaw:             0.065,
				AimErrorPitch:           0.040,
				GiveUpSeconds:           6,
				ReactionMinSeconds:      0.35,
				ReactionJitterSeconds:   0.40,
				BurstCycleMinSeconds:    0.85,
				BurstCycleJitterSeconds: 0.45,
				BurstOnMinSeconds:       0.28,
				BurstOnJitterSeconds:    0.16,
				SprintMinDistance:       15,
				ObjectiveInsideRatio:    0.35,
				SpawnProtectionSeconds:  2.0,
				SpawnSafeRadius:         12,
			},
		},
		Training: DefaultTrainingRoomTemplate(),
		IDPrefix: "room",
	}
}

// RoomPoolConfigForPreset returns the named official preset configuration.
func RoomPoolConfigForPreset(preset string) (RoomPoolConfig, error) {
	switch preset {
	case "", RoomPresetDebug400m:
		return DefaultRoomPoolConfig(), nil
	case RoomPresetConquest256:
		return DefaultConquest256RoomPoolConfig(), nil
	case RoomPresetGolden:
		return DefaultGoldenRoomPoolConfig(), nil
	default:
		return RoomPoolConfig{}, fmt.Errorf("unknown room preset %q (want %s, %s or %s)", preset, RoomPresetDebug400m, RoomPresetConquest256, RoomPresetGolden)
	}
}

func (c RoomPoolConfig) normalize() (RoomPoolConfig, error) {
	def := DefaultRoomPoolConfig()
	if c.Template.Map == "" {
		c.Template.Map = def.Template.Map
	}
	if c.Template.Mode == "" {
		c.Template.Mode = def.Template.Mode
	}
	if c.Template.MaxPlayers == 0 {
		c.Template.MaxPlayers = def.Template.MaxPlayers
	}
	if c.Template.FullPolicy == "" {
		c.Template.FullPolicy = def.Template.FullPolicy
	}
	if c.Template.MaxRooms == 0 {
		c.Template.MaxRooms = def.Template.MaxRooms
	}
	if c.Template.InitialRooms == 0 {
		c.Template.InitialRooms = def.Template.InitialRooms
	}
	if c.Template.InitialRooms < 0 {
		return c, errors.New("initial rooms must not be negative")
	}
	if c.Template.EmptyReclaimDelay <= 0 {
		c.Template.EmptyReclaimDelay = def.Template.EmptyReclaimDelay
	}
	if c.IDPrefix == "" {
		c.IDPrefix = def.IDPrefix
	}
	if c.Template.MaxPlayers < 1 {
		return c, errors.New("max players must be positive")
	}
	if c.Template.Bots < 0 {
		return c, errors.New("room bots must not be negative")
	}
	if c.Template.Bots > 1024 {
		return c, errors.New("room bots must not exceed 1024")
	}
	if c.Template.BotsPerTeam < 0 {
		return c, errors.New("room bots per team must not be negative")
	}
	if c.Template.BotsPerTeam > 64 {
		return c, errors.New("room bots per team must not exceed 64")
	}
	if _, err := rules.DefaultConfig().Overlay(c.Template.Rules).Normalize(); err != nil {
		return c, fmt.Errorf("room rules: %w", err)
	}
	if _, err := c.Template.BotTuning.Normalize(); err != nil {
		return c, err
	}
	if c.Template.Mode == goldenMode && c.Template.Map != goldenFrontlineMap {
		return c, fmt.Errorf("mode %q requires map %q, got %q", goldenMode, goldenFrontlineMap, c.Template.Map)
	}
	if c.Template.Map == goldenFrontlineMap && c.Template.MaxPlayers > legacyDebugMaxPlayers {
		return c, fmt.Errorf("golden map %q supports at most %d players, got %d", goldenFrontlineMap, legacyDebugMaxPlayers, c.Template.MaxPlayers)
	}
	// Legacy 400m map is only allowed as a <=32-player isolated debug room.
	// Official 128v128 (256-player) pool must use the 2km saltline map.
	if c.Template.Mode == conquest256Mode && c.Template.Map != officialConquestMap {
		return c, fmt.Errorf("mode %q requires map %q, got %q", conquest256Mode, officialConquestMap, c.Template.Map)
	}
	if c.Template.Map == legacyDebugMap && c.Template.MaxPlayers > legacyDebugMaxPlayers {
		return c, fmt.Errorf("debug map %q supports at most %d players, got %d", legacyDebugMap, legacyDebugMaxPlayers, c.Template.MaxPlayers)
	}
	if c.Template.MaxPlayers > legacyDebugMaxPlayers && c.Template.Map != officialConquestMap {
		return c, fmt.Errorf("rooms above %d players must use official map %q, got %q", legacyDebugMaxPlayers, officialConquestMap, c.Template.Map)
	}
	if c.Template.FullPolicy != FullPolicyQueue && c.Template.FullPolicy != FullPolicyNewRoom {
		return c, fmt.Errorf("unknown full policy %q", c.Template.FullPolicy)
	}
	if c.Template.MaxRooms < 0 {
		return c, errors.New("max rooms must not be negative")
	}
	if c.Template.FullPolicy == FullPolicyNewRoom && c.Template.MaxRooms > 0 && c.Template.InitialRooms > c.Template.MaxRooms {
		return c, errors.New("initial rooms exceeds max rooms")
	}
	if c.Training.Map != "" {
		def := DefaultTrainingRoomTemplate()
		if c.Training.Mode == "" {
			c.Training.Mode = def.Mode
		}
		if c.Training.MaxPlayers == 0 {
			c.Training.MaxPlayers = def.MaxPlayers
		}
		if c.Training.FullPolicy == "" {
			c.Training.FullPolicy = def.FullPolicy
		}
		if c.Training.MaxRooms == 0 {
			c.Training.MaxRooms = def.MaxRooms
		}
		if c.Training.InitialRooms == 0 {
			c.Training.InitialRooms = def.InitialRooms
		}
		if c.Training.EmptyReclaimDelay <= 0 {
			c.Training.EmptyReclaimDelay = def.EmptyReclaimDelay
		}
		if c.Training.Bots < 0 {
			return c, errors.New("training room bots must not be negative")
		}
		if c.Training.Bots > 1024 {
			return c, errors.New("training room bots must not exceed 1024")
		}
		if c.Training.BotsPerTeam < 0 {
			return c, errors.New("training room bots per team must not be negative")
		}
		if c.Training.BotsPerTeam > 64 {
			return c, errors.New("training room bots per team must not exceed 64")
		}
		if _, err := rules.DefaultConfig().Overlay(c.Training.Rules).Normalize(); err != nil {
			return c, fmt.Errorf("training room rules: %w", err)
		}
		if _, err := c.Training.BotTuning.Normalize(); err != nil {
			return c, err
		}
		if c.Training.Map == legacyDebugMap && c.Training.MaxPlayers > legacyDebugMaxPlayers {
			return c, fmt.Errorf("training room map %q supports at most %d players, got %d", legacyDebugMap, legacyDebugMaxPlayers, c.Training.MaxPlayers)
		}
		if c.Training.Mode == conquest256Mode && c.Training.Map != officialConquestMap {
			return c, fmt.Errorf("training room mode %q requires map %q, got %q", conquest256Mode, officialConquestMap, c.Training.Map)
		}
		if c.Training.MaxPlayers > legacyDebugMaxPlayers && c.Training.Map != officialConquestMap {
			return c, fmt.Errorf("training room above %d players must use official map %q, got %q", legacyDebugMaxPlayers, officialConquestMap, c.Training.Map)
		}
		if c.Training.FullPolicy != FullPolicyQueue && c.Training.FullPolicy != FullPolicyNewRoom {
			return c, fmt.Errorf("unknown training room full policy %q", c.Training.FullPolicy)
		}
	}
	if c.ReclaimCheckInterval <= 0 {
		interval := c.Template.EmptyReclaimDelay / 4
		if interval < 10*time.Millisecond {
			interval = 10 * time.Millisecond
		}
		if interval > time.Second {
			interval = time.Second
		}
		c.ReclaimCheckInterval = interval
	}
	return c, nil
}

// ErrRoomNotFound is returned when a client requests a room id that does not
// exist in the official pool.
var ErrRoomNotFound = errors.New("room not found")

type queueEntry struct {
	sess   *Session
	roomID string // empty = any room
}

type assignment struct {
	sess  *Session
	room  *Room
	event bool // send RoomAssigned (queue assignment)
}

// RoomPool owns official room lifecycle: on-demand creation, capacity checks,
// FIFO queueing and delayed reclamation of empty rooms.
type RoomPool struct {
	mu    sync.Mutex
	cfg   RoomPoolConfig
	rooms map[string]*Room
	order []string
	next  int
	queue []*queueEntry
	now   func() time.Time

	mapPath         string
	training        RoomTemplate
	trainingMapPath string
	weaponsPath     string
	rulesPath       string
	rulesCfg        rules.Config
	destructionPath string
	destructionCfg  destruction.Config
	classesPath     string
	medicalPath     string
	medicalCfg      medical.Config
	simSeed         int64
	placeholders    int
	inputLimits     simroom.InputLimits
	aoiConfig       aoi.Config
	chatConfig      simroom.ChatConfig
	markerConfig    simroom.MarkerConfig
	voiceConfig     voice.Config

	reporter *matchReporter

	closed    bool
	stopCh    chan struct{}
	closeOnce sync.Once
	wg        sync.WaitGroup
}

func newRoomPool(cfg RoomPoolConfig, mapPath, weaponsPath, rulesPath string, rulesCfg rules.Config, destructionPath string, destructionCfg destruction.Config, classesPath, medicalPath string, medicalCfg medical.Config, seed int64, placeholders int, inputLimits simroom.InputLimits, aoiCfg aoi.Config, chatCfg simroom.ChatConfig, markerCfg simroom.MarkerConfig, voiceCfg voice.Config, reporter *matchReporter) (*RoomPool, error) {
	normalized, err := cfg.normalize()
	if err != nil {
		return nil, err
	}
	if normalized.Template.MapPath == "" {
		switch {
		case mapPath != "":
			normalized.Template.MapPath = mapPath
		default:
			normalized.Template.MapPath = simroom.FindMapPath(normalized.Template.Map)
		}
	}
	if normalized.Template.MapPath == "" {
		return nil, fmt.Errorf("map %q: baked collision package not found", normalized.Template.Map)
	}
	trainingMapPath := ""
	if normalized.Training.Map != "" {
		trainingMapPath = normalized.Training.MapPath
		if trainingMapPath == "" {
			if mapPath != "" && normalized.Training.Map == normalized.Template.Map {
				trainingMapPath = mapPath
			} else {
				trainingMapPath = simroom.FindMapPath(normalized.Training.Map)
			}
		}
		if trainingMapPath == "" {
			return nil, fmt.Errorf("training map %q: baked collision package not found", normalized.Training.Map)
		}
	}
	p := &RoomPool{
		cfg:             normalized,
		rooms:           make(map[string]*Room),
		now:             time.Now,
		mapPath:         normalized.Template.MapPath,
		training:        normalized.Training,
		trainingMapPath: trainingMapPath,
		weaponsPath:     weaponsPath,
		rulesPath:       rulesPath,
		rulesCfg:        rulesCfg,
		destructionPath: destructionPath,
		destructionCfg:  destructionCfg,
		classesPath:     classesPath,
		medicalPath:     medicalPath,
		medicalCfg:      medicalCfg,
		simSeed:         seed,
		placeholders:    placeholders,
		inputLimits:     inputLimits,
		aoiConfig:       aoiCfg,
		chatConfig:      chatCfg,
		markerConfig:    markerCfg,
		voiceConfig:     voice.NormalizeConfig(voiceCfg),
		reporter:        reporter,
		stopCh:          make(chan struct{}),
	}
	for i := 0; i < normalized.Template.InitialRooms; i++ {
		if _, err := p.createRoomLocked(); err != nil {
			return nil, err
		}
	}
	p.wg.Add(1)
	go p.janitor()
	return p, nil
}

func (p *RoomPool) createRoomLocked() (*Room, error) {
	p.next++
	name := fmt.Sprintf("%s-%d", p.cfg.IDPrefix, p.next)
	room, err := newRoom(p.cfg.Template, name, p.mapPath, p.weaponsPath, p.rulesPath, p.rulesCfg, p.destructionPath, p.destructionCfg, p.classesPath, p.medicalPath, p.medicalCfg, p.simSeed+int64(p.next-1), p.placeholders, p.inputLimits, p.aoiConfig, p.chatConfig, p.markerConfig, p.voiceConfig, p.reporter)
	if err != nil {
		return nil, fmt.Errorf("create room %s: %w", name, err)
	}
	p.rooms[name] = room
	p.order = append(p.order, name)
	return room, nil
}

// createTrainingRoomLocked lazily creates the optional training room. It is
// stored in p.rooms under TrainingRoomID but deliberately not appended to
// p.order so quick-join never assigns official players into the training room.
func (p *RoomPool) createTrainingRoomLocked() (*Room, error) {
	room, err := newRoom(p.training, TrainingRoomID, p.trainingMapPath, p.weaponsPath, p.rulesPath, p.rulesCfg, p.destructionPath, p.destructionCfg, p.classesPath, p.medicalPath, p.medicalCfg, p.simSeed+100000, p.placeholders, p.inputLimits, p.aoiConfig, p.chatConfig, p.markerConfig, p.voiceConfig, p.reporter)
	if err != nil {
		return nil, fmt.Errorf("create training room %s: %w", TrainingRoomID, err)
	}
	p.rooms[TrainingRoomID] = room
	return room, nil
}

// assign places a session into a room or the waiting queue. requestedRoomID
// may be empty to let the pool pick any available room. Invalid loadouts are
// returned as validation errors before queueing.
func (p *RoomPool) assign(sess *Session, requestedRoomID string) (string, bool, uint32, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed {
		return "", false, 0, errors.New("room pool closed")
	}
	loadout := sess.loadout
	hasLoadout := !loadout.Empty()
	if requestedRoomID != "" {
		if requestedRoomID == TrainingRoomID {
			if p.training.Map == "" {
				return "", false, 0, ErrRoomNotFound
			}
			if _, ok := p.rooms[TrainingRoomID]; !ok {
				if _, err := p.createTrainingRoomLocked(); err != nil {
					return "", false, 0, err
				}
			}
		}
		room, ok := p.rooms[requestedRoomID]
		if !ok {
			return "", false, 0, ErrRoomNotFound
		}
		okReserved, err := room.reserve(sess, loadout, hasLoadout)
		if err != nil {
			return "", false, 0, err
		}
		if okReserved {
			sess.setRoom(room)
			return room.name, false, 0, nil
		}
		p.queue = append(p.queue, &queueEntry{sess: sess, roomID: requestedRoomID})
		return "", true, uint32(len(p.queue)), nil
	}
	for _, name := range p.order {
		room := p.rooms[name]
		if room == nil {
			continue
		}
		okReserved, err := room.reserve(sess, loadout, hasLoadout)
		if err != nil {
			return "", false, 0, err
		}
		if okReserved {
			sess.setRoom(room)
			return room.name, false, 0, nil
		}
	}
	if len(p.rooms) == 0 || (p.cfg.Template.FullPolicy == FullPolicyNewRoom && (p.cfg.Template.MaxRooms == 0 || len(p.rooms) < p.cfg.Template.MaxRooms)) {
		room, err := p.createRoomLocked()
		if err != nil {
			return "", false, 0, err
		}
		okReserved, err := room.reserve(sess, loadout, hasLoadout)
		if err != nil {
			return "", false, 0, err
		}
		if okReserved {
			sess.setRoom(room)
			return room.name, false, 0, nil
		}
	}
	p.queue = append(p.queue, &queueEntry{sess: sess})
	return "", true, uint32(len(p.queue)), nil
}

// release removes a session from its room or the queue and promotes waiting
// sessions into freed capacity. It broadcasts PlayerLeft and room assignment
// events without holding the pool lock.
func (p *RoomPool) release(sess *Session) {
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return
	}
	room := sess.getRoom()
	if room == nil {
		p.removeQueuedLocked(sess)
		p.mu.Unlock()
		return
	}
	sess.setRoom(nil)
	members, removed := room.removeMember(sess.PlayerID(), p.now())
	notices := p.fillQueueLocked()
	p.mu.Unlock()

	if removed && len(members) > 0 {
		frame := protocol.EncodeEvent(protocol.Event{
			Kind:    protocol.EventPlayerLeft,
			ActorID: sess.PlayerID(),
		})
		for _, m := range members {
			_ = m.sendReliable(frame)
		}
	}
	p.dispatch(notices)
}

func (p *RoomPool) removeQueuedLocked(sess *Session) {
	for i, entry := range p.queue {
		if entry.sess == sess {
			p.queue = append(p.queue[:i], p.queue[i+1:]...)
			return
		}
	}
}

// fillQueueLocked promotes queued sessions while capacity is available.
func (p *RoomPool) fillQueueLocked() []assignment {
	var notices []assignment
	for {
		progressed := false
		for i := 0; i < len(p.queue); {
			entry := p.queue[i]
			room := p.findRoomForQueuedLocked(entry)
			if room != nil {
				p.queue = append(p.queue[:i], p.queue[i+1:]...)
				loadout := entry.sess.loadout
				okReserved, err := room.reserve(entry.sess, loadout, !loadout.Empty())
				if err == nil && okReserved {
					entry.sess.setRoom(room)
					notices = append(notices, assignment{sess: entry.sess, room: room, event: true})
					progressed = true
					continue
				}
			}
			i++
		}
		if !progressed {
			break
		}
	}
	return notices
}

func (p *RoomPool) findRoomForQueuedLocked(entry *queueEntry) *Room {
	if entry.roomID != "" {
		room := p.rooms[entry.roomID]
		if room != nil && room.hasSpace() {
			return room
		}
		return nil
	}
	for _, name := range p.order {
		room := p.rooms[name]
		if room != nil && room.hasSpace() {
			return room
		}
	}
	if p.cfg.Template.FullPolicy == FullPolicyNewRoom && (p.cfg.Template.MaxRooms == 0 || len(p.rooms) < p.cfg.Template.MaxRooms) {
		room, err := p.createRoomLocked()
		if err != nil {
			return nil
		}
		return room
	}
	return nil
}

func (p *RoomPool) dispatch(notices []assignment) {
	for _, n := range notices {
		frame := protocol.EncodeEvent(protocol.Event{
			Kind:    protocol.EventRoomAssigned,
			ActorID: n.sess.PlayerID(),
			Text:    n.room.name,
		})
		_ = n.sess.sendReliable(frame)
		n.sess.announceJoin()
	}
}

func (p *RoomPool) queueCountForRoomLocked(roomID string) int {
	count := 0
	for _, entry := range p.queue {
		if entry.roomID == roomID || entry.roomID == "" {
			count++
		}
	}
	return count
}

// MapID returns the authoritative map id shared by every room in this pool.
func (p *RoomPool) MapID() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.cfg.Template.Map
}

// MapIDForRoom returns the map id of the assigned room, falling back to the
// official pool map when a session is queued (empty room id).
func (p *RoomPool) MapIDForRoom(roomID string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	if room := p.rooms[roomID]; room != nil {
		return room.mapName
	}
	return p.cfg.Template.Map
}

// Rooms returns a snapshot of all active rooms sorted by id.
func (p *RoomPool) Rooms() []roomStats {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]roomStats, 0, len(p.rooms))
	for _, name := range p.order {
		room := p.rooms[name]
		if room == nil {
			continue
		}
		st := room.stats()
		st.Queue = p.queueCountForRoomLocked(name)
		out = append(out, st)
	}
	sort.SliceStable(out, func(i, j int) bool {
		return roomOrderKey(out[i].ID) < roomOrderKey(out[j].ID)
	})
	if training := p.rooms[TrainingRoomID]; training != nil {
		st := training.stats()
		st.Queue = p.queueCountForRoomLocked(TrainingRoomID)
		out = append(out, st)
	}
	return out
}

func roomOrderKey(id string) int {
	idx := strings.LastIndexByte(id, '-')
	if idx < 0 {
		return 0
	}
	n, err := strconv.Atoi(id[idx+1:])
	if err != nil {
		return 0
	}
	return n
}

// Summary aggregates counters across all active rooms. The first active room
// name is returned for backwards-compatible stats fields.
func (p *RoomPool) Summary(fallbackName string) (name string, players, rooms int, inputs uint64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	name = fallbackName
	first := true
	for _, id := range p.order {
		room := p.rooms[id]
		if room == nil {
			continue
		}
		st := room.stats()
		if first {
			name = st.ID
			first = false
		}
		rooms++
		players += st.Players
		inputs += st.Inputs
	}
	return name, players, rooms, inputs
}

func (p *RoomPool) janitor() {
	defer p.wg.Done()
	ticker := time.NewTicker(p.cfg.ReclaimCheckInterval)
	defer ticker.Stop()
	for {
		select {
		case <-p.stopCh:
			return
		case <-ticker.C:
			p.reclaimEmpty()
		}
	}
}

func (p *RoomPool) reclaimEmpty() {
	p.mu.Lock()
	now := p.now()
	delay := p.cfg.Template.EmptyReclaimDelay
	var reclaimed []*Room
	for id, room := range p.rooms {
		if room.memberCount() != 0 || room.hasBots() {
			continue
		}
		roomDelay := delay
		if id == TrainingRoomID && p.training.EmptyReclaimDelay > 0 {
			roomDelay = p.training.EmptyReclaimDelay
		}
		since := room.emptySinceTime()
		if since.IsZero() || now.Sub(since) < roomDelay {
			continue
		}
		delete(p.rooms, id)
		for i, name := range p.order {
			if name == id {
				p.order = append(p.order[:i], p.order[i+1:]...)
				break
			}
		}
		reclaimed = append(reclaimed, room)
	}
	p.mu.Unlock()
	for _, room := range reclaimed {
		room.close()
	}
}

// Close stops the janitor goroutine and clears pool state. It is safe to call
// multiple times.
func (p *RoomPool) Close() {
	p.closeOnce.Do(func() {
		p.mu.Lock()
		p.closed = true
		close(p.stopCh)
		p.mu.Unlock()
		p.wg.Wait()
		p.mu.Lock()
		rooms := make([]*Room, 0, len(p.rooms))
		for _, room := range p.rooms {
			rooms = append(rooms, room)
		}
		p.rooms = make(map[string]*Room)
		p.order = nil
		p.queue = nil
		p.mu.Unlock()
		for _, room := range rooms {
			room.close()
		}
	})
}

// detailedRooms returns detailed per-room stats including tick timing and
// snapshot/bandwidth counters. Used by the /internal/stats endpoint.
func (p *RoomPool) detailedRooms() []RoomStats {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := make([]RoomStats, 0, len(p.rooms))
	for _, name := range p.order {
		room := p.rooms[name]
		if room == nil {
			continue
		}
		out = append(out, room.detailedStats(p.queueCountForRoomLocked(name)))
	}
	sort.SliceStable(out, func(i, j int) bool {
		return roomOrderKey(out[i].ID) < roomOrderKey(out[j].ID)
	})
	return out
}

// FirstSimulation returns the simulation of the first active room (used by
// compatibility debug helpers/tests).
func (p *RoomPool) FirstSimulation() *simroom.Room {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, id := range p.order {
		if room := p.rooms[id]; room != nil {
			return room.sim
		}
	}
	return nil
}
