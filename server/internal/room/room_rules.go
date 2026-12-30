package room

import (
	"errors"
	"log"
	"math"
	"strconv"
	"strings"

	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/rules"
)

// Respawn request rejection errors (never disconnect the client; audited).
var (
	ErrNotDead          = errors.New("room: player is not dead")
	ErrRespawnCooldown  = errors.New("room: respawn cooldown active")
	ErrInvalidSpawn     = errors.New("room: invalid spawn point")
	ErrSpawnLocked      = errors.New("room: spawn point locked")
	ErrSpawnUnavailable = errors.New("room: spawn point unavailable")
	ErrMatchFinished    = errors.New("room: match finished")
)

// Spawn kinds shared with protocol (base=0, control point=1, squad=2,
// beacon=3, vehicle=4).
const (
	SpawnKindBase         uint8 = 0
	SpawnKindControlPoint uint8 = 1
	SpawnKindSquadMember  uint8 = 2
	SpawnKindBeacon       uint8 = 3
	SpawnKindVehicle      uint8 = 4
)

// SpawnOption is a selectable respawn location for a player/team.
type SpawnOption struct {
	ID        string
	Kind      uint8
	Team      uint8
	PointID   string
	Locked    bool
	Available bool
	Reason    string
	Name      string
	Pos       mapbake.Vec3
	Yaw       float64
}

// RespawnRejectRecord is one audited rejected respawn request.
type RespawnRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	SpawnID  string
	Reason   string
}

func parseInitialOwner(v string) rules.Team {
	switch v {
	case "blue":
		return rules.TeamBlue
	case "red":
		return rules.TeamRed
	default:
		return rules.TeamNeutral
	}
}

func teamToRules(team uint8) rules.Team {
	switch team {
	case TeamBlue:
		return rules.TeamBlue
	case TeamRed:
		return rules.TeamRed
	default:
		return rules.TeamNeutral
	}
}

func teamFromRules(team rules.Team) uint8 {
	switch team {
	case rules.TeamBlue:
		return TeamBlue
	case rules.TeamRed:
		return TeamRed
	default:
		return 0
	}
}

func (r *Room) initRules() error {
	defs := make([]rules.PointDef, 0)
	for _, cp := range r.world.ControlPoints() {
		defs = append(defs, rules.PointDef{
			ID:           cp.ID,
			Name:         cp.Name,
			X:            cp.Position[0],
			Y:            cp.Position[1],
			Z:            cp.Position[2],
			Radius:       cp.Radius,
			InitialOwner: parseInitialOwner(cp.InitialOwner),
		})
	}
	st, err := rules.New(r.cfg.Rules, defs, r.cfg.TickRate)
	if err != nil {
		return err
	}
	r.rules = st
	return nil
}

// stageRulesLocked runs the capture_rules stage base logic: detects deaths,
// advances conquest rules and queues rule events.
func (r *Room) stageRulesLocked() {
	r.stageSquadBeaconsLocked()
	if r.rules == nil || r.rules.Status() != rules.StatusRunning {
		return
	}
	r.stageMedicalLocked()
	players := r.sortedRealPlayersLocked()
	var deaths rules.Deaths
	for _, p := range players {
		if p.Dead && !p.DeathProcessed {
			p.DeathProcessed = true
			r.clearOwnerC4Locked(p.ID, "owner_death")
			r.cleanupSpecialOnDownedLocked(p)
			r.recordDeathLocked(p)
			delayTicks := r.rules.RespawnDelayTicks()
			p.RespawnReadyTick = r.tick + delayTicks
			if p.Team == TeamBlue {
				deaths.Blue++
			} else if p.Team == TeamRed {
				deaths.Red++
			}
		} else if !p.Dead && p.DeathProcessed {
			p.DeathProcessed = false
			p.RespawnReadyTick = 0
		}
	}
	presence := make([]rules.Presence, 0, len(players))
	for _, p := range players {
		if p.Dead || p.Downed {
			continue
		}
		presence = append(presence, rules.Presence{
			ID:   p.ID,
			Team: teamToRules(p.Team),
			X:    p.Move.Pos[0],
			Z:    p.Move.Pos[2],
		})
	}
	events := r.rules.Step(presence, deaths)
	for _, ev := range events {
		switch ev.Kind {
		case rules.EventPointCaptured:
			r.recordCaptureLocked(ev.PointID, ev.Owner)
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:    protocol.EventCaptureProgress,
				Tick:    r.tick,
				ActorID: uint32(teamFromRules(ev.Owner)),
				Text:    ev.PointID,
				Param1:  uint32(teamFromRules(ev.Owner)),
				Param2:  1,
				Value:   100,
			})
		case rules.EventMatchFinished:
			res := r.rules.Result()
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:    protocol.EventMatchEnded,
				Tick:    r.tick,
				ActorID: uint32(teamFromRules(ev.Winner)),
				Text:    ev.Reason,
				Param1:  uint32(math.Round(res.BlueTickets)),
				Param2:  uint32(math.Round(res.RedTickets)),
				Value:   res.ElapsedSeconds,
			})
			r.forceMatchState = true
		}
	}
}

// MatchResult returns the authoritative match settlement/state summary.
func (r *Room) MatchResult() rules.Result {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.rules == nil {
		return rules.Result{}
	}
	return r.rules.Result()
}

// MatchPoints returns a copy of current control point states.
func (r *Room) MatchPoints() []rules.PointState {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.rules == nil {
		return nil
	}
	return r.rules.Points()
}

// MatchStateForPlayer returns the personalized MatchState for a player.
func (r *Room) MatchStateForPlayer(playerID uint32) (protocol.MatchState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder || r.rules == nil {
		return protocol.MatchState{}, false
	}
	return r.matchStateLocked(p), true
}

func (r *Room) matchStateLocked(p *Player) protocol.MatchState {
	return r.matchStateWithBaseLocked(p, nil)
}

func (r *Room) matchStateWithBaseLocked(p *Player, base *SpawnContext) protocol.MatchState {
	res := r.rules.Result()
	points := r.rules.Points()
	out := protocol.MatchState{
		Status:          uint32(res.Status),
		BlueTickets:     res.BlueTickets,
		RedTickets:      res.RedTickets,
		TimeRemainingMs: secondsToMs(r.rules.TimeRemainingSeconds()),
		ElapsedMs:       secondsToMs(res.ElapsedSeconds),
		DurationMs:      secondsToMs(res.DurationSeconds),
		Winner:          uint32(teamFromRules(res.Winner)),
		Reason:          res.Reason,
		Dead:            p.Dead,
		Downed:          p.Downed,
		Team:            uint32(p.Team),
		Tick:            r.tick,
	}
	if p.Downed && !p.Dead && p.BleedEndTick > r.tick {
		out.BleedRemainingMs = ticksToMsCeil(p.BleedEndTick-r.tick, r.cfg.TickRate)
	}
	for _, pt := range points {
		out.Points = append(out.Points, protocol.CapturePointState{
			ID:           pt.ID,
			Name:         pt.Name,
			Owner:        uint32(teamFromRules(pt.Owner)),
			Progress:     pt.Progress,
			ProgressTeam: uint32(teamFromRules(pt.ProgressTeam)),
			SpawnLocked:  pt.SpawnLocked,
			PosX:         pt.X,
			PosY:         pt.Y,
			PosZ:         pt.Z,
			Radius:       pt.Radius,
		})
	}
	options := r.spawnOptionsWithBaseLocked(p, base)
	for _, opt := range options {
		out.Spawns = append(out.Spawns, protocol.SpawnOption{
			ID:        opt.ID,
			Kind:      uint32(opt.Kind),
			Available: opt.Available,
			Locked:    opt.Locked,
			Reason:    opt.Reason,
			Name:      opt.Name,
		})
	}
	if p.Dead && r.rules.Status() == rules.StatusRunning {
		if r.tick < p.RespawnReadyTick {
			out.RespawnRemainingMs = uint32(math.Ceil(float64(p.RespawnReadyTick-r.tick) * 1000 / float64(r.cfg.TickRate)))
		} else {
			out.CanRespawn = true
		}
	}
	return out
}

func secondsToMs(seconds float64) uint32 {
	if seconds <= 0 || math.IsNaN(seconds) || math.IsInf(seconds, 0) {
		return 0
	}
	ms := math.Round(seconds * 1000)
	if ms > math.MaxUint32 {
		return math.MaxUint32
	}
	return uint32(ms)
}

// spawnOptionsLocked builds the ordered legal spawn choices for a player:
// base first, then owned control points (locked points remain listed as
// locked), then registered providers (squad members / beacon / vehicle /
// custom extension providers).
func (r *Room) spawnOptionsLocked(p *Player) []SpawnOption {
	return r.spawnOptionsWithBaseLocked(p, nil)
}

func (r *Room) spawnOptionsWithBaseLocked(p *Player, spawnBase *SpawnContext) []SpawnOption {
	team := p.Team
	options := make([]SpawnOption, 0, 4+len(r.rules.Points()))
	base := SpawnOption{
		ID:        "base",
		Kind:      SpawnKindBase,
		Team:      team,
		Available: true,
		Locked:    false,
		Name:      "基地",
	}
	base.Pos, base.Yaw = r.baseSpawnPoseLocked(team, 0, 0)
	options = append(options, base)
	seen := map[string]bool{"base": true}
	if !r.cfg.Rules.DisableControlPointSpawn {
		for _, pt := range r.rules.Points() {
			if teamFromRules(pt.Owner) != team {
				continue
			}
			x, z := pt.X, pt.Z
			pos := mapbake.Vec3{x, r.world.HeightAt(x, z), z}
			opt := SpawnOption{
				ID:        "cp:" + pt.ID,
				Kind:      SpawnKindControlPoint,
				Team:      team,
				PointID:   pt.ID,
				Locked:    pt.SpawnLocked,
				Available: !pt.SpawnLocked,
				Name:      "据点 " + pt.ID,
				Pos:       pos,
				Yaw:       math.Atan2(x, z),
			}
			if pt.SpawnLocked {
				opt.Reason = "spawn_locked"
			}
			seen[opt.ID] = true
			options = append(options, opt)
		}
	}
	options = append(options, r.providerSpawnOptionsWithBaseLocked(p, team, seen, spawnBase)...)
	return options
}

// SpawnOptionsForPlayer returns the player's legal spawn choices (tests/UI).
func (r *Room) SpawnOptionsForPlayer(playerID uint32) ([]SpawnOption, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.rules == nil {
		return nil, false
	}
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return nil, false
	}
	return r.spawnOptionsLocked(p), true
}

// baseSpawnPoseLocked selects a deterministic spawn point inside the team's
// spawn zones using player id/respawn count (avoids wall-clock/rand debounce).
func (r *Room) baseSpawnPoseLocked(team uint8, playerID, respawnCount uint32) (mapbake.Vec3, float64) {
	var points []mapbake.Vec3
	for _, z := range r.spawns[team] {
		points = append(points, z.Points...)
	}
	var x, z float64
	if len(points) > 0 {
		idx := int((playerID + respawnCount) % uint32(len(points)))
		x, z = points[idx][0], points[idx][2]
	} else if zones := r.spawns[team]; len(zones) > 0 {
		zone := zones[0]
		frac := float64((playerID+respawnCount)%100) / 100.0
		x = zone.Min[0] + (zone.Max[0]-zone.Min[0])*frac
		z = zone.Min[2] + (zone.Max[2]-zone.Min[2])*frac
	} else {
		playable := r.world.PlayableSize()
		sign := -1.0
		if team == TeamRed {
			sign = 1.0
		}
		x, z = sign*playable*0.4, sign*playable*0.4
	}
	limit := r.world.PlayableSize()/2 - r.cfg.Move.Radius
	if limit > 0 {
		x = clamp(x, -limit, limit)
		z = clamp(z, -limit, limit)
	}
	pos := mapbake.Vec3{x, r.world.HeightAt(x, z), z}
	return pos, math.Atan2(x, z)
}

func (r *Room) recordRespawnRejectLocked(playerID uint32, spawnID, reason string) {
	r.respawnRejectCounts[reason]++
	remainingMs := uint32(0)
	if p, ok := r.players[playerID]; ok && p.Dead && r.tick < p.RespawnReadyTick {
		remainingMs = uint32(math.Ceil(float64(p.RespawnReadyTick-r.tick) * 1000 / float64(r.cfg.TickRate)))
	}
	r.respawnRejectLog = append(r.respawnRejectLog, RespawnRejectRecord{
		Tick:     r.tick,
		PlayerID: playerID,
		SpawnID:  spawnID,
		Reason:   reason,
	})
	const maxAudit = 256
	if len(r.respawnRejectLog) > maxAudit {
		copy(r.respawnRejectLog, r.respawnRejectLog[len(r.respawnRejectLog)-maxAudit:])
		r.respawnRejectLog = r.respawnRejectLog[:maxAudit]
	}
	log.Printf("respawn: rejected player=%d spawn=%q reason=%s tick=%d", playerID, spawnID, reason, r.tick)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventRespawnDenied,
		Tick:    r.tick,
		ActorID: playerID,
		Text:    reason,
		Param1:  remainingMs,
	})
	if r.forceMatchStateByPlayer == nil {
		r.forceMatchStateByPlayer = make(map[uint32]bool)
	}
	r.forceMatchStateByPlayer[playerID] = true
}

// RequestRespawn handles a player's respawn request at the chosen spawn point.
// Invalid requests are rejected with an audited reason and EventRespawnDenied.
func (r *Room) RequestRespawn(playerID uint32, spawnID string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.requestRespawnLocked(playerID, spawnID)
}

func (r *Room) requestRespawnLocked(playerID uint32, spawnID string) error {
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if spawnID == "" {
		spawnID = "base"
	}
	if r.rules.Status() != rules.StatusRunning {
		r.recordRespawnRejectLocked(playerID, spawnID, "match_finished")
		return ErrMatchFinished
	}
	if !p.Dead {
		r.recordRespawnRejectLocked(playerID, spawnID, "not_dead")
		return ErrNotDead
	}
	if r.tick < p.RespawnReadyTick {
		r.recordRespawnRejectLocked(playerID, spawnID, "cooldown")
		return ErrRespawnCooldown
	}
	// Explicitly audit spoofed enemy/other-squad spawn targets before the
	// generic option lookup (beacons and squad members are never offered to
	// outsiders, but the rejection reason is clearer and audited).
	if strings.HasPrefix(spawnID, "beacon:") {
		id := spawnID[len("beacon:"):]
		if b := r.findBeaconByIDLocked(id); b != nil {
			if b.Team != p.Team || !r.beaconSquadMatchesLocked(p, b.SquadID) {
				r.recordRespawnRejectLocked(playerID, spawnID, "beacon_not_owned")
				return &SpawnUnavailableError{Reason: "beacon_not_owned"}
			}
		}
	}
	if strings.HasPrefix(spawnID, "squad:") {
		if targetID, err := strconv.ParseUint(spawnID[len("squad:"):], 10, 32); err == nil {
			if target, ok := r.players[uint32(targetID)]; ok && !target.placeholder {
				if r.squad != nil {
					if sq, inSquad := r.squad.SquadOf(p.ID); !inSquad || !squadContains(sq.Members, target.ID) {
						if _, targetInSquad := r.squad.SquadOf(target.ID); targetInSquad {
							r.recordRespawnRejectLocked(playerID, spawnID, "not_squad_member")
							return &SpawnUnavailableError{Reason: "not_squad_member"}
						}
					}
				}
			}
		}
	}
	var chosen *SpawnOption
	for _, opt := range r.spawnOptionsLocked(p) {
		if opt.ID == spawnID {
			copy := opt
			chosen = &copy
			break
		}
	}
	if chosen == nil {
		r.recordRespawnRejectLocked(playerID, spawnID, "invalid_spawn")
		return ErrInvalidSpawn
	}
	if !chosen.Available {
		reason := chosen.Reason
		if reason == "" {
			reason = "invalid_spawn"
			if chosen.Locked {
				reason = "spawn_locked"
			}
		}
		r.recordRespawnRejectLocked(playerID, spawnID, reason)
		if chosen.Locked {
			return ErrSpawnLocked
		}
		if reason == "invalid_spawn" {
			return ErrInvalidSpawn
		}
		return &SpawnUnavailableError{Reason: reason}
	}
	r.respawnPlayerLocked(p, *chosen)
	return nil
}

func (r *Room) respawnPlayerLocked(p *Player, opt SpawnOption) {
	var pos mapbake.Vec3
	var yaw float64
	if opt.Kind == SpawnKindBase {
		pos, yaw = r.baseSpawnPoseLocked(p.Team, p.ID, p.RespawnCount)
	} else {
		x, z := opt.Pos[0], opt.Pos[2]
		pos = mapbake.Vec3{x, r.world.HeightAt(x, z), z}
		yaw = opt.Yaw
		if opt.Kind == SpawnKindControlPoint && yaw == 0 {
			yaw = math.Atan2(x, z)
		}
	}
	r.resetLoadoutStatsForRespawnLocked(p)
	r.clearOwnerC4Locked(p.ID, "respawn")
	r.clearOwnerAmmoKitsLocked(p.ID, "respawn")
	r.resetMedicalOnRespawnLocked(p)
	r.resetAnimLocked(p)
	p.Dead = false
	p.RidingVehicle = 0
	p.VehicleSeat = 0
	p.DeathProcessed = false
	p.RespawnReadyTick = 0
	p.RespawnCount++
	if !p.bot {
		if ticks := r.spawnProtectionTicksLocked(); ticks > 0 {
			p.SpawnProtectUntilTick = r.tick + ticks
		} else {
			p.SpawnProtectUntilTick = 0
		}
	} else {
		p.SpawnProtectUntilTick = 0
	}
	p.Move = MoveState{
		Pos:      pos,
		Vel:      mapbake.Vec3{},
		Yaw:      yaw,
		Pitch:    0,
		Grounded: true,
		Stamina:  r.cfg.Move.StaminaMax,
	}
	p.currentInput.Yaw = yaw
	p.currentInput.Pitch = 0
	p.currentInput.MoveX = 0
	p.currentInput.MoveZ = 0
	p.history = combat.NewPoseHistory(float64(r.cfg.TickRate), r.combatCfg.MaxRewindMs)
	p.history.Record(r.tick, pos)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventPlayerSpawned,
		Tick:    r.tick,
		ActorID: p.ID,
		Text:    opt.ID,
		Param1:  uint32(opt.Kind),
	})
	if !p.bot {
		r.emitLoadoutChangedLocked(p)
		if r.loadoutDirty == nil {
			r.loadoutDirty = make(map[uint32]bool)
		}
		r.loadoutDirty[p.ID] = true
		if w := p.Weapon.ActiveWeapon(r.combatCfg.Registry); w != nil {
			ammo, _, _ := p.Weapon.ActiveAmmo(r.combatCfg.Registry)
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:    protocol.EventWeaponSwitched,
				Tick:    r.tick,
				ActorID: p.ID,
				Param1:  w.NumericID,
				Param2:  uint32(ammo),
			})
		}
		if r.forceMatchStateByPlayer == nil {
			r.forceMatchStateByPlayer = make(map[uint32]bool)
		}
		r.forceMatchStateByPlayer[p.ID] = true
	}
}

// RespawnRejectCounts returns audited respawn rejection counters by reason.
func (r *Room) RespawnRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.respawnRejectCounts))
	for k, v := range r.respawnRejectCounts {
		out[k] = v
	}
	return out
}

// RespawnRejectLog returns the bounded recent respawn rejection audit log.
func (r *Room) RespawnRejectLog() []RespawnRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]RespawnRejectRecord(nil), r.respawnRejectLog...)
}

// SpawnOptions returns the team's legal spawn choices (tests/debug) using a
// synthetic requester (no squad membership).
func (r *Room) SpawnOptions(team uint8) []SpawnOption {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.rules == nil {
		return nil
	}
	return r.spawnOptionsLocked(&Player{Team: team})
}

func (r *Room) findBeaconByIDLocked(id string) *SpawnBeacon {
	for i := range r.beacons {
		if r.beacons[i].ID == id {
			return &r.beacons[i]
		}
	}
	for i := range r.squadBeacons {
		if r.squadBeacons[i].ID == id {
			b := r.squadBeacons[i]
			return &SpawnBeacon{
				ID: b.ID, Team: b.Team, SquadID: b.SquadID, Pos: b.Pos, Yaw: b.Yaw,
				Health: b.Health, MaxHealth: b.MaxHealth, ExpireTick: b.ExpireTick,
			}
		}
	}
	return nil
}

func squadContains(ids []uint32, target uint32) bool {
	for _, id := range ids {
		if id == target {
			return true
		}
	}
	return false
}

// SpawnUnavailableError carries the specific reason a spawn option was
// unavailable (e.g. member_downed, beacon_destroyed, vehicle_unavailable).
type SpawnUnavailableError struct {
	Reason string
}

func (e *SpawnUnavailableError) Error() string {
	return "room: spawn point unavailable: " + e.Reason
}

func (e *SpawnUnavailableError) Is(target error) bool {
	return target == ErrSpawnUnavailable
}
