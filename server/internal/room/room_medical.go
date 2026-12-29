package room

import (
	"errors"
	"log"
	"math"
	"sort"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/rules"
	"github.com/devcxl/battlebit/server/internal/squad"
)

// Medical rejection reasons (stable audit/protocol strings).
const (
	MedReasonDead            = "dead"
	MedReasonDowned          = "downed"
	MedReasonNotDowned       = "not_downed"
	MedReasonBusy            = "busy"
	MedReasonCooldown        = "cooldown"
	MedReasonNoBandages      = "no_bandages"
	MedReasonFullHealth      = "full_health"
	MedReasonInvalidAction   = "invalid_action"
	MedReasonInvalidTarget   = "invalid_target"
	MedReasonTargetDead      = "target_dead"
	MedReasonTargetNotDowned = "target_not_downed"
	MedReasonOutOfRange      = "out_of_range"
	MedReasonNoTarget        = "no_target"
	MedReasonTargetOccupied  = "target_occupied"
	MedReasonNotMedic        = "not_medic"
	MedReasonKitLimit        = "kit_limit"
	MedReasonMatchFinished   = "match_finished"
)

// MedicalError is returned when a medical request is rejected (audited).
type MedicalError struct {
	Reason string
}

func (e *MedicalError) Error() string {
	return "room: medical action rejected: " + e.Reason
}

var errUnknownMedical = errors.New("room: unknown medical action")

func (r *Room) setMedicalPassivesLocked(p *Player) {
	p.BandageUseSpeedMultiplier = 1
	p.ReviveSpeedMultiplier = 1
	def, ok := r.classReg.ClassByID(p.ClassID)
	if !ok || def == nil {
		return
	}
	if def.Passives.BandageUseSpeedMultiplier > 0 {
		p.BandageUseSpeedMultiplier = def.Passives.BandageUseSpeedMultiplier
	}
	if def.Passives.ReviveSpeedMultiplier > 0 {
		p.ReviveSpeedMultiplier = def.Passives.ReviveSpeedMultiplier
	}
}

func passiveOrOne(v float64) float64 {
	if v <= 0 {
		return 1
	}
	return v
}

func (r *Room) isMedicKitClassLocked(p *Player) bool {
	if p == nil {
		return false
	}
	def, ok := r.classReg.ClassByID(p.ClassID)
	if ok && def != nil {
		if def.Kit == "medic_kit" || def.ID == "medic" {
			return true
		}
	}
	return p.Loadout.Gadget == "medic_kit"
}

func (r *Room) recordMedicalRejectLocked(playerID uint32, action, targetID uint32, reason string) error {
	if r.medicalRejectCounts == nil {
		r.medicalRejectCounts = make(map[string]uint64)
	}
	r.medicalRejectCounts[reason]++
	r.medicalRejectLog = append(r.medicalRejectLog, MedicalRejectRecord{
		Tick:     r.tick,
		PlayerID: playerID,
		Action:   action,
		TargetID: targetID,
		Reason:   reason,
	})
	const maxAudit = 256
	if len(r.medicalRejectLog) > maxAudit {
		copy(r.medicalRejectLog, r.medicalRejectLog[len(r.medicalRejectLog)-maxAudit:])
		r.medicalRejectLog = r.medicalRejectLog[:maxAudit]
	}
	log.Printf("medical: rejected player=%d action=%d target=%d reason=%s tick=%d", playerID, action, targetID, reason, r.tick)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventMedicalDenied,
		Tick:     r.tick,
		ActorID:  playerID,
		TargetID: targetID,
		Text:     reason,
		Param1:   action,
	})
	r.markMedicalDirtyLocked(playerID)
	return &MedicalError{Reason: reason}
}

func (r *Room) markMedicalDirtyLocked(playerID uint32) {
	if r.medicalDirty == nil {
		r.medicalDirty = make(map[uint32]bool)
	}
	r.medicalDirty[playerID] = true
}

func (r *Room) markMedicalForceAllLocked() {
	r.medicalForceAll = true
}

func (r *Room) cancelMedActionLocked(p *Player) {
	if p == nil {
		return
	}
	p.medAction = 0
	p.medActionTarget = 0
	p.medActionElapsed = 0
	p.medActionDuration = 0
}

// clearDragLinksLocked removes any drag relationship involving p (release
// events emitted for both sides).
func (r *Room) clearDragLinksLocked(p *Player, reason string) {
	if p == nil {
		return
	}
	if p.dragging != 0 {
		target := r.players[p.dragging]
		targetID := p.dragging
		p.dragging = 0
		if target != nil && target.draggedBy == p.ID {
			target.draggedBy = 0
			r.markMedicalDirtyLocked(target.ID)
		}
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventDragChanged,
			Tick:     r.tick,
			ActorID:  p.ID,
			TargetID: targetID,
			Text:     reason,
			Param1:   0,
		})
	}
	if p.draggedBy != 0 {
		dragger := r.players[p.draggedBy]
		draggerID := p.draggedBy
		p.draggedBy = 0
		if dragger != nil && dragger.dragging == p.ID {
			dragger.dragging = 0
			r.markMedicalDirtyLocked(dragger.ID)
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:     protocol.EventDragChanged,
				Tick:     r.tick,
				ActorID:  dragger.ID,
				TargetID: p.ID,
				Text:     reason,
				Param1:   0,
			})
		}
		_ = draggerID
	}
	r.markMedicalDirtyLocked(p.ID)
}

func (r *Room) cancelActionsTargetingLocked(targetID uint32) {
	for _, other := range r.sortedRealPlayersLocked() {
		if other.medAction == protocol.MedicalActionReviving && other.medActionTarget == targetID {
			r.cancelMedActionLocked(other)
			r.markMedicalDirtyLocked(other.ID)
		}
	}
}

// enterDownedLocked transitions a player at HP 0 into the downed/bleeding
// state (not final death; no ticket loss until bleed-out/give-up).
func (r *Room) enterDownedLocked(p *Player, attackerID, weaponNumeric uint32, headshot bool, damage float64) {
	if p == nil || p.Dead || p.Downed {
		return
	}
	p.Downed = true
	p.Health = 0
	r.resetAnimLocked(p)
	p.BleedEndTick = r.tick + medical.Ticks(r.medicalCfg.BleedDurationSeconds, r.cfg.TickRate)
	p.DownedBy = attackerID
	p.DownedWeapon = weaponNumeric
	p.DownedHeadshot = headshot
	p.DownedAtTick = r.tick
	p.Weapon.Reloading = false
	p.Weapon.Switching = false
	p.Weapon.ADS = false
	p.Weapon.FireTimer = 0
	p.Weapon.ADSProgress = 0
	p.medicKitActive = false
	p.medicKitRemain = 0
	p.pendingHeal = 0
	r.dismountOnDeathLocked(p)
	r.clearOwnerC4Locked(p.ID, "owner_death")
	r.cleanupSpecialOnDownedLocked(p)
	r.cancelMedActionLocked(p)
	if p.dragging != 0 {
		r.clearDragLinksLocked(p, "dragger_downed")
	}
	if p.draggedBy != 0 {
		r.clearDragLinksLocked(p, "target_downed")
	}
	r.totalKills++
	r.recordKillLocked(attackerID)
	param2 := uint32(0)
	if headshot {
		param2 = 1
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventPlayerDowned,
		Tick:     r.tick,
		ActorID:  attackerID,
		TargetID: p.ID,
		Param1:   weaponNumeric,
		Param2:   param2,
		Value:    damage,
	})
	r.markMedicalDirtyLocked(p.ID)
	r.markMedicalForceAllLocked()
}

// finalizeDeathLocked transitions a downed (or debug-killed) player to final
// death. The rules stage detects Dead && !DeathProcessed and deducts 1 ticket.
func (r *Room) finalizeDeathLocked(p *Player, reason string) {
	if p == nil || p.Dead {
		return
	}
	downedBy := p.DownedBy
	weapon := p.DownedWeapon
	headshot := p.DownedHeadshot
	p.Dead = true
	p.Downed = false
	p.Health = 0
	r.resetAnimLocked(p)
	p.BleedEndTick = 0
	if r.rules != nil && r.rules.Status() == rules.StatusRunning {
		// Start the respawn cooldown immediately on final death so a GiveUp
		// followed by a same-tick RespawnRequest cannot bypass the delay.
		p.RespawnReadyTick = r.tick + r.rules.RespawnDelayTicks()
	}
	p.medicKitActive = false
	p.medicKitRemain = 0
	p.pendingHeal = 0
	r.dismountOnDeathLocked(p)
	r.clearOwnerC4Locked(p.ID, "owner_death")
	r.cleanupSpecialOnDownedLocked(p)
	r.cancelMedActionLocked(p)
	r.clearDragLinksLocked(p, "death")
	r.cancelActionsTargetingLocked(p.ID)
	param2 := uint32(0)
	if headshot {
		param2 = 1
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventPlayerDied,
		Tick:     r.tick,
		ActorID:  downedBy,
		TargetID: p.ID,
		Text:     reason,
		Param1:   weapon,
		Param2:   param2,
	})
	r.markMedicalDirtyLocked(p.ID)
	r.markMedicalForceAllLocked()
}

// resetMedicalOnRespawnLocked clears all per-life medical state and removes
// placed healing packs owned by the player (respawn cleanup).
func (r *Room) resetMedicalOnRespawnLocked(p *Player) {
	p.Downed = false
	p.BleedEndTick = 0
	p.DownedBy = 0
	p.DownedWeapon = 0
	p.DownedHeadshot = false
	p.DownedAtTick = 0
	p.pendingHeal = 0
	p.bandageCooldown = 0
	p.medicKitActive = false
	p.medicKitRemain = 0
	p.medicKitCooldown = 0
	p.medicKitPlaceCooldown = 0
	p.medicKitHealAccum = 0
	r.cancelMedActionLocked(p)
	r.clearDragLinksLocked(p, "respawn")
	r.cancelActionsTargetingLocked(p.ID)
	r.removeKitsOwnedByLocked(p.ID, "respawn")
	r.markMedicalDirtyLocked(p.ID)
	r.markMedicalForceAllLocked()
}

// cleanupMedicalOnLeaveLocked removes a departing player from all medical
// links, targets/actions and placed kits so no residual state leaks.
func (r *Room) cleanupMedicalOnLeaveLocked(p *Player) {
	if p == nil {
		return
	}
	r.clearDragLinksLocked(p, "left")
	r.cancelActionsTargetingLocked(p.ID)
	r.removeKitsOwnedByLocked(p.ID, "owner_left")
}

func (r *Room) removeKitsOwnedByLocked(ownerID uint32, reason string) {
	if len(r.placedKits) == 0 {
		return
	}
	kept := r.placedKits[:0]
	removed := false
	for _, kit := range r.placedKits {
		if kit.OwnerID == ownerID {
			removed = true
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:     protocol.EventMedicKitRemoved,
				Tick:     r.tick,
				ActorID:  ownerID,
				TargetID: kit.ID,
				Text:     reason,
			})
			continue
		}
		kept = append(kept, kit)
	}
	if removed {
		r.placedKits = kept
		r.markMedicalForceAllLocked()
	}
}

func (r *Room) removeKitByIDLocked(kitID uint32, actorID uint32, reason string) {
	for i, kit := range r.placedKits {
		if kit.ID == kitID {
			r.placedKits = append(r.placedKits[:i], r.placedKits[i+1:]...)
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:     protocol.EventMedicKitRemoved,
				Tick:     r.tick,
				ActorID:  actorID,
				TargetID: kit.ID,
				Text:     reason,
			})
			r.markMedicalForceAllLocked()
			return
		}
	}
}

func (r *Room) startDragLocked(dragger, target *Player) {
	dragger.dragging = target.ID
	target.draggedBy = dragger.ID
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventDragChanged,
		Tick:     r.tick,
		ActorID:  dragger.ID,
		TargetID: target.ID,
		Text:     "start",
		Param1:   1,
	})
	r.markMedicalDirtyLocked(dragger.ID)
	r.markMedicalDirtyLocked(target.ID)
}

func (r *Room) releaseDragLocked(dragger *Player, reason string) {
	if dragger == nil || dragger.dragging == 0 {
		return
	}
	target := r.players[dragger.dragging]
	targetID := dragger.dragging
	dragger.dragging = 0
	if target != nil && target.draggedBy == dragger.ID {
		target.draggedBy = 0
		r.markMedicalDirtyLocked(target.ID)
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventDragChanged,
		Tick:     r.tick,
		ActorID:  dragger.ID,
		TargetID: targetID,
		Text:     reason,
		Param1:   0,
	})
	r.markMedicalDirtyLocked(dragger.ID)
}

func dist2D(a, b mapbake.Vec3) float64 {
	dx := a[0] - b[0]
	dz := a[2] - b[2]
	return math.Hypot(dx, dz)
}

func (r *Room) validateDragsLocked() {
	for _, p := range r.sortedRealPlayersLocked() {
		if p.dragging == 0 {
			continue
		}
		target := r.players[p.dragging]
		switch {
		case p.Dead || p.Downed:
			r.releaseDragLocked(p, "dragger_unavailable")
		case target == nil || target.placeholder || target.Dead || !target.Downed || target.Team != p.Team:
			r.releaseDragLocked(p, "target_invalid")
		case dist2D(p.Move.Pos, target.Move.Pos) > r.medicalCfg.DragBreakDistance+1e-9:
			r.releaseDragLocked(p, "out_of_range")
		}
	}
}

func (r *Room) syncDraggedTargetsLocked() {
	for _, p := range r.sortedRealPlayersLocked() {
		if p.dragging == 0 {
			continue
		}
		target := r.players[p.dragging]
		if target == nil || !target.Downed || target.Dead {
			continue
		}
		target.Move.Pos = p.Move.Pos
		target.Move.Vel = p.Move.Vel
		target.Move.Yaw = p.Move.Yaw
		target.Move.Pitch = p.Move.Pitch
		target.Move.Grounded = p.Move.Grounded
	}
}

// stageMedicalLocked runs in the capture_rules stage before rules death
// detection: cooldowns, actions/revive progress, bleed-out, medic kit healing
// and placed pack expiry/healing.
func (r *Room) stageMedicalLocked() {
	dt := r.dt
	players := r.sortedRealPlayersLocked()

	// Timers.
	for _, p := range players {
		if p.bandageCooldown > 0 {
			p.bandageCooldown -= dt
			if p.bandageCooldown < 0 {
				p.bandageCooldown = 0
			}
		}
		if p.medicKitCooldown > 0 {
			p.medicKitCooldown -= dt
			if p.medicKitCooldown < 0 {
				p.medicKitCooldown = 0
			}
		}
		if p.medicKitPlaceCooldown > 0 {
			p.medicKitPlaceCooldown -= dt
			if p.medicKitPlaceCooldown < 0 {
				p.medicKitPlaceCooldown = 0
			}
		}
		if p.medicKitActive {
			if p.Dead || p.Downed {
				p.medicKitActive = false
				p.medicKitRemain = 0
				p.medicKitHealAccum = 0
				r.markMedicalDirtyLocked(p.ID)
			} else {
				p.medicKitRemain -= dt
				if p.medicKitRemain < 0 {
					p.medicKitRemain = 0
				}
			}
		}
	}

	r.validateDragsLocked()

	// Actions: self bandage + revive progress.
	for _, p := range players {
		if p.Dead {
			if p.medAction != 0 {
				r.cancelMedActionLocked(p)
			}
			continue
		}
		switch p.medAction {
		case protocol.MedicalActionHealing:
			if p.Downed {
				r.cancelMedActionLocked(p)
				r.markMedicalDirtyLocked(p.ID)
				continue
			}
			p.medActionElapsed += dt
			if p.medActionElapsed >= p.medActionDuration-1e-9 {
				r.completeBandageSelfLocked(p)
			}
		case protocol.MedicalActionReviving:
			target := r.players[p.medActionTarget]
			valid := target != nil && !target.placeholder && !target.Dead && target.Downed &&
				target.Team == p.Team && !p.Downed && p.Bandages > 0 &&
				dist2D(p.Move.Pos, target.Move.Pos) <= r.medicalCfg.ReviveRange+1e-9
			if !valid {
				r.cancelMedActionLocked(p)
				r.markMedicalDirtyLocked(p.ID)
				continue
			}
			p.medActionElapsed += dt
			if p.medActionElapsed >= p.medActionDuration-1e-9 {
				r.completeReviveLocked(p, target)
			}
		}
	}

	// Bleed-out after revive processing (a revive completing this tick saves
	// the target before its bleed timer expires).
	for _, p := range players {
		if p.Downed && !p.Dead && r.tick >= p.BleedEndTick {
			r.finalizeDeathLocked(p, "bled_out")
		}
	}

	// Sustained Medic Kit healing. Deactivate after the final healing tick so
	// a configured duration N*dt heals for exactly N ticks.
	for _, p := range players {
		if !p.medicKitActive || p.Dead || p.Downed {
			continue
		}
		heal := r.medicalCfg.MedicKitHealPerSecond * dt
		for _, target := range players {
			if target.Team != p.Team || target.Dead || target.Downed {
				continue
			}
			if dist2D(p.Move.Pos, target.Move.Pos) > r.medicalCfg.MedicKitRange+1e-9 {
				continue
			}
			r.accumulateHealLocked(target, heal, p.ID, 1)
		}
		if p.medicKitRemain <= 1e-9 {
			p.medicKitActive = false
			p.medicKitRemain = 0
			p.medicKitHealAccum = 0
			r.markMedicalDirtyLocked(p.ID)
		}
	}

	// Placed Medic Kit healing + expiry.
	if len(r.placedKits) > 0 {
		kept := r.placedKits[:0]
		for _, kit := range r.placedKits {
			if r.tick >= kit.ExpireTick {
				r.pendingEvents = append(r.pendingEvents, protocol.Event{
					Kind:     protocol.EventMedicKitRemoved,
					Tick:     r.tick,
					ActorID:  kit.OwnerID,
					TargetID: kit.ID,
					Text:     "expired",
				})
				r.markMedicalForceAllLocked()
				continue
			}
			heal := kit.HealPerSec * dt
			for _, target := range players {
				if target.Team != kit.Team || target.Dead || target.Downed {
					continue
				}
				if dist2D(kit.Pos, target.Move.Pos) > kit.Radius+1e-9 {
					continue
				}
				r.accumulateHealLocked(target, heal, kit.OwnerID, 2)
			}
			kept = append(kept, kit)
		}
		r.placedKits = kept
	}

	// Flush accumulated fractional healing in deterministic player order.
	for _, p := range players {
		if p.pendingHeal <= 0 {
			continue
		}
		if p.Dead || p.Downed || p.Health >= p.MaxHealth {
			p.pendingHeal = 0
			continue
		}
		add := int(math.Floor(p.pendingHeal + 1e-9))
		if add <= 0 {
			continue
		}
		space := int(p.MaxHealth) - int(p.Health)
		if add > space {
			add = space
		}
		if add <= 0 {
			p.pendingHeal = 0
			continue
		}
		p.Health += uint8(add)
		p.pendingHeal -= float64(add)
		if p.Health >= p.MaxHealth {
			p.pendingHeal = 0
		}
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventMedicalHeal,
			Tick:     r.tick,
			ActorID:  p.pendingHealSource,
			TargetID: p.ID,
			Param1:   p.pendingHealKind,
			Value:    float64(add),
		})
		r.markMedicalDirtyLocked(p.ID)
	}
}

func (r *Room) accumulateHealLocked(target *Player, amount float64, sourceID uint32, kind uint32) {
	if target == nil || target.Dead || target.Downed || amount <= 0 {
		return
	}
	if target.Health >= target.MaxHealth {
		target.pendingHeal = 0
		return
	}
	target.pendingHeal += amount
	target.pendingHealSource = sourceID
	target.pendingHealKind = kind
}

func (r *Room) completeBandageSelfLocked(p *Player) {
	if p == nil || p.Dead || p.Downed {
		r.cancelMedActionLocked(p)
		return
	}
	if p.Bandages <= 0 {
		r.cancelMedActionLocked(p)
		r.markMedicalDirtyLocked(p.ID)
		return
	}
	p.Bandages--
	old := p.Health
	space := int(p.MaxHealth) - int(p.Health)
	heal := int(r.medicalCfg.BandageSelfHeal)
	if heal > space {
		heal = space
	}
	if heal < 0 {
		heal = 0
	}
	p.Health = uint8(int(p.Health) + heal)
	p.bandageCooldown = r.medicalCfg.BandageCooldownSeconds
	r.cancelMedActionLocked(p)
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventBandageUsed,
		Tick:     r.tick,
		ActorID:  p.ID,
		TargetID: p.ID,
		Param1:   uint32(p.Bandages),
		Value:    float64(heal),
	})
	_ = old
	r.markMedicalDirtyLocked(p.ID)
}

func (r *Room) completeReviveLocked(reviver, target *Player) {
	if reviver == nil || target == nil {
		return
	}
	// Re-check all invariants to prevent duplicate/exploit revives.
	if reviver.Dead || reviver.Downed || target.Dead || !target.Downed ||
		reviver.Team != target.Team || reviver.Bandages <= 0 ||
		dist2D(reviver.Move.Pos, target.Move.Pos) > r.medicalCfg.ReviveRange+1e-9 {
		r.cancelMedActionLocked(reviver)
		r.markMedicalDirtyLocked(reviver.ID)
		return
	}
	reviver.Bandages--
	reviver.bandageCooldown = r.medicalCfg.BandageCooldownSeconds
	r.cancelMedActionLocked(reviver)

	// Cancel any other concurrent revive actions on the target BEFORE clearing
	// its downed state so no extra bandage is consumed.
	r.cancelActionsTargetingLocked(target.ID)

	target.Downed = false
	target.BleedEndTick = 0
	r.resetAnimLocked(target)
	target.Health = r.medicalCfg.ReviveHealth
	if target.MaxHealth > 0 && target.Health > target.MaxHealth {
		target.Health = target.MaxHealth
	}
	target.DownedBy = 0
	target.DownedWeapon = 0
	target.DownedHeadshot = false
	target.pendingHeal = 0
	r.clearDragLinksLocked(target, "revived")
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:     protocol.EventPlayerRevived,
		Tick:     r.tick,
		ActorID:  reviver.ID,
		TargetID: target.ID,
		Param1:   uint32(reviver.Bandages),
		Value:    float64(target.Health),
	})
	r.markMedicalDirtyLocked(reviver.ID)
	r.markMedicalDirtyLocked(target.ID)
	r.markMedicalForceAllLocked()
}

// RequestMedicalAction authoritatively handles drag/bandage/revive/give-up/
// medic-kit interactions. Rejected requests are audited, answered with
// EventMedicalDenied and never disconnect the client.
func (r *Room) RequestMedicalAction(playerID uint32, action uint32, targetID uint32) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	if r.rules != nil && r.rules.Status() != rules.StatusRunning {
		return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonMatchFinished)
	}
	switch action {
	case protocol.MedicalActionDragToggle:
		if p.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDead)
		}
		if p.Downed {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDowned)
		}
		if p.dragging != 0 {
			r.releaseDragLocked(p, "released")
			return nil
		}
		var target *Player
		if targetID != 0 {
			t, ok := r.players[targetID]
			if !ok || t.placeholder {
				return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonInvalidTarget)
			}
			target = t
		} else {
			bestDist := math.Inf(1)
			for _, other := range r.sortedRealPlayersLocked() {
				if other.ID == p.ID || other.Team != p.Team || other.Dead || !other.Downed {
					continue
				}
				d := dist2D(p.Move.Pos, other.Move.Pos)
				if d > r.medicalCfg.DragRange+1e-9 {
					continue
				}
				if d < bestDist-1e-9 || (math.Abs(d-bestDist) <= 1e-9 && (target == nil || other.ID < target.ID)) {
					bestDist = d
					target = other
				}
			}
			if target == nil {
				return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonNoTarget)
			}
		}
		if target.ID == p.ID {
			return r.recordMedicalRejectLocked(playerID, action, target.ID, MedReasonInvalidTarget)
		}
		if target.Team != p.Team {
			return r.recordMedicalRejectLocked(playerID, action, target.ID, MedReasonInvalidTarget)
		}
		if target.Dead {
			return r.recordMedicalRejectLocked(playerID, action, target.ID, MedReasonTargetDead)
		}
		if !target.Downed {
			return r.recordMedicalRejectLocked(playerID, action, target.ID, MedReasonTargetNotDowned)
		}
		if target.draggedBy != 0 && target.draggedBy != p.ID {
			return r.recordMedicalRejectLocked(playerID, action, target.ID, MedReasonTargetOccupied)
		}
		if dist2D(p.Move.Pos, target.Move.Pos) > r.medicalCfg.DragRange+1e-9 {
			return r.recordMedicalRejectLocked(playerID, action, target.ID, MedReasonOutOfRange)
		}
		if target.draggedBy == p.ID {
			return nil
		}
		r.startDragLocked(p, target)
		return nil
	case protocol.MedicalActionReleaseDrag:
		if p.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDead)
		}
		if p.dragging != 0 {
			r.releaseDragLocked(p, "released")
		}
		return nil
	case protocol.MedicalActionBandageSelf:
		if p.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDead)
		}
		if p.Downed {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDowned)
		}
		if p.medAction == protocol.MedicalActionHealing {
			return nil // idempotent repeat
		}
		if p.medAction != 0 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonBusy)
		}
		if p.bandageCooldown > 1e-9 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonCooldown)
		}
		if p.Bandages <= 0 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonNoBandages)
		}
		if p.Health >= p.MaxHealth {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonFullHealth)
		}
		p.medAction = protocol.MedicalActionHealing
		p.medActionTarget = p.ID
		p.medActionElapsed = 0
		p.medActionDuration = r.medicalCfg.BandageSelfSeconds / passiveOrOne(p.BandageUseSpeedMultiplier)
		r.markMedicalDirtyLocked(p.ID)
		return nil
	case protocol.MedicalActionRevive:
		if p.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDead)
		}
		if p.Downed {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDowned)
		}
		target, ok := r.players[targetID]
		if targetID == 0 || !ok || target.placeholder {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonInvalidTarget)
		}
		if p.medAction == protocol.MedicalActionReviving && p.medActionTarget == target.ID {
			return nil // idempotent repeat
		}
		if p.medAction != 0 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonBusy)
		}
		if p.bandageCooldown > 1e-9 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonCooldown)
		}
		if p.Bandages <= 0 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonNoBandages)
		}
		if target.ID == p.ID || target.Team != p.Team {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonInvalidTarget)
		}
		if target.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonTargetDead)
		}
		if !target.Downed {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonTargetNotDowned)
		}
		if dist2D(p.Move.Pos, target.Move.Pos) > r.medicalCfg.ReviveRange+1e-9 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonOutOfRange)
		}
		p.medAction = protocol.MedicalActionReviving
		p.medActionTarget = target.ID
		p.medActionElapsed = 0
		p.medActionDuration = r.medicalCfg.ReviveSeconds / passiveOrOne(p.ReviveSpeedMultiplier)
		r.markMedicalDirtyLocked(p.ID)
		return nil
	case protocol.MedicalActionGiveUp:
		if p.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDead)
		}
		if !p.Downed {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonNotDowned)
		}
		r.finalizeDeathLocked(p, "give_up")
		return nil
	case protocol.MedicalActionMedicKitUse:
		if p.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDead)
		}
		if p.Downed {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDowned)
		}
		if !r.isMedicKitClassLocked(p) {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonNotMedic)
		}
		if p.medicKitActive {
			p.medicKitActive = false
			p.medicKitRemain = 0
			p.medicKitHealAccum = 0
			r.markMedicalDirtyLocked(p.ID)
			return nil
		}
		if p.medicKitCooldown > 1e-9 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonCooldown)
		}
		p.medicKitActive = true
		p.medicKitRemain = r.medicalCfg.MedicKitDurationSeconds
		p.medicKitCooldown = r.medicalCfg.MedicKitCooldownSeconds
		p.medicKitHealAccum = 0
		r.markMedicalDirtyLocked(p.ID)
		return nil
	case protocol.MedicalActionMedicKitPlace:
		if p.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDead)
		}
		if p.Downed {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDowned)
		}
		if !r.isMedicKitClassLocked(p) {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonNotMedic)
		}
		if p.medicKitPlaceCooldown > 1e-9 {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonCooldown)
		}
		active := 0
		for _, kit := range r.placedKits {
			if kit.OwnerID == p.ID {
				active++
			}
		}
		if active >= r.medicalCfg.MedicKitMaxActive {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonKitLimit)
		}
		r.nextKitID++
		kit := PlacedKit{
			ID:          r.nextKitID,
			OwnerID:     p.ID,
			Team:        p.Team,
			Pos:         p.Move.Pos,
			Health:      r.medicalCfg.MedicKitHealth,
			MaxHealth:   r.medicalCfg.MedicKitHealth,
			Radius:      r.medicalCfg.MedicKitPlaceRadius,
			HealPerSec:  r.medicalCfg.MedicKitPlaceHealPerSecond,
			ExpireTick:  r.tick + medical.Ticks(r.medicalCfg.MedicKitPlaceDurationSecs, r.cfg.TickRate),
			CreatedTick: r.tick,
		}
		r.placedKits = append(r.placedKits, kit)
		p.medicKitPlaceCooldown = r.medicalCfg.MedicKitPlaceCooldownSecs
		r.pendingEvents = append(r.pendingEvents, protocol.Event{
			Kind:     protocol.EventMedicKitPlaced,
			Tick:     r.tick,
			ActorID:  p.ID,
			TargetID: kit.ID,
			Param1:   kit.ID,
			PosX:     kit.Pos[0],
			PosY:     kit.Pos[1],
			PosZ:     kit.Pos[2],
		})
		r.markMedicalDirtyLocked(p.ID)
		r.markMedicalForceAllLocked()
		return nil
	case protocol.MedicalActionCancel:
		if p.Dead {
			return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonDead)
		}
		r.cancelMedActionLocked(p)
		if p.medicKitActive {
			p.medicKitActive = false
			p.medicKitRemain = 0
			p.medicKitHealAccum = 0
		}
		r.markMedicalDirtyLocked(p.ID)
		return nil
	default:
		return r.recordMedicalRejectLocked(playerID, action, targetID, MedReasonInvalidAction)
	}
}

func secondsToMsCeil(seconds float64, tickRate int) uint32 {
	if seconds <= 0 {
		return 0
	}
	ms := math.Ceil(seconds * 1000)
	if ms < 0 || math.IsNaN(ms) || math.IsInf(ms, 0) {
		return 0
	}
	if ms > math.MaxUint32 {
		return math.MaxUint32
	}
	return uint32(ms)
}

func ticksToMsCeil(ticks uint32, tickRate int) uint32 {
	if ticks == 0 || tickRate <= 0 {
		return 0
	}
	ms := math.Ceil(float64(ticks) * 1000 / float64(tickRate))
	if ms > math.MaxUint32 {
		return math.MaxUint32
	}
	return uint32(ms)
}

func (r *Room) medicalStateLocked(p *Player) protocol.MedicalState {
	out := protocol.MedicalState{
		Tick:             r.tick,
		PlayerID:         p.ID,
		Downed:           p.Downed,
		Dead:             p.Dead,
		Health:           uint32(p.Health),
		MaxHealth:        uint32(p.MaxHealth),
		Bandages:         uint32(p.Bandages),
		MaxBandages:      uint32(p.MaxBandages),
		Action:           p.medAction,
		DraggedBy:        p.draggedBy,
		DraggingTargetID: p.dragging,
		MedicKitActive:   p.medicKitActive,
		CanGiveUp:        p.Downed && !p.Dead,
	}
	if p.medAction != 0 {
		out.ActionTargetID = p.medActionTarget
		if p.medActionDuration > 0 {
			out.ActionProgress = math.Max(0, math.Min(1, p.medActionElapsed/p.medActionDuration))
		}
	}
	if p.Downed && !p.Dead && p.BleedEndTick > r.tick {
		out.BleedingRemainingMs = ticksToMsCeil(p.BleedEndTick-r.tick, r.cfg.TickRate)
	}
	out.BandageCooldownMs = secondsToMsCeil(p.bandageCooldown, r.cfg.TickRate)
	if p.medicKitActive {
		out.MedicKitRemainingMs = secondsToMsCeil(p.medicKitRemain, r.cfg.TickRate)
	}
	out.MedicKitCooldownMs = secondsToMsCeil(p.medicKitCooldown, r.cfg.TickRate)
	out.MedicKitPlaceCooldownMs = secondsToMsCeil(p.medicKitPlaceCooldown, r.cfg.TickRate)

	// Best ongoing revive on this target (highest progress, tie lowest id).
	bestProgress := -1.0
	for _, other := range r.players {
		if other.placeholder || other.medAction != protocol.MedicalActionReviving || other.medActionTarget != p.ID {
			continue
		}
		prog := 0.0
		if other.medActionDuration > 0 {
			prog = math.Max(0, math.Min(1, other.medActionElapsed/other.medActionDuration))
		}
		if prog > bestProgress+1e-12 || (math.Abs(prog-bestProgress) <= 1e-12 && (out.BeingRevivedBy == 0 || other.ID < out.BeingRevivedBy)) {
			bestProgress = prog
			out.BeingRevivedBy = other.ID
			out.ReviveProgress = prog
		}
	}

	kits := append([]PlacedKit(nil), r.placedKits...)
	sort.Slice(kits, func(i, j int) bool { return kits[i].ID < kits[j].ID })
	for _, kit := range kits {
		remaining := uint32(0)
		if kit.ExpireTick > r.tick {
			remaining = ticksToMsCeil(kit.ExpireTick-r.tick, r.cfg.TickRate)
		}
		out.Kits = append(out.Kits, protocol.MedicalKitState{
			ID:          kit.ID,
			OwnerID:     kit.OwnerID,
			Team:        uint32(kit.Team),
			PosX:        kit.Pos[0],
			PosY:        kit.Pos[1],
			PosZ:        kit.Pos[2],
			Health:      uint32(kit.Health),
			MaxHealth:   uint32(kit.MaxHealth),
			RemainingMs: remaining,
			Radius:      kit.Radius,
		})
	}
	return out
}

// MedicalStateForPlayer returns the authoritative personalized medical state.
func (r *Room) MedicalStateForPlayer(playerID uint32) (protocol.MedicalState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return protocol.MedicalState{}, false
	}
	return r.medicalStateLocked(p), true
}

// MedicalRejectCounts returns audited medical rejection counters by reason.
func (r *Room) MedicalRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.medicalRejectCounts))
	for k, v := range r.medicalRejectCounts {
		out[k] = v
	}
	return out
}

// MedicalRejectLog returns the bounded recent medical rejection audit log.
func (r *Room) MedicalRejectLog() []MedicalRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]MedicalRejectRecord(nil), r.medicalRejectLog...)
}

// PlacedKits returns a deterministic copy of active healing packs.
func (r *Room) PlacedKits() []PlacedKit {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := append([]PlacedKit(nil), r.placedKits...)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// DamagePlacedKit applies damage to an active healing pack (enemy
// destruction hook). Kits at 0 HP are removed with an event.
func (r *Room) DamagePlacedKit(kitID uint32, damage uint16, actorID uint32) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i, kit := range r.placedKits {
		if kit.ID != kitID {
			continue
		}
		if damage >= kit.Health {
			kit.Health = 0
			r.placedKits = append(r.placedKits[:i], r.placedKits[i+1:]...)
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:     protocol.EventMedicKitRemoved,
				Tick:     r.tick,
				ActorID:  actorID,
				TargetID: kit.ID,
				Text:     "destroyed",
			})
			r.markMedicalForceAllLocked()
		} else {
			r.placedKits[i].Health = kit.Health - damage
		}
		return true
	}
	return false
}

// SetSpawnBeacon registers/replaces a spawn beacon (T28 integration hook).
func (r *Room) SetSpawnBeacon(b SpawnBeacon) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if b.MaxHealth == 0 {
		b.MaxHealth = 100
	}
	if b.Health == 0 && !b.Destroyed {
		b.Health = b.MaxHealth
	}
	for i := range r.beacons {
		if r.beacons[i].ID == b.ID {
			r.beacons[i] = b
			r.forceMatchState = true
			return
		}
	}
	r.beacons = append(r.beacons, b)
	r.forceMatchState = true
}

// RemoveSpawnBeacon removes a spawn beacon by id.
func (r *Room) RemoveSpawnBeacon(id string) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range r.beacons {
		if r.beacons[i].ID == id {
			r.beacons = append(r.beacons[:i], r.beacons[i+1:]...)
			r.forceMatchState = true
			return true
		}
	}
	return false
}

// DamageSpawnBeacon damages/destroys an explicit or T28 squad spawn beacon.
// Squad beacon destruction removes the beacon and restarts the squad cooldown.
func (r *Room) DamageSpawnBeacon(id string, damage int) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.damageBeaconLocked(id, damage, 0)
}

// DamageSquadBeacon applies actor-attributed damage to a spawn beacon (used by
// projectiles/explosions) and returns true when the beacon existed.
func (r *Room) DamageSquadBeacon(id string, damage int, actorID uint32) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.damageBeaconLocked(id, damage, actorID)
}

// SetVehicleSpawnPoints registers vehicle spawn anchors for a team (T30
// integration hook).
func (r *Room) SetVehicleSpawnPoints(team uint8, points []VehicleSpawnPoint) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := range points {
		points[i].Team = team
	}
	kept := r.vehicleSpawns[:0]
	for _, vp := range r.vehicleSpawns {
		if vp.Team != team {
			kept = append(kept, vp)
		}
	}
	r.vehicleSpawns = append(kept, points...)
	r.forceMatchState = true
}

// RegisterSpawnProvider adds a custom respawn-point provider (T28/T30/T20
// extensibility). Providers are evaluated in registration order after the
// built-in squad/beacon/vehicle providers.
func (r *Room) RegisterSpawnProvider(provider SpawnProvider) {
	if provider == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.spawnProviders = append(r.spawnProviders, provider)
	r.forceMatchState = true
}

func (r *Room) activeBeaconsLocked() []SpawnBeacon {
	out := append([]SpawnBeacon(nil), r.beacons...)
	for _, b := range r.squadBeacons {
		out = append(out, SpawnBeacon{
			ID:         b.ID,
			Team:       b.Team,
			SquadID:    b.SquadID,
			Pos:        b.Pos,
			Yaw:        b.Yaw,
			Health:     b.Health,
			MaxHealth:  b.MaxHealth,
			ExpireTick: b.ExpireTick,
		})
	}
	if len(out) == 0 && r.medicalCfg.BeaconDemo {
		for _, team := range []uint8{TeamBlue, TeamRed} {
			pos, yaw := r.baseSpawnPoseLocked(team, 99, 0)
			pos[0] += 2
			pos[1] = r.world.HeightAt(pos[0], pos[2])
			out = append(out, SpawnBeacon{
				ID:        "demo-" + teamName(team),
				Team:      team,
				Pos:       pos,
				Yaw:       yaw,
				Health:    100,
				MaxHealth: 100,
			})
		}
	}
	return out
}

func teamName(team uint8) string {
	if team == TeamBlue {
		return "blue"
	}
	if team == TeamRed {
		return "red"
	}
	return "neutral"
}

func (r *Room) activeVehicleSpawnsLocked(team uint8) []VehicleSpawnPoint {
	var out []VehicleSpawnPoint
	for _, vp := range r.vehicleSpawns {
		if vp.Team == team {
			out = append(out, vp)
		}
	}
	if len(r.vehicleSpawns) == 0 && r.medicalCfg.VehicleDemo {
		for _, t := range []uint8{TeamBlue, TeamRed} {
			if t != team {
				continue
			}
			pos, yaw := r.baseSpawnPoseLocked(team, 77, 0)
			pos[0] -= 2
			pos[1] = r.world.HeightAt(pos[0], pos[2])
			out = append(out, VehicleSpawnPoint{
				ID:        "demo-" + teamName(team),
				Team:      team,
				Pos:       pos,
				Yaw:       yaw,
				Available: true,
			})
		}
	}
	return out
}

// buildSpawnContextBaseLocked builds the team-independent parts of a spawn
// context once per tick (players map + control points + beacons + vehicles)
// so personalized MatchState generation is O(players) instead of O(players^2).
func (r *Room) buildSpawnContextBaseLocked() SpawnContext {
	ctx := SpawnContext{
		Tick:    r.tick,
		Beacons: r.activeBeaconsLocked(),
		MedicalConfig: MedicalSpawnConfig{
			SquadCombatBlockSeconds: r.medicalCfg.SquadSpawnCombatBlockSeconds,
			SquadBlockWhileBusy:     r.medicalCfg.SquadSpawnBlockWhileBusy,
			BeaconDemo:              r.medicalCfg.BeaconDemo,
			VehicleDemo:             r.medicalCfg.VehicleDemo,
		},
	}
	if len(r.vehicleSpawns) > 0 {
		ctx.Vehicles = append([]VehicleSpawnPoint(nil), r.vehicleSpawns...)
	} else if r.medicalCfg.VehicleDemo {
		ctx.Vehicles = append(r.activeVehicleSpawnsLocked(TeamBlue), r.activeVehicleSpawnsLocked(TeamRed)...)
	}
	if r.rules != nil {
		for _, pt := range r.rules.Points() {
			ctx.Points = append(ctx.Points, rulesPointView{
				ID:          pt.ID,
				Owner:       uint8(pt.Owner),
				SpawnLocked: pt.SpawnLocked,
				X:           pt.X,
				Y:           pt.Y,
				Z:           pt.Z,
				Radius:      pt.Radius,
			})
		}
	}
	ctx.Players = make(map[uint32]SpawnPlayerInfo, len(r.players))
	for _, other := range r.players {
		if other.placeholder {
			continue
		}
		ctx.Players[other.ID] = SpawnPlayerInfo{
			ID:             other.ID,
			Team:           other.Team,
			Dead:           other.Dead,
			Downed:         other.Downed,
			Pos:            other.Move.Pos,
			Yaw:            other.Move.Yaw,
			Dragging:       other.dragging != 0,
			DraggedBy:      other.draggedBy,
			Reviving:       other.medAction == protocol.MedicalActionReviving,
			LastCombatTick: other.LastCombatTick,
		}
	}
	return ctx
}

func (r *Room) personalizeSpawnContextLocked(ctx *SpawnContext, p *Player, team uint8) SpawnContext {
	out := *ctx
	out.Team = team
	out.RequesterID = 0
	out.SquadID = ""
	out.SquadMemberIDs = nil
	if p != nil {
		out.RequesterID = p.ID
		if r.squad != nil {
			if sq, ok := r.squad.SquadOf(p.ID); ok {
				out.SquadID = sq.ID
				out.SquadMemberIDs = append([]uint32(nil), sq.Members...)
			}
		}
	}
	return out
}

func (r *Room) buildSpawnContextLocked(p *Player, team uint8) SpawnContext {
	base := r.buildSpawnContextBaseLocked()
	return r.personalizeSpawnContextLocked(&base, p, team)
}

func squadSpawnProvider() SpawnProvider {
	return SpawnProviderFunc{
		ProviderKind: SpawnKindSquadMember,
		Fn: func(ctx SpawnContext) []SpawnOption {
			if ctx.SquadID == "" {
				return nil
			}
			blockTicks := uint32(0)
			if ctx.MedicalConfig.SquadCombatBlockSeconds > 0 {
				blockTicks = medical.Ticks(ctx.MedicalConfig.SquadCombatBlockSeconds, 60)
			}
			var out []SpawnOption
			for _, id := range ctx.SquadMemberIDs {
				if id == ctx.RequesterID {
					continue
				}
				info, ok := ctx.Players[id]
				if !ok || info.Team != ctx.Team {
					continue
				}
				opt := SpawnOption{
					ID:        "squad:" + uintToString(id),
					Kind:      SpawnKindSquadMember,
					Team:      ctx.Team,
					Name:      "队友 #" + uintToString(id),
					Available: true,
					Pos:       info.Pos,
					Yaw:       info.Yaw,
				}
				switch {
				case info.Dead:
					opt.Available = false
					opt.Reason = "member_dead"
				case info.Downed:
					opt.Available = false
					opt.Reason = "member_downed"
				case ctx.MedicalConfig.SquadBlockWhileBusy && (info.Dragging || info.DraggedBy != 0 || info.Reviving):
					opt.Available = false
					opt.Reason = "member_busy"
				case ctx.MedicalConfig.SquadCombatBlockSeconds > 0 && blockTicks > 0 &&
					ctx.Tick >= info.LastCombatTick && ctx.Tick-info.LastCombatTick < blockTicks:
					opt.Available = false
					opt.Reason = "member_in_combat"
				}
				out = append(out, opt)
			}
			return out
		},
	}
}

func uintToString(v uint32) string {
	if v == 0 {
		return "0"
	}
	var buf [10]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	return string(buf[i:])
}

func beaconSpawnProvider() SpawnProvider {
	return SpawnProviderFunc{
		ProviderKind: SpawnKindBeacon,
		Fn: func(ctx SpawnContext) []SpawnOption {
			var out []SpawnOption
			for _, b := range ctx.Beacons {
				if b.Team != ctx.Team {
					continue
				}
				if b.SquadID != "" && b.SquadID != ctx.SquadID {
					continue
				}
				opt := SpawnOption{
					ID:        "beacon:" + b.ID,
					Kind:      SpawnKindBeacon,
					Team:      ctx.Team,
					Name:      "信标 " + b.ID,
					Available: true,
					Pos:       b.Pos,
					Yaw:       b.Yaw,
				}
				switch {
				case b.Destroyed || b.Health <= 0:
					opt.Available = false
					opt.Reason = "beacon_destroyed"
				case b.ExpireTick != 0 && ctx.Tick >= b.ExpireTick:
					opt.Available = false
					opt.Reason = "beacon_expired"
				}
				out = append(out, opt)
			}
			return out
		},
	}
}

func vehicleSpawnProvider() SpawnProvider {
	return SpawnProviderFunc{
		ProviderKind: SpawnKindVehicle,
		Fn: func(ctx SpawnContext) []SpawnOption {
			var out []SpawnOption
			for _, vp := range ctx.Vehicles {
				if vp.Team != ctx.Team {
					continue
				}
				opt := SpawnOption{
					ID:        "vehicle:" + vp.ID,
					Kind:      SpawnKindVehicle,
					Team:      ctx.Team,
					Name:      "载具 " + vp.ID,
					Available: vp.Available,
					Pos:       vp.Pos,
					Yaw:       vp.Yaw,
				}
				if !vp.Available {
					opt.Reason = vp.Reason
					if opt.Reason == "" {
						opt.Reason = "vehicle_unavailable"
					}
				}
				out = append(out, opt)
			}
			return out
		},
	}
}

// providerSpawnOptionsLocked collects all provider options in deterministic
// registration order, deduplicating by option ID (first wins).
func (r *Room) providerSpawnOptionsLocked(p *Player, team uint8, seen map[string]bool) []SpawnOption {
	return r.providerSpawnOptionsWithBaseLocked(p, team, seen, nil)
}

func (r *Room) providerSpawnOptionsWithBaseLocked(p *Player, team uint8, seen map[string]bool, base *SpawnContext) []SpawnOption {
	ctx := r.buildSpawnContextLocked(p, team)
	if base != nil {
		ctx = r.personalizeSpawnContextLocked(base, p, team)
	}
	var out []SpawnOption
	for _, provider := range r.spawnProviders {
		if provider == nil {
			continue
		}
		for _, opt := range provider.Options(ctx) {
			if opt.ID == "" || seen[opt.ID] {
				continue
			}
			if opt.Kind == 0 {
				opt.Kind = provider.Kind()
			}
			seen[opt.ID] = true
			out = append(out, opt)
		}
	}
	return out
}

var _ = squad.ErrSquadNotFound // keep package reference stable for future T28 wiring

func (r *Room) appendMedicalFramesLocked(frames []Outbound, real []*Player) []Outbound {
	dueAll := r.medicalForceAll || r.tick%r.cfg.MedicalStateInterval == 0
	// Also always send at least once for newly joined players.
	for _, p := range real {
		if !dueAll && !r.medicalDirty[p.ID] {
			continue
		}
		st := r.medicalStateLocked(p)
		frames = append(frames, Outbound{
			PlayerID: p.ID,
			Data:     protocol.EncodeMedicalState(st),
			Reliable: true,
		})
	}
	if dueAll || len(r.medicalDirty) > 0 {
		r.medicalForceAll = false
		r.medicalDirty = make(map[uint32]bool)
	}
	return frames
}
