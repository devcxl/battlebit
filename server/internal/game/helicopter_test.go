package game_test

import (
	"context"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func TestGatewayHelicopterTakeoffLoadFireLandBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			pilot, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial pilot: %v", err)
			}
			expectPlayerJoined(t, pilot)
			colPilot := startVehicleCollector(pilot)

			gunner, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial gunner: %v", err)
			}
			expectPlayerJoined(t, gunner)
			colGunner := startVehicleCollector(gunner)

			waitFor(t, 3*time.Second, func() bool {
				return env.srv.RoomSimulation().PlayerCount() == 2
			}, "two players in room")
			sim := env.srv.RoomSimulation()
			snap := sim.Snapshot()
			if len(snap.Entities) != 2 {
				t.Fatalf("snapshot entities = %d, want 2", len(snap.Entities))
			}
			pilotID, gunnerID := snap.Entities[0].ID, snap.Entities[1].ID

			var heliID uint32
			waitFor(t, 3*time.Second, func() bool {
				for _, v := range sim.Vehicles() {
					if v.SpawnID == "blue-heli-1" {
						heliID = v.ID
						return true
					}
				}
				return false
			}, "helicopter spawned from map vehicleSpawns")
			heli, _ := sim.VehicleByID(heliID)
			if heli.Type != "helicopter" || len(heli.Seats) != 8 || len(heli.Guns) != 2 || !heli.Alive {
				t.Fatalf("helicopter view = %+v", heli)
			}
			waitFor(t, 3*time.Second, func() bool {
				st, ok := colPilot.lastState()
				if !ok {
					return false
				}
				for _, v := range st.Vehicles {
					if v.ID == heliID && v.Type == "helicopter" && v.SeatCount == 8 && len(v.Weapons) == 2 {
						return true
					}
				}
				return false
			}, "helicopter VehiclesState with M134 weapons on pilot transport")

			near := mapbake.Vec3{heli.Pos[0] + 2, heli.Pos[1], heli.Pos[2]}
			if !sim.TeleportPlayer(pilotID, near, 0, 0) || !sim.TeleportPlayer(gunnerID, near, 0, 0) {
				t.Fatal("teleport players near helicopter failed")
			}
			sendCmd := func(c *client.Client, cmd protocol.VehicleCommand) {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendVehicleCommand(ctx, cmd); err != nil {
					t.Fatalf("SendVehicleCommand: %v", err)
				}
			}
			sendCmd(pilot, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: heliID, Seat: 0})
			sendCmd(gunner, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: heliID, Seat: 2})
			waitFor(t, 3*time.Second, func() bool {
				v, _ := sim.VehicleByID(heliID)
				return len(v.Seats) == 8 && v.Seats[0] == pilotID && v.Seats[2] == gunnerID
			}, "pilot + left gunner seated")

			// Headless pilot climbs via real input frames.
			sendInput := func(c *client.Client, seq *uint32, in protocol.ClientInput) {
				t.Helper()
				*seq++
				in.Seq = *seq
				in.ClientTick = *seq
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendInput(ctx, in); err != nil {
					t.Errorf("SendInput: %v", err)
					return
				}
			}
			var pseq, gseq uint32
			go func() {
				ticker := time.NewTicker(20 * time.Millisecond)
				defer ticker.Stop()
				for i := 0; i < 70; i++ {
					<-ticker.C
					sendInput(pilot, &pseq, protocol.ClientInput{Buttons: protocol.ButtonJump})
				}
			}()
			waitFor(t, 4*time.Second, func() bool {
				v, _ := sim.VehicleByID(heliID)
				return v.Pos[1] > heli.Pos[1]+2 && v.VerticalSpeed > 0
			}, "helicopter takeoff")
			ground := sim.World().HeightAt(heli.Pos[0], heli.Pos[2])

			// Gunner aims out the left door and fires via input frames.
			go func() {
				ticker := time.NewTicker(20 * time.Millisecond)
				defer ticker.Stop()
				for i := 0; i < 12; i++ {
					<-ticker.C
					sendInput(gunner, &gseq, protocol.ClientInput{Yaw: 1.57, Pitch: 0, Buttons: protocol.ButtonFire})
				}
			}()
			waitFor(t, 4*time.Second, func() bool {
				v, _ := sim.VehicleByID(heliID)
				return len(v.Guns) > 0 && v.Guns[0].Ammo < 400
			}, "M134 gunner ammo consumed")
			waitFor(t, 3*time.Second, func() bool {
				return colGunner.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleGunFired && ev.ActorID == gunnerID && ev.TargetID == heliID && ev.Text == "m134_left"
				})
			}, "VehicleGunFired event on gunner transport")
			waitFor(t, 3*time.Second, func() bool {
				st, ok := colGunner.lastState()
				if !ok {
					return false
				}
				for _, v := range st.Vehicles {
					if v.ID == heliID && len(v.Weapons) == 2 && v.Weapons[0].Ammo < 400 {
						return true
					}
				}
				return false
			}, "gun ammo replicated in VehiclesState")

			// Pilot descends via collective down until landed.
			go func() {
				ticker := time.NewTicker(20 * time.Millisecond)
				defer ticker.Stop()
				for i := 0; i < 120; i++ {
					<-ticker.C
					v, _ := sim.VehicleByID(heliID)
					if v.Pos[1] <= ground+0.05 && v.VerticalSpeed == 0 {
						return
					}
					sendInput(pilot, &pseq, protocol.ClientInput{Buttons: protocol.ButtonCrouch})
				}
			}()
			waitFor(t, 6*time.Second, func() bool {
				v, _ := sim.VehicleByID(heliID)
				return v.Pos[1] <= ground+1e-6 && v.VerticalSpeed == 0
			}, "helicopter landing")

			sendCmd(gunner, protocol.VehicleCommand{Action: protocol.VehicleActionExit})
			sendCmd(pilot, protocol.VehicleCommand{Action: protocol.VehicleActionExit})
			waitFor(t, 3*time.Second, func() bool {
				v, _ := sim.VehicleByID(heliID)
				occupied := 0
				for _, id := range v.Seats {
					if id != 0 {
						occupied++
					}
				}
				return occupied == 0
			}, "occupants exit after landing")
			if pilotID == gunnerID || pilotID == 0 || gunnerID == 0 {
				t.Fatal("invalid player ids")
			}
			colPilot.close()
			colGunner.close()
		})
	}
}
