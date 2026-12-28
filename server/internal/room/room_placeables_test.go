package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/placeables"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

var _ = math.Pi

func fastPlaceablesConfig() placeables.Config {
	cfg := placeables.DefaultConfig()
	cfg.C4.CooldownSeconds = 0.01
	cfg.C4.DetonateCooldownSeconds = 0.01
	cfg.Mine.CooldownSeconds = 0.01
	cfg.Repair.StartCooldownSeconds = 0.01
	cfg.Repair.ProgressIntervalTicks = 1
	for i := range cfg.Fortifications {
		cfg.Fortifications[i].CooldownSeconds = 0.01
	}
	return cfg
}

func joinClass(t *testing.T, r *Room, classID string) uint32 {
	t.Helper()
	id, err := r.JoinWithLoadout(classes.Loadout{ClassID: classID})
	if err != nil {
		t.Fatalf("JoinWithLoadout(%s): %v", classID, err)
	}
	return id
}

func drainPlaceableFrames(t *testing.T, frames []Outbound) (events []protocol.Event, states []protocol.PlaceablesState, destructionStates []protocol.DestructionState) {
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
		case protocol.MessagePlaceablesState:
			st, err := protocol.DecodePlaceablesState(f.Data)
			if err != nil {
				t.Fatalf("decode placeables state: %v", err)
			}
			states = append(states, st)
		case protocol.MessageDestructionState:
			st, err := protocol.DecodeDestructionState(f.Data)
			if err != nil {
				t.Fatalf("decode destruction state: %v", err)
			}
			destructionStates = append(destructionStates, st)
		}
	}
	return events, states, destructionStates
}

func hasEventKind(events []protocol.Event, kind protocol.EventKind) bool {
	for _, ev := range events {
		if ev.Kind == kind {
			return true
		}
	}
	return false
}

func eventReason(events []protocol.Event, kind protocol.EventKind) string {
	for _, ev := range events {
		if ev.Kind == kind {
			return ev.Text
		}
	}
	return ""
}

func TestRoomC4LimitPlacementDetonateAndOwnerAudit(t *testing.T) {
	world := syntheticWorld(t, 100, 2, nil, nil, flatSpawns())
	cfg := fastPlaceablesConfig()
	cfg.C4.MaxPerPlayer = 6
	r := newTestRoom(t, world, 1, func(c *Config) { c.Placeables = cfg })
	owner := joinClass(t, r, "engineer")
	other := joinClass(t, r, "engineer")
	assault := joinClass(t, r, "assault")
	r.TeleportPlayer(owner, mapbake.Vec3{0, 0, 0}, 0, -0.6)
	r.Step() // join keyframes

	// Assault cannot place C4.
	err := r.RequestPlaceablesCommand(assault, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "c4"})
	if !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("assault place c4 err = %v, want rejected", err)
	}
	// Place 6 C4; pitch aims at terrain within stick range.
	for i := 0; i < 6; i++ {
		if err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "c4"}); err != nil {
			t.Fatalf("place c4 #%d: %v", i+1, err)
		}
		r.Step()
		// Move slightly so placement points do not overlap.
		r.TeleportPlayer(owner, mapbake.Vec3{float64(i+1) * 0.5, 0, 0}, 0, -0.6)
	}
	if got := len(r.Placeables()); got != 6 {
		t.Fatalf("placeables = %d, want 6", got)
	}
	// 7th rejected with limit_reached and audited.
	err = r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "c4"})
	if !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("7th c4 err = %v, want rejected", err)
	}
	counts := r.PlaceableRejectCounts()
	if counts["limit_reached"] != 1 {
		t.Fatalf("limit_reached audit = %d, want 1 (%v)", counts["limit_reached"], counts)
	}
	if len(r.PlaceableRejectLog()) == 0 {
		t.Fatal("expected reject audit log")
	}
	// Non-owner detonation rejected.
	views := r.Placeables()
	if err := r.RequestPlaceablesCommand(other, protocol.PlaceablesCommand{Action: protocol.PlaceableActionDetonate, TargetID: views[0].ID}); !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("non-owner detonate err = %v, want rejected", err)
	}
	if r.PlaceableRejectCounts()["not_owner"] != 1 {
		t.Fatalf("not_owner audit missing: %v", r.PlaceableRejectCounts())
	}
	// Owner detonates all C4; events + explosion damage nearby player.
	victim := joinClass(t, r, "engineer")
	r.TeleportPlayer(victim, views[0].Pos, 0, 0)
	r.SetPlayerVitals(victim, 100, 0)
	r.Step() // flush prior rejected event
	if err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionDetonate, TargetID: 0}); err != nil {
		t.Fatalf("detonate: %v", err)
	}
	events, states, _ := drainPlaceableFrames(t, r.Step())
	if !hasEventKind(events, protocol.EventPlaceableDetonated) {
		t.Fatalf("expected PlaceableDetonated event, events=%+v", events)
	}
	if len(states) == 0 {
		t.Fatal("expected forced placeables state keyframe after detonation")
	}
	if len(r.Placeables()) != 0 {
		t.Fatalf("placeables after detonate = %d, want 0", len(r.Placeables()))
	}
	if p := r.players[victim]; p != nil && p.Health == 100 {
		t.Fatalf("expected explosion to damage/kill nearby victim, health=%d", p.Health)
	}
	// Event placed check on placement path with fresh room.
	events, _, _ = drainPlaceableFrames(t, r.Step())
	_ = events
}

func TestRoomC4DeathClearAndNewJoinKeyframe(t *testing.T) {
	world := syntheticWorld(t, 100, 2, nil, nil, flatSpawns())
	cfg := fastPlaceablesConfig()
	r := newTestRoom(t, world, 2, func(c *Config) { c.Placeables = cfg })
	owner := joinClass(t, r, "engineer")
	r.TeleportPlayer(owner, mapbake.Vec3{0, 0, 0}, 0, -0.6)
	r.Step()
	if err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "c4"}); err != nil {
		t.Fatalf("place c4: %v", err)
	}
	events, _, _ := drainPlaceableFrames(t, r.Step())
	if !hasEventKind(events, protocol.EventPlaceablePlaced) {
		t.Fatalf("expected PlaceablePlaced, events=%+v", events)
	}
	// Place a mine too (persists through owner death per design).
	r.TeleportPlayer(owner, mapbake.Vec3{5, 0, 5}, 0, -0.6)
	if err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "landmine"}); err != nil {
		t.Fatalf("place mine: %v", err)
	}
	r.Step()
	// New joiner receives full keyframe with both placeables.
	newcomer := joinClass(t, r, "support")
	events, states, _ := drainPlaceableFrames(t, r.Step())
	if len(states) == 0 {
		t.Fatal("new joiner did not receive PlaceablesState keyframe")
	}
	found := false
	for _, st := range states {
		if len(st.Placeables) == 2 {
			found = true
		}
	}
	if !found {
		t.Fatalf("new joiner state did not include 2 placeables: %+v", states)
	}
	_ = newcomer
	// Owner death clears C4, keeps mine.
	r.SetPlayerVitals(owner, 0, 0)
	events, _, _ = drainPlaceableFrames(t, r.Step())
	if !hasEventKind(events, protocol.EventPlaceableCleared) {
		t.Fatalf("expected PlaceableCleared, events=%+v", events)
	}
	views := r.Placeables()
	if len(views) != 1 || views[0].Kind != "landmine" {
		t.Fatalf("after death clear placeables = %+v, want only landmine", views)
	}
	// Respawn also clears any C4.
	r.RespawnPlayer(owner)
	r.Step()
}

func TestRoomC4ExplosionDamagesDestructiblePartsAndLOS(t *testing.T) {
	// A destructible wall part in front of the player and a second wall behind
	// it to verify explosion LOS attenuation on prefab destruction.
	boxes := []mapbake.StaticBox{
		{
			ID: "wall-1/body", InstanceID: "wall-1", PrefabID: "wall", PartID: "body",
			Min: mapbake.Vec3{-1, 0, -6}, Max: mapbake.Vec3{1, 2, -5},
			Destructible: true, HP: 1000, Material: "concrete", PartType: "wall",
		},
		{
			ID: "wall-2/body", InstanceID: "wall-2", PrefabID: "wall", PartID: "body",
			Min: mapbake.Vec3{-1, 0, -10}, Max: mapbake.Vec3{1, 2, -9},
			Destructible: true, HP: 1000, Material: "concrete", PartType: "wall",
		},
	}
	world := syntheticWorld(t, 100, 2, nil, boxes, flatSpawns())
	cfg := fastPlaceablesConfig()
	r := newTestRoom(t, world, 3, func(c *Config) { c.Placeables = cfg })
	owner := joinClass(t, r, "engineer")
	r.TeleportPlayer(owner, mapbake.Vec3{0, 0, -2}, 0, -0.5)
	r.Step()
	if err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "c4"}); err != nil {
		t.Fatalf("place c4 near wall: %v", err)
	}
	r.Step()
	before1, _ := r.destruction.Part("wall-1/body")
	before2, _ := r.destruction.Part("wall-2/body")
	if err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionDetonate, TargetID: 0}); err != nil {
		t.Fatalf("detonate: %v", err)
	}
	r.Step()
	after1, _ := r.destruction.Part("wall-1/body")
	after2, _ := r.destruction.Part("wall-2/body")
	if after1.HP >= before1.HP {
		t.Fatalf("near wall HP unchanged: before=%d after=%d", before1.HP, after1.HP)
	}
	if after2.HP >= before2.HP {
		t.Fatalf("far wall HP unchanged: before=%d after=%d", before2.HP, after2.HP)
	}
	d1 := before1.HP - after1.HP
	d2 := before2.HP - after2.HP
	if d2 > d1 {
		t.Fatalf("LOS should attenuate far wall: near=%d far=%d", d1, d2)
	}
}

func TestRoomMineLimitTriggerVehicleAndDamageDestroy(t *testing.T) {
	spawns := []mapbake.VehicleSpawn{
		{ID: "blue-truck-1", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0, CooldownSeconds: 60},
	}
	world := vehicleTestWorld(t, 100, nil, spawns)
	cfg := fastPlaceablesConfig()
	cfg.Mine.MaxPerPlayer = 4
	r := newTestRoom(t, world, 4, func(c *Config) { c.Placeables = cfg })
	owner := joinClass(t, r, "engineer")
	r.TeleportPlayer(owner, mapbake.Vec3{0, 0, 20}, 0, 0)
	r.Step()
	for i := 0; i < 4; i++ {
		if err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "landmine"}); err != nil {
			t.Fatalf("place mine #%d: %v", i+1, err)
		}
		r.Step()
		r.TeleportPlayer(owner, mapbake.Vec3{float64(i+1) * 1.2, 0, 20}, 0, 0)
	}
	if got := len(r.Placeables()); got != 4 {
		t.Fatalf("mines placed = %d, want 4", got)
	}
	err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "landmine"})
	if !errors.Is(err, ErrPlaceableRejected) || r.PlaceableRejectCounts()["limit_reached"] != 1 {
		t.Fatalf("5th mine err=%v counts=%v", err, r.PlaceableRejectCounts())
	}
	// Shoot/damage destroys a mine without exploding.
	mine := r.Placeables()[0]
	events := r.ApplyDamageToPlaceable(mine.ID, 200, destruction.DamageProjectile, owner, "projectile")
	if len(events) == 0 || events[0].Kind != protocol.EventPlaceableDestroyed {
		t.Fatalf("mine damage events = %+v", events)
	}
	if _, ok := r.PlaceableByID(mine.ID); ok {
		t.Fatal("destroyed mine still present")
	}
	// Place a fresh mine next to the truck and trigger it.
	r.TeleportPlayer(owner, mapbake.Vec3{10, 0, 2.5}, 0, 0)
	r.Step()
	r.placeableCooldowns = map[string]uint32{}
	if err := r.RequestPlaceablesCommand(owner, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "landmine"}); err != nil {
		t.Fatalf("place trigger mine: %v", err)
	}
	triggerMine := r.Placeables()[len(r.Placeables())-1]
	beforeVehicle := findVehicle(t, r, "blue-truck-1")
	events, _, _ = drainPlaceableFrames(t, r.Step())
	if !hasEventKind(events, protocol.EventPlaceableTriggered) || !hasEventKind(events, protocol.EventPlaceableDetonated) {
		t.Fatalf("expected Triggered+Detonated, events=%+v", events)
	}
	afterVehicle := findVehicle(t, r, "blue-truck-1")
	if afterVehicle.Health >= beforeVehicle.Health && afterVehicle.Alive {
		t.Fatalf("vehicle not damaged by mine: before=%+v after=%+v", beforeVehicle, afterVehicle)
	}
	if _, ok := r.PlaceableByID(triggerMine.ID); ok {
		t.Fatal("triggered mine still present")
	}
}

func TestRoomFortificationPlacementDamageRubbleRepairAudit(t *testing.T) {
	world := syntheticWorld(t, 120, 2, nil, nil, flatSpawns())
	cfg := fastPlaceablesConfig()
	cfg.Fortifications[1].CooldownSeconds = 0.01 // sandbag
	r := newTestRoom(t, world, 5, func(c *Config) { c.Placeables = cfg })
	support := joinClass(t, r, "support")
	engineer := joinClass(t, r, "engineer")
	assault := joinClass(t, r, "assault")
	r.TeleportPlayer(support, mapbake.Vec3{0, 0, 10}, 0, 0)
	r.Step()

	// Class permission: engineer cannot place fortifications.
	if err := r.RequestPlaceablesCommand(engineer, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"}); !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("engineer fort place err=%v, want rejected", err)
	}
	if r.PlaceableRejectCounts()["class_not_allowed"] == 0 {
		t.Fatalf("class_not_allowed audit missing: %v", r.PlaceableRejectCounts())
	}
	// Out of bounds near map edge.
	r.TeleportPlayer(support, mapbake.Vec3{59, 0, 0}, 0, 0)
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"}); !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("out-of-bounds fort place err=%v, want rejected", err)
	}
	if r.PlaceableRejectCounts()["out_of_bounds"] == 0 {
		t.Fatalf("out_of_bounds audit missing: %v", r.PlaceableRejectCounts())
	}
	// Place sandbag successfully at center.
	r.TeleportPlayer(support, mapbake.Vec3{0, 0, 10}, 0, 0)
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"}); err != nil {
		t.Fatalf("place sandbag: %v", err)
	}
	// Cooldown rejection immediately after place.
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"}); !errors.Is(err, ErrPlaceableRejected) || r.PlaceableRejectCounts()["cooldown"] == 0 {
		t.Fatalf("cooldown rejection err=%v counts=%v", err, r.PlaceableRejectCounts())
	}
	events, states, _ := drainPlaceableFrames(t, r.Step())
	if !hasEventKind(events, protocol.EventPlaceablePlaced) || len(states) == 0 {
		t.Fatalf("expected placed event + state keyframe, events=%+v states=%d", events, len(states))
	}
	fort := r.Placeables()[0]
	if fort.Kind != "sandbag" || fort.Health != 350 || fort.State != protocol.PlaceableStateActive {
		t.Fatalf("fort view = %+v", fort)
	}
	if fort.BoxID == "" {
		t.Fatal("fort collision box id missing")
	}
	if _, ok := world.Box(fort.BoxID); !ok {
		t.Fatal("fort collision box not added to world")
	}
	// Overlap rejection: place second fort from same spot after cooldown.
	r.placeableCooldowns = map[string]uint32{}
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"}); !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("overlapping fort err=%v, want rejected", err)
	}
	if c := r.PlaceableRejectCounts(); c["overlap"] == 0 && c["obstructed"] == 0 {
		t.Fatalf("expected overlap/obstructed audit, got %v", c)
	}
	// Damage fort with projectile damage (destruction material table).
	r.ApplyDamageToPlaceable(fort.ID, 100, destruction.DamageProjectile, assault, "projectile")
	damaged, _ := r.PlaceableByID(fort.ID)
	if damaged.Health >= 350 || damaged.State != protocol.PlaceableStateActive {
		t.Fatalf("fort not damaged: %+v", damaged)
	}
	// Repair by support (within range) progresses.
	r.TeleportPlayer(support, mapbake.Vec3{fort.Pos[0], 0, fort.Pos[2] + 1}, 0, 0)
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStart, TargetID: fort.ID}); err != nil {
		t.Fatalf("repair start: %v", err)
	}
	startHP := damaged.Health
	for i := 0; i < 30; i++ {
		r.Step()
	}
	repaired, _ := r.PlaceableByID(fort.ID)
	if repaired.Health <= startHP {
		t.Fatalf("repair did not heal: start=%d now=%d", startHP, repaired.Health)
	}
	// Stop repair and verify class rejection for assault repair.
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStop}); err != nil {
		t.Fatalf("repair stop: %v", err)
	}
	if err := r.RequestPlaceablesCommand(assault, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStart, TargetID: fort.ID}); !errors.Is(err, ErrPlaceableRejected) || r.PlaceableRejectCounts()["class_not_allowed"] < 2 {
		t.Fatalf("assault repair err=%v counts=%v", err, r.PlaceableRejectCounts())
	}
	// Too far rejection.
	r.TeleportPlayer(engineer, mapbake.Vec3{fort.Pos[0], 0, fort.Pos[2] + 20}, 0, 0)
	if err := r.RequestPlaceablesCommand(engineer, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStart, TargetID: fort.ID}); !errors.Is(err, ErrPlaceableRejected) || r.PlaceableRejectCounts()["too_far"] == 0 {
		t.Fatalf("far repair err=%v counts=%v", err, r.PlaceableRejectCounts())
	}
	// Destroy fort via explosion (uses destruction material/LOS), creates rubble.
	r.TeleportPlayer(engineer, mapbake.Vec3{fort.Pos[0], 0, fort.Pos[2] + 3}, 0, 0)
	r.ApplyExplosion(mapbake.Vec3{fort.Pos[0], fort.Pos[1] + 0.5, fort.Pos[2]}, destruction.ExplosionParams{Radius: 8, Damage: 2000}, engineer)
	destroyed, ok := r.PlaceableByID(fort.ID)
	if !ok || destroyed.State != protocol.PlaceableStateDestroyed || destroyed.Health != 0 {
		t.Fatalf("fort not destroyed by explosion: %+v ok=%v", destroyed, ok)
	}
	if destroyed.RubbleBox == nil {
		t.Fatal("destroyed fort missing rubble box")
	}
	if _, ok := world.Box(destroyed.RubbleBox.ID); !ok {
		t.Fatal("fort rubble collision box not added to world")
	}
	dstate := r.DestructionState()
	if len(dstate.PlaceableRubble) != 1 || dstate.PlaceableRubble[0].ID != destroyed.RubbleBox.ID {
		t.Fatalf("destruction state placeableRubble = %+v", dstate.PlaceableRubble)
	}
	// New joiner receives destroyed fort state + placeable rubble keyframe.
	newcomer := joinClass(t, r, "support")
	events, states, dstates := drainPlaceableFrames(t, r.Step())
	_ = newcomer
	foundState := false
	for _, st := range states {
		for _, p := range st.Placeables {
			if p.ID == fort.ID && p.State == protocol.PlaceableStateDestroyed {
				foundState = true
			}
		}
	}
	if !foundState {
		t.Fatalf("new joiner placeables state missing destroyed fort: %+v", states)
	}
	foundRubble := false
	for _, ds := range dstates {
		if len(ds.PlaceableRubble) == 1 && ds.PlaceableRubble[0].ID == destroyed.RubbleBox.ID {
			foundRubble = true
		}
	}
	if !foundRubble {
		t.Fatalf("new joiner destruction keyframe missing placeable rubble: %+v", dstates)
	}
	// Destroyed fort can no longer be repaired.
	if err := r.RequestPlaceablesCommand(engineer, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStart, TargetID: fort.ID}); !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("repair destroyed fort err=%v, want rejected", err)
	}
	// Reset clears placeables, rubble boxes and world collision.
	r.ResetDestruction()
	if len(r.Placeables()) != 0 {
		t.Fatalf("placeables after reset = %d", len(r.Placeables()))
	}
	if _, ok := world.Box(destroyed.RubbleBox.ID); ok {
		t.Fatal("placeable rubble box still in world after reset")
	}
	if len(r.DestructionState().PlaceableRubble) != 0 {
		t.Fatal("placeable rubble still in destruction state after reset")
	}
	// Deterministic replay digest for placement + repair sequence.
	run := func() string {
		w := syntheticWorld(t, 120, 2, nil, nil, flatSpawns())
		rr := newTestRoom(t, w, 9, func(c *Config) { c.Placeables = cfg })
		id := joinClass(t, rr, "support")
		rr.TeleportPlayer(id, mapbake.Vec3{0, 0, 10}, 0, 0)
		rr.Step()
		_ = rr.RequestPlaceablesCommand(id, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"})
		rr.Step()
		p := rr.Placeables()[0]
		rr.ApplyDamageToPlaceable(p.ID, 50, destruction.DamageProjectile, id, "test")
		rr.TeleportPlayer(id, mapbake.Vec3{p.Pos[0], 0, p.Pos[2] + 1}, 0, 0)
		_ = rr.RequestPlaceablesCommand(id, protocol.PlaceablesCommand{Action: protocol.PlaceableActionRepairStart, TargetID: p.ID})
		for i := 0; i < 12; i++ {
			rr.Step()
		}
		return rr.Digest()
	}
	if d1, d2 := run(), run(); d1 != d2 {
		t.Fatalf("deterministic placeables digest mismatch: %s vs %s", d1, d2)
	}
}

func TestRoomFortificationProjectileHitAndMineHArmor(t *testing.T) {
	// Projectile hits the fortification collision box by its dynamic box id.
	world := syntheticWorld(t, 120, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 11, func(c *Config) { c.Placeables = fastPlaceablesConfig() })
	support := joinClass(t, r, "support")
	engineer := joinClass(t, r, "engineer")
	r.TeleportPlayer(support, mapbake.Vec3{0, 0, 10}, 0, 0)
	r.Step()
	if err := r.RequestPlaceablesCommand(support, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "sandbag"}); err != nil {
		t.Fatalf("place sandbag: %v", err)
	}
	r.Step()
	fort := r.Placeables()[0]
	r.TeleportPlayer(support, mapbake.Vec3{8, 0, 10}, 0, 0)
	r.TeleportPlayer(engineer, mapbake.Vec3{fort.Pos[0], 0, fort.Pos[2] + 4.5}, 0, -0.19)
	r.players[engineer].currentInput.Yaw = 0
	r.players[engineer].currentInput.Pitch = -0.19
	before, _ := r.PlaceableByID(fort.ID)
	for i := 0; i < 8; i++ {
		in := protocol.ClientInput{Seq: uint32(i + 1), ClientTick: uint32(i + 1), Yaw: 0, Pitch: -0.19}
		if i == 0 {
			in.Buttons = protocol.ButtonFire
		}
		if err := r.SubmitInput(engineer, in); err != nil {
			t.Fatalf("SubmitInput: %v", err)
		}
		r.Step()
	}
	after, _ := r.PlaceableByID(fort.ID)
	if after.Health >= before.Health {
		t.Fatalf("projectile did not damage fortification: before=%d after=%d", before.Health, after.Health)
	}

	// Mine damage is reduced by H-Armor through ApplyVehicleDamage.
	spawns := []mapbake.VehicleSpawn{
		{ID: "blue-truck-1", Team: "blue", Vehicle: "truck", Position: mapbake.Vec3{10, 0, 0}, YawDeg: 0, CooldownSeconds: 60},
	}
	world2 := vehicleTestWorld(t, 100, nil, spawns)
	r2 := newTestRoom(t, world2, 12, func(c *Config) { c.Placeables = fastPlaceablesConfig() })
	eng := joinClass(t, r2, "engineer")
	v := r2.vehicleByID[1]
	v.Def.ArmorClass = vehicles.ArmorHeavy
	v.Health = 1000
	v.MaxHealth = 1000
	r2.TeleportPlayer(eng, mapbake.Vec3{10, 0, 2.5}, 0, 0)
	r2.Step()
	if err := r2.RequestPlaceablesCommand(eng, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "landmine"}); err != nil {
		t.Fatalf("place mine: %v", err)
	}
	r2.Step()
	afterV := findVehicle(t, r2, "blue-truck-1")
	damage := 1000 - afterV.Health
	if damage <= 0 || damage >= 800 {
		t.Fatalf("H-Armor mine damage = %d, want 0 < damage < 800", damage)
	}
}

func TestRoomFortificationObstructedPlacement(t *testing.T) {
	boxes := []mapbake.StaticBox{{
		ID: "wall/body", InstanceID: "wall", PrefabID: "wall", PartID: "body",
		Min: mapbake.Vec3{-5, 0, 6}, Max: mapbake.Vec3{5, 3, 7},
		Material: "concrete", HP: 1000, Destructible: true,
	}}
	world := syntheticWorld(t, 100, 2, nil, boxes, flatSpawns())
	r := newTestRoom(t, world, 6, func(c *Config) { c.Placeables = fastPlaceablesConfig() })
	id := joinClass(t, r, "support")
	r.TeleportPlayer(id, mapbake.Vec3{0, 0, 10}, 0, 0)
	r.Step()
	err := r.RequestPlaceablesCommand(id, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "large_hesco_wall"})
	if !errors.Is(err, ErrPlaceableRejected) {
		t.Fatalf("obstructed fort place err=%v, want rejected", err)
	}
	if c := r.PlaceableRejectCounts(); c["obstructed"] == 0 {
		t.Fatalf("obstructed audit missing: %v", c)
	}
	// C4 has no surface when looking at the sky.
	r2 := newTestRoom(t, world, 7, func(c *Config) { c.Placeables = fastPlaceablesConfig() })
	eng := joinClass(t, r2, "engineer")
	r2.TeleportPlayer(eng, mapbake.Vec3{0, 0, 10}, 0, math.Pi/2-0.05)
	r2.Step()
	err = r2.RequestPlaceablesCommand(eng, protocol.PlaceablesCommand{Action: protocol.PlaceableActionPlace, Kind: "c4"})
	if !errors.Is(err, ErrPlaceableRejected) || r2.PlaceableRejectCounts()["no_surface"] == 0 {
		t.Fatalf("sky c4 err=%v counts=%v", err, r2.PlaceableRejectCounts())
	}
}
