package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/recon"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

func fastReconConfig() *recon.Config {
	cfg := recon.DefaultConfig()
	d := &cfg.AirDrone
	d.CooldownSeconds = 0.05
	d.LifetimeSeconds = 4.0
	d.ScanIntervalSeconds = 0.05
	d.ScanRadius = 22
	d.MaxDistanceFromOwner = 30
	d.MaxAltitude = 10
	d.Speed = 12
	d.VerticalSpeed = 8
	return cfg
}

func reconRoom(t *testing.T, boxes []mapbake.StaticBox, spawns []mapbake.VehicleSpawn, mutate func(*Config)) *Room {
	t.Helper()
	world := vehicleTestWorld(t, 400, boxes, spawns)
	return newTestRoom(t, world, 11, func(c *Config) {
		c.Recon = fastReconConfig()
		if c.Combat.Registry == nil {
			c.Combat.Registry = zeroSpreadAll(t)
		}
		if mutate != nil {
			mutate(c)
		}
	})
}

func reconLoadout(gadget string) classes.Loadout {
	if gadget == "" {
		gadget = "air_drone"
	}
	return classes.Loadout{ClassID: "recon", Primary: "m200", Secondary: "m9", Gadget: gadget, Armor: "light"}
}

func joinRecon(t *testing.T, r *Room, gadget string) uint32 {
	t.Helper()
	id, err := r.JoinWithLoadout(reconLoadout(gadget))
	if err != nil {
		t.Fatalf("join recon gadget=%s: %v", gadget, err)
	}
	return id
}

func decodeReconStatesFor(t *testing.T, frames []Outbound, playerID uint32) []protocol.ReconState {
	t.Helper()
	var out []protocol.ReconState
	for _, f := range frames {
		if f.PlayerID != playerID || protocol.MessageTypeOf(f.Data) != protocol.MessageReconState {
			continue
		}
		st, err := protocol.DecodeReconState(f.Data)
		if err != nil {
			t.Fatalf("decode recon state: %v", err)
		}
		out = append(out, st)
	}
	return out
}

func framesEventsFor(frames []Outbound, playerID uint32) []protocol.Event {
	var out []protocol.Event
	for _, f := range frames {
		if f.PlayerID != playerID || protocol.MessageTypeOf(f.Data) != protocol.MessageEvent {
			continue
		}
		ev, err := protocol.DecodeEvent(f.Data)
		if err != nil {
			continue
		}
		out = append(out, ev)
	}
	return out
}

func TestRoomReconDroneDeployControlsLifecycleAndAudit(t *testing.T) {
	r := reconRoom(t, nil, nil, nil)
	reconID := joinRecon(t, r, "air_drone")
	assault, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join assault: %v", err)
	}
	r.SetPlayerTeam(reconID, TeamBlue)
	r.SetPlayerTeam(assault, TeamRed)
	r.TeleportPlayer(reconID, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(assault, mapbake.Vec3{100, 0, 100}, 0, 0)
	r.Step()

	// Non-Recon permission rejection + audit + state reason.
	if err := r.RequestReconCommand(assault, protocol.ReconCommand{Action: protocol.ReconActionDeploy}); !errors.Is(err, ErrReconRejected) ||
		r.ReconRejectCounts()["invalid_equipment"] != 1 {
		t.Fatalf("assault deploy err=%v counts=%v", err, r.ReconRejectCounts())
	}
	if log := r.ReconRejectLog(); len(log) != 1 || log[0].Reason != "invalid_equipment" {
		t.Fatalf("reject log = %+v", log)
	}

	// Recon (with default air_drone gadget) deploys, gets event + state.
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDeploy}); err != nil {
		t.Fatalf("deploy: %v", err)
	}
	frames := r.Step()
	if !hasEventKind(decodeEvents(t, frames), protocol.EventDroneDeployed) {
		t.Fatalf("missing DroneDeployed event")
	}
	states := decodeReconStatesFor(t, frames, reconID)
	if len(states) == 0 || !states[len(states)-1].DroneActive || states[len(states)-1].DroneUses != 1 {
		t.Fatalf("recon state after deploy = %+v", states)
	}
	if len(r.Drones()) != 1 {
		t.Fatalf("active drones = %d", len(r.Drones()))
	}

	// Immediate redeploy rejected cooldown (and active limit when cooldown cleared).
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDeploy}); !errors.Is(err, ErrReconRejected) ||
		r.ReconRejectCounts()["cooldown"] != 1 {
		t.Fatalf("cooldown deploy err=%v counts=%v", err, r.ReconRejectCounts())
	}
	r.players[reconID].Drone.Cooldown = 0
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDeploy}); !errors.Is(err, ErrReconRejected) ||
		r.ReconRejectCounts()["limit_reached"] != 1 {
		t.Fatalf("limit deploy err=%v counts=%v", err, r.ReconRejectCounts())
	}

	// Invalid control input rejected without changing state; NaN rejected.
	bad := protocol.ReconCommand{Action: protocol.ReconActionControl, MoveX: 2, Yaw: 0}
	if err := r.RequestReconCommand(reconID, bad); !errors.Is(err, ErrReconRejected) ||
		r.ReconRejectCounts()["invalid_input"] != 1 {
		t.Fatalf("invalid control err=%v counts=%v", err, r.ReconRejectCounts())
	}
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionControl, MoveZ: math.NaN()}); !errors.Is(err, ErrReconRejected) {
		t.Fatalf("nan control err=%v", err)
	}

	// Control forward: drone moves horizontally, altitude clamped, distance bounded.
	start := r.Drones()[0]
	if start.Pos[1] < 1.5-1e-6 {
		t.Fatalf("deploy altitude too low: %v", start.Pos)
	}
	for i := 0; i < 20; i++ {
		if err := r.RequestReconCommand(reconID, protocol.ReconCommand{
			Action: protocol.ReconActionControl, MoveZ: -1, Vertical: 1, Yaw: 0,
		}); err != nil {
			t.Fatalf("control: %v", err)
		}
		r.Step()
	}
	after := r.Drones()[0]
	if after.Pos[2] >= start.Pos[2]-0.5 {
		t.Fatalf("drone did not move forward: start=%v after=%v", start.Pos, after.Pos)
	}
	ground := r.world.HeightAt(after.Pos[0], after.Pos[2])
	if after.Pos[1] > ground+r.cfg.Recon.AirDrone.MaxAltitude+1e-6 {
		t.Fatalf("drone exceeded max altitude: %v", after.Pos)
	}
	// Keep flying forward until distance limit; never exceeds MaxDistanceFromOwner.
	for i := 0; i < 120; i++ {
		_ = r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionControl, MoveZ: -1, Yaw: 0})
		r.Step()
	}
	far := r.Drones()[0]
	dist := math.Hypot(far.Pos[0], far.Pos[2])
	if dist > r.cfg.Recon.AirDrone.MaxDistanceFromOwner+1e-6 {
		t.Fatalf("drone exceeded owner distance: %.2f > %.2f", dist, r.cfg.Recon.AirDrone.MaxDistanceFromOwner)
	}

	// Recall removes drone with event and clears active flag.
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionRecall}); err != nil {
		t.Fatalf("recall: %v", err)
	}
	frames = r.Step()
	rm := findEvent(decodeEvents(t, frames), protocol.EventDroneRemoved)
	if rm == nil || rm.Text != "recalled" {
		t.Fatalf("missing DroneRemoved recalled: %+v", rm)
	}
	if len(r.Drones()) != 0 {
		t.Fatal("drone still active after recall")
	}
	// No active drone -> control/detonate rejected no_drone.
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDetonate}); !errors.Is(err, ErrReconRejected) ||
		r.ReconRejectCounts()["no_drone"] != 1 {
		t.Fatalf("detonate without drone err=%v counts=%v", err, r.ReconRejectCounts())
	}
	// Second deploy available (maxDeployments 2); expires on lifetime.
	r.players[reconID].Drone.Cooldown = 0
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDeploy}); err != nil {
		t.Fatalf("second deploy: %v", err)
	}
	r.Step()
	for i := 0; i < 260 && len(r.Drones()) > 0; i++ {
		r.Step()
	}
	if len(r.Drones()) != 0 {
		t.Fatal("drone did not expire")
	}
	// No uses left.
	r.players[reconID].Drone.Cooldown = 0
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDeploy}); !errors.Is(err, ErrReconRejected) ||
		r.ReconRejectCounts()["no_uses"] != 1 {
		t.Fatalf("no_uses err=%v counts=%v", err, r.ReconRejectCounts())
	}
	r.ResetDestruction()
	if len(r.Drones()) != 0 {
		t.Fatal("reset did not clear drones")
	}
}

func findEvent(events []protocol.Event, kind protocol.EventKind) *protocol.Event {
	for i := range events {
		if events[i].Kind == kind {
			return &events[i]
		}
	}
	return nil
}

func TestRoomReconDroneScanDetectionTeamReportAndAutoMarker(t *testing.T) {
	r := reconRoom(t, nil, nil, nil)
	reconID := joinRecon(t, r, "air_drone")
	teammate, err := r.JoinWithLoadout(classes.Loadout{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join teammate: %v", err)
	}
	enemy, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join enemy: %v", err)
	}
	r.SetPlayerTeam(reconID, TeamBlue)
	r.SetPlayerTeam(teammate, TeamBlue)
	r.SetPlayerTeam(enemy, TeamRed)
	r.TeleportPlayer(reconID, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(teammate, mapbake.Vec3{5, 0, 5}, 0, 0)
	r.TeleportPlayer(enemy, mapbake.Vec3{0, 0, -12}, 0, 0)
	r.Step()

	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDeploy}); err != nil {
		t.Fatalf("deploy: %v", err)
	}
	r.Step()
	// Scan interval 0.05s = 3 ticks.
	frames := r.Step()
	frames = append(frames, r.Step()...)
	frames = append(frames, r.Step()...)
	state, ok := r.ReconStateForPlayer(reconID)
	if !ok || len(state.Detected) == 0 || state.Detected[0].PlayerID != enemy {
		t.Fatalf("recon detection state = %+v ok=%v", state, ok)
	}
	teamState, ok := r.ReconStateForPlayer(teammate)
	if !ok || len(teamState.Drones) != 1 || len(teamState.Drones[0].Detected) != 1 {
		t.Fatalf("teammate drone reporting = %+v ok=%v", teamState, ok)
	}
	enemyState, _ := r.ReconStateForPlayer(enemy)
	if len(enemyState.Drones) != 0 || len(enemyState.Detected) != 0 || enemyState.MarkerBonus {
		t.Fatalf("enemy saw recon intel: %+v", enemyState)
	}
	// DroneDetected events delivered to team only.
	if !hasEventKind(framesEventsFor(frames, reconID), protocol.EventDroneDetected) {
		t.Fatal("owner missing DroneDetected event")
	}
	if hasEventKind(framesEventsFor(frames, enemy), protocol.EventDroneDetected) {
		t.Fatal("enemy received DroneDetected event")
	}
	// Auto marker created with Recon bonus; visible to team, invisible to enemy.
	markers := r.ActiveMarkers()
	if len(markers) == 0 {
		t.Fatal("auto marker not created")
	}
	m := markers[len(markers)-1]
	if !m.Bonus || m.Type != protocol.MarkerTypeEnemy || m.Scope != protocol.MarkerScopeTeam {
		t.Fatalf("auto marker = %+v", m)
	}
	if m.ExpireTick-m.CreatedTick != r.markerTTLTicksForLocked(r.players[reconID]) {
		t.Fatalf("auto marker ttl = %d, want %d", m.ExpireTick-m.CreatedTick, r.markerTTLTicksForLocked(r.players[reconID]))
	}
	enemyMarkers, _ := r.MarkerStateForPlayer(enemy)
	if len(enemyMarkers.Markers) != 0 {
		t.Fatalf("enemy saw markers: %+v", enemyMarkers.Markers)
	}
	teamMarkers, _ := r.MarkerStateForPlayer(teammate)
	if len(teamMarkers.Markers) == 0 || !teamMarkers.Markers[0].Bonus {
		t.Fatalf("teammate markers = %+v", teamMarkers.Markers)
	}
	// Owner death removes drone.
	r.SetPlayerVitals(reconID, 0, 0)
	r.Step()
	if len(r.Drones()) != 0 {
		t.Fatal("drone survived owner downed")
	}
}

func TestRoomReconDroneDetonateDamageVehicleAndReset(t *testing.T) {
	spawns := []mapbake.VehicleSpawn{
		{ID: "red-truck", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{0, 0, -14}, YawDeg: 0},
	}
	r := reconRoom(t, nil, spawns, nil)
	reconID := joinRecon(t, r, "air_drone")
	enemy, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join enemy: %v", err)
	}
	r.SetPlayerTeam(reconID, TeamBlue)
	r.SetPlayerTeam(enemy, TeamRed)
	r.TeleportPlayer(reconID, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(enemy, mapbake.Vec3{0, 0, -12}, 0, 0)
	r.Step()
	truck := findVehicle(t, r, "red-truck")
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDeploy}); err != nil {
		t.Fatalf("deploy: %v", err)
	}
	// Fly drone toward enemy/truck.
	for i := 0; i < 40; i++ {
		_ = r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionControl, MoveZ: -1, Yaw: 0})
		r.Step()
	}
	drone := r.Drones()[0]
	if math.Abs(drone.Pos[2]-enemyPosZ(r, enemy)) > 8 {
		t.Fatalf("drone far from target: drone=%v enemy=%v", drone.Pos, r.players[enemy].Move.Pos)
	}
	r.SetPlayerVitals(enemy, 200, 0)
	if err := r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDetonate}); err != nil {
		t.Fatalf("detonate: %v", err)
	}
	frames := r.Step()
	events := decodeEvents(t, frames)
	if !hasEventKind(events, protocol.EventDroneDetonated) || !hasEventKind(events, protocol.EventDroneRemoved) {
		t.Fatalf("detonate events missing: %+v", eventKinds(events))
	}
	if r.players[enemy].Health >= 200 {
		t.Fatalf("detonation did not damage enemy: health=%d", r.players[enemy].Health)
	}
	afterTruck := findVehicle(t, r, "red-truck")
	if afterTruck.Health >= truck.Health {
		t.Fatalf("detonation did not damage vehicle: before=%d after=%d", truck.Health, afterTruck.Health)
	}
	if len(r.Drones()) != 0 {
		t.Fatal("drone still exists after detonation")
	}
}

func enemyPosZ(r *Room, id uint32) float64 {
	return r.players[id].Move.Pos[2]
}

func TestRoomReconMarkerBonusDiffersFromRegularClasses(t *testing.T) {
	r := reconRoom(t, nil, nil, func(c *Config) { c.Marker.MaxRange = 100 })
	reconID := joinRecon(t, r, "air_drone")
	assault, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join assault: %v", err)
	}
	r.SetPlayerTeam(reconID, TeamBlue)
	r.SetPlayerTeam(assault, TeamBlue)
	r.TeleportPlayer(reconID, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(assault, mapbake.Vec3{5, 0, 5}, 0, 0)
	r.Step()
	req := protocol.MarkerRequest{Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeEnemy, Scope: protocol.MarkerScopeTeam, PosX: 2, PosY: 0, PosZ: -2, Yaw: 0}
	if err := r.RequestMarker(reconID, req); err != nil {
		t.Fatalf("recon marker: %v", err)
	}
	if err := r.RequestMarker(assault, req); err != nil {
		t.Fatalf("assault marker: %v", err)
	}
	markers := r.ActiveMarkers()
	if len(markers) != 2 {
		t.Fatalf("markers = %+v", markers)
	}
	var rm, am *Marker
	for i := range markers {
		m := markers[i]
		if m.OwnerID == reconID {
			rm = &m
		}
		if m.OwnerID == assault {
			am = &m
		}
	}
	if rm == nil || am == nil {
		t.Fatalf("missing markers: %+v", markers)
	}
	if !rm.Bonus || am.Bonus {
		t.Fatalf("bonus flags recon=%v assault=%v", rm.Bonus, am.Bonus)
	}
	baseTTL := uint32(math.Ceil(r.cfg.Marker.TTLSeconds * float64(r.cfg.TickRate)))
	if rm.ExpireTick-rm.CreatedTick != uint32(math.Ceil(float64(baseTTL)*r.cfg.Recon.MarkerBonus.TTLMultiplier)) {
		t.Fatalf("recon TTL = %d, want %v", rm.ExpireTick-rm.CreatedTick, float64(baseTTL)*r.cfg.Recon.MarkerBonus.TTLMultiplier)
	}
	if am.ExpireTick-am.CreatedTick != baseTTL {
		t.Fatalf("assault TTL = %d, want %d", am.ExpireTick-am.CreatedTick, baseTTL)
	}
	// Cooldown: recon 30 ticks (base 60 * 0.5); at +40 assault still rejected, recon accepted.
	r.tick += 40
	req2 := req
	req2.PosX = 3
	if err := r.RequestMarker(assault, req2); !errors.Is(err, ErrMarkerCooldown) {
		t.Fatalf("assault cooldown err=%v", err)
	}
	if err := r.RequestMarker(reconID, req2); err != nil {
		t.Fatalf("recon half-cooldown at +40 err=%v", err)
	}
	// Range bonus: recon can mark at 1.5 * MaxRange, assault cannot.
	r.tick += 30
	far := protocol.MarkerRequest{Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeLocation, Scope: protocol.MarkerScopeTeam, PosX: r.cfg.Marker.MaxRange + 20, PosY: 0, PosZ: 0, Yaw: 0}
	if err := r.RequestMarker(assault, far); !errors.Is(err, ErrMarkerOutOfRange) {
		t.Fatalf("assault far marker err=%v", err)
	}
	if err := r.RequestMarker(reconID, far); err != nil {
		t.Fatalf("recon far marker err=%v (range multiplier)", err)
	}
	state, _ := r.ReconStateForPlayer(reconID)
	if !state.MarkerBonus || state.MarkerTTLMultiplier != r.cfg.Recon.MarkerBonus.TTLMultiplier ||
		state.MarkerCooldownMultiplier != r.cfg.Recon.MarkerBonus.CooldownMultiplier {
		t.Fatalf("recon marker bonus state = %+v", state)
	}
}

func TestRoomReconGrappleReuseWithAirDroneAndRejects(t *testing.T) {
	wall := testBox("wall", mapbake.Vec3{-10, 0, -17}, mapbake.Vec3{10, 5, -16})
	r := reconRoom(t, []mapbake.StaticBox{wall}, nil, nil)
	reconID := joinRecon(t, r, "air_drone")
	r.TeleportPlayer(reconID, mapbake.Vec3{0, 0, 10}, 0, 0)
	r.Step()
	submit(t, r, reconID, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0.05})
	r.Step()
	// Recon with default Air Drone gadget can still use the T25 grappling hook.
	if err := r.RequestSpecialCommand(reconID, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); err != nil {
		t.Fatalf("recon grapple fire with air_drone: %v", err)
	}
	frames := r.Step()
	if !hasEventKind(decodeEvents(t, frames), protocol.EventGrappleFired) {
		t.Fatal("missing GrappleFired for recon")
	}
	if p := r.players[reconID]; !p.Grapple.Active || p.Grapple.UsesRemaining != 2 {
		t.Fatalf("recon grapple state = %+v", p.Grapple)
	}
	// Cooldown / active rejection still applies.
	if err := r.RequestSpecialCommand(reconID, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); !errors.Is(err, ErrSpecialRejected) {
		t.Fatalf("recon active grapple err=%v", err)
	}
	// Non-recon unsupported class still rejected.
	sup, err := r.JoinWithLoadout(classes.Loadout{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy"})
	if err != nil {
		t.Fatal(err)
	}
	r.TeleportPlayer(sup, mapbake.Vec3{20, 0, 20}, 0, 0)
	if err := r.RequestSpecialCommand(sup, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); !errors.Is(err, ErrSpecialRejected) ||
		r.SpecialRejectCounts()["invalid_equipment"] < 1 {
		t.Fatalf("support grapple err=%v counts=%v", err, r.SpecialRejectCounts())
	}
	// Recon can also use explicit grappling_hook gadget loadout.
	r2 := reconRoom(t, []mapbake.StaticBox{wall}, nil, nil)
	reconHook := joinRecon(t, r2, "grappling_hook")
	r2.TeleportPlayer(reconHook, mapbake.Vec3{0, 0, 10}, 0, 0)
	submit(t, r2, reconHook, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0.05})
	r2.Step()
	if err := r2.RequestSpecialCommand(reconHook, protocol.SpecialCommand{Action: protocol.SpecialActionGrappleFire}); err != nil {
		t.Fatalf("recon grappling_hook loadout grapple: %v", err)
	}
}

func TestRoomReconSniperVehicleArmorDamageMatrix(t *testing.T) {
	type sniperCase struct {
		weapon string
		lDmg   float64
		hDmg   float64
	}
	cases := []sniperCase{
		{"m200", 15, 5},
		{"l96", 12, 3},
		{"ssg69", 10, 2},
	}
	for _, sc := range cases {
		t.Run(sc.weapon, func(t *testing.T) {
			for _, target := range []struct {
				name      string
				vehicle   string
				armor     vehicles.ArmorClass
				wantFinal int
			}{
				{"truck_L", "truck", vehicles.ArmorLight, int(math.Round(sc.lDmg))},
				{"heli_L", "helicopter", vehicles.ArmorLight, int(math.Round(sc.lDmg))},
				{"apc_H", "apc", vehicles.ArmorHeavy, int(math.Round(sc.hDmg * 0.5))},
			} {
				t.Run(target.name, func(t *testing.T) {
					spawns := []mapbake.VehicleSpawn{
						{ID: "red-target", Team: "red", Vehicle: target.vehicle, Position: mapbake.Vec3{0, 0, -20}, YawDeg: 0},
					}
					r := reconRoom(t, nil, spawns, func(c *Config) {
						if target.vehicle == "apc" {
							vehicleDefsWithAPC()(c)
						}
					})
					shooter, err := r.JoinWithLoadout(classes.Loadout{ClassID: "recon", Primary: sc.weapon, Secondary: "m9", Gadget: "air_drone", Armor: "light"})
					if err != nil {
						t.Fatalf("join recon: %v", err)
					}
					r.SetPlayerTeam(shooter, TeamBlue)
					r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0)
					r.Step()
					veh := findVehicle(t, r, "red-target")
					if veh.ArmorClass != target.armor {
						t.Fatalf("armor class = %s, want %s", veh.ArmorClass, target.armor)
					}
					events := fireOnce(t, r, shooter, 0, 0)
					after := findVehicle(t, r, "red-target")
					got := veh.Health - after.Health
					if got != target.wantFinal {
						t.Fatalf("sniper %s vs %s damage = %d, want %d (events=%+v)", sc.weapon, target.name, got, target.wantFinal, eventKinds(events))
					}
					var dmgEv *protocol.Event
					for i := range events {
						if events[i].Kind == protocol.EventVehicleDamaged {
							dmgEv = &events[i]
						}
					}
					if dmgEv == nil || dmgEv.ActorID != shooter || dmgEv.Text != sc.weapon || int(dmgEv.Value) != target.wantFinal {
						t.Fatalf("VehicleDamaged event = %+v", dmgEv)
					}
					if !hasEventKind(events, protocol.EventBulletImpact) {
						t.Fatal("missing BulletImpact event for vehicle hit")
					}
				})
			}
		})
	}
	// DMR configured 0 damage; sniper vs RPG difference.
	t.Run("dmr_zero_and_rpg_diff", func(t *testing.T) {
		spawns := []mapbake.VehicleSpawn{{ID: "red-truck", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{0, 0, -20}, YawDeg: 0}}
		r := reconRoom(t, nil, spawns, nil)
		shooter, err := r.JoinWithLoadout(classes.Loadout{ClassID: "recon", Primary: "g3", Secondary: "m9", Gadget: "air_drone", Armor: "light"})
		if err != nil {
			t.Fatal(err)
		}
		r.SetPlayerTeam(shooter, TeamBlue)
		r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0)
		r.Step()
		before := findVehicle(t, r, "red-truck")
		fireOnce(t, r, shooter, 0, 0)
		after := findVehicle(t, r, "red-truck")
		if after.Health != before.Health {
			t.Fatalf("DMR damaged vehicle by %d, want 0", before.Health-after.Health)
		}
		res, ok := r.ApplyVehicleDamageTyped(before.ID, shooter, 160, "rpg_heat", "rpg_heat")
		if !ok || res.FinalDamage != 160 {
			t.Fatalf("RPG heat damage = %+v ok=%v, want 160", res, ok)
		}
	})
}

func TestRoomReconDeterministicReplay(t *testing.T) {
	run := func() string {
		spawns := []mapbake.VehicleSpawn{{ID: "red-truck", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{0, 0, -20}, YawDeg: 0}}
		r := reconRoom(t, nil, spawns, nil)
		reconID := joinRecon(t, r, "air_drone")
		enemy, _ := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
		r.SetPlayerTeam(reconID, TeamBlue)
		r.SetPlayerTeam(enemy, TeamRed)
		r.TeleportPlayer(reconID, mapbake.Vec3{0, 0, 0}, 0, 0)
		r.TeleportPlayer(enemy, mapbake.Vec3{0, 0, -12}, 0, 0)
		r.Step()
		_ = r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionDeploy})
		r.Step()
		for i := 0; i < 30; i++ {
			_ = r.RequestReconCommand(reconID, protocol.ReconCommand{Action: protocol.ReconActionControl, MoveZ: -1, Vertical: 0.2, Yaw: 0.4})
			r.Step()
		}
		return r.Digest()
	}
	if d1, d2 := run(), run(); d1 != d2 {
		t.Fatalf("deterministic recon replay mismatch: %s vs %s", d1, d2)
	}
}
