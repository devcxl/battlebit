package room

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"sort"
	"sync"

	"github.com/devcxl/battlebit/server/internal/aoi"
	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/engineer"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/placeables"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/recon"
	"github.com/devcxl/battlebit/server/internal/rules"
	"github.com/devcxl/battlebit/server/internal/special"
	"github.com/devcxl/battlebit/server/internal/squad"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

const (
	TeamBlue uint8 = 1
	TeamRed  uint8 = 2
)

// Input validation errors. ErrStaleInput is a duplicate/out-of-order input;
// callers usually ignore it, while invalid or rate-limited inputs are rejected.
var (
	ErrUnknownPlayer    = errors.New("room: unknown player")
	ErrInvalidInput     = errors.New("room: invalid input")
	ErrStaleInput       = errors.New("room: stale input sequence")
	ErrInputRateLimited = errors.New("room: input rate limited")
)

// Stage identifies one fixed simulation stage executed in every tick.
type Stage string

// Fixed stage order required by the authoritative simulation spec.
const (
	StageInput               Stage = "input"
	StageMovement            Stage = "movement_collision"
	StageCombat              Stage = "weapons_damage"
	StageProjectilesVehicles Stage = "projectiles_vehicles"
	StageCaptureRules        Stage = "capture_rules"
	StageAOISnapshot         Stage = "aoi_snapshot"
)

var stageOrder = []Stage{
	StageInput,
	StageMovement,
	StageCombat,
	StageProjectilesVehicles,
	StageCaptureRules,
	StageAOISnapshot,
}

// StageOrder returns the fixed per-tick stage order.
func StageOrder() []Stage {
	return append([]Stage(nil), stageOrder...)
}

// Outbound is one encoded frame produced by a tick for a specific player.
type Outbound struct {
	PlayerID uint32
	Data     []byte
	Reliable bool
}

// Stats is a point-in-time snapshot of room counters.
type Stats struct {
	Name     string
	Players  int
	Inputs   uint64
	Rejected uint64
	Tick     uint32

	OutboundFrames   uint64
	OutboundBytes    uint64
	SnapshotFrames   uint64
	SnapshotBytes    uint64
	SnapshotMaxBytes uint32
	AuthorityFrames  uint64

	CombatRejects uint64
	Shots         uint64
	Kills         uint64
}

// Player holds authoritative state and input queues for one entity slot.
type Player struct {
	ID     uint32
	Team   uint8
	Move   MoveState
	Health uint8
	Armor  uint8
	Dead   bool

	Weapon  combat.WeaponState
	history *combat.PoseHistory
	rttMs   float64
	rttSet  bool

	// T17 class/loadout state. Legacy Join() keeps ExplicitLoadout=false and
	// preserves the T13 trial weapon/armor=0 baseline; explicit loadouts apply
	// class bandages/armor/health/move speed/passives on spawn/respawn.
	ClassID             string
	Loadout             classes.Loadout
	PendingLoadout      classes.Loadout
	HasPendingLoadout   bool
	ExplicitLoadout     bool
	Bandages            int
	MaxBandages         int
	MaxHealth           uint8
	MaxArmor            uint8
	MoveSpeedMultiplier float64
	ArmorClass          string
	ArmorReduction      float64
	IsCaptain           bool

	// T30 vehicle riding state (0 = on foot).
	RidingVehicle uint32
	VehicleSeat   uint32
	// T23 engineer tool state (RPG-7 variants ammo/cooldown or repair tool).
	Tool PlayerTool
	// T25 special equipment state (Riot Shield, melee tool, Grappling Hook,
	// Ammo Kit deployments and throwable/explosive resupply counters).
	ShieldActive    bool
	ShieldCooldown  float64
	SwingCooldown   float64
	SwingTool       string
	Grapple         PlayerGrapple
	AmmoKitCooldown float64
	AmmoKitUses     int
	Grenades        int
	MaxGrenades     int
	Explosives      int
	MaxExplosives   int
	// T26 recon Air Drone state (deploy cooldown and per-life uses).
	Drone PlayerDrone
	// lastControlInput holds the most recently received real client input for
	// vehicle control hold-over across low client input rates.
	lastControlInput protocol.ClientInput
	lastControlTick  uint32
	prevInputButtons uint16
	lastGunButtons   uint16

	// T14 conquest/respawn state.
	DeathProcessed   bool
	RespawnReadyTick uint32
	RespawnCount     uint32
	// SpawnProtectUntilTick gates damage immunity after joining/respawning
	// (tuned only by presets that opt in, e.g. golden; cleared on first shot).
	SpawnProtectUntilTick uint32

	// T20 medical/downed state.
	Downed bool
	// Short-lived animation holds (server ticks; see room_anim.go).
	FireAnimUntilTick uint32
	HitAnimUntilTick  uint32
	// AnimSpeed is the authoritative horizontal speed measured from per-tick
	// movement displacement (snapshot Vel only carries vertical motion).
	AnimSpeed                 float64
	BleedEndTick              uint32
	DownedBy                  uint32
	DownedWeapon              uint32
	DownedHeadshot            bool
	DownedAtTick              uint32
	LastCombatTick            uint32
	BandageUseSpeedMultiplier float64
	ReviveSpeedMultiplier     float64
	bandageCooldown           float64
	medAction                 uint32
	medActionTarget           uint32
	medActionElapsed          float64
	medActionDuration         float64
	dragging                  uint32
	draggedBy                 uint32
	medicKitActive            bool
	medicKitRemain            float64
	medicKitCooldown          float64
	medicKitPlaceCooldown     float64
	medicKitHealAccum         float64
	pendingHeal               float64
	pendingHealSource         uint32
	pendingHealKind           uint32
	// T16 account identity (0 for placeholders/bots).
	UserID int64

	pending []protocol.ClientInput
	// currentInput is the input selected for the current/next movement stage.
	currentInput     protocol.ClientInput
	hasAcceptedSeq   bool
	LastAcceptedSeq  uint32
	LastProcessedSeq uint32
	lastClientTick   uint32
	hasClientTick    bool
	tokens           float64
	placeholder      bool
	bot              bool

	// T29 social state: per-channel chat token buckets and marker cooldown.
	chatTokens     [3]float64
	chatLastTick   [3]uint32
	chatInit       bool
	lastMarkerTick uint32
	hasMarkerTick  bool
}

// placeholderSpec describes the deterministic motion of one placeholder entity.
type placeholderSpec struct {
	baseX, baseZ float64
	radius       float64
	phase        float64
	omega        float64
	bobAmp       float64
}

// maxPendingSnapshots bounds the per-listener history used to resolve
// SnapshotAck baselines. Unacked older snapshots fall back to periodic
// keyframes.
const maxPendingSnapshots = 16

type snapshotState struct {
	baseline         protocol.Snapshot
	hasBaseline      bool
	pending          map[uint32]protocol.Snapshot
	forceKeyframe    bool
	lastKeyframeTick uint32
	lastSentTick     uint32
	keyframesSent    uint64
	deltasSent       uint64
}

// Room is a deterministic authoritative simulation instance. Every public
// method is safe for concurrent use by the network layer, while Step executes
// one complete fixed tick serially under the room lock.
type Room struct {
	cfg    Config
	world  *mapcollision.World
	dt     float64
	rng    *rng
	spawns map[uint8][]SpawnZone

	mu                       sync.Mutex
	players                  map[uint32]*Player
	slots                    map[uint32]bool
	placeholder              map[uint32]placeholderSpec
	tick                     uint32
	interest                 *aoi.Manager
	destruction              *destruction.State
	destructionPending       map[uint32]bool
	destructionForceKeyframe bool
	combatCfg                combat.Config
	classReg                 *classes.Catalog
	loadoutRejectCounts      map[string]uint64
	loadoutRejectLog         []LoadoutRejectRecord
	loadoutDirty             map[uint32]bool
	loadoutRejected          map[uint32]string
	rules                    *rules.State
	respawnRejectCounts      map[string]uint64
	respawnRejectLog         []RespawnRejectRecord
	forceMatchState          bool
	forceMatchStateByPlayer  map[uint32]bool
	squad                    *squad.Manager
	squadForceAll            bool
	squadForceByPlayer       map[uint32]bool
	squadRejectCounts        map[string]uint64
	squadRejectLog           []SquadRejectRecord
	medicalCfg               medical.Config
	placedKits               []PlacedKit
	nextKitID                uint32
	medicalRejectCounts      map[string]uint64
	medicalRejectLog         []MedicalRejectRecord
	medicalDirty             map[uint32]bool
	medicalForceAll          bool
	spawnProviders           []SpawnProvider
	beacons                  []SpawnBeacon
	squadBeacons             []SquadBeacon
	beaconCooldowns          map[string]uint32
	nextBeaconSeq            uint64
	beaconForceAll           bool
	beaconForceByPlayer      map[uint32]bool
	beaconRejectCounts       map[string]uint64
	beaconRejectLog          []BeaconRejectRecord
	vehicleSpawns            []VehicleSpawnPoint
	projectiles              []*combat.Projectile
	nextProjectileID         uint64
	vehicleEntries           []*vehicleEntry
	vehicleByID              map[uint32]*vehicleEntry
	vehicleRejectCounts      map[string]uint64
	vehicleRejectLog         []VehicleRejectRecord
	crushCooldowns           map[uint32]uint32
	forceVehiclesState       bool
	engineerCfg              *engineer.Config
	vehicleDamage            *vehicles.DamageTable
	rpgProjectiles           []*engineer.Projectile
	nextRPGProjectileID      uint64
	toolDirty                map[uint32]bool
	toolRejected             map[uint32]string
	toolRejectCounts         map[string]uint64
	toolRejectLog            []ToolRejectRecord
	// T24 placeables/fortifications runtime state.
	placeablesCfg         placeables.Config
	placeableEntries      []*placeableEntry
	placeableByID         map[uint32]*placeableEntry
	nextPlaceableID       uint32
	placeableRejectCounts map[string]uint64
	placeableRejectLog    []PlaceableRejectRecord
	placeableCooldowns    map[string]uint32
	placeableRepairers    map[uint32]*placeableRepairSession
	placeablesPending     map[uint32]bool
	forcePlaceablesState  bool
	// T25 special equipment runtime state.
	specialCfg          *special.Config
	ammoKits            []*ammoKitEntry
	nextAmmoKitID       uint32
	specialDirty        map[uint32]bool
	specialForceAll     bool
	specialRejected     map[uint32]string
	specialRejectCounts map[string]uint64
	specialRejectLog    []SpecialRejectRecord
	// T26 recon Air Drone runtime state + audit.
	reconCfg           *recon.Config
	drones             []*droneEntry
	nextDroneID        uint32
	reconDirty         map[uint32]bool
	reconForceAll      bool
	reconRejected      map[uint32]string
	reconRejectCounts  map[string]uint64
	reconRejectLog     []ReconRejectRecord
	pendingEvents      []protocol.Event
	combatRejectCounts map[string]uint64
	combatRejectLog    []RejectRecord
	totalCombatRejects uint64
	totalShots         uint64
	totalKills         uint64
	// T29 social chat/marker authoritative state + audit.
	chatRejectCounts    map[string]uint64
	chatRejectLog       []ChatRejectRecord
	chatTotal           uint64
	pendingDirect       []directFrame
	markers             []*Marker
	nextMarkerID        uint32
	markerDirty         bool
	markerForceByPlayer map[uint32]bool
	markerRejectCounts  map[string]uint64
	markerRejectLog     []MarkerRejectRecord
	// Bots (T-solo): auto-fill target per team and deterministic AI brains.
	botFillPerTeam int
	botTuning      BotTuning
	botBrains      map[uint32]*botBrain

	// alwaysSendFn returns extra always-send entity IDs per listener (squad,
	// capture points, events). Self is always included by the room.
	alwaysSendFn func(listenerID uint32) []uint32
	snapStates   map[uint32]*snapshotState

	// T16 per-account match participants (accumulated even after Leave so a
	// finished match includes players who disconnected mid-match).
	matchParticipants map[int64]*MatchParticipant

	accepted uint64
	rejected uint64

	outboundFrames   uint64
	outboundBytes    uint64
	snapshotFrames   uint64
	snapshotBytes    uint64
	snapshotMaxBytes uint32
	authorityFrames  uint64

	hooks      map[Stage][]*stageHook
	nextHook   uint64
	lastStages []Stage
	// Per-roster sorted player views are cached until membership changes so
	// 256-player rooms avoid re-sorting on every stage/snapshot call.
	rosterVersion          uint64
	sortedPlayersCacheVer  uint64
	sortedPlayersCache     []*Player
	sortedRealCacheVer     uint64
	sortedRealCache        []*Player
	sortedOutboundCacheVer uint64
	sortedOutboundCache    []*Player
}

type stageHook struct {
	id uint64
	fn func(*Room)
}

// New validates configuration, loads the collision package when needed and
// creates a room ready for Join/SubmitInput/Step.
func New(cfg Config) (*Room, error) {
	normalized, err := cfg.normalize()
	if err != nil {
		return nil, err
	}
	r := &Room{
		cfg:                     normalized,
		world:                   normalized.World,
		dt:                      1.0 / float64(normalized.TickRate),
		rng:                     newRNG(normalized.Seed),
		spawns:                  make(map[uint8][]SpawnZone),
		players:                 make(map[uint32]*Player),
		slots:                   make(map[uint32]bool),
		placeholder:             make(map[uint32]placeholderSpec),
		snapStates:              make(map[uint32]*snapshotState),
		hooks:                   make(map[Stage][]*stageHook),
		combatCfg:               normalized.Combat,
		combatRejectCounts:      make(map[string]uint64),
		botTuning:               normalized.BotTuning,
		botBrains:               make(map[uint32]*botBrain),
		loadoutRejectCounts:     make(map[string]uint64),
		loadoutDirty:            make(map[uint32]bool),
		loadoutRejected:         make(map[uint32]string),
		respawnRejectCounts:     make(map[string]uint64),
		vehicleRejectCounts:     make(map[string]uint64),
		crushCooldowns:          make(map[uint32]uint32),
		engineerCfg:             normalized.Engineer,
		vehicleDamage:           normalized.VehicleDamage,
		toolDirty:               make(map[uint32]bool),
		toolRejected:            make(map[uint32]string),
		toolRejectCounts:        make(map[string]uint64),
		forceMatchStateByPlayer: make(map[uint32]bool),
		squad:                   squad.NewManager(normalized.SquadMaxMembers),
		squadForceByPlayer:      make(map[uint32]bool),
		squadRejectCounts:       make(map[string]uint64),
		medicalCfg:              normalized.Medical,
		medicalRejectCounts:     make(map[string]uint64),
		medicalDirty:            make(map[uint32]bool),
		spawnProviders:          []SpawnProvider{squadSpawnProvider(), beaconSpawnProvider(), vehicleSpawnProvider()},
		beaconCooldowns:         make(map[string]uint32),
		beaconForceByPlayer:     make(map[uint32]bool),
		beaconRejectCounts:      make(map[string]uint64),
		destructionPending:      make(map[uint32]bool),
		matchParticipants:       make(map[int64]*MatchParticipant),
		chatRejectCounts:        make(map[string]uint64),
		markerForceByPlayer:     make(map[uint32]bool),
		markerRejectCounts:      make(map[string]uint64),
		placeablesCfg:           normalized.Placeables,
		placeableByID:           make(map[uint32]*placeableEntry),
		placeableRejectCounts:   make(map[string]uint64),
		placeableCooldowns:      make(map[string]uint32),
		placeableRepairers:      make(map[uint32]*placeableRepairSession),
		placeablesPending:       make(map[uint32]bool),
		specialCfg:              normalized.Special,
		specialDirty:            make(map[uint32]bool),
		specialRejected:         make(map[uint32]string),
		specialRejectCounts:     make(map[string]uint64),
		reconCfg:                normalized.Recon,
		reconDirty:              make(map[uint32]bool),
		reconRejected:           make(map[uint32]string),
		reconRejectCounts:       make(map[string]uint64),
	}
	classesPath := normalized.ClassesPath
	if classesPath == "" {
		classesPath = classes.DefaultClassesPath()
	}
	if classesPath == "" {
		return nil, errors.New("room: classes configuration not found")
	}
	classReg, err := classes.LoadCatalogFile(classesPath)
	if err != nil {
		return nil, fmt.Errorf("room classes: %w", err)
	}
	if err := classReg.ValidateWeaponCatalog(normalized.Combat.Registry); err != nil {
		return nil, fmt.Errorf("room classes: %w", err)
	}
	r.classReg = classReg
	dest, err := destruction.New(normalized.Destruction, r.world)
	if err != nil {
		return nil, fmt.Errorf("room destruction: %w", err)
	}
	r.destruction = dest
	if err := r.initRules(); err != nil {
		return nil, fmt.Errorf("room rules: %w", err)
	}
	aoiCfg := normalized.AOI
	aoiCfg.AlwaysSend = func(listenerID uint32) []uint32 {
		ids := []uint32{listenerID}
		if r.squad != nil {
			ids = append(ids, r.squad.MemberIDs(listenerID)...)
		}
		if r.alwaysSendFn != nil {
			ids = append(ids, r.alwaysSendFn(listenerID)...)
		}
		return ids
	}
	interest, err := aoi.New(aoiCfg)
	if err != nil {
		return nil, err
	}
	r.interest = interest
	r.loadSpawns()
	r.initVehiclesLocked()
	r.spawnPlaceholdersLocked()
	if normalized.BotFillPerTeam > 0 {
		r.botFillPerTeam = normalized.BotFillPerTeam
		r.rebalanceBotsLocked()
	}
	return r, nil
}

// spawnPlaceholdersLocked creates deterministic placeholder entities clustered
// near the blue spawn within one AOI radius so a default smoke client observes
// all of them in its snapshots.
func (r *Room) spawnPlaceholdersLocked() {
	count := r.cfg.Placeholders
	if count == 0 {
		return
	}
	playable := r.world.PlayableSize()
	limit := playable/2 - r.cfg.Move.Radius
	centerX, centerZ := -playable*0.35, -playable*0.35
	maxSpawnDist := 0.0
	if points := r.spawnPoints(TeamBlue); len(points) > 0 {
		var sx, sz float64
		for _, pt := range points {
			sx += pt[0]
			sz += pt[2]
		}
		centerX = sx / float64(len(points))
		centerZ = sz / float64(len(points))
		for _, pt := range points {
			if d := math.Hypot(pt[0]-centerX, pt[2]-centerZ); d > maxSpawnDist {
				maxSpawnDist = d
			}
		}
	}
	// Keep the whole placeholder cluster inside one AOI radius (128m) of
	// every team spawn point, including the largest maps (2km spawn zone
	// spans ~200m). Shrink the grid spacing instead of shifting off-spawn.
	originX := centerX
	originZ := centerZ
	cols := 1
	for cols*cols < count {
		cols++
	}
	spacing := 2.5
	const placeholderMotionRadius = 3.0
	if allowed := 128 - maxSpawnDist - placeholderMotionRadius; cols > 1 && allowed > 2 {
		limit := allowed * math.Sqrt2 / float64(cols-1)
		if limit < spacing {
			spacing = limit
		}
	}
	if spacing < 0.5 {
		spacing = 0.5
	}
	for i := 0; i < count; i++ {
		col := i % cols
		row := i / cols
		baseX := originX + (float64(col)-float64(cols-1)/2)*spacing
		baseZ := originZ + (float64(row)-float64(cols-1)/2)*spacing
		baseX = clamp(baseX, -limit, limit)
		baseZ = clamp(baseZ, -limit, limit)
		phase := float64(i) * 0.61803398875
		radius := 0.8 + float64(i%5)*0.35
		x := clamp(baseX+radius*math.Cos(phase), -limit, limit)
		z := clamp(baseZ+radius*math.Sin(phase), -limit, limit)
		y := r.world.HeightAt(x, z)
		slot := uint32(i + 1)
		team := TeamBlue
		if slot%2 == 0 {
			team = TeamRed
		}
		r.slots[slot] = true
		r.invalidateRosterCacheLocked()
		r.players[slot] = &Player{
			ID:          slot,
			Team:        team,
			Health:      100,
			placeholder: true,
			Move: MoveState{
				Pos:      mapbake.Vec3{x, y, z},
				Grounded: true,
				Stamina:  r.cfg.Move.StaminaMax,
			},
		}
		r.placeholder[slot] = placeholderSpec{
			baseX:  baseX,
			baseZ:  baseZ,
			radius: radius,
			phase:  phase,
			omega:  0.35 + float64(i%7)*0.03,
			bobAmp: 0.15,
		}
	}
}

// PlaceholderCount returns the number of deterministic placeholder entities.
func (r *Room) PlaceholderCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.placeholder)
}

func (r *Room) spawnPoints(team uint8) [][3]float64 {
	var points [][3]float64
	for _, z := range r.spawns[team] {
		for _, pt := range z.Points {
			points = append(points, [3]float64{pt[0], pt[1], pt[2]})
		}
	}
	return points
}

// stepPlaceholdersLocked advances deterministic placeholder motion. They are
// replicated like players but ignore inputs and do not emit authority frames.
func (r *Room) stepPlaceholdersLocked() {
	if len(r.placeholder) == 0 {
		return
	}
	t := float64(r.tick) * r.dt
	playable := r.world.PlayableSize()
	limit := playable/2 - r.cfg.Move.Radius
	for id, spec := range r.placeholder {
		p := r.players[id]
		if p == nil {
			continue
		}
		ang := spec.phase + spec.omega*t
		x := clamp(spec.baseX+spec.radius*math.Cos(ang), -limit, limit)
		z := clamp(spec.baseZ+spec.radius*math.Sin(ang), -limit, limit)
		vx := -spec.radius * spec.omega * math.Sin(ang)
		vy := spec.bobAmp * spec.omega * math.Cos(ang*2)
		vz := spec.radius * spec.omega * math.Cos(ang)
		y := r.world.HeightAt(x, z)
		yaw := math.Atan2(-vx, -vz)
		p.Move = MoveState{
			Pos:      mapbake.Vec3{x, y, z},
			Vel:      mapbake.Vec3{vx, vy, vz},
			Yaw:      yaw,
			Pitch:    0,
			Grounded: true,
			Stamina:  r.cfg.Move.StaminaMax,
		}
		p.AnimSpeed = math.Hypot(vx, vz)
	}
}

func (r *Room) loadSpawns() {
	for _, z := range r.world.SpawnZones() {
		var team uint8
		switch z.Team {
		case "blue":
			team = TeamBlue
		case "red":
			team = TeamRed
		default:
			continue
		}
		zone := SpawnZone{
			Team:   team,
			Min:    z.Min,
			Max:    z.Max,
			Points: append([]mapbake.Vec3(nil), z.Points...),
		}
		r.spawns[team] = append(r.spawns[team], zone)
	}
}

// Name returns the room name.
func (r *Room) Name() string { return r.cfg.Name }

// World exposes the collision world used by the room.
func (r *Room) World() *mapcollision.World { return r.world }

// AddHook registers a deterministic per-tick hook invoked after the built-in
// logic of the given stage. Hooks run under the room lock and must not call
// Room methods that acquire the same lock. The returned function unregisters it.
func (r *Room) AddHook(stage Stage, fn func(*Room)) func() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nextHook++
	h := &stageHook{id: r.nextHook, fn: fn}
	r.hooks[stage] = append(r.hooks[stage], h)
	return func() {
		r.mu.Lock()
		defer r.mu.Unlock()
		list := r.hooks[stage]
		for i, item := range list {
			if item.id == h.id {
				r.hooks[stage] = append(list[:i], list[i+1:]...)
				break
			}
		}
	}
}

// Join allocates the lowest free stable uint32 slot and spawns the player in
// its deterministic team spawn zone with the legacy T13 trial loadout.
func (r *Room) Join() (uint32, error) {
	return r.joinWithUserAndLoadout(0, classes.Loadout{}, false)
}

// JoinWithLoadout validates the requested five-class loadout and spawns the
// player with its class armor/health/bandages/passives/weapon pool. An empty
// loadout is treated as the legacy Join path.
func (r *Room) JoinWithLoadout(l classes.Loadout) (uint32, error) {
	return r.joinWithUserAndLoadout(0, l, false)
}

// JoinWithUser allocates a player entity linked to an account id and records
// the account as a match participant for T16 reporting.
func (r *Room) JoinWithUser(userID int64) (uint32, error) {
	return r.joinWithUserAndLoadout(userID, classes.Loadout{}, false)
}

// JoinWithUserAndLoadout combines account identity with a five-class loadout.
func (r *Room) JoinWithUserAndLoadout(userID int64, l classes.Loadout) (uint32, error) {
	return r.joinWithUserAndLoadout(userID, l, false)
}

func (r *Room) spawnPositionLocked(team uint8, slot uint32) mapbake.Vec3 {
	playable := r.world.PlayableSize()
	limit := playable/2 - r.cfg.Move.Radius
	var point mapbake.Vec3
	zones := r.spawns[team]
	var points []mapbake.Vec3
	for _, z := range zones {
		points = append(points, z.Points...)
	}
	switch {
	case len(points) > 0:
		point = points[r.rng.intn(len(points))]
	case len(zones) > 0:
		z := zones[0]
		point = mapbake.Vec3{
			z.Min[0] + (z.Max[0]-z.Min[0])*r.rng.float64(),
			0,
			z.Min[2] + (z.Max[2]-z.Min[2])*r.rng.float64(),
		}
	default:
		// Parameterized fallback based on playable size, never a hardcoded
		// 400m map constant.
		sign := -1.0
		if team == TeamRed {
			sign = 1.0
		}
		point = mapbake.Vec3{sign * playable * 0.4, 0, sign * playable * 0.4}
	}
	x := clamp(point[0]+(r.rng.float64()-0.5), -limit, limit)
	z := clamp(point[2]+(r.rng.float64()-0.5), -limit, limit)
	y := r.world.HeightAt(x, z)
	return mapbake.Vec3{x, y, z}
}

// Leave removes the player occupying the given slot and releases it for reuse.
func (r *Room) Leave(playerID uint32) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.leaveLocked(playerID, true)
}

func (r *Room) leaveLocked(playerID uint32, rebalance bool) {
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return
	}
	wasBot := p.bot
	if p.RidingVehicle != 0 {
		if v := r.vehicleByID[p.RidingVehicle]; v != nil {
			r.removeOccupantLocked(v, p, "disconnect")
		} else {
			p.RidingVehicle = 0
			p.VehicleSeat = 0
		}
	}
	team := p.Team
	wasCaptain := p.IsCaptain
	r.clearOwnerC4Locked(playerID, "disconnect")
	if sess, ok := r.placeableRepairers[playerID]; ok {
		delete(r.placeableRepairers, playerID)
		if target := r.placeableByIDLocked(sess.TargetID); target != nil {
			target.Repairing = r.anyRepairerTargetsLocked(target.ID, playerID)
		}
	}
	r.cleanupSpecialOnLeaveLocked(p)
	r.removeDronesOwnedByLocked(playerID, "disconnect")
	r.cleanupMedicalOnLeaveLocked(p)
	r.cleanupSquadOnRemovalLocked(playerID)
	r.removeMarkersOwnedByLocked(playerID, false)
	delete(r.markerForceByPlayer, playerID)
	delete(r.players, playerID)
	delete(r.slots, playerID)
	delete(r.botBrains, playerID)
	delete(r.snapStates, playerID)
	r.invalidateRosterCacheLocked()
	delete(r.destructionPending, playerID)
	delete(r.placeablesPending, playerID)
	delete(r.loadoutDirty, playerID)
	delete(r.loadoutRejected, playerID)
	delete(r.medicalDirty, playerID)
	delete(r.specialDirty, playerID)
	delete(r.specialRejected, playerID)
	delete(r.reconDirty, playerID)
	delete(r.reconRejected, playerID)
	r.interest.RemoveListener(playerID)
	r.promoteCaptainAfterLeaveLocked(team, wasCaptain)
	if !wasBot && rebalance && r.botFillPerTeam > 0 {
		r.rebalanceBotsLocked()
	}
}

// SetAlwaysSend installs a placeholder policy returning entity IDs that must
// always be replicated to a listener regardless of AOI distance (squad
// members, capture points, events). The listener's own entity is always sent
// in addition to these IDs.
func (r *Room) SetAlwaysSend(fn func(listenerID uint32) []uint32) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.alwaysSendFn = fn
}

// AckSnapshot processes a client snapshot acknowledgement. tick confirms the
// client's decoded baseline (0 is ignored); keyframeRequest forces the next
// snapshot to be a full keyframe.
func (r *Room) AckSnapshot(playerID, tick uint32, keyframeRequest bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.players[playerID]; !ok {
		return
	}
	st := r.snapStates[playerID]
	if st == nil {
		st = &snapshotState{pending: make(map[uint32]protocol.Snapshot)}
		r.snapStates[playerID] = st
	}
	if keyframeRequest {
		st.forceKeyframe = true
		r.destructionPending[playerID] = true
		r.initPlaceablesLocked()
		r.placeablesPending[playerID] = true
	}
	if tick == 0 {
		return
	}
	if st.hasBaseline && tick <= st.baseline.Tick {
		return
	}
	snap, ok := st.pending[tick]
	if !ok {
		return
	}
	st.baseline = snap
	st.hasBaseline = true
	for id := range st.pending {
		if id <= tick {
			delete(st.pending, id)
		}
	}
}

// AOISubscriptions returns the entity IDs currently replicated to playerID.
func (r *Room) AOISubscriptions(playerID uint32) []uint32 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.interest.Subscriptions(playerID)
}

// AOINear reports whether playerID is currently in the near snapshot tier.
func (r *Room) AOINear(playerID uint32) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.interest.IsNear(playerID)
}

// SnapshotCounters returns the number of keyframes and deltas generated for a
// player, for tests/diagnostics.
func (r *Room) SnapshotCounters(playerID uint32) (keyframes, deltas uint64) {
	r.mu.Lock()
	defer r.mu.Unlock()
	st := r.snapStates[playerID]
	if st == nil {
		return 0, 0
	}
	return st.keyframesSent, st.deltasSent
}

func (r *Room) invalidateRosterCacheLocked() {
	r.rosterVersion++
}

func (r *Room) sortedPlayersLocked() []*Player {
	if r.sortedPlayersCacheVer != r.rosterVersion || r.sortedPlayersCache == nil {
		out := make([]*Player, 0, len(r.players))
		for _, p := range r.players {
			out = append(out, p)
		}
		sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
		r.sortedPlayersCache = out
		r.sortedPlayersCacheVer = r.rosterVersion
	}
	// Callers historically received a fresh slice; keep that contract with a
	// cheap copy instead of re-sorting.
	out := make([]*Player, len(r.sortedPlayersCache))
	copy(out, r.sortedPlayersCache)
	return out
}

// sortedRealPlayersLocked returns simulated players (humans + bots, excludes
// deterministic placeholders) in stable ID order.
func (r *Room) sortedRealPlayersLocked() []*Player {
	if r.sortedRealCacheVer != r.rosterVersion || r.sortedRealCache == nil {
		out := make([]*Player, 0, len(r.players))
		for _, p := range r.players {
			if p.placeholder {
				continue
			}
			out = append(out, p)
		}
		sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
		r.sortedRealCache = out
		r.sortedRealCacheVer = r.rosterVersion
	}
	out := make([]*Player, len(r.sortedRealCache))
	copy(out, r.sortedRealCache)
	return out
}

// sortedOutboundPlayersLocked returns the session-backed (human) players that
// receive outbound frames. Bots never touch the network so generating frames
// for them would waste CPU and bandwidth accounting.
func (r *Room) sortedOutboundPlayersLocked() []*Player {
	if r.sortedOutboundCacheVer != r.rosterVersion || r.sortedOutboundCache == nil {
		out := make([]*Player, 0, len(r.players))
		for _, p := range r.players {
			if p.placeholder || p.bot {
				continue
			}
			out = append(out, p)
		}
		sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
		r.sortedOutboundCache = out
		r.sortedOutboundCacheVer = r.rosterVersion
	}
	out := make([]*Player, len(r.sortedOutboundCache))
	copy(out, r.sortedOutboundCache)
	return out
}

// SubmitInput validates and queues a client input. Inputs never carry a
// position or velocity; sequence/rate/parameter checks reject tampering and
// spam deterministically in tick time.
func (r *Room) SubmitInput(playerID uint32, in protocol.ClientInput) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	return r.submitInputLocked(p, in)
}

// submitInputLocked is SubmitInput's validation/queueing path shared by bots.
func (r *Room) submitInputLocked(p *Player, in protocol.ClientInput) error {
	if p.tokens < 1 {
		r.rejected++
		return ErrInputRateLimited
	}
	p.tokens -= 1
	if err := validateInput(in); err != nil {
		r.rejected++
		return err
	}
	if p.hasAcceptedSeq {
		if in.Seq <= p.LastAcceptedSeq {
			r.rejected++
			return ErrStaleInput
		}
		if in.Seq-p.LastAcceptedSeq > r.cfg.Input.MaxSeqJump {
			r.rejected++
			return ErrInvalidInput
		}
	}
	if p.hasClientTick {
		if in.ClientTick < p.lastClientTick && p.lastClientTick-in.ClientTick > r.cfg.Input.MaxClientTickBack {
			r.rejected++
			return ErrInvalidInput
		}
		if in.ClientTick > p.lastClientTick && in.ClientTick-p.lastClientTick > r.cfg.Input.MaxClientTickLead {
			r.rejected++
			return ErrInvalidInput
		}
	}
	if len(p.pending) >= r.cfg.Input.QueueCap {
		r.rejected++
		return ErrInputRateLimited
	}
	p.pending = append(p.pending, in)
	p.hasAcceptedSeq = true
	p.LastAcceptedSeq = in.Seq
	p.lastClientTick = in.ClientTick
	p.hasClientTick = true
	r.accepted++
	return nil
}

func validateInput(in protocol.ClientInput) error {
	if in.Seq == 0 {
		return ErrInvalidInput
	}
	if !finite(in.MoveX) || !finite(in.MoveZ) || !finite(in.Yaw) || !finite(in.Pitch) {
		return ErrInvalidInput
	}
	if in.MoveX < -1-1e-6 || in.MoveX > 1+1e-6 || in.MoveZ < -1-1e-6 || in.MoveZ > 1+1e-6 {
		return ErrInvalidInput
	}
	const allowedButtons = uint16(0x0fff) // bits 0..9 original + bits 10..11 weapon slots (T13)
	if in.Buttons&^allowedButtons != 0 {
		return ErrInvalidInput
	}
	maxPitch := 89.0*math.Pi/180.0 + 1e-4
	if in.Pitch < -maxPitch || in.Pitch > maxPitch {
		return ErrInvalidInput
	}
	return nil
}

func finite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

// Step executes exactly one fixed tick in the canonical stage order:
// input -> movement/collision -> weapons/damage -> projectiles/vehicles ->
// capture/rules -> AOI/snapshot. It returns encoded outbound frames.
func (r *Room) Step() []Outbound {
	r.mu.Lock()
	defer r.mu.Unlock()

	r.tick++
	r.lastStages = r.lastStages[:0]
	var frames []Outbound

	r.runBotsLocked()

	r.runStageLocked(StageInput, func() {
		refill := r.cfg.Input.PerSecond / float64(r.cfg.TickRate)
		for _, p := range r.sortedPlayersLocked() {
			p.tokens = math.Min(r.cfg.Input.Burst, p.tokens+refill)
			p.prevInputButtons = p.currentInput.Buttons
			if len(p.pending) > 0 {
				in := p.pending[0]
				p.pending = p.pending[1:]
				p.currentInput = in
				p.lastControlInput = in
				p.lastControlTick = r.tick
				p.LastProcessedSeq = in.Seq
			} else {
				p.currentInput = protocol.ClientInput{
					Seq:        p.LastProcessedSeq,
					ClientTick: p.currentInput.ClientTick,
					Yaw:        p.currentInput.Yaw,
					Pitch:      p.currentInput.Pitch,
				}
			}
		}
	})
	r.runStageLocked(StageMovement, func() {
		r.stepPlaceholdersLocked()
		r.validateDragsLocked()
		for _, p := range r.sortedPlayersLocked() {
			if p.placeholder {
				continue
			}
			oldX, oldZ := p.Move.Pos[0], p.Move.Pos[2]
			if p.RidingVehicle != 0 {
				if v := r.vehicleByID[p.RidingVehicle]; v != nil && v.Alive && int(p.VehicleSeat) < len(v.Seats) && v.Seats[p.VehicleSeat] == p.ID {
					r.syncOccupantPoseLocked(p, v, int(p.VehicleSeat))
				} else {
					p.RidingVehicle = 0
					p.VehicleSeat = 0
				}
			}
			if p.RidingVehicle == 0 {
				if !p.Dead && !p.Downed {
					if p.Grapple.Active && r.specialCfg != nil {
						r.stepGrappleMovementLocked(p)
					} else {
						moveCfg := r.cfg.Move
						mult := p.MoveSpeedMultiplier
						if mult <= 0 {
							mult = 1
						}
						if p.ShieldActive && r.specialCfg != nil {
							mult *= r.specialCfg.RiotShield.MoveSpeedMultiplier
						}
						if p.dragging != 0 {
							mult *= r.medicalCfg.DragSpeedMultiplier
						}
						moveCfg.WalkSpeed *= mult
						moveCfg.SprintSpeed *= mult
						input := p.currentInput
						if p.ShieldActive && r.specialCfg != nil && !r.specialCfg.RiotShield.SprintAllowed {
							input.Buttons &^= protocol.ButtonSprint
						}
						StepMovement(r.world, moveCfg, &p.Move, input, r.dt)
					}
				} else {
					// Downed/dead players cannot self-move; only look direction updates.
					p.Move.Yaw = p.currentInput.Yaw
					p.Move.Pitch = p.currentInput.Pitch
					p.Move.Vel = mapbake.Vec3{}
					p.Move.Sprinting = false
				}
			}
			if r.dt > 0 {
				p.AnimSpeed = math.Hypot(p.Move.Pos[0]-oldX, p.Move.Pos[2]-oldZ) / r.dt
			}
		}
		r.syncDraggedTargetsLocked()
		for _, p := range r.sortedPlayersLocked() {
			if p.placeholder {
				continue
			}
			p.history.Record(r.tick, p.Move.Pos)
		}
	})
	r.runStageLocked(StageCombat, func() {
		r.stageCombatLocked()
	})
	r.runStageLocked(StageProjectilesVehicles, func() {
		r.stageProjectilesLocked()
		r.stageRPGProjectilesLocked()
		r.stageVehiclesLocked()
		r.stagePlaceablesLocked()
		r.stageSpecialLocked()
		r.stageReconLocked()
	})
	r.runStageLocked(StageCaptureRules, func() {
		r.stageRulesLocked()
	})
	r.runStageLocked(StageAOISnapshot, func() {
		r.expireMarkersLocked()
		frames = r.buildOutboundLocked()
		frames = append(frames, r.flushEventFramesLocked()...)
	})
	return frames
}

func (r *Room) runStageLocked(stage Stage, base func()) {
	r.lastStages = append(r.lastStages, stage)
	if base != nil {
		base()
	}
	for _, h := range r.hooks[stage] {
		h.fn(r)
	}
}

func (r *Room) buildOutboundLocked() []Outbound {
	all := r.sortedPlayersLocked()
	real := r.sortedOutboundPlayersLocked()
	if len(real) == 0 {
		return nil
	}
	entities := make([]aoi.Entity, len(all))
	listeners := make([]uint32, len(real))
	states := make(map[uint32]protocol.EntityState, len(all))
	for i, p := range all {
		entities[i] = aoi.Entity{
			ID:  p.ID,
			Pos: aoi.Vec3{X: p.Move.Pos[0], Y: p.Move.Pos[1], Z: p.Move.Pos[2]},
		}
		states[p.ID] = entityStateLocked(p, r.tick)
	}
	for i, p := range real {
		listeners[i] = p.ID
	}
	r.interest.Update(entities, listeners)

	var frames []Outbound
	for _, p := range real {
		if !r.interest.ShouldSend(p.ID, r.tick) {
			continue
		}
		snap := r.aoiSnapshotLocked(p.ID, states)
		frame := r.encodeSnapshotFrameLocked(p.ID, snap)
		frames = append(frames, Outbound{PlayerID: p.ID, Data: frame, Reliable: true})
		r.snapshotFrames++
		r.snapshotBytes += uint64(len(frame))
		if uint32(len(frame)) > r.snapshotMaxBytes {
			r.snapshotMaxBytes = uint32(len(frame))
		}
	}
	if r.tick%r.cfg.StateAckInterval == 0 {
		for _, p := range real {
			state := encodeAuthorityStateLocked(p, r.tick)
			frames = append(frames, Outbound{PlayerID: p.ID, Data: state, Reliable: false})
			r.authorityFrames++
		}
	}
	frames = r.appendDestructionFramesLocked(frames, real)
	frames = r.appendPlaceablesFramesLocked(frames, real)
	frames = r.appendSpecialFramesLocked(frames, real)
	frames = r.appendReconFramesLocked(frames, real)
	frames = r.appendSquadFramesLocked(frames, real)
	frames = r.appendBeaconFramesLocked(frames, real)
	frames = r.appendMedicalFramesLocked(frames, real)
	frames = r.appendMarkerFramesLocked(frames, real)
	frames = append(frames, r.flushDirectFramesLocked()...)
	if r.rules != nil {
		dueAll := r.forceMatchState || r.tick%r.cfg.MatchStateInterval == 0
		var spawnBase *SpawnContext
		if dueAll || len(r.forceMatchStateByPlayer) > 0 {
			base := r.buildSpawnContextBaseLocked()
			spawnBase = &base
		}
		for _, p := range real {
			if !dueAll && !r.forceMatchStateByPlayer[p.ID] {
				continue
			}
			ms := r.matchStateWithBaseLocked(p, spawnBase)
			frames = append(frames, Outbound{PlayerID: p.ID, Data: protocol.EncodeMatchState(ms), Reliable: true})
		}
		if dueAll || len(r.forceMatchStateByPlayer) > 0 {
			r.forceMatchState = false
			r.forceMatchStateByPlayer = make(map[uint32]bool)
		}
	}
	if len(r.vehicleEntries) > 0 && (r.forceVehiclesState || (r.cfg.Vehicles.StateInterval > 0 && r.tick%r.cfg.Vehicles.StateInterval == 0)) {
		stateFrame := protocol.EncodeVehiclesState(r.vehicleStateMessageLocked())
		for _, p := range real {
			frames = append(frames, Outbound{PlayerID: p.ID, Data: stateFrame, Reliable: true})
		}
		r.forceVehiclesState = false
	}
	for _, p := range real {
		if !r.loadoutDirty[p.ID] {
			continue
		}
		st := r.loadoutStateLocked(p)
		frames = append(frames, Outbound{PlayerID: p.ID, Data: protocol.EncodeLoadoutState(st), Reliable: true})
		delete(r.loadoutDirty, p.ID)
		delete(r.loadoutRejected, p.ID)
	}
	for _, p := range real {
		if !r.toolDirty[p.ID] {
			continue
		}
		frames = append(frames, Outbound{PlayerID: p.ID, Data: protocol.EncodeToolState(r.toolStateLocked(p)), Reliable: true})
		delete(r.toolDirty, p.ID)
		delete(r.toolRejected, p.ID)
	}
	for _, f := range frames {
		r.outboundFrames++
		r.outboundBytes += uint64(len(f.Data))
	}
	return frames
}

func (r *Room) aoiSnapshotLocked(listenerID uint32, states map[uint32]protocol.EntityState) protocol.Snapshot {
	ids := r.interest.Subscriptions(listenerID)
	entities := make([]protocol.EntityState, 0, len(ids))
	for _, id := range ids {
		if st, ok := states[id]; ok {
			entities = append(entities, st)
		}
	}
	return protocol.Snapshot{Tick: r.tick, Entities: entities, Removed: []uint32{}}
}

func (r *Room) encodeSnapshotFrameLocked(playerID uint32, snap protocol.Snapshot) []byte {
	st := r.snapStates[playerID]
	if st == nil {
		st = &snapshotState{pending: make(map[uint32]protocol.Snapshot)}
		r.snapStates[playerID] = st
	}
	periodic := st.lastKeyframeTick == 0 ||
		r.tick-st.lastKeyframeTick >= r.cfg.AOI.KeyframeInterval
	keyframe := st.forceKeyframe || !st.hasBaseline || periodic
	var data []byte
	if !keyframe {
		encoded, err := protocol.EncodeSnapshotDelta(st.baseline, snap)
		if err == nil {
			data = encoded
			st.deltasSent++
		} else {
			keyframe = true
		}
	}
	if keyframe {
		data = protocol.EncodeSnapshot(snap)
		st.keyframesSent++
		st.lastKeyframeTick = r.tick
		st.forceKeyframe = false
	}
	st.lastSentTick = r.tick
	st.pending[r.tick] = snap
	for len(st.pending) > maxPendingSnapshots {
		oldest := uint32(0)
		first := true
		for id := range st.pending {
			if first || id < oldest {
				oldest = id
				first = false
			}
		}
		if oldest == 0 {
			break
		}
		delete(st.pending, oldest)
	}
	return data
}

func encodeAuthorityStateLocked(p *Player, tick uint32) []byte {
	flags := combatFlagsLocked(p)
	stamina := uint8(math.Max(0, math.Min(255, math.Floor(p.Move.Stamina+0.5))))
	return protocol.EncodeAuthorityState(protocol.AuthorityState{
		Tick:             tick,
		PlayerID:         p.ID,
		LastProcessedSeq: p.LastProcessedSeq,
		Pos:              protocol.Vec3{X: p.Move.Pos[0], Y: p.Move.Pos[1], Z: p.Move.Pos[2]},
		Vel:              protocol.Vec3{X: p.Move.Vel[0], Y: p.Move.Vel[1], Z: p.Move.Vel[2]},
		Yaw:              p.Move.Yaw,
		Pitch:            p.Move.Pitch,
		Flags:            flags,
		Stamina:          stamina,
	})
}

// AuthorityState returns the authoritative movement state for a player.
func (r *Room) AuthorityState(playerID uint32) (protocol.AuthorityState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok {
		return protocol.AuthorityState{}, false
	}
	flags := combatFlagsLocked(p)
	return protocol.AuthorityState{
		Tick:             r.tick,
		PlayerID:         p.ID,
		LastProcessedSeq: p.LastProcessedSeq,
		Pos:              protocol.Vec3{X: p.Move.Pos[0], Y: p.Move.Pos[1], Z: p.Move.Pos[2]},
		Vel:              protocol.Vec3{X: p.Move.Vel[0], Y: p.Move.Vel[1], Z: p.Move.Vel[2]},
		Yaw:              p.Move.Yaw,
		Pitch:            p.Move.Pitch,
		Flags:            flags,
		Stamina:          uint8(math.Max(0, math.Min(255, math.Floor(p.Move.Stamina+0.5)))),
	}, true
}

// Position returns a player's authoritative feet position.
func (r *Room) Position(playerID uint32) (mapbake.Vec3, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok {
		return mapbake.Vec3{}, false
	}
	return p.Move.Pos, true
}

// Snapshot returns the current full keyframe snapshot of all entities.
func (r *Room) Snapshot() protocol.Snapshot {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.snapshotLocked(r.sortedPlayersLocked())
}

func (r *Room) snapshotLocked(players []*Player) protocol.Snapshot {
	entities := make([]protocol.EntityState, 0, len(players))
	for _, p := range players {
		entities = append(entities, entityStateLocked(p, r.tick))
	}
	sort.Slice(entities, func(i, j int) bool { return entities[i].ID < entities[j].ID })
	return protocol.Snapshot{Tick: r.tick, Entities: entities, Removed: []uint32{}}
}

func entityStateLocked(p *Player, tick uint32) protocol.EntityState {
	flags := combatFlagsLocked(p)
	return protocol.EntityState{
		ID:     p.ID,
		Pos:    protocol.Vec3{X: p.Move.Pos[0], Y: p.Move.Pos[1], Z: p.Move.Pos[2]},
		Yaw:    p.Move.Yaw,
		Pitch:  p.Move.Pitch,
		Vel:    protocol.Vec3{X: p.Move.Vel[0], Y: p.Move.Vel[1], Z: p.Move.Vel[2]},
		Health: p.Health,
		Armor:  p.Armor,
		Team:   p.Team,
		Anim:   p.animStateAtTick(tick),
		Flags:  flags,
	}
}

// Tick returns the number of ticks stepped so far.
func (r *Room) Tick() uint32 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.tick
}

// PlayerCount returns the number of session-backed players (excludes
// deterministic placeholders and AI bots).
func (r *Room) PlayerCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	count := 0
	for _, p := range r.players {
		if p.placeholder || p.bot {
			continue
		}
		count++
	}
	return count
}

// Stats returns room counters.
func (r *Room) Stats() Stats {
	r.mu.Lock()
	defer r.mu.Unlock()
	return Stats{
		Name:             r.cfg.Name,
		Players:          len(r.players),
		Inputs:           r.accepted,
		Rejected:         r.rejected,
		Tick:             r.tick,
		OutboundFrames:   r.outboundFrames,
		OutboundBytes:    r.outboundBytes,
		SnapshotFrames:   r.snapshotFrames,
		SnapshotBytes:    r.snapshotBytes,
		SnapshotMaxBytes: r.snapshotMaxBytes,
		AuthorityFrames:  r.authorityFrames,
		CombatRejects:    r.totalCombatRejects,
		Shots:            r.totalShots,
		Kills:            r.totalKills,
	}
}

// LastStages returns the stages executed during the most recent tick.
func (r *Room) LastStages() []Stage {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]Stage(nil), r.lastStages...)
}

// Digest returns a SHA-256 digest of the complete deterministic room state
// (tick, RNG state, counters and all player state) for replay tests.
func (r *Room) Digest() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	h := sha256.New()
	writeU32 := func(v uint32) {
		var buf [4]byte
		binary.LittleEndian.PutUint32(buf[:], v)
		h.Write(buf[:])
	}
	writeU64 := func(v uint64) {
		var buf [8]byte
		binary.LittleEndian.PutUint64(buf[:], v)
		h.Write(buf[:])
	}
	writeF64 := func(v float64) { writeU64(math.Float64bits(v)) }

	writeU32(r.tick)
	writeU64(r.rng.state)
	writeU64(r.accepted)
	writeU64(r.rejected)
	players := r.sortedPlayersLocked()
	writeU32(uint32(len(players)))
	for _, p := range players {
		writeU32(p.ID)
		h.Write([]byte{p.Team})
		for i := 0; i < 3; i++ {
			writeF64(p.Move.Pos[i])
			writeF64(p.Move.Vel[i])
		}
		writeF64(p.Move.Yaw)
		writeF64(p.Move.Pitch)
		writeF64(p.Move.Stamina)
		if p.Move.Grounded {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		if p.Move.Sprinting {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeU32(p.FireAnimUntilTick)
		writeU32(p.HitAnimUntilTick)
		writeF64(p.AnimSpeed)
		writeU32(p.LastAcceptedSeq)
		writeU32(p.LastProcessedSeq)
		writeU32(p.RespawnReadyTick)
		writeU32(p.RespawnCount)
		if p.DeathProcessed {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeU32(uint32(len(p.pending)))
		writeU32(p.RidingVehicle)
		writeU32(p.VehicleSeat)
		h.Write([]byte{p.Health, p.Armor})
		if p.Dead {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		for _, s := range []string{p.ClassID, p.Loadout.Primary, p.Loadout.Secondary, p.Loadout.Gadget, p.Loadout.Armor, p.Loadout.Attachments, p.PendingLoadout.ClassID, p.PendingLoadout.Primary, p.PendingLoadout.Attachments, p.ArmorClass} {
			h.Write([]byte(s))
			h.Write([]byte{0})
		}
		if p.ExplicitLoadout {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		if p.HasPendingLoadout {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		if p.IsCaptain {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeU32(uint32(p.MaxHealth))
		writeU32(uint32(p.MaxArmor))
		writeU32(uint32(p.Bandages))
		writeU32(uint32(p.MaxBandages))
		writeF64(p.MoveSpeedMultiplier)
		writeF64(p.ArmorReduction)
		writeU32(uint32(p.Weapon.Active))
		writeF64(p.Weapon.FireTimer)
		if p.Weapon.Reloading {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeF64(p.Weapon.ReloadTime)
		writeU32(uint32(p.Weapon.ReloadSlot))
		if p.Weapon.Switching {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeF64(p.Weapon.SwitchTime)
		writeU32(uint32(p.Weapon.SwitchTo))
		if p.Weapon.ADS {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeF64(p.Weapon.ADSProgress)
		writeU32(uint32(len(p.Weapon.Weapons)))
		for _, inst := range p.Weapon.Weapons {
			h.Write([]byte(inst.ID))
			h.Write([]byte{0})
			writeU32(uint32(inst.Ammo))
			writeU32(uint32(inst.Reserve))
		}
		// T23 engineer tool state.
		for _, s := range []string{p.Tool.ToolID, p.Tool.Variant, p.Tool.lastTargetText} {
			h.Write([]byte(s))
			h.Write([]byte{0})
		}
		writeF64(p.Tool.FireTimer)
		if p.Tool.Reloading {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeF64(p.Tool.ReloadTime)
		for _, id := range r.engineerVariantOrder() {
			writeU32(uint32(p.Tool.Loaded[id]))
			writeU32(uint32(p.Tool.Reserve[id]))
		}
		if p.Tool.hasRepair {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeU32(p.Tool.lastRepairTick)
		writeU32(p.Tool.lastTargetID)
		writeU32(uint32(maxInt(p.Tool.lastTargetHealth, 0)))
		writeU32(uint32(maxInt(p.Tool.lastTargetMax, 0)))
		if p.history != nil {
			samples := p.history.Samples()
			writeU32(uint32(len(samples)))
			for _, sample := range samples {
				writeU32(sample.Tick)
				for k := 0; k < 3; k++ {
					writeF64(sample.Pos[k])
				}
			}
		}
	}
	writeU32(uint32(len(r.projectiles)))
	for _, proj := range r.projectiles {
		writeU64(proj.ID)
		writeU32(proj.OwnerID)
		h.Write([]byte{proj.Team})
		h.Write([]byte(proj.WeaponID))
		for k := 0; k < 3; k++ {
			writeF64(proj.Pos[k])
			writeF64(proj.Vel[k])
		}
		writeF64(proj.Life)
		writeF64(proj.MaxRange)
		writeF64(proj.Traveled)
		writeF64(proj.Gravity)
		ids := make([]uint32, 0, len(proj.TargetPoses))
		for id := range proj.TargetPoses {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		writeU32(uint32(len(ids)))
		for _, id := range ids {
			pose := proj.TargetPoses[id]
			writeU32(pose.ID)
			h.Write([]byte{pose.Team})
			for k := 0; k < 3; k++ {
				writeF64(pose.Pos[k])
			}
			writeF64(pose.Radius)
			writeF64(pose.Height)
		}
	}
	writeU32(uint32(len(r.rpgProjectiles)))
	for _, proj := range r.rpgProjectiles {
		writeU64(proj.ID)
		writeU32(proj.OwnerID)
		h.Write([]byte{proj.Team})
		h.Write([]byte(proj.Variant))
		h.Write([]byte{0})
		h.Write([]byte(proj.AmmoType))
		h.Write([]byte{0})
		for k := 0; k < 3; k++ {
			writeF64(proj.Pos[k])
			writeF64(proj.Vel[k])
		}
		writeF64(proj.Life)
		writeF64(proj.MaxRange)
		writeF64(proj.Traveled)
		writeF64(proj.Gravity)
	}
	if r.rules != nil {
		res := r.rules.Result()
		writeU32(uint32(res.Status))
		writeU32(uint32(res.Winner))
		h.Write([]byte(res.Reason))
		h.Write([]byte{0})
		writeU32(res.Ticks)
		writeF64(res.BlueTickets)
		writeF64(res.RedTickets)
		if res.Overtime {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		points := r.rules.Points()
		writeU32(uint32(len(points)))
		for _, pt := range points {
			h.Write([]byte(pt.ID))
			h.Write([]byte{0})
			h.Write([]byte{byte(pt.Owner)})
			writeF64(pt.Progress)
			h.Write([]byte{byte(pt.ProgressTeam)})
			if pt.SpawnLocked {
				h.Write([]byte{1})
			} else {
				h.Write([]byte{0})
			}
		}
	}
	writeU64(r.totalCombatRejects)
	writeU64(r.totalShots)
	writeU64(r.totalKills)
	// T20 medical state.
	for _, p := range players {
		writeU32(p.ID)
		writeU32(p.BleedEndTick)
		writeU32(p.DownedBy)
		writeU32(p.DownedWeapon)
		if p.DownedHeadshot {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeU32(p.DownedAtTick)
		writeU32(p.LastCombatTick)
		writeU32(p.medAction)
		writeU32(p.medActionTarget)
		writeF64(p.medActionElapsed)
		writeF64(p.medActionDuration)
		writeF64(p.bandageCooldown)
		writeU32(p.dragging)
		writeU32(p.draggedBy)
		if p.medicKitActive {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeF64(p.medicKitRemain)
		writeF64(p.medicKitCooldown)
		writeF64(p.medicKitPlaceCooldown)
		writeF64(p.medicKitHealAccum)
		writeF64(p.pendingHeal)
		writeU32(p.pendingHealSource)
		writeU32(p.pendingHealKind)
		writeF64(p.BandageUseSpeedMultiplier)
		writeF64(p.ReviveSpeedMultiplier)
		for _, flag := range []bool{p.Downed} {
			if flag {
				h.Write([]byte{1})
			} else {
				h.Write([]byte{0})
			}
		}
	}
	writeU32(uint32(len(r.placedKits)))
	for _, kit := range r.placedKits {
		writeU32(kit.ID)
		writeU32(kit.OwnerID)
		h.Write([]byte{kit.Team})
		for k := 0; k < 3; k++ {
			writeF64(kit.Pos[k])
		}
		writeU32(uint32(kit.Health))
		writeU32(uint32(kit.MaxHealth))
		writeF64(kit.Radius)
		writeF64(kit.HealPerSec)
		writeU32(kit.ExpireTick)
		writeF64(kit.HealAccum)
		writeU32(kit.CreatedTick)
	}
	// T28 squad spawn beacon state + cooldowns.
	writeU32(uint32(len(r.squadBeacons)))
	for _, b := range r.squadBeacons {
		h.Write([]byte(b.ID))
		h.Write([]byte{0})
		h.Write([]byte(b.SquadID))
		h.Write([]byte{0})
		h.Write([]byte{b.Team})
		writeU32(b.OwnerID)
		for k := 0; k < 3; k++ {
			writeF64(b.Pos[k])
		}
		writeF64(b.Yaw)
		writeU32(uint32(b.Health))
		writeU32(uint32(b.MaxHealth))
		writeU32(b.CreatedTick)
		writeU32(b.ExpireTick)
	}
	squadIDs := make([]string, 0, len(r.beaconCooldowns))
	for id := range r.beaconCooldowns {
		squadIDs = append(squadIDs, id)
	}
	sort.Strings(squadIDs)
	writeU32(uint32(len(squadIDs)))
	for _, id := range squadIDs {
		h.Write([]byte(id))
		h.Write([]byte{0})
		writeU32(r.beaconCooldowns[id])
	}
	reasons := make([]string, 0, len(r.combatRejectCounts))
	for reason := range r.combatRejectCounts {
		reasons = append(reasons, reason)
	}
	sort.Strings(reasons)
	writeU32(uint32(len(reasons)))
	for _, reason := range reasons {
		h.Write([]byte(reason))
		h.Write([]byte{0})
		writeU64(r.combatRejectCounts[reason])
	}
	writeU32(uint32(len(r.pendingEvents)))
	for _, ev := range r.pendingEvents {
		writeU32(uint32(ev.Kind))
		writeU32(ev.Tick)
		writeU32(ev.ActorID)
		writeU32(ev.TargetID)
		writeU32(ev.Param1)
		writeU32(ev.Param2)
		writeF64(ev.Value)
		writeF64(ev.PosX)
		writeF64(ev.PosY)
		writeF64(ev.PosZ)
		writeF64(ev.DirX)
		writeF64(ev.DirY)
		writeF64(ev.DirZ)
		h.Write([]byte(ev.Text))
		h.Write([]byte{0})
	}
	writeU32(uint32(len(r.vehicleEntries)))
	for _, v := range r.sortedVehiclesLocked() {
		writeU32(v.ID)
		h.Write([]byte(v.SpawnID))
		h.Write([]byte{0})
		h.Write([]byte(v.Def.Type))
		h.Write([]byte{0})
		h.Write([]byte{byte(v.Team)})
		if v.Alive {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		for k := 0; k < 3; k++ {
			writeF64(v.State.Pos[k])
		}
		writeF64(v.State.Yaw)
		writeF64(v.State.Speed)
		writeF64(v.State.VerticalSpeed)
		writeF64(v.State.Pitch)
		writeF64(v.State.Roll)
		writeU32(v.LastDamageTick)
		writeU32(uint32(len(v.Guns)))
		for _, gun := range v.Guns {
			writeU32(uint32(gun.Ammo))
			writeU32(uint32(gun.Reserve))
			writeF64(gun.Heat)
			if gun.Overheated {
				h.Write([]byte{1})
			} else {
				h.Write([]byte{0})
			}
			if gun.Reloading {
				h.Write([]byte{1})
			} else {
				h.Write([]byte{0})
			}
			writeF64(gun.ReloadRemaining)
			writeF64(gun.Cooldown)
			writeF64(gun.AimYaw)
			writeF64(gun.AimPitch)
		}
		writeU32(uint32(v.Health))
		writeU32(v.RespawnTick)
		writeU32(v.CooldownTicks)
		writeU32(uint32(len(v.Seats)))
		for _, occupant := range v.Seats {
			writeU32(occupant)
		}
	}
	if r.destruction != nil {
		d := r.destruction.Digest()
		writeU32(uint32(len(d)))
		h.Write([]byte(d))
	}
	r.placeablesDigestLocked(h, writeU32, writeF64)
	if r.squad != nil {
		d := r.squad.DigestString()
		writeU32(uint32(len(d)))
		h.Write([]byte(d))
	}
	// T29 social state (markers sorted by id; chat counters/audit).
	writeU32(uint32(len(r.markers)))
	for _, m := range r.markers {
		writeU32(m.ID)
		writeU32(m.OwnerID)
		h.Write([]byte{m.Team})
		h.Write([]byte(m.SquadID))
		h.Write([]byte{0})
		writeU32(m.Type)
		writeU32(m.Scope)
		for k := 0; k < 3; k++ {
			writeF64(m.Pos[k])
		}
		writeF64(m.Yaw)
		writeU32(m.CreatedTick)
		writeU32(m.ExpireTick)
	}
	writeU64(r.chatTotal)
	writeU32(uint32(r.nextMarkerID))
	r.specialDigestLocked(h, writeU32, writeF64)
	r.reconDigestLocked(h, writeU32, writeF64)
	return hex.EncodeToString(h.Sum(nil))
}

// String implements fmt.Stringer for debugging/logging.
func (r *Room) String() string {
	st := r.Stats()
	return fmt.Sprintf("room.Room{name=%s tick=%d players=%d}", st.Name, st.Tick, st.Players)
}
