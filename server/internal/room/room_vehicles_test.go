package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

func vehicleTestWorld(
	t *testing.T,
	size float64,
	boxes []mapbake.StaticBox,
	vehicleSpawns []mapbake.VehicleSpawn,
) *mapcollision.World {
	t.Helper()
	if boxes == nil {
		boxes = nil
	}
	pkg := mapbake.CollisionPackage{
		FormatVersion: mapbake.FormatVersion,
		MapID:         "vehicle-synthetic",
		Terrain: mapbake.BakedTerrain{
			Size: size, Resolution: 2, SamplesPerSide: int(size/2) + 1,
			Heights: make([]float64, (int(size/2)+1)*(int(size/2)+1)),
		},
		Bounds:        mapbake.Box3{Min: mapbake.Vec3{-size / 2, -100, -size / 2}, Max: mapbake.Vec3{size / 2, 100, size / 2}},
		PlayableSize:  size,
		SpatialHash:   mapbake.SpatialHashInfo{CellSize: 8},
		StaticBoxes:   boxes,
		SpawnZones:    flatSpawns(),
		VehicleSpawns: vehicleSpawns,
	}
	pkg.ContentHash = mapbake.ContentHashOfCollisionPackage(pkg)
	w, err := mapcollision.NewWorld(pkg)
	if err != nil {
		t.Fatalf("NewWorld: %v", err)
	}
	return w
}

func singleTruckSpawns(cooldown int) []mapbake.VehicleSpawn {
	return []mapbake.VehicleSpawn{
		{
			ID: "blue-truck-1", Team: "blue", Vehicle: "truck",
			Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0, CooldownSeconds: cooldown,
		},
	}
}

func findVehicle(t *testing.T, r *Room, spawnID string) VehicleView {
	t.Helper()
	for _, v := range r.Vehicles() {
		if v.SpawnID == spawnID {
			return v
		}
	}
	t.Fatalf("vehicle spawn %q not found in %+v", spawnID, r.Vehicles())
	return VehicleView{}
}

func driveInputs(t *testing.T, r *Room, id uint32, seq *uint32, ticks int, moveX, moveZ float64) {
	t.Helper()
	for i := 0; i < ticks; i++ {
		*seq++
		in := protocol.ClientInput{Seq: *seq, ClientTick: *seq, MoveX: moveX, MoveZ: moveZ, Yaw: 0}
		if err := r.SubmitInput(id, in); err != nil {
			t.Fatalf("SubmitInput: %v", err)
		}
		r.Step()
	}
}

func drainEventFrames(t *testing.T, frames []Outbound) (events []protocol.Event, vehiclesState []protocol.VehiclesState) {
	t.Helper()
	for _, f := range frames {
		if !f.Reliable || len(f.Data) == 0 {
			continue
		}
		switch protocol.MessageTypeOf(f.Data) {
		case protocol.MessageEvent:
			ev, err := protocol.DecodeEvent(f.Data)
			if err != nil {
				t.Fatalf("decode event: %v", err)
			}
			events = append(events, ev)
		case protocol.MessageVehiclesState:
			vs, err := protocol.DecodeVehiclesState(f.Data)
			if err != nil {
				t.Fatalf("decode vehicles state: %v", err)
			}
			vehiclesState = append(vehiclesState, vs)
		}
	}
	return events, vehiclesState
}

func TestRoomVehiclesSpawnFromMapConfigAndReset(t *testing.T) {
	world := vehicleTestWorld(t, 200, nil, []mapbake.VehicleSpawn{
		{ID: "blue-truck-1", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{-10, 0, -20}, YawDeg: 90, CooldownSeconds: 180},
		{ID: "red-truck-1", Team: "red", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 20}, YawDeg: 270},
		{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: mapbake.Vec3{-30, 0, 0}, YawDeg: 90},
		{ID: "blue-heli-1", Team: "blue", Vehicle: "helicopter", Position: mapbake.Vec3{-40, 0, 0}, YawDeg: 90},
		{ID: "unknown-1", Team: "blue", Vehicle: "boat", Position: mapbake.Vec3{-50, 0, 0}},
	})
	r := newTestRoom(t, world, 1, nil)
	views := r.Vehicles()
	if len(views) != 4 {
		t.Fatalf("spawned vehicles = %d (%+v), want 1 apc + 2 trucks + 1 helicopter", len(views), views)
	}
	// Sorted by spawn id: blue-apc-1, blue-heli-1, blue-truck-1, red-truck-1.
	if views[0].SpawnID != "blue-apc-1" || views[0].ID != 1 || views[1].SpawnID != "blue-heli-1" || views[1].ID != 2 || views[2].SpawnID != "blue-truck-1" || views[2].ID != 3 || views[3].SpawnID != "red-truck-1" || views[3].ID != 4 {
		t.Fatalf("vehicle order/ids unexpected: %+v", views)
	}
	apcView := views[0]
	if apcView.Type != "apc" || len(apcView.Seats) != 9 || apcView.ArmorClass != vehicles.ArmorHeavy || apcView.Health != 600 || len(apcView.Guns) != 1 || apcView.CooldownTicks != 180*60 {
		t.Fatalf("apc view = %+v", apcView)
	}
	heli := views[1]
	if heli.Type != "helicopter" || len(heli.Seats) != 8 || heli.CooldownTicks != 180*60 || heli.ArmorClass != vehicles.ArmorLight {
		t.Fatalf("helicopter view = %+v", heli)
	}
	bt := views[2]
	if bt.Type != "truck" || bt.Team != TeamBlue || bt.ArmorClass != vehicles.ArmorLight {
		t.Fatalf("truck metadata = %+v", bt)
	}
	if math.Abs(bt.Yaw-math.Pi/2) > 1e-9 {
		t.Fatalf("truck yaw = %v, want pi/2", bt.Yaw)
	}
	if len(bt.Seats) != 6 || bt.Health != 300 || bt.MaxHealth != 300 || !bt.Alive {
		t.Fatalf("truck initial state = %+v", bt)
	}
	if bt.CooldownTicks != 180*60 {
		t.Fatalf("cooldown ticks = %d, want %d", bt.CooldownTicks, 180*60)
	}
	if views[3].CooldownTicks != 180*60 {
		t.Fatalf("default cooldown ticks = %d, want %d", views[3].CooldownTicks, 180*60)
	}

	// Map with no vehicle spawns yields no vehicles; new Room resets state.
	empty := newTestRoom(t, vehicleTestWorld(t, 200, nil, nil), 1, nil)
	if len(empty.Vehicles()) != 0 {
		t.Fatalf("empty map spawned %d vehicles", len(empty.Vehicles()))
	}
	r2 := newTestRoom(t, world, 1, nil)
	if len(r2.Vehicles()) != 4 {
		t.Fatalf("new room reset spawned %d vehicles", len(r2.Vehicles()))
	}

	// Custom defs override keeps the 9-seat/H-Armor APC definition.
	defs := vehicles.DefaultDefs()
	apc := defs["apc"]
	apc.MaxHealth = 777
	extended := newTestRoom(t, world, 1, func(cfg *Config) {
		cfg.Vehicles.Defs = map[string]vehicles.Def{"apc": apc}
	})
	if len(extended.Vehicles()) != 4 {
		t.Fatalf("extended defs spawned %d vehicles, want 4", len(extended.Vehicles()))
	}
	apcView = findVehicle(t, extended, "blue-apc-1")
	if apcView.Type != "apc" || len(apcView.Seats) != 9 || apcView.ArmorClass != vehicles.ArmorHeavy || apcView.MaxHealth != 777 {
		t.Fatalf("apc view = %+v", apcView)
	}
}

func TestRoomVehicleEnterDriveSwitchSeatExit(t *testing.T) {
	world := vehicleTestWorld(t, 200, nil, singleTruckSpawns(180))
	r := newTestRoom(t, world, 1, nil)
	playerID, _ := r.Join()
	// Teleport beside the truck at (10,0,0).
	if !r.TeleportPlayer(playerID, mapbake.Vec3{10, 0, 3}, 0, 0) {
		t.Fatal("teleport failed")
	}
	v := findVehicle(t, r, "blue-truck-1")
	if err := r.RequestVehicleCommand(playerID, protocol.VehicleCommand{
		Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0,
	}); err != nil {
		t.Fatalf("enter failed: %v", err)
	}
	v = findVehicle(t, r, "blue-truck-1")
	if v.Seats[0] != playerID {
		t.Fatalf("driver seat = %d, want %d", v.Seats[0], playerID)
	}
	p, _ := r.players[playerID]
	if p.RidingVehicle != v.ID || p.VehicleSeat != 0 {
		t.Fatalf("player riding state = vehicle %d seat %d", p.RidingVehicle, p.VehicleSeat)
	}
	def, _ := vehicles.Lookup("truck")
	wantSeat, _ := vehicles.SeatWorldPos(&def, 0, v.Pos, v.Yaw)
	if math.Abs(p.Move.Pos[0]-wantSeat[0]) > 1e-6 || math.Abs(p.Move.Pos[1]-wantSeat[1]) > 1e-6 || math.Abs(p.Move.Pos[2]-wantSeat[2]) > 1e-6 {
		t.Fatalf("player seat pos = %v, want %v", p.Move.Pos, wantSeat)
	}
	// Snapshot entity flags carry Riding; position equals seat.
	snap := r.Snapshot()
	if len(snap.Entities) != 1 {
		t.Fatalf("snapshot entities = %d, want 1 (vehicles are not snapshot entities)", len(snap.Entities))
	}
	if snap.Entities[0].Flags&protocol.EntityFlagRiding == 0 {
		t.Fatalf("snapshot flags = %#x, missing Riding", snap.Entities[0].Flags)
	}
	if snap.Entities[0].Pos != (protocol.Vec3{X: wantSeat[0], Y: wantSeat[1], Z: wantSeat[2]}) {
		// quantized snapshot pos is approximated; compare with tolerance
		if math.Abs(snap.Entities[0].Pos.X-wantSeat[0]) > 0.02 || math.Abs(snap.Entities[0].Pos.Y-wantSeat[1]) > 0.02 || math.Abs(snap.Entities[0].Pos.Z-wantSeat[2]) > 0.02 {
			t.Fatalf("snapshot seat pos = %+v, want %v", snap.Entities[0].Pos, wantSeat)
		}
	}

	// Drive forward (MoveZ=-1 => throttle +1).
	startPos := findVehicle(t, r, "blue-truck-1").Pos
	var seq uint32
	driveInputs(t, r, playerID, &seq, 90, 0, -1)
	v = findVehicle(t, r, "blue-truck-1")
	if v.Speed <= 3 {
		t.Fatalf("truck speed after throttle = %v", v.Speed)
	}
	if v.Pos[2] >= startPos[2]-2 {
		t.Fatalf("truck did not drive forward: start=%v now=%v", startPos, v.Pos)
	}
	p, _ = r.players[playerID]
	if p.Move.Pos[2] >= startPos[2] {
		t.Fatalf("driver did not follow vehicle: player=%v vehicle=%v", p.Move.Pos, v.Pos)
	}

	// Switch to rear passenger seat: position updates to new seat.
	if err := r.RequestVehicleCommand(playerID, protocol.VehicleCommand{
		Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 2,
	}); err != nil {
		t.Fatalf("switch seat failed: %v", err)
	}
	v = findVehicle(t, r, "blue-truck-1")
	if v.Seats[0] != 0 || v.Seats[2] != playerID {
		t.Fatalf("seats after switch = %v", v.Seats)
	}
	wantRear, _ := vehicles.SeatWorldPos(&def, 2, v.Pos, v.Yaw)
	p, _ = r.players[playerID]
	if math.Abs(p.Move.Pos[0]-wantRear[0]) > 1e-6 || math.Abs(p.Move.Pos[2]-wantRear[2]) > 1e-6 {
		t.Fatalf("player pos after switch = %v, want %v", p.Move.Pos, wantRear)
	}

	// Passenger input must not drive: vehicle coasts to a stop then stays parked.
	driveInputs(t, r, playerID, &seq, 120, 1, -1)
	vStopped := findVehicle(t, r, "blue-truck-1")
	if math.Abs(vStopped.Speed) > 1e-6 {
		t.Fatalf("passenger vehicle speed = %v, want stopped", vStopped.Speed)
	}
	driveInputs(t, r, playerID, &seq, 60, 1, -1)
	vAfter := findVehicle(t, r, "blue-truck-1")
	if math.Hypot(vAfter.Pos[0]-vStopped.Pos[0], vAfter.Pos[2]-vStopped.Pos[2]) > 1e-6 {
		t.Fatalf("passenger drove the parked vehicle: before=%v after=%v", vStopped.Pos, vAfter.Pos)
	}

	// Second player enters driver seat and drives.
	otherID, _ := r.Join()
	if !r.TeleportPlayer(otherID, mapbake.Vec3{vAfter.Pos[0], 0, vAfter.Pos[2] + 2}, 0, 0) {
		t.Fatal("teleport other failed")
	}
	if err := r.RequestVehicleCommand(otherID, protocol.VehicleCommand{
		Action: protocol.VehicleActionEnter, VehicleID: vAfter.ID, Seat: protocol.SeatAuto,
	}); err != nil {
		t.Fatalf("other enter failed: %v", err)
	}
	v = findVehicle(t, r, "blue-truck-1")
	if v.Seats[0] != otherID {
		t.Fatalf("auto seat did not pick free driver seat 0: seats=%v", v.Seats)
	}
	before := v.Pos
	var seq2 uint32
	driveInputs(t, r, otherID, &seq2, 60, 0, -1)
	v = findVehicle(t, r, "blue-truck-1")
	if math.Hypot(v.Pos[0]-before[0], v.Pos[2]-before[2]) < 1 {
		t.Fatalf("new driver did not drive: before=%v now=%v", before, v.Pos)
	}

	// Exit: player leaves the vehicle at a standable spot near it.
	if err := r.RequestVehicleCommand(playerID, protocol.VehicleCommand{Action: protocol.VehicleActionExit}); err != nil {
		t.Fatalf("exit failed: %v", err)
	}
	v = findVehicle(t, r, "blue-truck-1")
	if v.Seats[2] != 0 {
		t.Fatalf("seat 2 not cleared: %v", v.Seats)
	}
	p, _ = r.players[playerID]
	if p.RidingVehicle != 0 || p.VehicleSeat != 0 {
		t.Fatalf("player still riding after exit: %d/%d", p.RidingVehicle, p.VehicleSeat)
	}
	if p.Move.Pos[1] != world.HeightAt(p.Move.Pos[0], p.Move.Pos[2]) {
		t.Fatalf("exit pos not grounded: %v", p.Move.Pos)
	}
	if math.Hypot(p.Move.Pos[0]-v.Pos[0], p.Move.Pos[2]-v.Pos[2]) > 4 {
		t.Fatalf("exit pos too far from vehicle: player=%v vehicle=%v", p.Move.Pos, v.Pos)
	}
}

func TestRoomVehicleRejectionsAudited(t *testing.T) {
	world := vehicleTestWorld(t, 200, nil, singleTruckSpawns(180))
	r := newTestRoom(t, world, 1, nil)
	v := findVehicle(t, r, "blue-truck-1")
	near := mapbake.Vec3{v.Pos[0], 0, v.Pos[2] + 2}

	// Enter from too far.
	farID, _ := r.Join()
	if !r.TeleportPlayer(farID, mapbake.Vec3{80, 0, 80}, 0, 0) {
		t.Fatal("teleport far")
	}
	if err := r.RequestVehicleCommand(farID, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("far enter err = %v", err)
	}
	// Invalid vehicle id.
	r.TeleportPlayer(farID, near, 0, 0)
	if err := r.RequestVehicleCommand(farID, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: 999, Seat: 0}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("invalid vehicle err = %v", err)
	}
	// Invalid seat index.
	if err := r.RequestVehicleCommand(farID, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 9}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("invalid seat err = %v", err)
	}
	// Exit when not riding.
	if err := r.RequestVehicleCommand(farID, protocol.VehicleCommand{Action: protocol.VehicleActionExit}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("exit not riding err = %v", err)
	}
	// Switch seat when not riding.
	if err := r.RequestVehicleCommand(farID, protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 1}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("switch not riding err = %v", err)
	}

	// Six players fill all seats.
	ids := []uint32{farID}
	for i := 1; i < 6; i++ {
		id, _ := r.Join()
		r.TeleportPlayer(id, near, 0, 0)
		ids = append(ids, id)
	}
	for i, id := range ids {
		if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: uint32(i)}); err != nil {
			t.Fatalf("seat %d enter failed: %v", i, err)
		}
	}
	// Already riding reject.
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("already riding err = %v", err)
	}
	// Occupied seat reject for seventh player.
	extra, _ := r.Join()
	r.TeleportPlayer(extra, near, 0, 0)
	if err := r.RequestVehicleCommand(extra, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("occupied seat err = %v", err)
	}
	if err := r.RequestVehicleCommand(extra, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: protocol.SeatAuto}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("full vehicle err = %v", err)
	}
	// Switch seat rejections: occupied, same seat, invalid, wrong vehicle.
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 1}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("switch occupied err = %v", err)
	}
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("switch same seat err = %v", err)
	}
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 12}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("switch invalid seat err = %v", err)
	}
	otherV := protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: 999, Seat: 1}
	if err := r.RequestVehicleCommand(ids[0], otherV); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("switch other vehicle err = %v", err)
	}
	// Invalid action.
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: 77}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("invalid action err = %v", err)
	}
	// Dead player cannot enter (and dies while riding -> dismount).
	deadID, _ := r.Join()
	r.TeleportPlayer(deadID, near, 0, 0)
	r.SetPlayerVitals(deadID, 0, 0)
	if err := r.RequestVehicleCommand(deadID, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: protocol.SeatAuto}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("dead enter err = %v", err)
	}
	r.SetPlayerVitals(ids[1], 0, 0)
	if vNow := findVehicle(t, r, "blue-truck-1"); vNow.Seats[1] != 0 {
		t.Fatalf("dead rider still occupies seat 1: %v", vNow.Seats)
	}
	pDead, _ := r.players[ids[1]]
	if pDead.RidingVehicle != 0 {
		t.Fatalf("dead rider still riding: %+v", pDead)
	}

	counts := r.VehicleRejectCounts()
	wantReasons := map[string]uint64{
		"too_far": 1, "invalid_vehicle": 1, "invalid_seat": 2,
		"not_in_vehicle": 3, "already_riding": 1, "seat_occupied": 2,
		"vehicle_full": 1, "same_seat": 1, "invalid_action": 1, "dead": 1,
	}
	total := uint64(0)
	for _, n := range counts {
		total += n
	}
	if total != 14 {
		t.Fatalf("reject total = %d counts=%v want 14", total, counts)
	}
	for reason, want := range wantReasons {
		if counts[reason] != want {
			t.Fatalf("reject[%s] = %d, want %d (all=%v)", reason, counts[reason], want, counts)
		}
	}
	if len(r.VehicleRejectLog()) != 14 {
		t.Fatalf("reject log len = %d, want 14", len(r.VehicleRejectLog()))
	}
	// Denied event flushed on next Step for each rejection.
	_ = r.Step()
}

func TestRoomVehicleStateSyncAndEvents(t *testing.T) {
	world := vehicleTestWorld(t, 200, nil, singleTruckSpawns(180))
	r := newTestRoom(t, world, 1, nil)
	id, _ := r.Join()
	v := findVehicle(t, r, "blue-truck-1")
	if !r.TeleportPlayer(id, mapbake.Vec3{v.Pos[0], 0, v.Pos[2] + 2}, 0, 0) {
		t.Fatal("teleport")
	}
	// Join forces a VehiclesState; StateInterval is 6 ticks => periodic.
	var gotState bool
	for i := 0; i < 6; i++ {
		frames := r.Step()
		_, states := drainEventFrames(t, frames)
		if len(states) > 0 {
			gotState = true
			if states[0].Tick != r.Tick() {
				t.Fatalf("state tick = %d, room tick = %d", states[0].Tick, r.Tick())
			}
			if len(states[0].Vehicles) != 1 || states[0].Vehicles[0].Type != "truck" || states[0].Vehicles[0].MaxHealth != 300 {
				t.Fatalf("vehicles state = %+v", states[0])
			}
		}
	}
	if !gotState {
		t.Fatal("no VehiclesState frame emitted on join/period")
	}
	// Enter -> forced state + event on next Step.
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); err != nil {
		t.Fatal(err)
	}
	frames := r.Step()
	events, states := drainEventFrames(t, frames)
	var entered, seatChanged bool
	for _, ev := range events {
		switch ev.Kind {
		case protocol.EventVehicleEntered:
			entered = true
			if ev.ActorID != id || ev.TargetID != v.ID || ev.Text != "truck" || ev.Param1 != 0 {
				t.Fatalf("entered event = %+v", ev)
			}
		case protocol.EventVehicleSeatChanged:
			seatChanged = true
		}
	}
	if !entered {
		t.Fatal("missing EventVehicleEntered")
	}
	// Forced state has occupied seat.
	foundSeat := false
	for _, st := range states {
		for _, vv := range st.Vehicles {
			for _, seat := range vv.Seats {
				if seat.Seat == 0 && seat.PlayerID == id {
					foundSeat = true
				}
			}
		}
	}
	if !foundSeat {
		t.Fatalf("forced VehiclesState missing occupied seat: %+v", states)
	}
	// Switch seat emits SeatChanged and updated seats.
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 2}); err != nil {
		t.Fatal(err)
	}
	frames = r.Step()
	events, states = drainEventFrames(t, frames)
	for _, ev := range events {
		if ev.Kind == protocol.EventVehicleSeatChanged {
			seatChanged = true
			if ev.ActorID != id || ev.Param1 != 0 || ev.Param2 != 2 {
				t.Fatalf("seat changed event = %+v", ev)
			}
		}
	}
	if !seatChanged {
		t.Fatal("missing EventVehicleSeatChanged")
	}
	foundSeat = false
	for _, st := range states {
		for _, vv := range st.Vehicles {
			for _, seat := range vv.Seats {
				if seat.Seat == 2 && seat.PlayerID == id {
					foundSeat = true
				}
			}
		}
	}
	if !foundSeat {
		t.Fatal("VehiclesState missing switched seat")
	}
	// Exit emits exit event + updated state.
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionExit}); err != nil {
		t.Fatal(err)
	}
	frames = r.Step()
	events, states = drainEventFrames(t, frames)
	exitSeen := false
	for _, ev := range events {
		if ev.Kind == protocol.EventVehicleExited && ev.ActorID == id && ev.Text == "exit" {
			exitSeen = true
		}
	}
	if !exitSeen {
		t.Fatal("missing EventVehicleExited")
	}
	for _, st := range states {
		for _, vv := range st.Vehicles {
			if len(vv.Seats) != 0 {
				t.Fatalf("VehiclesState still has occupants after exit: %+v", vv.Seats)
			}
		}
	}
	// Denied event for rejection.
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionExit}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("exit err = %v", err)
	}
	frames = r.Step()
	events, _ = drainEventFrames(t, frames)
	denied := false
	for _, ev := range events {
		if ev.Kind == protocol.EventVehicleDenied && ev.ActorID == id && ev.Text == "not_in_vehicle" {
			denied = true
		}
	}
	if !denied {
		t.Fatal("missing EventVehicleDenied")
	}
}

func TestRoomVehicleDamageDestroyDismountRespawn(t *testing.T) {
	world := vehicleTestWorld(t, 200, nil, singleTruckSpawns(1)) // 1s cooldown for test
	r := newTestRoom(t, world, 1, nil)
	id, _ := r.Join()
	v := findVehicle(t, r, "blue-truck-1")
	r.TeleportPlayer(id, mapbake.Vec3{v.Pos[0], 0, v.Pos[2] + 2}, 0, 0)
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); err != nil {
		t.Fatal(err)
	}
	// L-Armor: full damage.
	res, ok := r.ApplyVehicleDamage(v.ID, 99, 100, "rifle")
	if !ok || res.Destroyed || res.FinalDamage != 100 || res.Health != 200 || res.ArmorClass != vehicles.ArmorLight {
		t.Fatalf("damage result = %+v ok=%v", res, ok)
	}
	// Destroy vehicle with lethal hit: occupant dismounted, respawn scheduled.
	res, ok = r.ApplyVehicleDamage(v.ID, 99, 500, "explosive")
	if !ok || !res.Destroyed || res.Health != 0 || len(res.OccupantIDs) != 1 || res.OccupantIDs[0] != id {
		t.Fatalf("destroy result = %+v", res)
	}
	destroyed := findVehicle(t, r, "blue-truck-1")
	if destroyed.Alive || destroyed.Health != 0 || destroyed.Seats[0] != 0 {
		t.Fatalf("destroyed vehicle = %+v", destroyed)
	}
	if destroyed.RespawnTick != r.Tick()+destroyed.CooldownTicks || destroyed.CooldownTicks != 60 {
		t.Fatalf("respawn tick = %d cooldown=%d tick=%d", destroyed.RespawnTick, destroyed.CooldownTicks, r.Tick())
	}
	p, _ := r.players[id]
	if p.RidingVehicle != 0 {
		t.Fatalf("occupant still riding after destroy: %+v", p)
	}
	// Entering destroyed vehicle rejected.
	r.TeleportPlayer(id, mapbake.Vec3{v.Pos[0], 0, v.Pos[2] + 2}, 0, 0)
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("enter destroyed err = %v", err)
	}
	// Damage after destroyed is a no-op; unknown vehicle false.
	res2, ok := r.ApplyVehicleDamage(v.ID, 99, 50, "rifle")
	if !ok || !res2.Destroyed || res2.FinalDamage != 0 {
		t.Fatalf("damage after destroyed = %+v", res2)
	}
	if _, ok := r.ApplyVehicleDamage(404, 99, 50, "rifle"); ok {
		t.Fatal("unknown vehicle damage should fail")
	}
	// Events: damaged/destroyed/exited.
	frames := r.Step()
	events, _ := drainEventFrames(t, frames)
	var damaged, destroyedEv, exited, spawned bool
	for _, ev := range events {
		switch ev.Kind {
		case protocol.EventVehicleDamaged:
			if ev.TargetID == v.ID && ev.ActorID == 99 && ev.Value == 500 {
				damaged = true
			}
		case protocol.EventVehicleDestroyed:
			destroyedEv = true
		case protocol.EventVehicleExited:
			if ev.ActorID == id && ev.Text == "destroyed" {
				exited = true
			}
		case protocol.EventVehicleSpawned:
			spawned = true
		}
	}
	if !damaged || !destroyedEv || !exited {
		t.Fatalf("missing destruction events: damaged=%v destroyed=%v exited=%v events=%+v", damaged, destroyedEv, exited, events)
	}
	// Step until cooldown elapses -> vehicle respawns reset at spawn pose.
	for i := 0; i < 65; i++ {
		_, states := drainEventFrames(t, r.Step())
		for _, st := range states {
			for _, vv := range st.Vehicles {
				if vv.Alive && vv.Health == 300 {
					spawned = true
				}
			}
		}
	}
	if !spawned {
		t.Fatal("destroyed vehicle did not respawn after cooldown")
	}
	respawned := findVehicle(t, r, "blue-truck-1")
	if !respawned.Alive || respawned.Health != 300 || respawned.Seats[0] != 0 || respawned.Pos[0] != 10 || respawned.Pos[2] != 0 {
		t.Fatalf("respawned vehicle state = %+v", respawned)
	}
}

func TestRoomVehicleHArmorAndReservedCombatHook(t *testing.T) {
	defs := vehicles.DefaultDefs()
	apc := defs["apc"]
	apc.Implemented = true
	world := vehicleTestWorld(t, 200, nil, []mapbake.VehicleSpawn{
		{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: mapbake.Vec3{0, 0, 0}, CooldownSeconds: 120},
	})
	r := newTestRoom(t, world, 1, func(cfg *Config) {
		cfg.Vehicles.Defs = map[string]vehicles.Def{"apc": apc}
	})
	v := findVehicle(t, r, "blue-apc-1")
	res, ok := r.ApplyVehicleDamage(v.ID, 7, 200, "rpg")
	if !ok || res.ArmorClass != vehicles.ArmorHeavy || res.FinalDamage != 100 || res.Health != 500 {
		t.Fatalf("H-Armor result = %+v", res)
	}
}

func TestRoomVehicleDeterminismAndMapSizeParameterized(t *testing.T) {
	world := vehicleTestWorld(t, 600, nil, singleTruckSpawns(180))
	run := func(steer float64) string {
		r := newTestRoom(t, world, 9, nil)
		id, _ := r.Join()
		v := findVehicle(t, r, "blue-truck-1")
		r.TeleportPlayer(id, mapbake.Vec3{v.Pos[0], 0, v.Pos[2] + 2}, 0, 0)
		if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); err != nil {
			t.Fatal(err)
		}
		var seq uint32
		for i := 0; i < 120; i++ {
			seq++
			in := protocol.ClientInput{Seq: seq, ClientTick: seq, MoveZ: -1, MoveX: steer, Yaw: 0}
			if err := r.SubmitInput(id, in); err != nil {
				t.Fatal(err)
			}
			r.Step()
		}
		return r.Digest()
	}
	d1, d2 := run(0.5), run(0.5)
	if d1 != d2 {
		t.Fatal("same seed/inputs produced different vehicle-room digests")
	}
	if d3 := run(-0.5); d3 == d1 {
		t.Fatal("different steering produced identical digest")
	}

	// Map size parameterization: 600m map boundary +/-300 - halfWidth.
	r := newTestRoom(t, world, 1, nil)
	id, _ := r.Join()
	v := findVehicle(t, r, "blue-truck-1")
	// Move near boundary facing +X (yaw=-90deg) then drive into boundary.
	r.TeleportPlayer(id, mapbake.Vec3{v.Pos[0], 0, v.Pos[2] + 2}, 0, 0)
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); err != nil {
		t.Fatal(err)
	}
	heavy := mapbake.Vec3{250, 0, 0}
	// Teleport vehicle-riding player is not enough; relocate via driver? Use
	// test helper: drive after placing player at x=250 and re-enter isn't
	// possible while riding. Instead verify boundary with fresh world facing.
	_ = heavy
	world2 := vehicleTestWorld(t, 600, nil, []mapbake.VehicleSpawn{
		{ID: "blue-truck-1", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{280, 0, 0}, YawDeg: 270},
	})
	r2 := newTestRoom(t, world2, 1, nil)
	id2, _ := r2.Join()
	v2 := findVehicle(t, r2, "blue-truck-1")
	r2.TeleportPlayer(id2, mapbake.Vec3{v2.Pos[0], 0, v2.Pos[2] + 2}, 0, 0)
	if err := r2.RequestVehicleCommand(id2, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v2.ID, Seat: 0}); err != nil {
		t.Fatal(err)
	}
	// YawDeg 270 => yaw=-pi/2 => forward +X.
	seq := uint32(0)
	driveInputs(t, r2, id2, &seq, 360, 0, -1)
	vEnd := findVehicle(t, r2, "blue-truck-1")
	def, _ := vehicles.Lookup("truck")
	wantMax := 300 - def.Physics.CollisionHalfWidth
	if math.Abs(vEnd.Pos[0]-wantMax) > 1e-6 {
		t.Fatalf("600m map vehicle boundary x=%v, want %v (pos=%v)", vEnd.Pos[0], wantMax, vEnd.Pos)
	}
}

func TestRoomVehicleDriverInputHoldAcrossSparseInputs(t *testing.T) {
	world := vehicleTestWorld(t, 200, nil, singleTruckSpawns(180))
	r := newTestRoom(t, world, 1, nil)
	id, _ := r.Join()
	v := findVehicle(t, r, "blue-truck-1")
	r.TeleportPlayer(id, mapbake.Vec3{v.Pos[0], 0, v.Pos[2] + 2}, 0, 0)
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); err != nil {
		t.Fatal(err)
	}
	// One control input arrives (e.g. a low-FPS client frame), followed by
	// several ticks without a new input; the driver input is held briefly.
	if err := r.SubmitInput(id, protocol.ClientInput{Seq: 1, ClientTick: 1, MoveZ: -1, Yaw: 0}); err != nil {
		t.Fatal(err)
	}
	r.Step()
	start := findVehicle(t, r, "blue-truck-1")
	if start.Speed <= 0 {
		t.Fatalf("initial throttle did not accelerate: %+v", start)
	}
	for i := 0; i < 3; i++ {
		r.Step()
	}
	held := findVehicle(t, r, "blue-truck-1")
	if held.Speed <= start.Speed || held.Pos[2] >= start.Pos[2] {
		t.Fatalf("input hold failed: start=%+v held=%+v", start, held)
	}
	// Once the hold window expires with no input, the vehicle coasts to zero.
	for i := 0; i < 120; i++ {
		r.Step()
	}
	stopped := findVehicle(t, r, "blue-truck-1")
	if math.Abs(stopped.Speed) > 1e-6 {
		t.Fatalf("vehicle speed after input hold expired = %v, want 0", stopped.Speed)
	}
}

func TestRoomVehicleLeaveDismounts(t *testing.T) {
	world := vehicleTestWorld(t, 200, nil, singleTruckSpawns(180))
	r := newTestRoom(t, world, 1, nil)
	id, _ := r.Join()
	v := findVehicle(t, r, "blue-truck-1")
	r.TeleportPlayer(id, mapbake.Vec3{v.Pos[0], 0, v.Pos[2] + 2}, 0, 0)
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: 0}); err != nil {
		t.Fatal(err)
	}
	r.Leave(id)
	if vNow := findVehicle(t, r, "blue-truck-1"); vNow.Seats[0] != 0 {
		t.Fatalf("leave did not clear seat: %v", vNow.Seats)
	}
}
