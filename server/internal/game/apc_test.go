package game_test

import (
	"context"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func TestGatewayAPCDriveFireAndAntiVehicleDestroyBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			driver, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial driver: %v", err)
			}
			expectPlayerJoined(t, driver)
			colDriver := startVehicleCollector(driver)

			enemy, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial enemy: %v", err)
			}
			expectPlayerJoined(t, enemy)
			colEnemy := startVehicleCollector(enemy)

			waitFor(t, 3*time.Second, func() bool {
				return env.srv.RoomSimulation().PlayerCount() == 2
			}, "two players in room")
			sim := env.srv.RoomSimulation()
			snap := sim.Snapshot()
			if len(snap.Entities) != 2 {
				t.Fatalf("snapshot entities = %d, want 2", len(snap.Entities))
			}
			driverID, enemyID := snap.Entities[0].ID, snap.Entities[1].ID

			var blueAPC, redAPC uint32
			waitFor(t, 3*time.Second, func() bool {
				for _, v := range sim.Vehicles() {
					switch v.SpawnID {
					case "blue-apc-1":
						blueAPC = v.ID
					case "red-apc-1":
						redAPC = v.ID
					}
				}
				return blueAPC != 0 && redAPC != 0
			}, "apc spawned from map vehicleSpawns")
			apc, _ := sim.VehicleByID(blueAPC)
			if apc.Type != "apc" || len(apc.Seats) != 9 || len(apc.Guns) != 1 || apc.Guns[0].Slot != "25mm_autocannon" || !apc.Alive {
				t.Fatalf("apc view = %+v", apc)
			}
			waitFor(t, 3*time.Second, func() bool {
				st, ok := colDriver.lastState()
				if !ok {
					return false
				}
				for _, v := range st.Vehicles {
					if v.ID == blueAPC && v.Type == "apc" && v.SeatCount == 9 && len(v.Weapons) == 1 && v.Weapons[0].Slot == "25mm_autocannon" && v.Weapons[0].Ammo == 50 {
						return true
					}
				}
				return false
			}, "apc VehiclesState with 25mm weapon on driver transport")

			if !sim.TeleportPlayer(driverID, mapbake.Vec3{apc.Pos[0] + 2, apc.Pos[1], apc.Pos[2]}, 0, 0) {
				t.Fatal("teleport driver near apc failed")
			}
			red, _ := sim.VehicleByID(redAPC)
			if !sim.TeleportPlayer(enemyID, mapbake.Vec3{red.Pos[0] + 2, red.Pos[1], red.Pos[2]}, 0, 0) {
				t.Fatal("teleport enemy near red apc failed")
			}
			sendCmd := func(c *client.Client, cmd protocol.VehicleCommand) {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendVehicleCommand(ctx, cmd); err != nil {
					t.Fatalf("SendVehicleCommand: %v", err)
				}
			}
			sendCmd(driver, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: blueAPC, Seat: 0})
			sendCmd(enemy, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: redAPC, Seat: 0})
			waitFor(t, 3*time.Second, func() bool {
				b, _ := sim.VehicleByID(blueAPC)
				r, _ := sim.VehicleByID(redAPC)
				return b.Seats[0] == driverID && r.Seats[0] == enemyID
			}, "driver + enemy seated")

			sendInput := func(c *client.Client, seq *uint32, in protocol.ClientInput) {
				t.Helper()
				*seq++
				in.Seq = *seq
				in.ClientTick = *seq
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendInput(ctx, in); err != nil {
					t.Errorf("SendInput: %v", err)
				}
			}
			startPos := apc.Pos
			var dseq uint32
			for i := 0; i < 40; i++ {
				sendInput(driver, &dseq, protocol.ClientInput{MoveZ: -1, Yaw: apc.Yaw, Pitch: -0.05})
				time.Sleep(12 * time.Millisecond)
			}
			waitFor(t, 3*time.Second, func() bool {
				v, _ := sim.VehicleByID(blueAPC)
				return v.Speed > 2 && (v.Pos[0] != startPos[0] || v.Pos[2] != startPos[2])
			}, "apc driven by gateway input")

			// Driver fires the 25mm autocannon via reliable gun command.
			sendInput(driver, &dseq, protocol.ClientInput{Yaw: apc.Yaw, Pitch: -0.05})
			sendCmd(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: blueAPC, Seat: 0})
			waitFor(t, 3*time.Second, func() bool {
				return colDriver.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleGunFired && ev.ActorID == driverID && ev.TargetID == blueAPC && ev.Text == "25mm_autocannon" && ev.Param2 == 49
				})
			}, "VehicleGunFired event with consumed ammo on driver transport")
			waitFor(t, 5*time.Second, func() bool {
				return colDriver.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleShellExploded && ev.ActorID == driverID && ev.TargetID == blueAPC
				})
			}, "VehicleShellExploded event on driver transport")
			waitFor(t, 3*time.Second, func() bool {
				st, ok := colDriver.lastState()
				if !ok {
					return false
				}
				for _, v := range st.Vehicles {
					if v.ID == blueAPC && len(v.Weapons) == 1 && (v.Weapons[0].Ammo < 50 || v.Weapons[0].Cooldown > 0) {
						return true
					}
				}
				return false
			}, "25mm fire state (ammo/cooldown) replicated in VehiclesState")

			// Anti-vehicle countermeasure destroys the occupied red APC: occupant
			// is dismounted, VehicleDestroyed/Exited events broadcast, state alive=false.
			res, ok := sim.ApplyVehicleDamageTyped(redAPC, driverID, 500, "rpg_tandem", "rpg7")
			if !ok || !res.Destroyed || res.ArmorClass != "H-Armor" {
				t.Fatalf("rpg destroy red apc = %+v ok=%v", res, ok)
			}
			waitFor(t, 3*time.Second, func() bool {
				return colEnemy.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleDestroyed && ev.TargetID == redAPC
				})
			}, "VehicleDestroyed event on enemy transport")
			waitFor(t, 3*time.Second, func() bool {
				return colEnemy.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleExited && ev.TargetID == redAPC && ev.ActorID == enemyID && ev.Text == "destroyed"
				})
			}, "VehicleExited destroyed event on enemy transport")
			waitFor(t, 3*time.Second, func() bool {
				st, ok := colEnemy.lastState()
				if !ok {
					return false
				}
				for _, v := range st.Vehicles {
					if v.ID == redAPC && !v.Alive && v.Health == 0 {
						return true
					}
				}
				return false
			}, "destroyed APC replicated in VehiclesState")
			if rv, _ := sim.VehicleByID(redAPC); rv.Alive || rv.Health != 0 || rv.RespawnTick == 0 {
				t.Fatalf("destroyed APC view = %+v", rv)
			}
			_ = colDriver
			_ = colEnemy
		})
	}
}
