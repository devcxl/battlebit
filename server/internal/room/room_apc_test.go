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

func apcSpawns(cooldown int) []mapbake.VehicleSpawn {
	return []mapbake.VehicleSpawn{
		{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0, CooldownSeconds: cooldown},
	}
}

func TestRoomAPCSeatsDriverAuthorityAndRejections(t *testing.T) {
	world := vehicleTestWorld(t, 300, nil, apcSpawns(120))
	r := newTestRoom(t, world, 1, disableRepair)
	apc := findVehicle(t, r, "blue-apc-1")
	if apc.Type != "apc" || len(apc.Seats) != 9 || apc.ArmorClass != vehicles.ArmorHeavy || apc.MaxHealth != 600 || len(apc.Guns) != 1 || apc.Guns[0].Slot != "25mm_autocannon" {
		t.Fatalf("apc spawn view = %+v", apc)
	}
	if def, _ := vehicles.Lookup("apc"); def.Physics.Amphibious {
		t.Fatal("apc must not be amphibious")
	}
	var ids []uint32
	for i := 0; i < 10; i++ {
		id, _ := r.Join()
		r.TeleportPlayer(id, mapbake.Vec3{apc.Pos[0] + 2, 0, apc.Pos[2]}, 0, 0)
		ids = append(ids, id)
	}
	// Fill 9 seats via SeatAuto; 10th rejected vehicle_full.
	for i := 0; i < 9; i++ {
		enterSeat(t, r, ids[i], apc.ID, protocol.SeatAuto)
	}
	full := findVehicle(t, r, "blue-apc-1")
	for i, occupant := range full.Seats {
		if occupant != ids[i] {
			t.Fatalf("seat %d = %d want %d", i, occupant, ids[i])
		}
	}
	if err := r.RequestVehicleCommand(ids[9], protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: apc.ID, Seat: protocol.SeatAuto}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["vehicle_full"] != 1 {
		t.Fatalf("full enter err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	// Invalid seat / occupied seat / same seat rejections audited.
	if err := r.RequestVehicleCommand(ids[9], protocol.VehicleCommand{Action: protocol.VehicleActionEnter, VehicleID: apc.ID, Seat: 9}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["invalid_seat"] != 1 {
		t.Fatalf("invalid seat err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: apc.ID, Seat: 1}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["seat_occupied"] != 1 {
		t.Fatalf("occupied switch err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: apc.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["same_seat"] != 1 {
		t.Fatalf("same seat err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	// Switch seats and back; exit frees seat.
	if err := r.RequestVehicleCommand(ids[8], protocol.VehicleCommand{Action: protocol.VehicleActionExit}); err != nil {
		t.Fatalf("exit seat 8: %v", err)
	}
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: apc.ID, Seat: 8}); err != nil {
		t.Fatalf("switch to freed seat: %v", err)
	}
	if err := r.RequestVehicleCommand(ids[0], protocol.VehicleCommand{Action: protocol.VehicleActionSwitchSeat, VehicleID: apc.ID, Seat: 0}); err != nil {
		t.Fatalf("switch back to driver: %v", err)
	}
	// Driver authority: driver W accelerates, passenger input ignored.
	var seq uint32
	before := findVehicle(t, r, "blue-apc-1")
	for i := 0; i < 60; i++ {
		sendControl(t, r, ids[0], &seq, protocol.ClientInput{MoveZ: -1})
	}
	after := findVehicle(t, r, "blue-apc-1")
	if after.Speed <= 2 || after.Pos[2] >= before.Pos[2]-0.5 {
		t.Fatalf("driver did not drive apc: before=%+v after=%+v", before, after)
	}
	// Brake to a stop first, then confirm passenger input cannot drive/steer.
	for i := 0; i < 120; i++ {
		sendControl(t, r, ids[0], &seq, protocol.ClientInput{Buttons: protocol.ButtonJump})
	}
	parked := findVehicle(t, r, "blue-apc-1")
	if parked.Speed != 0 {
		t.Fatalf("driver brake did not stop apc: %+v", parked)
	}
	for i := 0; i < 30; i++ {
		sendControl(t, r, ids[1], &seq, protocol.ClientInput{MoveX: 1, MoveZ: -1})
	}
	steered := findVehicle(t, r, "blue-apc-1")
	if math.Abs(steered.Yaw-parked.Yaw) > 1e-9 || steered.Pos[2] != parked.Pos[2] || steered.Speed != 0 {
		t.Fatalf("passenger influenced apc: before=%+v after=%+v", parked, steered)
	}
	if len(r.VehicleRejectLog()) == 0 {
		t.Fatal("expected audited rejections")
	}
}

func TestRoomAPC25mmGunExplosionAmmoCooldownHeatReloadAndAudit(t *testing.T) {
	// Configure a small magazine / fast heat / explosion for deterministic test.
	def := vehicles.DefaultDefs()["apc"]
	gun := &def.WeaponSlots[0].Gun
	gun.MagazineSize = 2
	gun.ReserveAmmo = 2
	gun.FireRate = 5
	gun.ReloadTime = 0.5
	gun.HeatPerShot = 0.6
	gun.MaxHeat = 1.0
	gun.CoolRate = 0.5
	gun.OverheatRecover = 0.2
	world := vehicleTestWorld(t, 300, nil, []mapbake.VehicleSpawn{
		{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: mapbake.Vec3{0, 0, 0}, YawDeg: 0, CooldownSeconds: 120},
	})
	r := newTestRoom(t, world, 1, func(cfg *Config) {
		cfg.Vehicles.Defs = map[string]vehicles.Def{"apc": def}
		disableRepair(cfg)
	})
	apc := findVehicle(t, r, "blue-apc-1")
	driver, _ := r.Join() // blue
	enemy, _ := r.Join()  // red
	r.TeleportPlayer(driver, mapbake.Vec3{2, 0, 0}, 0, 0)
	r.TeleportPlayer(enemy, mapbake.Vec3{0, 0, -25}, 0, 0)
	enterSeat(t, r, driver, apc.ID, 0)

	// Non-gunner (passenger) reliable fire rejected not_gunner.
	passenger, _ := r.Join()
	r.TeleportPlayer(passenger, mapbake.Vec3{2, 0, 0}, 0, 0)
	enterSeat(t, r, passenger, apc.ID, 1)
	if err := r.RequestVehicleCommand(passenger, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: apc.ID, Seat: 1}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["not_gunner"] != 1 {
		t.Fatalf("passenger gunfire err=%v counts=%v", err, r.VehicleRejectCounts())
	}

	// Aim down range and fire shell via reliable command; shell explodes and
	// damages enemy infantry through explosion falloff.
	var seq uint32
	sendControl(t, r, driver, &seq, protocol.ClientInput{Yaw: 0, Pitch: -0.01})
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: apc.ID, Seat: 0}); err != nil {
		t.Fatalf("25mm fire failed: %v", err)
	}
	// Immediate second shot rejected by fire-rate cooldown and audited.
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: apc.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["gun_cooldown"] != 1 {
		t.Fatalf("cooldown err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	afterShot := findVehicle(t, r, "blue-apc-1")
	if afterShot.Guns[0].Ammo != 1 || afterShot.Guns[0].Heat <= 0 {
		t.Fatalf("shot did not consume ammo/heat: %+v", afterShot.Guns[0])
	}
	var shellEv, damageEv bool
	for i := 0; i < 40 && (!shellEv || !damageEv); i++ {
		evs, _ := drainEventFrames(t, r.Step())
		for _, ev := range evs {
			if ev.Kind == protocol.EventVehicleShellExploded && ev.TargetID == apc.ID && ev.Text == "25mm_autocannon" && ev.ActorID == driver {
				shellEv = true
				if ev.Value <= 0 || ev.PosZ >= -15 {
					t.Fatalf("shell event position/radius invalid: %+v", ev)
				}
			}
			if ev.Kind == protocol.EventCombatDamage && ev.TargetID == enemy && ev.ActorID == driver && ev.Param2&2 != 0 && ev.Value > 0 {
				damageEv = true
			}
		}
	}
	if !shellEv || !damageEv {
		t.Fatalf("missing shell explosion/player damage: shell=%v damage=%v enemy=%+v", shellEv, damageEv, r.players[enemy])
	}
	ep := r.players[enemy]
	if ep.Health >= 100 || (!ep.Downed && !ep.Dead) {
		t.Fatalf("enemy not damaged/downed by 25mm shell: health=%d downed=%v", ep.Health, ep.Downed)
	}

	// Second shot heats to overheat; next shot rejected gun_overheated.
	stepRoom(r, 20) // cool cooldown enough to fire again but heat still present
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: apc.ID, Seat: 0}); err != nil {
		t.Fatalf("second shot failed: %v", err)
	}
	hot := findVehicle(t, r, "blue-apc-1")
	if !hot.Guns[0].Overheated || hot.Guns[0].Ammo != 0 {
		t.Fatalf("expected overheat + empty magazine: %+v", hot.Guns[0])
	}
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: apc.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["gun_overheated"] != 1 {
		t.Fatalf("overheat err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	// Reload via reliable command: reloading rejects fire; finishes after 0.5s.
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunReload, VehicleID: apc.ID, Seat: 0}); err != nil {
		t.Fatalf("reload start failed: %v", err)
	}
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: apc.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) {
		t.Fatalf("fire while reloading err=%v", err)
	}
	stepRoom(r, 40)
	reloaded := findVehicle(t, r, "blue-apc-1")
	if reloaded.Guns[0].Ammo != 2 || reloaded.Guns[0].Reserve != 0 || reloaded.Guns[0].Reloading {
		t.Fatalf("reload did not finish: %+v", reloaded.Guns[0])
	}
	// Full magazine reload rejected.
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunReload, VehicleID: apc.ID, Seat: 0}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["reload_full_mag"] != 1 {
		t.Fatalf("full reload err=%v counts=%v", err, r.VehicleRejectCounts())
	}
	// Held ButtonFire input path consumes ammo once cooled/overheat cleared.
	stepRoom(r, 200)
	beforeAmmo := findVehicle(t, r, "blue-apc-1").Guns[0].Ammo
	for i := 0; i < 20; i++ {
		sendControl(t, r, driver, &seq, protocol.ClientInput{Yaw: 0, Pitch: -0.01, Buttons: protocol.ButtonFire})
	}
	if findVehicle(t, r, "blue-apc-1").Guns[0].Ammo >= beforeAmmo {
		t.Fatal("held fire input did not fire 25mm autocannon")
	}
	// Strict illegal input: invalid action rejected and audited.
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: 99, VehicleID: apc.ID}); !errors.Is(err, ErrVehicleRejected) || r.VehicleRejectCounts()["invalid_action"] != 1 {
		t.Fatalf("invalid action err=%v counts=%v", err, r.VehicleRejectCounts())
	}
}

func TestRoomAPC25mmShellDamagesStructureAndVehiclesByArmor(t *testing.T) {
	// Destructible wall directly in front absorbs shell; explosion damages part.
	box := mapbake.StaticBox{
		ID: "wall/body", InstanceID: "wall", PrefabID: "wall", PartID: "body",
		Min: mapbake.Vec3{-4, 0, -22}, Max: mapbake.Vec3{4, 4, -20},
		Destructible: true, HP: 1000, Material: "concrete",
	}
	world := vehicleTestWorld(t, 300, []mapbake.StaticBox{box}, []mapbake.VehicleSpawn{
		{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: mapbake.Vec3{0, 0, 0}, YawDeg: 0, CooldownSeconds: 120},
	})
	r := newTestRoom(t, world, 1, disableRepair)
	apc := findVehicle(t, r, "blue-apc-1")
	driver, _ := r.Join()
	r.TeleportPlayer(driver, mapbake.Vec3{2, 0, 0}, 0, 0)
	enterSeat(t, r, driver, apc.ID, 0)
	var seq uint32
	sendControl(t, r, driver, &seq, protocol.ClientInput{Yaw: 0, Pitch: 0})
	if err := r.RequestVehicleCommand(driver, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: apc.ID, Seat: 0}); err != nil {
		t.Fatalf("fire at wall failed: %v", err)
	}
	var partEv bool
	for i := 0; i < 40 && !partEv; i++ {
		evs, _ := drainEventFrames(t, r.Step())
		for _, ev := range evs {
			if ev.Text == "wall/body" && (ev.Kind == protocol.EventPartDamaged || ev.Kind == protocol.EventPartDestroyed) {
				partEv = true
			}
		}
	}
	if !partEv {
		t.Fatal("25mm shell did not damage destructible structure part")
	}
	// Also verify raw shell explosion hits an enemy vehicle with L/H armor table.
	damageOn := func(targetType string) int {
		world := vehicleTestWorld(t, 300, nil, []mapbake.VehicleSpawn{
			{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: mapbake.Vec3{0, 0, 0}, YawDeg: 0, CooldownSeconds: 120},
			{ID: "red-target-1", Team: "red", Vehicle: targetType, Position: mapbake.Vec3{0, 0, -25}, YawDeg: 0, CooldownSeconds: 120},
		})
		rr := newTestRoom(t, world, 2, disableRepair)
		src := findVehicle(t, rr, "blue-apc-1")
		tgt := findVehicle(t, rr, "red-target-1")
		d, _ := rr.Join()
		rr.TeleportPlayer(d, mapbake.Vec3{2, 0, 0}, 0, 0)
		enterSeat(t, rr, d, src.ID, 0)
		var s uint32
		sendControl(t, rr, d, &s, protocol.ClientInput{Yaw: 0, Pitch: 0})
		if err := rr.RequestVehicleCommand(d, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: src.ID, Seat: 0}); err != nil {
			t.Fatalf("fire at %s failed: %v", targetType, err)
		}
		stepRoom(rr, 20)
		after := findVehicle(t, rr, "red-target-1")
		return tgt.Health - after.Health
	}
	truckDmg := damageOn("truck")
	apcDmg := damageOn("apc")
	if truckDmg <= 0 || apcDmg <= 0 {
		t.Fatalf("25mm shell did not damage vehicles: truck=%d apc=%d", truckDmg, apcDmg)
	}
	if apcDmg*3 > truckDmg {
		t.Fatalf("H-Armor APC should take much less 25mm damage than L-Armor truck: truck=%d apc=%d", truckDmg, apcDmg)
	}
	// Exact damage table entry is wired.
	if res, ok := r.ApplyVehicleDamageTyped(apc.ID, driver, 140, "autocannon_25mm", "test"); !ok || res.FinalDamage != 25 {
		t.Fatalf("autocannon_25mm H-Armor damage = %+v ok=%v, want 25", res, ok)
	}
}

func TestRoomAPCAntiVehicleMatrixCrushRepairRespawn(t *testing.T) {
	// RPG/C4/mine H-Armor matrix and destruction via explosive countermeasures.
	spawns := []mapbake.VehicleSpawn{
		{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: mapbake.Vec3{0, 0, 0}, YawDeg: 0, CooldownSeconds: 2},
		{ID: "red-apc-1", Team: "red", Vehicle: "apc", Position: mapbake.Vec3{60, 0, 0}, YawDeg: 0, CooldownSeconds: 2},
	}
	world := vehicleTestWorld(t, 400, nil, spawns)
	r := newTestRoom(t, world, 1, disableRepair)
	red := findVehicle(t, r, "red-apc-1")
	// Matrix: HEAT 160 -> 128, TANDEM 220 -> 264, FRAG 55 -> 8, explosive 800 -> 400.
	checks := []struct {
		raw   float64
		ammo  string
		final int
	}{
		{160, "rpg_heat", 128}, {220, "rpg_tandem", 264}, {55, "rpg_frag", 8},
	}
	hp := red.Health
	for _, c := range checks {
		res, ok := r.ApplyVehicleDamageTyped(red.ID, 99, c.raw, c.ammo, c.ammo)
		if !ok || res.FinalDamage != c.final || res.ArmorClass != vehicles.ArmorHeavy {
			t.Fatalf("%s damage = %+v ok=%v, want %d", c.ammo, res, ok, c.final)
		}
		hp -= c.final
		if res.Health != hp {
			t.Fatalf("%s health=%d want %d", c.ammo, res.Health, hp)
		}
	}
	// C4/mine-style explosive blast uses H-Armor reduction and destroys APC
	// after repeated hits; occupant exits and respawn cooldown starts.
	driver, _ := r.Join()
	r.TeleportPlayer(driver, mapbake.Vec3{red.Pos[0] + 2, 0, red.Pos[2]}, 0, 0)
	enterSeat(t, r, driver, red.ID, 0)
	center := mapbake.Vec3{red.Pos[0], red.Pos[1] + 1, red.Pos[2]}
	before := findVehicle(t, r, "red-apc-1").Health
	r.ApplyExplosion(center, destruction.ExplosionParams{Radius: 8, Damage: 800}, driver)
	afterBlast := findVehicle(t, r, "red-apc-1")
	blastDmg := before - afterBlast.Health
	if blastDmg <= 0 || blastDmg >= 800 {
		t.Fatalf("explosive H-Armor damage = %d want 0<d<800", blastDmg)
	}
	r.ApplyExplosion(center, destruction.ExplosionParams{Radius: 8, Damage: 2000}, driver)
	destroyed := findVehicle(t, r, "red-apc-1")
	if destroyed.Alive || destroyed.Health != 0 || destroyed.Seats[0] != 0 || destroyed.RespawnTick == 0 {
		t.Fatalf("apc not destroyed/dismounted: %+v", destroyed)
	}
	if p := r.players[driver]; p.RidingVehicle != 0 {
		t.Fatalf("driver still riding after apc destruction")
	}
	stepRoom(r, 125)
	respawned := findVehicle(t, r, "red-apc-1")
	if !respawned.Alive || respawned.Health != 600 || respawned.Guns[0].Ammo != 50 || respawned.Guns[0].Reserve != 150 {
		t.Fatalf("apc respawn reset = %+v", respawned)
	}

	// Crush: blue APC driven into red infantry damages/downs with crush flag.
	r2 := newTestRoom(t, vehicleTestWorld(t, 300, nil, apcSpawns(120)), 1, disableRepair)
	apc := findVehicle(t, r2, "blue-apc-1")
	d, _ := r2.Join()      // blue
	victim, _ := r2.Join() // red
	r2.TeleportPlayer(d, mapbake.Vec3{apc.Pos[0] + 2, 0, apc.Pos[2]}, 0, 0)
	enterSeat(t, r2, d, apc.ID, 0)
	r2.TeleportPlayer(victim, mapbake.Vec3{apc.Pos[0], 0, apc.Pos[2] - 12}, 0, 0)
	var seq uint32
	var crushEv bool
	for i := 0; i < 200 && !crushEv; i++ {
		sendControl(t, r2, d, &seq, protocol.ClientInput{MoveZ: -1})
		evs, _ := drainEventFrames(t, r2.Step())
		for _, ev := range evs {
			if ev.Kind == protocol.EventCombatDamage && ev.TargetID == victim && ev.Param2&8 != 0 && ev.ActorID == d {
				crushEv = true
			}
		}
	}
	if !crushEv {
		t.Fatalf("driving apc did not crush red infantry: apc=%+v victim=%+v", findVehicle(t, r2, "blue-apc-1"), r2.players[victim])
	}
	if vp := r2.players[victim]; vp.Health != 0 || (!vp.Downed && !vp.Dead) {
		t.Fatalf("crushed victim not incapacitated: health=%d downed=%v dead=%v", vp.Health, vp.Downed, vp.Dead)
	}

	// Base repair station heals and resupplies 25mm ammo; engineer repair 1.5x.
	r3 := newTestRoom(t, vehicleTestWorld(t, 300, nil, apcSpawns(120)), 1, nil)
	apc3 := findVehicle(t, r3, "blue-apc-1")
	eng := joinEngineer(t, r3, "repair_tool")
	_ = eng
	dmgRes, _ := r3.ApplyVehicleDamage(apc3.ID, 99, 300, "test")
	damagedHealth := dmgRes.Health
	r3.mu.Lock()
	r3.vehicleByID[apc3.ID].Guns[0].Ammo = 10
	r3.vehicleByID[apc3.ID].Guns[0].Reserve = 10
	r3.mu.Unlock()
	// Repaired at spawn zone after 3s post-damage delay; step 3s+2s.
	stepRoom(r3, 300)
	if r3.vehicleByID[apc3.ID].Health <= damagedHealth || r3.vehicleByID[apc3.ID].Health >= apc3.Health {
		t.Fatalf("repair station did not heal apc: damaged=%d after=%d", damagedHealth, r3.vehicleByID[apc3.ID].Health)
	}
	if r3.vehicleByID[apc3.ID].Guns[0].Ammo <= 10 || r3.vehicleByID[apc3.ID].Guns[0].Reserve <= 10 {
		t.Fatalf("repair station did not resupply 25mm: %+v", r3.vehicleByID[apc3.ID].Guns[0])
	}
	r3.players[eng].ClassID = "engineer"
	beforeRepair := r3.vehicleByID[apc3.ID].Health
	rep, ok := r3.ApplyVehicleRepair(apc3.ID, eng, 40, "repair_tool")
	wantRepaired := 60
	if beforeRepair+wantRepaired > apc3.MaxHealth {
		wantRepaired = apc3.MaxHealth - beforeRepair
	}
	if !ok || rep.Repaired != wantRepaired || rep.Health != beforeRepair+wantRepaired {
		t.Fatalf("engineer repair = %+v ok=%v before=%d", rep, ok, beforeRepair)
	}
}

func TestRoomAPCWaterBlockedAndDeterministicReplay(t *testing.T) {
	world := vehicleTestWorld(t, 300, nil, apcSpawns(120))
	r := newTestRoom(t, world, 7, func(cfg *Config) {
		cfg.Vehicles.WaterLevel = 0.5 // flat terrain 0 is underwater
		disableRepair(cfg)
	})
	apc := findVehicle(t, r, "blue-apc-1")
	driver, _ := r.Join()
	r.TeleportPlayer(driver, mapbake.Vec3{apc.Pos[0] + 2, 0, apc.Pos[2]}, 0, 0)
	enterSeat(t, r, driver, apc.ID, 0)
	var seq uint32
	for i := 0; i < 60; i++ {
		sendControl(t, r, driver, &seq, protocol.ClientInput{MoveZ: -1})
	}
	stuck := findVehicle(t, r, "blue-apc-1")
	if stuck.Speed != 0 || stuck.Pos[0] != apc.Pos[0] || stuck.Pos[2] != apc.Pos[2] {
		t.Fatalf("non-amphibious apc moved into water: %+v", stuck)
	}

	run := func() string {
		world := vehicleTestWorld(t, 300, nil, []mapbake.VehicleSpawn{
			{ID: "blue-apc-1", Team: "blue", Vehicle: "apc", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0, CooldownSeconds: 120},
		})
		rr := newTestRoom(t, world, 11, disableRepair)
		v := findVehicle(t, rr, "blue-apc-1")
		d, _ := rr.Join()
		victim, _ := rr.Join()
		rr.TeleportPlayer(d, mapbake.Vec3{v.Pos[0] + 2, 0, v.Pos[2]}, 0, 0)
		enterSeat(t, rr, d, v.ID, 0)
		rr.TeleportPlayer(victim, mapbake.Vec3{v.Pos[0], 0, v.Pos[2] - 14}, 0, 0)
		var s uint32
		for i := 0; i < 90; i++ {
			sendControl(t, rr, d, &s, protocol.ClientInput{Yaw: 0, Pitch: -0.01, MoveZ: -1})
		}
		if err := rr.RequestVehicleCommand(d, protocol.VehicleCommand{Action: protocol.VehicleActionGunFire, VehicleID: v.ID, Seat: 0}); err != nil {
			t.Fatalf("deterministic fire: %v", err)
		}
		for i := 0; i < 30; i++ {
			rr.Step()
		}
		return rr.Digest()
	}
	if d1, d2 := run(), run(); d1 != d2 {
		t.Fatalf("apc deterministic digest mismatch: %s vs %s", d1, d2)
	}
}
