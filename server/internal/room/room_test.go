package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func syntheticWorld(t *testing.T, size, resolution float64, heights []float64, boxes []mapbake.StaticBox, spawns []mapbake.SpawnZone) *mapcollision.World {
	t.Helper()
	samples := int(math.Round(size/resolution)) + 1
	if len(heights) == 0 {
		heights = make([]float64, samples*samples)
	}
	pkg := mapbake.CollisionPackage{
		FormatVersion: mapbake.FormatVersion,
		MapID:         "synthetic",
		Terrain: mapbake.BakedTerrain{
			Size: size, Resolution: resolution, SamplesPerSide: samples, Heights: heights,
		},
		Bounds:       mapbake.Box3{Min: mapbake.Vec3{-size / 2, -100, -size / 2}, Max: mapbake.Vec3{size / 2, 100, size / 2}},
		PlayableSize: size,
		SpatialHash:  mapbake.SpatialHashInfo{CellSize: 8},
		StaticBoxes:  boxes,
		SpawnZones:   spawns,
	}
	pkg.ContentHash = mapbake.ContentHashOfCollisionPackage(pkg)
	w, err := mapcollision.NewWorld(pkg)
	if err != nil {
		t.Fatalf("NewWorld: %v", err)
	}
	return w
}

func testBox(id string, min, max mapbake.Vec3) mapbake.StaticBox {
	return mapbake.StaticBox{
		ID: id, InstanceID: id, PrefabID: "test", PartID: "body",
		Min: min, Max: max, Material: "concrete",
	}
}

func flatSpawns() []mapbake.SpawnZone {
	return []mapbake.SpawnZone{
		{ID: "blue", Team: "blue", Min: mapbake.Vec3{-2, 0, -2}, Max: mapbake.Vec3{2, 0, 2}, Points: []mapbake.Vec3{{0, 0, 0}}},
		{ID: "red", Team: "red", Min: mapbake.Vec3{4, 0, 4}, Max: mapbake.Vec3{8, 0, 8}, Points: []mapbake.Vec3{{6, 0, 6}}},
	}
}

func newTestRoom(t *testing.T, world *mapcollision.World, seed int64, mutate func(*Config)) *Room {
	t.Helper()
	cfg := Config{Name: "test", Seed: seed, World: world}
	if mutate != nil {
		mutate(&cfg)
	}
	r, err := New(cfg)
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	return r
}

func runInputs(t *testing.T, r *Room, id uint32, inputs []protocol.ClientInput) {
	t.Helper()
	for _, in := range inputs {
		if err := r.SubmitInput(id, in); err != nil {
			t.Fatalf("SubmitInput(seq=%d): %v", in.Seq, err)
		}
		r.Step()
	}
}

func deterministicScript() []protocol.ClientInput {
	out := make([]protocol.ClientInput, 0, 180)
	for i := 0; i < 180; i++ {
		in := protocol.ClientInput{
			Seq:        uint32(i + 1),
			ClientTick: uint32(i + 1),
			MoveZ:      -1,
			Yaw:        0,
		}
		if i >= 30 && i < 60 {
			in.Buttons |= protocol.ButtonSprint
		}
		if i == 70 {
			in.Buttons |= protocol.ButtonJump
		}
		if i >= 100 {
			in.Yaw = math.Pi / 2
			in.MoveX = 0.5
		}
		out = append(out, in)
	}
	return out
}

func TestDeterministicReplaySameSeedSameInputs(t *testing.T) {
	world := syntheticWorld(t, 200, 2, nil, nil, flatSpawns())
	script := deterministicScript()

	run := func(seed int64, inputs []protocol.ClientInput) (string, mapbake.Vec3) {
		r := newTestRoom(t, world, seed, nil)
		id, err := r.Join()
		if err != nil {
			t.Fatalf("Join: %v", err)
		}
		runInputs(t, r, id, inputs)
		pos, _ := r.Position(id)
		return r.Digest(), pos
	}

	d1, p1 := run(1337, script)
	d2, p2 := run(1337, script)
	if d1 != d2 {
		t.Fatalf("same seed+inputs produced different digests: %s vs %s", d1, d2)
	}
	if p1 != p2 {
		t.Fatalf("same seed+inputs produced different positions: %v vs %v", p1, p2)
	}

	d3, p3 := run(4242, script)
	if d1 == d3 {
		t.Fatalf("different seed produced identical digest %s", d1)
	}
	if p1 == p3 {
		t.Fatalf("different seed produced identical spawn/final position %v", p1)
	}

	other := deterministicScript()
	other[0].MoveX = 1
	d4, _ := run(1337, other)
	if d1 == d4 {
		t.Fatalf("different input sequence produced identical digest %s", d1)
	}
}

func TestFixedStageOrderAndHooks(t *testing.T) {
	world := syntheticWorld(t, 100, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 1, nil)
	var called []Stage
	for _, stage := range StageOrder() {
		stage := stage
		r.AddHook(stage, func(*Room) { called = append(called, stage) })
	}
	r.Step()

	want := []Stage{StageInput, StageMovement, StageCombat, StageProjectilesVehicles, StageCaptureRules, StageAOISnapshot}
	if len(r.LastStages()) != len(want) {
		t.Fatalf("last stages = %v, want %v", r.LastStages(), want)
	}
	if len(called) != len(want) {
		t.Fatalf("hooks called = %v, want %v", called, want)
	}
	for i := range want {
		if r.LastStages()[i] != want[i] || called[i] != want[i] {
			t.Fatalf("stage[%d] = %s hook=%s, want %s", i, r.LastStages()[i], called[i], want[i])
		}
	}
}

func TestStableEntitySlots(t *testing.T) {
	world := syntheticWorld(t, 100, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 1, nil)
	id1, err := r.Join()
	if err != nil || id1 != 1 {
		t.Fatalf("first join = %d err=%v, want 1", id1, err)
	}
	id2, err := r.Join()
	if err != nil || id2 != 2 {
		t.Fatalf("second join = %d err=%v, want 2", id2, err)
	}
	id3, _ := r.Join()
	if id3 != 3 {
		t.Fatalf("third join = %d, want 3", id3)
	}
	if _, ok := r.Position(id2); !ok {
		t.Fatal("slot 2 missing before leave")
	}
	r.Leave(id1)
	idReused, _ := r.Join()
	if idReused != 1 {
		t.Fatalf("reused slot = %d, want 1", idReused)
	}
	if _, ok := r.Position(id2); !ok {
		t.Fatal("existing player slot 2 was not stable across leave/join")
	}
	if _, ok := r.Position(id3); !ok {
		t.Fatal("existing player slot 3 was not stable across leave/join")
	}
	if _, ok := r.Position(id1); !ok {
		t.Fatal("reused slot 1 missing")
	}
}

func TestStepMovementWalkSprintJumpAndCollision(t *testing.T) {
	world := syntheticWorld(t, 100, 2, nil, []mapbake.StaticBox{
		testBox("wall", mapbake.Vec3{10, 0, -20}, mapbake.Vec3{12, 4, 20}),
	}, nil)
	cfg := DefaultMoveConfig()
	dt := 1.0 / 60.0

	// Walk forward: yaw=0 faces -Z.
	walk := MoveState{Pos: mapbake.Vec3{0, 0, 0}, Grounded: true, Stamina: cfg.StaminaMax}
	input := protocol.ClientInput{MoveZ: -1, Yaw: 0}
	for i := 0; i < 60; i++ {
		StepMovement(world, cfg, &walk, input, dt)
	}
	if math.Abs(walk.Pos[2]-(-cfg.WalkSpeed)) > 0.15 {
		t.Fatalf("walk 1s z = %v, want ~%v", walk.Pos[2], -cfg.WalkSpeed)
	}
	if math.Abs(walk.Pos[0]) > 1e-6 || !walk.Grounded {
		t.Fatalf("walk state unexpected: %+v", walk)
	}

	sprint := MoveState{Pos: mapbake.Vec3{0, 0, 0}, Grounded: true, Stamina: cfg.StaminaMax}
	sprintInput := protocol.ClientInput{MoveZ: -1, Yaw: 0, Buttons: protocol.ButtonSprint}
	for i := 0; i < 60; i++ {
		StepMovement(world, cfg, &sprint, sprintInput, dt)
	}
	if math.Abs(sprint.Pos[2]-(-cfg.SprintSpeed)) > 0.2 {
		t.Fatalf("sprint 1s z = %v, want ~%v", sprint.Pos[2], -cfg.SprintSpeed)
	}
	if !sprint.Sprinting || sprint.Stamina >= cfg.StaminaMax {
		t.Fatalf("sprint flags/stamina unexpected: %+v", sprint)
	}
	if math.Abs(sprint.Pos[2]) <= math.Abs(walk.Pos[2]) {
		t.Fatalf("sprint (%v) should be faster than walk (%v)", sprint.Pos[2], walk.Pos[2])
	}

	// Jump: leaves the ground, rises, then lands back on the terrain.
	jump := MoveState{Pos: mapbake.Vec3{0, 0, 0}, Grounded: true, Stamina: cfg.StaminaMax}
	StepMovement(world, cfg, &jump, protocol.ClientInput{Yaw: 0, Buttons: protocol.ButtonJump}, dt)
	if jump.Grounded || jump.Pos[1] <= 0 {
		t.Fatalf("jump did not leave ground: %+v", jump)
	}
	peak := jump.Pos[1]
	for i := 0; i < 60; i++ {
		StepMovement(world, cfg, &jump, protocol.ClientInput{Yaw: 0}, dt)
		if jump.Pos[1] > peak {
			peak = jump.Pos[1]
		}
	}
	if peak < 0.7 {
		t.Fatalf("jump peak = %v, want >= 0.7m", peak)
	}
	if !jump.Grounded || math.Abs(jump.Pos[1]) > 1e-6 {
		t.Fatalf("player did not land: %+v", jump)
	}

	// Wall blocks horizontal movement; diagonal input slides along it.
	slide := MoveState{Pos: mapbake.Vec3{8, 0, 0}, Grounded: true, Stamina: cfg.StaminaMax}
	diag := protocol.ClientInput{MoveX: 1, MoveZ: -1, Yaw: 0}
	for i := 0; i < 120; i++ {
		StepMovement(world, cfg, &slide, diag, dt)
	}
	if slide.Pos[0] > 10 {
		t.Fatalf("player tunneled through wall: x=%v", slide.Pos[0])
	}
	if slide.Pos[0] < 9.0 {
		t.Fatalf("player stopped too far from wall: x=%v", slide.Pos[0])
	}
	if slide.Pos[2] >= -0.5 {
		t.Fatalf("diagonal slide did not preserve Z motion: z=%v", slide.Pos[2])
	}

	// Per-tick speed is capped by authored movement parameters.
	capState := MoveState{Pos: mapbake.Vec3{-30, 0, 0}, Grounded: true, Stamina: cfg.StaminaMax}
	maxPerTick := cfg.SprintSpeed*dt + 1e-6
	prev := capState.Pos
	for i := 0; i < 120; i++ {
		StepMovement(world, cfg, &capState, protocol.ClientInput{MoveX: 1, MoveZ: -1, Yaw: 0, Buttons: protocol.ButtonSprint}, dt)
		dx := capState.Pos[0] - prev[0]
		dz := capState.Pos[2] - prev[2]
		if math.Hypot(dx, dz) > maxPerTick {
			t.Fatalf("tick %d displacement %v exceeds max %v", i, math.Hypot(dx, dz), maxPerTick)
		}
		prev = capState.Pos
	}
}

func TestStepUpAtMost04m(t *testing.T) {
	cfg := DefaultMoveConfig()
	dt := 1.0 / 60.0
	world := syntheticWorld(t, 100, 2, nil, []mapbake.StaticBox{
		testBox("step-0.4", mapbake.Vec3{10, 0, -5}, mapbake.Vec3{12, 0.4, 5}),
	}, nil)
	st := MoveState{Pos: mapbake.Vec3{5, 0, 0}, Grounded: true, Stamina: cfg.StaminaMax}
	input := protocol.ClientInput{MoveX: 1, Yaw: 0}
	climbed := false
	for i := 0; i < 120; i++ {
		StepMovement(world, cfg, &st, input, dt)
		if st.Pos[0] > 10.5 && st.Pos[0] < 11.5 && math.Abs(st.Pos[1]-0.4) < 1e-6 {
			climbed = true
			break
		}
	}
	if !climbed {
		t.Fatalf("0.4m step was not climbed: %v", st.Pos)
	}

	worldHigh := syntheticWorld(t, 100, 2, nil, []mapbake.StaticBox{
		testBox("step-0.5", mapbake.Vec3{10, 0, -5}, mapbake.Vec3{12, 0.5, 5}),
	}, nil)
	blocked := MoveState{Pos: mapbake.Vec3{5, 0, 0}, Grounded: true, Stamina: cfg.StaminaMax}
	for i := 0; i < 120; i++ {
		StepMovement(worldHigh, cfg, &blocked, input, dt)
	}
	if blocked.Pos[0] > 10 || blocked.Pos[1] > 1e-9 {
		t.Fatalf("0.5m step should block: %v", blocked.Pos)
	}
}

func TestParameterizedMapSizeNo400Hardcode(t *testing.T) {
	cfg := DefaultMoveConfig()
	dt := 1.0 / 60.0
	input := protocol.ClientInput{MoveX: 1, Yaw: 0, Buttons: protocol.ButtonSprint}

	// 600m map: boundary is +/-300m, not +/-200m.
	w600 := syntheticWorld(t, 600, 2, nil, nil, nil)
	st600 := MoveState{Pos: mapbake.Vec3{295, 0, 0}, Grounded: true, Stamina: cfg.StaminaMax}
	for i := 0; i < 120; i++ {
		StepMovement(w600, cfg, &st600, input, dt)
	}
	if want := 300 - cfg.Radius; math.Abs(st600.Pos[0]-want) > 1e-6 {
		t.Fatalf("600m map clamp x = %v, want %v", st600.Pos[0], want)
	}

	// 1024m room: spawn is parameterized and movement clamps at +/-512m.
	w1024 := syntheticWorld(t, 1024, 2, nil, []mapbake.StaticBox{
		testBox("far-box", mapbake.Vec3{500, 0, -5}, mapbake.Vec3{502, 3, 5}),
	}, []mapbake.SpawnZone{
		{ID: "blue", Team: "blue", Points: []mapbake.Vec3{{490, 0, 0}}},
		{ID: "red", Team: "red", Points: []mapbake.Vec3{{-490, 0, 0}}},
	})
	r := newTestRoom(t, w1024, 5, nil)
	id, err := r.Join()
	if err != nil {
		t.Fatalf("Join: %v", err)
	}
	spawn, _ := r.Position(id)
	if spawn[0] < 480 || spawn[0] > 500 {
		t.Fatalf("1024m spawn = %v, want near x=490", spawn)
	}
	for i := 0; i < 600; i++ {
		if err := r.SubmitInput(id, protocol.ClientInput{
			Seq: uint32(i + 1), ClientTick: uint32(i + 1), MoveX: 1, Yaw: 0, Buttons: protocol.ButtonSprint,
		}); err != nil {
			t.Fatalf("SubmitInput: %v", err)
		}
		r.Step()
	}
	pos, _ := r.Position(id)
	if pos[0] > 500 {
		t.Fatalf("1024m player tunneled through far-box at x=500: %v", pos)
	}
	if pos[0] < 495 {
		t.Fatalf("1024m player did not move with large map: %v", pos)
	}
	// Clear line along +x: spawn near 500, use MoveX=1 with yaw=0.
	wOpen := syntheticWorld(t, 1024, 2, nil, nil, []mapbake.SpawnZone{
		{ID: "blue", Team: "blue", Points: []mapbake.Vec3{{500, 0, 0}}},
		{ID: "red", Team: "red", Points: []mapbake.Vec3{{-500, 0, 0}}},
	})
	r3 := newTestRoom(t, wOpen, 5, nil)
	id3, _ := r3.Join()
	for i := 0; i < 600; i++ {
		if err := r3.SubmitInput(id3, protocol.ClientInput{
			Seq: uint32(i + 1), ClientTick: uint32(i + 1), MoveX: 1, Yaw: 0, Buttons: protocol.ButtonSprint,
		}); err != nil {
			t.Fatalf("SubmitInput: %v", err)
		}
		r3.Step()
	}
	end, _ := r3.Position(id3)
	wantMax := 512 - cfg.Radius
	if math.Abs(end[0]-wantMax) > 0.6 {
		t.Fatalf("1024m boundary clamp x = %v, want ~%v", end[0], wantMax)
	}
}

func TestInputValidationRejectsInvalidCheatingAndRateLimit(t *testing.T) {
	world := syntheticWorld(t, 100, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 1, nil)
	id, _ := r.Join()

	if err := r.SubmitInput(999, protocol.ClientInput{Seq: 1, ClientTick: 1}); !errors.Is(err, ErrUnknownPlayer) {
		t.Fatalf("unknown player error = %v", err)
	}
	bad := []protocol.ClientInput{
		{Seq: 0, ClientTick: 1},
		{Seq: 1, ClientTick: 1, MoveX: 2},
		{Seq: 1, ClientTick: 1, MoveZ: -1.5},
		{Seq: 1, ClientTick: 1, MoveX: math.NaN()},
		{Seq: 1, ClientTick: 1, Yaw: math.Inf(1)},
		{Seq: 1, ClientTick: 1, Pitch: 2.0},
		{Seq: 1, ClientTick: 1, Buttons: 0x8000},
	}
	for i, in := range bad {
		if err := r.SubmitInput(id, in); !errors.Is(err, ErrInvalidInput) {
			t.Fatalf("bad input %d: err=%v, want ErrInvalidInput", i, err)
		}
	}
	// Rejected inputs never modified authoritative state.
	r.Step()
	valid := protocol.ClientInput{Seq: 1, ClientTick: 1, MoveZ: -1}
	if err := r.SubmitInput(id, valid); err != nil {
		t.Fatalf("valid input rejected: %v", err)
	}
	if err := r.SubmitInput(id, valid); !errors.Is(err, ErrStaleInput) {
		t.Fatalf("duplicate seq error = %v, want ErrStaleInput", err)
	}
	if err := r.SubmitInput(id, protocol.ClientInput{Seq: 2, ClientTick: 1, MoveZ: 1}); err != nil {
		t.Fatalf("next seq rejected: %v", err)
	}
	// Client tick jump too far ahead is rejected.
	if err := r.SubmitInput(id, protocol.ClientInput{Seq: 3, ClientTick: 999999, MoveZ: -1}); !errors.Is(err, ErrInvalidInput) {
		t.Fatalf("client tick jump error = %v, want ErrInvalidInput", err)
	}

	// Flooding inputs in a single tick hits the deterministic room rate limit.
	r2 := newTestRoom(t, world, 1, nil)
	id2, _ := r2.Join()
	limited := false
	for seq := uint32(1); seq <= 400; seq++ {
		err := r2.SubmitInput(id2, protocol.ClientInput{Seq: seq, ClientTick: seq, MoveZ: -1})
		if errors.Is(err, ErrInputRateLimited) {
			limited = true
			break
		}
		if err != nil {
			t.Fatalf("seq %d unexpected error: %v", seq, err)
		}
	}
	if !limited {
		t.Fatal("expected input flood to be rate limited")
	}
	if r2.Stats().Rejected == 0 {
		t.Fatal("rejected counter did not increase")
	}
}

func TestOutboundAuthorityStateAndSnapshot(t *testing.T) {
	world := syntheticWorld(t, 100, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 1, nil)
	id1, _ := r.Join()
	id2, _ := r.Join()

	var authFrames []protocol.AuthorityState
	var snapshotFrames []protocol.Snapshot
	for i := 1; i <= 6; i++ {
		if err := r.SubmitInput(id1, protocol.ClientInput{Seq: uint32(i), ClientTick: uint32(i), MoveZ: -1, Yaw: 0}); err != nil {
			t.Fatalf("SubmitInput: %v", err)
		}
		if err := r.SubmitInput(id2, protocol.ClientInput{Seq: uint32(i), ClientTick: uint32(i), MoveX: 1, Yaw: 0}); err != nil {
			t.Fatalf("SubmitInput: %v", err)
		}
		frames := r.Step()
		for _, f := range frames {
			switch protocol.MessageTypeOf(f.Data) {
			case protocol.MessageAuthorityState:
				st, err := protocol.DecodeAuthorityState(f.Data)
				if err != nil {
					t.Fatalf("decode authority state: %v", err)
				}
				if f.PlayerID != st.PlayerID {
					t.Fatalf("outbound player %d != frame player %d", f.PlayerID, st.PlayerID)
				}
				if st.LastProcessedSeq != uint32(r.Tick()) {
					t.Fatalf("tick %d lastProcessedSeq = %d, want %d", r.Tick(), st.LastProcessedSeq, r.Tick())
				}
				if f.Reliable {
					t.Fatal("authority state should use datagram channel")
				}
				authFrames = append(authFrames, st)
			case protocol.MessageSnapshot:
				if !f.Reliable {
					t.Fatal("snapshot keyframe should use reliable channel")
				}
				snap, err := protocol.DecodeSnapshot(f.Data, nil)
				if err != nil {
					t.Fatalf("decode snapshot: %v", err)
				}
				snapshotFrames = append(snapshotFrames, snap)
			}
		}
	}
	if len(authFrames) != 4 { // ticks 3 and 6 x 2 players
		t.Fatalf("authority frames = %d, want 4", len(authFrames))
	}
	// Both players are within the near tier, so AOI snapshots arrive at
	// 20Hz (ticks 3 and 6) for each player.
	if len(snapshotFrames) != 4 { // ticks 3 and 6 x 2 players
		t.Fatalf("snapshot frames = %d, want 4", len(snapshotFrames))
	}
	if len(snapshotFrames[0].Entities) != 2 || snapshotFrames[0].Entities[0].ID != id1 || snapshotFrames[0].Entities[1].ID != id2 {
		t.Fatalf("snapshot entities = %+v", snapshotFrames[0].Entities)
	}
	auth1, ok := r.AuthorityState(id1)
	if !ok || auth1.LastProcessedSeq != 6 || auth1.PlayerID != id1 {
		t.Fatalf("AuthorityState(id1) = %+v ok=%v", auth1, ok)
	}
}

func TestHeadlessMultiPlayerScriptedSimulation(t *testing.T) {
	world := syntheticWorld(t, 200, 2, nil, []mapbake.StaticBox{
		testBox("cover", mapbake.Vec3{-5, 0, -20}, mapbake.Vec3{5, 2, -11}),
	}, flatSpawns())

	run := func() (string, []mapbake.Vec3) {
		r := newTestRoom(t, world, 99, nil)
		ids := make([]uint32, 8)
		start := make([]mapbake.Vec3, 8)
		for i := range ids {
			id, err := r.Join()
			if err != nil {
				t.Fatalf("Join: %v", err)
			}
			ids[i] = id
			start[i], _ = r.Position(id)
		}
		for tick := 1; tick <= 600; tick++ {
			for i, id := range ids {
				in := protocol.ClientInput{
					Seq:        uint32(tick),
					ClientTick: uint32(tick),
					MoveZ:      -1,
					Yaw:        0,
				}
				if i%2 == 1 {
					in.Buttons |= protocol.ButtonSprint
				}
				if tick%180 == 30+i {
					in.Buttons |= protocol.ButtonJump
				}
				if tick > 300 {
					in.Yaw = 0.6 + float64(i)*0.1
				}
				if err := r.SubmitInput(id, in); err != nil {
					t.Fatalf("tick %d player %d SubmitInput: %v", tick, id, err)
				}
			}
			r.Step()
		}
		positions := make([]mapbake.Vec3, len(ids))
		for i, id := range ids {
			pos, _ := r.Position(id)
			if pos == start[i] {
				t.Fatalf("player %d did not move in headless simulation", id)
			}
			positions[i] = pos
		}
		return r.Digest(), positions
	}

	d1, p1 := run()
	d2, p2 := run()
	if d1 != d2 {
		t.Fatalf("headless simulation not deterministic: %s vs %s", d1, d2)
	}
	for i := range p1 {
		if p1[i] != p2[i] {
			t.Fatalf("player %d position mismatch: %v vs %v", i, p1[i], p2[i])
		}
	}
}
