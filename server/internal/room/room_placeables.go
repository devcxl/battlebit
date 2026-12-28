package room

import (
	"errors"
	"fmt"
	"log"
	"math"
	"sort"
	"strings"

	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/placeables"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// ErrPlaceableRejected wraps every audited placeable command rejection.
var ErrPlaceableRejected = errors.New("room: placeable command rejected")

// PlaceableRejectRecord is one audited rejected placeable request/action.
type PlaceableRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	Action   uint32
	Kind     string
	TargetID uint32
	Reason   string
}

// PlaceableView is a read-only snapshot of one placeable for tests/debug/UI.
type PlaceableView struct {
	ID        uint32
	Kind      string
	Category  string
	OwnerID   uint32
	Team      uint8
	Pos       mapbake.Vec3
	Normal    mapbake.Vec3
	Yaw       float64
	Health    int
	MaxHealth int
	State     uint32
	Repairing bool
	BoxID     string
	RubbleBox *protocol.RubbleBox
}

type placeableEntry struct {
	ID              uint32
	Kind            string
	Category        string // "c4" | "mine" | "fort"
	Def             placeables.FortificationDef
	OwnerID         uint32
	Team            uint8
	Pos             mapbake.Vec3
	Normal          mapbake.Vec3
	Yaw             float64
	Health          int
	MaxHealth       int
	Material        string
	State           uint32
	BoxID           string
	RubbleBox       *protocol.RubbleBox
	ExplosionRadius float64
	ExplosionDamage float64
	VehicleDamage   float64
	Repairing       bool
}

type placeableRepairSession struct {
	TargetID      uint32
	AccumHP       float64
	NextEventTick uint32
}

// RepairTarget (placeables.RepairTarget) implementation for fortifications,
// available to future T23 repair tools/vehicles.
var _ placeables.RepairTarget = (*placeableEntry)(nil)

func (e *placeableEntry) RepairID() uint32   { return e.ID }
func (e *placeableEntry) RepairKind() string { return e.Kind }
func (e *placeableEntry) RepairHealth() (int, int) {
	return e.Health, e.MaxHealth
}
func (e *placeableEntry) RepairRange() float64 { return e.Def.RepairRange }
func (e *placeableEntry) RepairRate() float64  { return e.Def.RepairRate }
func (e *placeableEntry) Repairable() bool {
	return e.State == protocol.PlaceableStateActive && e.Category == "fort" && e.Def.Repairable
}
func (e *placeableEntry) ApplyRepair(amount int) (int, bool) {
	if amount <= 0 || e.State != protocol.PlaceableStateActive {
		return e.Health, false
	}
	e.Health += amount
	if e.Health >= e.MaxHealth {
		e.Health = e.MaxHealth
		return e.Health, true
	}
	return e.Health, false
}

func (r *Room) initPlaceablesLocked() {
	if r.placeableByID == nil {
		r.placeableByID = make(map[uint32]*placeableEntry)
	}
	if r.placeableRejectCounts == nil {
		r.placeableRejectCounts = make(map[string]uint64)
	}
	if r.placeableCooldowns == nil {
		r.placeableCooldowns = make(map[string]uint32)
	}
	if r.placeableRepairers == nil {
		r.placeableRepairers = make(map[uint32]*placeableRepairSession)
	}
	if r.placeablesPending == nil {
		r.placeablesPending = make(map[uint32]bool)
	}
}

func (r *Room) sortedPlaceablesLocked() []*placeableEntry {
	r.initPlaceablesLocked()
	out := make([]*placeableEntry, 0, len(r.placeableEntries))
	for _, e := range r.placeableEntries {
		if e != nil {
			out = append(out, e)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (r *Room) activePlaceablesLocked() []*placeableEntry {
	all := r.sortedPlaceablesLocked()
	out := make([]*placeableEntry, 0, len(all))
	for _, e := range all {
		if e.State == protocol.PlaceableStateActive {
			out = append(out, e)
		}
	}
	return out
}

func (r *Room) placeableByIDLocked(id uint32) *placeableEntry {
	return r.placeableByID[id]
}

func (r *Room) countOwnerPlaceablesLocked(ownerID uint32, kind string) int {
	n := 0
	for _, e := range r.placeableEntries {
		if e.State == protocol.PlaceableStateActive && e.OwnerID == ownerID && e.Kind == kind {
			n++
		}
	}
	return n
}

func (r *Room) countTeamPlaceablesLocked(team uint8, kind string) int {
	n := 0
	for _, e := range r.placeableEntries {
		if e.State == protocol.PlaceableStateActive && e.Team == team && e.Kind == kind {
			n++
		}
	}
	return n
}

func (r *Room) placeableStateLocked() protocol.PlaceablesState {
	entries := r.sortedPlaceablesLocked()
	out := protocol.PlaceablesState{Tick: r.tick, Placeables: make([]protocol.PlaceableState, 0, len(entries))}
	for _, e := range entries {
		out.Placeables = append(out.Placeables, protocol.PlaceableState{
			ID: e.ID, Kind: e.Kind, OwnerID: e.OwnerID, Team: uint32(e.Team),
			PosX: e.Pos[0], PosY: e.Pos[1], PosZ: e.Pos[2],
			NormalX: e.Normal[0], NormalY: e.Normal[1], NormalZ: e.Normal[2],
			Yaw: e.Yaw, Health: uint32(maxInt(e.Health, 0)), MaxHealth: uint32(maxInt(e.MaxHealth, 0)),
			State: e.State, Repairing: e.Repairing,
		})
	}
	return out
}

func (r *Room) appendPlaceablesFramesLocked(frames []Outbound, real []*Player) []Outbound {
	if len(real) == 0 {
		return frames
	}
	interval := r.cfg.Placeables.KeyframeIntervalTicks
	periodic := interval > 0 && r.tick%interval == 0
	force := r.forcePlaceablesState
	if !periodic && !force && len(r.placeablesPending) == 0 {
		return frames
	}
	data := protocol.EncodePlaceablesState(r.placeableStateLocked())
	for _, p := range real {
		if !periodic && !force && !r.placeablesPending[p.ID] {
			continue
		}
		frames = append(frames, Outbound{PlayerID: p.ID, Data: data, Reliable: true})
		delete(r.placeablesPending, p.ID)
	}
	r.forcePlaceablesState = false
	return frames
}

// PlaceablesState returns the authoritative full placeable keyframe.
func (r *Room) PlaceablesState() protocol.PlaceablesState {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.placeableStateLocked()
}

// Placeables returns read-only snapshots of all placeables sorted by id.
func (r *Room) Placeables() []PlaceableView {
	r.mu.Lock()
	defer r.mu.Unlock()
	entries := r.sortedPlaceablesLocked()
	out := make([]PlaceableView, 0, len(entries))
	for _, e := range entries {
		var rb *protocol.RubbleBox
		if e.RubbleBox != nil {
			copy := *e.RubbleBox
			rb = &copy
		}
		out = append(out, PlaceableView{
			ID: e.ID, Kind: e.Kind, Category: e.Category, OwnerID: e.OwnerID, Team: e.Team,
			Pos: e.Pos, Normal: e.Normal, Yaw: e.Yaw, Health: e.Health, MaxHealth: e.MaxHealth,
			State: e.State, Repairing: e.Repairing, BoxID: e.BoxID, RubbleBox: rb,
		})
	}
	return out
}

// PlaceableByID returns one placeable view.
func (r *Room) PlaceableByID(id uint32) (PlaceableView, bool) {
	for _, v := range r.Placeables() {
		if v.ID == id {
			return v, true
		}
	}
	return PlaceableView{}, false
}

// PlaceableRejectCounts returns audited placeable rejection counters.
func (r *Room) PlaceableRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.placeableRejectCounts))
	for k, v := range r.placeableRejectCounts {
		out[k] = v
	}
	return out
}

// PlaceableRejectLog returns the bounded recent placeable rejection audit log.
func (r *Room) PlaceableRejectLog() []PlaceableRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]PlaceableRejectRecord(nil), r.placeableRejectLog...)
}

func (r *Room) recordPlaceableRejectLocked(playerID uint32, cmd protocol.PlaceablesCommand, reason string) error {
	r.initPlaceablesLocked()
	r.placeableRejectCounts[reason]++
	r.placeableRejectLog = append(r.placeableRejectLog, PlaceableRejectRecord{
		Tick: r.tick, PlayerID: playerID, Action: cmd.Action, Kind: cmd.Kind,
		TargetID: cmd.TargetID, Reason: reason,
	})
	const maxAudit = 256
	if len(r.placeableRejectLog) > maxAudit {
		copy(r.placeableRejectLog, r.placeableRejectLog[len(r.placeableRejectLog)-maxAudit:])
		r.placeableRejectLog = r.placeableRejectLog[:maxAudit]
	}
	log.Printf("placeables: rejected player=%d action=%d kind=%s target=%d reason=%s tick=%d",
		playerID, cmd.Action, cmd.Kind, cmd.TargetID, reason, r.tick)
	ev := protocol.Event{
		Kind: protocol.EventPlaceableDenied, Tick: r.tick, ActorID: playerID,
		TargetID: cmd.TargetID, Text: reason, Param1: cmd.Action, Param2: 0,
	}
	r.pendingEvents = append(r.pendingEvents, ev)
	return fmt.Errorf("%w: %s", ErrPlaceableRejected, reason)
}

func (r *Room) placeableCooldownReadyLocked(playerID uint32, token string) bool {
	r.initPlaceablesLocked()
	key := fmt.Sprintf("%d:%s", playerID, token)
	return r.tick >= r.placeableCooldowns[key]
}

func (r *Room) setPlaceableCooldownLocked(playerID uint32, token string, seconds float64) {
	r.initPlaceablesLocked()
	ticks := uint32(math.Ceil(seconds * float64(r.cfg.TickRate)))
	if ticks < 1 && seconds > 0 {
		ticks = 1
	}
	key := fmt.Sprintf("%d:%s", playerID, token)
	r.placeableCooldowns[key] = r.tick + ticks
}

func (r *Room) repairMultiplierLocked(p *Player) float64 {
	mult := 1.0
	if r.classReg != nil {
		if def, ok := r.classReg.ClassByID(p.ClassID); ok {
			if def.Passives.RepairSpeedMultiplier > mult {
				mult = def.Passives.RepairSpeedMultiplier
			}
			if def.Passives.BuildSpeedMultiplier > mult {
				mult = def.Passives.BuildSpeedMultiplier
			}
		}
	}
	return mult
}

func (r *Room) emitPlaceableEventLocked(ev protocol.Event) protocol.Event {
	r.pendingEvents = append(r.pendingEvents, ev)
	return ev
}

func (r *Room) placeableBoxFor(e *placeableEntry) mapbake.StaticBox {
	id := fmt.Sprintf("placeable/%d", e.ID)
	if e.Category == "fort" {
		hx, hz := rotatedHalfExtents(e.Def.Width, e.Def.Depth, e.Yaw)
		return mapbake.StaticBox{
			ID: id, InstanceID: id, PrefabID: e.Def.Prefab, PartID: "body",
			Min:      mapbake.Vec3{e.Pos[0] - hx, e.Pos[1], e.Pos[2] - hz},
			Max:      mapbake.Vec3{e.Pos[0] + hx, e.Pos[1] + e.Def.Height, e.Pos[2] + hz},
			Material: e.Material, PartType: "fortification",
		}
	}
	// Mine: low profile box so bullets/explosions can hit it while players can
	// step over (height below MaxStep).
	const half = 0.3
	const height = 0.18
	return mapbake.StaticBox{
		ID: id, InstanceID: id, PrefabID: "landmine", PartID: "body",
		Min:      mapbake.Vec3{e.Pos[0] - half, e.Pos[1], e.Pos[2] - half},
		Max:      mapbake.Vec3{e.Pos[0] + half, e.Pos[1] + height, e.Pos[2] + half},
		Material: e.Material, PartType: "mine",
	}
}

func rotatedHalfExtents(width, depth, yaw float64) (hx, hz float64) {
	c := math.Abs(math.Cos(yaw))
	s := math.Abs(math.Sin(yaw))
	hx = (c*width + s*depth) / 2
	hz = (s*width + c*depth) / 2
	return hx, hz
}

func (r *Room) placeableRubbleFor(e *placeableEntry) protocol.RubbleBox {
	hx, hz := rotatedHalfExtents(e.Def.Width, e.Def.Depth, e.Yaw)
	height := e.Def.Height * r.cfg.Placeables.Rubble.HeightFraction
	if height < r.cfg.Placeables.Rubble.MinHeight {
		height = r.cfg.Placeables.Rubble.MinHeight
	}
	if height > r.cfg.Placeables.Rubble.MaxHeight {
		height = r.cfg.Placeables.Rubble.MaxHeight
	}
	if height > e.Def.Height {
		height = e.Def.Height
	}
	return protocol.RubbleBox{
		ID:         fmt.Sprintf("rubble/placeable/%d", e.ID),
		InstanceID: fmt.Sprintf("placeable/%d", e.ID),
		MinX:       cleanCoordinate(e.Pos[0] - hx),
		MinY:       cleanCoordinate(e.Pos[1]),
		MinZ:       cleanCoordinate(e.Pos[2] - hz),
		MaxX:       cleanCoordinate(e.Pos[0] + hx),
		MaxY:       cleanCoordinate(e.Pos[1] + height),
		MaxZ:       cleanCoordinate(e.Pos[2] + hz),
	}
}

func cleanCoordinate(v float64) float64 {
	if v == 0 {
		return 0
	}
	return v
}

func boxFaceNormal(box mapbake.StaticBox, pt mapbake.Vec3) mapbake.Vec3 {
	// Choose the face whose plane is closest to the hit point.
	bestAxis := 1
	bestSign := -1.0
	bestDist := math.Inf(1)
	for axis := 0; axis < 3; axis++ {
		dMin := math.Abs(pt[axis] - box.Min[axis])
		if dMin < bestDist {
			bestDist = dMin
			bestAxis = axis
			bestSign = -1
		}
		dMax := math.Abs(box.Max[axis] - pt[axis])
		if dMax < bestDist {
			bestDist = dMax
			bestAxis = axis
			bestSign = 1
		}
	}
	out := mapbake.Vec3{0, 0, 0}
	out[bestAxis] = bestSign
	return out
}

func (r *Room) computeC4PlacementLocked(p *Player, cfg placeables.C4Config) (mapbake.Vec3, mapbake.Vec3, string, string) {
	eye := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.combatCfg.EyeHeight, p.Move.Pos[2]}
	dir := combat.AimDirection(p.Move.Yaw, p.Move.Pitch)
	hit, ok := r.world.Raycast(eye, dir, cfg.StickRange)
	if !ok {
		return mapbake.Vec3{}, mapbake.Vec3{}, "", "no_surface"
	}
	if hit.T < cfg.MinDistance {
		return mapbake.Vec3{}, mapbake.Vec3{}, "", "too_close"
	}
	if !cfg.AllowsSurface(hit.Kind) {
		return mapbake.Vec3{}, mapbake.Vec3{}, "", "invalid_surface"
	}
	normal := mapbake.Vec3{0, 1, 0}
	if hit.Kind == "box" {
		if box, ok := r.world.Box(hit.BoxID); ok {
			normal = boxFaceNormal(box, hit.Point)
		}
	}
	return hit.Point, normal, hit.Kind, ""
}

func (r *Room) computeMinePlacementLocked(p *Player, cfg placeables.MineConfig) (mapbake.Vec3, string) {
	yaw := p.Move.Yaw
	fx, fz := -math.Sin(yaw), -math.Cos(yaw)
	x := p.Move.Pos[0] + fx*cfg.PlaceDistance
	z := p.Move.Pos[2] + fz*cfg.PlaceDistance
	y := r.world.HeightAt(x, z)
	playable := r.world.PlayableSize()/2 - 0.5
	if math.Abs(x) > playable || math.Abs(z) > playable {
		return mapbake.Vec3{}, "out_of_bounds"
	}
	dist := math.Hypot(x-p.Move.Pos[0], z-p.Move.Pos[2])
	if dist < cfg.MinDistance {
		return mapbake.Vec3{}, "too_close"
	}
	playerGround := r.world.HeightAt(p.Move.Pos[0], p.Move.Pos[2])
	if math.Abs(y-playerGround) > r.cfg.Placeables.Placement.MaxGroundHeightDiff {
		return mapbake.Vec3{}, "uneven_ground"
	}
	pos := mapbake.Vec3{x, y, z}
	const half = 0.3
	if len(r.world.QueryBoxes(mapbake.Vec3{x - half, y, z - half}, mapbake.Vec3{x + half, y + 0.18, z + half})) > 0 {
		return mapbake.Vec3{}, "obstructed"
	}
	if r.placeableOverlapsLocked(pos, half, y, y+0.18) {
		return mapbake.Vec3{}, "overlap"
	}
	return pos, ""
}

func (r *Room) computeFortPlacementLocked(p *Player, def placeables.FortificationDef) (*placeableEntry, string) {
	yaw := p.Move.Yaw
	fx, fz := -math.Sin(yaw), -math.Cos(yaw)
	x := p.Move.Pos[0] + fx*def.PlaceDistance
	z := p.Move.Pos[2] + fz*def.PlaceDistance
	y := r.world.HeightAt(x, z)
	dist := math.Hypot(x-p.Move.Pos[0], z-p.Move.Pos[2])
	if dist < def.MinPlaceDistance-1e-9 || dist > def.PlaceDistance+1e-6 {
		return nil, "too_far"
	}
	hx, hz := rotatedHalfExtents(def.Width, def.Depth, yaw)
	limit := r.world.PlayableSize()/2 - math.Max(hx, hz)
	if limit <= 0 || math.Abs(x)+hx > r.world.PlayableSize()/2 || math.Abs(z)+hz > r.world.PlayableSize()/2 {
		return nil, "out_of_bounds"
	}
	playerGround := r.world.HeightAt(p.Move.Pos[0], p.Move.Pos[2])
	if math.Abs(y-playerGround) > r.cfg.Placeables.Placement.MaxGroundHeightDiff {
		return nil, "uneven_ground"
	}
	for _, corner := range [][2]float64{{x - hx, z - hz}, {x + hx, z - hz}, {x - hx, z + hz}, {x + hx, z + hz}, {x, z}} {
		h := r.world.HeightAt(corner[0], corner[1])
		if math.Abs(h-y) > r.cfg.Placeables.Placement.MaxGroundHeightDiff {
			return nil, "uneven_ground"
		}
	}
	min := mapbake.Vec3{x - hx, y, z - hz}
	max := mapbake.Vec3{x + hx, y + def.Height, z + hz}
	if len(r.world.QueryBoxes(min, max)) > 0 {
		return nil, "obstructed"
	}
	if r.placeableOverlapsLocked(mapbake.Vec3{x, y, z}, math.Max(hx, hz), y, y+def.Height) {
		return nil, "overlap"
	}
	return &placeableEntry{
		Def: def, Pos: mapbake.Vec3{x, y, z}, Normal: mapbake.Vec3{0, 1, 0}, Yaw: yaw,
	}, ""
}

// placeableOverlapsLocked checks AABB overlap against existing placeable
// entries (including C4 which has no collision box) using simple horizontal
// extents and vertical ranges.
func (r *Room) placeableOverlapsLocked(pos mapbake.Vec3, half float64, minY, maxY float64) bool {
	min := mapbake.Vec3{pos[0] - half, minY, pos[2] - half}
	max := mapbake.Vec3{pos[0] + half, maxY, pos[2] + half}
	for _, e := range r.placeableEntries {
		if e.State != protocol.PlaceableStateActive {
			continue
		}
		var ehx, ehz, ey0, ey1 float64
		if e.Category == "fort" {
			ehx, ehz = rotatedHalfExtents(e.Def.Width, e.Def.Depth, e.Yaw)
			ey0, ey1 = e.Pos[1], e.Pos[1]+e.Def.Height
		} else if e.Category == "mine" {
			ehx, ehz = 0.3, 0.3
			ey0, ey1 = e.Pos[1], e.Pos[1]+0.18
		} else {
			ehx, ehz = 0.15, 0.15
			ey0, ey1 = e.Pos[1]-0.15, e.Pos[1]+0.15
		}
		if max[0] < e.Pos[0]-ehx || min[0] > e.Pos[0]+ehx ||
			max[2] < e.Pos[2]-ehz || min[2] > e.Pos[2]+ehz ||
			max[1] < ey0 || min[1] > ey1 {
			continue
		}
		return true
	}
	return false
}

// RequestPlaceablesCommand adjudicates a reliable place/detonate/repair
// request. Rejections are audited (counts/log/EventPlaceableDenied) and never
// disconnect the client.
func (r *Room) RequestPlaceablesCommand(playerID uint32, cmd protocol.PlaceablesCommand) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.initPlaceablesLocked()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if err := protocol.ValidatePlaceablesCommand(cmd); err != nil {
		return r.recordPlaceableRejectLocked(playerID, cmd, "invalid_action")
	}
	switch cmd.Action {
	case protocol.PlaceableActionPlace:
		return r.handlePlaceCommandLocked(p, cmd)
	case protocol.PlaceableActionDetonate:
		return r.handleDetonateCommandLocked(p, cmd)
	case protocol.PlaceableActionRepairStart:
		return r.handleRepairStartLocked(p, cmd)
	case protocol.PlaceableActionRepairStop:
		return r.handleRepairStopLocked(p, cmd)
	default:
		return r.recordPlaceableRejectLocked(playerID, cmd, "invalid_action")
	}
}

func (r *Room) handlePlaceCommandLocked(p *Player, cmd protocol.PlaceablesCommand) error {
	cfg := r.cfg.Placeables
	category := ""
	switch strings.ToLower(strings.TrimSpace(cmd.Kind)) {
	case cfg.C4.ID, "c4":
		category = "c4"
	case cfg.Mine.ID, "mine", "landmine":
		category = "mine"
	default:
		if _, ok := cfg.Fortification(cmd.Kind); ok {
			category = "fort"
		} else {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "invalid_kind")
		}
	}
	if p.Dead {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "dead")
	}
	if p.RidingVehicle != 0 {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "riding")
	}
	if !r.placeableCooldownReadyLocked(p.ID, "place:"+cmd.Kind) {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "cooldown")
	}
	switch category {
	case "c4":
		if !placeables.ClassAllowed(p.ClassID, cfg.Classes.C4) {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "class_not_allowed")
		}
		if r.countOwnerPlaceablesLocked(p.ID, cfg.C4.ID) >= cfg.C4.MaxPerPlayer {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "limit_reached")
		}
		if r.countTeamPlaceablesLocked(p.Team, cfg.C4.ID) >= cfg.C4.MaxPerTeam {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "team_limit_reached")
		}
		pos, normal, _, reason := r.computeC4PlacementLocked(p, cfg.C4)
		if reason != "" {
			return r.recordPlaceableRejectLocked(p.ID, cmd, reason)
		}
		e := &placeableEntry{
			Kind: cfg.C4.ID, Category: "c4", OwnerID: p.ID, Team: p.Team,
			Pos: pos, Normal: normal, Yaw: p.Move.Yaw,
			Health: cfg.C4.Health, MaxHealth: cfg.C4.Health, Material: cfg.C4.Material,
			State:           protocol.PlaceableStateActive,
			ExplosionRadius: cfg.C4.ExplosionRadius, ExplosionDamage: cfg.C4.ExplosionDamage,
			VehicleDamage: cfg.C4.VehicleDamage,
		}
		r.addPlaceableEntryLocked(e)
		r.setPlaceableCooldownLocked(p.ID, "place:"+cmd.Kind, cfg.C4.CooldownSeconds)
		r.forcePlaceablesState = true
		r.emitPlaceableEventLocked(protocol.Event{
			Kind: protocol.EventPlaceablePlaced, Tick: r.tick, ActorID: p.ID, TargetID: e.ID,
			Text: e.Kind, Param1: uint32(e.Team), Param2: uint32(e.MaxHealth), Value: e.Yaw,
			PosX: e.Pos[0], PosY: e.Pos[1], PosZ: e.Pos[2],
			DirX: e.Normal[0], DirY: e.Normal[1], DirZ: e.Normal[2],
		})
		return nil
	case "mine":
		if !placeables.ClassAllowed(p.ClassID, cfg.Classes.Mine) {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "class_not_allowed")
		}
		if r.countOwnerPlaceablesLocked(p.ID, cfg.Mine.ID) >= cfg.Mine.MaxPerPlayer {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "limit_reached")
		}
		if r.countTeamPlaceablesLocked(p.Team, cfg.Mine.ID) >= cfg.Mine.MaxPerTeam {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "team_limit_reached")
		}
		pos, reason := r.computeMinePlacementLocked(p, cfg.Mine)
		if reason != "" {
			return r.recordPlaceableRejectLocked(p.ID, cmd, reason)
		}
		e := &placeableEntry{
			Kind: cfg.Mine.ID, Category: "mine", OwnerID: p.ID, Team: p.Team,
			Pos: pos, Normal: mapbake.Vec3{0, 1, 0}, Yaw: p.Move.Yaw,
			Health: cfg.Mine.Health, MaxHealth: cfg.Mine.Health, Material: cfg.Mine.Material,
			State:           protocol.PlaceableStateActive,
			ExplosionRadius: cfg.Mine.ExplosionRadius, ExplosionDamage: cfg.Mine.ExplosionDamage,
			VehicleDamage: cfg.Mine.VehicleDamage,
		}
		r.addPlaceableEntryLocked(e)
		box := r.placeableBoxFor(e)
		if err := r.world.AddBox(box); err != nil {
			r.removePlaceableEntryLocked(e)
			return r.recordPlaceableRejectLocked(p.ID, cmd, "obstructed")
		}
		e.BoxID = box.ID
		r.setPlaceableCooldownLocked(p.ID, "place:"+cmd.Kind, cfg.Mine.CooldownSeconds)
		r.forcePlaceablesState = true
		r.emitPlaceableEventLocked(protocol.Event{
			Kind: protocol.EventPlaceablePlaced, Tick: r.tick, ActorID: p.ID, TargetID: e.ID,
			Text: e.Kind, Param1: uint32(e.Team), Param2: uint32(e.MaxHealth), Value: e.Yaw,
			PosX: e.Pos[0], PosY: e.Pos[1], PosZ: e.Pos[2],
			DirX: e.Normal[0], DirY: e.Normal[1], DirZ: e.Normal[2],
		})
		return nil
	case "fort":
		def, _ := cfg.Fortification(cmd.Kind)
		if !placeables.ClassAllowed(p.ClassID, cfg.Classes.Fortification) {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "class_not_allowed")
		}
		if r.countOwnerPlaceablesLocked(p.ID, def.Kind) >= def.MaxPerPlayer {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "limit_reached")
		}
		if r.countTeamPlaceablesLocked(p.Team, def.Kind) >= def.MaxPerTeam {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "team_limit_reached")
		}
		entry, reason := r.computeFortPlacementLocked(p, def)
		if reason != "" {
			return r.recordPlaceableRejectLocked(p.ID, cmd, reason)
		}
		entry.Kind = def.Kind
		entry.Category = "fort"
		entry.OwnerID = p.ID
		entry.Team = p.Team
		entry.Health = def.Health
		entry.MaxHealth = def.Health
		entry.Material = def.Material
		entry.State = protocol.PlaceableStateActive
		r.addPlaceableEntryLocked(entry)
		box := r.placeableBoxFor(entry)
		if err := r.world.AddBox(box); err != nil {
			r.removePlaceableEntryLocked(entry)
			return r.recordPlaceableRejectLocked(p.ID, cmd, "obstructed")
		}
		entry.BoxID = box.ID
		r.setPlaceableCooldownLocked(p.ID, "place:"+cmd.Kind, def.CooldownSeconds)
		r.forcePlaceablesState = true
		r.emitPlaceableEventLocked(protocol.Event{
			Kind: protocol.EventPlaceablePlaced, Tick: r.tick, ActorID: p.ID, TargetID: entry.ID,
			Text: entry.Kind, Param1: uint32(entry.Team), Param2: uint32(entry.MaxHealth), Value: entry.Yaw,
			PosX: entry.Pos[0], PosY: entry.Pos[1], PosZ: entry.Pos[2],
			DirX: entry.Normal[0], DirY: entry.Normal[1], DirZ: entry.Normal[2],
		})
		return nil
	}
	return r.recordPlaceableRejectLocked(p.ID, cmd, "invalid_kind")
}

func (r *Room) addPlaceableEntryLocked(e *placeableEntry) {
	r.initPlaceablesLocked()
	r.nextPlaceableID++
	e.ID = r.nextPlaceableID
	r.placeableEntries = append(r.placeableEntries, e)
	r.placeableByID[e.ID] = e
}

func (r *Room) removePlaceableEntryLocked(e *placeableEntry) {
	if e == nil {
		return
	}
	if e.BoxID != "" {
		r.world.RemoveBox(e.BoxID)
		e.BoxID = ""
	}
	delete(r.placeableByID, e.ID)
	for i, item := range r.placeableEntries {
		if item == e {
			r.placeableEntries = append(r.placeableEntries[:i], r.placeableEntries[i+1:]...)
			break
		}
	}
	r.forcePlaceablesState = true
}

func (r *Room) handleDetonateCommandLocked(p *Player, cmd protocol.PlaceablesCommand) error {
	if p.Dead {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "dead")
	}
	if !r.placeableCooldownReadyLocked(p.ID, "detonate") {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "cooldown")
	}
	var targets []*placeableEntry
	if cmd.TargetID != 0 {
		e := r.placeableByIDLocked(cmd.TargetID)
		if e == nil || e.State != protocol.PlaceableStateActive || e.Category != "c4" {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "invalid_target")
		}
		if e.OwnerID != p.ID {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "not_owner")
		}
		if !placeables.ClassAllowed(p.ClassID, r.cfg.Placeables.Classes.C4) {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "class_not_allowed")
		}
		targets = append(targets, e)
	} else {
		if !placeables.ClassAllowed(p.ClassID, r.cfg.Placeables.Classes.C4) {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "class_not_allowed")
		}
		for _, e := range r.activePlaceablesLocked() {
			if e.Category == "c4" && e.OwnerID == p.ID {
				targets = append(targets, e)
			}
		}
		if len(targets) == 0 {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "no_target")
		}
	}
	r.setPlaceableCooldownLocked(p.ID, "detonate", r.cfg.Placeables.C4.DetonateCooldownSeconds)
	// Batch: remove/emit every selected C4 first so one C4's blast does not
	// destroy a sibling C4 before it is queued to detonate.
	r.detonatePlaceablesLocked(targets, p.ID, 0, 0)
	return nil
}

func (r *Room) handleRepairStartLocked(p *Player, cmd protocol.PlaceablesCommand) error {
	cfg := r.cfg.Placeables
	if p.Dead {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "dead")
	}
	if p.RidingVehicle != 0 {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "riding")
	}
	if !placeables.ClassAllowed(p.ClassID, cfg.Classes.Repair) {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "class_not_allowed")
	}
	if !r.placeableCooldownReadyLocked(p.ID, "repair") {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "cooldown")
	}
	var target *placeableEntry
	if cmd.TargetID != 0 {
		target = r.placeableByIDLocked(cmd.TargetID)
		if target == nil || target.State != protocol.PlaceableStateActive || target.Category != "fort" {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "invalid_target")
		}
	} else {
		bestDist := math.Inf(1)
		for _, e := range r.activePlaceablesLocked() {
			if e.Category != "fort" || !e.Def.Repairable || e.Health >= e.MaxHealth {
				continue
			}
			d := math.Hypot(e.Pos[0]-p.Move.Pos[0], e.Pos[2]-p.Move.Pos[2])
			if d <= e.Def.RepairRange && (d < bestDist || (d == bestDist && (target == nil || e.ID < target.ID))) {
				bestDist = d
				target = e
			}
		}
		if target == nil {
			return r.recordPlaceableRejectLocked(p.ID, cmd, "no_target")
		}
	}
	if !target.Def.Repairable {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "not_repairable")
	}
	if target.Health >= target.MaxHealth {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "full_health")
	}
	dist := math.Hypot(target.Pos[0]-p.Move.Pos[0], target.Pos[2]-p.Move.Pos[2])
	if dist > target.Def.RepairRange {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "too_far")
	}
	r.setPlaceableCooldownLocked(p.ID, "repair", cfg.Repair.StartCooldownSeconds)
	if old, ok := r.placeableRepairers[p.ID]; ok {
		if prev := r.placeableByIDLocked(old.TargetID); prev != nil {
			prev.Repairing = r.anyRepairerTargetsLocked(prev.ID, p.ID)
		}
	}
	r.placeableRepairers[p.ID] = &placeableRepairSession{TargetID: target.ID, NextEventTick: r.tick}
	target.Repairing = true
	rate := target.Def.RepairRate * r.repairMultiplierLocked(p)
	r.emitPlaceableEventLocked(protocol.Event{
		Kind: protocol.EventPlaceableRepairStarted, Tick: r.tick, ActorID: p.ID, TargetID: target.ID,
		Text: target.Kind, Param1: uint32(target.Health), Param2: uint32(target.MaxHealth), Value: rate,
		PosX: target.Pos[0], PosY: target.Pos[1], PosZ: target.Pos[2],
	})
	return nil
}

func (r *Room) anyRepairerTargetsLocked(targetID uint32, skipPlayer uint32) bool {
	for pid, sess := range r.placeableRepairers {
		if pid == skipPlayer {
			continue
		}
		if sess.TargetID == targetID {
			return true
		}
	}
	return false
}

func (r *Room) handleRepairStopLocked(p *Player, cmd protocol.PlaceablesCommand) error {
	sess, ok := r.placeableRepairers[p.ID]
	if !ok {
		return r.recordPlaceableRejectLocked(p.ID, cmd, "not_repairing")
	}
	delete(r.placeableRepairers, p.ID)
	if target := r.placeableByIDLocked(sess.TargetID); target != nil {
		target.Repairing = r.anyRepairerTargetsLocked(target.ID, p.ID)
	}
	return nil
}

type queuedDetonation struct {
	kind          string
	id            uint32
	radius        float64
	damage        float64
	vehicleDamage float64
	center        mapbake.Vec3
}

func (r *Room) detonatePlaceableLocked(e *placeableEntry, actorID uint32, cause uint32, vehicleID uint32) {
	r.detonatePlaceablesLocked([]*placeableEntry{e}, actorID, cause, vehicleID)
}

func (r *Room) detonatePlaceablesLocked(entries []*placeableEntry, actorID uint32, cause uint32, vehicleID uint32) {
	queued := make([]queuedDetonation, 0, len(entries))
	for _, e := range entries {
		if e == nil || e.State != protocol.PlaceableStateActive {
			continue
		}
		center := e.Pos
		if e.Category == "c4" {
			center = mapbake.Vec3{e.Pos[0], e.Pos[1] + 0.05, e.Pos[2]}
		}
		id := e.ID
		r.removePlaceableEntryLocked(e)
		r.emitPlaceableEventLocked(protocol.Event{
			Kind: protocol.EventPlaceableDetonated, Tick: r.tick, ActorID: actorID, TargetID: id,
			Text: e.Kind, Param1: cause, Param2: vehicleID, Value: e.ExplosionRadius,
			PosX: center[0], PosY: center[1], PosZ: center[2],
		})
		queued = append(queued, queuedDetonation{
			kind: e.Kind, id: id, radius: e.ExplosionRadius, damage: e.ExplosionDamage,
			vehicleDamage: e.VehicleDamage, center: center,
		})
	}
	for _, d := range queued {
		params := destruction.ExplosionParams{Radius: d.radius, Damage: d.damage}
		r.applyExplosionLocked(d.center, params, actorID)
		// Anti-vehicle/explosive damage to vehicles in radius using L/H armor via
		// T30 ApplyVehicleDamage and the destruction LOS attenuation curve.
		if r.destruction != nil {
			vparams := destruction.ExplosionParams{Radius: d.radius, Damage: d.vehicleDamage}
			vehicles := r.sortedVehiclesLocked()
			for _, v := range vehicles {
				if !v.Alive {
					continue
				}
				target := mapbake.Vec3{v.State.Pos[0], v.State.Pos[1] + 0.8, v.State.Pos[2]}
				raw, _ := r.destruction.ExplosionAttenuationIgnoring(d.center, target, vparams, "")
				if raw < 1 {
					continue
				}
				r.applyVehicleDamageLocked(v, actorID, raw, "explosive", d.kind)
			}
		}
	}
	if len(queued) > 0 {
		r.forcePlaceablesState = true
	}
}

// ApplyDamageToPlaceable applies a direct projectile/tool/explosion hit to a
// placeable by id using the destruction material table. Returns generated
// events (also queued for reliable broadcast).
func (r *Room) ApplyDamageToPlaceable(id uint32, raw float64, kind destruction.DamageKind, actorID uint32, source string) []protocol.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	e := r.placeableByIDLocked(id)
	if e == nil || e.State != protocol.PlaceableStateActive {
		return nil
	}
	return r.applyDamageToPlaceableLocked(e, raw, kind, actorID, source)
}

func (r *Room) applyDamageToPlaceableLocked(e *placeableEntry, raw float64, kind destruction.DamageKind, actorID uint32, source string) []protocol.Event {
	if e == nil || e.State != protocol.PlaceableStateActive || r.destruction == nil {
		return nil
	}
	damage := r.destruction.EffectiveMaterialDamage(e.Material, raw, kind)
	if damage <= 0 {
		return nil
	}
	e.Health -= damage
	if e.Health > 0 {
		ev := r.emitPlaceableEventLocked(protocol.Event{
			Kind: protocol.EventPlaceableDamaged, Tick: r.tick, ActorID: actorID, TargetID: e.ID,
			Text: e.Kind, Param1: uint32(e.Health), Param2: 0, Value: float64(damage),
			PosX: e.Pos[0], PosY: e.Pos[1], PosZ: e.Pos[2],
		})
		return []protocol.Event{ev}
	}
	e.Health = 0
	return r.destroyPlaceableLocked(e, actorID, source, float64(damage))
}

func (r *Room) destroyPlaceableLocked(e *placeableEntry, actorID uint32, source string, damage float64) []protocol.Event {
	if e.Category == "fort" {
		e.State = protocol.PlaceableStateDestroyed
		e.Repairing = false
		// Remove any active repair sessions targeting this fort.
		for pid, sess := range r.placeableRepairers {
			if sess.TargetID == e.ID {
				delete(r.placeableRepairers, pid)
			}
		}
		rubble := r.placeableRubbleFor(e)
		e.RubbleBox = &rubble
		if e.BoxID != "" {
			r.world.RemoveBox(e.BoxID)
		}
		add := mapbake.StaticBox{
			ID: rubble.ID, InstanceID: rubble.InstanceID, PrefabID: "rubble", PartID: "rubble",
			Min:      mapbake.Vec3{rubble.MinX, rubble.MinY, rubble.MinZ},
			Max:      mapbake.Vec3{rubble.MaxX, rubble.MaxY, rubble.MaxZ},
			Material: "rubble", PartType: "rubble",
		}
		if err := r.world.AddBox(add); err == nil {
			e.BoxID = add.ID
		}
		r.destructionForceKeyframe = true
		r.forcePlaceablesState = true
		ev := r.emitPlaceableEventLocked(protocol.Event{
			Kind: protocol.EventPlaceableDestroyed, Tick: r.tick, ActorID: actorID, TargetID: e.ID,
			Text: e.Kind, Param1: 0, Param2: 0, Value: damage,
			PosX: e.Pos[0], PosY: e.Pos[1], PosZ: e.Pos[2],
		})
		return []protocol.Event{ev}
	}
	id := e.ID
	kind := e.Kind
	pos := e.Pos
	r.removePlaceableEntryLocked(e)
	r.forcePlaceablesState = true
	ev := r.emitPlaceableEventLocked(protocol.Event{
		Kind: protocol.EventPlaceableDestroyed, Tick: r.tick, ActorID: actorID, TargetID: id,
		Text: kind, Param1: 0, Param2: 0, Value: damage,
		PosX: pos[0], PosY: pos[1], PosZ: pos[2],
	})
	return []protocol.Event{ev}
}

// clearOwnerC4Locked removes all active C4 owned by ownerID (death/respawn/
// disconnect). Mines and fortifications persist per design parameters.
func (r *Room) clearOwnerC4Locked(ownerID uint32, reason string) {
	r.initPlaceablesLocked()
	var targets []*placeableEntry
	for _, e := range r.sortedPlaceablesLocked() {
		if e.Category == "c4" && e.OwnerID == ownerID && e.State == protocol.PlaceableStateActive {
			targets = append(targets, e)
		}
	}
	if len(targets) == 0 {
		return
	}
	for _, e := range targets {
		id := e.ID
		pos := e.Pos
		r.removePlaceableEntryLocked(e)
		r.emitPlaceableEventLocked(protocol.Event{
			Kind: protocol.EventPlaceableCleared, Tick: r.tick, ActorID: ownerID, TargetID: id,
			Text: reason, Param1: 0, Param2: 0, Value: 0,
			PosX: pos[0], PosY: pos[1], PosZ: pos[2],
		})
	}
	r.forcePlaceablesState = true
}

// stagePlaceablesLocked advances repair progress and mine trigger checks. It
// runs at the end of the projectiles_vehicles stage after vehicles move.
func (r *Room) stagePlaceablesLocked() {
	r.initPlaceablesLocked()
	// Repair progression (deterministic player id order).
	ids := make([]uint32, 0, len(r.placeableRepairers))
	for id := range r.placeableRepairers {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	interval := r.cfg.Placeables.Repair.ProgressIntervalTicks
	for _, pid := range ids {
		sess := r.placeableRepairers[pid]
		p := r.players[pid]
		target := r.placeableByIDLocked(sess.TargetID)
		valid := p != nil && !p.Dead && p.RidingVehicle == 0 && target != nil &&
			target.State == protocol.PlaceableStateActive && target.Category == "fort" &&
			target.Def.Repairable && target.Health < target.MaxHealth &&
			placeables.ClassAllowed(p.ClassID, r.cfg.Placeables.Classes.Repair)
		if valid {
			dist := math.Hypot(target.Pos[0]-p.Move.Pos[0], target.Pos[2]-p.Move.Pos[2])
			if dist > target.Def.RepairRange {
				valid = false
			}
		}
		if !valid {
			delete(r.placeableRepairers, pid)
			continue
		}
		rate := target.Def.RepairRate * r.repairMultiplierLocked(p)
		sess.AccumHP += rate * r.dt
		if sess.AccumHP >= 1 {
			add := int(math.Floor(sess.AccumHP))
			if add < 1 {
				add = 1
			}
			sess.AccumHP -= float64(add)
			remaining := target.MaxHealth - target.Health
			if add > remaining {
				add = remaining
			}
			_, completed := target.ApplyRepair(add)
			if completed || r.tick >= sess.NextEventTick {
				progress := float64(target.Health) / float64(target.MaxHealth)
				if completed {
					r.emitPlaceableEventLocked(protocol.Event{
						Kind: protocol.EventPlaceableRepairCompleted, Tick: r.tick, ActorID: pid, TargetID: target.ID,
						Text: target.Kind, Param1: uint32(target.Health), Param2: uint32(target.MaxHealth), Value: progress,
						PosX: target.Pos[0], PosY: target.Pos[1], PosZ: target.Pos[2],
					})
					delete(r.placeableRepairers, pid)
				} else {
					r.emitPlaceableEventLocked(protocol.Event{
						Kind: protocol.EventPlaceableRepairProgress, Tick: r.tick, ActorID: pid, TargetID: target.ID,
						Text: target.Kind, Param1: uint32(target.Health), Param2: uint32(target.MaxHealth), Value: progress,
						PosX: target.Pos[0], PosY: target.Pos[1], PosZ: target.Pos[2],
					})
					sess.NextEventTick = r.tick + interval
				}
			}
		}
	}
	// Recompute repairing flags.
	for _, e := range r.sortedPlaceablesLocked() {
		if e.Category != "fort" || e.State != protocol.PlaceableStateActive {
			e.Repairing = false
			continue
		}
		repairing := false
		for _, sess := range r.placeableRepairers {
			if sess.TargetID == e.ID {
				repairing = true
				break
			}
		}
		e.Repairing = repairing
	}
	// Mine trigger checks against alive vehicles.
	mines := make([]*placeableEntry, 0)
	for _, e := range r.activePlaceablesLocked() {
		if e.Category == "mine" && e.Kind == r.cfg.Placeables.Mine.ID {
			mines = append(mines, e)
		}
	}
	if len(mines) == 0 {
		return
	}
	radius := r.cfg.Placeables.Mine.TriggerRadius
	for _, mine := range mines {
		if r.placeableByIDLocked(mine.ID) == nil || mine.State != protocol.PlaceableStateActive {
			continue
		}
		for _, v := range r.sortedVehiclesLocked() {
			if !v.Alive {
				continue
			}
			dx := v.State.Pos[0] - mine.Pos[0]
			dz := v.State.Pos[2] - mine.Pos[2]
			if math.Hypot(dx, dz) > radius {
				continue
			}
			if math.Abs(v.State.Pos[1]-mine.Pos[1]) > 2.0 {
				continue
			}
			vehicleID := v.ID
			r.emitPlaceableEventLocked(protocol.Event{
				Kind: protocol.EventPlaceableTriggered, Tick: r.tick, ActorID: mine.OwnerID, TargetID: mine.ID,
				Text: mine.Kind, Param1: vehicleID, Param2: 0, Value: radius,
				PosX: mine.Pos[0], PosY: mine.Pos[1], PosZ: mine.Pos[2],
			})
			r.detonatePlaceableLocked(mine, mine.OwnerID, 1, vehicleID)
			break
		}
	}
}

// ResetPlaceables removes all placeables and generated rubble boxes, restoring
// the initial room state and forcing a fresh full keyframe.
func (r *Room) ResetPlaceables() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.resetPlaceablesLocked(true)
}

func (r *Room) resetPlaceablesLocked(removeBoxes bool) {
	r.initPlaceablesLocked()
	if removeBoxes {
		for _, e := range r.placeableEntries {
			if e.BoxID != "" {
				r.world.RemoveBox(e.BoxID)
			}
			if e.RubbleBox != nil {
				r.world.RemoveBox(e.RubbleBox.ID)
			}
		}
	}
	r.placeableEntries = nil
	r.placeableByID = make(map[uint32]*placeableEntry)
	r.placeableRepairers = make(map[uint32]*placeableRepairSession)
	r.placeableCooldowns = make(map[string]uint32)
	r.nextPlaceableID = 0
	r.forcePlaceablesState = true
}

// placeablesDigestLocked writes placeable state into Room.Digest.
func (r *Room) placeablesDigestLocked(h interface {
	Write([]byte) (int, error)
}, writeU32 func(uint32), writeF64 func(float64)) {
	entries := r.sortedPlaceablesLocked()
	writeU32(uint32(len(entries)))
	for _, e := range entries {
		writeU32(e.ID)
		h.Write([]byte(e.Kind))
		h.Write([]byte{0})
		h.Write([]byte{byte(e.Team)})
		writeU32(e.OwnerID)
		writeU32(e.State)
		writeU32(uint32(e.Health))
		writeU32(uint32(e.MaxHealth))
		for k := 0; k < 3; k++ {
			writeF64(e.Pos[k])
			writeF64(e.Normal[k])
		}
		writeF64(e.Yaw)
		if e.Repairing {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
	}
	ids := make([]uint32, 0, len(r.placeableRepairers))
	for id := range r.placeableRepairers {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	writeU32(uint32(len(ids)))
	for _, id := range ids {
		sess := r.placeableRepairers[id]
		writeU32(id)
		writeU32(sess.TargetID)
		writeF64(sess.AccumHP)
	}
	writeU32(r.nextPlaceableID)
}
