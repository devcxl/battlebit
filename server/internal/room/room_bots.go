package room

import (
	"math"
	"sort"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/rules"
)

// Server-authoritative bot AI parameters (solo playable tuning: normal/easy).
// All timing values are expressed in seconds and scaled by the room tick rate.
const (
	botFillMaxPerTeam  = 64
	botSenseRange      = 70.0
	botSenseCellSize   = 32.0
	botAimErrorYaw     = 0.022
	botAimErrorPitch   = 0.014
	botGiveUpSeconds   = 8.0 // > default 4s revive duration so human medics can revive bots
	botReactionMinSec  = 0.35
	botReactionVarSec  = 0.40
	botBurstCycleMin   = 0.90
	botBurstCycleVar   = 0.60
	botBurstOnMin      = 0.35
	botBurstOnVar      = 0.25
	botSprintMinDist   = 25.0
	botStuckMoveLimit  = 0.5
	botStuckEvalPeriod = 0.5
)

// botBrain is the deterministic per-bot AI state. It never holds pointers to
// simulation players (IDs only) so map mutations cannot dangle.
type botBrain struct {
	seq              uint32
	input            protocol.ClientInput
	planTick         uint32
	target           uint32
	acquiredTick     uint32
	objective        string
	downedSinceTick  uint32
	lastRespawnCount uint32
	lastEvalTick     uint32
	lastX, lastZ     float64
	stuckCount       int
	moving           bool
	unstickUntil     uint32
	unstickDir       float64
}

// SetBotFill configures automatic per-team bot fill and rebalances existing
// bots immediately. perTeam 0 disables auto-fill (existing explicit bots from
// AddBots are kept).
func (r *Room) SetBotFill(perTeam int) {
	if perTeam < 0 {
		perTeam = 0
	}
	if perTeam > botFillMaxPerTeam {
		perTeam = botFillMaxPerTeam
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.botFillPerTeam = perTeam
	r.rebalanceBotsLocked()
}

// AddBots spawns total extra AI bots alternating blue/red (explicit simulation
// mode used by loadtests; not auto-managed by SetBotFill).
func (r *Room) AddBots(total int) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := 0; i < total; i++ {
		team := TeamBlue
		if i%2 == 1 {
			team = TeamRed
		}
		if _, err := r.joinPlayerLocked(nil, 0, team, true); err != nil {
			return err
		}
	}
	return nil
}

// AddBot spawns a single AI bot on the given team.
func (r *Room) AddBot(team uint8) (uint32, error) {
	if team != TeamBlue && team != TeamRed {
		return 0, ErrInvalidInput
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.joinPlayerLocked(nil, 0, team, true)
}

// BotCount returns the number of AI bots currently in the room.
func (r *Room) BotCount() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	count := 0
	for _, p := range r.players {
		if p.bot {
			count++
		}
	}
	return count
}

// BotCounts returns the per-team AI bot counts (blue, red).
func (r *Room) BotCounts() (blue, red int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.botCountsLocked()
}

func (r *Room) botCountsLocked() (blue, red int) {
	for _, p := range r.players {
		if !p.bot {
			continue
		}
		switch p.Team {
		case TeamBlue:
			blue++
		case TeamRed:
			red++
		}
	}
	return blue, red
}

// BotIDs returns the stable player IDs of all AI bots sorted ascending.
func (r *Room) BotIDs() []uint32 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]uint32, 0, len(r.botBrains))
	for _, p := range r.players {
		if p.bot {
			out = append(out, p.ID)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// IsBot reports whether playerID is an AI bot.
func (r *Room) IsBot(playerID uint32) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	return ok && p.bot
}

// rebalanceBotsLocked keeps each team at max(0, fillPerTeam - humanCount)
// bots. Excess bots yield (highest ID first); deficits are filled. Caller
// holds r.mu.
func (r *Room) rebalanceBotsLocked() {
	if r.botBrains == nil {
		r.botBrains = make(map[uint32]*botBrain)
	}
	target := r.botFillPerTeam
	for _, team := range []uint8{TeamBlue, TeamRed} {
		humans := 0
		for _, p := range r.players {
			if p.Team == team && !p.placeholder && !p.bot {
				humans++
			}
		}
		desired := target - humans
		if desired < 0 {
			desired = 0
		}
		for {
			blue, red := r.botCountsLocked()
			have := blue
			if team == TeamRed {
				have = red
			}
			if have <= desired {
				break
			}
			victim := uint32(0)
			for _, p := range r.players {
				if p.Team == team && p.bot && p.ID > victim {
					victim = p.ID
				}
			}
			if victim == 0 {
				break
			}
			r.leaveLocked(victim, false)
		}
		for {
			blue, red := r.botCountsLocked()
			have := blue
			if team == TeamRed {
				have = red
			}
			if have >= desired {
				break
			}
			if _, err := r.joinPlayerLocked(nil, 0, team, true); err != nil {
				break
			}
		}
	}
}

// runBotsLocked advances all bot brains and queues their authoritative inputs
// through the same validation path as network clients. Called once per tick
// before the input stage. Sensing is grid-accelerated and runs at 10Hz while
// plans refresh at 20Hz; cached inputs are submitted every tick.
func (r *Room) runBotsLocked() {
	if len(r.botBrains) == 0 {
		return
	}
	if r.rules != nil && r.rules.Status() != rules.StatusRunning {
		return
	}
	rate := r.cfg.TickRate
	if rate <= 0 {
		rate = 60
	}
	decisionEvery := uint32(rate / 20)
	if decisionEvery < 1 {
		decisionEvery = 1
	}
	senseEvery := uint32(rate / 10)
	if senseEvery < 1 {
		senseEvery = 1
	}
	decide := r.tick%decisionEvery == 0
	senseDue := r.tick%senseEvery == 0
	players := r.sortedPlayersLocked()
	var points []rules.PointState
	if decide && r.rules != nil {
		points = r.rules.Points()
	}
	var grid map[int64][]*Player
	if senseDue {
		grid = buildBotSenseGrid(players)
	}
	tuning := r.botTuning
	if tuning.SenseRange == 0 {
		tuning = DefaultBotTuning()
	}
	giveUpTicks := uint32(math.Ceil(tuning.GiveUpSeconds * float64(rate)))
	for _, p := range players {
		brain := r.botBrains[p.ID]
		if brain == nil || !p.bot {
			continue
		}
		if brain.lastRespawnCount != p.RespawnCount {
			brain.lastRespawnCount = p.RespawnCount
			brain.planTick = 0
			brain.target = 0
			brain.acquiredTick = 0
			brain.downedSinceTick = 0
			brain.lastEvalTick = 0
			brain.stuckCount = 0
			brain.unstickUntil = 0
			brain.input = protocol.ClientInput{}
		}
		if p.Dead {
			brain.downedSinceTick = 0
			if r.tick >= p.RespawnReadyTick {
				if points == nil && r.rules != nil {
					points = r.rules.Points()
				}
				spawnID := botSpawnID(p, brain, points)
				if err := r.requestRespawnLocked(p.ID, spawnID); err != nil && spawnID != "base" {
					_ = r.requestRespawnLocked(p.ID, "base")
				}
			}
			continue
		}
		if p.Downed {
			brain.moving = false
			if brain.downedSinceTick == 0 {
				brain.downedSinceTick = r.tick
			}
			if r.tick-brain.downedSinceTick >= giveUpTicks {
				r.finalizeDeathLocked(p, "give_up")
				brain.downedSinceTick = 0
			}
			continue
		}
		brain.downedSinceTick = 0
		if decide || brain.planTick == 0 {
			planPoints := points
			if planPoints == nil && r.rules != nil {
				planPoints = r.rules.Points()
			}
			r.planBotLocked(p, brain, players, grid, senseDue || brain.planTick == 0, planPoints)
			brain.planTick = r.tick
		}
		brain.seq++
		in := brain.input
		in.Seq = brain.seq
		in.ClientTick = r.tick
		_ = r.submitInputLocked(p, in)
	}
}

// planBotLocked computes one bot decision (objective movement, target sensing,
// aim/burst/reload/unstick) and stores the cached ClientInput plan.
func (r *Room) planBotLocked(p *Player, brain *botBrain, players []*Player, grid map[int64][]*Player, senseDue bool, points []rules.PointState) {
	rate := r.cfg.TickRate
	if rate <= 0 {
		rate = 60
	}
	team := teamToRules(p.Team)
	tuning := r.botTuning
	if tuning.SenseRange == 0 {
		tuning = DefaultBotTuning()
	}

	// Objective selection: keep the current non-owned point, otherwise pick a
	// deterministic spread across points not owned by the bot's team.
	var objective rules.PointState
	haveObjective := false
	if brain.objective != "" {
		for _, pt := range points {
			if pt.ID == brain.objective {
				if pt.Owner != team {
					objective = pt
					haveObjective = true
				}
				break
			}
		}
	}
	if !haveObjective {
		brain.objective = ""
		candidates := make([]rules.PointState, 0, len(points))
		for _, pt := range points {
			if pt.Owner != team {
				candidates = append(candidates, pt)
			}
		}
		if len(candidates) == 0 {
			candidates = append(candidates, points...)
		}
		if len(candidates) > 0 {
			sort.SliceStable(candidates, func(i, j int) bool {
				di := dist2DSq(p.Move.Pos[0], p.Move.Pos[2], candidates[i].X, candidates[i].Z)
				dj := dist2DSq(p.Move.Pos[0], p.Move.Pos[2], candidates[j].X, candidates[j].Z)
				if di == dj {
					return candidates[i].ID < candidates[j].ID
				}
				return di < dj
			})
			objective = candidates[int(p.ID)%len(candidates)]
			brain.objective = objective.ID
			haveObjective = true
		}
	}

	var dx, dz, distToObj float64
	inside := false
	if haveObjective {
		dx = objective.X - p.Move.Pos[0]
		dz = objective.Z - p.Move.Pos[2]
		distToObj = math.Hypot(dx, dz)
		inside = distToObj <= objective.Radius*tuning.ObjectiveInsideRatio
	}

	// Enemy sensing (grid-accelerated) at sense rate; cached target otherwise.
	if senseDue {
		next := r.senseBotEnemyLocked(p, players, grid)
		if next != brain.target {
			brain.target = next
			brain.acquiredTick = r.tick
		}
	}
	var enemy *Player
	if brain.target != 0 {
		e := r.players[brain.target]
		if e == nil || e.placeholder || e.Dead || e.Downed || e.Team == p.Team || r.isSpawnProtectedLocked(e) || r.isInSpawnSafeZoneLocked(e) {
			brain.target = 0
		} else if math.Hypot(e.Move.Pos[0]-p.Move.Pos[0], e.Move.Pos[2]-p.Move.Pos[2]) > tuning.SenseRange*1.3 {
			brain.target = 0
		} else {
			enemy = e
		}
	}

	var moveX, moveZ float64
	if haveObjective && !inside && distToObj > 1e-6 {
		moveX = dx / distToObj
		moveZ = dz / distToObj
	}

	var yaw, pitch float64
	yaw = p.Move.Yaw
	pitch = p.Move.Pitch
	charging := false
	if enemy != nil {
		ox := p.Move.Pos[0]
		oy := p.Move.Pos[1] + r.combatCfg.EyeHeight
		oz := p.Move.Pos[2]
		ex := enemy.Move.Pos[0]
		ey := enemy.Move.Pos[1] + r.cfg.Move.Height*0.55
		ez := enemy.Move.Pos[2]
		edx, edz := ex-ox, ez-oz
		horiz := math.Hypot(edx, edz)
		yaw = math.Atan2(-edx, -edz) + (botNoise(p.ID, r.tick, 1)*2-1)*tuning.AimErrorYaw
		if horiz > 1e-6 {
			pitch = math.Atan2(ey-oy, horiz) + (botNoise(p.ID, r.tick, 2)*2-1)*tuning.AimErrorPitch
		}
		pitch = clamp(pitch, -1.2, 1.2)
		reactTicks := uint32(math.Ceil((tuning.ReactionMinSeconds + botNoise(p.ID, brain.acquiredTick, 3)*tuning.ReactionJitterSeconds) * float64(rate)))
		if r.tick >= brain.acquiredTick+reactTicks {
			cycle := uint32(math.Ceil((tuning.BurstCycleMinSeconds + botNoise(p.ID, 0, 4)*tuning.BurstCycleJitterSeconds) * float64(rate)))
			on := uint32(math.Ceil((tuning.BurstOnMinSeconds + botNoise(p.ID, 0, 5)*tuning.BurstOnJitterSeconds) * float64(rate)))
			if cycle > 0 && (r.tick+p.ID*17)%cycle < on {
				charging = true
			}
		}
		// Move toward objective while strafing during engagements.
		if haveObjective && !inside && distToObj > 1e-6 {
			strafe := math.Sin(float64(r.tick)/float64(rate)*2.2+float64(p.ID)*0.7) * 0.5
			px, pz := -moveZ, moveX
			moveX = moveX*0.55 + px*strafe
			moveZ = moveZ*0.55 + pz*strafe
		}
	} else if haveObjective && !inside && distToObj > 1e-6 {
		yaw = math.Atan2(-moveX, -moveZ)
		pitch = 0
	}

	var localX, localZ float64
	if haveObjective && !inside && distToObj > 1e-6 {
		fwdX, fwdZ := -math.Sin(yaw), -math.Cos(yaw)
		rightX, rightZ := math.Cos(yaw), -math.Sin(yaw)
		localX = moveX*rightX + moveZ*rightZ
		localZ = -(moveX*fwdX + moveZ*fwdZ)
		if m := math.Hypot(localX, localZ); m > 1 {
			localX /= m
			localZ /= m
		}
	} else if enemy != nil {
		localX = math.Sin(float64(r.tick)/float64(rate)*1.8+float64(p.ID)*0.5) * 0.4
	}

	buttons := uint16(0)
	if r.tick < brain.unstickUntil {
		localX = brain.unstickDir
		localZ = -0.6
		buttons |= protocol.ButtonJump
	}

	ammo, reserve, _ := p.Weapon.ActiveAmmo(r.combatCfg.Registry)
	if !p.Weapon.Reloading && !p.Weapon.Switching {
		switch {
		case ammo == 0 && reserve > 0:
			buttons |= protocol.ButtonReload
		case reserve > 0 && ammo <= 2 && r.tick%uint32(rate) == 0:
			buttons |= protocol.ButtonReload
		case ammo == 0 && reserve == 0 && len(p.Weapon.Weapons) > 1:
			if p.Weapon.Active == 0 {
				buttons |= protocol.ButtonWeaponSlot2
			} else {
				buttons |= protocol.ButtonWeaponSlot1
			}
		}
	}
	if charging && ammo > 0 && !p.Weapon.Reloading && !p.Weapon.Switching {
		buttons |= protocol.ButtonFire | protocol.ButtonADS
	} else if enemy != nil && !p.Weapon.Reloading {
		buttons |= protocol.ButtonADS
	}
	moving := localX != 0 || localZ != 0
	if moving && enemy == nil && haveObjective && !inside && distToObj > tuning.SprintMinDistance && p.Move.Stamina > 10 {
		buttons |= protocol.ButtonSprint
	}

	// Stuck detection/unstick every botStuckEvalPeriod seconds while moving.
	if moving && enemy == nil {
		evalPeriod := uint32(math.Ceil(botStuckEvalPeriod * float64(rate)))
		if evalPeriod < 1 {
			evalPeriod = 1
		}
		if brain.lastEvalTick == 0 || r.tick >= brain.lastEvalTick+evalPeriod {
			if brain.lastEvalTick != 0 {
				moved := math.Hypot(p.Move.Pos[0]-brain.lastX, p.Move.Pos[2]-brain.lastZ)
				if moved < botStuckMoveLimit {
					brain.stuckCount++
				} else {
					brain.stuckCount = 0
				}
				if brain.stuckCount >= 2 && r.tick >= brain.unstickUntil {
					brain.unstickUntil = r.tick + uint32(rate)
					if botNoise(p.ID, r.tick, 6) < 0.5 {
						brain.unstickDir = -0.9
					} else {
						brain.unstickDir = 0.9
					}
					brain.stuckCount = 0
				}
			}
			brain.lastEvalTick = r.tick
			brain.lastX = p.Move.Pos[0]
			brain.lastZ = p.Move.Pos[2]
		}
	} else {
		brain.lastEvalTick = 0
		brain.stuckCount = 0
	}
	brain.moving = moving

	brain.input = protocol.ClientInput{
		Yaw:     yaw,
		Pitch:   pitch,
		MoveX:   clamp(localX, -1, 1),
		MoveZ:   clamp(localZ, -1, 1),
		Buttons: buttons,
	}
}

func botSpawnID(p *Player, brain *botBrain, points []rules.PointState) string {
	team := teamToRules(p.Team)
	// Prefer an owned, unlocked control point closest to the bot's objective.
	var ox, oz float64
	haveObjective := false
	for _, pt := range points {
		if pt.ID == brain.objective {
			ox, oz = pt.X, pt.Z
			haveObjective = true
			break
		}
	}
	best := ""
	bestDist := math.Inf(1)
	for _, pt := range points {
		if pt.Owner != team || pt.SpawnLocked {
			continue
		}
		var d float64
		if haveObjective {
			d = dist2DSq(ox, oz, pt.X, pt.Z)
		} else {
			d = dist2DSq(p.Move.Pos[0], p.Move.Pos[2], pt.X, pt.Z)
		}
		if d < bestDist {
			bestDist = d
			best = "cp:" + pt.ID
		}
	}
	if best == "" {
		return "base"
	}
	return best
}

// buildBotSenseGrid buckets players into 32m cells once per sense tick so each
// bot only checks nearby cells instead of scanning the full roster.
func buildBotSenseGrid(players []*Player) map[int64][]*Player {
	grid := make(map[int64][]*Player, len(players))
	for _, p := range players {
		if p.placeholder {
			continue
		}
		grid[botCellKey(p.Move.Pos[0], p.Move.Pos[2])] = append(grid[botCellKey(p.Move.Pos[0], p.Move.Pos[2])], p)
	}
	return grid
}

func botCellKey(x, z float64) int64 {
	ix := int64(math.Floor(x / botSenseCellSize))
	iz := int64(math.Floor(z / botSenseCellSize))
	return ix*100003 + iz
}

// senseBotEnemyLocked returns the nearest alive enemy within botSenseRange
// with line of sight (deterministic tie-break by lowest ID).
func (r *Room) senseBotEnemyLocked(p *Player, players []*Player, grid map[int64][]*Player) uint32 {
	tuning := r.botTuning
	if tuning.SenseRange == 0 {
		tuning = DefaultBotTuning()
	}
	bestID := uint32(0)
	bestD2 := tuning.SenseRange * tuning.SenseRange
	ox, oz := p.Move.Pos[0], p.Move.Pos[2]
	consider := func(e *Player) {
		if e == nil || e.ID == p.ID || e.placeholder || e.Team == p.Team || e.Dead || e.Downed {
			return
		}
		if r.isSpawnProtectedLocked(e) || r.isInSpawnSafeZoneLocked(e) {
			return
		}
		d2 := dist2DSq(ox, oz, e.Move.Pos[0], e.Move.Pos[2])
		if d2 > bestD2 || (d2 == bestD2 && bestID != 0 && e.ID > bestID) {
			return
		}
		if !r.botHasLOSLocked(p, e) {
			return
		}
		if d2 < bestD2 || bestID == 0 || (d2 == bestD2 && e.ID < bestID) {
			bestD2 = d2
			bestID = e.ID
		}
	}
	if grid != nil {
		cx := int64(math.Floor(ox / botSenseCellSize))
		cz := int64(math.Floor(oz / botSenseCellSize))
		reach := int64(math.Ceil(tuning.SenseRange / botSenseCellSize))
		if reach < 1 {
			reach = 1
		}
		for dx := -reach; dx <= reach; dx++ {
			for dz := -reach; dz <= reach; dz++ {
				for _, e := range grid[(cx+dx)*100003+(cz+dz)] {
					consider(e)
				}
			}
		}
		return bestID
	}
	for _, e := range players {
		consider(e)
	}
	return bestID
}

func (r *Room) botHasLOSLocked(p, e *Player) bool {
	if r.world == nil {
		return true
	}
	ox := p.Move.Pos[0]
	oy := p.Move.Pos[1] + r.combatCfg.EyeHeight
	oz := p.Move.Pos[2]
	tx := e.Move.Pos[0]
	ty := e.Move.Pos[1] + r.cfg.Move.Height*0.55
	tz := e.Move.Pos[2]
	dir := mapbake.Vec3{tx - ox, ty - oy, tz - oz}
	dist := math.Sqrt(dir[0]*dir[0] + dir[1]*dir[1] + dir[2]*dir[2])
	if dist < 0.5 {
		return true
	}
	hit, ok := r.world.Raycast(mapbake.Vec3{ox, oy, oz}, dir, dist)
	if !ok {
		return true
	}
	return hit.T >= dist-0.35
}

func dist2DSq(ax, az, bx, bz float64) float64 {
	dx := ax - bx
	dz := az - bz
	return dx*dx + dz*dz
}

// botNoise is a deterministic hash-based PRNG in [0,1).
func botNoise(id, tick, salt uint32) float64 {
	x := uint64(id)*0x9E3779B97F4A7C15 ^ uint64(tick)*0xBF58476D1CE4E5B9 ^ uint64(salt)*0x94D049BB133111EB
	x ^= x >> 30
	x *= 0xBF58476D1CE4E5B9
	x ^= x >> 27
	x *= 0x94D049BB133111EB
	x ^= x >> 31
	return float64(x>>11) / float64(uint64(1)<<53)
}

// spawnProtectionTicksLocked converts the configured spawn protection window
// into server ticks (0 when disabled, e.g. legacy presets).
func (r *Room) spawnProtectionTicksLocked() uint32 {
	if r.botTuning.SpawnProtectionSeconds <= 0 {
		return 0
	}
	rate := r.cfg.TickRate
	if rate <= 0 {
		rate = 60
	}
	return uint32(math.Ceil(r.botTuning.SpawnProtectionSeconds * float64(rate)))
}

// isSpawnProtectedLocked reports whether the player is currently immune after
// spawning (only human players receive the grace window).
func (r *Room) isSpawnProtectedLocked(p *Player) bool {
	return p != nil && !p.bot && p.SpawnProtectUntilTick > r.tick
}

// isInSpawnSafeZoneLocked reports whether the player is inside its own team's
// spawn box expanded by the configured safe radius (golden preset uses this to
// keep bots from sniping fresh spawns across the compact map).
func (r *Room) isInSpawnSafeZoneLocked(p *Player) bool {
	radius := r.botTuning.SpawnSafeRadius
	if p == nil || radius <= 0 {
		return false
	}
	x, z := p.Move.Pos[0], p.Move.Pos[2]
	for _, zone := range r.spawns[p.Team] {
		if x >= zone.Min[0]-radius && x <= zone.Max[0]+radius &&
			z >= zone.Min[2]-radius && z <= zone.Max[2]+radius {
			return true
		}
	}
	return false
}
