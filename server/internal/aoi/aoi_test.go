package aoi_test

import (
	"testing"

	"github.com/devcxl/battlebit/server/internal/aoi"
)

func newManager(t *testing.T, mutate func(*aoi.Config)) *aoi.Manager {
	t.Helper()
	cfg := aoi.DefaultConfig()
	if mutate != nil {
		mutate(&cfg)
	}
	m, err := aoi.New(cfg)
	if err != nil {
		t.Fatalf("aoi.New: %v", err)
	}
	return m
}

func pos(x, z float64) aoi.Vec3 { return aoi.Vec3{X: x, Y: 0, Z: z} }

func TestAOIBoundaryHysteresis(t *testing.T) {
	m := newManager(t, nil)
	listener := aoi.Entity{ID: 1, Pos: pos(0, 0)}
	mover := aoi.Entity{ID: 2, Pos: pos(127, 0)}

	update := func(e aoi.Entity) {
		m.Update([]aoi.Entity{listener, e}, []uint32{listener.ID})
	}
	update(mover)
	if !m.Contains(1, 2) {
		t.Fatal("entity at 127m must enter AOI (<=128m)")
	}

	// Inside the exit hysteresis band (128..144m) the subscription stays.
	mover.Pos = pos(130, 0)
	update(mover)
	if !m.Contains(1, 2) {
		t.Fatal("entity at 130m must stay subscribed (hysteresis)")
	}
	mover.Pos = pos(144, 0)
	update(mover)
	if !m.Contains(1, 2) {
		t.Fatal("entity at exactly 144m must stay subscribed")
	}

	// Beyond 144m the subscription is removed.
	mover.Pos = pos(144.01, 0)
	update(mover)
	if m.Contains(1, 2) {
		t.Fatal("entity beyond 144m must leave AOI")
	}

	// Re-entry requires coming back inside 128m (not the 144m band).
	mover.Pos = pos(140, 0)
	update(mover)
	if m.Contains(1, 2) {
		t.Fatal("entity at 140m must not re-enter after leaving")
	}
	mover.Pos = pos(128, 0)
	update(mover)
	if !m.Contains(1, 2) {
		t.Fatal("entity at 128m must re-enter AOI")
	}
}

func TestAOIEnterLeaveAndReenter(t *testing.T) {
	m := newManager(t, nil)
	listener := aoi.Entity{ID: 1, Pos: pos(0, 0)}
	mover := aoi.Entity{ID: 2, Pos: pos(200, 0)}
	m.Update([]aoi.Entity{listener, mover}, []uint32{1})
	if m.Contains(1, 2) {
		t.Fatal("entity at 200m should not be subscribed")
	}
	mover.Pos = pos(100, 0)
	m.Update([]aoi.Entity{listener, mover}, []uint32{1})
	if !m.Contains(1, 2) {
		t.Fatal("entity entering AOI must be subscribed")
	}
	if got := m.Subscriptions(1); len(got) != 2 || got[0] != 1 || got[1] != 2 {
		t.Fatalf("subscriptions = %v, want [1 2]", got)
	}
	mover.Pos = pos(160, 0)
	m.Update([]aoi.Entity{listener, mover}, []uint32{1})
	if m.Contains(1, 2) {
		t.Fatal("entity leaving AOI must be removed")
	}
	mover.Pos = pos(120, 0)
	m.Update([]aoi.Entity{listener, mover}, []uint32{1})
	if !m.Contains(1, 2) {
		t.Fatal("re-entered entity must be subscribed again")
	}
}

func TestAOI64mGridAcrossCellBoundaries(t *testing.T) {
	m := newManager(t, nil)
	// Listener near a negative-cell boundary and entities in neighbouring
	// cells; floor-based grid coordinates must still find them.
	listener := aoi.Entity{ID: 1, Pos: pos(-63, -63)}
	m.Update([]aoi.Entity{
		listener,
		{ID: 2, Pos: pos(-65, -65)},
		{ID: 3, Pos: pos(60, -63)},
		{ID: 4, Pos: pos(-200, -200)},
	}, []uint32{1})
	if !m.Contains(1, 2) || !m.Contains(1, 3) {
		t.Fatalf("nearby entities across grid cells missing: %v", m.Subscriptions(1))
	}
	if m.Contains(1, 4) {
		t.Fatalf("far entity at -200,-200 should be outside 128m AOI: %v", m.Subscriptions(1))
	}
}

func TestAOINearFarRateTiers(t *testing.T) {
	m := newManager(t, nil)
	listener := aoi.Entity{ID: 1, Pos: pos(0, 0)}
	far := aoi.Entity{ID: 2, Pos: pos(100, 0)}
	m.Update([]aoi.Entity{listener, far}, []uint32{1})
	if m.IsNear(1) {
		t.Fatal("listener with only a far entity must be in far tier")
	}
	if m.SnapshotInterval(1) != 6 {
		t.Fatalf("far interval = %d, want 6 (10Hz @60)", m.SnapshotInterval(1))
	}
	if m.ShouldSend(1, 3) {
		t.Fatal("far listener should not send at tick 3")
	}
	if !m.ShouldSend(1, 6) {
		t.Fatal("far listener should send at tick 6")
	}

	near := aoi.Entity{ID: 3, Pos: pos(64, 0)}
	m.Update([]aoi.Entity{listener, far, near}, []uint32{1})
	if !m.IsNear(1) {
		t.Fatal("listener with entity at 64m must be in near tier")
	}
	if m.SnapshotInterval(1) != 3 {
		t.Fatalf("near interval = %d, want 3 (20Hz @60)", m.SnapshotInterval(1))
	}
	if !m.ShouldSend(1, 3) || !m.ShouldSend(1, 6) {
		t.Fatal("near listener should send at ticks 3 and 6")
	}
	if m.ShouldSend(1, 4) {
		t.Fatal("near listener should not send at tick 4")
	}
}

func TestAOIAlwaysSendNotClippedByDistance(t *testing.T) {
	cfg := aoi.DefaultConfig()
	cfg.AlwaysSend = func(listenerID uint32) []uint32 {
		if listenerID == 1 {
			return []uint32{99}
		}
		return nil
	}
	m, err := aoi.New(cfg)
	if err != nil {
		t.Fatalf("aoi.New: %v", err)
	}
	listener := aoi.Entity{ID: 1, Pos: pos(0, 0)}
	remote := aoi.Entity{ID: 99, Pos: pos(900, 900)}
	m.Update([]aoi.Entity{listener, remote}, []uint32{1})
	if !m.Contains(1, 99) {
		t.Fatal("always-send entity must be subscribed despite distance")
	}
	if m.IsNear(1) {
		t.Fatal("far always-send entity must not make listener near tier")
	}
	// Always-send entities remain even when moving outside the grid query.
	remote.Pos = pos(-1200, 400)
	m.Update([]aoi.Entity{listener, remote}, []uint32{1})
	if !m.Contains(1, 99) {
		t.Fatal("always-send entity must remain after movement")
	}
}

func TestAOIAlwaysSendSelfDoesNotForceNearTier(t *testing.T) {
	cfg := aoi.DefaultConfig()
	cfg.AlwaysSend = func(listenerID uint32) []uint32 { return []uint32{listenerID} }
	m, _ := aoi.New(cfg)
	m.Update([]aoi.Entity{{ID: 1, Pos: pos(0, 0)}}, []uint32{1})
	if m.IsNear(1) {
		t.Fatal("self-only listener should stay in far tier")
	}
}

func TestAOIRemoveListenerAndEntityCleanup(t *testing.T) {
	m := newManager(t, nil)
	m.Update([]aoi.Entity{{ID: 1, Pos: pos(0, 0)}, {ID: 2, Pos: pos(10, 0)}}, []uint32{1})
	if !m.Contains(1, 2) {
		t.Fatal("expected subscription")
	}
	m.Update([]aoi.Entity{{ID: 1, Pos: pos(0, 0)}}, []uint32{1})
	if m.Contains(1, 2) {
		t.Fatal("removed entity must be dropped from subscriptions")
	}
	m.RemoveListener(1)
	if got := m.Subscriptions(1); len(got) != 0 {
		t.Fatalf("subscriptions after RemoveListener = %v", got)
	}
}

func TestAOIConfigValidation(t *testing.T) {
	if _, err := aoi.New(aoi.Config{CellSize: -1}); err == nil {
		t.Fatal("negative cell size must be rejected")
	}
	if _, err := aoi.New(aoi.Config{NearHz: 100, TickRate: 60}); err == nil {
		t.Fatal("rate above tick rate must be rejected")
	}
	cfg, err := (aoi.Config{}).Normalize()
	if err != nil {
		t.Fatalf("default normalize: %v", err)
	}
	if cfg.CellSize != 64 || cfg.Radius != 128 || cfg.Hysteresis != 16 || cfg.NearHz != 20 || cfg.FarHz != 10 {
		t.Fatalf("unexpected defaults: %+v", cfg)
	}
}
