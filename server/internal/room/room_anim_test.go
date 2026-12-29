package room

import (
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func snapshotEntityAnim(t *testing.T, snap protocol.Snapshot, id uint32) (uint8, bool) {
	t.Helper()
	for _, e := range snap.Entities {
		if e.ID == id {
			return e.Anim, true
		}
	}
	return 0, false
}

func TestPlayerAnimIdleRunFireHitDownedDeathRespawn(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r, shooter, target := setupDuel(t, reg, mapbake.Vec3{0, 0, -10}, func(c *Config) {
		c.TickRate = 60
		c.Rules.RespawnDelaySeconds = 0.01
	})
	r.SetPlayerVitals(target, 100, 0)

	// Idle at rest.
	if anim, ok := snapshotEntityAnim(t, r.Snapshot(), shooter); !ok || anim != AnimIdle {
		t.Fatalf("initial shooter anim = %d ok=%v, want idle(%d)", anim, ok, AnimIdle)
	}

	// Moving -> run (input must be refreshed each tick like a real client).
	for i := uint32(1); i <= 3; i++ {
		submit(t, r, shooter, protocol.ClientInput{Seq: i, ClientTick: i, MoveZ: -1})
		r.Step()
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), shooter); anim != AnimRun {
		t.Fatalf("moving shooter anim = %d, want run(%d)", anim, AnimRun)
	}
	// Stop -> back to idle once velocity settles.
	stopSeq := uint32(4)
	for i := 0; i < 120; i++ {
		submit(t, r, shooter, protocol.ClientInput{Seq: stopSeq, ClientTick: stopSeq})
		stopSeq++
		r.Step()
		if anim, _ := snapshotEntityAnim(t, r.Snapshot(), shooter); anim == AnimIdle {
			break
		}
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), shooter); anim != AnimIdle {
		t.Fatalf("stopped shooter anim = %d, want idle(%d)", anim, AnimIdle)
	}

	// Fire edge -> fire hold, then decays back to idle without extra input.
	if !r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0) ||
		!r.TeleportPlayer(target, mapbake.Vec3{0, 0, -10}, 0, 0) {
		t.Fatal("teleport failed")
	}
	submit(t, r, shooter, protocol.ClientInput{
		Seq: stopSeq, ClientTick: stopSeq, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire,
	})
	stopSeq++
	frames := r.Step()
	evs := decodeEvents(t, frames)
	if eventKinds(evs)[protocol.EventShotFired] == 0 {
		t.Fatal("expected ShotFired event")
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), shooter); anim != AnimFire {
		t.Fatalf("shooting shooter anim = %d, want fire(%d)", anim, AnimFire)
	}

	// Single shot: wait for the projectile damage event (projectile may hit on
	// the fire tick or a few ticks later).
	hit := false
	scan := func(events []protocol.Event) {
		for _, ev := range events {
			if ev.Kind == protocol.EventCombatDamage && ev.TargetID == target && ev.Value > 0 {
				hit = true
			}
		}
	}
	scan(evs)
	for i := 0; i < 120 && !hit; i++ {
		submit(t, r, shooter, protocol.ClientInput{Seq: stopSeq, ClientTick: stopSeq})
		stopSeq++
		scan(decodeEvents(t, r.Step()))
	}
	if !hit {
		t.Fatal("expected target damage")
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), target); anim != AnimHit {
		t.Fatalf("damaged target anim = %d, want hit(%d)", anim, AnimHit)
	}
	// Fire hold expires: shooter returns to idle (after >0.2s of no fire).
	for i := 0; i < 15; i++ {
		submit(t, r, shooter, protocol.ClientInput{Seq: stopSeq, ClientTick: stopSeq})
		stopSeq++
		r.Step()
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), shooter); anim != AnimIdle {
		t.Fatalf("shooter anim after fire hold = %d, want idle(%d)", anim, AnimIdle)
	}
	// Hit hold expires as well.
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), target); anim != AnimIdle {
		t.Fatalf("target anim after hit hold = %d, want idle(%d)", anim, AnimIdle)
	}

	// Downed (HP 0) -> downed state; give up -> death; respawn -> idle.
	if !r.SetPlayerVitals(target, 0, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), target); anim != AnimDowned {
		t.Fatalf("downed target anim = %d, want downed(%d)", anim, AnimDowned)
	}
	if err := r.RequestMedicalAction(target, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("GiveUp: %v", err)
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), target); anim != AnimDeath {
		t.Fatalf("dead target anim = %d, want death(%d)", anim, AnimDeath)
	}
	for i := 0; i < 30; i++ {
		r.Step()
	}
	if err := r.RequestRespawn(target, "base"); err != nil {
		t.Fatalf("Respawn: %v", err)
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), target); anim != AnimIdle {
		t.Fatalf("respawned target anim = %d, want idle(%d)", anim, AnimIdle)
	}
}

func TestBotFireSetsFireAnimAndHumanSnapshotSyncs(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	r := newCombatRoom(t, reg, nil, nil)
	bot, err := r.AddBot(TeamRed)
	if err != nil {
		t.Fatalf("AddBot: %v", err)
	}
	human, err := r.Join()
	if err != nil {
		t.Fatalf("Join: %v", err)
	}
	teleport(t, r, bot, 0, 0)
	teleport(t, r, human, 0, -8)
	r.SetPlayerVitals(human, 200, 100)

	// First snapshot is a keyframe baseline for the human listener.
	var baseline *protocol.Snapshot
	for i := 0; i < 12 && baseline == nil; i++ {
		for _, f := range r.Step() {
			if f.PlayerID != human || protocol.MessageTypeOf(f.Data) != protocol.MessageSnapshot {
				continue
			}
			snap, decErr := protocol.DecodeSnapshot(f.Data, nil)
			if decErr != nil {
				t.Fatalf("decode keyframe: %v", decErr)
			}
			baseline = &snap
			r.AckSnapshot(human, snap.Tick, false)
		}
	}
	if baseline == nil {
		t.Fatal("no initial keyframe for human")
	}

	botFired := false
	for i := 0; i < 900 && !botFired; i++ {
		evs := decodeEvents(t, r.Step())
		for _, ev := range evs {
			if ev.Kind == protocol.EventShotFired && ev.ActorID == bot {
				botFired = true
			}
		}
	}
	if !botFired {
		t.Fatal("bot never fired")
	}
	if anim, _ := snapshotEntityAnim(t, r.Snapshot(), bot); anim != AnimFire {
		t.Fatalf("bot anim after firing = %d, want fire(%d)", anim, AnimFire)
	}

	// Decode delta/keyframe snapshots sent to the human listener and verify
	// the bot's fire animation crosses the wire (existing 8-bit Anim field).
	sawBotFire := false
	for i := 0; i < 20 && !sawBotFire; i++ {
		for _, f := range r.Step() {
			if f.PlayerID != human || protocol.MessageTypeOf(f.Data) != protocol.MessageSnapshot {
				continue
			}
			onWire, decErr := protocol.DecodeSnapshot(f.Data, baseline)
			if decErr != nil {
				t.Fatalf("decode snapshot: %v", decErr)
			}
			baseline = &onWire
			r.AckSnapshot(human, onWire.Tick, false)
			if anim, ok := snapshotEntityAnim(t, onWire, bot); ok && anim == AnimFire {
				sawBotFire = true
			}
		}
	}
	if !sawBotFire {
		t.Fatal("human listener never received bot Anim=fire in snapshot")
	}
}
