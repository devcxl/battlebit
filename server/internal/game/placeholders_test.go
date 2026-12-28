package game_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// TestGatewayRealRoom256Placeholders verifies the real Room -> gateway ->
// WebSocket session path carrying 256 deterministic placeholder entities and
// incremental deltas (T12 acceptance: client connects to real Room).
func TestGatewayRealRoom256Placeholders(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.Placeholders = 256
	})
	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()

	// Find the first snapshot keyframe for our session.
	var first []byte
	var firstSnap protocol.Snapshot
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		frame, rerr := c.Recv(ctx)
		cancel()
		if rerr != nil {
			if errors.Is(rerr, context.DeadlineExceeded) {
				continue
			}
			t.Fatalf("recv: %v", rerr)
		}
		if protocol.MessageTypeOf(frame) != protocol.MessageSnapshot {
			continue
		}
		tr, base, herr := protocol.SnapshotHeader(frame)
		if herr != nil {
			t.Fatalf("header: %v", herr)
		}
		if base != 0 {
			continue
		}
		snap, derr := protocol.DecodeSnapshot(frame, nil)
		if derr != nil {
			t.Fatalf("decode keyframe: %v", derr)
		}
		first = frame
		firstSnap = snap
		_ = tr
		break
	}
	if len(first) == 0 {
		t.Fatal("no snapshot keyframe received")
	}
	if len(first) <= 4096 {
		t.Fatalf("256-placeholder keyframe = %d bytes, expected > default 4096 limit (outbound limit should auto-raise)", len(first))
	}
	placeholders := 0
	for _, e := range firstSnap.Entities {
		if e.ID >= 1 && e.ID <= 256 {
			placeholders++
		}
	}
	if placeholders != 256 {
		t.Fatalf("keyframe placeholders = %d, want 256 (entities=%d)", placeholders, len(firstSnap.Entities))
	}

	// Ack the keyframe so the room switches to delta frames, then observe
	// placeholder movement over subsequent snapshots.
	ackCtx, ackCancel := context.WithTimeout(context.Background(), time.Second)
	err = c.SendSnapshotAck(ackCtx, protocol.SnapshotAck{Tick: firstSnap.Tick})
	ackCancel()
	if err != nil {
		t.Fatalf("SendSnapshotAck: %v", err)
	}

	baseSnap := firstSnap
	latest := firstSnap
	sawDelta := false
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
		frame, rerr := c.Recv(ctx)
		cancel()
		if rerr != nil {
			if errors.Is(rerr, context.DeadlineExceeded) {
				continue
			}
			t.Fatalf("recv delta: %v", rerr)
		}
		if protocol.MessageTypeOf(frame) != protocol.MessageSnapshot {
			continue
		}
		_, base, herr := protocol.SnapshotHeader(frame)
		if herr != nil {
			t.Fatalf("header: %v", herr)
		}
		var dec protocol.Snapshot
		if base != 0 && base == baseSnap.Tick {
			sawDelta = true
			var derr error
			dec, derr = protocol.DecodeSnapshot(frame, &baseSnap)
			if derr != nil {
				t.Fatalf("decode delta: %v", derr)
			}
		} else {
			key, derr := protocol.DecodeSnapshot(frame, nil)
			if derr != nil {
				t.Fatalf("decode keyframe: %v", derr)
			}
			dec = key
			baseSnap = key
		}
		latest = dec
		if len(latest.Entities) >= 257 {
			// Check placeholder 1 has moved from the initial snapshot.
			var p0, p1 protocol.EntityState
			for _, e := range firstSnap.Entities {
				if e.ID == 1 {
					p0 = e
				}
			}
			for _, e := range latest.Entities {
				if e.ID == 1 {
					p1 = e
				}
			}
			if p0.ID == 1 && p1.ID == 1 &&
				(p0.Pos.X != p1.Pos.X || p0.Pos.Z != p1.Pos.Z) {
				if sawDelta {
					ackCtx2, cancel2 := context.WithTimeout(context.Background(), time.Second)
					_ = c.SendSnapshotAck(ackCtx2, protocol.SnapshotAck{Tick: latest.Tick})
					cancel2()
				}
				return
			}
		}
	}
	t.Fatalf("expected delta frames with moving placeholders; sawDelta=%v latestEntities=%d", sawDelta, len(latest.Entities))
}
