package room

import (
	"errors"
	"fmt"
	"log"
	"math"
	"sort"
	"strconv"
	"strings"

	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/special"
)

// ErrSpecialRejected wraps every audited special equipment rejection.
var ErrSpecialRejected = errors.New("room: special equipment request rejected")

// SpecialRejectRecord is one audited rejected special equipment command.
type SpecialRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	Action   uint32
	Variant  string
	TargetID uint32
	Reason   string
}

// PlayerGrapple holds authoritative Grappling Hook runtime state.
type PlayerGrapple struct {
	Active        bool
	Anchor        mapbake.Vec3
	PullTime      float64
	Cooldown      float64
	UsesRemaining int
}

type ammoKitEntry struct {
	ID            uint32
	Kind          string
	OwnerID       uint32
	Team          uint8
	Pos           mapbake.Vec3
	Radius        float64
	Charges       int
	MaxCharges    int
	ExpireTick    uint32
	NextPulseTick uint32
	CreatedTick   uint32
}

// SpecialStateForPlayer returns the personalized T25 special equipment state.
func (r *Room) SpecialStateForPlayer(playerID uint32) (protocol.SpecialState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return protocol.SpecialState{}, false
	}
	return r.specialStateLocked(p), true
}

// SpecialRejectCounts returns audited special rejection counters by reason.
func (r *Room) SpecialRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.specialRejectCounts))
	for k, v := range r.specialRejectCounts {
		out[k] = v
	}
	return out
}

// SpecialRejectLog returns the bounded recent special rejection audit log.
func (r *Room) SpecialRejectLog() []SpecialRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]SpecialRejectRecord(nil), r.specialRejectLog...)
}

// AmmoKitView is a read-only snapshot of one active ammo kit for tests/UI.
type AmmoKitView struct {
	ID          uint32
	Kind        string
	OwnerID     uint32
	Team        uint8
	Pos         mapbake.Vec3
	Radius      float64
	Charges     int
	MaxCharges  int
	ExpireTick  uint32
	CreatedTick uint32
}

// AmmoKits returns read-only snapshots of active ammo kits sorted by id.
func (r *Room) AmmoKits() []AmmoKitView {
	r.mu.Lock()
	defer r.mu.Unlock()
	kits := r.sortedAmmoKitsLocked()
	out := make([]AmmoKitView, 0, len(kits))
	for _, k := range kits {
		out = append(out, AmmoKitView{
			ID: k.ID, Kind: k.Kind, OwnerID: k.OwnerID, Team: k.Team, Pos: k.Pos,
			Radius: k.Radius, Charges: k.Charges, MaxCharges: k.MaxCharges,
			ExpireTick: k.ExpireTick, CreatedTick: k.CreatedTick,
		})
	}
	return out
}

func (r *Room) sortedAmmoKitsLocked() []*ammoKitEntry {
	out := append([]*ammoKitEntry(nil), r.ammoKits...)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

func (r *Room) initPlayerSpecialLocked(p *Player) {
	if r.specialCfg == nil || p == nil {
		return
	}
	p.ShieldActive = false
	p.ShieldCooldown = 0
	p.SwingCooldown = 0
	p.SwingTool = r.defaultSwingToolLocked(p)
	p.Grapple = PlayerGrapple{UsesRemaining: r.specialCfg.GrapplingHook.MaxUses}
	p.AmmoKitCooldown = 0
	p.AmmoKitUses = 0
	if kit, ok := r.specialCfg.AmmoKit(p.Loadout.Gadget); ok {
		p.AmmoKitUses = kit.MaxDeployments
	}
	extra := 0
	if r.classReg != nil {
		if def, ok := r.classReg.ClassByID(p.ClassID); ok {
			extra = def.Passives.ExtraGrenade
		}
	}
	p.MaxGrenades = r.specialCfg.DefaultGrenades + extra
	p.Grenades = p.MaxGrenades
	p.MaxExplosives = r.specialCfg.DefaultExplosives
	p.Explosives = p.MaxExplosives
	r.specialDirty[p.ID] = true
	r.initPlayerReconLocked(p)
}

func (r *Room) defaultSwingToolLocked(p *Player) string {
	if r.specialCfg == nil || p == nil {
		return ""
	}
	if p.Loadout.Gadget == "sledge_hammer" {
		if _, ok := r.specialCfg.Tool("sledge_hammer"); ok {
			return "sledge_hammer"
		}
	}
	return ""
}

func (r *Room) specialRejectLocked(p *Player, action uint32, variant string, targetID uint32, reason string) error {
	if r.specialRejectCounts == nil {
		r.specialRejectCounts = make(map[string]uint64)
	}
	r.specialRejectCounts[reason]++
	r.specialRejectLog = append(r.specialRejectLog, SpecialRejectRecord{
		Tick: r.tick, PlayerID: p.ID, Action: action, Variant: variant,
		TargetID: targetID, Reason: reason,
	})
	const maxAudit = 256
	if len(r.specialRejectLog) > maxAudit {
		copy(r.specialRejectLog, r.specialRejectLog[len(r.specialRejectLog)-maxAudit:])
		r.specialRejectLog = r.specialRejectLog[:maxAudit]
	}
	log.Printf("special: rejected player=%d action=%d variant=%q target=%d reason=%s tick=%d",
		p.ID, action, variant, targetID, reason, r.tick)
	r.specialRejected[p.ID] = reason
	r.specialDirty[p.ID] = true
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventSpecialDenied, Tick: r.tick, ActorID: p.ID, TargetID: targetID,
		Text: reason, Param1: action,
	})
	return fmt.Errorf("%w: %s", ErrSpecialRejected, reason)
}

func (r *Room) acceptSpecialLocked(p *Player) {
	delete(r.specialRejected, p.ID)
	r.specialDirty[p.ID] = true
}

func (r *Room) specialStateLocked(p *Player) protocol.SpecialState {
	st := protocol.SpecialState{
		Accepted:        true,
		ClassID:         p.ClassID,
		Gadget:          p.Loadout.Gadget,
		ShieldActive:    p.ShieldActive,
		ShieldCooldown:  math.Max(0, p.ShieldCooldown),
		SwingCooldown:   math.Max(0, p.SwingCooldown),
		SwingTool:       p.SwingTool,
		GrappleActive:   p.Grapple.Active,
		GrappleAnchorX:  p.Grapple.Anchor[0],
		GrappleAnchorY:  p.Grapple.Anchor[1],
		GrappleAnchorZ:  p.Grapple.Anchor[2],
		GrappleCooldown: math.Max(0, p.Grapple.Cooldown),
		GrappleUses:     uint32(maxInt(p.Grapple.UsesRemaining, 0)),
		AmmoKitUses:     uint32(maxInt(p.AmmoKitUses, 0)),
		AmmoKitCooldown: math.Max(0, p.AmmoKitCooldown),
		Grenades:        uint32(maxInt(p.Grenades, 0)),
		MaxGrenades:     uint32(maxInt(p.MaxGrenades, 0)),
		Explosives:      uint32(maxInt(p.Explosives, 0)),
		MaxExplosives:   uint32(maxInt(p.MaxExplosives, 0)),
	}
	if r.specialCfg != nil {
		st.GrappleMaxUses = uint32(maxInt(r.specialCfg.GrapplingHook.MaxUses, 0))
		if kit, ok := r.specialCfg.AmmoKit(p.Loadout.Gadget); ok {
			st.AmmoKitKind = kit.ID
			st.AmmoKitMaxUses = uint32(maxInt(kit.MaxDeployments, 0))
		}
	}
	if w := p.Weapon.ActiveWeapon(r.combatCfg.Registry); w != nil {
		_ = w
	}
	if p.Weapon.Active >= 0 && p.Weapon.Active < len(p.Weapon.Weapons) {
		st.AmmoReserve = uint32(maxInt(p.Weapon.Weapons[p.Weapon.Active].Reserve, 0))
	}
	for _, k := range r.sortedAmmoKitsLocked() {
		remaining := uint32(0)
		if k.ExpireTick > r.tick && r.cfg.TickRate > 0 {
			remaining = uint32(math.Ceil(float64(k.ExpireTick-r.tick) / float64(r.cfg.TickRate) * 1000))
		}
		st.AmmoKits = append(st.AmmoKits, protocol.AmmoKitState{
			ID: k.ID, Kind: k.Kind, OwnerID: k.OwnerID, Team: uint32(k.Team),
			PosX: k.Pos[0], PosY: k.Pos[1], PosZ: k.Pos[2],
			Radius: k.Radius, Charges: uint32(maxInt(k.Charges, 0)),
			MaxCharges: uint32(maxInt(k.MaxCharges, 0)), RemainingMs: remaining,
		})
	}
	if st.AmmoKits == nil {
		st.AmmoKits = []protocol.AmmoKitState{}
	}
	if reason, rejected := r.specialRejected[p.ID]; rejected {
		st.Accepted = false
		st.Reason = reason
	}
	return st
}

func (r *Room) appendSpecialFramesLocked(frames []Outbound, real []*Player) []Outbound {
	if r.specialCfg == nil || len(real) == 0 {
		return frames
	}
	const interval uint32 = 6
	periodic := r.tick%interval == 0
	force := r.specialForceAll
	for _, p := range real {
		if !periodic && !force && !r.specialDirty[p.ID] {
			continue
		}
		frames = append(frames, Outbound{
			PlayerID: p.ID,
			Data:     protocol.EncodeSpecialState(r.specialStateLocked(p)),
			Reliable: true,
		})
		delete(r.specialDirty, p.ID)
	}
	r.specialForceAll = false
	return frames
}

// RequestSpecialCommand adjudicates a reliable T25 special equipment request.
// Illegal equipment/state/cooldown/target requests are audited and rejected
// without disconnecting the client.
func (r *Room) RequestSpecialCommand(playerID uint32, cmd protocol.SpecialCommand) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if r.specialCfg == nil {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "unavailable")
	}
	if err := protocol.ValidateSpecialCommand(cmd); err != nil {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_action")
	}
	if p.Dead || p.Downed {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "dead")
	}
	if p.RidingVehicle != 0 {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "riding")
	}
	switch cmd.Action {
	case protocol.SpecialActionShieldSet:
		return r.handleShieldSetLocked(p, cmd)
	case protocol.SpecialActionMeleeSwing:
		return r.handleMeleeSwingLocked(p, cmd)
	case protocol.SpecialActionGrappleFire:
		return r.handleGrappleFireLocked(p, cmd)
	case protocol.SpecialActionGrappleRelease:
		return r.handleGrappleReleaseLocked(p, cmd)
	case protocol.SpecialActionAmmoKitPlace:
		return r.handleAmmoKitPlaceLocked(p, cmd)
	default:
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_action")
	}
}

func (r *Room) classAllowedSpecialLocked(family string, classID string) bool {
	if r.specialCfg == nil {
		return false
	}
	c := r.specialCfg.Classes
	switch family {
	case "riot_shield":
		return special.ClassAllowed(classID, c.RiotShield)
	case "sledge_hammer":
		return special.ClassAllowed(classID, c.SledgeHammer)
	case "pickaxe":
		return special.ClassAllowed(classID, c.Pickaxe)
	case "grappling_hook":
		return special.ClassAllowed(classID, c.GrapplingHook)
	case "small_ammo_kit":
		return special.ClassAllowed(classID, c.SmallAmmoKit)
	case "heavy_ammo_kit":
		return special.ClassAllowed(classID, c.HeavyAmmoKit)
	}
	return false
}

func (r *Room) handleShieldSetLocked(p *Player, cmd protocol.SpecialCommand) error {
	cfg := &r.specialCfg.RiotShield
	if !r.classAllowedSpecialLocked("riot_shield", p.ClassID) || p.Loadout.Gadget != cfg.GadgetID {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_equipment")
	}
	if p.ShieldActive == cmd.Active {
		r.acceptSpecialLocked(p)
		return nil
	}
	if p.ShieldCooldown > 1e-9 {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "cooldown")
	}
	if cmd.Active && p.Grapple.Active {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "busy")
	}
	p.ShieldActive = cmd.Active
	p.ShieldCooldown = cfg.SwitchCooldownSeconds
	if p.ShieldActive {
		p.Weapon.Reloading = false
		p.Weapon.Switching = false
		p.Weapon.ADS = false
		p.Weapon.ADSProgress = 0
	}
	reason := "deactivated"
	if p.ShieldActive {
		reason = "activated"
	}
	r.acceptSpecialLocked(p)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventShieldState, Tick: r.tick, ActorID: p.ID,
		Text: reason, Param1: boolU32(p.ShieldActive), Value: cfg.SwitchCooldownSeconds,
	})
	return nil
}

func boolU32(v bool) uint32 {
	if v {
		return 1
	}
	return 0
}

func (r *Room) handleMeleeSwingLocked(p *Player, cmd protocol.SpecialCommand) error {
	toolID := strings.ToLower(strings.TrimSpace(cmd.Variant))
	if toolID == "" {
		toolID = r.defaultSwingToolLocked(p)
	}
	tool, ok := r.specialCfg.Tool(toolID)
	if !ok {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_equipment")
	}
	family := tool.ID
	if !r.classAllowedSpecialLocked(family, p.ClassID) || p.Loadout.Gadget != tool.GadgetID {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_equipment")
	}
	if p.ShieldActive {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "shield_active")
	}
	if p.SwingCooldown > 1e-9 {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "cooldown")
	}
	eye := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.combatCfg.EyeHeight, p.Move.Pos[2]}
	dir := combat.AimDirection(p.Move.Yaw, p.Move.Pitch)
	hit, worldHit := r.world.Raycast(eye, dir, tool.Range)
	resultCode := uint32(0)
	var targetParam uint32
	hitPoint := mapbake.Vec3{eye[0] + dir[0]*tool.Range, eye[1] + dir[1]*tool.Range, eye[2] + dir[2]*tool.Range}
	hitDist := tool.Range
	hitText := "miss"

	// Candidate enemy player in front arc/range.
	var victim *Player
	bestDist := math.Inf(1)
	cosHalf := math.Cos(tool.PlayerHalfAngleDeg * math.Pi / 180)
	for _, other := range r.sortedPlayersLocked() {
		if other.placeholder || other.ID == p.ID || other.Team == p.Team || other.Dead || other.Downed {
			continue
		}
		center := mapbake.Vec3{other.Move.Pos[0], other.Move.Pos[1] + r.cfg.Move.Height*0.5, other.Move.Pos[2]}
		dx, dy, dz := center[0]-eye[0], center[1]-eye[1], center[2]-eye[2]
		d := math.Sqrt(dx*dx + dy*dy + dz*dz)
		if d > tool.Range || d < 1e-6 {
			continue
		}
		dot := (dx*dir[0] + dy*dir[1] + dz*dir[2]) / d
		if dot < cosHalf {
			continue
		}
		if worldHit && hit.T < d-0.5 {
			continue // wall blocks the swing
		}
		if d < bestDist {
			bestDist = d
			victim = other
		}
	}
	if victim != nil {
		resultCode = 3
		hitText = "player"
		targetParam = victim.ID
		center := mapbake.Vec3{victim.Move.Pos[0], victim.Move.Pos[1] + r.cfg.Move.Height*0.5, victim.Move.Pos[2]}
		hitPoint = center
		hitDist = bestDist
		scale, blocked := r.shieldDamageScaleLocked(victim, eye)
		total := int(math.Round(tool.PlayerDamage * scale))
		if total < 0 {
			total = 0
		}
		if blocked {
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind: protocol.EventShieldBlocked, Tick: r.tick, ActorID: p.ID, TargetID: victim.ID,
				Text: "front", Param1: tool.NumericID, Value: float64(total),
				PosX: hitPoint[0], PosY: hitPoint[1], PosZ: hitPoint[2],
			})
		}
		health, armor := int(victim.Health), int(victim.Armor)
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
		victim.Health = uint8(health)
		victim.Armor = uint8(armor)
		if total > 0 {
			r.markHitAnimLocked(victim)
		}
		victim.LastCombatTick = r.tick
		p.LastCombatTick = r.tick
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind: protocol.EventCombatDamage, Tick: r.tick, ActorID: p.ID, TargetID: victim.ID,
			Param1: tool.NumericID, Value: float64(total),
			PosX: hitPoint[0], PosY: hitPoint[1], PosZ: hitPoint[2],
		})
		if health == 0 && !victim.Dead && !victim.Downed {
			r.enterDownedLocked(victim, p.ID, tool.NumericID, false, float64(total))
		}
	} else if worldHit {
		hitDist = hit.T
		hitPoint = hit.Point
		switch {
		case hit.Kind == "box" && strings.HasPrefix(hit.BoxID, "placeable/"):
			if id, err := strconv.ParseUint(strings.TrimPrefix(hit.BoxID, "placeable/"), 10, 32); err == nil {
				if e := r.placeableByIDLocked(uint32(id)); e != nil {
					before := len(r.pendingEvents)
					_ = before
					events := r.applyDamageToPlaceableLocked(e, tool.FortDamage, destruction.DamageProjectile, p.ID, "melee")
					if len(events) > 0 {
						resultCode = 2
						hitText = "placeable"
						targetParam = e.ID
					}
				}
			}
		case hit.Kind == "box" && !strings.HasPrefix(hit.BoxID, "rubble/"):
			if r.destruction != nil {
				if part, ok := r.destruction.Part(hit.BoxID); ok && part.Destructible && tool.AllowsPartType(part.PartType) {
					raw := tool.PartDamage * tool.PartTypeMultiplier(part.PartType)
					changes := r.destruction.ApplyDamage(hit.BoxID, raw, destruction.DamageProjectile, p.ID, r.tick)
					if len(changes) > 0 {
						r.emitDestructionChangesLocked(changes)
						resultCode = 1
						hitText = "part"
						targetParam = part.Index
					}
				}
			}
		default:
			resultCode = 4
			hitText = "terrain"
		}
	}
	p.SwingCooldown = tool.SwingCooldownSeconds
	r.acceptSpecialLocked(p)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventMeleeSwing, Tick: r.tick, ActorID: p.ID,
		Text: tool.ID, Param1: resultCode, Param2: targetParam, Value: hitDist,
		PosX: hitPoint[0], PosY: hitPoint[1], PosZ: hitPoint[2],
		DirX: dir[0], DirY: dir[1], DirZ: dir[2],
	})
	if resultCode != 0 {
		damage := tool.PartDamage
		switch resultCode {
		case 2:
			damage = tool.FortDamage
		case 3:
			damage = tool.PlayerDamage
		}
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind: protocol.EventMeleeHit, Tick: r.tick, ActorID: p.ID, TargetID: targetParam,
			Text: hitText, Param1: tool.NumericID, Param2: resultCode, Value: damage,
			PosX: hitPoint[0], PosY: hitPoint[1], PosZ: hitPoint[2],
		})
	}
	return nil
}

func (r *Room) handleGrappleFireLocked(p *Player, cmd protocol.SpecialCommand) error {
	cfg := &r.specialCfg.GrapplingHook
	grappleEquipped := p.Loadout.Gadget == cfg.GadgetID ||
		(p.ClassID == "recon" && r.reconCfg != nil && p.Loadout.Gadget == r.reconCfg.AirDrone.GadgetID)
	if !r.classAllowedSpecialLocked("grappling_hook", p.ClassID) || !grappleEquipped {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_equipment")
	}
	if p.ShieldActive {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "shield_active")
	}
	if p.Grapple.Active {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "busy")
	}
	if p.Grapple.Cooldown > 1e-9 {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "cooldown")
	}
	if p.Grapple.UsesRemaining <= 0 {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "no_uses")
	}
	eye := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.combatCfg.EyeHeight, p.Move.Pos[2]}
	dir := combat.AimDirection(p.Move.Yaw, p.Move.Pitch)
	hit, ok := r.world.Raycast(eye, dir, cfg.MaxDistance)
	if !ok {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "no_target")
	}
	if hit.T < cfg.MinDistance {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "too_close")
	}
	if !cfg.AllowsSurface(hit.Kind) {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_surface")
	}
	p.Grapple.Active = true
	p.Grapple.Anchor = hit.Point
	p.Grapple.PullTime = 0
	p.Grapple.UsesRemaining--
	p.Grapple.Cooldown = cfg.CooldownSeconds
	p.Move.Sprinting = false
	r.acceptSpecialLocked(p)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventGrappleFired, Tick: r.tick, ActorID: p.ID,
		Text: cfg.ID, Param1: 1, Value: hit.T,
		PosX: hit.Point[0], PosY: hit.Point[1], PosZ: hit.Point[2],
		DirX: dir[0], DirY: dir[1], DirZ: dir[2],
	})
	return nil
}

func (r *Room) handleGrappleReleaseLocked(p *Player, cmd protocol.SpecialCommand) error {
	if !p.Grapple.Active {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "not_active")
	}
	r.acceptSpecialLocked(p)
	r.releaseGrappleLocked(p, "released")
	return nil
}

func (r *Room) releaseGrappleLocked(p *Player, reason string) {
	if p == nil || !p.Grapple.Active {
		return
	}
	if r.specialCfg != nil {
		if p.Grapple.Cooldown < r.specialCfg.GrapplingHook.CooldownSeconds {
			p.Grapple.Cooldown = r.specialCfg.GrapplingHook.CooldownSeconds
		}
	}
	p.Grapple.Active = false
	p.Grapple.PullTime = 0
	// Safe landing: stop residual velocity and snap to ground within one step.
	p.Move.Vel = mapbake.Vec3{}
	p.Move.Sprinting = false
	if r.world != nil {
		ground := r.world.HeightAt(p.Move.Pos[0], p.Move.Pos[2])
		if p.Move.Pos[1] >= ground-1e-6 && p.Move.Pos[1]-ground <= r.cfg.Move.MaxStep+1e-6 {
			p.Move.Pos[1] = ground
			p.Move.Grounded = true
		}
	}
	p.history.Record(r.tick, p.Move.Pos)
	r.specialDirty[p.ID] = true
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventGrappleReleased, Tick: r.tick, ActorID: p.ID,
		Text: reason, PosX: p.Move.Pos[0], PosY: p.Move.Pos[1], PosZ: p.Move.Pos[2],
	})
}

func (r *Room) stepGrappleMovementLocked(p *Player) {
	if p == nil || !p.Grapple.Active || r.world == nil || r.specialCfg == nil {
		return
	}
	cfg := &r.specialCfg.GrapplingHook
	p.Move.Yaw = p.currentInput.Yaw
	p.Move.Pitch = p.currentInput.Pitch
	center := mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.cfg.Move.Height*0.5, p.Move.Pos[2]}
	dx, dy, dz := p.Grapple.Anchor[0]-center[0], p.Grapple.Anchor[1]-center[1], p.Grapple.Anchor[2]-center[2]
	dist := math.Sqrt(dx*dx + dy*dy + dz*dz)
	if dist <= cfg.StopDistance {
		r.releaseGrappleLocked(p, "arrived")
		return
	}
	step := cfg.PullSpeed * r.dt
	if step > dist {
		step = dist
	}
	ux, uy, uz := dx/dist, dy/dist, dz/dist
	dxStep, dyStep, dzStep := ux*step, uy*step, uz*step
	playable := r.world.PlayableSize()
	minCoord := -playable/2 + r.cfg.Move.Radius
	maxCoord := playable/2 - r.cfg.Move.Radius
	if minCoord > maxCoord {
		minCoord, maxCoord = 0, 0
	}
	targetX := clamp(p.Move.Pos[0]+dxStep, minCoord, maxCoord)
	targetZ := clamp(p.Move.Pos[2]+dzStep, minCoord, maxCoord)
	delta := mapbake.Vec3{targetX - p.Move.Pos[0], dyStep, targetZ - p.Move.Pos[2]}
	oldPos := p.Move.Pos
	res := r.world.MoveBox(oldPos, r.cfg.Move.Radius, r.cfg.Move.Height, delta, r.cfg.Move.MaxStep)
	p.Move.Pos = res.Position
	moved := distance3(oldPos, res.Position)
	if r.dt > 0 {
		p.Move.Vel = mapbake.Vec3{(res.Position[0] - oldPos[0]) / r.dt, (res.Position[1] - oldPos[1]) / r.dt, (res.Position[2] - oldPos[2]) / r.dt}
	}
	p.Move.Grounded = false
	p.Move.Sprinting = false
	p.Grapple.PullTime += r.dt
	if p.Grapple.PullTime >= cfg.MaxPullSeconds {
		r.releaseGrappleLocked(p, "timeout")
		return
	}
	if moved < step*0.1 && dist > cfg.StopDistance+0.25 {
		r.releaseGrappleLocked(p, "blocked")
		return
	}
	// Reached the anchor after collision.
	center = mapbake.Vec3{p.Move.Pos[0], p.Move.Pos[1] + r.cfg.Move.Height*0.5, p.Move.Pos[2]}
	if distance3(center, p.Grapple.Anchor) <= cfg.StopDistance {
		r.releaseGrappleLocked(p, "arrived")
	}
}

func (r *Room) handleAmmoKitPlaceLocked(p *Player, cmd protocol.SpecialCommand) error {
	kitID := strings.ToLower(strings.TrimSpace(cmd.Variant))
	if kitID == "" {
		kitID = p.Loadout.Gadget
	}
	def, ok := r.specialCfg.AmmoKit(kitID)
	if !ok {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_kind")
	}
	family := def.ID
	if !r.classAllowedSpecialLocked(family, p.ClassID) || p.Loadout.Gadget != def.GadgetID {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "invalid_equipment")
	}
	if p.AmmoKitCooldown > 1e-9 {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "cooldown")
	}
	if p.AmmoKitUses <= 0 {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "no_uses")
	}
	if r.countOwnerAmmoKitsLocked(p.ID, def.ID) >= def.MaxActivePerPlayer {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "limit_reached")
	}
	yaw := p.Move.Yaw
	fx, fz := -math.Sin(yaw), -math.Cos(yaw)
	x := p.Move.Pos[0] + fx*def.PlaceDistance
	z := p.Move.Pos[2] + fz*def.PlaceDistance
	limit := r.world.PlayableSize()/2 - 0.5
	if math.Abs(x) > limit || math.Abs(z) > limit {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "out_of_bounds")
	}
	y := r.world.HeightAt(x, z)
	playerGround := r.world.HeightAt(p.Move.Pos[0], p.Move.Pos[2])
	if math.Abs(y-playerGround) > 0.8 {
		return r.specialRejectLocked(p, cmd.Action, cmd.Variant, cmd.TargetID, "uneven_ground")
	}
	r.nextAmmoKitID++
	interval := uint32(math.Ceil(def.PulseIntervalSeconds * float64(r.cfg.TickRate)))
	if interval < 1 {
		interval = 1
	}
	kit := &ammoKitEntry{
		ID: r.nextAmmoKitID, Kind: def.ID, OwnerID: p.ID, Team: p.Team,
		Pos: mapbake.Vec3{x, y, z}, Radius: def.Radius,
		Charges: def.MaxCharges, MaxCharges: def.MaxCharges,
		ExpireTick:    r.tick + uint32(math.Ceil(def.DurationSeconds*float64(r.cfg.TickRate))),
		NextPulseTick: r.tick + 1, CreatedTick: r.tick,
	}
	r.ammoKits = append(r.ammoKits, kit)
	p.AmmoKitUses--
	p.AmmoKitCooldown = def.CooldownSeconds
	r.acceptSpecialLocked(p)
	r.specialForceAll = true
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventAmmoKitPlaced, Tick: r.tick, ActorID: p.ID, TargetID: kit.ID,
		Text: kit.Kind, Param1: uint32(kit.Charges), Param2: uint32(kit.Team), Value: kit.Radius,
		PosX: kit.Pos[0], PosY: kit.Pos[1], PosZ: kit.Pos[2],
	})
	return nil
}

func (r *Room) countOwnerAmmoKitsLocked(ownerID uint32, kind string) int {
	n := 0
	for _, k := range r.ammoKits {
		if k.OwnerID == ownerID && k.Kind == kind {
			n++
		}
	}
	return n
}

func (r *Room) stageSpecialLocked() {
	if r.specialCfg == nil {
		return
	}
	for _, p := range r.sortedPlayersLocked() {
		if p.placeholder {
			continue
		}
		if p.ShieldCooldown > 0 {
			p.ShieldCooldown = math.Max(0, p.ShieldCooldown-r.dt)
		}
		if p.SwingCooldown > 0 {
			p.SwingCooldown = math.Max(0, p.SwingCooldown-r.dt)
		}
		if p.Grapple.Cooldown > 0 {
			p.Grapple.Cooldown = math.Max(0, p.Grapple.Cooldown-r.dt)
		}
		if p.AmmoKitCooldown > 0 {
			p.AmmoKitCooldown = math.Max(0, p.AmmoKitCooldown-r.dt)
		}
		if p.ShieldActive && (p.Dead || p.Downed || p.RidingVehicle != 0) {
			p.ShieldActive = false
			r.specialDirty[p.ID] = true
		}
		if p.Grapple.Active && (p.Dead || p.Downed || p.RidingVehicle != 0) {
			r.releaseGrappleLocked(p, "forced")
		}
	}
	kits := r.sortedAmmoKitsLocked()
	for _, kit := range kits {
		if r.tick >= kit.ExpireTick {
			r.removeAmmoKitLocked(kit, "expired")
			continue
		}
		if kit.Charges <= 0 {
			r.removeAmmoKitLocked(kit, "exhausted")
			continue
		}
		if r.tick < kit.NextPulseTick {
			continue
		}
		def, ok := r.specialCfg.AmmoKit(kit.Kind)
		if !ok {
			r.removeAmmoKitLocked(kit, "invalid")
			continue
		}
		interval := uint32(math.Ceil(def.PulseIntervalSeconds * float64(r.cfg.TickRate)))
		if interval < 1 {
			interval = 1
		}
		kit.NextPulseTick = r.tick + interval
		resupplied := false
		for _, recipient := range r.sortedPlayersLocked() {
			if recipient.placeholder || recipient.Team != kit.Team || recipient.Dead || recipient.Downed {
				continue
			}
			center := mapbake.Vec3{recipient.Move.Pos[0], recipient.Move.Pos[1] + r.cfg.Move.Height*0.5, recipient.Move.Pos[2]}
			if distance3(center, kit.Pos) > def.Radius+1e-9 {
				continue
			}
			ammoAdded, grenadesAdded, explosivesAdded, bandagesAdded := r.resupplyPlayerLocked(recipient, def)
			if ammoAdded == 0 && grenadesAdded == 0 && explosivesAdded == 0 && bandagesAdded == 0 {
				continue
			}
			resupplied = true
			r.specialDirty[recipient.ID] = true
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind: protocol.EventAmmoKitResupplied, Tick: r.tick, ActorID: kit.OwnerID, TargetID: recipient.ID,
				Text: kit.Kind, Param1: uint32(ammoAdded), Param2: uint32(grenadesAdded),
				Value: float64(explosivesAdded),
				PosX:  kit.Pos[0], PosY: kit.Pos[1], PosZ: kit.Pos[2],
			})
		}
		if resupplied {
			kit.Charges--
			if kit.Charges <= 0 {
				r.removeAmmoKitLocked(kit, "exhausted")
			}
		}
	}
}

func (r *Room) resupplyPlayerLocked(recipient *Player, def *special.AmmoKitConfig) (ammoAdded, grenadesAdded, explosivesAdded, bandagesAdded int) {
	if r.combatCfg.Registry != nil {
		for i := range recipient.Weapon.Weapons {
			inst := &recipient.Weapon.Weapons[i]
			if inst.Reserve < 0 {
				inst.Reserve = 0
			}
			maxReserve := 0
			if inst.Effective != nil && inst.Effective.ReserveAmmo > 0 {
				maxReserve = inst.Effective.ReserveAmmo
			} else if w, ok := r.combatCfg.Registry.WeaponByID(inst.ID); ok && w.ReserveAmmo > 0 {
				maxReserve = w.ReserveAmmo
			}
			if maxReserve <= 0 || inst.Reserve >= maxReserve {
				continue
			}
			add := int(math.Round(float64(maxReserve) * def.AmmoFraction))
			if add < 1 {
				add = 1
			}
			if inst.Reserve+add > maxReserve {
				add = maxReserve - inst.Reserve
			}
			inst.Reserve += add
			ammoAdded += add
		}
	}
	if def.ThrowablesAmount > 0 && recipient.Grenades < recipient.MaxGrenades {
		add := def.ThrowablesAmount
		if recipient.Grenades+add > recipient.MaxGrenades {
			add = recipient.MaxGrenades - recipient.Grenades
		}
		recipient.Grenades += add
		grenadesAdded = add
	}
	if def.ExplosivesAmount > 0 && recipient.Explosives < recipient.MaxExplosives {
		add := def.ExplosivesAmount
		if recipient.Explosives+add > recipient.MaxExplosives {
			add = recipient.MaxExplosives - recipient.Explosives
		}
		recipient.Explosives += add
		explosivesAdded = add
	}
	if def.BandagesAmount > 0 && recipient.Bandages < recipient.MaxBandages {
		add := def.BandagesAmount
		if recipient.Bandages+add > recipient.MaxBandages {
			add = recipient.MaxBandages - recipient.Bandages
		}
		recipient.Bandages += add
		bandagesAdded = add
	}
	if def.ExplosivesAmount > 0 && r.engineerCfg != nil && recipient.Tool.ToolID == r.engineerCfg.RPG7.ID {
		for _, variant := range r.engineerCfg.RPG7.Variants {
			cur := recipient.Tool.Reserve[variant.ID]
			if cur >= variant.ReserveAmmo {
				continue
			}
			add := def.ExplosivesAmount
			if cur+add > variant.ReserveAmmo {
				add = variant.ReserveAmmo - cur
			}
			recipient.Tool.Reserve[variant.ID] = cur + add
		}
		r.toolDirty[recipient.ID] = true
	}
	return ammoAdded, grenadesAdded, explosivesAdded, bandagesAdded
}

func (r *Room) removeAmmoKitLocked(kit *ammoKitEntry, reason string) {
	if kit == nil {
		return
	}
	for i, k := range r.ammoKits {
		if k == kit {
			r.ammoKits = append(r.ammoKits[:i], r.ammoKits[i+1:]...)
			break
		}
	}
	r.specialForceAll = true
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind: protocol.EventAmmoKitRemoved, Tick: r.tick, ActorID: kit.OwnerID, TargetID: kit.ID,
		Text: reason, PosX: kit.Pos[0], PosY: kit.Pos[1], PosZ: kit.Pos[2],
	})
}

// clearOwnerAmmoKitsLocked removes all active ammo kits owned by ownerID.
func (r *Room) clearOwnerAmmoKitsLocked(ownerID uint32, reason string) {
	kits := r.sortedAmmoKitsLocked()
	for _, kit := range kits {
		if kit.OwnerID == ownerID {
			r.removeAmmoKitLocked(kit, reason)
		}
	}
}

// cleanupSpecialOnDownedLocked deactivates shield/grapple and clears kits
// when a player is downed or killed.
func (r *Room) cleanupSpecialOnDownedLocked(p *Player) {
	if p == nil {
		return
	}
	r.removeDronesOwnedByLocked(p.ID, "owner_death")
	if r.specialCfg == nil {
		return
	}
	if p.ShieldActive {
		p.ShieldActive = false
		r.specialDirty[p.ID] = true
	}
	if p.Grapple.Active {
		r.releaseGrappleLocked(p, "downed")
	}
	r.clearOwnerAmmoKitsLocked(p.ID, "owner_death")
}

func (r *Room) cleanupSpecialOnLeaveLocked(p *Player) {
	if p == nil {
		return
	}
	r.removeDronesOwnedByLocked(p.ID, "disconnect")
	if r.specialCfg == nil {
		return
	}
	p.ShieldActive = false
	p.Grapple.Active = false
	p.Grapple.PullTime = 0
	r.clearOwnerAmmoKitsLocked(p.ID, "disconnect")
}

// ResetSpecialEquipment restores all T25 special runtime state and clears
// active ammo kits (used by match reset / tests).
func (r *Room) ResetSpecialEquipment() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.resetSpecialEquipmentLocked()
}

func (r *Room) resetSpecialEquipmentLocked() {
	for _, kit := range r.sortedAmmoKitsLocked() {
		r.removeAmmoKitLocked(kit, "reset")
	}
	r.ammoKits = nil
	r.nextAmmoKitID = 0
	r.resetReconLocked()
	for _, p := range r.sortedPlayersLocked() {
		if p.placeholder {
			continue
		}
		r.initPlayerSpecialLocked(p)
	}
	r.specialForceAll = true
}

func (r *Room) shieldDamageScaleLocked(victim *Player, sourcePos mapbake.Vec3) (float64, bool) {
	if r.specialCfg == nil || victim == nil || !victim.ShieldActive {
		return 1, false
	}
	cfg := &r.specialCfg.RiotShield
	dx := sourcePos[0] - victim.Move.Pos[0]
	dz := sourcePos[2] - victim.Move.Pos[2]
	h := math.Hypot(dx, dz)
	if h < 1e-6 {
		return 1, false
	}
	fx := -math.Sin(victim.Move.Yaw)
	fz := -math.Cos(victim.Move.Yaw)
	dot := (dx*fx + dz*fz) / h
	if dot+1e-9 >= math.Cos(cfg.FrontHalfAngleDeg*math.Pi/180) {
		return 1 - cfg.FrontDamageReduction, true
	}
	return 1, false
}

// specialDigestLocked writes T25 special state into Room.Digest.
func (r *Room) specialDigestLocked(h interface {
	Write([]byte) (int, error)
}, writeU32 func(uint32), writeF64 func(float64)) {
	writeU32(uint32(len(r.ammoKits)))
	for _, kit := range r.sortedAmmoKitsLocked() {
		writeU32(kit.ID)
		h.Write([]byte(kit.Kind))
		h.Write([]byte{0})
		writeU32(kit.OwnerID)
		h.Write([]byte{kit.Team})
		for k := 0; k < 3; k++ {
			writeF64(kit.Pos[k])
		}
		writeF64(kit.Radius)
		writeU32(uint32(kit.Charges))
		writeU32(uint32(kit.MaxCharges))
		writeU32(kit.ExpireTick)
		writeU32(kit.NextPulseTick)
		writeU32(kit.CreatedTick)
	}
	for _, p := range r.sortedPlayersLocked() {
		if p.placeholder {
			continue
		}
		writeU32(p.ID)
		if p.ShieldActive {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		writeF64(p.ShieldCooldown)
		writeF64(p.SwingCooldown)
		h.Write([]byte(p.SwingTool))
		h.Write([]byte{0})
		if p.Grapple.Active {
			h.Write([]byte{1})
		} else {
			h.Write([]byte{0})
		}
		for k := 0; k < 3; k++ {
			writeF64(p.Grapple.Anchor[k])
		}
		writeF64(p.Grapple.PullTime)
		writeF64(p.Grapple.Cooldown)
		writeU32(uint32(p.Grapple.UsesRemaining))
		writeF64(p.AmmoKitCooldown)
		writeU32(uint32(p.AmmoKitUses))
		writeU32(uint32(p.Grenades))
		writeU32(uint32(p.MaxGrenades))
		writeU32(uint32(p.Explosives))
		writeU32(uint32(p.MaxExplosives))
	}
	writeU32(r.nextAmmoKitID)
}
