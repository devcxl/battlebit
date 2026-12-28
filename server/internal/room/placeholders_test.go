package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

func TestPlaceholdersDeterministicMotionAndSnapshots(t *testing.T) {
	world := syntheticWorld(t, 400, 2, nil, nil, farSpawns())
	newRoom := func() *Room {
		return newTestRoom(t, world, 1337, func(c *Config) {
			c.Placeholders = 256
		})
	}
	r1 := newRoom()
	r2 := newRoom()
	if r1.PlaceholderCount() != 256 {
		t.Fatalf("PlaceholderCount = %d, want 256", r1.PlaceholderCount())
	}
	if r1.PlayerCount() != 0 {
		t.Fatalf("PlayerCount = %d, want 0 before Join", r1.PlayerCount())
	}
	id, err := r1.Join()
	if err != nil {
		t.Fatalf("Join: %v", err)
	}
	if id != 257 {
		t.Fatalf("Join slot = %d, want 257 after 256 placeholders", id)
	}
	id2, err := r2.Join()
	if err != nil || id2 != 257 {
		t.Fatalf("second room Join = %d err=%v", id2, err)
	}

	// Placeholder IDs cannot accept inputs.
	if err := r1.SubmitInput(1, protocol.ClientInput{Seq: 1, ClientTick: 1}); !errors.Is(err, ErrUnknownPlayer) {
		t.Fatalf("SubmitInput(placeholder) = %v, want ErrUnknownPlayer", err)
	}

	// Deterministic placeholder state before stepping.
	before, ok := r1.Position(1)
	if !ok {
		t.Fatal("placeholder 1 missing")
	}

	// All placeholders fit inside a single blue listener's AOI radius.
	playerPos, _ := r1.Position(id)
	for pid := uint32(1); pid <= 256; pid++ {
		pos, ok := r1.Position(pid)
		if !ok {
			t.Fatalf("placeholder %d missing", pid)
		}
		d := math.Sqrt(
			(pos[0]-playerPos[0])*(pos[0]-playerPos[0]) +
				(pos[1]-playerPos[1])*(pos[1]-playerPos[1]) +
				(pos[2]-playerPos[2])*(pos[2]-playerPos[2]),
		)
		if d > 128 {
			t.Fatalf("placeholder %d at distance %.1fm exceeds AOI radius", pid, d)
		}
	}

	// Advance enough ticks for a 10Hz snapshot; decode the keyframe for player 257.
	var snap protocol.Snapshot
	for tick := 1; tick <= 6; tick++ {
		frames := r1.Step()
		r2.Step()
		for _, f := range frames {
			if f.PlayerID != id || protocol.MessageTypeOf(f.Data) != protocol.MessageSnapshot {
				continue
			}
			decoded, derr := protocol.DecodeSnapshot(f.Data, nil)
			if derr != nil {
				t.Fatalf("decode snapshot: %v", derr)
			}
			if decoded.Tick == 6 {
				snap = decoded
			}
		}
	}
	if len(snap.Entities) != 257 {
		t.Fatalf("snapshot entities = %d, want 257 (256 placeholders + self)", len(snap.Entities))
	}
	placeholderSeen := 0
	for _, e := range snap.Entities {
		if e.ID >= 1 && e.ID <= 256 {
			placeholderSeen++
		}
	}
	if placeholderSeen != 256 {
		t.Fatalf("placeholder entities in snapshot = %d, want 256", placeholderSeen)
	}
	after, _ := r1.Position(1)
	if before == after {
		t.Fatalf("placeholder 1 did not move after 6 ticks: %+v", before)
	}

	// Same seed + same steps produce identical digests with placeholders.
	if r1.Digest() != r2.Digest() {
		t.Fatalf("placeholder rooms diverged: %s vs %s", r1.Digest(), r2.Digest())
	}
	// Full snapshot also exposes all placeholders.
	if got := len(r1.Snapshot().Entities); got != 257 {
		t.Fatalf("Room.Snapshot entities = %d, want 257", got)
	}
	// Leaving only removes real player, placeholders remain.
	r1.Leave(id)
	if r1.PlayerCount() != 0 || r1.PlaceholderCount() != 256 {
		t.Fatalf("after leave players=%d placeholders=%d", r1.PlayerCount(), r1.PlaceholderCount())
	}
	r1.Leave(1)
	if r1.PlaceholderCount() != 256 {
		t.Fatal("Leave must not remove placeholder entities")
	}
}
