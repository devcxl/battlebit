package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func joinTeam(t *testing.T, r *Room, team uint8) uint32 {
	t.Helper()
	id, err := r.Join()
	if err != nil {
		t.Fatalf("Join: %v", err)
	}
	if team == TeamBlue {
		if r.players[id].Team != TeamBlue {
			r.SetPlayerTeam(id, TeamBlue)
		}
	} else if team == TeamRed && r.players[id].Team != TeamRed {
		r.SetPlayerTeam(id, TeamRed)
	}
	return id
}

func joinClassTeam(t *testing.T, r *Room, team uint8, l classes.Loadout) uint32 {
	t.Helper()
	id, err := r.JoinWithLoadout(l)
	if err != nil {
		t.Fatalf("JoinWithLoadout: %v", err)
	}
	if r.players[id].Team != team {
		r.SetPlayerTeam(id, team)
	}
	return id
}

var medicLoadout = classes.Loadout{ClassID: "medic", Primary: "mp7", Secondary: "m9", Gadget: "medic_kit", Armor: "standard"}
var assaultLoadout = classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"}

func medicalTestRoom(t *testing.T, mutate func(*Config)) *Room {
	t.Helper()
	return newRulesRoom(t, nil, func(c *Config) {
		c.Medical = medical.Config{
			BleedDurationSeconds:      0.5,
			ReviveSeconds:             0.4,
			BandageSelfSeconds:        0.2,
			BandageCooldownSeconds:    0.2,
			DragRange:                 5,
			DragBreakDistance:         8,
			MedicKitDurationSeconds:   0.5,
			MedicKitCooldownSeconds:   0.5,
			MedicKitPlaceDurationSecs: 0.5,
			MedicKitPlaceCooldownSecs: 0.3,
			MedicKitMaxActive:         1,
			ReviveRange:               5,
			MedicKitRange:             10,
			MedicKitPlaceRadius:       10,
			DragSpeedMultiplier:       0.5,
		}
		if mutate != nil {
			mutate(c)
		}
	})
}

func stepTicks(r *Room, n int) []Outbound {
	var frames []Outbound
	for i := 0; i < n; i++ {
		frames = append(frames, r.Step()...)
	}
	return frames
}

func TestRoomDownedBleedOutAndTicket(t *testing.T) {
	r := medicalTestRoom(t, nil)
	a := joinTeam(t, r, TeamBlue)
	b := joinTeam(t, r, TeamBlue)
	teleport(t, r, a, 0, 0)
	teleport(t, r, b, 10, 10)
	if !r.SetPlayerVitals(b, 0, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	ms, ok := r.MedicalStateForPlayer(b)
	if !ok || !ms.Downed || ms.Dead || ms.Health != 0 || ms.BleedingRemainingMs == 0 || !ms.CanGiveUp {
		t.Fatalf("downed medical state = %+v ok=%v", ms, ok)
	}
	// Downed alone does not deduct tickets.
	r.Step()
	res := r.MatchResult()
	if math.Abs(res.BlueTickets-100) > 1e-6 {
		t.Fatalf("tickets after downed = %v, want 100", res.BlueTickets)
	}
	// Bleed out at tick 5 (0.5s @10Hz; tick 1 already stepped above).
	frames := stepTicks(r, 4)
	st, _ := r.CombatPlayerState(b)
	ms, _ = r.MedicalStateForPlayer(b)
	if !st.Dead || ms.Downed || !ms.Dead || ms.Health != 0 {
		t.Fatalf("bleed-out state combat=%+v medical=%+v", st, ms)
	}
	res = r.MatchResult()
	if math.Abs(res.BlueTickets-99) > 1e-6 {
		t.Fatalf("tickets after bleed-out = %v, want 99", res.BlueTickets)
	}
	events := decodeEvents(t, frames)
	if eventKinds(events)[protocol.EventPlayerDied] == 0 {
		t.Fatalf("final death event missing: %+v", events)
	}
	// Respawn cooldown active (1 tick at this test config) and reason recorded.
	if err := r.RequestRespawn(b, "base"); !errors.Is(err, ErrRespawnCooldown) {
		t.Fatalf("respawn early err = %v, want cooldown", err)
	}
	stepTicks(r, 1)
	if err := r.RequestRespawn(b, "base"); err != nil {
		t.Fatalf("respawn after cooldown: %v", err)
	}
}

func TestRoomGiveUpDeductsTicketAndReviveDoesNot(t *testing.T) {
	r := medicalTestRoom(t, nil)
	rev := joinClassTeam(t, r, TeamBlue, classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	victim := joinTeam(t, r, TeamBlue)
	teleport(t, r, rev, 0, 0)
	teleport(t, r, victim, 1, 0)
	r.SetPlayerVitals(victim, 0, 0)
	if err := r.RequestMedicalAction(rev, protocol.MedicalActionRevive, victim); err != nil {
		t.Fatalf("Revive request: %v", err)
	}
	// Advance revive duration 0.4s at 10Hz = 4 ticks.
	frames := stepTicks(r, 5)
	ms, _ := r.MedicalStateForPlayer(victim)
	if ms.Downed || ms.Dead || ms.Health != 50 {
		t.Fatalf("revived medical state = %+v", ms)
	}
	res := r.MatchResult()
	if math.Abs(res.BlueTickets-100) > 1e-6 {
		t.Fatalf("tickets after revive = %v, want 100", res.BlueTickets)
	}
	events := decodeEvents(t, frames)
	if eventKinds(events)[protocol.EventPlayerRevived] == 0 {
		t.Fatalf("PlayerRevived event missing")
	}
	// Exactly one PlayerRevived event per listener frame (2 listeners).
	if got, n := eventKinds(events)[protocol.EventPlayerRevived], len(r.sortedRealPlayersLocked()); got != n {
		t.Fatalf("PlayerRevived frames = %d, want %d (one per listener)", got, n)
	}
	// Down again and give up -> final death -> ticket -1.
	r.SetPlayerVitals(victim, 0, 0)
	if err := r.RequestMedicalAction(victim, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("GiveUp: %v", err)
	}
	ms, _ = r.MedicalStateForPlayer(victim)
	if !ms.Dead || ms.Downed || ms.CanGiveUp {
		t.Fatalf("post give-up state = %+v", ms)
	}
	r.Step()
	res = r.MatchResult()
	if math.Abs(res.BlueTickets-99) > 1e-6 {
		t.Fatalf("tickets after give-up = %v, want 99", res.BlueTickets)
	}
	if err := r.RequestMedicalAction(rev, protocol.MedicalActionGiveUp, 0); err == nil {
		t.Fatal("alive give-up must be rejected")
	}
	if r.MedicalRejectCounts()[MedReasonNotDowned] != 1 {
		t.Fatalf("not_downed rejects = %+v", r.MedicalRejectCounts())
	}
}

func TestRoomBandageSelfMedicSpeedAndCounts(t *testing.T) {
	r := medicalTestRoom(t, nil)
	assault := joinClassTeam(t, r, TeamBlue, assaultLoadout)
	medic := joinClassTeam(t, r, TeamBlue, medicLoadout)
	teleport(t, r, assault, 0, 0)
	teleport(t, r, medic, 5, 0)
	ams, _ := r.MedicalStateForPlayer(assault)
	mms, _ := r.MedicalStateForPlayer(medic)
	if ams.MaxBandages != 6 || mms.MaxBandages != 20 {
		t.Fatalf("bandage capacities assault=%d medic=%d", ams.MaxBandages, mms.MaxBandages)
	}
	r.SetPlayerVitals(assault, 50, 0)
	r.SetPlayerVitals(medic, 50, 0)
	// Assault self-heal: 0.2s / 1.0 = 2 ticks @10Hz.
	if err := r.RequestMedicalAction(assault, protocol.MedicalActionBandageSelf, 0); err != nil {
		t.Fatalf("assault bandage: %v", err)
	}
	// Repeated request is idempotent (no reset/extra consume).
	if err := r.RequestMedicalAction(assault, protocol.MedicalActionBandageSelf, 0); err != nil {
		t.Fatalf("repeat bandage: %v", err)
	}
	stepTicks(r, 1)
	ams, _ = r.MedicalStateForPlayer(assault)
	if ams.ActionProgress <= 0 || ams.Bandages != 6 {
		t.Fatalf("assault mid-bandage state = %+v", ams)
	}
	stepTicks(r, 1)
	ams, _ = r.MedicalStateForPlayer(assault)
	if ams.Health != 90 || ams.Bandages != 5 || ams.Action != 0 {
		t.Fatalf("assault post-bandage state = %+v, want HP90 bandages5", ams)
	}
	// Cooldown rejects immediate reuse.
	if err := r.RequestMedicalAction(assault, protocol.MedicalActionBandageSelf, 0); !errors.Is(err, ErrMedicalActionRejected(MedReasonCooldown)) {
		// helper below matches reason via string; accept *MedicalError too
		var me *MedicalError
		if !errors.As(err, &me) || me.Reason != MedReasonCooldown {
			t.Fatalf("cooldown err = %v", err)
		}
	}
	// Medic self-heal: 0.2s / 2.0 = 1 tick @10Hz (faster).
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionBandageSelf, 0); err != nil {
		t.Fatalf("medic bandage: %v", err)
	}
	stepTicks(r, 1)
	mms, _ = r.MedicalStateForPlayer(medic)
	if mms.Health != 90 || mms.Bandages != 19 {
		t.Fatalf("medic post-bandage state = %+v, want HP90 bandages19 in 1 tick", mms)
	}
	// Cap at max health: heal 10 -> full; another bandage at full rejected.
	stepTicks(r, 5) // wait cooldown
	r.SetPlayerVitals(medic, 85, 0)
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionBandageSelf, 0); err != nil {
		t.Fatalf("medic heal cap request: %v", err)
	}
	stepTicks(r, 1)
	mms, _ = r.MedicalStateForPlayer(medic)
	if mms.Health != 100 || mms.Bandages != 18 {
		t.Fatalf("heal cap state = %+v, want HP100 bandages18", mms)
	}
	stepTicks(r, 5)
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionBandageSelf, 0); err == nil {
		t.Fatal("full health bandage must be rejected")
	}
	if r.MedicalRejectCounts()[MedReasonFullHealth] != 1 {
		t.Fatalf("full_health rejects = %+v", r.MedicalRejectCounts())
	}
	// No bandages cannot heal.
	r.players[medic].Bandages = 0
	r.SetPlayerVitals(medic, 50, 0)
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionBandageSelf, 0); err == nil {
		t.Fatal("no bandage request must be rejected")
	}
	if r.MedicalRejectCounts()[MedReasonNoBandages] != 1 {
		t.Fatalf("no_bandages rejects = %+v", r.MedicalRejectCounts())
	}
	// Medic revive twice as fast as assault (0.4s/2 = 2 ticks vs 4 ticks).
	r.players[medic].Bandages = 20
	r.players[assault].Bandages = 6
	victim := joinTeam(t, r, TeamBlue)
	teleport(t, r, victim, 7, 0)
	teleport(t, r, assault, 5, 0)
	r.SetPlayerVitals(victim, 0, 0)
	if err := r.RequestMedicalAction(assault, protocol.MedicalActionRevive, victim); err != nil {
		t.Fatalf("assault revive: %v", err)
	}
	stepTicks(r, 3)
	ams, _ = r.MedicalStateForPlayer(assault)
	if ams.ActionProgress >= 1 || ams.ActionProgress < 0.6 {
		t.Fatalf("assault revive progress after 3 ticks = %v, want 0.75", ams.ActionProgress)
	}
	// Cancel assault revive; medic revives in 2 ticks.
	_ = r.RequestMedicalAction(assault, protocol.MedicalActionCancel, 0)
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionRevive, victim); err != nil {
		t.Fatalf("medic revive: %v", err)
	}
	stepTicks(r, 2)
	ms, _ := r.MedicalStateForPlayer(victim)
	if ms.Downed || ms.Health != 50 {
		t.Fatalf("victim not revived by medic in 2 ticks: %+v", ms)
	}
}

func ErrMedicalActionRejected(reason string) error {
	return &MedicalError{Reason: reason}
}

func TestRoomDownedInputRestrictedAndBleedingCanTalk(t *testing.T) {
	r := medicalTestRoom(t, nil)
	victim := joinTeam(t, r, TeamBlue)
	teleport(t, r, victim, 0, 0)
	r.SetPlayerVitals(victim, 0, 0)
	start, _ := r.Position(victim)
	submit(t, r, victim, protocol.ClientInput{Seq: 1, ClientTick: 1, MoveZ: -1, Buttons: protocol.ButtonFire})
	r.Step()
	after, _ := r.Position(victim)
	if start != after {
		t.Fatalf("downed player moved: %v -> %v", start, after)
	}
	if r.Stats().Shots != 0 {
		t.Fatalf("downed player fired shots=%d", r.Stats().Shots)
	}
	if r.CombatRejectCounts()[combat.RejectDowned] == 0 {
		t.Fatalf("downed fire reject not audited: %+v", r.CombatRejectCounts())
	}
	// Downed cannot self-bandage/revive/drag/medic kit.
	for _, action := range []uint32{protocol.MedicalActionBandageSelf, protocol.MedicalActionRevive, protocol.MedicalActionDragToggle, protocol.MedicalActionMedicKitUse, protocol.MedicalActionMedicKitPlace} {
		if err := r.RequestMedicalAction(victim, action, 0); err == nil {
			t.Fatalf("downed action %d must be rejected", action)
		}
	}
	if r.MedicalRejectCounts()[MedReasonDowned] < 5 {
		t.Fatalf("downed rejects = %+v", r.MedicalRejectCounts())
	}
	// Giving up is allowed while downed and emits denial/audit event queue.
	if err := r.RequestMedicalAction(victim, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("give up: %v", err)
	}
	// Dead players cannot run medical actions.
	if err := r.RequestMedicalAction(victim, protocol.MedicalActionGiveUp, 0); err == nil {
		t.Fatal("dead give-up must fail")
	}
	if r.MedicalRejectCounts()[MedReasonDead] == 0 {
		t.Fatalf("dead rejects = %+v", r.MedicalRejectCounts())
	}
}

func TestRoomDragValidationSpeedFollowAndRelease(t *testing.T) {
	r := medicalTestRoom(t, nil)
	dragger := joinTeam(t, r, TeamBlue)
	target := joinTeam(t, r, TeamBlue)
	other := joinTeam(t, r, TeamBlue)
	enemy := joinTeam(t, r, TeamRed)
	teleport(t, r, dragger, 0, 0)
	teleport(t, r, target, 2, 0)
	teleport(t, r, other, 1, 0)
	teleport(t, r, enemy, 1, 1)
	r.SetPlayerVitals(target, 0, 0)
	// Wrong team / not downed / dead / out-of-range rejections.
	if err := r.RequestMedicalAction(dragger, protocol.MedicalActionDragToggle, enemy); err == nil {
		t.Fatal("drag enemy must be rejected")
	}
	if err := r.RequestMedicalAction(dragger, protocol.MedicalActionDragToggle, other); err == nil {
		t.Fatal("drag alive teammate must be rejected")
	}
	r.SetPlayerVitals(other, 0, 0)
	r.RequestMedicalAction(other, protocol.MedicalActionGiveUp, 0)
	if err := r.RequestMedicalAction(dragger, protocol.MedicalActionDragToggle, other); err == nil {
		t.Fatal("drag dead teammate must be rejected")
	}
	teleport(t, r, dragger, 20, 20)
	if err := r.RequestMedicalAction(dragger, protocol.MedicalActionDragToggle, target); err == nil {
		t.Fatal("drag out-of-range must be rejected")
	}
	// Auto-select nearest downed teammate within range.
	teleport(t, r, dragger, 0, 0)
	if err := r.RequestMedicalAction(dragger, protocol.MedicalActionDragToggle, 0); err != nil {
		t.Fatalf("drag toggle auto: %v", err)
	}
	ms, _ := r.MedicalStateForPlayer(dragger)
	tms, _ := r.MedicalStateForPlayer(target)
	if ms.DraggingTargetID != target || tms.DraggedBy != dragger {
		t.Fatalf("drag state dragger=%+v target=%+v", ms, tms)
	}
	// Occupied target rejects a second dragger.
	if err := r.RequestMedicalAction(other, protocol.MedicalActionDragToggle, target); err == nil && !r.players[other].Dead {
		// other is dead, so it's rejected as dead; use a live third teammate.
	}
	third := joinTeam(t, r, TeamBlue)
	teleport(t, r, third, 2, 1)
	if err := r.RequestMedicalAction(third, protocol.MedicalActionDragToggle, target); err == nil {
		t.Fatal("target_occupied drag must be rejected")
	}
	if r.MedicalRejectCounts()[MedReasonTargetOccupied] != 1 {
		t.Fatalf("occupied rejects = %+v", r.MedicalRejectCounts())
	}
	// Move dragger: dragged target follows and dragger speed is reduced.
	before, _ := r.Position(dragger)
	submit(t, r, dragger, protocol.ClientInput{Seq: 1, ClientTick: 1, MoveZ: -1, Yaw: 0})
	r.Step()
	after, _ := r.Position(dragger)
	r.Step()
	after2, _ := r.Position(dragger)
	_ = after2
	dist := math.Hypot(after[0]-before[0], after[2]-before[2])
	// WalkSpeed 5? Default MoveConfig walk 4.5, tick 10Hz => 0.45m full speed, drag 0.5 => 0.225m.
	if dist > 0.45*0.5+0.05 || dist < 0.1 {
		t.Fatalf("dragger moved %.3f m in 0.1s, want drag-limited ~0.225m", dist)
	}
	tpos, _ := r.Position(target)
	if math.Abs(tpos[0]-after[0]) > 1e-9 || math.Abs(tpos[2]-after[2]) > 1e-9 {
		t.Fatalf("dragged target pos=%v not synced to dragger=%v", tpos, after)
	}
	// Release explicitly.
	if err := r.RequestMedicalAction(dragger, protocol.MedicalActionDragToggle, 0); err != nil {
		t.Fatalf("release drag: %v", err)
	}
	ms, _ = r.MedicalStateForPlayer(dragger)
	tms, _ = r.MedicalStateForPlayer(target)
	if ms.DraggingTargetID != 0 || tms.DraggedBy != 0 {
		t.Fatalf("drag not released: %+v %+v", ms, tms)
	}
	// Break distance auto-releases.
	teleport(t, r, dragger, 0, 0)
	teleport(t, r, target, 1, 0)
	if err := r.RequestMedicalAction(dragger, protocol.MedicalActionDragToggle, target); err != nil {
		t.Fatalf("re-drag: %v", err)
	}
	teleport(t, r, dragger, 20, 20)
	frames := r.Step()
	ms, _ = r.MedicalStateForPlayer(dragger)
	tms, _ = r.MedicalStateForPlayer(target)
	if ms.DraggingTargetID != 0 || tms.DraggedBy != 0 {
		t.Fatalf("drag not broken by distance: %+v %+v", ms, tms)
	}
	foundRelease := false
	for _, ev := range decodeEvents(t, frames) {
		if ev.Kind == protocol.EventDragChanged && ev.Param1 == 0 {
			foundRelease = true
		}
	}
	if !foundRelease {
		t.Fatal("missing drag release event")
	}
}

func TestRoomConcurrentReviveAndDuplicateNoExploit(t *testing.T) {
	r := medicalTestRoom(t, nil)
	rev1 := joinClassTeam(t, r, TeamBlue, assaultLoadout)
	rev2 := joinClassTeam(t, r, TeamBlue, assaultLoadout)
	victim := joinTeam(t, r, TeamBlue)
	teleport(t, r, rev1, 0, 0)
	teleport(t, r, rev2, 1, 0)
	teleport(t, r, victim, 0, 1)
	r.SetPlayerVitals(victim, 0, 0)
	if err := r.RequestMedicalAction(rev1, protocol.MedicalActionRevive, victim); err != nil {
		t.Fatalf("rev1: %v", err)
	}
	if err := r.RequestMedicalAction(rev2, protocol.MedicalActionRevive, victim); err != nil {
		t.Fatalf("rev2: %v", err)
	}
	// Duplicate/idempotent request does not reset progress or consume bandage.
	if err := r.RequestMedicalAction(rev1, protocol.MedicalActionRevive, victim); err != nil {
		t.Fatalf("rev1 duplicate: %v", err)
	}
	stepTicks(r, 1)
	ms1, _ := r.MedicalStateForPlayer(rev1)
	ms2, _ := r.MedicalStateForPlayer(rev2)
	if ms1.ActionProgress <= 0 || ms2.ActionProgress <= 0 {
		t.Fatalf("progress reset: rev1=%+v rev2=%+v", ms1, ms2)
	}
	if ms1.Bandages != 6 || ms2.Bandages != 6 {
		t.Fatalf("bandage consumed before completion: %d %d", ms1.Bandages, ms2.Bandages)
	}
	frames := stepTicks(r, 5)
	vms, _ := r.MedicalStateForPlayer(victim)
	if vms.Downed || vms.Dead || vms.Health != 50 {
		t.Fatalf("victim state = %+v", vms)
	}
	rev1ms, _ := r.MedicalStateForPlayer(rev1)
	rev2ms, _ := r.MedicalStateForPlayer(rev2)
	consumed := (6 - rev1ms.Bandages) + (6 - rev2ms.Bandages)
	if consumed != 1 {
		t.Fatalf("total bandages consumed = %d, want exactly 1 (rev1=%d rev2=%d)", consumed, rev1ms.Bandages, rev2ms.Bandages)
	}
	if rev1ms.Action != 0 || rev2ms.Action != 0 {
		t.Fatalf("stale revive actions: rev1=%+v rev2=%+v", rev1ms, rev2ms)
	}
	events := decodeEvents(t, frames)
	if eventKinds(events)[protocol.EventPlayerRevived] == 0 {
		t.Fatalf("PlayerRevived event missing")
	}
	// Exactly one PlayerRevived event per listener frame (2 listeners).
	if got, n := eventKinds(events)[protocol.EventPlayerRevived], len(r.sortedRealPlayersLocked()); got != n {
		t.Fatalf("PlayerRevived frames = %d, want %d (one per listener)", got, n)
	}
	// Revive request on already-revived target rejected without consume.
	if err := r.RequestMedicalAction(rev1, protocol.MedicalActionRevive, victim); err == nil {
		t.Fatal("revive alive target must be rejected")
	}
	if r.MedicalRejectCounts()[MedReasonTargetNotDowned] == 0 {
		t.Fatalf("target_not_downed rejects = %+v", r.MedicalRejectCounts())
	}
	// No negative bandages: zero bandage revive rejected.
	rev1ms, _ = r.MedicalStateForPlayer(rev1)
	r.players[rev1].Bandages = 0
	r.SetPlayerVitals(victim, 0, 0)
	if err := r.RequestMedicalAction(rev1, protocol.MedicalActionRevive, victim); err == nil {
		t.Fatal("zero-bandage revive must be rejected")
	}
	if r.players[rev1].Bandages != 0 {
		t.Fatal("bandages went negative")
	}
}

func TestRoomMedicKitSustainedAndPlacedHealing(t *testing.T) {
	r := medicalTestRoom(t, func(c *Config) {
		c.Medical.MedicKitHealPerSecond = 40
		c.Medical.MedicKitCooldownSeconds = 1.0
		c.Medical.MedicKitPlaceHealPerSecond = 60
		c.Medical.MedicKitPlaceDurationSecs = 1.0
	})
	medic := joinClassTeam(t, r, TeamBlue, medicLoadout)
	assault := joinClassTeam(t, r, TeamBlue, assaultLoadout)
	teleport(t, r, medic, 0, 0)
	teleport(t, r, assault, 2, 0)
	// Non-medic rejected.
	if err := r.RequestMedicalAction(assault, protocol.MedicalActionMedicKitUse, 0); err == nil {
		t.Fatal("non-medic kit use must be rejected")
	}
	if r.MedicalRejectCounts()[MedReasonNotMedic] != 1 {
		t.Fatalf("not_medic rejects = %+v", r.MedicalRejectCounts())
	}
	r.SetPlayerVitals(medic, 40, 0)
	r.SetPlayerVitals(assault, 50, 0)
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitUse, 0); err != nil {
		t.Fatalf("medic kit use: %v", err)
	}
	stepTicks(r, 5) // 0.5s at 40/s = 20 HP
	mms, _ := r.MedicalStateForPlayer(medic)
	ams, _ := r.MedicalStateForPlayer(assault)
	if mms.Health != 60 || ams.Health != 70 {
		t.Fatalf("sustained heal states: medic=%d assault=%d, want 60/70", mms.Health, ams.Health)
	}
	// Expires after 0.5s (5 ticks) and enters cooldown.
	if mms.MedicKitActive {
		t.Fatalf("kit should expire after duration: %+v", mms)
	}
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitUse, 0); err == nil {
		t.Fatal("kit cooldown must reject reuse")
	}
	if r.MedicalRejectCounts()[MedReasonCooldown] == 0 {
		t.Fatalf("cooldown rejects = %+v", r.MedicalRejectCounts())
	}
	stepTicks(r, 6)
	// Cap at max health: heal to full and ensure no overshoot beyond maxHealth.
	r.SetPlayerVitals(medic, 95, 0)
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitUse, 0); err != nil {
		t.Fatalf("reactivate kit: %v", err)
	}
	stepTicks(r, 3)
	mms, _ = r.MedicalStateForPlayer(medic)
	if mms.Health != 100 {
		t.Fatalf("sustained heal exceeded/capped wrong: %d", mms.Health)
	}
	_ = r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitUse, 0) // stop

	// Placed healing pack: place, heal teammate in range, expire, cleanup.
	stepTicks(r, 7)
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitPlace, 0); err != nil {
		t.Fatalf("place kit: %v", err)
	}
	kits := r.PlacedKits()
	if len(kits) != 1 || kits[0].OwnerID != medic || kits[0].Health != 100 {
		t.Fatalf("placed kits = %+v", kits)
	}
	// Second place during cooldown rejected; force cooldown 0 -> limit rejected.
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitPlace, 0); err == nil {
		t.Fatal("place cooldown must reject")
	}
	r.players[medic].medicKitPlaceCooldown = 0
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitPlace, 0); err == nil {
		t.Fatal("kit limit must reject")
	}
	if r.MedicalRejectCounts()[MedReasonKitLimit] != 1 {
		t.Fatalf("kit_limit rejects = %+v", r.MedicalRejectCounts())
	}
	r.SetPlayerVitals(assault, 50, 0)
	stepTicks(r, 3) // 0.3s * 60/s = 18 HP
	ams, _ = r.MedicalStateForPlayer(assault)
	if ams.Health != 68 {
		t.Fatalf("placed kit heal = %d, want 68", ams.Health)
	}
	// Move target out of radius: no healing.
	teleport(t, r, assault, 30, 30)
	before := ams.Health
	stepTicks(r, 2)
	ams, _ = r.MedicalStateForPlayer(assault)
	if ams.Health != before {
		t.Fatalf("out-of-range kit healed: %d -> %d", before, ams.Health)
	}
	// Expire after remaining ticks and remove event.
	teleport(t, r, assault, 2, 0)
	frames := stepTicks(r, 8)
	if len(r.PlacedKits()) != 0 {
		t.Fatalf("kit not expired: %+v", r.PlacedKits())
	}
	removed := false
	for _, ev := range decodeEvents(t, frames) {
		if ev.Kind == protocol.EventMedicKitRemoved && ev.Text == "expired" {
			removed = true
		}
	}
	if !removed {
		t.Fatal("missing MedicKitRemoved expired event")
	}
	// Place again and destroy via damage; then place and respawn cleanup.
	r.players[medic].medicKitPlaceCooldown = 0
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitPlace, 0); err != nil {
		t.Fatalf("place again: %v", err)
	}
	kitID := r.PlacedKits()[0].ID
	if !r.DamagePlacedKit(kitID, 50, assault) {
		t.Fatal("damage kit failed")
	}
	if r.PlacedKits()[0].Health != 50 {
		t.Fatalf("damaged kit hp = %d", r.PlacedKits()[0].Health)
	}
	if !r.DamagePlacedKit(kitID, 100, assault) || len(r.PlacedKits()) != 0 {
		t.Fatal("kit not destroyed")
	}
	r.players[medic].medicKitPlaceCooldown = 0
	if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitPlace, 0); err != nil {
		t.Fatalf("place for respawn cleanup: %v", err)
	}
	r.SetPlayerVitals(medic, 0, 0)
	_ = r.RequestMedicalAction(medic, protocol.MedicalActionGiveUp, 0)
	// Respawn after cooldown (0.1s = 1 tick at 10Hz).
	stepTicks(r, 2)
	if err := r.RequestRespawn(medic, "base"); err != nil {
		t.Fatalf("respawn medic: %v", err)
	}
	if len(r.PlacedKits()) != 0 {
		t.Fatalf("kits not cleaned on respawn: %+v", r.PlacedKits())
	}
	mms, _ = r.MedicalStateForPlayer(medic)
	if mms.Health != 100 || mms.Bandages != mms.MaxBandages || mms.MedicKitCooldownMs != 0 || mms.Downed || mms.Dead {
		t.Fatalf("medical state not reset on respawn: %+v", mms)
	}
}

func TestRoomSpawnPointsSquadBeaconVehicleAndProviders(t *testing.T) {
	r := newRulesRoom(t, []mapbake.ControlPoint{
		{ID: "B", Name: "B", Position: mapbake.Vec3{50, 0, 0}, Radius: 10, InitialOwner: "blue"},
	}, func(c *Config) {
		c.Medical.BeaconDemo = true
		c.Medical.VehicleDemo = true
	})
	blueA := joinTeam(t, r, TeamBlue)
	blueB := joinTeam(t, r, TeamBlue)
	red := joinTeam(t, r, TeamRed)
	teleport(t, r, blueA, 0, 0)
	teleport(t, r, blueB, 10, 0)
	teleport(t, r, red, 60, 60)
	// Create a squad and have blueB join.
	if err := r.RequestSquad(blueA, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	sq, _ := r.SquadOf(blueA)
	if err := r.RequestSquad(blueB, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}
	// Register a custom provider (T28/T30 style) kind 9.
	customPos := mapbake.Vec3{-20, r.World().HeightAt(-20, -20), -20}
	r.RegisterSpawnProvider(SpawnProviderFunc{
		ProviderKind: 9,
		Fn: func(ctx SpawnContext) []SpawnOption {
			return []SpawnOption{{
				ID: "custom:test", Kind: 9, Team: ctx.Team, Name: "自定义点",
				Available: true, Pos: customPos, Yaw: 1.25,
			}}
		},
	})
	opts, ok := r.SpawnOptionsForPlayer(blueA)
	if !ok {
		t.Fatal("SpawnOptionsForPlayer failed")
	}
	find := func(id string) SpawnOption {
		for _, opt := range opts {
			if opt.ID == id {
				return opt
			}
		}
		t.Fatalf("spawn option %q missing in %+v", id, opts)
		return SpawnOption{}
	}
	base := find("base")
	if !base.Available || base.Kind != SpawnKindBase {
		t.Fatalf("base option = %+v", base)
	}
	cp := find("cp:B")
	if !cp.Available || cp.Kind != SpawnKindControlPoint || cp.Locked {
		t.Fatalf("cp option = %+v", cp)
	}
	memberID := "squad:" + uintToString(blueB)
	member := find(memberID)
	if !member.Available || member.Kind != SpawnKindSquadMember {
		t.Fatalf("squad option = %+v", member)
	}
	beacon := find("beacon:demo-blue")
	if !beacon.Available || beacon.Kind != SpawnKindBeacon {
		t.Fatalf("beacon option = %+v", beacon)
	}
	vehicle := find("vehicle:demo-blue")
	if !vehicle.Available || vehicle.Kind != SpawnKindVehicle {
		t.Fatalf("vehicle option = %+v", vehicle)
	}
	custom := find("custom:test")
	if !custom.Available || custom.Kind != 9 {
		t.Fatalf("custom option = %+v", custom)
	}
	// Downed squadmate is unavailable with reason.
	r.SetPlayerVitals(blueB, 0, 0)
	opts, _ = r.SpawnOptionsForPlayer(blueA)
	for _, opt := range opts {
		if opt.ID == memberID {
			if opt.Available || opt.Reason != "member_downed" {
				t.Fatalf("downed member option = %+v", opt)
			}
		}
	}
	// Revive blueB; busy (dragging) member unavailable with member_busy.
	r.SetPlayerVitals(blueB, 100, 0)
	r.players[blueB].Move.Pos = mapbake.Vec3{10, r.World().HeightAt(10, 0), 0}
	third := joinTeam(t, r, TeamBlue)
	teleport(t, r, third, 11, 0)
	r.SetPlayerVitals(third, 0, 0)
	if err := r.RequestMedicalAction(blueB, protocol.MedicalActionDragToggle, third); err != nil {
		t.Fatalf("blueB drag: %v", err)
	}
	opts, _ = r.SpawnOptionsForPlayer(blueA)
	for _, opt := range opts {
		if opt.ID == memberID && (opt.Available || opt.Reason != "member_busy") {
			t.Fatalf("busy member option = %+v", opt)
		}
	}
	// Release drag, revive third; combat block config makes member_in_combat.
	_ = r.RequestMedicalAction(blueB, protocol.MedicalActionDragToggle, 0)
	r.players[blueB].LastCombatTick = r.tick
	r.medicalCfg.SquadSpawnCombatBlockSeconds = 5
	opts, _ = r.SpawnOptionsForPlayer(blueA)
	for _, opt := range opts {
		if opt.ID == memberID && (opt.Available || opt.Reason != "member_in_combat") {
			t.Fatalf("combat-block member option = %+v", opt)
		}
	}
	r.medicalCfg.SquadSpawnCombatBlockSeconds = 0
	// Explicit beacon destroyed + vehicle unavailable reasons.
	r.SetSpawnBeacon(SpawnBeacon{ID: "demo-blue", Team: TeamBlue, Pos: beacon.Pos, Yaw: beacon.Yaw})
	r.DamageSpawnBeacon("demo-blue", 999)
	r.SetVehicleSpawnPoints(TeamBlue, []VehicleSpawnPoint{
		{ID: "apc-1", Pos: vehicle.Pos, Yaw: 0.5, Available: false, Reason: "vehicle_destroyed"},
		{ID: "truck-1", Pos: mapbake.Vec3{30, r.World().HeightAt(30, 30), 30}, Yaw: 0.25, Available: true},
	})
	opts, _ = r.SpawnOptionsForPlayer(blueA)
	bopt := find("beacon:demo-blue")
	if bopt.Available || bopt.Reason != "beacon_destroyed" {
		t.Fatalf("destroyed beacon option = %+v", bopt)
	}
	vbad := find("vehicle:apc-1")
	if vbad.Available || vbad.Reason != "vehicle_destroyed" {
		t.Fatalf("unavailable vehicle option = %+v", vbad)
	}
	vgood := find("vehicle:truck-1")
	if !vgood.Available {
		t.Fatalf("available vehicle option = %+v", vgood)
	}
	// Spawn lock on CP rejects with existing reason.
	teleport(t, r, red, 50, 0)
	r.Step()
	_, _ = r.SpawnOptionsForPlayer(blueA)
	// Kill blueA (give up), wait cooldown, then spawn via each provider type.
	r.SetPlayerVitals(blueA, 0, 0)
	_ = r.RequestMedicalAction(blueA, protocol.MedicalActionGiveUp, 0)
	stepTicks(r, 2)
	// CP B locked by red now.
	if err := r.RequestRespawn(blueA, "cp:B"); !errors.Is(err, ErrSpawnLocked) {
		t.Fatalf("locked cp respawn err = %v", err)
	}
	// Squad member spawn succeeds.
	if err := r.RequestRespawn(blueA, memberID); err != nil {
		t.Fatalf("squad spawn: %v", err)
	}
	pos, _ := r.Position(blueA)
	if math.Abs(pos[0]-10) > 1e-6 {
		t.Fatalf("squad spawn pos = %v, want member pos", pos)
	}
	// Kill again and respawn via custom provider -> confirms provider used pose/yaw.
	r.SetPlayerVitals(blueA, 0, 0)
	_ = r.RequestMedicalAction(blueA, protocol.MedicalActionGiveUp, 0)
	stepTicks(r, 2)
	if err := r.RequestRespawn(blueA, "custom:test"); err != nil {
		t.Fatalf("custom spawn: %v", err)
	}
	pos, _ = r.Position(blueA)
	if math.Abs(pos[0]-customPos[0]) > 1e-6 || math.Abs(pos[2]-customPos[2]) > 1e-6 {
		t.Fatalf("custom spawn pos = %v, want %v", pos, customPos)
	}
	// Vehicle and beacon spawn work too.
	for _, spawnID := range []string{"vehicle:truck-1", "beacon:demo-blue"} {
		r.SetPlayerVitals(blueA, 0, 0)
		_ = r.RequestMedicalAction(blueA, protocol.MedicalActionGiveUp, 0)
		stepTicks(r, 2)
		// Beacon is destroyed; restore for beacon test.
		if spawnID == "beacon:demo-blue" {
			r.SetSpawnBeacon(SpawnBeacon{ID: "demo-blue", Team: TeamBlue, Pos: beacon.Pos, Yaw: beacon.Yaw})
		}
		if err := r.RequestRespawn(blueA, spawnID); err != nil {
			t.Fatalf("respawwn %s: %v", spawnID, err)
		}
	}
	// Unavailable provider target rejected and audited with specific reason.
	_ = r.DamageSpawnBeacon("demo-blue", 999)
	r.SetPlayerVitals(blueA, 0, 0)
	_ = r.RequestMedicalAction(blueA, protocol.MedicalActionGiveUp, 0)
	stepTicks(r, 2)
	if err := r.RequestRespawn(blueA, "beacon:demo-blue"); err == nil {
		t.Fatal("destroyed beacon respawn must be rejected")
	}
	if err := r.RequestRespawn(blueA, "vehicle:apc-1"); err == nil {
		t.Fatal("destroyed vehicle respawn must be rejected")
	}
	counts := r.RespawnRejectCounts()
	if counts["beacon_destroyed"] != 1 || counts["vehicle_destroyed"] != 1 {
		t.Fatalf("provider reject counts = %+v", counts)
	}
}

func TestRoomRespawnDelayFiveSeconds(t *testing.T) {
	r := newRulesRoom(t, nil, func(c *Config) {
		c.Rules.RespawnDelaySeconds = 5
	})
	id := joinTeam(t, r, TeamBlue)
	r.SetPlayerVitals(id, 0, 0)
	_ = r.RequestMedicalAction(id, protocol.MedicalActionGiveUp, 0)
	r.Step()
	ms, _ := r.MatchStateForPlayer(id)
	if !ms.Dead || ms.CanRespawn || ms.RespawnRemainingMs == 0 {
		t.Fatalf("dead match state = %+v", ms)
	}
	if ms.RespawnRemainingMs > 5000 || ms.RespawnRemainingMs < 4900 {
		t.Fatalf("respawn remaining = %d ms, want ~5000ms", ms.RespawnRemainingMs)
	}
	if err := r.RequestRespawn(id, "base"); !errors.Is(err, ErrRespawnCooldown) {
		t.Fatalf("early respawn err = %v, want cooldown", err)
	}
	// 5s * 10Hz = 50 ticks; after 49 more ticks still on cooldown, 1 more ready.
	stepTicks(r, 49)
	if err := r.RequestRespawn(id, "base"); !errors.Is(err, ErrRespawnCooldown) {
		t.Fatalf("respawn 1 tick early err = %v", err)
	}
	stepTicks(r, 1)
	if err := r.RequestRespawn(id, "base"); err != nil {
		t.Fatalf("respawn after 50 ticks: %v", err)
	}
}

func TestRoomMedicalFullChainDeterminismAndAudit(t *testing.T) {
	run := func() (*Room, uint32, uint32, uint32) {
		r := medicalTestRoom(t, func(c *Config) {
			c.Medical.MedicKitHealPerSecond = 60
		})
		medic := joinClassTeam(t, r, TeamBlue, medicLoadout)
		assault := joinClassTeam(t, r, TeamBlue, assaultLoadout)
		helper := joinTeam(t, r, TeamBlue)
		teleport(t, r, medic, 0, 0)
		teleport(t, r, assault, 1, 0)
		teleport(t, r, helper, 2, 0)
		// 1) Down assault, 2) drag with medic, 3) revive with helper.
		r.SetPlayerVitals(assault, 0, 0)
		if err := r.RequestMedicalAction(medic, protocol.MedicalActionDragToggle, assault); err != nil {
			t.Fatalf("drag: %v", err)
		}
		stepTicks(r, 1)
		if err := r.RequestMedicalAction(helper, protocol.MedicalActionRevive, assault); err != nil {
			t.Fatalf("revive: %v", err)
		}
		stepTicks(r, 5)
		// 4) self-heal assault, 5) medic kit sustained + placed pack.
		r.SetPlayerVitals(assault, 50, 0)
		if err := r.RequestMedicalAction(assault, protocol.MedicalActionBandageSelf, 0); err != nil {
			t.Fatalf("self bandage: %v", err)
		}
		stepTicks(r, 3)
		r.SetPlayerVitals(medic, 50, 0)
		if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitUse, 0); err != nil {
			t.Fatalf("kit use: %v", err)
		}
		if err := r.RequestMedicalAction(medic, protocol.MedicalActionMedicKitPlace, 0); err != nil {
			t.Fatalf("kit place: %v", err)
		}
		stepTicks(r, 3)
		return r, medic, assault, helper
	}
	r1, medic1, assault1, _ := run()
	r2, _, _, _ := run()
	if d1, d2 := r1.Digest(), r2.Digest(); d1 != d2 {
		t.Fatalf("medical deterministic digest mismatch: %s vs %s", d1, d2)
	}
	am, _ := r1.MedicalStateForPlayer(assault1)
	mm, _ := r1.MedicalStateForPlayer(medic1)
	if am.Downed || am.Dead || am.Health <= 90 || am.Bandages != 5 {
		t.Fatalf("assault post chain = %+v", am)
	}
	if mm.MedicKitActive != true || len(mm.Kits) != 1 || mm.Health < 50 {
		t.Fatalf("medic post chain = %+v", mm)
	}
	// Audit rejects: invalid action / out-of-range / blocked etc.
	if err := r1.RequestMedicalAction(medic1, 99, 0); err == nil {
		t.Fatal("invalid action must reject")
	}
	if r1.MedicalRejectCounts()[MedReasonInvalidAction] != 1 {
		t.Fatalf("invalid_action rejects = %+v", r1.MedicalRejectCounts())
	}
	if len(r1.MedicalRejectLog()) == 0 {
		t.Fatal("medical reject audit log empty")
	}
}
