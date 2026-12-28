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

type engineerCollector struct {
	c      *client.Client
	stop   chan struct{}
	done   chan struct{}
	mu     sync.Mutex
	events []protocol.Event
	tools  []protocol.ToolState
}

func startEngineerCollector(c *client.Client) *engineerCollector {
	col := &engineerCollector{c: c, stop: make(chan struct{}), done: make(chan struct{})}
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
			case protocol.MessageToolState:
				st, err := protocol.DecodeToolState(frame)
				if err != nil {
					continue
				}
				col.mu.Lock()
				col.tools = append(col.tools, st)
				col.mu.Unlock()
			}
		}
	}()
	return col
}

func (c *engineerCollector) hasEvent(pred func(protocol.Event) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, ev := range c.events {
		if pred(ev) {
			return true
		}
	}
	return false
}

func (c *engineerCollector) hasTool(pred func(protocol.ToolState) bool) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, st := range c.tools {
		if pred(st) {
			return true
		}
	}
	return false
}

func (c *engineerCollector) close() {
	close(c.stop)
	_ = c.c.Close()
	<-c.done
}

func TestGatewayEngineerRPGVariantFireHitAndRejectAudit(t *testing.T) {
	env := newTestEnv(t, nil)
	eng, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.Loadout = protocol.LoadoutRequest{
			ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9", Gadget: "rpg7", Armor: "standard",
		}
	})
	if err != nil {
		t.Fatalf("dial engineer: %v", err)
	}
	evJoin := expectPlayerJoined(t, eng)
	engID := evJoin.ActorID
	colEng := startEngineerCollector(eng)
	defer colEng.close()

	target, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.Loadout = protocol.LoadoutRequest{
			ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		}
	})
	if err != nil {
		t.Fatalf("dial target: %v", err)
	}
	evTarget := expectPlayerJoined(t, target)
	targetID := evTarget.ActorID
	colTarget := startEngineerCollector(target)
	defer colTarget.close()

	waitFor(t, 2*time.Second, func() bool {
		return env.srv.RoomSimulation().PlayerCount() == 2
	}, "two players in room")
	sim := env.srv.RoomSimulation()
	// Open corner similar to combat gateway tests.
	const sx, sz, tz = -30.0, -30.0, -40.0
	world := sim.World()
	sy := world.HeightAt(sx, sz)
	ty := world.HeightAt(sx, tz)
	if !sim.TeleportPlayer(engID, mapbake.Vec3{sx, sy, sz}, 0, 0) ||
		!sim.TeleportPlayer(targetID, mapbake.Vec3{sx, ty, tz}, 0, 0) {
		t.Fatal("teleport failed")
	}
	sim.SetPlayerVitals(targetID, 100, 30)

	// Illegal tool request from assault is rejected/audited but connection stays open.
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	err = target.SendToolCommand(ctx, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "heat"})
	cancel()
	if err != nil {
		t.Fatalf("send illegal tool command: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		return colTarget.hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventToolDenied && ev.ActorID == targetID && ev.Text == "invalid_equipment"
		})
	}, "illegal equipment tool denied")
	waitFor(t, 2*time.Second, func() bool {
		return colTarget.hasTool(func(st protocol.ToolState) bool {
			return !st.Accepted && st.Reason == "invalid_equipment"
		})
	}, "rejected ToolState")
	if c := sim.ToolRejectCounts()["invalid_equipment"]; c < 1 {
		t.Fatalf("invalid_equipment audit = %d", c)
	}

	// Engineer selects FRAG variant (authoritative ammo switch) and waits out switch cooldown.
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	err = eng.SendToolCommand(ctx, protocol.ToolCommand{Action: protocol.ToolActionSelectVariant, Variant: "frag"})
	cancel()
	if err != nil {
		t.Fatalf("send select frag: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		return colEng.hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventAmmoVariantChanged && ev.ActorID == engID && ev.Text == "frag"
		})
	}, "ammo variant changed event")
	waitFor(t, 2*time.Second, func() bool {
		st, ok := sim.ToolStateForPlayer(engID)
		return ok && st.Variant == "frag" && st.Cooldown == 0
	}, "switch cooldown elapsed")

	// Aim at target chest and fire RPG with UseGadget.
	eyeY := sy + 1.4
	chestY := ty + 1.0
	pitch := math.Atan2(chestY-eyeY, 10)
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	err = eng.SendInput(ctx, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: pitch, Buttons: protocol.ButtonUseGadget})
	cancel()
	if err != nil {
		t.Fatalf("send fire input: %v", err)
	}
	waitFor(t, 3*time.Second, func() bool {
		return colEng.hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventShotFired && ev.ActorID == engID && ev.Param1 == 200
		}) && colEng.hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventRPGExploded && ev.ActorID == engID && ev.Text == "frag"
		})
	}, "RPG shot and explosion events")
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MedicalStateForPlayer(targetID)
		return ok && ms.Downed && !ms.Dead
	}, "frag blast downs target")
	waitFor(t, 2*time.Second, func() bool {
		return colEng.hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventCombatDamage && ev.ActorID == engID &&
				ev.TargetID == targetID && ev.Param1 == 200 && (ev.Param2&2) != 0
		})
	}, "explosion CombatDamage")
	st, ok := sim.ToolStateForPlayer(engID)
	if !ok || st.Variant != "frag" {
		t.Fatalf("tool state after fire = %+v ok=%v", st, ok)
	}
	for _, v := range st.Variants {
		if v.ID == "frag" && (v.Ammo != 0 || v.Reserve != 5) {
			t.Fatalf("frag ammo after fire = %+v, want 0/5", v)
		}
	}
	// Connection stays usable after illegal request rejections.
	if err := target.Close(); err != nil {
		t.Fatalf("close target: %v", err)
	}
}

func TestGatewayEngineerRepairVehicle(t *testing.T) {
	env := newTestEnv(t, nil)
	c, err := env.dialWS(env.keys.token(t), func(o *client.Options) {
		o.Loadout = protocol.LoadoutRequest{
			ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9", Gadget: "repair_tool", Armor: "standard",
		}
	})
	if err != nil {
		t.Fatalf("dial engineer: %v", err)
	}
	evJoin := expectPlayerJoined(t, c)
	playerID := evJoin.ActorID
	col := startEngineerCollector(c)
	defer col.close()

	sim := env.srv.RoomSimulation()
	var truckID uint32
	var truckPos mapbake.Vec3
	waitFor(t, 2*time.Second, func() bool {
		for _, v := range sim.Vehicles() {
			if v.SpawnID == "blue-truck-1" {
				if v.Team != 1 {
					continue
				}
				truckID = v.ID
				truckPos = v.Pos
				return true
			}
		}
		return false
	}, "blue truck spawned")
	if truckPos[0] == 0 && truckPos[2] == 0 {
		// Find any blue truck fallback.
		for _, v := range sim.Vehicles() {
			if v.Type == "truck" && v.Team == 1 {
				truckID, truckPos = v.ID, v.Pos
				break
			}
		}
	}
	res, ok := sim.ApplyVehicleDamage(truckID, 0, 100, "test")
	if !ok || res.Health != 200 {
		t.Fatalf("setup damage = %+v ok=%v", res, ok)
	}
	if !sim.TeleportPlayer(playerID, mapbake.Vec3{truckPos[0], truckPos[1], truckPos[2] + 2.5}, 0, 0) {
		t.Fatal("teleport failed")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	err = c.SendToolCommand(ctx, protocol.ToolCommand{
		Action: protocol.ToolActionRepair, TargetKind: protocol.RepairTargetVehicle, TargetID: truckID,
	})
	cancel()
	if err != nil {
		t.Fatalf("send repair command: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		return col.hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventRepairState && ev.ActorID == playerID &&
				ev.TargetID == truckID && ev.Param1 == 223 && ev.Param2 == 300
		})
	}, "repair state event")
	waitFor(t, 2*time.Second, func() bool {
		return col.hasTool(func(st protocol.ToolState) bool {
			return st.Accepted && st.ToolID == "repair_tool" && st.TargetID == truckID &&
				st.TargetHealth == 223 && st.TargetMaxHealth == 300
		})
	}, "repair ToolState")
	var health int
	for _, v := range sim.Vehicles() {
		if v.ID == truckID {
			health = v.Health
		}
	}
	if health != 223 {
		t.Fatalf("truck health = %d, want 223", health)
	}
}
