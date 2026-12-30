package room

import (
	"errors"
	"log"
	"math"
	"strings"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// LoadoutRejectRecord is one audited rejected loadout selection request.
type LoadoutRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	ClassID  string
	Primary  string
	Reason   string
}

func validationReason(err error) string {
	var verr *classes.ValidationError
	if errors.As(err, &verr) {
		return verr.Reason
	}
	return "invalid_loadout"
}

func (r *Room) joinWithLoadout(l classes.Loadout, legacy bool) (uint32, error) {
	return r.joinWithUserAndLoadout(0, l, legacy)
}

func (r *Room) joinWithUserAndLoadout(userID int64, l classes.Loadout, legacy bool) (uint32, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if legacy || l.Empty() {
		return r.joinLocked(nil, userID)
	}
	resolved, err := r.classReg.Resolve(l, r.combatCfg.Registry, r.combatCfg.Attachments)
	if err != nil {
		return 0, err
	}
	return r.joinLocked(&resolved, userID)
}

func (r *Room) joinLocked(resolved *classes.Resolved, userID int64) (uint32, error) {
	return r.joinPlayerLocked(resolved, userID, 0, false)
}

// slotTeam returns the legacy slot-parity team (odd=blue, even=red).
func slotTeam(slot uint32) uint8 {
	if slot%2 == 0 {
		return TeamRed
	}
	return TeamBlue
}

// balancedHumanTeamLocked picks the team with fewer human players (tie blue)
// while auto-fill is enabled so humans are spread evenly across teams.
func (r *Room) balancedHumanTeamLocked() uint8 {
	var blue, red int
	for _, other := range r.players {
		if other.placeholder || other.bot {
			continue
		}
		if other.Team == TeamBlue {
			blue++
		} else if other.Team == TeamRed {
			red++
		}
	}
	if red < blue {
		return TeamRed
	}
	return TeamBlue
}

// joinPlayerLocked allocates a slot and spawns a player. teamOverride 0 uses
// the legacy slot-parity team (or balanced human placement when auto-fill is
// active); bot marks the player as a locally simulated AI.
func (r *Room) joinPlayerLocked(resolved *classes.Resolved, userID int64, teamOverride uint8, bot bool) (uint32, error) {
	team := teamOverride
	if !bot && team == 0 && r.botFillPerTeam > 0 {
		team = r.balancedHumanTeamLocked()
	}
	slot := uint32(1)
	if team == 0 {
		for r.slots[slot] {
			slot++
			if slot == 0 {
				return 0, errors.New("room: entity slots exhausted")
			}
		}
		team = slotTeam(slot)
	} else {
		for r.slots[slot] || slotTeam(slot) != team {
			slot++
			if slot == 0 {
				return 0, errors.New("room: entity slots exhausted")
			}
		}
	}
	pos := r.spawnPositionLocked(team, slot)
	// Face the map center on initial spawn (consistent with base respawn yaw) so
	// the player immediately sees the contested area instead of arbitrary -Z.
	spawnYaw := 0.0
	if pos[0] != 0 || pos[2] != 0 {
		spawnYaw = math.Atan2(pos[0], pos[2])
	}
	p := &Player{
		ID:      slot,
		Team:    team,
		Health:  100,
		Armor:   0,
		Weapon:  combat.NewWeaponState(r.combatCfg.Registry, nil),
		history: combat.NewPoseHistory(float64(r.cfg.TickRate), r.combatCfg.MaxRewindMs),
		Move: MoveState{
			Pos:      pos,
			Yaw:      spawnYaw,
			Grounded: true,
			Stamina:  r.cfg.Move.StaminaMax,
		},
		tokens: r.cfg.Input.Burst,
		UserID: userID,
		bot:    bot,
	}
	for i := 0; i < 3; i++ {
		p.chatTokens[i] = r.cfg.Chat.RateBurst
		p.chatLastTick[i] = r.tick
	}
	p.chatInit = true
	// Seed the buffered input orientation from the spawn pose so the first
	// movement tick (before any client input arrives) keeps facing the map
	// center instead of snapping to yaw 0 (-Z). Matches the respawn path in
	// room_rules.go (p.currentInput.Yaw = yaw).
	p.currentInput.Yaw = spawnYaw
	p.currentInput.Pitch = 0
	if !bot {
		if ticks := r.spawnProtectionTicksLocked(); ticks > 0 {
			p.SpawnProtectUntilTick = r.tick + ticks
		}
	}
	p.history.Record(r.tick, pos)

	if resolved != nil && resolved.Class != nil {
		p.ExplicitLoadout = true
		p.ClassID = resolved.Class.ID
		p.Loadout = resolved.Loadout
		r.applyResolvedStatsLocked(p, *resolved)
	} else {
		r.initLegacyLoadoutLocked(p)
	}
	r.initPlayerToolLocked(p)
	r.initPlayerSpecialLocked(p)
	// Assign a captain per team deterministically (any class may be captain).
	// Bots never hold the captain identity so a human joining always gets it.
	if !bot && !r.hasCaptainLocked(team) {
		p.IsCaptain = true
	}

	if !bot {
		if w := p.Weapon.ActiveWeapon(r.combatCfg.Registry); w != nil {
			ammo, _, _ := p.Weapon.ActiveAmmo(r.combatCfg.Registry)
			r.pendingEvents = append(r.pendingEvents, protocol.Event{
				Kind:    protocol.EventWeaponSwitched,
				Tick:    r.tick,
				ActorID: slot,
				Param1:  w.NumericID,
				Param2:  uint32(ammo),
			})
		}
		r.emitLoadoutChangedLocked(p)
	}
	r.slots[slot] = true
	r.players[slot] = p
	r.invalidateRosterCacheLocked()
	r.initPlaceablesLocked()
	if !bot {
		r.destructionPending[slot] = true
		r.placeablesPending[slot] = true
		r.specialDirty[slot] = true
		r.reconDirty[slot] = true
		r.loadoutDirty[slot] = true
		r.forceVehiclesState = true
		r.markerForceByPlayer[slot] = true
		r.beaconForceByPlayer[slot] = true
	}
	if userID > 0 {
		if entry := r.matchParticipants[userID]; entry == nil {
			classID := p.ClassID
			if classID == "" {
				classID = defaultParticipantClass
			}
			r.matchParticipants[userID] = &MatchParticipant{UserID: userID, Team: team, Class: classID}
		}
	}
	if bot {
		if r.botBrains == nil {
			r.botBrains = make(map[uint32]*botBrain)
		}
		r.botBrains[slot] = &botBrain{}
	} else if r.botFillPerTeam > 0 {
		r.rebalanceBotsLocked()
	}
	return slot, nil
}

// initLegacyLoadoutLocked preserves the T13 baseline for clients/tests that do
// not request a class loadout: trial registry defaults, armor 0, no explicit
// class modifiers. Class identity defaults to assault for captain/UI.
func (r *Room) initLegacyLoadoutLocked(p *Player) {
	p.ExplicitLoadout = false
	p.ClassID = "assault"
	def, _ := r.classReg.ClassByID("assault")
	p.MoveSpeedMultiplier = 1.0
	p.MaxHealth = 100
	p.MaxArmor = 0
	p.Armor = 0
	p.ArmorClass = "none"
	p.ArmorReduction = 0
	p.MaxBandages = 6
	if def != nil {
		p.MaxBandages = def.Bandages
	}
	p.Bandages = p.MaxBandages
	primary := ""
	secondary := ""
	if reg := r.combatCfg.Registry; reg != nil {
		if len(reg.DefaultLoadout) > 0 {
			primary = reg.DefaultLoadout[0]
		}
		if len(reg.DefaultLoadout) > 1 {
			secondary = reg.DefaultLoadout[1]
		}
	}
	gadget := ""
	if def != nil {
		gadget = def.DefaultGadget
		if primary == "" {
			primary = def.DefaultPrimary
		}
		if secondary == "" {
			secondary = def.DefaultSecondary
		}
	}
	p.Loadout = classes.Loadout{
		ClassID:   p.ClassID,
		Primary:   primary,
		Secondary: secondary,
		Gadget:    gadget,
		Armor:     "none",
	}
	p.Tool = PlayerTool{}
	p.Weapon.SetPassiveModifiers(1, 1, 1)
	r.setMedicalPassivesLocked(p)
	r.initPlayerSpecialLocked(p)
}

func (r *Room) applyResolvedStatsLocked(p *Player, resolved classes.Resolved) {
	def := resolved.Class
	if def == nil {
		return
	}
	p.ClassID = def.ID
	p.Loadout = resolved.Loadout
	p.ExplicitLoadout = true
	p.Bandages = def.Bandages
	p.MaxBandages = def.Bandages
	p.MaxHealth = def.BaseHealth
	p.Health = def.BaseHealth
	p.MaxArmor = resolved.Armor.MaxArmor
	p.Armor = resolved.Armor.MaxArmor
	p.ArmorClass = resolved.Armor.ID
	p.ArmorReduction = resolved.Armor.DamageReduction
	p.MoveSpeedMultiplier = def.MoveSpeedMultiplier
	if p.MoveSpeedMultiplier <= 0 {
		p.MoveSpeedMultiplier = 1
	}
	effective := make([]*combat.Weapon, 0, 2)
	if resolved.EffectivePrimary != nil {
		effective = append(effective, resolved.EffectivePrimary)
	} else if resolved.Primary != nil {
		effective = append(effective, resolved.Primary)
	}
	if resolved.EffectiveSecondary != nil {
		effective = append(effective, resolved.EffectiveSecondary)
	} else if resolved.Second != nil {
		effective = append(effective, resolved.Second)
	}
	p.Weapon = combat.NewWeaponStateWithWeapons(effective)
	p.Weapon.SetPassiveModifiers(
		def.Passives.ReloadSpeedMultiplier,
		def.Passives.ADSSpeedMultiplier,
		def.Passives.SwitchSpeedMultiplier,
	)
	r.setMedicalPassivesLocked(p)
	r.initPlayerToolLocked(p)
	r.initPlayerSpecialLocked(p)
}

func (r *Room) resetLoadoutStatsForRespawnLocked(p *Player) {
	if p.HasPendingLoadout {
		if resolved, err := r.classReg.Resolve(p.PendingLoadout, r.combatCfg.Registry, r.combatCfg.Attachments); err == nil {
			p.ExplicitLoadout = true
			p.Loadout = resolved.Loadout
			p.ClassID = resolved.Class.ID
			p.HasPendingLoadout = false
			p.PendingLoadout = classes.Loadout{}
		}
	}
	if p.ExplicitLoadout {
		if resolved, err := r.classReg.Resolve(p.Loadout, r.combatCfg.Registry, r.combatCfg.Attachments); err == nil {
			r.applyResolvedStatsLocked(p, resolved)
			return
		}
	}
	// Legacy baseline (T13 trial weapons, armor 0).
	r.initLegacyLoadoutLocked(p)
	p.Health = 100
	p.Armor = 0
	p.Weapon = combat.NewWeaponState(r.combatCfg.Registry, nil)
	p.Weapon.SetPassiveModifiers(1, 1, 1)
	r.setMedicalPassivesLocked(p)
}

func (r *Room) emitLoadoutChangedLocked(p *Player) {
	var primaryNum, secondaryNum uint32
	if reg := r.combatCfg.Registry; reg != nil {
		if w, ok := reg.WeaponByID(p.Loadout.Primary); ok {
			primaryNum = w.NumericID
		}
		if w, ok := reg.WeaponByID(p.Loadout.Secondary); ok {
			secondaryNum = w.NumericID
		}
	}
	r.pendingEvents = append(r.pendingEvents, protocol.Event{
		Kind:    protocol.EventPlayerLoadoutChanged,
		Tick:    r.tick,
		ActorID: p.ID,
		Text:    p.ClassID,
		Param1:  primaryNum,
		Param2:  secondaryNum,
		Value:   float64(p.Armor),
	})
}

func (r *Room) recordLoadoutRejectLocked(playerID uint32, req classes.Loadout, reason string) {
	if r.loadoutRejectCounts == nil {
		r.loadoutRejectCounts = make(map[string]uint64)
	}
	r.loadoutRejectCounts[reason]++
	r.loadoutRejectLog = append(r.loadoutRejectLog, LoadoutRejectRecord{
		Tick:     r.tick,
		PlayerID: playerID,
		ClassID:  req.ClassID,
		Primary:  req.Primary,
		Reason:   reason,
	})
	const maxAudit = 256
	if len(r.loadoutRejectLog) > maxAudit {
		copy(r.loadoutRejectLog, r.loadoutRejectLog[len(r.loadoutRejectLog)-maxAudit:])
		r.loadoutRejectLog = r.loadoutRejectLog[:maxAudit]
	}
	log.Printf("loadout: rejected player=%d class=%q primary=%q reason=%s tick=%d", playerID, req.ClassID, req.Primary, reason, r.tick)
}

// RequestLoadout validates a class/loadout selection and stores it as pending.
// The new loadout is applied on the next respawn (or immediately for dead
// players once respawned). Invalid requests are audited and rejected without
// disconnecting; a LoadoutState frame with accepted=false/reason is emitted.
func (r *Room) RequestLoadout(playerID uint32, req classes.Loadout) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	resolved, err := r.classReg.Resolve(req, r.combatCfg.Registry, r.combatCfg.Attachments)
	if err != nil {
		reason := validationReason(err)
		r.recordLoadoutRejectLocked(playerID, req, reason)
		r.loadoutRejected[playerID] = reason
		r.loadoutDirty[playerID] = true
		return err
	}
	p.PendingLoadout = resolved.Loadout
	p.HasPendingLoadout = true
	delete(r.loadoutRejected, playerID)
	r.loadoutDirty[playerID] = true
	return nil
}

// loadoutStateLocked builds the personalized authoritative LoadoutState.
func (r *Room) loadoutStateLocked(p *Player) protocol.LoadoutState {
	st := protocol.LoadoutState{
		Accepted:            true,
		ClassID:             p.ClassID,
		Primary:             p.Loadout.Primary,
		Secondary:           p.Loadout.Secondary,
		Gadget:              p.Loadout.Gadget,
		Armor:               p.Loadout.Armor,
		Bandages:            uint32(p.MaxBandages),
		MaxArmor:            uint32(p.MaxArmor),
		MaxHealth:           uint32(p.MaxHealth),
		MoveSpeedMultiplier: p.MoveSpeedMultiplier,
		DamageReduction:     p.ArmorReduction,
		IsCaptain:           p.IsCaptain,
		PlayerID:            p.ID,
		Applied:             !p.HasPendingLoadout,
		Attachments:         p.Loadout.Attachments,
	}
	if st.MoveSpeedMultiplier <= 0 {
		st.MoveSpeedMultiplier = 1
	}
	var resolvedForStats *classes.Resolved
	if p.HasPendingLoadout {
		if resolved, err := r.classReg.Resolve(p.PendingLoadout, r.combatCfg.Registry, r.combatCfg.Attachments); err == nil {
			st.ClassID = resolved.Class.ID
			st.Primary = resolved.Loadout.Primary
			st.Secondary = resolved.Loadout.Secondary
			st.Gadget = resolved.Loadout.Gadget
			st.Armor = resolved.Loadout.Armor
			st.Attachments = resolved.Loadout.Attachments
			st.Bandages = uint32(resolved.Class.Bandages)
			st.MaxArmor = uint32(resolved.Armor.MaxArmor)
			st.MaxHealth = uint32(resolved.Class.BaseHealth)
			st.MoveSpeedMultiplier = resolved.Class.MoveSpeedMultiplier
			st.DamageReduction = resolved.Armor.DamageReduction
			st.Applied = false
			resolvedForStats = &resolved
		}
	}
	if resolvedForStats == nil && p.ExplicitLoadout {
		if resolved, err := r.classReg.Resolve(p.Loadout, r.combatCfg.Registry, r.combatCfg.Attachments); err == nil {
			resolvedForStats = &resolved
		}
	}
	if resolvedForStats != nil {
		st.EffectiveStats = combat.MarshalEffectiveStats(
			resolvedForStats.EffectivePrimary,
			resolvedForStats.EffectiveSecondary,
		)
	}
	if reason, rejected := r.loadoutRejected[p.ID]; rejected {
		st.Accepted = false
		st.Reason = reason
		st.Applied = !p.HasPendingLoadout
	}
	return st
}

// ValidateLoadout validates a loadout against the room's class catalog and
// weapon registry without joining (used by the gateway handshake).
func (r *Room) ValidateLoadout(l classes.Loadout) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if l.Empty() {
		return nil
	}
	_, err := r.classReg.Resolve(l, r.combatCfg.Registry, r.combatCfg.Attachments)
	return err
}

// LoadoutForPlayer returns the current authoritative LoadoutState.
func (r *Room) LoadoutForPlayer(playerID uint32) (protocol.LoadoutState, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return protocol.LoadoutState{}, false
	}
	return r.loadoutStateLocked(p), true
}

// LoadoutRejectCounts returns audited loadout rejection counters by reason.
func (r *Room) LoadoutRejectCounts() map[string]uint64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]uint64, len(r.loadoutRejectCounts))
	for k, v := range r.loadoutRejectCounts {
		out[k] = v
	}
	return out
}

// LoadoutRejectLog returns the bounded recent loadout rejection audit log.
func (r *Room) LoadoutRejectLog() []LoadoutRejectRecord {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]LoadoutRejectRecord(nil), r.loadoutRejectLog...)
}

func (r *Room) hasCaptainLocked(team uint8) bool {
	for _, p := range r.players {
		if p.placeholder || p.bot || p.Team != team {
			continue
		}
		if p.IsCaptain {
			return true
		}
	}
	return false
}

// promoteCaptainLocked assigns the lowest-ID real player on team as captain.
// Any class may be captain.
func (r *Room) promoteCaptainLocked(team uint8) {
	var candidate *Player
	for _, p := range r.sortedRealPlayersLocked() {
		if p.bot || p.Team != team {
			continue
		}
		if candidate == nil {
			candidate = p
		}
	}
	for _, p := range r.sortedRealPlayersLocked() {
		if p.bot || p.Team != team {
			continue
		}
		next := p == candidate
		if p.IsCaptain != next {
			p.IsCaptain = next
			r.loadoutDirty[p.ID] = true
		}
	}
	if candidate != nil {
		r.loadoutDirty[candidate.ID] = true
	}
}

// LeaveCaptainCheck promotes a new captain when the departing player was the
// team captain. Caller holds the room lock and has removed the player.
func (r *Room) promoteCaptainAfterLeaveLocked(team uint8, wasCaptain bool) {
	if !wasCaptain {
		return
	}
	r.promoteCaptainLocked(team)
}

// SetCaptain assigns the team captain identity to any real player regardless
// of class. It is the Room-level interface later reused by T27 squads.
func (r *Room) SetCaptain(playerID uint32) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return ErrUnknownPlayer
	}
	for _, other := range r.sortedRealPlayersLocked() {
		if other.Team != p.Team {
			continue
		}
		next := other.ID == playerID
		if other.IsCaptain != next {
			other.IsCaptain = next
			r.loadoutDirty[other.ID] = true
		}
	}
	p.IsCaptain = true
	r.loadoutDirty[p.ID] = true
	return nil
}

// CaptainForTeam returns the current captain player id for a team.
func (r *Room) CaptainForTeam(team uint8) (uint32, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, p := range r.sortedRealPlayersLocked() {
		if p.Team == team && p.IsCaptain {
			return p.ID, true
		}
	}
	return 0, false
}

// IsCaptain reports whether the player currently holds the captain identity.
func (r *Room) IsCaptain(playerID uint32) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	return ok && p.IsCaptain
}

// ClassIDOf returns the player's active class id.
func (r *Room) ClassIDOf(playerID uint32) (string, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	p, ok := r.players[playerID]
	if !ok || p.placeholder {
		return "", false
	}
	return strings.ToLower(p.ClassID), true
}
