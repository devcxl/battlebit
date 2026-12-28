package game_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/room"
)

// findOpenBeaconArea finds a clear open spot on the actual map with a clear
// line to (x, z+5) for the shooting test.
func findOpenBeaconArea(sim *room.Room) (float64, float64, bool) {
	w := sim.World()
	limit := w.PlayableSize()/2 - 2
	clear := func(x, z float64) bool {
		if x < -limit || x > limit || z < -limit || z > limit {
			return false
		}
		y := w.HeightAt(x, z)
		boxes := w.QueryBoxes(mapbake.Vec3{x - 0.8, y + 0.05, z - 0.8}, mapbake.Vec3{x + 0.8, y + 1.8, z + 0.8})
		return len(boxes) == 0
	}
	for z := -60.0; z <= 60; z += 5 {
		for x := -60.0; x <= 60; x += 5 {
			if clear(x, z) && clear(x+2, z) && clear(x, z+2.5) && clear(x, z+5) && clear(x+20, z+20) {
				return x, z, true
			}
		}
	}
	return 0, 0, false
}

type beaconCollector struct {
	c      *client.Client
	mu     sync.Mutex
	events []protocol.Event
	states []protocol.BeaconState
	stop   chan struct{}
	done   chan struct{}
}

func startBeaconCollector(c *client.Client) *beaconCollector {
	col := &beaconCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
	go func() {
		defer close(col.done)
		for {
			select {
			case <-col.stop:
				return
			default:
			}
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			frame, err := c.Recv(ctx)
			cancel()
			if err != nil {
				continue
			}
			switch protocol.MessageTypeOf(frame) {
			case protocol.MessageEvent:
				ev, err := protocol.DecodeEvent(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.events = append(col.events, ev)
				col.mu.Unlock()
			case protocol.MessageBeaconState:
				st, err := protocol.DecodeBeaconState(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.states = append(col.states, st)
				col.mu.Unlock()
			}
		}
	}()
	return col
}

func (c *beaconCollector) close() {
	close(c.stop)
	<-c.done
}

func (c *beaconCollector) lastState() (protocol.BeaconState, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.states) == 0 {
		return protocol.BeaconState{}, false
	}
	return c.states[len(c.states)-1], true
}

func (c *beaconCollector) hasEvent(fn func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if fn(ev) {
			return true
		}
	}
	return false
}

func beaconPresent(st protocol.BeaconState, id string) bool {
	for _, b := range st.Beacons {
		if b.ID == id {
			return true
		}
	}
	return false
}

func TestGatewaySquadBeaconPlaceRespawnDestroyCooldown(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.Rules.InitialTickets = 20
		cfg.Rules.MatchDurationSeconds = 60
		cfg.Rules.RespawnDelaySeconds = 0.2
		cfg.Medical.SquadBeaconCooldownSeconds = 2
		cfg.Medical.SquadBeaconHealth = 100
	})
	assault := protocol.LoadoutRequest{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"}
	clients := make([]*client.Client, 3)
	ids := make([]uint32, 3)
	for i := range clients {
		c, err := env.dialWS(env.keys.token(t), func(o *client.Options) { o.Loadout = assault })
		if err != nil {
			t.Fatalf("dial %d: %v", i, err)
		}
		defer c.Close()
		clients[i] = c
		ids[i] = expectPlayerJoined(t, c).ActorID
	}
	sim := env.srv.RoomSimulation()
	waitFor(t, 2*time.Second, func() bool { return sim.PlayerCount() == 3 }, "3 players")
	leaderID, enemyID, mateID := ids[0], ids[1], ids[2]
	// ids[0]/ids[2] are blue, ids[1] red by slot parity.
	ox, oz, ok := findOpenBeaconArea(sim)
	if !ok {
		t.Fatal("no open area found for beacon test")
	}
	if !sim.TeleportPlayer(leaderID, positionAt(sim, ox, oz), 0, 0) ||
		!sim.TeleportPlayer(mateID, positionAt(sim, ox+2, oz), 0, 0) ||
		!sim.TeleportPlayer(enemyID, positionAt(sim, ox+30, oz+30), 0, 0) {
		t.Fatal("teleport failed")
	}
	cols := []*beaconCollector{startBeaconCollector(clients[0]), startBeaconCollector(clients[1]), startBeaconCollector(clients[2])}
	defer cols[0].close()
	defer cols[1].close()
	defer cols[2].close()

	sendSquad := func(c *client.Client, req protocol.SquadRequest) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := c.SendSquadRequest(ctx, req); err != nil {
			t.Fatalf("SendSquadRequest: %v", err)
		}
	}
	sendBeacon := func(c *client.Client, req protocol.BeaconRequest) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := c.SendBeaconRequest(ctx, req); err != nil {
			t.Fatalf("SendBeaconRequest: %v", err)
		}
	}
	sendMedical := func(c *client.Client, action, target uint32) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := c.SendMedicalRequest(ctx, protocol.MedicalRequest{Action: action, TargetID: target}); err != nil {
			t.Fatalf("SendMedicalRequest: %v", err)
		}
	}
	sendRespawn := func(c *client.Client, spawnID string) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := c.SendRespawnRequest(ctx, protocol.RespawnRequest{SpawnID: spawnID}); err != nil {
			t.Fatalf("SendRespawnRequest: %v", err)
		}
	}

	// Leader creates squad; mate joins.
	sendSquad(clients[0], protocol.SquadRequest{Action: protocol.SquadActionCreate})
	waitFor(t, 2*time.Second, func() bool {
		sq, ok := sim.SquadOf(leaderID)
		return ok && sq.ID == "blue-1"
	}, "squad created")
	sendSquad(clients[2], protocol.SquadRequest{Action: protocol.SquadActionJoin, SquadID: "blue-1"})
	waitFor(t, 2*time.Second, func() bool {
		members := sim.SquadMembers(leaderID)
		return len(members) == 2
	}, "mate joined squad")

	// Non-leader placement is rejected and audited.
	sendBeacon(clients[2], protocol.BeaconRequest{Action: protocol.BeaconActionPlace})
	waitFor(t, 2*time.Second, func() bool {
		return cols[2].hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventBeaconDenied && ev.ActorID == mateID && ev.Text == "not_leader"
		}) && sim.BeaconRejectCounts()["not_leader"] == 1
	}, "non-leader denied")
	if len(sim.SquadBeacons()) != 0 {
		t.Fatal("non-leader must not create beacon")
	}

	// Leader places beacon; all clients (including enemy) receive the state.
	sendBeacon(clients[0], protocol.BeaconRequest{Action: protocol.BeaconActionPlace})
	waitFor(t, 2*time.Second, func() bool {
		bs := sim.SquadBeacons()
		if len(bs) != 1 {
			return false
		}
		id := bs[0].ID
		for i := range cols {
			st, ok := cols[i].lastState()
			if !ok || !beaconPresent(st, id) {
				return false
			}
		}
		return cols[1].hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventBeaconPlaced && ev.Text == id
		})
	}, "beacon placed and synced to all clients")
	beaconID := sim.SquadBeacons()[0].ID
	spawnID := "beacon:" + beaconID
	leaderState, _ := cols[0].lastState()
	if !leaderState.HasActiveBeacon || leaderState.CanPlace || leaderState.CooldownRemainingMs == 0 {
		t.Fatalf("leader beacon state = %+v", leaderState)
	}

	// Enemy gives up, tries to respawn on the beacon -> rejected + audited.
	if !sim.SetPlayerVitals(enemyID, 0, 0) {
		t.Fatal("down enemy")
	}
	sendMedical(clients[1], protocol.MedicalActionGiveUp, 0)
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MatchStateForPlayer(enemyID)
		return ok && ms.Dead && ms.CanRespawn
	}, "enemy dead & ready")
	sendRespawn(clients[1], spawnID)
	waitFor(t, 2*time.Second, func() bool {
		return sim.RespawnRejectCounts()["beacon_not_owned"] == 1 &&
			cols[1].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventRespawnDenied && ev.ActorID == enemyID && ev.Text == "beacon_not_owned"
			})
	}, "enemy beacon respawn denied")
	// Respawn enemy at base for destruction shooting.
	sendRespawn(clients[1], "base")
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MedicalStateForPlayer(enemyID)
		return ok && !ms.Dead && !ms.Downed
	}, "enemy respawned at base")

	// Mate dies and respawns on the beacon; beacon persists.
	if !sim.SetPlayerVitals(mateID, 0, 0) {
		t.Fatal("down mate")
	}
	sendMedical(clients[2], protocol.MedicalActionGiveUp, 0)
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MatchStateForPlayer(mateID)
		if !ok || !ms.Dead || !ms.CanRespawn {
			return false
		}
		for _, sp := range ms.Spawns {
			if sp.ID == spawnID && sp.Available && sp.Kind == protocol.SpawnKindBeacon {
				return true
			}
		}
		return false
	}, "mate sees available beacon spawn")
	sendRespawn(clients[2], spawnID)
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MedicalStateForPlayer(mateID)
		return ok && !ms.Dead && !ms.Downed &&
			cols[2].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventPlayerSpawned && ev.ActorID == mateID && ev.Text == spawnID
			})
	}, "mate respawned on beacon")
	if len(sim.SquadBeacons()) != 1 {
		t.Fatal("beacon must persist after respawn")
	}

	// Enemy shoots and destroys the beacon (active weapon + real inputs).
	if !sim.TeleportPlayer(enemyID, positionAt(sim, ox, oz+5), 0, -0.12) {
		t.Fatal("teleport enemy shooter failed")
	}
	if !sim.TeleportPlayer(leaderID, positionAt(sim, ox+20, oz+20), 0, 0) {
		t.Fatal("move leader away failed")
	}
	seq := uint32(0)
	stopShoot := make(chan struct{})
	shootDone := make(chan struct{})
	go func() {
		defer close(shootDone)
		ticker := time.NewTicker(30 * time.Millisecond)
		defer ticker.Stop()
		for {
			select {
			case <-stopShoot:
				return
			case <-ticker.C:
				seq++
				ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
				_ = clients[1].SendInput(ctx, protocol.ClientInput{
					Seq: seq, ClientTick: seq * 2, Yaw: 0, Pitch: -0.12,
					Buttons: protocol.ButtonFire | protocol.ButtonADS,
				})
				cancel()
			}
		}
	}()
	waitFor(t, 6*time.Second, func() bool {
		return len(sim.SquadBeacons()) == 0
	}, "enemy destroys beacon")
	close(stopShoot)
	<-shootDone
	_ = seq

	// All clients observe destruction + cooldown.
	waitFor(t, 2*time.Second, func() bool {
		destroyedEvents := 0
		for i := range cols {
			if cols[i].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventBeaconDestroyed && ev.Text == beaconID && ev.ActorID == enemyID
			}) {
				destroyedEvents++
			}
			st, ok := cols[i].lastState()
			if !ok || beaconPresent(st, beaconID) {
				return false
			}
		}
		return destroyedEvents == 3
	}, "beacon destroyed synced to all clients")

	// Leader cannot immediately replace during cooldown.
	waitFor(t, 2*time.Second, func() bool {
		st, ok := cols[0].lastState()
		return ok && st.CooldownRemainingMs > 0 && !st.CanPlace && !st.HasActiveBeacon
	}, "cooldown after destruction")
	sendBeacon(clients[0], protocol.BeaconRequest{Action: protocol.BeaconActionPlace})
	waitFor(t, 2*time.Second, func() bool {
		return sim.BeaconRejectCounts()["cooldown"] == 1 &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventBeaconDenied && ev.ActorID == leaderID && ev.Text == "cooldown"
			})
	}, "replacement rejected during cooldown")
	if len(sim.SquadBeacons()) != 0 {
		t.Fatal("beacon placed during cooldown")
	}
	// After the 2s cooldown leader can place a new beacon.
	waitFor(t, 3*time.Second, func() bool {
		st, ok := cols[0].lastState()
		return ok && st.CanPlace && st.CooldownRemainingMs == 0
	}, "cooldown expired")
	sendBeacon(clients[0], protocol.BeaconRequest{Action: protocol.BeaconActionPlace})
	waitFor(t, 2*time.Second, func() bool {
		bs := sim.SquadBeacons()
		return len(bs) == 1 && bs[0].ID != beaconID
	}, "new beacon placed after cooldown")

	// A late-joining client receives the current beacon state.
	late, err := env.dialWS(env.keys.token(t), func(o *client.Options) { o.Loadout = assault })
	if err != nil {
		t.Fatalf("dial late: %v", err)
	}
	defer late.Close()
	_ = expectPlayerJoined(t, late)
	lateCol := startBeaconCollector(late)
	defer lateCol.close()
	newID := sim.SquadBeacons()[0].ID
	waitFor(t, 2*time.Second, func() bool {
		st, ok := lateCol.lastState()
		return ok && beaconPresent(st, newID)
	}, "late join receives beacon state")

}
