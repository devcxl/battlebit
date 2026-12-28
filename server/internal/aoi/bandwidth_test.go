package aoi_test

import (
	"fmt"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/aoi"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

// TestAOI256EntityBandwidth compares a single client's snapshot bytes when
// every client would receive a full 20Hz keyframe of all 256 entities vs.
// AOI-filtered snapshot keyframes + deltas based on the confirmed baseline.
// The scenario is deterministic and documented in docs/dev/aoi-report.md.
func TestAOI256EntityBandwidth(t *testing.T) {
	const (
		entityCount = 256
		ticks       = 600 // 10s at 60Hz
		fullHz      = 20
		tickRate    = 60
	)
	listenerID := uint32(1)
	cfg := aoi.DefaultConfig()
	cfg.TickRate = tickRate
	cfg.AlwaysSend = func(id uint32) []uint32 {
		if id == listenerID {
			return []uint32{listenerID}
		}
		return nil
	}
	m, err := aoi.New(cfg)
	if err != nil {
		t.Fatalf("aoi.New: %v", err)
	}

	baseX := make([]float64, entityCount+1)
	baseZ := make([]float64, entityCount+1)
	for i := 0; i < entityCount; i++ {
		id := i + 1
		col := i % 16
		row := i / 16
		baseX[id] = -600 + float64(col)*80
		baseZ[id] = -600 + float64(row)*80
	}
	// Put the listener at the center of the 16x16 80m grid.
	baseX[listenerID] = 0
	baseZ[listenerID] = 0

	entitiesAt := func(tick int) ([]aoi.Entity, map[uint32]protocol.EntityState) {
		aoiEntities := make([]aoi.Entity, 0, entityCount)
		states := make(map[uint32]protocol.EntityState, entityCount)
		yaw := 0.01 * float64(tick)
		for id := 1; id <= entityCount; id++ {
			x := baseX[id]
			z := baseZ[id]
			if uint32(id) != listenerID {
				x += 10 * math.Sin(float64(tick)*0.03+float64(id)*0.11)
				z += 10 * math.Cos(float64(tick)*0.02+float64(id)*0.07)
			}
			pos := aoi.Vec3{X: x, Y: 0, Z: z}
			aoiEntities = append(aoiEntities, aoi.Entity{ID: uint32(id), Pos: pos})
			states[uint32(id)] = protocol.EntityState{
				ID:     uint32(id),
				Pos:    protocol.Vec3{X: pos.X, Y: pos.Y, Z: pos.Z},
				Yaw:    yaw,
				Pitch:  0,
				Vel:    protocol.Vec3{X: 0, Y: 0, Z: 0},
				Health: 100,
				Armor:  50,
				Team:   1,
				Anim:   0,
				Flags:  protocol.AuthorityFlagGrounded,
			}
		}
		return aoiEntities, states
	}

	var fullBytes, aoiBytes int
	var fullFrames, aoiFrames, keyframes int
	var aoiEntitySum int

	var baseline protocol.Snapshot
	hasBaseline := false
	lastKeyframeTick := 0

	fullEvery := tickRate / fullHz
	for tick := 1; tick <= ticks; tick++ {
		aoiEntities, states := entitiesAt(tick)
		m.Update(aoiEntities, []uint32{listenerID})

		if tick%fullEvery == 0 {
			full := protocol.Snapshot{Tick: uint32(tick), Entities: make([]protocol.EntityState, 0, entityCount)}
			for id := 1; id <= entityCount; id++ {
				full.Entities = append(full.Entities, states[uint32(id)])
			}
			fullBytes += len(protocol.EncodeSnapshot(full))
			fullFrames++
		}

		if !m.ShouldSend(listenerID, uint32(tick)) {
			continue
		}
		ids := m.Subscriptions(listenerID)
		aoiEntitySum += len(ids)
		snap := protocol.Snapshot{Tick: uint32(tick), Entities: make([]protocol.EntityState, 0, len(ids))}
		for _, id := range ids {
			snap.Entities = append(snap.Entities, states[id])
		}
		periodic := lastKeyframeTick == 0 || tick-lastKeyframeTick >= int(cfg.KeyframeInterval)
		keyframe := !hasBaseline || periodic
		var frame []byte
		if keyframe {
			frame = protocol.EncodeSnapshot(snap)
			keyframes++
			lastKeyframeTick = tick
		} else {
			frame, err = protocol.EncodeSnapshotDelta(baseline, snap)
			if err != nil {
				t.Fatalf("tick %d encode delta: %v", tick, err)
			}
		}
		bytes := len(frame)
		aoiBytes += bytes
		aoiFrames++
		// Simulate the client immediately decoding and acknowledging the
		// frame, advancing the confirmed baseline.
		baseline = snap
		hasBaseline = true
	}

	durationSec := float64(ticks) / float64(tickRate)
	fullKbpsPerClient := float64(fullBytes) * 8 / durationSec / 1000
	aoiKbpsPerClient := float64(aoiBytes) * 8 / durationSec / 1000
	fullEgressMbps := fullKbpsPerClient * entityCount / 1000
	aoiEgressMbps := aoiKbpsPerClient * entityCount / 1000
	ratio := float64(aoiBytes) / float64(fullBytes)
	avgEntities := float64(aoiEntitySum) / float64(aoiFrames)

	report := fmt.Sprintf(
		"256-entity bandwidth (%.0fs, %d entities on 1200x1200m grid, listener center): full=%.2f kbps/client -> %.1f Mbps egress (%d frames, %d bytes); AOI+delta=%.2f kbps/client -> %.2f Mbps egress (%d frames, %d keyframes, avg %.1f entities in AOI, %d bytes); ratio=%.1f%%",
		durationSec, entityCount, fullKbpsPerClient, fullEgressMbps, fullFrames, fullBytes,
		aoiKbpsPerClient, aoiEgressMbps, aoiFrames, keyframes, avgEntities, aoiBytes, ratio*100,
	)
	t.Log(report)
	fmt.Println(report)

	if fullBytes == 0 || aoiBytes == 0 {
		t.Fatal("expected non-zero encoded bytes")
	}
	if ratio >= 0.30 {
		t.Fatalf("AOI+delta bytes ratio = %.3f, want < 0.30 of full baseline", ratio)
	}
	if aoiFrames == 0 || keyframes == 0 {
		t.Fatalf("aoiFrames=%d keyframes=%d", aoiFrames, keyframes)
	}
}
