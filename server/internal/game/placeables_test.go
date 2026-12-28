package game_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

type placeablesCollector struct {
	c      *client.Client
	stop   chan struct{}
	done   chan struct{}
	mu     sync.Mutex
	events []protocol.Event
	states []protocol.PlaceablesState
}

func startPlaceablesCollector(c *client.Client) *placeablesCollector {
	col := &placeablesCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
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
			case protocol.MessagePlaceablesState:
				st, err := protocol.DecodePlaceablesState(frame)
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

func (c *placeablesCollector) hasEvent(pred func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if pred(ev) {
			return true
		}
	}
	return false
}

func (c *placeablesCollector) lastState() (protocol.PlaceablesState, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.states) == 0 {
		return protocol.PlaceablesState{}, false
	}
	return c.states[len(c.states)-1], true
}

func (c *placeablesCollector) close() {
	close(c.stop)
	_ = c.c.Close()
	<-c.done
}

func TestGatewayPlaceablesPlaceDetonateFortAndDeniedBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			token := env.keys.token(t)
			engineer, err := tc.dial(env, token, func(o *client.Options) {
				o.Loadout = protocol.LoadoutRequest{ClassID: "engineer"}
			})
			if err != nil {
				t.Fatalf("dial engineer: %v", err)
			}
			expectPlayerJoined(t, engineer)
			colEng := startPlaceablesCollector(engineer)

			support, err := tc.dial(env, token, func(o *client.Options) {
				o.Loadout = protocol.LoadoutRequest{ClassID: "support"}
			})
			if err != nil {
				t.Fatalf("dial support: %v", err)
			}
			expectPlayerJoined(t, support)
			colSup := startPlaceablesCollector(support)

			waitFor(t, 2*time.Second, func() bool {
				return env.srv.RoomSimulation().PlayerCount() == 2
			}, "two players in room")
			sim := env.srv.RoomSimulation()
			snap := sim.Snapshot()
			if len(snap.Entities) != 2 {
				t.Fatalf("snapshot entities = %d, want 2", len(snap.Entities))
			}
			engID, supID := snap.Entities[0].ID, snap.Entities[1].ID

			engPos, ok := sim.Position(engID)
			if !ok {
				t.Fatal("engineer position missing")
			}
			if !sim.TeleportPlayer(engID, engPos, 0, -0.6) {
				t.Fatal("teleport engineer failed")
			}
			supPos := mapbake.Vec3{engPos[0] + 12, 0, engPos[2] + 12}
			supPos[1] = sim.World().HeightAt(supPos[0], supPos[2])
			if !sim.TeleportPlayer(supID, supPos, 0, 0) {
				t.Fatal("teleport support failed")
			}

			sendCmd := func(c *client.Client, cmd protocol.PlaceablesCommand) {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendPlaceablesCommand(ctx, cmd); err != nil {
					t.Fatalf("SendPlaceablesCommand: %v", err)
				}
			}

			// Engineer places C4 -> placed event + full keyframe over transport.
			sendCmd(engineer, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "c4"})
			waitFor(t, 2*time.Second, func() bool {
				return len(sim.Placeables()) == 1
			}, "c4 placed in room")
			c4ID := sim.Placeables()[0].ID
			waitFor(t, 2*time.Second, func() bool {
				return colEng.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventPlaceablePlaced && ev.ActorID == engID && ev.TargetID == c4ID
				}) && colSup.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventPlaceablePlaced && ev.TargetID == c4ID
				})
			}, "PlaceablePlaced broadcast")
			waitFor(t, 2*time.Second, func() bool {
				st, ok := colEng.lastState()
				if !ok || len(st.Placeables) != 1 {
					return false
				}
				return st.Placeables[0].ID == c4ID && st.Placeables[0].Kind == "c4"
			}, "PlaceablesState keyframe on client")

			// Remote detonation -> detonated event and empty state.
			sendCmd(engineer, protocol.PlaceablesCommand{Action: protocol.PlaceableActionDetonate, TargetID: c4ID})
			waitFor(t, 2*time.Second, func() bool {
				return len(sim.Placeables()) == 0
			}, "c4 detonated/removed")
			waitFor(t, 2*time.Second, func() bool {
				return colEng.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventPlaceableDetonated && ev.TargetID == c4ID
				})
			}, "PlaceableDetonated event")
			waitFor(t, 2*time.Second, func() bool {
				st, ok := colSup.lastState()
				return ok && len(st.Placeables) == 0
			}, "empty PlaceablesState after detonation")

			// Support cannot place C4: denied event + audit, connection stays alive.
			sendCmd(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "c4"})
			waitFor(t, 2*time.Second, func() bool {
				return colSup.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventPlaceableDenied && ev.ActorID == supID && ev.Text == "class_not_allowed"
				})
			}, "PlaceableDenied class_not_allowed")
			if sim.PlaceableRejectCounts()["class_not_allowed"] == 0 {
				t.Fatal("class_not_allowed rejection not audited")
			}
			// C4 explosion may have downed the engineer standing nearby; revive
			// for the repair step (respawn semantics covered by room tests).
			sim.SetPlayerVitals(engID, 100, 30)

			// Support places a sandbag fortification and both clients observe it.
			sendCmd(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"})
			waitFor(t, 2*time.Second, func() bool {
				return len(sim.Placeables()) == 1 && sim.Placeables()[0].Kind == "sandbag"
			}, "sandbag placed")
			fort := sim.Placeables()[0]
			waitFor(t, 2*time.Second, func() bool {
				return colEng.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventPlaceablePlaced && ev.TargetID == fort.ID && ev.Text == "sandbag"
				})
			}, "PlaceablePlaced sandbag broadcast")

			// Damage fort via authoritative interface, engineer repairs over gateway.
			sim.ApplyDamageToPlaceable(fort.ID, 100, 0, engID, "projectile")
			if !sim.TeleportPlayer(engID, mapbake.Vec3{fort.Pos[0], 0, fort.Pos[2] + 1}, 0, 0) {
				t.Fatal("teleport engineer near fort failed")
			}
			waitFor(t, 2*time.Second, func() bool {
				p, _ := sim.PlaceableByID(fort.ID)
				return p.Health < p.MaxHealth
			}, "fort damaged")
			sendCmd(engineer, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStart, TargetID: fort.ID})
			waitFor(t, 2*time.Second, func() bool {
				p, _ := sim.PlaceableByID(fort.ID)
				return p.Health > 250 || p.Health == p.MaxHealth
			}, "fort repaired over gateway")
			waitFor(t, 2*time.Second, func() bool {
				return colEng.hasEvent(func(ev protocol.Event) bool {
					return (ev.Kind == protocol.EventPlaceableRepairStarted || ev.Kind == protocol.EventPlaceableRepairProgress || ev.Kind == protocol.EventPlaceableRepairCompleted) && ev.TargetID == fort.ID
				})
			}, "repair events")
			sendCmd(engineer, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStop, TargetID: fort.ID})
			// Session stayed alive after denial/repair sequence.
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			if err := support.SendInput(ctx, protocol.ClientInput{Seq: 1, ClientTick: 1}); err != nil {
				cancel()
				t.Fatalf("session disconnected after placeable rejection: %v", err)
			}
			cancel()

			colEng.close()
			colSup.close()
		})
	}
}
