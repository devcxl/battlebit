package room

import (
	"errors"
	"fmt"
	"log"
	"math"

	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/engineer"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

// ErrToolRejected wraps audited engineer tool command rejections.
var ErrToolRejected = errors.New("room: engineer tool request rejected")

// Tool rejection reason codes (audited, surfaced via ToolState/EventToolDenied).
const (
	ToolRejectDead           = "dead"
	ToolRejectInvalidAction  = "invalid_action"
	ToolRejectInvalidEquip   = "invalid_equipment"
	ToolRejectInvalidAmmo    = "invalid_ammo"
	ToolRejectCooldown       = "cooldown"
	ToolRejectReloading      = "reloading"
	ToolRejectNoAmmo         = "no_ammo"
	ToolRejectNoReserve      = "no_reserve"
	ToolRejectReloadFull     = "reload_full"
	ToolRejectInvalidTarget  = "invalid_target"
	ToolRejectTooFar         = "too_far"
	ToolRejectEnemyTarget    = "enemy_target"
	ToolRejectFullHealth     = "full_health"
	ToolRejectInvalidVariant = "invalid_variant"
)

// ToolRejectRecord is one audited rejected engineer tool message/input.
type ToolRejectRecord struct {
	Tick       uint32
	PlayerID   uint32
	Action     uint32
	Variant    string
	TargetID   uint32
	TargetText string
	Reason     string
}

// PlayerTool holds per-player Engineer tool runtime state.
type PlayerTool struct {
	ToolID      string
	Variant     string
	Loaded      map[string]int
	Reserve     map[string]int
	FireTimer   float64
	Reloading   bool
	ReloadTime  float64
	lastButtons uint16

	hasRepair        bool
	lastRepairTick   uint32
	repairing        bool
	lastTargetID     uint32
	lastTargetText   string
	lastTargetHealth int
	lastTargetMax    int
}

// RepairTarget is the generic repair target interface (T23). Vehicles are
// wired in this ticket; T24 fortifications / deployable structures can
// register additional targets implementing the same contract.
type RepairTarget interface {
	RepairKind() string // "vehicle" | "structure" | future kinds
	RepairID() string
	RepairTeam() uint8
	RepairCenter() mapbake.Vec3
	RepairHealth() (health, max int)
	RepairAlive() bool
	ApplyRepair(amount int) int
}

type vehicleRepairTarget struct {
	node *vehicleEntry
}

func (t vehicleRepairTarget) RepairKind() string         { return "vehicle" }
func (t vehicleRepairTarget) RepairID() string           { return fmt.Sprintf("%d", t.node.ID) }
func (t vehicleRepairTarget) RepairTeam() uint8          { return t.node.Team }
func (t vehicleRepairTarget) RepairCenter() mapbake.Vec3 { return t.node.State.Pos }
func (t vehicleRepairTarget) RepairHealth() (int, int)   { return t.node.Health, t.node.MaxHealth }
func (t vehicleRepairTarget) RepairAlive() bool          { return t.node.Alive }
func (t vehicleRepairTarget) ApplyRepair(amount int) int {
	if !t.node.Alive || amount <= 0 {
		return 0
	}
	before := t.node.Health
	t.node.Health += amount
	if t.node.Health > t.node.MaxHealth {
		t.node.Health = t.node.MaxHealth
	}
	return t.node.Health - before
}

type structureRepairTarget struct {
	state *destruction.State
	part  destruction.Part
}

func (t structureRepairTarget) RepairKind() string { return "structure" }
func (t structureRepairTarget) RepairID() string   { return t.part.ID }
func (t structureRepairTarget) RepairTeam() uint8  { return 0 }
func (t structureRepairTarget) RepairCenter() mapbake.Vec3 {
	return destruction.PartCenter(t.part)
}
func (t structureRepairTarget) RepairHealth() (int, int) { return t.part.HP, t.part.MaxHP }
func (t structureRepairTarget) RepairAlive() bool {
	return t.part.Destructible && (t.part.State == destruction.PartDamaged || t.part.State == destruction.PartIntact)
}
func (t structureRepairTarget) ApplyRepair(amount int) int {
	updated, ok := t.state.RepairPart(t.part.ID, amount)
	if !ok {
		return 0
	}
	return updated.HP - t.part.HP
}

// initPlayerToolLocked resets the Engineer tool state from the applied loadout
// (called on join/loadout apply/respawn).
func (r *Room) initPlayerToolLocked(p *Player) {
	if p == nil {
		return
	}
	p.Tool = PlayerTool{}
	if r.engineerCfg == nil || p.ClassID != "engineer" {
		return
	}
	switch p.Loadout.Gadget {
	case r.engineerCfg.RPG7.ID:
		rpg := &r.engineerCfg.RPG7
		p.Tool.ToolID = rpg.ID
		p.Tool.Variant = rpg.DefaultVariant
		p.Tool.Loaded = make(map[string]int, len(rpg.Variants))
		p.Tool.Reserve = make(map[string]int, len(rpg.Variants))
		for i := range rpg.Variants {
			v := &rpg.Variants[i]
			p.Tool.Loaded[v.ID] = v.MagazineSize
			p.Tool.Reserve[v.ID] = v.ReserveAmmo
		}
	case r.engineerCfg.RepairTool.ID:
		p.Tool.ToolID = r.engineerCfg.RepairTool.ID
	}
	r.toolDirty[p.ID] = true
}

func (r *Room) toolRejectLocked(playerID uint32, action uint32, variant string, targetID uint32, targetText, reason string) error {
	if r.toolRejectCounts == nil {
		r.toolRejectCounts = make(map[string]uint64)
	}
	r.toolRejectCounts[reason]++
	r.toolRejectLog = append(r.toolRejectLog, ToolRejectRecord{
		Tick: r.tick, PlayerID: playerID, Action: action, Variant: variant,
		TargetID: targetID, TargetText: targetText, Reason: reason,
	})
	const maxAudit = 256
	if len(r.toolRejectLog) > maxAudit {
		copy(r.toolRejectLog, r.toolRejectLog[len(r.toolRejectLog)-maxAudit:])
		r.toolRejectLog = r.toolRejectLog[:maxAudit]
	}
	log.Printf("tool: rejected player=%d action=%d variant=%q target=%d/%q reason=%s tick=%d",
		playerID, action, variant, targetID, targetText, reason, r.tick)
	if r.toolRejected == nil {
		r.toolRejected = make(map[uint32]string)
	}
	r.toolRejected[playerID] = reason
	r.toolDirty[playerID] = true
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventToolDenied,
		Tick:     r.tick,
		ActorID:  playerID,
		TargetID: targetID,
		Text:     reason,
		Param1:   action,
		Param2:   uint32(protocol.ToolActionSelectVariant),
	})
	return fmt.Errorf("%w: %s", ErrToolRejected, reason)
}

func (r *Room) engineerEquippedLocked(p *Player) bool {
	return p != nil && p.ClassID == "engineer" && p.Loadout.Gadget != ""
}

func (r *Room) rpgEquippedLocked(p *Player) bool {
	return p != nil && r.engineerCfg != nil && p.ClassID == "engineer" &&
		p.Loadout.Gadget == r.engineerCfg.RPG7.ID && p.Tool.ToolID == r.engineerCfg.RPG7.ID
}

func (r *Room) repairEquippedLocked(p *Player) bool {
	return p != nil && r.engineerCfg != nil && p.ClassID == "engineer" &&
		p.Loadout.Gadget == r.engineerCfg.RepairTool.ID && p.Tool.ToolID == r.engineerCfg.RepairTool.ID
}

func (r *Room) engineerVariantOrder() []string {
	if r.engineerCfg == nil {
		return nil
	}
	return r.engineerCfg.RPG7.VariantOrder
}

// ToolStateForPlayer returns the personalized engineer ToolState.
func (r *Room) ToolStateForPlayer(playerID uint32) (protocol.ToolState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return protocol.ToolState{}, false
	}
	return r.toolStateLocked(p), true
}

func (r *Room) toolStateLocked(p *Player) protocol.ToolState {
	st := protocol.ToolState{
		Accepted:        true,
		ToolID:          p.Tool.ToolID,
		Variant:         p.Tool.Variant,
		Cooldown:        math.Max(0, p.Tool.FireTimer),
		Repairing:       p.Tool.repairing,
		TargetID:        p.Tool.lastTargetID,
		TargetHealth:    uint32(maxInt(p.Tool.lastTargetHealth, 0)),
		TargetMaxHealth: uint32(maxInt(p.Tool.lastTargetMax, 0)),
	}
	if reason, rejected := r.toolRejected[p.ID]; rejected {
		st.Accepted = false
		st.Reason = reason
	}
	if r.engineerCfg != nil && p.Tool.ToolID == r.engineerCfg.RPG7.ID {
		rpg := &r.engineerCfg.RPG7
		for _, id := range rpg.VariantOrder {
			v, ok := rpg.VariantByID(id)
			if !ok {
				continue
			}
			ammo := p.Tool.Loaded[id]
			if ammo < 0 {
				ammo = 0
			}
			if ammo > v.MagazineSize {
				ammo = v.MagazineSize
			}
			reserve := p.Tool.Reserve[id]
			if reserve < 0 {
				reserve = 0
			}
			st.Variants = append(st.Variants, protocol.ToolVariantAmmo{
				ID: id, Ammo: uint32(ammo), Reserve: uint32(reserve),
			})
		}
	}
	return st
}

// RequestToolCommand adjudicates a reliable engineer tool command (variant
// selection or repair application). Illegal equipment/ammo/cooldown/target
// requests are audited and rejected without disconnecting the client.
func (r *Room) RequestToolCommand(playerID uint32, cmd protocol.ToolCommand) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if err := protocol.ValidateToolCommand(cmd); err != nil {
		return r.toolRejectLocked(playerID, cmd.Action, cmd.Variant, cmd.TargetID, cmd.TargetText, ToolRejectInvalidAction)
	}
	if p.Dead || p.Downed {
		return r.toolRejectLocked(playerID, cmd.Action, cmd.Variant, cmd.TargetID, cmd.TargetText, ToolRejectDead)
	}
	switch cmd.Action {
	case protocol.ToolActionSelectVariant:
		if !r.rpgEquippedLocked(p) {
			return r.toolRejectLocked(playerID, cmd.Action, cmd.Variant, 0, "", ToolRejectInvalidEquip)
		}
		rpg := &r.engineerCfg.RPG7
		variantID := cmd.Variant
		if variantID == "" {
			variantID = rpg.DefaultVariant
		}
		idx := rpg.VariantIndex(variantID)
		if idx < 0 {
			return r.toolRejectLocked(playerID, cmd.Action, cmd.Variant, 0, "", ToolRejectInvalidAmmo)
		}
		if p.Tool.Reloading {
			return r.toolRejectLocked(playerID, cmd.Action, cmd.Variant, 0, "", ToolRejectReloading)
		}
		if p.Tool.FireTimer > r.combatCfg.FireRateTolerance {
			return r.toolRejectLocked(playerID, cmd.Action, cmd.Variant, 0, "", ToolRejectCooldown)
		}
		p.Tool.Variant = variantID
		p.Tool.FireTimer = rpg.SwitchTime
		p.Tool.repairing = false
		delete(r.toolRejected, playerID)
		r.toolDirty[playerID] = true
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:    protocol.EventAmmoVariantChanged,
			Tick:    r.tick,
			ActorID: playerID,
			Text:    variantID,
			Param1:  uint32(idx),
			Param2:  uint32(p.Tool.Loaded[variantID]),
			Value:   float64(p.Tool.Reserve[variantID]),
		})
		return nil
	case protocol.ToolActionRepair:
		if !r.repairEquippedLocked(p) {
			return r.toolRejectLocked(playerID, cmd.Action, "", cmd.TargetID, cmd.TargetText, ToolRejectInvalidEquip)
		}
		rt := &r.engineerCfg.RepairTool
		intervalTicks := repairIntervalTicks(rt.IntervalSeconds, r.cfg.TickRate)
		if p.Tool.hasRepair && r.tick-p.Tool.lastRepairTick < intervalTicks {
			return r.toolRejectLocked(playerID, cmd.Action, "", cmd.TargetID, cmd.TargetText, ToolRejectCooldown)
		}
		target, reason := r.lookupRepairTargetLocked(p, cmd)
		if reason != "" {
			return r.toolRejectLocked(playerID, cmd.Action, "", cmd.TargetID, cmd.TargetText, reason)
		}
		health, maxHealth := target.RepairHealth()
		if maxHealth <= 0 || health >= maxHealth {
			return r.toolRejectLocked(playerID, cmd.Action, "", cmd.TargetID, cmd.TargetText, ToolRejectFullHealth)
		}
		if !target.RepairAlive() {
			return r.toolRejectLocked(playerID, cmd.Action, "", cmd.TargetID, cmd.TargetText, ToolRejectInvalidTarget)
		}
		amount := r.repairAmountLocked(p)
		applied := target.ApplyRepair(amount)
		if applied <= 0 {
			return r.toolRejectLocked(playerID, cmd.Action, "", cmd.TargetID, cmd.TargetText, ToolRejectInvalidTarget)
		}
		newHealth, newMax := target.RepairHealth()
		r.recordRepairSuccessLocked(p, target, applied, newHealth, newMax)
		return nil
	default:
		return r.toolRejectLocked(playerID, cmd.Action, cmd.Variant, cmd.TargetID, cmd.TargetText, ToolRejectInvalidAction)
	}
}

func repairIntervalTicks(intervalSeconds float64, tickRate int) uint32 {
	if intervalSeconds <= 0 || tickRate <= 0 {
		return 1
	}
	ticks := uint32(math.Ceil(intervalSeconds * float64(tickRate)))
	if ticks < 1 {
		ticks = 1
	}
	return ticks
}

func (r *Room) repairAmountLocked(p *Player) int {
	rt := &r.engineerCfg.RepairTool
	mult := 1.0
	if r.classReg != nil {
		if def, ok := r.classReg.ClassByID(p.ClassID); ok && def.Passives.RepairSpeedMultiplier > 0 {
			mult = def.Passives.RepairSpeedMultiplier
		}
	}
	amount := int(math.Round(rt.RatePerSecond * rt.IntervalSeconds * mult))
	if amount < 1 {
		amount = 1
	}
	return amount
}

func (r *Room) lookupRepairTargetLocked(p *Player, cmd protocol.ToolCommand) (RepairTarget, string) {
	rt := &r.engineerCfg.RepairTool
	if !containsString(rt.Targets, "vehicle") && !containsString(rt.Targets, "structure") {
		return nil, ToolRejectInvalidTarget
	}
	playerCenter := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.cfg.Move.Height*0.5, p.Move.Pos[2]}
	switch cmd.TargetKind {
	case protocol.RepairTargetVehicle:
		v := r.vehicleByID[cmd.TargetID]
		if v == nil {
			return nil, ToolRejectInvalidTarget
		}
		if !v.Alive {
			return nil, ToolRejectInvalidTarget
		}
		if v.Team != p.Team {
			return nil, ToolRejectEnemyTarget
		}
		center := mapbake.Vec3{v.State.Pos[0], v.State.Pos[1] + v.Def.Physics.CollisionHeight*0.5, v.State.Pos[2]}
		if distance3(playerCenter, center) > rt.Range {
			return nil, ToolRejectTooFar
		}
		return vehicleRepairTarget{node: v}, ""
	case protocol.RepairTargetStructure:
		if r.destruction == nil || cmd.TargetText == "" {
			return nil, ToolRejectInvalidTarget
		}
		part, ok := r.destruction.Part(cmd.TargetText)
		if !ok || !part.Destructible {
			return nil, ToolRejectInvalidTarget
		}
		if part.State == destruction.PartIntact {
			return nil, ToolRejectFullHealth
		}
		if part.State != destruction.PartDamaged {
			return nil, ToolRejectInvalidTarget
		}
		center := destruction.PartCenter(part)
		if distance3(playerCenter, center) > rt.Range {
			return nil, ToolRejectTooFar
		}
		return structureRepairTarget{state: r.destruction, part: part}, ""
	default:
		return nil, ToolRejectInvalidTarget
	}
}

func distance3(a, b mapbake.Vec3) float64 {
	dx := a[0] - b[0]
	dy := a[1] - b[1]
	dz := a[2] - b[2]
	return math.Sqrt(dx*dx + dy*dy + dz*dz)
}

func (r *Room) recordRepairSuccessLocked(p *Player, target RepairTarget, applied, health, maxHealth int) {
	p.Tool.hasRepair = true
	p.Tool.lastRepairTick = r.tick
	p.Tool.repairing = true
	p.Tool.lastTargetText = target.RepairID()
	if target.RepairKind() == "vehicle" {
		if v := r.vehicleByID[parseUint32(target.RepairID())]; v != nil {
			p.Tool.lastTargetID = v.ID
			r.forceVehiclesState = true
		}
	} else {
		p.Tool.lastTargetID = 0
	}
	p.Tool.lastTargetHealth = health
	p.Tool.lastTargetMax = maxHealth
	delete(r.toolRejected, p.ID)
	r.toolDirty[p.ID] = true
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventRepairState,
		Tick:     r.tick,
		ActorID:  p.ID,
		TargetID: p.Tool.lastTargetID,
		Text:     target.RepairKind() + ":" + target.RepairID(),
		Param1:   uint32(maxInt(health, 0)),
		Param2:   uint32(maxInt(maxHealth, 0)),
		Value:    float64(applied),
	})
}

func parseUint32(s string) uint32 {
	var n uint32
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0
		}
		n = n*10 + uint32(s[i]-'0')
	}
	return n
}

func containsString(list []string, want string) bool {
	for _, item := range list {
		if item == want {
			return true
		}
	}
	return false
}

// stepEngineerToolLocked advances Engineer tool timers and handles
// UseGadget/Reload input for RPG-7 and repair tool. It returns the button mask
// that should be passed to the regular weapon state machine (RPG reload is
// consumed here so it does not trigger a primary weapon reload).
func (r *Room) stepEngineerToolLocked(p *Player, buttons uint16, dt float64, alive bool) uint16 {
	if p.Tool.ToolID == "" || r.engineerCfg == nil {
		return buttons
	}
	if p.Tool.FireTimer > 0 {
		p.Tool.FireTimer -= dt
		if p.Tool.FireTimer < 1e-9 {
			p.Tool.FireTimer = 0
		}
	}
	if p.Tool.Reloading {
		p.Tool.ReloadTime -= dt
		if p.Tool.ReloadTime <= 0 {
			p.Tool.Reloading = false
			p.Tool.ReloadTime = 0
			if rpg := &r.engineerCfg.RPG7; p.Tool.ToolID == rpg.ID {
				if v, ok := rpg.VariantByID(p.Tool.Variant); ok {
					needed := v.MagazineSize - p.Tool.Loaded[v.ID]
					load := needed
					if load > p.Tool.Reserve[v.ID] {
						load = p.Tool.Reserve[v.ID]
					}
					if load > 0 {
						p.Tool.Loaded[v.ID] += load
						p.Tool.Reserve[v.ID] -= load
					}
					r.toolDirty[p.ID] = true
					r.pendingEvents = append(r.pendingEvents, protocol.Event{
						Kind:    protocol.EventReloadFinished,
						Tick:    r.tick,
						ActorID: p.ID,
						Param1:  rpg.NumericID,
						Param2:  uint32(p.Tool.Loaded[v.ID]),
						Value:   float64(p.Tool.Reserve[v.ID]),
					})
				}
			}
		}
	}
	if !alive {
		p.Tool.lastButtons = 0
		return buttons
	}
	pressed := buttons &^ p.Tool.lastButtons
	p.Tool.lastButtons = buttons
	switch p.Tool.ToolID {
	case r.engineerCfg.RPG7.ID:
		rpg := &r.engineerCfg.RPG7
		variant, ok := rpg.VariantByID(p.Tool.Variant)
		if !ok {
			return buttons &^ protocol.ButtonReload
		}
		if pressed&protocol.ButtonReload != 0 {
			if p.Tool.Reloading {
				_ = r.toolRejectLocked(p.ID, protocol.ToolActionSelectVariant, p.Tool.Variant, 0, "", ToolRejectReloading)
			} else if p.Tool.Loaded[variant.ID] >= variant.MagazineSize {
				_ = r.toolRejectLocked(p.ID, protocol.ToolActionSelectVariant, p.Tool.Variant, 0, "", ToolRejectReloadFull)
			} else if p.Tool.Reserve[variant.ID] <= 0 {
				_ = r.toolRejectLocked(p.ID, protocol.ToolActionSelectVariant, p.Tool.Variant, 0, "", ToolRejectNoReserve)
			} else {
				p.Tool.Reloading = true
				p.Tool.ReloadTime = rpg.ReloadTime
				p.Tool.repairing = false
				r.toolDirty[p.ID] = true
				r.pendingEvents = append(r.pendingEvents, protocol.Event{
					Kind:    protocol.EventReloadStarted,
					Tick:    r.tick,
					ActorID: p.ID,
					Param1:  rpg.NumericID,
					Param2:  uint32(p.Tool.Loaded[variant.ID]),
					Value:   p.Tool.ReloadTime,
				})
			}
		}
		if pressed&protocol.ButtonUseGadget != 0 {
			switch {
			case p.Tool.Reloading:
				_ = r.toolRejectLocked(p.ID, protocol.ToolActionSelectVariant, p.Tool.Variant, 0, "", ToolRejectReloading)
			case p.Tool.FireTimer > r.combatCfg.FireRateTolerance:
				_ = r.toolRejectLocked(p.ID, protocol.ToolActionSelectVariant, p.Tool.Variant, 0, "", ToolRejectCooldown)
			case p.Tool.Loaded[variant.ID] <= 0:
				_ = r.toolRejectLocked(p.ID, protocol.ToolActionSelectVariant, p.Tool.Variant, 0, "", ToolRejectNoAmmo)
			default:
				p.Tool.Loaded[variant.ID]--
				p.Tool.FireTimer = 1.0 / rpg.FireRate
				p.Tool.repairing = false
				delete(r.toolRejected, p.ID)
				r.toolDirty[p.ID] = true
				r.spawnRPGProjectileLocked(p, variant)
			}
		}
		return buttons &^ protocol.ButtonReload
	case r.engineerCfg.RepairTool.ID:
		if buttons&protocol.ButtonUseGadget != 0 {
			rt := &r.engineerCfg.RepairTool
			intervalTicks := repairIntervalTicks(rt.IntervalSeconds, r.cfg.TickRate)
			if !p.Tool.hasRepair || r.tick-p.Tool.lastRepairTick >= intervalTicks {
				if target, reason := r.nearestRepairVehicleTargetLocked(p); reason == "" && target != nil {
					health, maxHealth := target.RepairHealth()
					if health < maxHealth {
						amount := r.repairAmountLocked(p)
						if applied := target.ApplyRepair(amount); applied > 0 {
							nh, nm := target.RepairHealth()
							r.recordRepairSuccessLocked(p, target, applied, nh, nm)
						}
					}
				}
			}
		}
	}
	return buttons
}

func (r *Room) nearestRepairVehicleTargetLocked(p *Player) (RepairTarget, string) {
	rt := &r.engineerCfg.RepairTool
	if !containsString(rt.Targets, "vehicle") {
		return nil, ToolRejectInvalidTarget
	}
	playerCenter := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.cfg.Move.Height*0.5, p.Move.Pos[2]}
	var best *vehicleEntry
	bestDist := math.Inf(1)
	for _, v := range r.sortedVehiclesLocked() {
		if !v.Alive || v.Team != p.Team || v.Health >= v.MaxHealth {
			continue
		}
		center := mapbake.Vec3{v.State.Pos[0], v.State.Pos[1] + v.Def.Physics.CollisionHeight*0.5, v.State.Pos[2]}
		d := distance3(playerCenter, center)
		if d <= rt.Range && d < bestDist {
			bestDist = d
			best = v
		}
	}
	if best == nil {
		return nil, ToolRejectInvalidTarget
	}
	return vehicleRepairTarget{node: best}, ""
}

func (r *Room) spawnRPGProjectileLocked(p *Player, v *engineer.Variant) {
	if v == nil {
		return
	}
	rpg := &r.engineerCfg.RPG7
	spread := rpg.Spread
	yawJitter := (r.rng.float64()*2 - 1) * spread
	pitchJitter := (r.rng.float64()*2 - 1) * spread
	yaw := p.Move.Yaw + yawJitter
	pitch := p.Move.Pitch + pitchJitter
	const maxPitch = 89.0 * math.Pi / 180.0
	pitch = clamp(pitch, -maxPitch, maxPitch)
	origin := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.combatCfg.EyeHeight, p.Move.Pos[2]}
	dir := aimDirection(yaw, pitch)
	r.nextRPGProjectileID++
	proj := engineer.NewProjectile(r.nextRPGProjectileID, p.ID, p.Team, v, origin, dir)
	if proj == nil {
		return
	}
	r.rpgProjectiles = append(r.rpgProjectiles, proj)
	r.totalShots++
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventShotFired,
		Tick:    r.tick,
		ActorID: p.ID,
		Param1:  rpg.NumericID,
		Param2:  uint32(p.Tool.Loaded[v.ID]),
		Value:   v.MuzzleVelocity,
		PosX:    origin[0],
		PosY:    origin[1],
		PosZ:    origin[2],
		DirX:    dir[0],
		DirY:    dir[1],
		DirZ:    dir[2],
	})
}

func aimDirection(yaw, pitch float64) mapbake.Vec3 {
	cp := math.Cos(pitch)
	return mapbake.Vec3{-math.Sin(yaw) * cp, math.Sin(pitch), -math.Cos(yaw) * cp}
}

// stageRPGProjectilesLocked steps all RPG rockets deterministically and
// detonates them on world/target/expiry hits.
func (r *Room) stageRPGProjectilesLocked() {
	if len(r.rpgProjectiles) == 0 {
		return
	}
	kept := r.rpgProjectiles[:0]
	for _, proj := range r.rpgProjectiles {
		if _, ok := r.engineerCfg.RPG7.VariantByID(proj.Variant); !ok {
			continue
		}
		boxes := r.rpgTargetBoxesLocked(proj)
		hit, alive := engineer.StepProjectile(r.world, proj, boxes, r.dt, r.combatCfg.ProjectileSubstep, r.combatCfg.GravityAcceleration)
		if alive {
			kept = append(kept, proj)
			continue
		}
		r.explodeRPGLocked(proj.OwnerID, proj.Team, proj.Variant, hit.Point)
	}
	r.rpgProjectiles = kept
}

func (r *Room) rpgTargetBoxesLocked(proj *engineer.Projectile) []engineer.TargetBox {
	var boxes []engineer.TargetBox
	for _, other := range r.sortedRealPlayersLocked() {
		if other.ID == proj.OwnerID || other.Dead || other.Team == proj.Team {
			continue
		}
		radius := r.cfg.Move.Radius
		height := r.cfg.Move.Height
		boxes = append(boxes, engineer.TargetBox{
			ID: other.ID, Kind: "player", Team: other.Team,
			Min: mapbake.Vec3{other.Move.Pos[0] - radius, other.Move.Pos[1], other.Move.Pos[2] - radius},
			Max: mapbake.Vec3{other.Move.Pos[0] + radius, other.Move.Pos[1] + height, other.Move.Pos[2] + radius},
		})
	}
	for _, v := range r.sortedVehiclesLocked() {
		if !v.Alive {
			continue
		}
		hw := v.Def.Physics.CollisionHalfWidth
		if hw <= 0 {
			hw = 1.2
		}
		h := v.Def.Physics.CollisionHeight
		if h <= 0 {
			h = 2.2
		}
		boxes = append(boxes, engineer.TargetBox{
			ID: v.ID, Kind: "vehicle", Team: v.Team,
			Min: mapbake.Vec3{v.State.Pos[0] - hw, v.State.Pos[1], v.State.Pos[2] - hw},
			Max: mapbake.Vec3{v.State.Pos[0] + hw, v.State.Pos[1] + h, v.State.Pos[2] + hw},
		})
	}
	return boxes
}

func (r *Room) explodeRPGLocked(ownerID uint32, ownerTeam uint8, variantID string, center mapbake.Vec3) {
	if r.engineerCfg == nil {
		return
	}
	rpg := &r.engineerCfg.RPG7
	v, ok := rpg.VariantByID(variantID)
	if !ok {
		return
	}
	idx := rpg.VariantIndex(variantID)
	// Structures: reuse T21 destruction explosion (material table, closest-point
	// falloff and LOS occlusion), emitting PartDamaged/Destroyed/Collapsed.
	if r.destruction != nil {
		changes := r.destruction.Explosion(center, destruction.ExplosionParams{
			Radius: v.ExplosionRadius,
			Damage: v.StructureDamage,
		}, ownerID, r.tick)
		r.emitDestructionChangesLocked(changes)
	}
	losMult := 0.35
	if r.destruction != nil {
		losMult = r.destruction.ExplosionLOSMultiplier()
	}
	damageFlags := uint32(2) | (uint32(idx) << 8)
	// Enemy players: variant distance falloff + T21 LOS attenuation, armor-first.
	halfH := r.cfg.Move.Height * 0.5
	for _, p := range r.sortedRealPlayersLocked() {
		if p.Dead || p.Downed || p.ID == ownerID || p.Team == ownerTeam {
			continue
		}
		target := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + halfH, p.Move.Pos[2]}
		dist := distance3(center, target)
		factor := v.ExplosionFactor(dist)
		if factor <= 0 {
			continue
		}
		if r.destruction != nil && r.destruction.Occluded(center, target) {
			factor *= losMult
		}
		total := int(math.Round(v.PlayerDamage * factor))
		if total <= 0 {
			continue
		}
		health := int(p.Health)
		armor := int(p.Armor)
		absorbed := total
		if absorbed > armor {
			absorbed = armor
		}
		armor -= absorbed
		remaining := total - absorbed
		health -= remaining
		if health < 0 {
			health = 0
		}
		p.Health = uint8(health)
		p.Armor = uint8(armor)
		if total > 0 {
			r.markHitAnimLocked(p)
		}
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventCombatDamage,
			Tick:     r.tick,
			ActorID:  ownerID,
			TargetID: p.ID,
			Param1:   rpg.NumericID,
			Param2:   damageFlags,
			Value:    float64(total),
			PosX:     target[0],
			PosY:     target[1],
			PosZ:     target[2],
		})
		if health == 0 && !p.Dead && !p.Downed {
			r.enterDownedLocked(p, ownerID, rpg.NumericID, false, float64(total))
		}
	}
	// Enemy vehicles: generic L-Armor/H-Armor damage table interface.
	for _, veh := range r.sortedVehiclesLocked() {
		if !veh.Alive || veh.Team == ownerTeam {
			continue
		}
		hw := veh.Def.Physics.CollisionHalfWidth
		if hw <= 0 {
			hw = 1.2
		}
		h := veh.Def.Physics.CollisionHeight
		if h <= 0 {
			h = 2.2
		}
		target := mapbake.Vec3{veh.State.Pos[0], veh.State.Pos[1] + h*0.5, veh.State.Pos[2]}
		dist := distance3(center, target)
		factor := v.ExplosionFactor(dist)
		if factor <= 0 {
			continue
		}
		if r.destruction != nil && r.destruction.Occluded(center, target) {
			factor *= losMult
		}
		raw := v.VehicleDamage * factor
		if raw <= 0 {
			continue
		}
		_, _ = r.applyVehicleDamageLocked(veh, ownerID, raw, v.AmmoType, "rpg_"+v.ID)
	}
	// T28: RPG explosions damage active spawn beacons (falloff + LOS).
	beaconHalfH := r.medicalCfg.SquadBeaconHeight * 0.5
	if beaconHalfH <= 0 {
		beaconHalfH = 0.75
	}
	beaconIDs := make([]struct {
		id  string
		pos mapbake.Vec3
	}, 0, len(r.beacons)+len(r.squadBeacons))
	for _, b := range r.beacons {
		if !b.Destroyed && b.Health > 0 && b.Team != 0 {
			beaconIDs = append(beaconIDs, struct {
				id  string
				pos mapbake.Vec3
			}{b.ID, mapbake.Vec3{b.Pos[0], b.Pos[1] + beaconHalfH, b.Pos[2]}})
		}
	}
	for _, b := range r.squadBeacons {
		beaconIDs = append(beaconIDs, struct {
			id  string
			pos mapbake.Vec3
		}{b.ID, mapbake.Vec3{b.Pos[0], b.Pos[1] + beaconHalfH, b.Pos[2]}})
	}
	for _, target := range beaconIDs {
		dist := distance3(center, target.pos)
		factor := v.ExplosionFactor(dist)
		if factor <= 0 {
			continue
		}
		if r.destruction != nil && r.destruction.Occluded(center, target.pos) {
			factor *= losMult
		}
		damage := int(math.Round(v.StructureDamage * factor))
		if damage > 0 {
			r.damageBeaconLocked(target.id, damage, ownerID)
		}
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventRPGExploded,
		Tick:    r.tick,
		ActorID: ownerID,
		Text:    variantID,
		Param1:  rpg.NumericID,
		Param2:  uint32(idx),
		Value:   v.ExplosionRadius,
		PosX:    center[0],
		PosY:    center[1],
		PosZ:    center[2],
	})
}

// ToolRejectCounts returns audited engineer tool rejection counters.
func (r *Room) ToolRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.toolRejectCounts))
	for k, v := range r.toolRejectCounts {
		out[k] = v
	}
	return out
}

// ToolRejectLog returns the bounded recent tool rejection audit log.
func (r *Room) ToolRejectLog() []ToolRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]ToolRejectRecord(nil), r.toolRejectLog...)
}

// RPGProjectileAudit returns a snapshot of active RPG projectiles (tests).
func (r *Room) RPGProjectileAudit() []engineer.Projectile {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]engineer.Projectile, 0, len(r.rpgProjectiles))
	for _, p := range r.rpgProjectiles {
		out = append(out, *p)
	}
	return out
}

// RPGVariants exposes configured RPG variants for tests/tools.
func (r *Room) RPGVariants() []engineer.Variant {
	if r.engineerCfg == nil {
		return nil
	}
	return append([]engineer.Variant(nil), r.engineerCfg.RPG7.Variants...)
}

// VehicleDamageTable exposes the configured generic L/H armor damage table.
func (r *Room) VehicleDamageTable() *vehicles.DamageTable {
	return r.vehicleDamage
}
