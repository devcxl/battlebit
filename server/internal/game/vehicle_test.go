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

type vehicleCollector struct {
	c      *client.Client
	stop   chan struct{}
	done   chan struct{}
	mu     sync.Mutex
	events []protocol.Event
	states []protocol.VehiclesState
}

func startVehicleCollector(c *client.Client) *vehicleCollector {
	col := &vehicleCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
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
			case protocol.MessageVehiclesState:
				st, err := protocol.DecodeVehiclesState(frame)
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

func (c *vehicleCollector) hasEvent(pred func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if pred(ev) {
			return true
		}
	}
	return false
}

func (c *vehicleCollector) lastState() (protocol.VehiclesState, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.states) == 0 {
		return protocol.VehiclesState{}, false
	}
	return c.states[len(c.states)-1], true
}

func (c *vehicleCollector) close() {
	close(c.stop)
	_ = c.c.Close()
	<-c.done
}

func TestGatewayVehicleEnterDriveSwitchExitBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			driver, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial driver: %v", err)
			}
			expectPlayerJoined(t, driver)
			colDriver := startVehicleCollector(driver)

			passenger, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial passenger: %v", err)
			}
			expectPlayerJoined(t, passenger)
			colPassenger := startVehicleCollector(passenger)

			waitFor(t, 2*time.Second, func() bool {
				return env.srv.RoomSimulation().PlayerCount() == 2
			}, "two players in room")
			sim := env.srv.RoomSimulation()
			snap := sim.Snapshot()
			if len(snap.Entities) != 2 {
				t.Fatalf("snapshot entities = %d, want 2", len(snap.Entities))
			}
			driverID, passengerID := snap.Entities[0].ID, snap.Entities[1].ID

			// Wait for periodic VehiclesState to arrive over the real transport.
			var truckID uint32
			waitFor(t, 2*time.Second, func() bool {
				for _, v := range sim.Vehicles() {
					if v.SpawnID == "blue-truck-1" {
						truckID = v.ID
						return true
					}
				}
				return false
			}, "truck spawned from map vehicleSpawns")
			truck, _ := sim.VehicleByID(truckID)
			if truck.Type != "truck" || len(truck.Seats) != 6 || !truck.Alive {
				t.Fatalf("truck view = %+v", truck)
			}
			waitFor(t, 2*time.Second, func() bool {
				st, ok := colDriver.lastState()
				if !ok || len(st.Vehicles) == 0 {
					return false
				}
				for _, v := range st.Vehicles {
					if v.ID == truckID && v.Type == "truck" && v.MaxHealth == 300 {
						return true
					}
				}
				return false
			}, "VehiclesState frame on driver transport")

			near := mapbake.Vec3{truck.Pos[0], 0, truck.Pos[2] + 2}
			if !sim.TeleportPlayer(driverID, near, 0, 0) || !sim.TeleportPlayer(passengerID, near, 0, 0) {
				t.Fatal("teleport players near truck failed")
			}

			sendCmd := func(c *client.Client, cmd protocol.VehicleCommand) {
				t.Helper()
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if err := c.SendVehicleCommand(ctx, cmd); err != nil {
					t.Fatalf("SendVehicleCommand: %v", err)
				}
			}

			// Driver enters seat 0 (reliable command -> room adjudication).
			sendCmd(driver, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: truckID, Seat: 0})
			waitFor(t, 2*time.Second, func() bool {
				v, _ := sim.VehicleByID(truckID)
				return v.Seats[0] == driverID
			}, "driver seated")
			waitFor(t, 2*time.Second, func() bool {
				return colDriver.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleEntered && ev.ActorID == driverID && ev.TargetID == truckID && ev.Param1 == 0
				})
			}, "VehicleEntered event")
			if !simSetPlayerRiding(t, sim, driverID, truckID) {
				t.Fatal("driver position not synced to seat")
			}

			// Drive through real input frames; vehicle pos must change.
			startPos := truck.Pos
			var seq uint32
			for i := 0; i < 60; i++ {
				seq++
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				err := driver.SendInput(ctx, protocol.ClientInput{Seq: seq, ClientTick: seq, MoveZ: -1, Yaw: 0})
				cancel()
				if err != nil {
					t.Fatalf("SendInput: %v", err)
				}
				time.Sleep(12 * time.Millisecond)
			}
			waitFor(t, 2*time.Second, func() bool {
				v, _ := sim.VehicleByID(truckID)
				return v.Speed > 2 && (v.Pos[2] < startPos[2]-1 || v.Pos[0] != startPos[0])
			}, "vehicle driven by gateway input")

			// Passenger enters seat 2 (broadcast seat state to both clients).
			sendCmd(passenger, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: truckID, Seat: 2})
			waitFor(t, 2*time.Second, func() bool {
				v, _ := sim.VehicleByID(truckID)
				return v.Seats[2] == passengerID
			}, "passenger seated")
			waitFor(t, 2*time.Second, func() bool {
				st, ok := colPassenger.lastState()
				if !ok {
					return false
				}
				for _, v := range st.Vehicles {
					if v.ID != truckID {
						continue
					}
					foundDriver, foundPassenger := false, false
					for _, seat := range v.Seats {
						if seat.Seat == 0 && seat.PlayerID == driverID {
							foundDriver = true
						}
						if seat.Seat == 2 && seat.PlayerID == passengerID {
							foundPassenger = true
						}
					}
					if foundDriver && foundPassenger {
						return true
					}
				}
				return false
			}, "both clients observe seat synchronization")

			// Driver switches seats (Q/seat command); occupied seat switch is denied.
			sendCmd(driver, protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: truckID, Seat: 2})
			waitFor(t, 2*time.Second, func() bool {
				return colDriver.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleDenied && ev.ActorID == driverID && ev.Text == "seat_occupied"
				})
			}, "occupied seat switch denied event")
			if sim.VehicleRejectCounts()["seat_occupied"] == 0 {
				t.Fatal("seat_occupied rejection not audited")
			}
			sendCmd(driver, protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: truckID, Seat: 1})
			waitFor(t, 2*time.Second, func() bool {
				v, _ := sim.VehicleByID(truckID)
				return v.Seats[1] == driverID && v.Seats[0] == 0
			}, "driver seat switch")
			waitFor(t, 2*time.Second, func() bool {
				return colDriver.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleSeatChanged && ev.ActorID == driverID && ev.Param1 == 0 && ev.Param2 == 1
				})
			}, "VehicleSeatChanged event")

			// Passenger moves to driver seat and can drive.
			sendCmd(passenger, protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: truckID, Seat: 0})
			waitFor(t, 2*time.Second, func() bool {
				v, _ := sim.VehicleByID(truckID)
				return v.Seats[0] == passengerID
			}, "passenger takes driver seat")

			// Driver exits; exit again is rejected and audited without disconnect.
			sendCmd(driver, protocol.VehicleCommand{Action: protocol.VehicleActionExit})
			waitFor(t, 2*time.Second, func() bool {
				v, _ := sim.VehicleByID(truckID)
				return v.Seats[1] == 0
			}, "driver exited")
			waitFor(t, 2*time.Second, func() bool {
				return colDriver.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleExited && ev.ActorID == driverID && ev.Text == "exit"
				})
			}, "VehicleExited event")
			sendCmd(driver, protocol.VehicleCommand{Action: protocol.VehicleActionExit})
			waitFor(t, 2*time.Second, func() bool {
				return colDriver.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleDenied && ev.ActorID == driverID && ev.Text == "not_in_vehicle"
				})
			}, "exit on foot denied event")
			if sim.VehicleRejectCounts()["not_in_vehicle"] == 0 {
				t.Fatal("not_in_vehicle rejection not audited")
			}
			// Session stayed alive: valid input/command still works after reject.
			seq++
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			if err := driver.SendInput(ctx, protocol.ClientInput{Seq: seq, ClientTick: seq}); err != nil {
				cancel()
				t.Fatalf("session disconnected after vehicle rejection: %v", err)
			}
			cancel()

			// Reserved damage interface destroys vehicle, dismounts passenger.
			res, ok := sim.ApplyVehicleDamage(truckID, driverID, 9999, "test")
			if !ok || !res.Destroyed {
				t.Fatalf("ApplyVehicleDamage = %+v ok=%v", res, ok)
			}
			waitFor(t, 2*time.Second, func() bool {
				v, _ := sim.VehicleByID(truckID)
				return !v.Alive && v.Seats[0] == 0
			}, "vehicle destroyed/dismounted")
			waitFor(t, 2*time.Second, func() bool {
				return colPassenger.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleDestroyed && ev.TargetID == truckID
				}) && colPassenger.hasEvent(func(ev protocol.Event) bool {
					return ev.Kind == protocol.EventVehicleExited && ev.ActorID == passengerID && ev.Text == "destroyed"
				})
			}, "destroy event and occupant exit")
			waitFor(t, 2*time.Second, func() bool {
				st, ok := colPassenger.lastState()
				if !ok {
					return false
				}
				for _, v := range st.Vehicles {
					if v.ID == truckID && !v.Alive && v.Health == 0 {
						return true
					}
				}
				return false
			}, "destroyed VehiclesState on client")

			colDriver.close()
			colPassenger.close()
		})
	}
}

// simSetPlayerRiding verifies the authoritative player state follows the seat.
func simSetPlayerRiding(t *testing.T, sim interface {
	AuthorityState(uint32) (protocol.AuthorityState, bool)
}, playerID, vehicleID uint32) bool {
	t.Helper()
	st, ok := sim.AuthorityState(playerID)
	if !ok {
		return false
	}
	return st.Flags&protocol.AuthorityFlagRiding != 0
}
