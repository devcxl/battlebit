package room

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func destructionWallBox(instance, part, material string, min, max mapbake.Vec3, hp int, destructible, critical bool) mapbake.StaticBox {
	return mapbake.StaticBox{
		ID: instance + "/" + part, InstanceID: instance, PrefabID: "test", PartID: part,
		Min: min, Max: max, Destructible: destructible, HP: hp, Material: material,
		PartType: "wall", Weight: 1, DamageMultiplier: 1, Critical: critical,
	}
}

func destructionHouseBoxes() []mapbake.StaticBox {
	return []mapbake.StaticBox{
		destructionWallBox("house", "w1", "concrete", mapbake.Vec3{-5, 0, -4}, mapbake.Vec3{5, 5, -3.6}, 100, true, false),
		destructionWallBox("house", "w2", "concrete", mapbake.Vec3{-5, 0, 3.6}, mapbake.Vec3{-2, 5, 4}, 100, true, false),
		destructionWallBox("house", "w3", "concrete", mapbake.Vec3{2, 0, 3.6}, mapbake.Vec3{5, 5, 4}, 100, true, false),
		destructionWallBox("house", "w4", "concrete", mapbake.Vec3{4.6, 0, -4}, mapbake.Vec3{5, 5, 4}, 100, true, false),
		destructionWallBox("house", "w5", "concrete", mapbake.Vec3{-5, 0, -4}, mapbake.Vec3{-4.6, 5, 4}, 100, true, true),
		destructionWallBox("house", "roof", "wood", mapbake.Vec3{-5.4, 5, -4.4}, mapbake.Vec3{5.4, 5.4, 4.4}, 0, false, false),
	}
}

func collectDestructionStates(frames []Outbound) map[uint32][]protocol.DestructionState {
	out := make(map[uint32][]protocol.DestructionState)
	for _, f := range frames {
		if protocol.MessageTypeOf(f.Data) != protocol.MessageDestructionState {
			continue
		}
		st, err := protocol.DecodeDestructionState(f.Data)
		if err != nil {
			continue
		}
		out[f.PlayerID] = append(out[f.PlayerID], st)
	}
	return out
}

func decodeDestructionStateFrames(t *testing.T, frames []Outbound, playerID uint32) ([]protocol.DestructionState, bool) {
	t.Helper()
	var out []protocol.DestructionState
	allReliable := true
	for _, f := range frames {
		if protocol.MessageTypeOf(f.Data) != protocol.MessageDestructionState {
			continue
		}
		if f.PlayerID != playerID {
			continue
		}
		if !f.Reliable {
			allReliable = false
		}
		st, err := protocol.DecodeDestructionState(f.Data)
		if err != nil {
			t.Fatalf("decode destruction state: %v", err)
		}
		out = append(out, st)
	}
	return out, allReliable
}

func statesEqualExceptTick(a, b protocol.DestructionState) bool {
	if len(a.PartStates) != len(b.PartStates) || len(a.PartHP) != len(b.PartHP) || len(a.Rubble) != len(b.Rubble) {
		return false
	}
	for i := range a.PartStates {
		if a.PartStates[i] != b.PartStates[i] || a.PartHP[i] != b.PartHP[i] {
			return false
		}
	}
	for i := range a.Rubble {
		if a.Rubble[i] != b.Rubble[i] {
			return false
		}
	}
	return true
}

func findPartIndex(parts []destruction.Part, id string) int {
	for i, p := range parts {
		if p.ID == id {
			return i
		}
	}
	return -1
}

func TestRoomProjectileDamagesPartAndUpdatesCollision(t *testing.T) {
	reg := zeroSpreadConfig(t, nil)
	wall := destructionWallBox("wall-1", "body", "concrete", mapbake.Vec3{-2, 0, -6}, mapbake.Vec3{2, 3, -5}, 50, true, false)
	r := newCombatRoom(t, reg, []mapbake.StaticBox{wall}, nil)
	shooter, err := r.Join()
	if err != nil {
		t.Fatalf("join: %v", err)
	}
	if !r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, 0}, 0, 0) {
		t.Fatal("teleport failed")
	}
	submit(t, r, shooter, protocol.ClientInput{Seq: 1, ClientTick: 1, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire})
	frames := r.Step()
	events := decodeEvents(t, frames)
	var damaged *protocol.Event
	for i := range events {
		if events[i].Kind == protocol.EventPartDamaged {
			damaged = &events[i]
		}
	}
	if damaged == nil {
		t.Fatalf("first shot should emit PartDamaged, events = %+v", events)
	}
	if damaged.Text != "wall-1/body" || damaged.Param1 != 0 || damaged.Value != 34 {
		t.Fatalf("damaged event = %+v, want wall-1/body damage 34", damaged)
	}
	if p, ok := r.destruction.Part("wall-1/body"); !ok || p.HP != 16 || p.State != destruction.PartDamaged {
		t.Fatalf("part after first shot = %+v ok=%v, want hp16 damaged", p, ok)
	}
	if _, ok := r.world.Box("wall-1/body"); !ok {
		t.Fatal("wall box removed too early")
	}

	// Release trigger and wait out fire cooldown.
	for i := 0; i < 7; i++ {
		r.Step()
	}
	submit(t, r, shooter, protocol.ClientInput{Seq: 2, ClientTick: 2, Yaw: 0, Pitch: 0, Buttons: protocol.ButtonFire})
	frames = r.Step()
	events = decodeEvents(t, frames)
	foundDestroyed := false
	for _, ev := range events {
		if ev.Kind == protocol.EventPartDestroyed && ev.Text == "wall-1/body" {
			foundDestroyed = true
		}
		if ev.Kind == protocol.EventStructureCollapsed {
			t.Fatalf("single-part wall must not collapse: %+v", ev)
		}
	}
	if !foundDestroyed {
		t.Fatalf("second shot should destroy part, events = %+v", events)
	}
	if _, ok := r.world.Box("wall-1/body"); ok {
		t.Fatal("destroyed wall box still in collision world")
	}
	// Ray now passes through the former wall location.
	if hit, ok := r.world.Raycast(mapbake.Vec3{0, 1.4, 0}, mapbake.Vec3{0, 0, -1}, 20); ok && hit.Kind == "box" && hit.BoxID == "wall-1/body" {
		t.Fatalf("ray still hits destroyed wall: %+v", hit)
	}
	// Movement passes through the destroyed wall footprint (wall previously at z -6..-5).
	if !r.TeleportPlayer(shooter, mapbake.Vec3{0, 0, -4}, 0, 0) {
		t.Fatal("teleport for movement failed")
	}
	seq := uint32(3)
	for i := 0; i < 45; i++ {
		submit(t, r, shooter, protocol.ClientInput{Seq: seq, ClientTick: seq, Yaw: 0, MoveZ: -1})
		seq++
		r.Step()
	}
	pos, _ := r.Position(shooter)
	if pos[2] > -6.5 {
		t.Fatalf("player did not walk through destroyed wall: pos=%v", pos)
	}

	// Before destruction the wall blocks rays and movement.
	r2 := newCombatRoom(t, reg, []mapbake.StaticBox{wall}, nil)
	id2, _ := r2.Join()
	r2.TeleportPlayer(id2, mapbake.Vec3{0, 0, 0}, 0, 0)
	if hit, ok := r2.world.Raycast(mapbake.Vec3{0, 1.4, 0}, mapbake.Vec3{0, 0, -1}, 20); !ok || hit.BoxID != "wall-1/body" {
		t.Fatalf("pre-destruction ray = %+v ok=%v, want wall hit", hit, ok)
	}
	if _, ok := r2.destruction.Part("wall-1/body"); !ok {
		t.Fatal("fresh room missing wall part")
	}
}

func TestRoomDestructionKeyframeEventSyncAndNewJoinRecovery(t *testing.T) {
	world := syntheticWorld(t, 200, 2, nil, destructionHouseBoxes(), flatSpawns())
	r := newTestRoom(t, world, 11, nil)
	playerA, err := r.Join()
	if err != nil {
		t.Fatalf("join A: %v", err)
	}
	frames := r.Step() // tick 1: initial keyframe
	statesA, reliable := decodeDestructionStateFrames(t, frames, playerA)
	if !reliable || len(statesA) != 1 {
		t.Fatalf("A initial destruction keyframes = %d reliable=%v, want 1 reliable", len(statesA), reliable)
	}
	initial := statesA[0]
	if len(initial.PartStates) != 6 || len(initial.PartHP) != 6 {
		t.Fatalf("initial state parts = %d/%d, want 6", len(initial.PartStates), len(initial.PartHP))
	}
	for i := range initial.PartStates {
		if initial.PartStates[i] != uint8(destruction.PartIntact) {
			t.Fatalf("initial part %d state = %d, want intact", i, initial.PartStates[i])
		}
	}
	subsBefore := r.AOISubscriptions(playerA)
	nearBefore := r.AOINear(playerA)

	// Damage/destroy parts without triggering collapse (2/5 = 40% < 60%).
	destroyed := r.ApplyDamageToPart("house/w1", 1000, destruction.DamageProjectile, 99)
	damaged := r.ApplyDamageToPart("house/w2", 10, destruction.DamageProjectile, 99)
	if len(destroyed) != 1 || destroyed[0].Kind != protocol.EventPartDestroyed || destroyed[0].Text != "house/w1" {
		t.Fatalf("destroy events = %+v", destroyed)
	}
	if len(damaged) != 1 || damaged[0].Kind != protocol.EventPartDamaged || damaged[0].Text != "house/w2" || damaged[0].Param2 != 90 {
		t.Fatalf("damage events = %+v", damaged)
	}
	frames = r.Step() // tick 2: flush incremental events
	events := decodeEvents(t, frames)
	gotDestroyed := false
	gotDamaged := false
	for _, f := range frames {
		if protocol.MessageTypeOf(f.Data) == protocol.MessageEvent && f.PlayerID == playerA && !f.Reliable {
			t.Fatal("destruction events must use reliable channel")
		}
	}
	for _, ev := range events {
		switch ev.Kind {
		case protocol.EventPartDestroyed:
			if ev.Text == "house/w1" && ev.Tick == 1 {
				gotDestroyed = true
			}
		case protocol.EventPartDamaged:
			if ev.Text == "house/w2" && ev.Tick == 1 && ev.Param2 == 90 {
				gotDamaged = true
			}
		case protocol.EventStructureCollapsed:
			t.Fatalf("unexpected collapse at 40 percent: %+v", ev)
		}
	}
	if !gotDestroyed || !gotDamaged {
		t.Fatalf("missing incremental destruction events: %+v", events)
	}
	if gotStates, _ := decodeDestructionStateFrames(t, frames, playerA); len(gotStates) != 0 {
		t.Fatalf("unexpected keyframe for A on incremental tick: %+v", gotStates)
	}
	if subsAfter := r.AOISubscriptions(playerA); len(subsAfter) != len(subsBefore) {
		t.Fatalf("AOI subscriptions changed due to destruction: %v -> %v", subsBefore, subsAfter)
	}
	if r.AOINear(playerA) != nearBefore {
		t.Fatal("AOI near tier changed due to destruction")
	}

	// New client B joins mid-match: must receive full destruction keyframe equal
	// to authoritative state (including damaged HP, destroyed parts).
	playerB, err := r.Join()
	if err != nil {
		t.Fatalf("join B: %v", err)
	}
	frames = r.Step() // tick 3
	statesB, reliableB := decodeDestructionStateFrames(t, frames, playerB)
	if !reliableB || len(statesB) != 1 {
		t.Fatalf("B keyframes = %d reliable=%v, want 1 reliable", len(statesB), reliableB)
	}
	authAfterB := r.DestructionState()
	if !statesEqualExceptTick(statesB[0], authAfterB) {
		t.Fatalf("B keyframe = %+v, want authoritative %+v", statesB[0], authAfterB)
	}
	parts := r.destruction.Parts()
	idxW1 := findPartIndex(parts, "house/w1")
	idxW2 := findPartIndex(parts, "house/w2")
	idxW3 := findPartIndex(parts, "house/w3")
	if idxW1 < 0 || idxW2 < 0 || idxW3 < 0 {
		t.Fatal("missing house parts")
	}
	if statesB[0].PartStates[idxW1] != uint8(destruction.PartDestroyed) || statesB[0].PartHP[idxW1] != 0 {
		t.Fatalf("B w1 = (%d,%d), want destroyed hp0", statesB[0].PartStates[idxW1], statesB[0].PartHP[idxW1])
	}
	if statesB[0].PartStates[idxW2] != uint8(destruction.PartDamaged) || statesB[0].PartHP[idxW2] != 90 {
		t.Fatalf("B w2 = (%d,%d), want damaged hp90", statesB[0].PartStates[idxW2], statesB[0].PartHP[idxW2])
	}
	if statesB[0].PartStates[idxW3] != uint8(destruction.PartIntact) || statesB[0].PartHP[idxW3] != 100 {
		t.Fatalf("B w3 = (%d,%d), want intact hp100", statesB[0].PartStates[idxW3], statesB[0].PartHP[idxW3])
	}

	// A requests a snapshot keyframe; it also receives the full destruction
	// keyframe, and both clients converge on identical state.
	r.AckSnapshot(playerA, 0, true)
	frames = r.Step() // tick 4
	statesA2, reliableA2 := decodeDestructionStateFrames(t, frames, playerA)
	if !reliableA2 || len(statesA2) != 1 {
		t.Fatalf("A requested keyframes = %d reliable=%v, want 1", len(statesA2), reliableA2)
	}
	if !statesEqualExceptTick(statesA2[0], statesB[0]) {
		t.Fatalf("A recovered state %+v != B keyframe %+v", statesA2[0], statesB[0])
	}
	if statesEqualExceptTick(statesA2[0], initial) {
		t.Fatal("keyframe did not reflect destruction")
	}
}

func TestRoomCollapseSyncRubbleKeyframeAndCollision(t *testing.T) {
	world := syntheticWorld(t, 200, 2, nil, destructionHouseBoxes(), flatSpawns())
	r := newTestRoom(t, world, 12, nil)
	playerA, _ := r.Join()
	r.Step() // tick1 initial keyframe
	subsBefore := r.AOISubscriptions(playerA)
	nearBefore := r.AOINear(playerA)

	for _, id := range []string{"house/w1", "house/w2", "house/w3"} {
		r.ApplyDamageToPart(id, 1000, destruction.DamageProjectile, 77)
	}
	frames := r.Step() // tick2: events + forced keyframe on collapse
	statesA, reliable := decodeDestructionStateFrames(t, frames, playerA)
	if !reliable || len(statesA) != 1 {
		t.Fatalf("collapse keyframes for A = %d reliable=%v, want 1 forced keyframe", len(statesA), reliable)
	}
	if len(statesA[0].Rubble) != 1 {
		t.Fatalf("collapse keyframe rubble boxes = %d, want 1", len(statesA[0].Rubble))
	}
	rb := statesA[0].Rubble[0]
	if rb.ID != "rubble/house/0" || rb.InstanceID != "house" {
		t.Fatalf("rubble box = %+v", rb)
	}
	if math.Abs((rb.MaxY-rb.MinY)-1.6) > 1e-9 {
		t.Fatalf("rubble height = %v, want 1.6 (5.4m*0.3=1.62 clamped to max 1.6)", rb.MaxY-rb.MinY)
	}
	events := decodeEvents(t, frames)
	foundCollapse := false
	for _, ev := range events {
		if ev.Kind == protocol.EventStructureCollapsed {
			if ev.Text != "house" || ev.Param1 != uint32(destruction.CollapseReasonThreshold) || ev.Param2 != 1 || math.Abs(ev.Value-0.6) > 1e-9 {
				t.Fatalf("collapse event = %+v", ev)
			}
			foundCollapse = true
		}
	}
	if !foundCollapse {
		t.Fatalf("missing collapse event in %+v", events)
	}
	// Collapsed instance boxes removed; rubble box blocks rays and movement.
	if _, ok := world.Box("house/w1"); ok {
		t.Fatal("destroyed wall still in collision world")
	}
	if _, ok := world.Box("house/w4"); ok {
		t.Fatal("remaining wall not removed on collapse")
	}
	if _, ok := world.Box("rubble/house/0"); !ok {
		t.Fatal("rubble box missing from collision world")
	}
	hit, ok := world.Raycast(mapbake.Vec3{0, 1.0, 8}, mapbake.Vec3{0, 0, -1}, 20)
	if !ok || hit.Kind != "box" || hit.BoxID != "rubble/house/0" {
		t.Fatalf("ray into rubble = %+v ok=%v, want rubble hit", hit, ok)
	}
	mv := world.MoveBox(mapbake.Vec3{0, 0, 6}, 0.35, 1.7, mapbake.Vec3{0, 0, -3}, 0.4)
	if !mv.HitZ {
		t.Fatalf("movement through rubble = %+v, want blocked", mv)
	}
	if len(r.AOISubscriptions(playerA)) != len(subsBefore) || r.AOINear(playerA) != nearBefore {
		t.Fatal("AOI changed unexpectedly on collapse")
	}

	// New join receives identical full state with rubble boxes.
	playerB, _ := r.Join()
	frames = r.Step() // tick3
	statesB, _ := decodeDestructionStateFrames(t, frames, playerB)
	if len(statesB) != 1 {
		t.Fatalf("B collapse keyframes = %d, want 1", len(statesB))
	}
	if !statesEqualExceptTick(statesB[0], statesA[0]) {
		t.Fatalf("B collapse state %+v != A %+v", statesB[0], statesA[0])
	}
}

func TestRoomApplyExplosionLOSPlayerAndPart(t *testing.T) {
	cfgBuilder := func(withWall bool) (*Room, uint32) {
		boxes := []mapbake.StaticBox{
			destructionWallBox("target", "body", "concrete", mapbake.Vec3{4, 0, 3}, mapbake.Vec3{5, 2, 4}, 300, true, false),
		}
		if withWall {
			boxes = append([]mapbake.StaticBox{
				destructionWallBox("shield", "body", "concrete", mapbake.Vec3{1, 0, -3}, mapbake.Vec3{2, 4, 3}, 0, false, false),
			}, boxes...)
		}
		world := syntheticWorld(t, 200, 2, nil, boxes, flatSpawns())
		r := newTestRoom(t, world, 3, nil)
		id, _ := r.Join()
		r.TeleportPlayer(id, mapbake.Vec3{5, 0, 0}, 0, 0)
		return r, id
	}
	open, openID := cfgBuilder(false)
	events := open.ApplyExplosion(mapbake.Vec3{0, 1, 0}, destruction.ExplosionParams{Radius: 8, Damage: 100}, 5)
	if len(events) == 0 {
		t.Fatal("open explosion emitted no events")
	}
	var openDamage float64
	for _, ev := range events {
		if ev.Kind == protocol.EventCombatDamage && ev.TargetID == openID {
			openDamage = ev.Value
			if ev.Param2&2 == 0 {
				t.Fatalf("explosion player damage missing flag: %+v", ev)
			}
		}
	}
	if openDamage < 40 || openDamage > 50 {
		t.Fatalf("open explosion player damage = %v, want ~45", openDamage)
	}
	if p, _ := open.destruction.Part("target/body"); p.HP >= 300 || p.HP <= 0 {
		t.Fatalf("open explosion target hp = %d, want damaged", p.HP)
	}
	openHP, _ := open.CombatPlayerState(openID)

	blocked, blockedID := cfgBuilder(true)
	events = blocked.ApplyExplosion(mapbake.Vec3{0, 1, 0}, destruction.ExplosionParams{Radius: 8, Damage: 100}, 5)
	var blockedDamage float64
	for _, ev := range events {
		if ev.Kind == protocol.EventCombatDamage && ev.TargetID == blockedID {
			blockedDamage = ev.Value
		}
	}
	if blockedDamage <= 0 || blockedDamage >= openDamage {
		t.Fatalf("blocked explosion player damage = %v, want positive < open %v", blockedDamage, openDamage)
	}
	blockedHP, _ := blocked.CombatPlayerState(blockedID)
	if !(blockedHP.Health > openHP.Health) {
		t.Fatalf("blocked player health %d should exceed open %d", blockedHP.Health, openHP.Health)
	}
	blockedPart, _ := blocked.destruction.Part("target/body")
	openPart, _ := open.destruction.Part("target/body")
	if blockedPart.HP <= openPart.HP {
		t.Fatalf("blocked part hp %d should exceed open %d", blockedPart.HP, openPart.HP)
	}
}

func TestRoomDestructionDeterministicReplayAndDigest(t *testing.T) {
	type hit struct {
		tick uint32
		part string
		raw  float64
	}
	plan := []hit{
		{2, "house/w1", 1000},
		{5, "house/w2", 1000},
		{9, "house/w3", 1000},
	}
	run := func(plan []hit) (digest, destDigest string, boxIDs []string, finalState protocol.DestructionState) {
		world := syntheticWorld(t, 200, 2, nil, destructionHouseBoxes(), flatSpawns())
		r := newTestRoom(t, world, 77, nil)
		id, _ := r.Join()
		r.TeleportPlayer(id, mapbake.Vec3{0, 0, 8}, 0, 0)
		for tick := uint32(1); tick <= 12; tick++ {
			_ = r.SubmitInput(id, protocol.ClientInput{Seq: tick, ClientTick: tick, Yaw: 0, MoveZ: -1})
			for _, h := range plan {
				if h.tick == tick {
					r.ApplyDamageToPart(h.part, h.raw, destruction.DamageProjectile, 1)
				}
			}
			r.Step()
		}
		boxes := world.Boxes()
		ids := make([]string, 0, len(boxes))
		for _, b := range boxes {
			ids = append(ids, b.ID)
		}
		return r.Digest(), r.DestructionDigest(), ids, r.DestructionState()
	}
	d1, dd1, boxes1, st1 := run(plan)
	d2, dd2, boxes2, st2 := run(plan)
	if d1 != d2 || dd1 != dd2 {
		t.Fatalf("deterministic replay mismatch: room %s/%s dest %s/%s", d1, d2, dd1, dd2)
	}
	if len(boxes1) != len(boxes2) {
		t.Fatalf("world boxes differ: %v vs %v", boxes1, boxes2)
	}
	for i := range boxes1 {
		if boxes1[i] != boxes2[i] {
			t.Fatalf("world boxes differ at %d: %s vs %s", i, boxes1[i], boxes2[i])
		}
	}
	if !statesEqualExceptTick(st1, st2) {
		t.Fatalf("destruction state differs between replays")
	}
	// The plan collapses the house and adds rubble.
	if len(st1.Rubble) == 0 {
		t.Fatal("expected collapse rubble in replay state")
	}

	// Different destruction history produces different room digest (Digest
	// includes destruction state) and different destruction digest.
	d3, dd3, _, _ := run([]hit{{2, "house/w1", 1000}})
	if d3 == d1 || dd3 == dd1 {
		t.Fatalf("different damage history produced identical digest: room %s dest %s", d3, dd3)
	}
}

func TestRoomDestructionResetAndNewRoomFresh(t *testing.T) {
	world := syntheticWorld(t, 200, 2, nil, destructionHouseBoxes(), flatSpawns())
	r := newTestRoom(t, world, 21, nil)
	id, _ := r.Join()
	r.TeleportPlayer(id, mapbake.Vec3{0, 0, 8}, 0, 0)
	r.Step()
	initialDestDigest := r.DestructionDigest()
	r.ApplyDamageToPart("house/w1", 1000, destruction.DamageProjectile, 1)
	r.ApplyDamageToPart("house/w2", 1000, destruction.DamageProjectile, 1)
	r.ApplyDamageToPart("house/w3", 1000, destruction.DamageProjectile, 1)
	r.Step()
	if !r.destruction.IsCollapsed("house") {
		t.Fatal("expected collapsed house before reset")
	}
	if _, ok := r.world.Box("rubble/house/0"); !ok {
		t.Fatal("expected rubble box before reset")
	}
	if r.DestructionDigest() == initialDestDigest {
		t.Fatal("destruction digest unchanged after collapse")
	}
	r.ResetDestruction()
	if r.DestructionDigest() != initialDestDigest {
		t.Fatalf("destruction digest after reset = %s, want initial %s", r.DestructionDigest(), initialDestDigest)
	}
	if r.destruction.IsCollapsed("house") || len(r.destruction.RubbleBoxes()) != 0 {
		t.Fatal("reset did not clear collapse state")
	}
	for _, p := range r.destruction.Parts() {
		if p.State != destruction.PartIntact || p.HP != p.MaxHP {
			t.Fatalf("part after reset = %+v", p)
		}
	}
	if _, ok := r.world.Box("house/w1"); !ok {
		t.Fatal("world boxes not restored by reset")
	}
	if _, ok := r.world.Box("rubble/house/0"); ok {
		t.Fatal("rubble box still present after reset")
	}

	// A brand new room (new match / empty-room reclaim) starts fresh with
	// intact destruction state even when built from the same baked map file.
	mapPath := FindMapPath("training-400m")
	if mapPath == "" {
		t.Fatal("training-400m map path not found")
	}
	newMapRoom := func() *Room {
		rm, err := New(Config{Name: "reset-test", Seed: 5, MapPath: mapPath})
		if err != nil {
			t.Fatalf("New from map: %v", err)
		}
		return rm
	}
	r1 := newMapRoom()
	if _, ok := r1.world.Box("crate-1/body"); !ok {
		t.Fatal("crate-1 missing in baked map")
	}
	r1.ApplyDamageToPart("crate-1/body", 1000, destruction.DamageProjectile, 1)
	if _, ok := r1.world.Box("crate-1/body"); ok {
		t.Fatal("crate-1 should be destroyed in room 1")
	}
	r2 := newMapRoom()
	if _, ok := r2.world.Box("crate-1/body"); !ok {
		t.Fatal("new room must start with intact crate-1")
	}
	var crateState uint8 = 255
	var crateHP uint32
	parts := r2.destruction.Parts()
	idx := findPartIndex(parts, "crate-1/body")
	if idx < 0 {
		t.Fatal("crate-1 part missing in fresh room")
	}
	st := r2.DestructionState()
	crateState = st.PartStates[idx]
	crateHP = st.PartHP[idx]
	if crateState != uint8(destruction.PartIntact) || crateHP != 150 {
		t.Fatalf("fresh room crate state = (%d,%d), want intact 150", crateState, crateHP)
	}
	// Baked collision metadata carries the T21 destruction fields.
	crateBox, _ := r2.world.Box("crate-1/body")
	if crateBox.PartType != "crate" || crateBox.Weight <= 0 || crateBox.DebrisCount != 8 || crateBox.DebrisShape != "box" {
		t.Fatalf("baked crate metadata = %+v", crateBox)
	}
}
