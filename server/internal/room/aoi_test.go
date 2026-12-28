package room

import (
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func farSpawns() []mapbake.SpawnZone {
	return []mapbake.SpawnZone{
		{ID: "blue", Team: "blue", Min: mapbake.Vec3{-160, 0, -160}, Max: mapbake.Vec3{-140, 0, -140}, Points: []mapbake.Vec3{{-150, 0, -150}}},
		{ID: "red", Team: "red", Min: mapbake.Vec3{140, 0, 140}, Max: mapbake.Vec3{160, 0, 160}, Points: []mapbake.Vec3{{150, 0, 150}}},
	}
}

func collectSnapshotsByPlayer(frames []Outbound) map[uint32][][]byte {
	out := make(map[uint32][][]byte)
	for _, f := range frames {
		if protocol.MessageTypeOf(f.Data) == protocol.MessageSnapshot {
			out[f.PlayerID] = append(out[f.PlayerID], f.Data)
		}
	}
	return out
}

func TestRoomAOILeavesOutDistantEntitiesAndKeepsAlwaysSend(t *testing.T) {
	world := syntheticWorld(t, 400, 2, nil, nil, farSpawns())
	r := newTestRoom(t, world, 1, nil)
	id1, err := r.Join()
	if err != nil {
		t.Fatalf("Join: %v", err)
	}
	id2, err := r.Join()
	if err != nil {
		t.Fatalf("Join: %v", err)
	}
	// tick 6 snapshot for each player (far 10Hz cadence).
	byPlayer := map[uint32]protocol.Snapshot{}
	for tick := 1; tick <= 6; tick++ {
		frames := r.Step()
		for _, f := range frames {
			if protocol.MessageTypeOf(f.Data) != protocol.MessageSnapshot {
				continue
			}
			snap, err := protocol.DecodeSnapshot(f.Data, nil)
			if err != nil {
				t.Fatalf("decode snapshot: %v", err)
			}
			if snap.Tick == 6 {
				byPlayer[f.PlayerID] = snap
			}
		}
	}
	if r.AOINear(id1) {
		t.Fatal("distant players must be in the far tier")
	}
	if len(byPlayer) != 2 {
		t.Fatalf("snapshot players = %d, want 2", len(byPlayer))
	}
	if len(byPlayer[id1].Entities) != 1 || byPlayer[id1].Entities[0].ID != id1 {
		t.Fatalf("distant red entity leaked into player %d snapshot: %+v", id1, byPlayer[id1].Entities)
	}
	if len(byPlayer[id2].Entities) != 1 || byPlayer[id2].Entities[0].ID != id2 {
		t.Fatalf("distant blue entity leaked into player %d snapshot: %+v", id2, byPlayer[id2].Entities)
	}

	// Inject always-send memberships (squad / capture point / event placeholder).
	r.SetAlwaysSend(func(listenerID uint32) []uint32 {
		if listenerID == id1 {
			return []uint32{id2}
		}
		return []uint32{id1}
	})
	var tick12 map[uint32]protocol.Snapshot = map[uint32]protocol.Snapshot{}
	for tick := 7; tick <= 12; tick++ {
		frames := r.Step()
		for _, f := range frames {
			if protocol.MessageTypeOf(f.Data) != protocol.MessageSnapshot {
				continue
			}
			snap, err := protocol.DecodeSnapshot(f.Data, nil)
			if err != nil {
				t.Fatalf("decode always-send snapshot: %v", err)
			}
			tick12[f.PlayerID] = snap
		}
	}
	for _, id := range []uint32{id1, id2} {
		snap := tick12[id]
		if len(snap.Entities) != 2 {
			t.Fatalf("player %d always-send snapshot entities = %+v, want 2", id, snap.Entities)
		}
	}
}

func assertEntityApprox(t *testing.T, got, want protocol.EntityState) {
	t.Helper()
	if got.ID != want.ID || got.Health != want.Health || got.Armor != want.Armor ||
		got.Team != want.Team || got.Anim != want.Anim || got.Flags != want.Flags {
		t.Fatalf("entity scalar mismatch: got %+v want %+v", got, want)
	}
	if math.Abs(got.Pos.X-want.Pos.X) > 1.0/64 || math.Abs(got.Pos.Y-want.Pos.Y) > 1.0/64 ||
		math.Abs(got.Pos.Z-want.Pos.Z) > 1.0/64 {
		t.Fatalf("entity pos mismatch: got %+v want %+v", got.Pos, want.Pos)
	}
	if math.Abs(got.Vel.X-want.Vel.X) > 1.0/128 || math.Abs(got.Vel.Y-want.Vel.Y) > 1.0/128 ||
		math.Abs(got.Vel.Z-want.Vel.Z) > 1.0/128 {
		t.Fatalf("entity vel mismatch: got %+v want %+v", got.Vel, want.Vel)
	}
	if math.Abs(got.Yaw-want.Yaw) > 2*math.Pi/65536*2 || math.Abs(got.Pitch-want.Pitch) > 2*math.Pi/65536*2 {
		t.Fatalf("entity angle mismatch: got yaw=%f pitch=%f want yaw=%f pitch=%f", got.Yaw, got.Pitch, want.Yaw, want.Pitch)
	}
}

func TestRoomSnapshotKeyframeDeltaAckAndRecovery(t *testing.T) {
	world := syntheticWorld(t, 100, 2, nil, nil, flatSpawns())
	r := newTestRoom(t, world, 1, func(c *Config) {
		c.AOI.KeyframeInterval = 6
	})
	id1, _ := r.Join()
	id2, _ := r.Join()

	// Feed movement to both players every tick so delta frames carry changes.
	step := func(tick uint32) map[uint32][][]byte {
		for _, id := range []uint32{id1, id2} {
			in := protocol.ClientInput{Seq: tick, ClientTick: tick, MoveZ: -1, Yaw: 0.1 * float64(tick)}
			if err := r.SubmitInput(id, in); err != nil {
				t.Fatalf("tick %d SubmitInput(%d): %v", tick, id, err)
			}
		}
		return collectSnapshotsByPlayer(r.Step())
	}

	// Tick 3: first snapshot for both players must be a keyframe.
	for tick := uint32(1); tick <= 3; tick++ {
		byPlayer := step(tick)
		if tick != 3 {
			continue
		}
		frames := byPlayer[id1]
		if len(frames) != 1 {
			t.Fatalf("tick 3 player %d snapshots = %d, want 1", id1, len(frames))
		}
		tr, base, err := protocol.SnapshotHeader(frames[0])
		if err != nil {
			t.Fatalf("header: %v", err)
		}
		if tr != 3 || base != 0 {
			t.Fatalf("first snapshot header tick=%d base=%d, want 3/0 keyframe", tr, base)
		}
		keyframe, err := protocol.DecodeSnapshot(frames[0], nil)
		if err != nil {
			t.Fatalf("decode keyframe: %v", err)
		}
		if len(keyframe.Entities) != 2 {
			t.Fatalf("near keyframe entities = %d, want 2", len(keyframe.Entities))
		}
		// Ack the keyframe baseline.
		r.AckSnapshot(id1, 3, false)

		// Tick 6: should be a delta against tick 3 and merge to the full state.
		var tick6Frame []byte
		for tick := uint32(4); tick <= 6; tick++ {
			bp := step(tick)
			if tick == 6 {
				if len(bp[id1]) != 1 {
					t.Fatalf("tick 6 player %d snapshots = %d, want 1", id1, len(bp[id1]))
				}
				tick6Frame = bp[id1][0]
			}
		}
		tr, base, err = protocol.SnapshotHeader(tick6Frame)
		if err != nil {
			t.Fatalf("header: %v", err)
		}
		if tr != 6 || base != 3 {
			t.Fatalf("delta header tick=%d base=%d, want 6/3", tr, base)
		}
		merged, err := protocol.DecodeSnapshot(tick6Frame, &keyframe)
		if err != nil {
			t.Fatalf("decode delta: %v", err)
		}
		full := r.Snapshot()
		if merged.Tick != full.Tick || len(merged.Entities) != len(full.Entities) {
			t.Fatalf("merged=%+v full=%+v", merged, full)
		}
		for i := range full.Entities {
			assertEntityApprox(t, merged.Entities[i], full.Entities[i])
		}
		// Applying the delta must be equivalent to a fresh keyframe encode.
		if got := protocol.EncodeSnapshot(merged); string(got) != string(protocol.EncodeSnapshot(full)) {
			t.Fatal("delta merged state differs from full keyframe bytes")
		}
		r.AckSnapshot(id1, 6, false)

		// Tick 9: KeyframeInterval=6 since last keyframe at tick 3 => periodic keyframe.
		var tick9Frame []byte
		for tick := uint32(7); tick <= 9; tick++ {
			bp := step(tick)
			if tick == 9 {
				tick9Frame = bp[id1][0]
			}
		}
		tr, base, err = protocol.SnapshotHeader(tick9Frame)
		if err != nil {
			t.Fatalf("header: %v", err)
		}
		if tr != 9 || base != 0 {
			t.Fatalf("periodic snapshot header tick=%d base=%d, want 9/0 keyframe", tr, base)
		}
		kf9, err := protocol.DecodeSnapshot(tick9Frame, nil)
		if err != nil {
			t.Fatalf("decode periodic keyframe: %v", err)
		}
		r.AckSnapshot(id1, 9, false)

		// Tick 12: delta against the new keyframe baseline.
		var tick12Frame []byte
		for tick := uint32(10); tick <= 12; tick++ {
			bp := step(tick)
			if tick == 12 {
				tick12Frame = bp[id1][0]
			}
		}
		tr, base, err = protocol.SnapshotHeader(tick12Frame)
		if err != nil {
			t.Fatalf("header: %v", err)
		}
		if tr != 12 || base != 9 {
			t.Fatalf("delta header tick=%d base=%d, want 12/9", tr, base)
		}
		if _, err := protocol.DecodeSnapshot(tick12Frame, &kf9); err != nil {
			t.Fatalf("decode delta after keyframe: %v", err)
		}

		// Lost baseline / keyframe request: force a fresh keyframe on next due tick.
		r.AckSnapshot(id1, 0, true)
		var tick15Frame []byte
		for tick := uint32(13); tick <= 15; tick++ {
			bp := step(tick)
			if tick == 15 {
				tick15Frame = bp[id1][0]
			}
		}
		tr, base, err = protocol.SnapshotHeader(tick15Frame)
		if err != nil {
			t.Fatalf("header: %v", err)
		}
		if tr != 15 || base != 0 {
			t.Fatalf("keyframe request header tick=%d base=%d, want 15/0 keyframe", tr, base)
		}
		if _, err := protocol.DecodeSnapshot(tick15Frame, nil); err != nil {
			t.Fatalf("decode requested keyframe: %v", err)
		}

		// Late joiner: freshly joined player has no acked baseline and must
		// receive a full keyframe first.
		id3, err := r.Join()
		if err != nil {
			t.Fatalf("Join third player: %v", err)
		}
		var newJoinFrame []byte
		for tick := uint32(16); tick <= 18; tick++ {
			bp := step(tick)
			if len(bp[id3]) > 0 && newJoinFrame == nil {
				newJoinFrame = bp[id3][0]
			}
		}
		if newJoinFrame == nil {
			t.Fatal("new joiner received no snapshot")
		}
		tr, base, err = protocol.SnapshotHeader(newJoinFrame)
		if err != nil {
			t.Fatalf("header: %v", err)
		}
		if base != 0 {
			t.Fatalf("new joiner first snapshot base=%d, want keyframe 0", base)
		}
		dec, err := protocol.DecodeSnapshot(newJoinFrame, nil)
		if err != nil {
			t.Fatalf("decode new joiner snapshot: %v", err)
		}
		foundSelf := false
		for _, e := range dec.Entities {
			if e.ID == id3 {
				foundSelf = true
			}
		}
		if !foundSelf {
			t.Fatalf("new joiner snapshot missing self: %+v", dec.Entities)
		}

		kf, deltas := r.SnapshotCounters(id1)
		if kf == 0 || deltas == 0 {
			t.Fatalf("counters keyframes=%d deltas=%d, want both > 0", kf, deltas)
		}
	}
}

func TestRoomEntityEnteringAOIIsFullInDelta(t *testing.T) {
	world := syntheticWorld(t, 400, 2, nil, nil, farSpawns())
	r := newTestRoom(t, world, 1, nil)
	id1, _ := r.Join()
	id2, _ := r.Join()

	var keyframeFrame []byte
	for tick := 1; tick <= 6; tick++ {
		frames := r.Step()
		for _, f := range frames {
			if f.PlayerID == id1 && protocol.MessageTypeOf(f.Data) == protocol.MessageSnapshot {
				keyframeFrame = f.Data
			}
		}
	}
	if keyframeFrame == nil {
		t.Fatal("no initial snapshot for id1")
	}
	base, err := protocol.DecodeSnapshot(keyframeFrame, nil)
	if err != nil {
		t.Fatalf("decode initial keyframe: %v", err)
	}
	if len(base.Entities) != 1 || base.Entities[0].ID != id1 {
		t.Fatalf("initial base entities = %+v, want only self", base.Entities)
	}
	r.AckSnapshot(id1, 6, false)

	// Entity id2 enters id1's interest set (placeholder always-send policy).
	r.SetAlwaysSend(func(listenerID uint32) []uint32 {
		if listenerID == id1 {
			return []uint32{id2}
		}
		return nil
	})
	var deltaFrame []byte
	for tick := 7; tick <= 12; tick++ {
		frames := r.Step()
		for _, f := range frames {
			if f.PlayerID == id1 && protocol.MessageTypeOf(f.Data) == protocol.MessageSnapshot {
				deltaFrame = f.Data
			}
		}
	}
	if deltaFrame == nil {
		t.Fatal("no delta snapshot for id1")
	}
	tick, baseTick, err := protocol.SnapshotHeader(deltaFrame)
	if err != nil {
		t.Fatalf("delta header: %v", err)
	}
	if tick != 12 || baseTick != 6 {
		t.Fatalf("delta header tick=%d base=%d, want 12/6", tick, baseTick)
	}
	merged, err := protocol.DecodeSnapshot(deltaFrame, &base)
	if err != nil {
		t.Fatalf("decode delta with new entity: %v", err)
	}
	if len(merged.Entities) != 2 {
		t.Fatalf("merged entities = %+v, want self + entering entity", merged.Entities)
	}
	var entered *protocol.EntityState
	for i := range merged.Entities {
		if merged.Entities[i].ID == id2 {
			entered = &merged.Entities[i]
		}
	}
	if entered == nil {
		t.Fatal("entering entity missing from delta result")
	}
	// Newly entering entities must carry full state (not zero fields).
	pos, ok := r.Position(id2)
	if !ok {
		t.Fatal("id2 position missing")
	}
	if math.Abs(entered.Pos.X-pos[0]) > 1.0/64 || math.Abs(entered.Pos.Z-pos[2]) > 1.0/64 ||
		entered.Health != 100 || entered.Team != TeamRed {
		t.Fatalf("entering entity did not carry full state: %+v", *entered)
	}
}
