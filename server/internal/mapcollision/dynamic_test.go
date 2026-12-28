package mapcollision

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

func TestDynamicBoxRemovalAndRubbleReplacement(t *testing.T) {
	wall := box("wall/body", mapbake.Vec3{-0.5, 0, -2}, mapbake.Vec3{0.5, 3, 2})
	w := syntheticWorld(t, 100, 2, nil, []mapbake.StaticBox{wall})

	// Ray from x=-5 toward +x hits the wall at x=-0.5 (t=4.5).
	origin := mapbake.Vec3{-5, 1.5, 0}
	dir := mapbake.Vec3{1, 0, 0}
	hit, ok := w.Raycast(origin, dir, 20)
	if !ok || hit.Kind != "box" || hit.BoxID != "wall/body" || math.Abs(hit.T-4.5) > 1e-9 {
		t.Fatalf("pre-destruction ray = %+v ok=%v, want wall hit", hit, ok)
	}
	// Movement is blocked before destruction.
	pos := mapbake.Vec3{-1.5, 0, 0}
	mv := w.MoveBox(pos, DefaultRadius, DefaultHeight, mapbake.Vec3{3, 0, 0}, DefaultMaxStep)
	if mv.Position[0] > -0.5-DefaultRadius+1e-6 || !mv.HitX {
		t.Fatalf("pre-destruction move = %+v, want X blocked", mv)
	}

	if err := w.ReplaceBoxes(BoxChange{RemoveIDs: []string{"wall/body"}}); err != nil {
		t.Fatalf("remove wall: %v", err)
	}
	if _, ok := w.Box("wall/body"); ok {
		t.Fatal("removed wall still present")
	}
	if len(w.Boxes()) != 0 {
		t.Fatalf("boxes after remove = %d, want 0", len(w.Boxes()))
	}
	// Ray passes through the destroyed wall; it only hits terrain afterwards.
	hit, ok = w.Raycast(origin, dir, 20)
	if ok && hit.Kind == "box" {
		t.Fatalf("ray after destruction hit box %+v, want clear passage", hit)
	}
	// Player can now walk through the former wall footprint.
	mv = w.MoveBox(pos, DefaultRadius, DefaultHeight, mapbake.Vec3{3, 0, 0}, DefaultMaxStep)
	if mv.HitX || mv.Position[0] < 1.0 {
		t.Fatalf("move after destruction = %+v, want pass through", mv)
	}

	// Add a low rubble box spanning the footprint; it blocks ray and movement.
	rubble := box("rubble/wall/0", mapbake.Vec3{-0.5, 0, -2}, mapbake.Vec3{0.5, 0.8, 2})
	if err := w.AddBox(rubble); err != nil {
		t.Fatalf("add rubble: %v", err)
	}
	hit, ok = w.Raycast(mapbake.Vec3{-5, 0.5, 0}, mapbake.Vec3{1, 0, 0}, 20)
	if !ok || hit.Kind != "box" || hit.BoxID != "rubble/wall/0" {
		t.Fatalf("ray after rubble = %+v ok=%v, want rubble hit", hit, ok)
	}
	mv = w.MoveBox(pos, DefaultRadius, DefaultHeight, mapbake.Vec3{3, 0, 0}, DefaultMaxStep)
	if !mv.HitX || mv.Position[0] > -0.5-DefaultRadius+1e-6 {
		t.Fatalf("move into rubble = %+v, want blocked (rubble is 0.8m > step 0.4m)", mv)
	}

	// Atomic replace: rubble removed and wall restored in one call.
	if err := w.ReplaceBoxes(BoxChange{RemoveIDs: []string{"rubble/wall/0"}, Add: []mapbake.StaticBox{wall}}); err != nil {
		t.Fatalf("restore wall: %v", err)
	}
	hit, ok = w.Raycast(origin, dir, 20)
	if !ok || hit.BoxID != "wall/body" {
		t.Fatalf("ray after restore = %+v ok=%v, want wall hit", hit, ok)
	}

	// Invalid mutations leave the world untouched.
	if err := w.AddBox(wall); err == nil {
		t.Fatal("duplicate add should fail")
	}
	if err := w.ReplaceBoxes(BoxChange{RemoveIDs: []string{"missing"}}); err == nil {
		t.Fatal("removing unknown box should fail")
	}
	if len(w.Boxes()) != 1 {
		t.Fatalf("boxes after failed mutations = %d, want 1", len(w.Boxes()))
	}
	if w.RemoveBox("wall/body") != true || len(w.Boxes()) != 0 {
		t.Fatal("RemoveBox failed")
	}
}
