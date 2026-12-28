package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

func heliSpawns(cooldown int) []mapbake.VehicleSpawn {
	return []mapbake.VehicleSpawn{
		{
			ID: "blue-heli-1", Team: "blue", Vehicle: "helicopter",
			Position: mapbake.Vec3{0, 0, 0}, YawDeg: 0, CooldownSeconds: cooldown,
		},
	}
}

func heliAndEnemyTruckSpawns() []mapbake.VehicleSpawn {
	return []mapbake.VehicleSpawn{
		{
			ID: "blue-heli-1", Team: "blue", Vehicle: "helicopter",
			Position: mapbake.Vec3{0, 0, 0}, YawDeg: 0, CooldownSeconds: 240,
		},
		{
			ID: "red-truck-1", Team: "red", Vehicle: "truck",
			Position: mapbake.Vec3{-8, 0, 0}, YawDeg: 0, CooldownSeconds: 180,
		},
	}
}

func stepRoom(r *Room, ticks int) {
	for i := 0; i < ticks; i++ {
		r.Step()
	}
}

func sendControl(t *testing.T, r *Room, id uint32, seq *uint32, in protocol.ClientInput) {
	t.Helper()
	*seq++
	in.Seq = *seq
	in.ClientTick = *seq
	if err := r.SubmitInput(id, in); err != nil {
		t.Fatalf("SubmitInput: %v", err)
	}
	r.Step()
}

func disableRepair(cfg *Config) {
	cfg.Vehicles.RepairStationMargin = -1000
}

func enterSeat(t *testing.T, r *Room, id, vehicleID uint32, seat uint32) {
	t.Helper()
	if err := r.RequestVehicleCommand(id, protocol.VehicleCommand{
		Action: protocol.VehicleActionEnter, VehicleID: vehicleID, Seat: seat,
	}); err != nil {
		t.Fatalf("enter seat %d failed: %v", seat, err)
	}
}

func TestRoomHelicopterEightSeatsFlightAndRejections(t *testing.T) {
	world := vehicleTestWorld(t, 300, nil, heliSpawns(180))
	r := newTestRoom(t, world, 1, disableRepair)
	v := findVehicle(t, r, "blue-heli-1")
	if v.Type != "helicopter" || len(v.Seats) != 8 || len(v.Guns) != 2 {
		t.Fatalf("helicopter view = %+v", v)
	}
	near := mapbake.Vec3{2, 0, 0}
	var ids []uint32
	for i := 0; i < 9; i++ {
		id, err := r.Join()
		if err != nil {
			t.Fatal(err)
		}
		r.TeleportPlayer(id, near, 0, 0)
		ids = append(ids, id)
	}
	// Fill all 8 seats (auto picks lowest free seat deterministically).
	for i := 0; i < 8; i++ {
		enterSeat(t, r, ids[i], v.ID, protocol.SeatAuto)
	}
	full := findVehicle(t, r, "blue-heli-1")
	for i, occupant := range full.Seats {
		if occupant != ids[i] {
			t.Fatalf("seat %d = %d, want %d", i, occupant, ids[i])
		}
	}
	// Ninth player rejected vehicle_full and audited.
	if err := r.RequestVehicleCommand(ids[8], protocol.VehicleCommand{
		Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: protocol.SeatAuto,
	}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("full enter err = %v", err)
	}
	if r.VehicleRejectCounts()["vehicle_full"] != 1 {
		t.Fatalf("vehicle_full not audited: %v", r.VehicleRejectCounts())
	}

	// Switch seats: occupied rejected, exit frees seat and switch works.
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{
		Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 1,
	}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("switch occupied err = %v", err)
	}
	if err := r.RequestVehicleCommand(ids[7], protocol.VehicleCommand{Action: protocol.VehicleActionExit}); err != nil {
		t.Fatalf("exit failed: %v", err)
	}
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{
		Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 7,
	}); err != nil {
		t.Fatalf("switch to freed seat failed: %v", err)
	}
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{
		Action: protocol.VehicleActionSwitchSeat, VehicleID: v.ID, Seat: 0,
	}); err != nil {
		t.Fatalf("switch back to pilot seat failed: %v", err)
	}

	// Height mismatch rejection: player floating above the helicopter.
	highID, _ := r.Join()
	r.TeleportPlayer(highID, mapbake.Vec3{2, 6, 0}, 0, 0)
	if err := r.RequestVehicleCommand(highID, protocol.VehicleCommand{
		Action: protocol.VehicleActionEnter, VehicleID: v.ID, Seat: protocol.SeatAuto,
	}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("height mismatch enter err = %v", err)
	}
	if r.VehicleRejectCounts()["height_mismatch"] != 1 {
		t.Fatalf("height_mismatch not audited: %v", r.VehicleRejectCounts())
	}

	// Pilot takes off vertically with Space (ButtonJump) and yaws with A/D.
	var seq uint32
	for i := 0; i < 90; i++ {
		sendControl(t, r, ids[0], &seq, protocol.ClientInput{
			MoveX: 0.3, Buttons: protocol.ButtonJump,
		})
	}
	air := findVehicle(t, r, "blue-heli-1")
	if air.Pos[1] < 1.5 || air.VerticalSpeed <= 0 {
		t.Fatalf("pilot did not take off: %+v", air)
	}
	if math.Abs(air.Yaw) < 0.1 {
		t.Fatalf("pilot yaw input did not turn: yaw=%v", air.Yaw)
	}
	// Passengers remain glued to authoritative seat positions; pilot snapshot
	// carries Riding flag and vertical velocity.
	pilot, _ := r.players[ids[0]]
	passenger, _ := r.players[ids[1]]
	def, _ := vehicles.Lookup("helicopter")
	wantSeat, _ := vehicles.SeatWorldPos(&def, 1, air.Pos, air.Yaw)
	if math.Abs(passenger.Move.Pos[0]-wantSeat[0]) > 1e-6 || math.Abs(passenger.Move.Pos[1]-wantSeat[1]) > 1e-6 || math.Abs(passenger.Move.Pos[2]-wantSeat[2]) > 1e-6 {
		t.Fatalf("passenger seat pos = %v, want %v", passenger.Move.Pos, wantSeat)
	}
	if pilot.Move.Vel[1] != air.VerticalSpeed || pilot.Move.Pos[1] != air.Pos[1]+def.Seats[0].Offset[1] {
		t.Fatalf("pilot pose not following vehicle: %+v", pilot.Move)
	}
	if pilot.RidingVehicle != air.ID || passenger.RidingVehicle != air.ID {
		t.Fatalf("occupants not riding: %+v %+v", pilot.RidingVehicle, passenger.RidingVehicle)
	}
	snap := r.Snapshot()
	foundRiding := false
	for _, e := range snap.Entities {
		if e.ID == pilot.ID && e.Flags&protocol.EntityFlagRiding != 0 {
			foundRiding = true
		}
	}
	if !foundRiding {
		t.Fatal("snapshot missing Riding flag for airborne pilot")
	}

	// Passenger/other inputs must not drive the helicopter while pilot idles.
	stepRoom(r, 120) // let vertical speed damp to a stable hover
	air = findVehicle(t, r, "blue-heli-1")
	pilotIdleFuel := mapbake.Vec3{air.Pos[0], air.Pos[1], air.Pos[2]}
	for i := 0; i < 60; i++ {
		sendControl(t, r, ids[1], &seq, protocol.ClientInput{MoveX: 1, MoveZ: -1, Buttons: protocol.ButtonJump})
	}
	hover := findVehicle(t, r, "blue-heli-1")
	if hover.Yaw != air.Yaw || hover.Pos[0] != pilotIdleFuel[0] || hover.Pos[2] != pilotIdleFuel[2] || math.Abs(hover.Pos[1]-pilotIdleFuel[1]) > 1e-6 || hover.Speed != 0 {
		t.Fatalf("passenger drove helicopter: before=%+v after=%+v", air, hover)
	}

	// Airborne boarding and exit are rejected and audited.
	boarder, _ := r.Join()
	r.TeleportPlayer(boarder, mapbake.Vec3{hover.Pos[0] + 1, hover.Pos[1], hover.Pos[2]}, 0, 0)
	if err := r.RequestVehicleCommand(boarder, protocol.VehicleCommand{
		Action: protocol.VehicleActionEnter, VehicleID: hover.ID, Seat: protocol.SeatAuto,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["vehicle_airborne"] != 1 {
		t.Fatalf("airborne enter err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	if err := r.RequestVehicleCommand(ids[1], protocol.VehicleCommand{Action: protocol.VehicleActionExit}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["vehicle_airborne"] != 2 {
		t.Fatalf("airborne exit err=%v counts=%v", err, r.VehicleRejectCounts())
	}

	// Land: collective down until grounded, then exit works.
	for i := 0; i < 600; i++ {
		sendControl(t, r, ids[0], &seq, protocol.ClientInput{Buttons: protocol.ButtonCrouch})
		if findVehicle(t, r, "blue-heli-1").Pos[1] <= 1e-9 {
			break
		}
	}
	landed := findVehicle(t, r, "blue-heli-1")
	if math.Abs(landed.Pos[1]) > 1e-6 || landed.VerticalSpeed != 0 {
		t.Fatalf("did not land: %+v", landed)
	}
	if err := r.RequestVehicleCommand(ids[1], protocol.VehicleCommand{Action: protocol.VehicleActionExit}); err != nil {
		t.Fatalf("landed exit failed: %v", err)
	}
}

func TestRoomHelicopterGunAimClamp(t *testing.T) {
	world := vehicleTestWorld(t, 300, nil, heliSpawns(180))
	r := newTestRoom(t, world, 1, disableRepair)
	v := findVehicle(t, r, "blue-heli-1")
	pilot, _ := r.Join()  // blue
	gunner, _ := r.Join() // red (seat team ignored by design)
	r.TeleportPlayer(pilot, mapbake.Vec3{2, 0, 0}, 0, 0)
	r.TeleportPlayer(gunner, mapbake.Vec3{2, 0, 0}, 0, 0)
	enterSeat(t, r, pilot, v.ID, 0)
	enterSeat(t, r, gunner, v.ID, 2) // left M134
	var seq uint32
	// Aim far outside the left door's arc and pitch limits.
	sendControl(t, r, gunner, &seq, protocol.ClientInput{Yaw: -math.Pi / 2, Pitch: 1.4})
	gp, _ := r.players[gunner]
	// Left mount center is +pi/2 from vehicle yaw=0; arc 200° => half 100°.
	mountCenter := math.Pi / 2
	wantRel := -100 * math.Pi / 180
	wantYaw := mountCenter + wantRel
	if math.Abs(gp.Move.Yaw-wantYaw) > 1e-6 {
		t.Fatalf("gunner clamped yaw = %v, want %v", gp.Move.Yaw, wantYaw)
	}
	if math.Abs(gp.Move.Pitch-(45*math.Pi/180)) > 1e-6 {
		t.Fatalf("gunner clamped pitch = %v, want 45deg", gp.Move.Pitch)
	}
}

func TestRoomHelicopterM134FireDamageVehicleAndRejections(t *testing.T) {
	world := vehicleTestWorld(t, 400, nil, heliAndEnemyTruckSpawns())
	r := newTestRoom(t, world, 1, disableRepair)
	heli := findVehicle(t, r, "blue-heli-1")
	truck := findVehicle(t, r, "red-truck-1")
	pilot, _ := r.Join()   // id1 blue
	_, _ = r.Join()        // id2 red (spare)
	gunnerL, _ := r.Join() // id3 blue
	_, _ = r.Join()        // id4 red
	gunnerR, _ := r.Join() // id5 blue
	for _, id := range []uint32{pilot, gunnerL, gunnerR} {
		r.TeleportPlayer(id, mapbake.Vec3{2, 0, 0}, 0, 0)
	}
	enterSeat(t, r, pilot, heli.ID, 0)
	enterSeat(t, r, gunnerL, heli.ID, 2)
	enterSeat(t, r, gunnerR, heli.ID, 3)

	var seq uint32
	// Left gunner aims at the enemy truck at (-8,0,0): left mount faces -X.
	sendControl(t, r, gunnerL, &seq, protocol.ClientInput{Yaw: math.Pi / 2, Pitch: 0})
	if err := r.RequestVehicleCommand(gunnerL, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 2,
	}); err != nil {
		t.Fatalf("left gun fire failed: %v", err)
	}
	after := findVehicle(t, r, "blue-heli-1")
	if after.Guns[0].Ammo != 399 || after.Guns[1].Ammo != 400 {
		t.Fatalf("independent gun ammo = %+v, want left 399 right 400", after.Guns)
	}
	if len(r.ProjectileAudit()) == 0 {
		t.Fatal("M134 shot did not spawn a projectile")
	}
	// Event with muzzle position/direction is emitted on the next tick.
	sawFired := false
	evs, _ := drainEventFrames(t, r.Step())
	for _, ev := range evs {
		if ev.Kind == protocol.EventVehicleGunFired && ev.ActorID == gunnerL && ev.TargetID == heli.ID && ev.Param1 == 2 && ev.Text == "m134_left" {
			sawFired = true
			if ev.PosX == 0 && ev.PosY == 0 && ev.PosZ == 0 {
				t.Fatalf("gun fired event missing muzzle pos: %+v", ev)
			}
		}
	}
	if !sawFired {
		t.Fatalf("missing EventVehicleGunFired in step frames: %+v", evs)
	}
	// Immediate second explicit fire rejected by rate cooldown + audited.
	if err := r.RequestVehicleCommand(gunnerL, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 2,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["gun_cooldown"] < 1 {
		t.Fatalf("gun cooldown err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	// Advance projectile to impact; enemy truck takes L-Armor damage/event.
	stepRoom(r, 4)
	damagedTruck := findVehicle(t, r, "red-truck-1")
	if damagedTruck.Health >= truck.Health {
		t.Fatalf("M134 did not damage enemy vehicle: before=%d after=%d", truck.Health, damagedTruck.Health)
	}

	// Right gun is independent and can fire at +X.
	sendControl(t, r, gunnerR, &seq, protocol.ClientInput{Yaw: -math.Pi / 2, Pitch: 0})
	if err := r.RequestVehicleCommand(gunnerR, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 3,
	}); err != nil {
		t.Fatalf("right gun fire failed: %v", err)
	}
	after = findVehicle(t, r, "blue-heli-1")
	if after.Guns[0].Ammo != 399 || after.Guns[1].Ammo != 399 {
		t.Fatalf("right gun ammo = %+v", after.Guns)
	}

	// Illegal requests audited: pilot is not a gunner, non-rider is rejected.
	if err := r.RequestVehicleCommand(pilot, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 0,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["not_gunner"] != 1 {
		t.Fatalf("pilot fire err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	outside, _ := r.Join()
	r.TeleportPlayer(outside, mapbake.Vec3{10, 0, 10}, 0, 0)
	if err := r.RequestVehicleCommand(outside, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 2,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["not_in_vehicle"] != 1 {
		t.Fatalf("non-rider fire err=%v counts=%v", err, r.VehicleRejectCounts())
	}
}

func TestRoomHelicopterM134HeatAmmoReloadInputAndAudit(t *testing.T) {
	world := vehicleTestWorld(t, 400, nil, heliSpawns(180))
	def := vehicles.DefaultDefs()["helicopter"]
	for i := range def.WeaponSlots {
		g := &def.WeaponSlots[i].Gun
		g.MagazineSize = 4
		g.ReserveAmmo = 4
		g.ReloadTime = 0.5
		g.FireRate = 20
		g.HeatPerShot = 0.3
		g.MaxHeat = 1.0
		g.CoolRate = 0.5
		g.OverheatRecover = 0.2
		g.Damage = 10
	}
	r := newTestRoom(t, world, 1, func(cfg *Config) {
		cfg.Vehicles.Defs = map[string]vehicles.Def{"helicopter": def}
		disableRepair(cfg)
	})
	heli := findVehicle(t, r, "blue-heli-1")
	pilot, _ := r.Join()  // blue
	_, _ = r.Join()       // red
	gunner, _ := r.Join() // blue
	r.TeleportPlayer(pilot, mapbake.Vec3{2, 0, 0}, 0, 0)
	r.TeleportPlayer(gunner, mapbake.Vec3{2, 0, 0}, 0, 0)
	enterSeat(t, r, pilot, heli.ID, 0)
	enterSeat(t, r, gunner, heli.ID, 2)

	// Fire 4 rounds with cooldown spacing via reliable requests.
	for i := 0; i < 4; i++ {
		if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
			Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 2,
		}); err != nil {
			t.Fatalf("shot %d failed: %v", i, err)
		}
		stepRoom(r, 4)
	}
	after := findVehicle(t, r, "blue-heli-1")
	if after.Guns[0].Ammo != 0 || !after.Guns[0].Overheated || after.Guns[0].Heat <= 0 {
		t.Fatalf("expected empty + overheated gun: %+v", after.Guns[0])
	}
	// Overheated rejects even with empty belt (heat check first).
	if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 2,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["gun_overheated"] != 1 {
		t.Fatalf("overheat err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	// Cool below recover threshold => overheat clears, then no-ammo rejection.
	stepRoom(r, 100)
	after = findVehicle(t, r, "blue-heli-1")
	if after.Guns[0].Overheated {
		t.Fatalf("overheat did not clear: %+v", after.Guns[0])
	}
	if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 2,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["gun_no_ammo"] != 1 {
		t.Fatalf("no ammo err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	// Reload starts; firing during reload rejected; finishes after reload time.
	if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunReload, VehicleID: heli.ID, Seat: 2,
	}); err != nil {
		t.Fatalf("reload start failed: %v", err)
	}
	if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 2,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["gun_reloading"] != 1 {
		t.Fatalf("fire while reloading err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunReload, VehicleID: heli.ID, Seat: 2,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["gun_reloading"] < 2 {
		t.Fatalf("reload while reloading err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	stepRoom(r, 32)
	after = findVehicle(t, r, "blue-heli-1")
	if after.Guns[0].Ammo != 4 || after.Guns[0].Reserve != 0 || after.Guns[0].Reloading {
		t.Fatalf("reload did not finish: %+v", after.Guns[0])
	}
	// Full magazine reload rejected.
	// First drain reserve that is now 0, magazine full -> full check wins.
	if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunReload, VehicleID: heli.ID, Seat: 2,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["reload_full_mag"] != 1 {
		t.Fatalf("reload full err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	// Fire one via input-held trigger (ButtonFire) through the normal input path.
	var seq uint32
	stepRoom(r, 20) // let cooldown/heat cool
	for i := 0; i < 8; i++ {
		sendControl(t, r, gunner, &seq, protocol.ClientInput{Buttons: protocol.ButtonFire})
	}
	after = findVehicle(t, r, "blue-heli-1")
	if after.Guns[0].Ammo >= 4 || after.Guns[0].Heat <= 0 {
		t.Fatalf("input-held fire did not consume ammo/heat: %+v", after.Guns[0])
	}
	// Empty belt with zero reserve -> reload_no_reserve (cool down first).
	stepRoom(r, 200)
	r.mu.Lock()
	r.vehicleByID[heli.ID].Guns[0].Ammo = 0
	r.vehicleByID[heli.ID].Guns[0].Reserve = 0
	r.vehicleByID[heli.ID].Guns[0].Overheated = false
	r.vehicleByID[heli.ID].Guns[0].Heat = 0
	r.mu.Unlock()
	if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunReload, VehicleID: heli.ID, Seat: 2,
	}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["reload_no_reserve"] != 1 {
		t.Fatalf("no reserve reload err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	if len(r.VehicleRejectLog()) == 0 {
		t.Fatal("expected audited rejections")
	}
}

func TestRoomHelicopterRepairCountermeasuresDestroyRespawn(t *testing.T) {
	world := vehicleTestWorld(t, 300, nil, heliSpawns(2)) // 2s respawn
	r := newTestRoom(t, world, 1, nil)
	heli := findVehicle(t, r, "blue-heli-1")
	pilot, _ := r.Join()
	engineer, _ := r.Join()
	r.TeleportPlayer(pilot, mapbake.Vec3{2, 0, 0}, 0, 0)
	r.TeleportPlayer(engineer, mapbake.Vec3{2, 0, 0}, 0, 0)
	enterSeat(t, r, pilot, heli.ID, 0)
	r.Step() // tick 1 so damage timestamps are non-zero
	// L-Armor damage: full 200 damage.
	res, ok := r.ApplyVehicleDamage(heli.ID, 99, 200, "rpg7")
	if !ok || res.FinalDamage != 200 || res.Health != 150 || res.ArmorClass != vehicles.ArmorLight {
		t.Fatalf("heli damage result = %+v", res)
	}
	// Repair delay blocks base repair immediately after damage.
	stepRoom(r, 60)
	if findVehicle(t, r, "blue-heli-1").Health != 150 {
		t.Fatalf("vehicle repaired during post-damage delay: %d", findVehicle(t, r, "blue-heli-1").Health)
	}
	// After delay, base repair station (spawn zone contains heli at origin)
	// heals and resupplies M134 ammo.
	entry := r.vehicleByID[heli.ID]
	entry.Guns[0].Ammo = 100
	entry.Guns[0].Reserve = 50
	stepRoom(r, 140)
	repaired := findVehicle(t, r, "blue-heli-1")
	if repaired.Health <= 150 {
		t.Fatalf("repair station did not heal: health=%d", repaired.Health)
	}
	if repaired.Guns[0].Reserve <= 50 {
		t.Fatalf("repair station did not resupply reserve: %+v", repaired.Guns[0])
	}
	// With reserve capped at max, resupply refills the belt too.
	entry.Guns[0].Reserve = 800
	entry.Guns[0].Ammo = 100
	stepRoom(r, 60)
	repaired = findVehicle(t, r, "blue-heli-1")
	if repaired.Guns[0].Ammo <= 100 {
		t.Fatalf("repair station did not resupply ammo: %+v", repaired.Guns[0])
	}
	stepRoom(r, 300)
	repaired = findVehicle(t, r, "blue-heli-1")
	if repaired.Health != repaired.MaxHealth {
		t.Fatalf("repair did not reach max health: %+v", repaired)
	}
	// Engineer repair interface scales engineer repairs (1.5x) and clamps.
	r.mu.Lock()
	r.players[engineer].ClassID = "engineer"
	r.mu.Unlock()
	r.ApplyVehicleDamage(heli.ID, 99, 100, "test")
	rep, ok := r.ApplyVehicleRepair(heli.ID, engineer, 40, "repair_tool")
	if !ok || rep.Repaired != 60 || rep.Health != repaired.MaxHealth-40 {
		t.Fatalf("engineer repair = %+v ok=%v", rep, ok)
	}
	// Lethal damage destroys helicopter, dismounts occupant, schedules respawn
	// after the configured 2s cooldown, and resets guns on respawn.
	res, ok = r.ApplyVehicleDamage(heli.ID, 99, 9999, "rpg7")
	if !ok || !res.Destroyed || len(res.OccupantIDs) != 1 || res.OccupantIDs[0] != pilot {
		t.Fatalf("destroy result = %+v", res)
	}
	destroyed := findVehicle(t, r, "blue-heli-1")
	if destroyed.Alive || destroyed.Health != 0 || destroyed.Seats[0] != 0 {
		t.Fatalf("destroyed heli = %+v", destroyed)
	}
	if destroyed.RespawnTick != r.Tick()+destroyed.CooldownTicks || destroyed.CooldownTicks != 120 {
		t.Fatalf("respawn schedule = %d cooldown=%d tick=%d", destroyed.RespawnTick, destroyed.CooldownTicks, r.Tick())
	}
	p, _ := r.players[pilot]
	if p.RidingVehicle != 0 {
		t.Fatalf("occupant still riding after destruction")
	}
	stepRoom(r, 125)
	respawned := findVehicle(t, r, "blue-heli-1")
	if !respawned.Alive || respawned.Health != 350 || respawned.Guns[0].Ammo != 400 || respawned.Guns[0].Reserve != 800 {
		t.Fatalf("respawned heli = %+v", respawned)
	}
}

func TestRoomHelicopterAirborneDestroyFallDamageAndExplosion(t *testing.T) {
	world := vehicleTestWorld(t, 400, nil, heliSpawns(180))
	r := newTestRoom(t, world, 1, disableRepair)
	heli := findVehicle(t, r, "blue-heli-1")
	pilot, _ := r.Join()
	r.TeleportPlayer(pilot, mapbake.Vec3{2, 0, 0}, 0, 0)
	enterSeat(t, r, pilot, heli.ID, 0)
	var seq uint32
	for i := 0; i < 150; i++ {
		sendControl(t, r, pilot, &seq, protocol.ClientInput{Buttons: protocol.ButtonJump})
	}
	air := findVehicle(t, r, "blue-heli-1")
	if air.Pos[1] < 5 {
		t.Fatalf("not high enough for fall damage test: y=%v", air.Pos[1])
	}
	// Destroy by anti-vehicle damage: occupant exits (text=destroyed), falls to
	// ground below and takes deterministic fall damage.
	res, ok := r.ApplyVehicleDamage(heli.ID, 99, 9999, "rpg7")
	if !ok || !res.Destroyed {
		t.Fatalf("destroy failed: %+v ok=%v", res, ok)
	}
	destroyed := findVehicle(t, r, "blue-heli-1")
	if destroyed.Alive {
		t.Fatal("heli still alive after lethal damage")
	}
	p, _ := r.players[pilot]
	if p.RidingVehicle != 0 || p.Move.Pos[1] != world.HeightAt(p.Move.Pos[0], p.Move.Pos[2]) {
		t.Fatalf("occupant not placed on ground after airborne destruction: %+v", p.Move)
	}
	if p.Health >= 100 {
		t.Fatalf("airborne destruction fall damage not applied: health=%d", p.Health)
	}
	evs, _ := drainEventFrames(t, r.Step())
	var exited, fallDamage bool
	for _, ev := range evs {
		if ev.Kind == protocol.EventVehicleExited && ev.ActorID == pilot && ev.Text == "destroyed" {
			exited = true
		}
		if ev.Kind == protocol.EventCombatDamage && ev.TargetID == pilot && ev.Param2&4 != 0 {
			fallDamage = true
		}
	}
	if !exited || !fallDamage {
		t.Fatalf("missing airborne destruction events: exited=%v fall=%v events=%+v", exited, fallDamage, evs)
	}

	// Explosion countermeasure destroys an empty helicopter in radius.
	r2 := newTestRoom(t, vehicleTestWorld(t, 400, nil, heliSpawns(180)), 1, disableRepair)
	h2 := findVehicle(t, r2, "blue-heli-1")
	explosionEvents := r2.ApplyExplosion(mapbake.Vec3{h2.Pos[0], h2.Pos[1] + 1, h2.Pos[2]}, destruction.ExplosionParams{
		Radius: 10, Damage: 600,
	}, 99)
	if findVehicle(t, r2, "blue-heli-1").Alive {
		t.Fatal("explosion did not destroy helicopter")
	}
	found := false
	for _, ev := range explosionEvents {
		if ev.Kind == protocol.EventVehicleDestroyed && ev.TargetID == h2.ID {
			found = true
		}
	}
	if !found {
		t.Fatalf("explosion missing VehicleDestroyed event: %+v", explosionEvents)
	}
}

func TestRoomHelicopterM134DamagesEnemyPlayer(t *testing.T) {
	world := vehicleTestWorld(t, 400, nil, heliSpawns(180))
	r := newTestRoom(t, world, 1, disableRepair)
	heli := findVehicle(t, r, "blue-heli-1")
	pilot, _ := r.Join()  // id1 blue
	enemy, _ := r.Join()  // id2 red
	gunner, _ := r.Join() // id3 blue
	for _, id := range []uint32{pilot, gunner} {
		r.TeleportPlayer(id, mapbake.Vec3{2, 0, 0}, 0, 0)
	}
	r.TeleportPlayer(enemy, mapbake.Vec3{-5, 0, 0}, 0, 0)
	enterSeat(t, r, pilot, heli.ID, 0)
	enterSeat(t, r, gunner, heli.ID, 2)

	var seq uint32
	sendControl(t, r, gunner, &seq, protocol.ClientInput{Yaw: math.Pi / 2, Pitch: -0.1})
	if err := r.RequestVehicleCommand(gunner, protocol.VehicleCommand{
		Action: protocol.VehicleActionGunFire, VehicleID: heli.ID, Seat: 2,
	}); err != nil {
		t.Fatalf("gun fire failed: %v", err)
	}
	var hit bool
	for i := 0; i < 10 && !hit; i++ {
		evs, _ := drainEventFrames(t, r.Step())
		for _, ev := range evs {
			if ev.Kind == protocol.EventCombatDamage && ev.ActorID == gunner && ev.TargetID == enemy && ev.Value > 0 {
				hit = true
			}
		}
	}
	if !hit {
		t.Fatal("M134 projectile did not damage enemy player")
	}
	ep, _ := r.players[enemy]
	if ep.Health >= 100 || ep.Dead {
		t.Fatalf("enemy health after M134 hit = %d dead=%v", ep.Health, ep.Dead)
	}
}
