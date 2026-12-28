package game_test

import (
	"context"
	"fmt"
	"math"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

type clientEventCollector struct {
	c      *client.Client
	stop   chan struct{}
	done   chan struct{}
	mu     sync.Mutex
	events []protocol.Event
}

func startEventCollector(c *client.Client) *clientEventCollector {
	col := &clientEventCollector{
		c:    c,
		stop: make(chan struct{}),
		done: make(chan struct{}),
	}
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
			if protocol.MessageTypeOf(frame) != protocol.MessageEvent {
				continue
			}
			ev, err := protocol.DecodeEvent(frame)
			if err != nil {
				continue
			}
			col.mu.Lock()
			col.events = append(col.events, ev)
			col.mu.Unlock()
		}
	}()
	return col
}

func (c *clientEventCollector) snapshot() []protocol.Event {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]protocol.Event(nil), c.events...)
}

func (c *clientEventCollector) hasEvent(pred func(protocol.Event) bool) bool {
	for _, ev := range c.snapshot() {
		if pred(ev) {
			return true
		}
	}
	return false
}

func (c *clientEventCollector) close() {
	close(c.stop)
	_ = c.c.Close()
	<-c.done
}

func TestGatewayTwoClientCombatBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			// Use one token per client so account/session constraints stay realistic.
			c1, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial shooter: %v", err)
			}
			expectPlayerJoined(t, c1)
			col1 := startEventCollector(c1)

			c2, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial target: %v", err)
			}
			ev2 := expectPlayerJoined(t, c2)
			col2 := startEventCollector(c2)

			// Wait for authority states to learn both player IDs (deterministic order).
			waitFor(t, 2*time.Second, func() bool {
				return env.srv.RoomSimulation().PlayerCount() == 2
			}, "two players in room")

			sim := env.srv.RoomSimulation()
			// Fetch stable IDs from the full room snapshot.
			snap := sim.Snapshot()
			if len(snap.Entities) != 2 {
				t.Fatalf("snapshot entities = %d, want 2", len(snap.Entities))
			}
			shooterID, targetID := snap.Entities[0].ID, snap.Entities[1].ID
			if shooterID == targetID {
				t.Fatal("duplicate player IDs")
			}
			// c1 joined first -> slot 1 (blue), c2 second -> slot 2 (red).
			if ev2.ActorID != targetID && ev2.ActorID != shooterID {
				t.Fatalf("unexpected joined event actor %d", ev2.ActorID)
			}
			world := sim.World()
			// Open area away from the central cover and perimeter structures.
			const shooterX, shooterZ, targetZ = -30.0, -30.0, -40.0
			shooterY := world.HeightAt(shooterX, shooterZ)
			targetY := world.HeightAt(shooterX, targetZ)
			if !sim.TeleportPlayer(shooterID, mapbake.Vec3{shooterX, shooterY, shooterZ}, 0, 0) {
				t.Fatal("teleport shooter failed")
			}
			if !sim.TeleportPlayer(targetID, mapbake.Vec3{shooterX, targetY, targetZ}, 0, 0) {
				t.Fatal("teleport target failed")
			}
			if !sim.SetPlayerVitals(targetID, 100, 0) {
				t.Fatal("set target vitals failed")
			}
			// Aim at target chest ~1m above feet.
			eyeY := shooterY + 1.4
			chestY := targetY + 1.0
			pitch := math.Atan2(chestY-eyeY, 10)

			sendInput := func(c *client.Client, in protocol.ClientInput) {
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendInput(ctx, in); err != nil {
					t.Fatalf("SendInput seq=%d: %v", in.Seq, err)
				}
			}

			// Rapid trigger sequence: first shot accepted, release, second press
			// inside cooldown must be rejected and audited without disconnect.
			sendInput(c1, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: pitch, Buttons: protocol.ButtonFire})
			time.Sleep(5 * time.Millisecond)
			sendInput(c1, protocol.ClientInput{Seq: 2, ClientTick: 2, Yaw: 0, Pitch: pitch})
			time.Sleep(5 * time.Millisecond)
			sendInput(c1, protocol.ClientInput{Seq: 3, ClientTick: 3, Yaw: 0, Pitch: pitch, Buttons: protocol.ButtonFire})
			waitFor(t, 2*time.Second, func() bool {
				return sim.Stats().Shots >= 1 && sim.CombatRejectCounts()["fire_cooldown"] >= 1
			}, "rapid fire rejected and audited")

			// Two more legal shots at 10 rps (0.1s cooldown) kill 100hp at 34 dmg.
			time.Sleep(140 * time.Millisecond)
			sendInput(c1, protocol.ClientInput{Seq: 4, ClientTick: 4, Yaw: 0, Pitch: pitch, Buttons: protocol.ButtonFire})
			time.Sleep(140 * time.Millisecond)
			sendInput(c1, protocol.ClientInput{Seq: 5, ClientTick: 5, Yaw: 0, Pitch: pitch, Buttons: protocol.ButtonFire})

			waitFor(t, 3*time.Second, func() bool {
				st, ok := sim.CombatPlayerState(targetID)
				ms, mok := sim.MedicalStateForPlayer(targetID)
				return ok && mok && st.Health == 0 && ms.Downed
			}, "target downed")

			// Both clients receive authoritative combat events.
			for idx, col := range []*clientEventCollector{col1, col2} {
				waitFor(t, 2*time.Second, func() bool {
					return col.hasEvent(func(ev protocol.Event) bool {
						return ev.Kind == protocol.EventShotFired && ev.ActorID == shooterID
					}) && col.hasEvent(func(ev protocol.Event) bool {
						return ev.Kind == protocol.EventCombatDamage && ev.TargetID == targetID && ev.ActorID == shooterID && ev.Value == 34
					}) && col.hasEvent(func(ev protocol.Event) bool {
						return ev.Kind == protocol.EventPlayerDowned && ev.TargetID == targetID && ev.ActorID == shooterID
					})
				}, fmt.Sprintf("combat events on client %d", idx))
			}
			// ShotFired carries muzzle origin/direction for client visual echo.
			for _, ev := range col1.snapshot() {
				if ev.Kind == protocol.EventShotFired && ev.ActorID == shooterID {
					if ev.Param1 == 0 || (ev.DirX == 0 && ev.DirY == 0 && ev.DirZ == 0) {
						t.Fatalf("ShotFired missing visual fields: %+v", ev)
					}
					break
				}
			}
			if sim.Stats().Kills < 1 {
				t.Fatalf("kills = %d, want >=1", sim.Stats().Kills)
			}
			// Sessions remain connected after rejected combat input; cleanup via collector.
			col1.close()
			col2.close()
		})
	}
}
