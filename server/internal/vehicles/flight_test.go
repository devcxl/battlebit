package vehicles

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

func TestFlightTakeoffHoverClimbDescendStability(t *testing.T) {
	world := testWorld(t, 400, 2, nil, nil)
	def, _ := Lookup("helicopter")
	const dt = 1.0 / 60.0
	st := State{Pos: mapbake.Vec3{0, 0, 0}, Yaw: 0}
	ground := world.HeightAt(0, 0)

	// Takeoff: collective up climbs and leaves the ground.
	for i := 0; i < 120; i++ {
		Step(world, &def, &st, Input{Ascend: true}, dt)
	}
	if st.Pos[1] <= ground+3 {
		t.Fatalf("did not take off: y=%v", st.Pos[1])
	}
	if st.VerticalSpeed <= 0 {
		t.Fatalf("climb vertical speed = %v, want > 0", st.VerticalSpeed)
	}

	// Release collective: vertical speed damps to zero and the helicopter
	// holds the resulting altitude (auto-hover, no sinking).
	for i := 0; i < 120; i++ {
		Step(world, &def, &st, Input{}, dt)
	}
	if math.Abs(st.VerticalSpeed) > 1e-6 {
		t.Fatalf("hover vertical speed = %v, want 0", st.VerticalSpeed)
	}
	hoverY := st.Pos[1]
	for i := 0; i < 180; i++ {
		Step(world, &def, &st, Input{}, dt)
	}
	if math.Abs(st.VerticalSpeed) > 1e-6 {
		t.Fatalf("hover vertical speed after settle = %v, want 0", st.VerticalSpeed)
	}
	if math.Abs(st.Pos[1]-hoverY) > 1e-6 {
		t.Fatalf("hover altitude drifted: %v -> %v", hoverY, st.Pos[1])
	}

	// Descend: collective down returns to the ground and stops stably.
	for i := 0; i < 600; i++ {
		Step(world, &def, &st, Input{Descend: true}, dt)
	}
	if math.Abs(st.Pos[1]-ground) > 1e-6 {
		t.Fatalf("landing y=%v, want ground %v", st.Pos[1], ground)
	}
	if st.VerticalSpeed != 0 {
		t.Fatalf("landed vertical speed = %v, want 0", st.VerticalSpeed)
	}
	// Resting on ground with no input stays planted.
	for i := 0; i < 60; i++ {
		Step(world, &def, &st, Input{}, dt)
	}
	if math.Abs(st.Pos[1]-ground) > 1e-6 || st.VerticalSpeed != 0 {
		t.Fatalf("ground rest unstable: %+v", st)
	}
}

func TestFlightForwardTiltSpeedDampingYawAndMaxSpeed(t *testing.T) {
	world := testWorld(t, 600, 2, nil, nil)
	def, _ := Lookup("helicopter")
	const dt = 1.0 / 60.0
	st := State{Pos: mapbake.Vec3{0, 20, 0}, Yaw: 0}

	// Forward cyclic tilts nose down, accelerates forward (-Z) and clamps at
	// MaxForwardSpeed.
	for i := 0; i < 600; i++ {
		Step(world, &def, &st, Input{Throttle: 1}, dt)
	}
	if st.Pitch <= 0 || math.Abs(st.Pitch-def.Physics.MaxTilt) > 1e-3 {
		t.Fatalf("forward pitch = %v, want %v", st.Pitch, def.Physics.MaxTilt)
	}
	if math.Abs(st.Speed-def.Physics.MaxForwardSpeed) > 1e-6 {
		t.Fatalf("max flight speed = %v, want %v", st.Speed, def.Physics.MaxForwardSpeed)
	}
	if st.Pos[2] >= -10 {
		t.Fatalf("forward flight did not move -Z: z=%v", st.Pos[2])
	}

	// Release cyclic: attitude recovers to level and speed damps to zero.
	for i := 0; i < 600; i++ {
		Step(world, &def, &st, Input{}, dt)
	}
	if math.Abs(st.Pitch) > 1e-6 || math.Abs(st.Speed) > 1e-6 {
		t.Fatalf("auto stabilization failed: pitch=%v speed=%v", st.Pitch, st.Speed)
	}

	// Reverse cyclic moves backward and clamps at MaxReverseSpeed.
	for i := 0; i < 300; i++ {
		Step(world, &def, &st, Input{Throttle: -1}, dt)
	}
	if st.Pitch >= 0 || st.Speed >= 0 || math.Abs(st.Speed) >= def.Physics.MaxReverseSpeed+1e-6 {
		t.Fatalf("reverse flight = pitch %v speed %v", st.Pitch, st.Speed)
	}

	// Yaw works while stationary/hovering and banking auto-levels.
	still := State{Pos: mapbake.Vec3{0, 20, 0}, Yaw: 0}
	for i := 0; i < 60; i++ {
		Step(world, &def, &still, Input{Steer: 1}, dt)
	}
	if math.Abs(still.Yaw-def.Physics.SteerRate) > 1e-3 {
		t.Fatalf("yaw after 1s steer = %v, want %v", still.Yaw, def.Physics.SteerRate)
	}
	if still.Roll >= 0 {
		t.Fatalf("bank roll = %v, want negative", still.Roll)
	}
	for i := 0; i < 120; i++ {
		Step(world, &def, &still, Input{}, dt)
	}
	if math.Abs(still.Roll) > 1e-6 {
		t.Fatalf("bank did not auto-level: %v", still.Roll)
	}
}

func TestFlightAltitudeCeilingBoundaryAndCollision(t *testing.T) {
	world := testWorld(t, 400, 2, nil, []mapbake.StaticBox{
		{
			ID: "roof", InstanceID: "roof", PrefabID: "test", PartID: "roof",
			Min: mapbake.Vec3{-10, 0, -30}, Max: mapbake.Vec3{10, 5, -20}, Material: "concrete",
		},
		{
			ID: "wall", InstanceID: "wall", PrefabID: "test", PartID: "wall",
			Min: mapbake.Vec3{-20, 0, 20}, Max: mapbake.Vec3{20, 12, 22}, Material: "concrete",
		},
	})
	def, _ := Lookup("helicopter")
	const dt = 1.0 / 60.0
	st := State{Pos: mapbake.Vec3{0, 0, 0}, Yaw: 0}
	for i := 0; i < 1800; i++ {
		Step(world, &def, &st, Input{Ascend: true}, dt)
	}
	ground := world.HeightAt(st.Pos[0], st.Pos[2])
	if st.Pos[1] > ground+def.Physics.MaxAltitude+1e-6 {
		t.Fatalf("altitude limit exceeded: y=%v max=%v", st.Pos[1], ground+def.Physics.MaxAltitude)
	}
	if math.Abs(st.Pos[1]-(ground+def.Physics.MaxAltitude)) > 0.5 {
		t.Fatalf("altitude did not reach configured ceiling: y=%v", st.Pos[1])
	}

	// Wall collision at altitude blocks horizontal motion without penetration.
	wall := State{Pos: mapbake.Vec3{0, 6, 30}, Yaw: 0}
	for i := 0; i < 600; i++ {
		Step(world, &def, &wall, Input{Throttle: 1}, dt)
		if wall.Pos[2] < 22+def.Physics.CollisionHalfWidth-1e-6 {
			t.Fatalf("tick %d: penetrated wall: %+v", i, wall.Pos)
		}
	}
	if wall.Speed != 0 {
		t.Fatalf("speed after wall hit = %v, want 0", wall.Speed)
	}

	// Descending onto a roof catches the helicopter on the roof top.
	roof := State{Pos: mapbake.Vec3{0, 12, -25}, Yaw: 0}
	for i := 0; i < 600; i++ {
		Step(world, &def, &roof, Input{Descend: true}, dt)
	}
	if math.Abs(roof.Pos[1]-5) > 1e-6 {
		t.Fatalf("roof landing y=%v, want 5", roof.Pos[1])
	}
	if roof.VerticalSpeed != 0 {
		t.Fatalf("roof landing vertical speed = %v", roof.VerticalSpeed)
	}
}

func TestFlightBoundaryParameterizedByMapSize(t *testing.T) {
	def, _ := Lookup("helicopter")
	const dt = 1.0 / 60.0
	for _, size := range []float64{200, 600, 1024} {
		world := testWorld(t, size, 2, nil, nil)
		// Start high enough to fly over terrain; yaw=-90 faces +X.
		st := State{Pos: mapbake.Vec3{size/2 - 30, 20, 0}, Yaw: -math.Pi / 2}
		for i := 0; i < 900; i++ {
			Step(world, &def, &st, Input{Throttle: 1}, dt)
		}
		wantX := size/2 - def.Physics.CollisionHalfWidth
		if math.Abs(st.Pos[0]-wantX) > 1e-6 {
			t.Fatalf("map size %v: x=%v want %v", size, st.Pos[0], wantX)
		}
		if st.Speed != 0 {
			t.Fatalf("map size %v: boundary speed = %v, want 0", size, st.Speed)
		}
	}
}

func TestFlightDeterministicAndConfigurable(t *testing.T) {
	world := testWorld(t, 400, 2, nil, nil)
	def, _ := Lookup("helicopter")
	const dt = 1.0 / 60.0
	run := func(d Def, script func(i int) Input) State {
		st := State{Pos: mapbake.Vec3{0, 0, 0}, Yaw: 0}
		for i := 0; i < 480; i++ {
			Step(world, &d, &st, script(i), dt)
		}
		return st
	}
	script := func(i int) Input {
		in := Input{}
		if i >= 30 && i < 90 {
			in.Ascend = true
		}
		if i >= 90 && i < 240 {
			in.Throttle = 1
			in.Steer = 0.4
		}
		if i >= 240 && i < 330 {
			in.Throttle = -0.5
			in.Descend = true
		}
		return in
	}
	a1, a2 := run(def, script), run(def, script)
	if a1 != a2 {
		t.Fatalf("same flight inputs diverged: %+v vs %+v", a1, a2)
	}
	b := run(def, func(i int) Input {
		in := script(i)
		if i >= 120 && i < 200 {
			in.Steer = -0.8
		}
		return in
	})
	if a1 == b {
		t.Fatal("different flight inputs produced identical state")
	}

	// Parameters are per-definition configurable.
	tuned := def
	tuned.Physics.MaxClimbSpeed = 2.0
	tuned.Physics.MaxAltitude = 8.0
	tuned.Physics.MaxForwardSpeed = 6.0
	st := State{Pos: mapbake.Vec3{0, 0, 0}, Yaw: 0}
	for i := 0; i < 600; i++ {
		Step(world, &tuned, &st, Input{Ascend: true, Throttle: 1}, dt)
	}
	if st.VerticalSpeed > 2.0+1e-6 {
		t.Fatalf("tuned climb speed = %v, want <= 2", st.VerticalSpeed)
	}
	if st.Pos[1] > 8.0+1e-6 {
		t.Fatalf("tuned altitude = %v, want <= 8", st.Pos[1])
	}
	if st.Speed > 6.0+1e-6 {
		t.Fatalf("tuned speed = %v, want <= 6", st.Speed)
	}
}

func TestGunAimClampAndMountHelpers(t *testing.T) {
	// Left mount faces vehicle yaw + pi/2.
	yaw, rel := ClampAimYaw(math.Pi/2, 0, math.Pi/2, math.Pi/2)
	if math.Abs(yaw-math.Pi/2) > 1e-9 || math.Abs(rel) > 1e-9 {
		t.Fatalf("aim clamp center = %v rel %v", yaw, rel)
	}
	// Far outside the arc clamps to half arc.
	yaw, rel = ClampAimYaw(-math.Pi/2, 0, math.Pi/2, math.Pi/2)
	if math.Abs(rel+math.Pi/4) > 1e-9 {
		t.Fatalf("aim clamp rel = %v, want -pi/4", rel)
	}
	if math.Abs(yaw-(math.Pi/2-math.Pi/4)) > 1e-9 {
		t.Fatalf("aim clamp yaw = %v", yaw)
	}
	if got := ClampAimPitch(2, -1, 0.5); got != 0.5 {
		t.Fatalf("pitch max clamp = %v", got)
	}
	if got := ClampAimPitch(-2, -1, 0.5); got != -1 {
		t.Fatalf("pitch min clamp = %v", got)
	}
	def, _ := Lookup("helicopter")
	if def.Seats[2].WeaponSlot != "m134_left" || def.Seats[3].WeaponSlot != "m134_right" {
		t.Fatalf("helicopter door gun seats = %+v", def.Seats)
	}
	if len(def.WeaponSlots) != 2 || def.WeaponSlots[0].Gun.FireRate <= 0 || def.WeaponSlots[0].Gun.MagazineSize <= 0 {
		t.Fatalf("helicopter guns not configured: %+v", def.WeaponSlots)
	}
}
