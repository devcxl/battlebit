package vehicles

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
)

func testWorld(t *testing.T, size, resolution float64, heights []float64, boxes []mapbake.StaticBox) *mapcollision.World {
	t.Helper()
	samples := int(math.Round(size/resolution)) + 1
	if len(heights) == 0 {
		heights = make([]float64, samples*samples)
	}
	pkg := mapbake.CollisionPackage{
		FormatVersion: mapbake.FormatVersion,
		MapID:         "vehicle-test",
		Terrain: mapbake.BakedTerrain{
			Size: size, Resolution: resolution, SamplesPerSide: samples, Heights: heights,
		},
		Bounds:       mapbake.Box3{Min: mapbake.Vec3{-size / 2, -100, -size / 2}, Max: mapbake.Vec3{size / 2, 100, size / 2}},
		PlayableSize: size,
		SpatialHash:  mapbake.SpatialHashInfo{CellSize: 8},
		StaticBoxes:  boxes,
	}
	pkg.ContentHash = mapbake.ContentHashOfCollisionPackage(pkg)
	w, err := mapcollision.NewWorld(pkg)
	if err != nil {
		t.Fatalf("NewWorld: %v", err)
	}
	return w
}

func rampWorld(t *testing.T, size, resolution, slope float64) *mapcollision.World {
	t.Helper()
	samples := int(math.Round(size/resolution)) + 1
	heights := make([]float64, samples*samples)
	half := size / 2
	for iz := 0; iz < samples; iz++ {
		z := -half + float64(iz)*resolution
		// Height rises toward -Z (forward at yaw=0): h = slope * (-z + half).
		h := slope * (-z + half)
		for ix := 0; ix < samples; ix++ {
			heights[iz*samples+ix] = h
		}
	}
	return testWorld(t, size, resolution, heights, nil)
}

func TestDefaultDefinitionsReservedLayouts(t *testing.T) {
	defs := DefaultDefs()
	truck, ok := defs["truck"]
	if !ok {
		t.Fatal("truck definition missing")
	}
	if !truck.Implemented {
		t.Fatal("truck must be implemented in T30")
	}
	if len(truck.Seats) != 6 {
		t.Fatalf("truck seats = %d, want 6", len(truck.Seats))
	}
	if truck.DriverSeat() != 0 || !truck.Seats[0].IsDriver {
		t.Fatalf("truck driver seat = %d, want seat 0", truck.DriverSeat())
	}
	if len(truck.WeaponSlots) != 0 {
		t.Fatalf("truck must be unarmed, weaponSlots=%+v", truck.WeaponSlots)
	}
	if truck.ArmorClass != ArmorLight {
		t.Fatalf("truck armor = %s, want L-Armor placeholder", truck.ArmorClass)
	}
	if truck.ModelKey != "vehicle:truck" {
		t.Fatalf("truck model key = %q", truck.ModelKey)
	}

	apc := defs["apc"]
	if len(apc.Seats) != 9 {
		t.Fatalf("apc seats = %d, want 9", len(apc.Seats))
	}
	if apc.ArmorClass != ArmorHeavy {
		t.Fatalf("apc armor = %s, want H-Armor", apc.ArmorClass)
	}
	if !apc.Implemented {
		t.Fatal("apc must be implemented in T31")
	}
	if len(apc.WeaponSlots) != 1 || apc.WeaponSlots[0].Seat != 0 || apc.WeaponSlots[0].Name != "25mm_autocannon" || apc.WeaponSlots[0].Mounted != "turret" {
		t.Fatalf("apc weapon slots = %+v", apc.WeaponSlots)
	}
	gun := apc.WeaponSlots[0].Gun
	if gun.MagazineSize <= 0 || gun.ReserveAmmo <= 0 || gun.FireRate <= 0 || gun.ReloadTime <= 0 {
		t.Fatalf("apc 25mm gun params invalid: %+v", gun)
	}
	if gun.ExplosionRadius <= 0 || gun.ExplosionDamage <= 0 || gun.VehicleDamage <= 0 || gun.VehicleAmmoType != "autocannon_25mm" {
		t.Fatalf("apc 25mm shell params invalid: %+v", gun)
	}
	if gun.AimArc != 0 || gun.PitchMin >= 0 || gun.PitchMax <= 0 {
		t.Fatalf("apc turret aim limits invalid: %+v", gun)
	}
	if apc.Physics.Amphibious {
		t.Fatal("apc must not be amphibious")
	}
	if truck.Physics.Amphibious {
		t.Fatal("truck must not be amphibious")
	}

	heli := defs["helicopter"]
	if len(heli.Seats) != 8 {
		t.Fatalf("helicopter seats = %d, want 8", len(heli.Seats))
	}
	if heli.ArmorClass != ArmorLight {
		t.Fatalf("helicopter armor = %s, want L-Armor", heli.ArmorClass)
	}
	if !heli.Implemented {
		t.Fatal("helicopter must be implemented in T32")
	}
	if len(heli.WeaponSlots) != 2 {
		t.Fatalf("helicopter door gun slots = %+v, want 2", heli.WeaponSlots)
	}
}

func TestPhysicsAccelerateBrakeSteer(t *testing.T) {
	world := testWorld(t, 400, 2, nil, nil)
	def, _ := Lookup("truck")
	const dt = 1.0 / 60.0

	st := State{Pos: mapbake.Vec3{0, 0, 0}, Yaw: 0}
	for i := 0; i < 60; i++ {
		Step(world, &def, &st, Input{Throttle: 1}, dt)
	}
	if st.Speed <= 5 || st.Speed > def.Physics.MaxForwardSpeed+1e-9 {
		t.Fatalf("speed after 1s throttle = %v", st.Speed)
	}
	if st.Pos[2] >= -2 {
		t.Fatalf("forward yaw=0 should move -Z, z=%v", st.Pos[2])
	}
	if math.Abs(st.Pos[1]-world.HeightAt(st.Pos[0], st.Pos[2])) > 1e-6 {
		t.Fatalf("vehicle not grounded: y=%v terrain=%v", st.Pos[1], world.HeightAt(st.Pos[0], st.Pos[2]))
	}

	// Long acceleration clamps to MaxForwardSpeed.
	for i := 0; i < 600; i++ {
		Step(world, &def, &st, Input{Throttle: 1}, dt)
	}
	if math.Abs(st.Speed-def.Physics.MaxForwardSpeed) > 1e-6 {
		t.Fatalf("max speed = %v, want %v", st.Speed, def.Physics.MaxForwardSpeed)
	}

	// Brake decelerates quickly toward zero.
	speedBefore := st.Speed
	for i := 0; i < 30; i++ {
		Step(world, &def, &st, Input{Brake: true}, dt)
	}
	if st.Speed >= speedBefore || st.Speed < 0 {
		t.Fatalf("brake speed = %v (before %v)", st.Speed, speedBefore)
	}
	for i := 0; i < 120; i++ {
		Step(world, &def, &st, Input{Brake: true}, dt)
	}
	if math.Abs(st.Speed) > 1e-6 {
		t.Fatalf("brake did not stop vehicle: %v", st.Speed)
	}

	// Reverse from rest.
	for i := 0; i < 60; i++ {
		Step(world, &def, &st, Input{Throttle: -1}, dt)
	}
	if st.Speed >= 0 || st.Speed < -def.Physics.MaxReverseSpeed-1e-6 {
		t.Fatalf("reverse speed = %v", st.Speed)
	}

	// Steering requires forward motion and changes yaw.
	still := State{Pos: mapbake.Vec3{0, 0, 0}}
	Step(world, &def, &still, Input{Steer: 1}, dt)
	if math.Abs(still.Yaw) > 1e-9 {
		t.Fatalf("vehicle turned on the spot: yaw=%v", still.Yaw)
	}
	turn := State{Pos: mapbake.Vec3{0, 0, 0}}
	for i := 0; i < 120; i++ {
		Step(world, &def, &turn, Input{Throttle: 1, Steer: 1}, dt)
	}
	if turn.Yaw <= 0.1 {
		t.Fatalf("hudson steering did not turn yaw: %v", turn.Yaw)
	}
}

func TestPhysicsSlopeGroundConstraintAndStability(t *testing.T) {
	flat := testWorld(t, 400, 2, nil, nil)
	ramp := rampWorld(t, 400, 2, 0.15) // ~8.5° uphill toward -Z
	def, _ := Lookup("truck")
	const dt = 1.0 / 60.0

	flatSt := State{Pos: mapbake.Vec3{0, 0, 0}, Yaw: 0}
	rampSt := State{Pos: mapbake.Vec3{0, ramp.HeightAt(0, 0), 0}, Yaw: 0}
	for i := 0; i < 180; i++ {
		Step(flat, &def, &flatSt, Input{Throttle: 1}, dt)
		Step(ramp, &def, &rampSt, Input{Throttle: 1}, dt)
	}
	if rampSt.Speed >= flatSt.Speed {
		t.Fatalf("uphill speed %v should be slower than flat %v", rampSt.Speed, flatSt.Speed)
	}
	if rampSt.Pos[2] <= flatSt.Pos[2] {
		t.Fatalf("ramp vehicle should travel less distance uphill: ramp z=%v flat z=%v", rampSt.Pos[2], flatSt.Pos[2])
	}
	// Vehicle y stays glued to terrain footprint height on the slope.
	wantY := terrainMaxFootprint(ramp, rampSt.Pos[0], rampSt.Pos[2], def.Physics.CollisionHalfWidth)
	if math.Abs(rampSt.Pos[1]-wantY) > 1e-6 {
		t.Fatalf("slope ground constraint y=%v, want %v", rampSt.Pos[1], wantY)
	}
	// Parked vehicle on a slope with parking brake stays put deterministically.
	parked := State{Pos: mapbake.Vec3{0, ramp.HeightAt(0, 0), 0}, Yaw: 0}
	for i := 0; i < 300; i++ {
		Step(ramp, &def, &parked, Input{Brake: true}, dt)
	}
	if math.Abs(parked.Pos[0]) > 1e-9 || math.Abs(parked.Pos[2]) > 1e-9 || math.Abs(parked.Speed) > 1e-9 {
		t.Fatalf("parked vehicle drifted on slope: %+v", parked)
	}
}

func TestPhysicsCollisionBlocksWallNoTunnel(t *testing.T) {
	world := testWorld(t, 200, 2, nil, []mapbake.StaticBox{
		{
			ID: "wall", InstanceID: "wall", PrefabID: "test", PartID: "body",
			Min: mapbake.Vec3{-20, 0, -30}, Max: mapbake.Vec3{20, 4, -28},
			Material: "concrete",
		},
	})
	def, _ := Lookup("truck")
	const dt = 1.0 / 60.0
	st := State{Pos: mapbake.Vec3{0, 0, 0}, Yaw: 0}
	for i := 0; i < 600; i++ {
		Step(world, &def, &st, Input{Throttle: 1}, dt)
		if st.Pos[2] < -28+def.Physics.CollisionHalfWidth-1e-6 {
			t.Fatalf("tick %d: vehicle penetrated wall: %+v", i, st.Pos)
		}
	}
	if st.Speed != 0 {
		t.Fatalf("vehicle speed after wall collision = %v, want 0", st.Speed)
	}
	if st.Pos[2] < -28+def.Physics.CollisionHalfWidth-0.5 || st.Pos[2] > -25 {
		t.Fatalf("vehicle stopped at unexpected distance from wall: %+v", st.Pos)
	}
	if vehicleOverlapsBox(world, st.Pos, def.Physics.CollisionHalfWidth) {
		t.Fatalf("vehicle overlaps static box after collision: %+v", st.Pos)
	}
}

func vehicleOverlapsBox(world *mapcollision.World, pos mapbake.Vec3, halfWidth float64) bool {
	min := mapbake.Vec3{pos[0] - halfWidth, pos[1] + 0.05, pos[2] - halfWidth}
	max := mapbake.Vec3{pos[0] + halfWidth, pos[1] + 1.5, pos[2] + halfWidth}
	return len(world.QueryBoxes(min, max)) > 0
}

func TestPhysicsBoundaryParameterizedByMapSize(t *testing.T) {
	def, _ := Lookup("truck")
	const dt = 1.0 / 60.0
	for _, size := range []float64{200, 600, 1024} {
		world := testWorld(t, size, 2, nil, nil)
		st := State{Pos: mapbake.Vec3{size/2 - 15, 0, 0}, Yaw: -math.Pi / 2} // yaw=-90 faces +X
		for i := 0; i < 600; i++ {
			Step(world, &def, &st, Input{Throttle: 1}, dt)
		}
		wantX := size/2 - def.Physics.CollisionHalfWidth
		if math.Abs(st.Pos[0]-wantX) > 1e-6 {
			t.Fatalf("map size %v: x=%v, want boundary %v", size, st.Pos[0], wantX)
		}
		if st.Speed != 0 {
			t.Fatalf("map size %v: speed at boundary = %v, want 0", size, st.Speed)
		}
	}
}

func TestPhysicsDeterministicReplay(t *testing.T) {
	world := rampWorld(t, 400, 2, 0.08)
	def, _ := Lookup("truck")
	const dt = 1.0 / 60.0
	run := func(steer float64) State {
		st := State{Pos: mapbake.Vec3{0, world.HeightAt(0, 0), 0}, Yaw: 0}
		for i := 0; i < 240; i++ {
			in := Input{Throttle: 1, Steer: 0}
			if i > 60 && i < 180 {
				in.Steer = steer
			}
			Step(world, &def, &st, in, dt)
		}
		return st
	}
	a1, a2 := run(0.5), run(0.5)
	if a1 != a2 {
		t.Fatalf("same inputs diverged: %+v vs %+v", a1, a2)
	}
	b := run(-0.5)
	if a1 == b {
		t.Fatalf("different steering produced identical state %+v", a1)
	}
}

func TestSeatAndDamageArmorHelpers(t *testing.T) {
	truck, _ := Lookup("truck")
	pos := mapbake.Vec3{10, 2, 20}
	var yaw = math.Pi / 2
	p, ok := SeatWorldPos(&truck, 0, pos, yaw)
	if !ok {
		t.Fatal("driver seat lookup failed")
	}
	if math.Abs(p[0]-(10-1.3)) > 1e-6 || math.Abs(p[1]-2.55) > 1e-6 || math.Abs(p[2]-(20+0.45)) > 1e-6 {
		t.Fatalf("rotated seat pos = %v", p)
	}
	if _, ok := SeatWorldPos(&truck, 99, pos, yaw); ok {
		t.Fatal("invalid seat must fail")
	}
	if got := ApplyArmor(100, ArmorLight); got != 100 {
		t.Fatalf("L-Armor damage = %d, want 100", got)
	}
	if got := ApplyArmor(100, ArmorHeavy); got != 50 {
		t.Fatalf("H-Armor damage = %d, want 50", got)
	}
	if ApplyArmor(-5, ArmorLight) != 0 || ApplyArmor(math.NaN(), ArmorLight) != 0 {
		t.Fatal("invalid damage must be zero")
	}
}
