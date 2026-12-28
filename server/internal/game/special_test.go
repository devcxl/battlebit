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

type specialCollector struct {
	c      *client.Client
	stop   chan struct{}
	done   chan struct{}
	mu     sync.Mutex
	events []protocol.Event
	states []protocol.SpecialState
}

func startSpecialCollector(c *client.Client) *specialCollector {
	col := &specialCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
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
			case protocol.MessageSpecialState:
				st, err := protocol.DecodeSpecialState(frame)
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

func (c *specialCollector) hasEvent(pred func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if pred(ev) {
			return true
		}
	}
	return false
}

func (c *specialCollector) hasState(pred func(protocol.SpecialState) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, st := range c.states {
		if pred(st) {
			return true
		}
	}
	return false
}

func (c *specialCollector) close() {
	close(c.stop)
	_ = c.c.Close()
	<-c.done
}

func TestGatewaySpecialEquipmentShieldAmmoKitAndRejectAuditBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			token := env.keys.token(t)
			assault, err := tc.dial(env, token, func(o *client.Options) {
				o.Loadout = protocol.LoadoutRequest{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "riot_shield", Armor: "heavy"}
			})
			if err != nil {
				t.Fatalf("dial assault: %v", err)
			}
			evAssault := expectPlayerJoined(t, assault)
			assaultID := evAssault.ActorID
			colAssault := startSpecialCollector(assault)
			defer colAssault.close()

			support, err := tc.dial(env, token, func(o *client.Options) {
				o.Loadout = protocol.LoadoutRequest{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy"}
			})
			if err != nil {
				t.Fatalf("dial support: %v", err)
			}
			evSupport := expectPlayerJoined(t, support)
			supportID := evSupport.ActorID
			colSupport := startSpecialCollector(support)
			defer colSupport.close()

			waitFor(t, 2*time.Second, func() bool {
				return env.srv.RoomSimulation().PlayerCount() == 2
			}, "two players in room")
			sim := env.srv.RoomSimulation()
			world := sim.World()
			ay := world.HeightAt(-20, -20)
			sy := world.HeightAt(-14, -20)
			if !sim.TeleportPlayer(assaultID, mapbake.Vec3{-20, ay, -20}, 0, 0) ||
				!sim.TeleportPlayer(supportID, mapbake.Vec3{-14, sy, -20}, 0, 0) {
				t.Fatal("teleport failed")
			}

			sendSpecial := func(c *client.Client, cmd protocol.SpecialCommand) {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendSpecialCommand(ctx, cmd); err != nil {
					t.Fatalf("SendSpecialCommand: %v", err)
				}
			}

			// Assault toggles Riot Shield -> event + personalized SpecialState.
			sendSpecial(assault, protocol.SpecialCommand{Action: protocol.SpecialActionShieldSet, Active: true})
			waitFor(t, 2*time.Second, func() bool {
				st, ok := sim.SpecialStateForPlayer(assaultID)
				return ok && st.ShieldActive &&
					colAssault.hasEvent(func(ev protocol.Event) bool {
						return ev.Kind == protocol.EventShieldState && ev.ActorID == assaultID && ev.Param1 == 1
					}) &&
					colAssault.hasState(func(st protocol.SpecialState) bool {
						return st.ShieldActive && st.Gadget == "riot_shield"
					})
			}, "riot shield activation events/state")

			// Assault cannot swing sledge (wrong gadget): rejected + audited + connection stays open.
			sendSpecial(assault, protocol.SpecialCommand{Action: protocol.SpecialActionMeleeSwing, Variant: "sledge_hammer"})
			waitFor(t, 2*time.Second, func() bool {
				return colAssault.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventSpecialDenied && ev.ActorID == assaultID && ev.Text == "invalid_equipment"
				}) && colAssault.hasState(func(st protocol.SpecialState) bool {
					return !st.Accepted && st.Reason == "invalid_equipment"
				})
			}, "invalid equipment denied")
			if c := sim.SpecialRejectCounts()["invalid_equipment"]; c < 1 {
				t.Fatalf("invalid_equipment audit = %d", c)
			}

			// Support places Heavy Ammo Kit -> placed event, state ammoKits and room list.
			sendSpecial(support, protocol.SpecialCommand{Action: protocol.SpecialActionAmmoKitPlace, Variant: "heavy_ammo_kit"})
			waitFor(t, 2*time.Second, func() bool {
				return len(sim.AmmoKits()) == 1 &&
					colSupport.hasEvent(func(ev protocol.Event) bool {
						return ev.Kind == protocol.EventAmmoKitPlaced && ev.ActorID == supportID && ev.Text == "heavy_ammo_kit"
					}) &&
					colSupport.hasState(func(st protocol.SpecialState) bool {
						return st.AmmoKitKind == "heavy_ammo_kit" && len(st.AmmoKits) == 1
					})
			}, "heavy ammo kit placed and replicated")

			// Other client sees the kit in its SpecialState too.
			waitFor(t, 2*time.Second, func() bool {
				return colAssault.hasState(func(st protocol.SpecialState) bool {
					return len(st.AmmoKits) == 1 && st.AmmoKits[0].Kind == "heavy_ammo_kit"
				})
			}, "assault receives ammo kit state")
		})
	}
}
