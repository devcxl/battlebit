package game_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/room"
)

type medicalCollector struct {
	c       *client.Client
	mu      sync.Mutex
	events  []protocol.Event
	states  []protocol.MedicalState
	matches []protocol.MatchState
	stop    chan struct{}
	done    chan struct{}
}

func startMedicalCollector(c *client.Client) *medicalCollector {
	col := &medicalCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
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
			case protocol.MessageMedicalState:
				st, err := protocol.DecodeMedicalState(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.states = append(col.states, st)
				col.mu.Unlock()
			case protocol.MessageMatchState:
				ms, err := protocol.DecodeMatchState(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.matches = append(col.matches, ms)
				col.mu.Unlock()
			}
		}
	}()
	return col
}

func (c *medicalCollector) close() {
	close(c.stop)
	<-c.done
}

func (c *medicalCollector) hasEvent(fn func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if fn(ev) {
			return true
		}
	}
	return false
}

func (c *medicalCollector) lastMedical() (protocol.MedicalState, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.states) == 0 {
		return protocol.MedicalState{}, false
	}
	return c.states[len(c.states)-1], true
}

func (c *medicalCollector) lastMatch() (protocol.MatchState, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.matches) == 0 {
		return protocol.MatchState{}, false
	}
	return c.matches[len(c.matches)-1], true
}

func TestGatewayMedicalFullChain(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.Rules.InitialTickets = 10
		cfg.Rules.MatchDurationSeconds = 30
		cfg.Rules.RespawnDelaySeconds = 0.2
		cfg.Medical = medical.Config{
			BeaconDemo:                true,
			VehicleDemo:               true,
			BleedDurationSeconds:      10,
			ReviveSeconds:             0.2,
			BandageSelfSeconds:        0.1,
			BandageCooldownSeconds:    0.1,
			MedicKitDurationSeconds:   0.6,
			MedicKitCooldownSeconds:   0.5,
			MedicKitPlaceCooldownSecs: 0.2,
			DragRange:                 5,
		}
	})
	medicClient, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.Loadout = protocol.LoadoutRequest{ClassID: "medic", Primary: "mp7", Secondary: "m9", Gadget: "medic_kit", Armor: "standard"}
	})
	if err != nil {
		t.Fatalf("dial medic: %v", err)
	}
	defer medicClient.Close()
	medicID := expectPlayerJoined(t, medicClient).ActorID

	assaultClient, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.Loadout = protocol.LoadoutRequest{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"}
	})
	if err != nil {
		t.Fatalf("dial assault: %v", err)
	}
	defer assaultClient.Close()
	assaultID := expectPlayerJoined(t, assaultClient).ActorID

	sim := env.srv.RoomSimulation()
	waitFor(t, 2*time.Second, func() bool { return sim.PlayerCount() == 2 }, "2 players")
	if !sim.SetPlayerTeam(assaultID, room.TeamBlue) {
		t.Fatal("set team failed")
	}
	if !sim.TeleportPlayer(medicID, positionAt(sim, 0, 0), 0, 0) {
		t.Fatal("teleport medic failed")
	}
	if !sim.TeleportPlayer(assaultID, positionAt(sim, 1.5, 0), 0, 0) {
		t.Fatal("teleport assault failed")
	}
	cols := []*medicalCollector{startMedicalCollector(medicClient), startMedicalCollector(assaultClient)}
	defer cols[0].close()
	defer cols[1].close()

	sendMedical := func(c *client.Client, action, target uint32) {
		t.Helper()
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := c.SendMedicalRequest(ctx, protocol.MedicalRequest{Action: action, TargetID: target}); err != nil {
			t.Fatalf("SendMedicalRequest: %v", err)
		}
	}

	// 1) Down assault -> 2) medic drags -> 3) medic revives (medic 2x speed).
	if !sim.SetPlayerVitals(assaultID, 0, 0) {
		t.Fatal("down failed")
	}
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MedicalStateForPlayer(assaultID)
		ams, ok2 := cols[1].lastMedical()
		return ok && ok2 && ms.Downed && ams.Downed && ams.BleedingRemainingMs > 0 &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventPlayerDowned && ev.TargetID == assaultID
			})
	}, "downed event + state")

	sendMedical(medicClient, protocol.MedicalActionDragToggle, assaultID)
	waitFor(t, 2*time.Second, func() bool {
		mst, _ := sim.MedicalStateForPlayer(medicID)
		ast, _ := sim.MedicalStateForPlayer(assaultID)
		return mst.DraggingTargetID == assaultID && ast.DraggedBy == medicID &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventDragChanged && ev.Param1 == 1
			})
	}, "drag started")

	sendMedical(medicClient, protocol.MedicalActionRevive, assaultID)
	waitFor(t, 2*time.Second, func() bool {
		ast, _ := sim.MedicalStateForPlayer(assaultID)
		return !ast.Downed && !ast.Dead && ast.Health == 50 &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventPlayerRevived && ev.TargetID == assaultID
			})
	}, "revived by medic")
	if res := sim.MatchResult(); res.BlueTickets != 10 {
		t.Fatalf("tickets after revive = %v, want 10", res.BlueTickets)
	}

	// 4) Assault self-bandage +40 (bandages 6 -> 5).
	if !sim.SetPlayerVitals(assaultID, 50, 0) {
		t.Fatal("set vitals failed")
	}
	sendMedical(assaultClient, protocol.MedicalActionBandageSelf, 0)
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MedicalStateForPlayer(assaultID)
		return ok && ms.Health == 90 && ms.Bandages == 5
	}, "assault self bandage")

	// 5) Medic sustained kit + placed pack heal nearby teammates.
	if !sim.SetPlayerVitals(medicID, 50, 0) {
		t.Fatal("set medic vitals failed")
	}
	if !sim.SetPlayerVitals(assaultID, 50, 0) {
		t.Fatal("set assault vitals failed")
	}
	sendMedical(medicClient, protocol.MedicalActionMedicKitUse, 0)
	sendMedical(medicClient, protocol.MedicalActionMedicKitPlace, 0)
	waitFor(t, 3*time.Second, func() bool {
		ms, ok := sim.MedicalStateForPlayer(medicID)
		return ok && len(ms.Kits) == 1 && ms.MedicKitActive &&
			cols[0].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventMedicKitPlaced
			})
	}, "medic kit placed/active")
	waitFor(t, 3*time.Second, func() bool {
		ms, ok := sim.MedicalStateForPlayer(assaultID)
		return ok && ms.Health > 50
	}, "medic kit healing teammate")

	// 6) Give up -> final death -> ticket -1, respawn via beacon provider.
	if !sim.SetPlayerVitals(assaultID, 0, 0) {
		t.Fatal("down second time failed")
	}
	sendMedical(assaultClient, protocol.MedicalActionGiveUp, 0)
	waitFor(t, 2*time.Second, func() bool {
		res := sim.MatchResult()
		ms, ok := sim.MatchStateForPlayer(assaultID)
		return res.BlueTickets == 9 && ok && ms.Dead && ms.Downed == false
	}, "give-up death ticket deduction")
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := cols[1].lastMatch()
		if !ok {
			return false
		}
		seenBase, seenBeacon, seenVehicle := false, false, false
		for _, sp := range ms.Spawns {
			switch sp.ID {
			case "base":
				seenBase = true
			case "beacon:demo-blue":
				seenBeacon = sp.Kind == protocol.SpawnKindBeacon && sp.Available
			case "vehicle:demo-blue":
				seenVehicle = sp.Kind == protocol.SpawnKindVehicle && sp.Available
			}
		}
		return seenBase && seenBeacon && seenVehicle && ms.CanRespawn
	}, "full spawn options + cooldown ready")
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	err = assaultClient.SendRespawnRequest(ctx, protocol.RespawnRequest{SpawnID: "beacon:demo-blue"})
	cancel()
	if err != nil {
		t.Fatalf("respawn request: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MedicalStateForPlayer(assaultID)
		return ok && !ms.Dead && !ms.Downed && ms.Health == 100 && ms.Bandages == ms.MaxBandages &&
			cols[1].hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventPlayerSpawned && ev.ActorID == assaultID && ev.Text == "beacon:demo-blue"
			})
	}, "respawned at beacon with reset medical state")
}

func positionAt(sim *room.Room, x, z float64) mapbake.Vec3 {
	return mapbake.Vec3{x, sim.World().HeightAt(x, z), z}
}
