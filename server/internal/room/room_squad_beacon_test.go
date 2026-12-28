package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func beaconTestRoom(t *testing.T, mutate func(*Config)) *Room {
	t.Helper()
	return newRulesRoom(t, nil, func(c *Config) {
		c.Medical.SquadBeaconCooldownSeconds = 2
		c.Medical.SquadBeaconHealth = 100
		c.Medical.SquadBeaconPlaceRange = 5
		c.Medical.SquadBeaconLifetimeSeconds = 0
		if mutate != nil {
			mutate(c)
		}
	})
}

func placeReq(x, z float64, hasPos bool) protocol.BeaconRequest {
	y := 0.0
	if hasPos {
		// y is snapped to terrain by the server; pass a finite value.
		y = 0
	}
	return protocol.BeaconRequest{Action: protocol.BeaconActionPlace, HasPos: hasPos, PosX: x, PosY: y, PosZ: z}
}

func decodeEventsFromFrames(t *testing.T, frames []Outbound) []protocol.Event {
	t.Helper()
	var out []protocol.Event
	for _, f := range frames {
		if len(f.Data) == 0 || protocol.MessageTypeOf(f.Data) != protocol.MessageEvent {
			continue
		}
		ev, err := protocol.DecodeEvent(f.Data)
		if err != nil {
			t.Fatalf("decode event: %v", err)
		}
		out = append(out, ev)
	}
	return out
}

func hasBeaconEventKind(events []protocol.Event, kind protocol.EventKind) bool {
	for _, ev := range events {
		if ev.Kind == kind {
			return true
		}
	}
	return false
}

func TestRoomSquadBeaconLeaderOnlyAnyClassAndAudit(t *testing.T) {
	r := beaconTestRoom(t, nil)
	// Leader is a Medic (any class may be squad leader).
	leader := joinClassTeam(t, r, TeamBlue, medicLoadout)
	member := joinTeam(t, r, TeamBlue)
	red := joinTeam(t, r, TeamRed)
	teleport(t, r, leader, 0, 0)
	teleport(t, r, member, 2, 0)
	teleport(t, r, red, 20, 20)
	if err := r.RequestSquad(leader, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	sq, _ := r.SquadOf(leader)
	if err := r.RequestSquad(member, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}

	// Non-leader member rejected + audited + denied event.
	if err := r.RequestSquadBeacon(member, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err == nil {
		t.Fatal("non-leader must not place beacon")
	}
	// No squad rejected.
	if err := r.RequestSquadBeacon(red, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err == nil {
		t.Fatal("player without squad must not place beacon")
	}
	counts := r.BeaconRejectCounts()
	if counts["not_leader"] != 1 || counts["not_in_squad"] != 1 {
		t.Fatalf("beacon reject counts = %+v", counts)
	}
	if len(r.SquadBeacons()) != 0 {
		t.Fatal("rejected requests must not create a beacon")
	}
	events := decodeEventsFromFrames(t, stepTicks(r, 1))
	denied := 0
	for _, ev := range events {
		if ev.Kind == protocol.EventBeaconDenied && ev.Text == "not_leader" {
			denied++
		}
	}
	if denied == 0 {
		t.Fatalf("expected not_leader denied event, got %+v", events)
	}

	// Leader (Medic) can place; placed event is broadcast.
	if err := r.RequestSquadBeacon(leader, placeReq(0, 0, false)); err != nil {
		t.Fatalf("leader place: %v", err)
	}
	beacons := r.SquadBeacons()
	if len(beacons) != 1 || beacons[0].Team != TeamBlue || beacons[0].OwnerID != leader || beacons[0].SquadID != sq.ID {
		t.Fatalf("beacons = %+v", beacons)
	}
	if beacons[0].MaxHealth != 100 || beacons[0].Health != 100 {
		t.Fatalf("beacon health = %+v", beacons[0])
	}
	events = decodeEventsFromFrames(t, stepTicks(r, 1))
	if !hasBeaconEventKind(events, protocol.EventBeaconPlaced) {
		t.Fatalf("missing BeaconPlaced event: %+v", events)
	}
	// Dead/downed leader rejected.
	r.SetPlayerVitals(leader, 0, 0)
	if err := r.RequestSquadBeacon(leader, placeReq(0, 0, false)); err == nil {
		t.Fatal("downed leader must not place")
	}
	_ = r.RequestMedicalAction(leader, protocol.MedicalActionGiveUp, 0)
	if err := r.RequestSquadBeacon(leader, placeReq(0, 0, false)); err == nil {
		t.Fatal("dead leader must not place")
	}
	counts = r.BeaconRejectCounts()
	if counts["downed"] != 1 || counts["dead"] != 1 {
		t.Fatalf("dead/downed reject counts = %+v", counts)
	}
}

func TestRoomSquadBeaconValidationPositionAndState(t *testing.T) {
	world := syntheticRulesWorld(t, 200, nil)
	// Add a static box at (10.2..11, 10.2..11) to exercise collision rejection.
	if err := world.AddBox(mapbake.StaticBox{
		ID: "block-box", Min: mapbake.Vec3{10.2, 0, 10.2}, Max: mapbake.Vec3{11, 3, 11},
	}); err != nil {
		t.Fatalf("AddBox: %v", err)
	}
	r := newTestRoom(t, world, 1, func(c *Config) {
		c.TickRate = 10
		c.Medical.SquadBeaconCooldownSeconds = 2
		c.Medical.SquadBeaconPlaceRange = 5
	})
	leader := joinTeam(t, r, TeamBlue)
	teleport(t, r, leader, 10, 10)
	if err := r.RequestSquad(leader, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	// Invalid action.
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: 9}); err == nil {
		t.Fatal("invalid action must be rejected")
	}
	// Out of range.
	if err := r.RequestSquadBeacon(leader, placeReq(30, 10, true)); err == nil {
		t.Fatal("out of range must be rejected")
	}
	// Out of bounds (within place range, beyond playable bounds).
	teleport(t, r, leader, 99, 0)
	if err := r.RequestSquadBeacon(leader, placeReq(100, 0, true)); err == nil {
		t.Fatal("out of bounds must be rejected")
	}
	// Blocked collision.
	teleport(t, r, leader, 10, 9)
	if err := r.RequestSquadBeacon(leader, placeReq(10.6, 10.6, true)); err == nil {
		t.Fatal("blocked position must be rejected")
	}
	// Non-finite position.
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace, HasPos: true, PosX: math.NaN(), PosZ: 9}); err == nil {
		t.Fatal("non-finite position must be rejected")
	}
	counts := r.BeaconRejectCounts()
	for _, reason := range []string{"invalid_action", "out_of_range", "out_of_bounds", "blocked", "invalid_position"} {
		if counts[reason] != 1 {
			t.Fatalf("reject count[%s] = %d, counts=%+v", reason, counts[reason], counts)
		}
	}
	// Valid placement at leader current position snaps to terrain and yaw.
	r.TeleportPlayer(leader, mapbake.Vec3{5, 5, 5}, 0.75, 0)
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatalf("valid placement: %v", err)
	}
	b := r.SquadBeacons()[0]
	if math.Abs(b.Pos[0]-5) > 1e-9 || math.Abs(b.Pos[2]-5) > 1e-9 || math.Abs(b.Pos[1]-r.World().HeightAt(5, 5)) > 1e-9 || math.Abs(b.Yaw-0.75) > 1e-9 {
		t.Fatalf("beacon pos/yaw = %+v", b)
	}
	_ = r.RequestSquadBeacon(leader, placeReq(5, 5, true))
	if r.BeaconRejectCounts()["beacon_exists"] != 1 {
		t.Fatalf("duplicate placement must be rejected with beacon_exists: %+v", r.BeaconRejectCounts())
	}
}

func TestRoomSquadBeaconUniqueCooldownDestroyAndSync(t *testing.T) {
	r := beaconTestRoom(t, nil)
	leader := joinTeam(t, r, TeamBlue)
	mate := joinTeam(t, r, TeamBlue)
	enemy := joinTeam(t, r, TeamRed)
	otherBlue := joinTeam(t, r, TeamBlue)
	teleport(t, r, leader, 0, 0)
	teleport(t, r, mate, 2, 0)
	teleport(t, r, enemy, 30, 30)
	teleport(t, r, otherBlue, 40, 40)
	_ = r.RequestSquad(leader, protocol.SquadActionCreate, "")
	sq, _ := r.SquadOf(leader)
	_ = r.RequestSquad(mate, protocol.SquadActionJoin, sq.ID)
	// Other blue squad can also place its own beacon (1 per squad, not per team).
	_ = r.RequestSquad(otherBlue, protocol.SquadActionCreate, "")

	beforeTickets := r.MatchResult()
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatalf("place: %v", err)
	}
	afterTickets := r.MatchResult()
	if beforeTickets.BlueTickets != afterTickets.BlueTickets || beforeTickets.RedTickets != afterTickets.RedTickets {
		t.Fatalf("beacon placement must not affect tickets / squad points economy")
	}
	id := r.SquadBeacons()[0].ID
	// Same squad second beacon rejected.
	if err := r.RequestSquadBeacon(leader, placeReq(0, 0, false)); err == nil || r.BeaconRejectCounts()["beacon_exists"] != 1 {
		t.Fatalf("second beacon err=%v counts=%+v", err, r.BeaconRejectCounts())
	}
	// Other squad may place independently.
	if err := r.RequestSquadBeacon(otherBlue, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatalf("other squad place: %v", err)
	}
	if len(r.SquadBeacons()) != 2 {
		t.Fatalf("expected 2 beacons, got %+v", r.SquadBeacons())
	}
	// All clients (including enemy) observe the beacon state.
	for _, pid := range []uint32{leader, mate, enemy, otherBlue} {
		st, ok := r.BeaconStateForPlayer(pid)
		if !ok || len(st.Beacons) != 2 {
			t.Fatalf("player %d beacon state = %+v ok=%v", pid, st, ok)
		}
		found := false
		for _, b := range st.Beacons {
			if b.ID == id && b.Health == 100 && b.MaxHealth == 100 && b.Team == uint32(TeamBlue) {
				found = true
			}
		}
		if !found {
			t.Fatalf("player %d missing beacon info in %+v", pid, st.Beacons)
		}
	}
	// Cooldown state for leader: active cooldown 2s = 2000ms at 10Hz.
	lst, _ := r.BeaconStateForPlayer(leader)
	if lst.CooldownRemainingMs == 0 || lst.CooldownTotalMs != 2000 || lst.CanPlace || !lst.HasActiveBeacon || lst.ActiveBeaconID != id {
		t.Fatalf("leader beacon state after place = %+v", lst)
	}
	// Member cannot place; enemy can see but not own.
	mst, _ := r.BeaconStateForPlayer(mate)
	if mst.CanPlace || !mst.HasActiveBeacon || mst.ActiveBeaconID != id {
		t.Fatalf("member beacon state = %+v", mst)
	}

	// Partial damage updates HP and all clients see it.
	r.DamageSpawnBeacon(id, 30)
	for _, pid := range []uint32{leader, enemy} {
		st, _ := r.BeaconStateForPlayer(pid)
		hp := uint32(0)
		for _, b := range st.Beacons {
			if b.ID == id {
				hp = b.Health
			}
		}
		if hp != 70 {
			t.Fatalf("player %d beacon HP = %d, want 70", pid, hp)
		}
	}
	events := decodeEventsFromFrames(t, stepTicks(r, 1))
	if !hasBeaconEventKind(events, protocol.EventBeaconDamaged) {
		t.Fatalf("missing BeaconDamaged event: %+v", events)
	}
	// Destruction removes beacon, syncs removed state and restarts cooldown.
	stepTicks(r, 9) // 1s elapsed; remaining cooldown from placement is 1s.
	if !r.DamageSpawnBeacon(id, 999) {
		t.Fatal("destroy beacon failed")
	}
	for _, pid := range []uint32{leader, mate, enemy} {
		st, _ := r.BeaconStateForPlayer(pid)
		for _, b := range st.Beacons {
			if b.ID == id {
				t.Fatalf("player %d still sees destroyed beacon", pid)
			}
		}
		if pid == leader {
			if st.HasActiveBeacon || st.ActiveBeaconID != "" || st.CanPlace {
				t.Fatalf("destroyed beacon state = %+v", st)
			}
			// Destruction restarts the full 2s cooldown.
			if st.CooldownRemainingMs != 2000 {
				t.Fatalf("cooldown after destruction = %d ms, want 2000", st.CooldownRemainingMs)
			}
		}
	}
	events = decodeEventsFromFrames(t, stepTicks(r, 1))
	if !hasBeaconEventKind(events, protocol.EventBeaconDestroyed) {
		t.Fatalf("missing BeaconDestroyed event: %+v", events)
	}
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err == nil {
		t.Fatal("cooldown after destruction must block placement")
	}
	// 19 more ticks after destruction (1 tick already stepped) still cooling.
	stepTicks(r, 18)
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err == nil {
		t.Fatal("cooldown still active at 19 ticks")
	}
	stepTicks(r, 1)
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatalf("place after cooldown: %v", err)
	}
	if len(r.SquadBeacons()) != 2 {
		t.Fatalf("replacement beacon not created: %+v", r.SquadBeacons())
	}

	// Default config is 2 minutes (120s).
	if medical.DefaultConfig().SquadBeaconCooldownSeconds != 120 {
		t.Fatalf("default beacon cooldown = %v, want 120s", medical.DefaultConfig().SquadBeaconCooldownSeconds)
	}
	defaultRoom := newRulesRoom(t, nil, nil)
	dl := joinTeam(t, defaultRoom, TeamBlue)
	teleport(t, defaultRoom, dl, 0, 0)
	_ = defaultRoom.RequestSquad(dl, protocol.SquadActionCreate, "")
	if err := defaultRoom.RequestSquadBeacon(dl, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatalf("default cooldown place: %v", err)
	}
	dst, _ := defaultRoom.BeaconStateForPlayer(dl)
	if dst.CooldownTotalMs != 120000 || dst.CooldownRemainingMs != 120000 {
		t.Fatalf("default beacon cooldown state = %+v, want 120000ms", dst)
	}
}

func TestRoomSquadBeaconCleanupRules(t *testing.T) {
	// Leader death preserves the beacon; leader leave transfers leadership and
	// keeps the squad-owned beacon; last member leaving disbanding removes it.
	r := beaconTestRoom(t, nil)
	leader := joinTeam(t, r, TeamBlue)
	mate := joinTeam(t, r, TeamBlue)
	teleport(t, r, leader, 0, 0)
	teleport(t, r, mate, 3, 0)
	_ = r.RequestSquad(leader, protocol.SquadActionCreate, "")
	sq, _ := r.SquadOf(leader)
	_ = r.RequestSquad(mate, protocol.SquadActionJoin, sq.ID)
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatal(err)
	}
	id := r.SquadBeacons()[0].ID

	// Owner death (give up) does not remove the beacon.
	r.SetPlayerVitals(leader, 0, 0)
	_ = r.RequestMedicalAction(leader, protocol.MedicalActionGiveUp, 0)
	stepTicks(r, 2)
	if len(r.SquadBeacons()) != 1 {
		t.Fatal("owner death must not remove beacon")
	}
	// Leader leaves -> leadership transfers to mate; beacon persists, member
	// (new leader) still cannot place (beacon exists + cooldown).
	if err := r.RequestSquad(leader, protocol.SquadActionLeave, ""); err != nil {
		t.Fatal(err)
	}
	newSq, ok := r.SquadOf(mate)
	if !ok || newSq.LeaderID != mate {
		t.Fatalf("leader transfer failed: %+v ok=%v", newSq, ok)
	}
	if len(r.SquadBeacons()) != 1 {
		t.Fatal("leader leave with remaining members must keep squad beacon")
	}
	if err := r.RequestSquadBeacon(mate, placeReq(3, 0, false)); err == nil {
		t.Fatal("new leader cannot place while squad beacon exists")
	}
	// Last member leaves -> squad disbanded -> beacon removed + event.
	if err := r.RequestSquad(mate, protocol.SquadActionLeave, ""); err != nil {
		t.Fatal(err)
	}
	if len(r.SquadBeacons()) != 0 {
		t.Fatalf("disbanded squad beacon remains: %+v", r.SquadBeacons())
	}
	events := decodeEventsFromFrames(t, stepTicks(r, 1))
	removed := false
	for _, ev := range events {
		if ev.Kind == protocol.EventBeaconRemoved && ev.Text == id && ev.Param2 == 2 {
			removed = true
		}
	}
	if !removed {
		t.Fatalf("missing squad_disbanded BeaconRemoved event: %+v", events)
	}

	// Disconnect cleanup also removes beacon when squad disbands.
	r2 := beaconTestRoom(t, nil)
	a := joinTeam(t, r2, TeamBlue)
	teleport(t, r2, a, 0, 0)
	_ = r2.RequestSquad(a, protocol.SquadActionCreate, "")
	if err := r2.RequestSquadBeacon(a, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatal(err)
	}
	r2.Leave(a)
	if len(r2.SquadBeacons()) != 0 {
		t.Fatal("leave/disconnect must remove beacon of disbanded squad")
	}

	// Leader change via disconnect of leader with remaining member keeps beacon.
	r3 := beaconTestRoom(t, nil)
	l3 := joinTeam(t, r3, TeamBlue)
	m3 := joinTeam(t, r3, TeamBlue)
	teleport(t, r3, l3, 0, 0)
	teleport(t, r3, m3, 4, 0)
	_ = r3.RequestSquad(l3, protocol.SquadActionCreate, "")
	sq3, _ := r3.SquadOf(l3)
	_ = r3.RequestSquad(m3, protocol.SquadActionJoin, sq3.ID)
	if err := r3.RequestSquadBeacon(l3, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatal(err)
	}
	r3.Leave(l3)
	if len(r3.SquadBeacons()) != 1 {
		t.Fatal("leader disconnect with remaining members keeps beacon")
	}
	sq3b, _ := r3.SquadOf(m3)
	if sq3b.LeaderID != m3 {
		t.Fatalf("leadership should transfer on disconnect: %+v", sq3b)
	}

	// Natural lifetime expiry removes the beacon with reason code 1.
	r4 := beaconTestRoom(t, func(c *Config) {
		c.Medical.SquadBeaconLifetimeSeconds = 1
	})
	l4 := joinTeam(t, r4, TeamBlue)
	teleport(t, r4, l4, 0, 0)
	_ = r4.RequestSquad(l4, protocol.SquadActionCreate, "")
	if err := r4.RequestSquadBeacon(l4, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatal(err)
	}
	expID := r4.SquadBeacons()[0].ID
	events = decodeEventsFromFrames(t, stepTicks(r4, 10))
	expired := false
	for _, ev := range events {
		if ev.Kind == protocol.EventBeaconRemoved && ev.Text == expID && ev.Param2 == 1 {
			expired = true
		}
	}
	if !expired || len(r4.SquadBeacons()) != 0 {
		t.Fatalf("beacon lifetime expiry failed: events=%+v beacons=%+v", events, r4.SquadBeacons())
	}
}

func TestRoomSquadBeaconDestroyByWeaponAndExplosion(t *testing.T) {
	// Bullet destruction: enemy shoots the beacon at close range.
	r := beaconTestRoom(t, nil)
	leader := joinTeam(t, r, TeamBlue)
	enemy := joinTeam(t, r, TeamRed)
	teleport(t, r, leader, 0, 0)
	teleport(t, r, enemy, 0, 5)
	_ = r.RequestSquad(leader, protocol.SquadActionCreate, "")
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatal(err)
	}
	id := r.SquadBeacons()[0].ID
	// Move leader away so the bullet hits the beacon, not the leader.
	teleport(t, r, leader, 20, 20)
	r.TeleportPlayer(enemy, mapbake.Vec3{0, r.World().HeightAt(0, 5), 5}, 0, -0.12)
	// Fire a burst of inputs and collect streamed events.
	seq := uint32(0)
	var events []protocol.Event
	for i := 0; i < 60; i++ {
		seq++
		if err := r.SubmitInput(enemy, protocol.ClientInput{
			Seq: seq, ClientTick: seq * 2, Yaw: 0, Pitch: -0.12,
			Buttons: protocol.ButtonFire | protocol.ButtonADS,
		}); err != nil {
			// Input queue may be full; step to drain.
		}
		events = append(events, decodeEventsFromFrames(t, r.Step())...)
		if len(r.SquadBeacons()) == 0 {
			break
		}
	}
	if len(r.SquadBeacons()) != 0 {
		t.Fatalf("enemy bullets did not destroy beacon: %+v", r.SquadBeacons())
	}
	destroyed := false
	for _, ev := range events {
		if ev.Kind == protocol.EventBeaconDestroyed && ev.Text == id && ev.ActorID == enemy {
			destroyed = true
		}
	}
	if !destroyed {
		t.Fatalf("missing BeaconDestroyed from weapon: %+v", events)
	}

	// Explosion destruction with falloff/LOS.
	r2 := beaconTestRoom(t, nil)
	l2 := joinTeam(t, r2, TeamBlue)
	e2 := joinTeam(t, r2, TeamRed)
	teleport(t, r2, l2, 0, 0)
	teleport(t, r2, e2, 20, 20)
	_ = r2.RequestSquad(l2, protocol.SquadActionCreate, "")
	if err := r2.RequestSquadBeacon(l2, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatal(err)
	}
	bid := r2.SquadBeacons()[0].ID
	center := mapbake.Vec3{0, 0.8, 0}
	// Far small-radius explosion does not damage.
	_ = r2.ApplyExplosion(mapbake.Vec3{0, 0.8, 8}, destruction.ExplosionParams{Radius: 2, Damage: 200}, e2)
	if len(r2.SquadBeacons()) != 1 || r2.SquadBeacons()[0].Health != 100 {
		t.Fatalf("far explosion should not damage beacon: %+v", r2.SquadBeacons())
	}
	exEvents := r2.ApplyExplosion(center, destruction.ExplosionParams{Radius: 6, Damage: 300}, e2)
	destroyedEv := false
	for _, ev := range exEvents {
		if ev.Kind == protocol.EventBeaconDestroyed && ev.Text == bid && ev.ActorID == e2 {
			destroyedEv = true
		}
	}
	if len(r2.SquadBeacons()) != 0 || !destroyedEv {
		t.Fatalf("explosion did not destroy beacon: beacons=%+v events=%+v", r2.SquadBeacons(), exEvents)
	}

	// RPG explosion also destroys beacons.
	r3 := beaconTestRoom(t, nil)
	l3 := joinTeam(t, r3, TeamBlue)
	e3 := joinTeam(t, r3, TeamRed)
	teleport(t, r3, l3, 0, 0)
	teleport(t, r3, e3, 20, 20)
	_ = r3.RequestSquad(l3, protocol.SquadActionCreate, "")
	if err := r3.RequestSquadBeacon(l3, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatal(err)
	}
	r3.explodeRPGLocked(e3, TeamRed, "heat", mapbake.Vec3{0, 0.8, 0})
	if len(r3.SquadBeacons()) != 0 {
		t.Fatalf("RPG explosion did not destroy beacon: %+v", r3.SquadBeacons())
	}
}

func TestRoomSquadBeaconSpawnIntegrationAndEnemyRejection(t *testing.T) {
	r := beaconTestRoom(t, nil)
	leader := joinTeam(t, r, TeamBlue)
	mate := joinTeam(t, r, TeamBlue)
	enemy := joinTeam(t, r, TeamRed)
	otherSquadMate := joinTeam(t, r, TeamBlue)
	teleport(t, r, leader, 0, 0)
	teleport(t, r, mate, 2, 0)
	teleport(t, r, enemy, 30, 30)
	teleport(t, r, otherSquadMate, 40, 40)
	_ = r.RequestSquad(leader, protocol.SquadActionCreate, "")
	sq, _ := r.SquadOf(leader)
	_ = r.RequestSquad(mate, protocol.SquadActionJoin, sq.ID)
	_ = r.RequestSquad(otherSquadMate, protocol.SquadActionCreate, "")
	if err := r.RequestSquadBeacon(leader, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
		t.Fatal(err)
	}
	beacon := r.SquadBeacons()[0]
	spawnID := "beacon:" + beacon.ID

	// Own squad members see the beacon spawn option; enemies/other squads don't.
	for _, pid := range []uint32{leader, mate} {
		opts, _ := r.SpawnOptionsForPlayer(pid)
		found := false
		for _, opt := range opts {
			if opt.ID == spawnID {
				found = true
				if opt.Kind != SpawnKindBeacon || !opt.Available || opt.Team != TeamBlue || opt.Pos[0] != beacon.Pos[0] || opt.Pos[2] != beacon.Pos[2] {
					t.Fatalf("beacon option for %d = %+v", pid, opt)
				}
			}
		}
		if !found {
			t.Fatalf("squad member %d missing beacon option", pid)
		}
	}
	for _, pid := range []uint32{enemy, otherSquadMate} {
		opts, _ := r.SpawnOptionsForPlayer(pid)
		for _, opt := range opts {
			if opt.ID == spawnID {
				t.Fatalf("outsider %d must not see beacon option: %+v", pid, opt)
			}
		}
	}

	// Mate dies, waits 5s-like cooldown (0.1s=1 tick in test rules), respawns
	// at the beacon; beacon persists for future respawns.
	r.SetPlayerVitals(mate, 0, 0)
	_ = r.RequestMedicalAction(mate, protocol.MedicalActionGiveUp, 0)
	stepTicks(r, 1)
	if err := r.RequestRespawn(mate, spawnID); !errors.Is(err, ErrRespawnCooldown) {
		t.Fatalf("early beacon respawn err = %v, want cooldown", err)
	}
	stepTicks(r, 1)
	if err := r.RequestRespawn(mate, spawnID); err != nil {
		t.Fatalf("beacon respawn: %v", err)
	}
	pos, _ := r.Position(mate)
	if math.Abs(pos[0]-beacon.Pos[0]) > 1e-6 || math.Abs(pos[2]-beacon.Pos[2]) > 1e-6 {
		t.Fatalf("Mate respawn pos=%v want beacon %v", pos, beacon.Pos)
	}
	if len(r.SquadBeacons()) != 1 {
		t.Fatal("respawn must not consume beacon")
	}

	// Squad member spawn works for teammate.
	r2 := r
	r2.SetPlayerVitals(mate, 0, 0)
	_ = r2.RequestMedicalAction(mate, protocol.MedicalActionGiveUp, 0)
	stepTicks(r2, 2)
	memberSpawnID := "squad:" + uintToString(leader)
	if err := r2.RequestRespawn(mate, memberSpawnID); err != nil {
		t.Fatalf("squad member respawn: %v", err)
	}

	// Enemy and other-squad blue cannot spawn on beacon or squad member.
	r2.SetPlayerVitals(enemy, 0, 0)
	_ = r2.RequestMedicalAction(enemy, protocol.MedicalActionGiveUp, 0)
	r2.SetPlayerVitals(otherSquadMate, 0, 0)
	_ = r2.RequestMedicalAction(otherSquadMate, protocol.MedicalActionGiveUp, 0)
	stepTicks(r2, 2)
	if err := r2.RequestRespawn(enemy, spawnID); !errors.Is(err, ErrSpawnUnavailable) {
		t.Fatalf("enemy beacon respawn err = %v, want ErrSpawnUnavailable", err)
	}
	var sue *SpawnUnavailableError
	if !errors.As(func() error { return r2.RequestRespawn(enemy, "squad:"+uintToString(mate)) }(), &sue) || sue.Reason != "not_squad_member" {
		t.Fatalf("enemy squad member spawn reason = %+v", sue)
	}
	if err := r2.RequestRespawn(otherSquadMate, spawnID); !errors.Is(err, ErrSpawnUnavailable) {
		t.Fatalf("other squad beacon err = %v", err)
	}
	counts := r2.RespawnRejectCounts()
	if counts["beacon_not_owned"] != 2 || counts["not_squad_member"] != 1 {
		t.Fatalf("respawn reject counts = %+v", counts)
	}
	// Enemy still alive check? give up killed enemy; no spawn happened.
	if err := r2.RequestRespawn(enemy, "base"); err != nil {
		t.Fatalf("enemy base respawn: %v", err)
	}
}

func TestRoomSquadBeaconDeterminismDigest(t *testing.T) {
	build := func(destroy bool) string {
		r := beaconTestRoom(t, nil)
		l := joinTeam(t, r, TeamBlue)
		m := joinTeam(t, r, TeamBlue)
		teleport(t, r, l, 0, 0)
		teleport(t, r, m, 2, 0)
		_ = r.RequestSquad(l, protocol.SquadActionCreate, "")
		sq, _ := r.SquadOf(l)
		_ = r.RequestSquad(m, protocol.SquadActionJoin, sq.ID)
		if err := r.RequestSquadBeacon(l, protocol.BeaconRequest{Action: protocol.BeaconActionPlace}); err != nil {
			t.Fatalf("place: %v", err)
		}
		if destroy {
			r.DamageSpawnBeacon(r.SquadBeacons()[0].ID, 30)
		}
		stepTicks(r, 15)
		return r.Digest()
	}
	a := build(false)
	b := build(false)
	c := build(true)
	if a != b {
		t.Fatalf("same beacon inputs produced different digests:\n%s\n%s", a, b)
	}
	if a == c {
		t.Fatal("different beacon damage state must change digest")
	}
}
