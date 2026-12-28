package game_test

import (
	"context"
	"math"
	"sync"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

type reconCollector struct {
	c      *client.Client
	stop   chan struct{}
	done   chan struct{}
	mu     sync.Mutex
	events []protocol.Event
	states []protocol.ReconState
}

func startReconCollector(c *client.Client) *reconCollector {
	col := &reconCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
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
			case protocol.MessageReconState:
				st, err := protocol.DecodeReconState(frame)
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

func (c *reconCollector) hasEvent(pred func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if pred(ev) {
			return true
		}
	}
	return false
}

func (c *reconCollector) hasState(pred func(protocol.ReconState) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, st := range c.states {
		if pred(st) {
			return true
		}
	}
	return false
}

func (c *reconCollector) close() {
	close(c.stop)
	_ = c.c.Close()
	<-c.done
}

func TestGatewayReconDroneMarkerSniperVehicleAndRejectAudit(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			recon, err := tc.dial(env, env.keys.token(t), func(o *client.Options) {
				o.Loadout = protocol.LoadoutRequest{ClassID: "recon", Primary: "m200", Secondary: "m9", Gadget: "air_drone", Armor: "light"}
			})
			if err != nil {
				t.Fatalf("dial recon: %v", err)
			}
			reconID := expectPlayerJoined(t, recon).ActorID
			colRecon := startReconCollector(recon)
			defer colRecon.close()

			assault, err := tc.dial(env, env.keys.token(t), func(o *client.Options) {
				o.Loadout = protocol.LoadoutRequest{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"}
			})
			if err != nil {
				t.Fatalf("dial assault: %v", err)
			}
			assaultID := expectPlayerJoined(t, assault).ActorID
			colAssault := startReconCollector(assault)
			defer colAssault.close()

			waitFor(t, 2*time.Second, func() bool {
				return env.srv.RoomSimulation().PlayerCount() == 2
			}, "two players in room")
			sim := env.srv.RoomSimulation()
			world := sim.World()
			worldSize := world.PlayableSize()
			baseX, baseZ := -worldSize*0.25, -worldSize*0.25
			ry := world.HeightAt(baseX, baseZ)
			ey := world.HeightAt(baseX, baseZ-10)
			if !sim.TeleportPlayer(reconID, mapbake.Vec3{baseX, ry, baseZ}, 0, 0) ||
				!sim.TeleportPlayer(assaultID, mapbake.Vec3{baseX, ey, baseZ - 10}, 0, 0) {
				t.Fatal("teleport failed")
			}
			sim.SetPlayerTeam(reconID, 1)
			sim.SetPlayerTeam(assaultID, 2)

			sendRecon := func(c *client.Client, cmd protocol.ReconCommand) {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendReconCommand(ctx, cmd); err != nil {
					t.Fatalf("SendReconCommand: %v", err)
				}
			}
			// Assault cannot deploy Air Drone: rejected + audited + connection stays up.
			sendRecon(assault, protocol.ReconCommand{Action: protocol.ReconActionDeploy})
			waitFor(t, 2*time.Second, func() bool {
				return colAssault.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventDroneDenied && ev.ActorID == assaultID && ev.Text == "invalid_equipment"
				}) && sim.ReconRejectCounts()["invalid_equipment"] >= 1
			}, "assault drone denied")

			// Recon deploys and controls drone; state/event replicated.
			sendRecon(recon, protocol.ReconCommand{Action: protocol.ReconActionDeploy})
			waitFor(t, 2*time.Second, func() bool {
				return len(sim.Drones()) == 1 &&
					colRecon.hasEvent(func(ev protocol.Event) bool {
						return ev.Kind == protocol.EventDroneDeployed && ev.ActorID == reconID
					}) && colRecon.hasState(func(st protocol.ReconState) bool {
					return st.DroneActive && len(st.Drones) == 1
				})
			}, "drone deployed event/state")
			sendRecon(recon, protocol.ReconCommand{Action: protocol.ReconActionControl, MoveZ: -1, Yaw: 0})
			beforeZ := sim.Drones()[0].Pos[2]
			waitFor(t, 2*time.Second, func() bool {
				d := sim.Drones()
				return len(d) == 1 && d[0].Pos[2] < beforeZ-0.1
			}, "drone control movement")
			// Scan detects enemy and auto-marks for team.
			waitFor(t, 3*time.Second, func() bool {
				d := sim.Drones()
				return len(d) == 1 && len(d[0].Detected) > 0 && len(sim.ActiveMarkers()) > 0
			}, "drone scan detection and auto marker")

			// Recon marker is enhanced (bonus) and visible to team (move assault to recon team).
			sim.SetPlayerTeam(assaultID, 1)
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			err = recon.SendMarkerRequest(ctx, protocol.MarkerRequest{
				Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeEnemy, Scope: protocol.MarkerScopeTeam,
				PosX: baseX + 2, PosY: ry, PosZ: baseZ - 2, Yaw: 0,
			})
			cancel()
			if err != nil {
				t.Fatalf("SendMarkerRequest: %v", err)
			}
			waitFor(t, 2*time.Second, func() bool {
				ms, ok := sim.MarkerStateForPlayer(assaultID)
				if !ok {
					return false
				}
				for _, m := range ms.Markers {
					if m.OwnerID == reconID && m.Bonus {
						return true
					}
				}
				return false
			}, "recon marker bonus visible to team")
			// Drone detonate removes drone and emits event.
			sendRecon(recon, protocol.ReconCommand{Action: protocol.ReconActionDetonate})
			waitFor(t, 2*time.Second, func() bool {
				return len(sim.Drones()) == 0 &&
					colRecon.hasEvent(func(ev protocol.Event) bool {
						return ev.Kind == protocol.EventDroneDetonated && ev.ActorID == reconID
					})
			}, "drone detonated")
			// Invalid control after detonation rejected no_drone.
			sendRecon(recon, protocol.ReconCommand{Action: protocol.ReconActionRecall})
			waitFor(t, 2*time.Second, func() bool {
				return sim.ReconRejectCounts()["no_drone"] >= 1
			}, "no_drone audit")

			// Sniper vs enemy vehicle via real projectile path (if map has one).
			vehicles := sim.Vehicles()
			found := false
			var targetID uint32
			var targetHealth int
			var vx, vy, vz float64
			for _, v := range vehicles {
				if v.Team == 2 && v.Alive {
					found = true
					targetID = v.ID
					targetHealth = v.Health
					vx, vy, vz = v.Pos[0], v.Pos[1], v.Pos[2]
					break
				}
			}
			if !found {
				t.Fatal("expected an enemy vehicle on the default test map")
			}
			if found {
				const dist = 12.0
				px := vx
				pz := vz + dist
				py := world.HeightAt(px, pz)
				yaw := math.Atan2(-(vx - px), -(vz - pz))
				eyeY := py + 1.6
				dy := vy + 1.0 - eyeY
				pitch := math.Atan2(dy, dist)
				sim.TeleportPlayer(reconID, mapbake.Vec3{px, py, pz}, yaw, pitch)
				sim.SetPlayerVitals(reconID, 90, 15)
				ctx, cancel = context.WithTimeout(context.Background(), time.Second)
				err = recon.SendInput(ctx, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: yaw, Pitch: pitch, Buttons: protocol.ButtonFire})
				cancel()
				if err != nil {
					t.Fatalf("SendInput fire: %v", err)
				}
				waitFor(t, 2*time.Second, func() bool {
					now, ok := sim.VehicleByID(targetID)
					return ok && now.Health < targetHealth
				}, "sniper projectile damages enemy vehicle")
			}
		})
	}
}
