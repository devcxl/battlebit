package room

import (
	"errors"
	"math"
	"os"
	"testing"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/rules"
)

func readFile(path string) ([]byte, error) { return os.ReadFile(path) }

func syntheticRulesWorld(t *testing.T, size float64, points []mapbake.ControlPoint) *mapcollision.World {
	t.Helper()
	const resolution = 2.0
	samples := int(math.Round(size/resolution)) + 1
	pkg := mapbake.CollisionPackage{
		FormatVersion: mapbake.FormatVersion,
		MapID:         "synthetic-rules",
		Terrain: mapbake.BakedTerrain{
			Size: size, Resolution: resolution, SamplesPerSide: samples,
			Heights: make([]float64, samples*samples),
		},
		Bounds:        mapbake.Box3{Min: mapbake.Vec3{-size / 2, -100, -size / 2}, Max: mapbake.Vec3{size / 2, 100, size / 2}},
		PlayableSize:  size,
		SpatialHash:   mapbake.SpatialHashInfo{CellSize: 8},
		ControlPoints: points,
		SpawnZones:    flatSpawns(),
	}
	pkg.ContentHash = mapbake.ContentHashOfCollisionPackage(pkg)
	w, err := mapcollision.NewWorld(pkg)
	if err != nil {
		t.Fatalf("NewWorld: %v", err)
	}
	return w
}

func newRulesRoom(t *testing.T, points []mapbake.ControlPoint, mutate func(*Config)) *Room {
	t.Helper()
	world := syntheticRulesWorld(t, 200, points)
	return newTestRoom(t, world, 1, func(c *Config) {
		c.TickRate = 10
		c.Rules = rules.Config{
			InitialTickets:               100,
			MatchDurationSeconds:         100,
			TicketBleedPerPointPerSecond: 0.5,
			DeathTicketCost:              1,
			CaptureRatePerSecond:         1,
			ExtraPlayerCaptureBonus:      0.5,
			MaxCaptureSpeedMultiplier:    2,
			RespawnDelaySeconds:          0.1, // 1 tick @10Hz
			TieRule:                      rules.TieRuleDraw,
		}
		if mutate != nil {
			mutate(c)
		}
	})
}

func teleport(t *testing.T, r *Room, id uint32, x, z float64) {
	t.Helper()
	y := r.World().HeightAt(x, z)
	if !r.TeleportPlayer(id, mapbake.Vec3{x, y, z}, 0, 0) {
		t.Fatalf("TeleportPlayer(%d) failed", id)
	}
}

func TestRoomCaptureRollbackThenReverse(t *testing.T) {
	r := newRulesRoom(t, []mapbake.ControlPoint{
		{ID: "A", Name: "A", Position: mapbake.Vec3{0, 0, 0}, Radius: 10},
	}, nil)
	blue, err := r.Join()
	if err != nil {
		t.Fatal(err)
	}
	red, err := r.Join()
	if err != nil {
		t.Fatal(err)
	}
	teleport(t, r, blue, 0, 0)
	teleport(t, r, red, 40, 40)
	r.Step()
	r.Step()
	if pt := r.MatchPoints()[0]; math.Abs(pt.Progress-0.2) > 1e-6 || pt.ProgressTeam != rules.TeamBlue || pt.Owner != rules.TeamNeutral {
		t.Fatalf("after blue ticks: %+v", pt)
	}
	// Blue leaves; red enters and must roll back to 0 before reversing.
	teleport(t, r, blue, 40, -40)
	teleport(t, r, red, 0, 0)
	r.Step()
	if pt := r.MatchPoints()[0]; math.Abs(pt.Progress-0.1) > 1e-6 || pt.ProgressTeam != rules.TeamBlue {
		t.Fatalf("rollback tick 1: %+v", pt)
	}
	r.Step()
	if pt := r.MatchPoints()[0]; pt.Progress != 0 || pt.ProgressTeam != rules.TeamNeutral {
		t.Fatalf("rollback tick 2: %+v", pt)
	}
	r.Step()
	if pt := r.MatchPoints()[0]; math.Abs(pt.Progress-0.1) > 1e-6 || pt.ProgressTeam != rules.TeamRed {
		t.Fatalf("reverse tick: %+v", pt)
	}
	for i := 0; i < 20 && r.MatchPoints()[0].Owner != rules.TeamRed; i++ {
		r.Step()
	}
	if pt := r.MatchPoints()[0]; pt.Owner != rules.TeamRed || pt.Progress != 0 {
		t.Fatalf("final point = %+v, want red owned", pt)
	}
}

func TestRoomSpawnLockAndRespawnRequest(t *testing.T) {
	r := newRulesRoom(t, []mapbake.ControlPoint{
		{ID: "B", Name: "B", Position: mapbake.Vec3{50, 0, 0}, Radius: 10, InitialOwner: "blue"},
	}, nil)
	blue, _ := r.Join()
	red, _ := r.Join()
	teleport(t, r, blue, 0, 0)
	teleport(t, r, red, 50, 0)
	r.Step()
	if !r.MatchPoints()[0].SpawnLocked {
		t.Fatal("enemy inside point must lock spawn")
	}
	options := r.SpawnOptions(TeamBlue)
	lockedFound := false
	for _, opt := range options {
		if opt.ID == "cp:B" {
			lockedFound = true
			if !opt.Locked || opt.Available {
				t.Fatalf("locked spawn option = %+v", opt)
			}
		}
	}
	if !lockedFound {
		t.Fatalf("owned point spawn option missing: %+v", options)
	}

	// Down blue, then give up: final death deducts 1 ticket and starts respawn cooldown.
	r.SetPlayerVitals(blue, 0, 0)
	r.Step()
	// Downed alone does not deduct a ticket.
	if res := r.MatchResult(); math.Abs(res.BlueTickets-100) > 1e-6 {
		t.Fatalf("blue tickets while downed = %v, want 100", res.BlueTickets)
	}
	if err := r.RequestMedicalAction(blue, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("GiveUp: %v", err)
	}
	r.Step()
	if res := r.MatchResult(); math.Abs(res.BlueTickets-99) > 1e-6 {
		t.Fatalf("blue tickets = %v, want 99", res.BlueTickets)
	}
	if err := r.RequestRespawn(blue, "base"); !errors.Is(err, ErrRespawnCooldown) {
		t.Fatalf("early respawn err = %v, want ErrRespawnCooldown", err)
	}
	r.Step() // cooldown elapsed (1 tick), red still locks B
	if err := r.RequestRespawn(blue, "cp:B"); !errors.Is(err, ErrSpawnLocked) {
		t.Fatalf("locked respawn err = %v, want ErrSpawnLocked", err)
	}
	if err := r.RequestRespawn(blue, "cp:nope"); !errors.Is(err, ErrInvalidSpawn) {
		t.Fatalf("invalid spawn err = %v, want ErrInvalidSpawn", err)
	}
	// Red leaves: unlock, respawn at cp:B succeeds.
	teleport(t, r, red, -50, 0)
	r.Step()
	if err := r.RequestRespawn(blue, "cp:B"); err != nil {
		t.Fatalf("respawn at unlocked cp:B: %v", err)
	}
	state, _ := r.CombatPlayerState(blue)
	if state.Dead || state.Health != 100 || state.Armor != 0 {
		t.Fatalf("respawned state = %+v", state)
	}
	pos, _ := r.Position(blue)
	if math.Abs(pos[0]-50) > 1e-6 || math.Abs(pos[2]) > 1e-6 {
		t.Fatalf("respawn pos = %+v, want point B center", pos)
	}
	if err := r.RequestRespawn(blue, "base"); !errors.Is(err, ErrNotDead) {
		t.Fatalf("alive respawn err = %v, want ErrNotDead", err)
	}
	counts := r.RespawnRejectCounts()
	if counts["cooldown"] != 1 || counts["spawn_locked"] != 1 || counts["invalid_spawn"] != 1 || counts["not_dead"] != 1 {
		t.Fatalf("respawn reject counts = %+v", counts)
	}
	if len(r.RespawnRejectLog()) != 4 {
		t.Fatalf("respawn reject log len = %d, want 4", len(r.RespawnRejectLog()))
	}
	// Events queued for the next AOI flush include PlayerSpawned and Denials.
	frames := r.Step()
	events := decodeEvents(t, frames)
	seenSpawn, seenDenied := false, false
	for _, ev := range events {
		if ev.Kind == protocol.EventPlayerSpawned && ev.ActorID == blue && ev.Text == "cp:B" {
			seenSpawn = true
		}
		if ev.Kind == protocol.EventRespawnDenied && ev.ActorID == blue {
			seenDenied = true
		}
	}
	if !seenSpawn || !seenDenied {
		t.Fatalf("missing spawn/denied events: %+v", events)
	}
}

func TestRoomMatchTimeTieAndEndBroadcast(t *testing.T) {
	r := newRulesRoom(t, []mapbake.ControlPoint{
		{ID: "A", Radius: 10, InitialOwner: "blue"},
		{ID: "B", Radius: 10, InitialOwner: "red"},
	}, func(c *Config) {
		c.Rules.MatchDurationSeconds = 0.3 // 3 ticks @10Hz
		c.Rules.InitialTickets = 10
	})
	blue, _ := r.Join()
	red, _ := r.Join()
	teleport(t, r, blue, 60, 60)
	teleport(t, r, red, -60, -60)
	var lastFrames []Outbound
	for i := 0; i < 3; i++ {
		lastFrames = r.Step()
	}
	res := r.MatchResult()
	if res.Status != rules.StatusFinished || res.Winner != rules.TeamNeutral || res.Reason != "time_limit_tie" {
		t.Fatalf("result = %+v, want time_limit_tie draw", res)
	}
	events := decodeEvents(t, lastFrames)
	foundEnd := false
	for _, ev := range events {
		if ev.Kind == protocol.EventMatchEnded && ev.Text == "time_limit_tie" && ev.ActorID == 0 {
			foundEnd = true
		}
	}
	if !foundEnd {
		t.Fatalf("missing MatchEnded event: %+v", events)
	}
	foundState := false
	for _, f := range lastFrames {
		if protocol.MessageTypeOf(f.Data) != protocol.MessageMatchState || f.PlayerID != blue {
			continue
		}
		ms, err := protocol.DecodeMatchState(f.Data)
		if err != nil {
			t.Fatalf("decode match state: %v", err)
		}
		if ms.Status == protocol.MatchStatusFinished && ms.Reason == "time_limit_tie" && ms.Winner == 0 && len(ms.Points) == 2 {
			foundState = true
		}
	}
	if !foundState {
		t.Fatal("missing finished MatchState frame with points")
	}
	// Match finished: respawn requests are rejected.
	r.SetPlayerVitals(blue, 0, 0)
	_ = r.RequestMedicalAction(blue, protocol.MedicalActionGiveUp, 0)
	if err := r.RequestRespawn(blue, "base"); !errors.Is(err, ErrMatchFinished) {
		t.Fatalf("finished respawn err = %v, want ErrMatchFinished", err)
	}
}

func TestRoomMatchTicketsDepletedWinnerAndRespawnState(t *testing.T) {
	r := newRulesRoom(t, nil, func(c *Config) {
		c.Rules.InitialTickets = 2
		c.Rules.RespawnDelaySeconds = 0.2 // 2 ticks
	})
	blue, _ := r.Join()
	red, _ := r.Join()
	teleport(t, r, blue, 0, 0)
	teleport(t, r, red, 30, 30)
	r.SetPlayerVitals(blue, 0, 0)
	_ = r.RequestMedicalAction(blue, protocol.MedicalActionGiveUp, 0)
	frames := r.Step()
	ms, ok := r.MatchStateForPlayer(blue)
	if !ok {
		t.Fatal("MatchStateForPlayer failed")
	}
	if !ms.Dead || ms.RespawnRemainingMs == 0 || ms.CanRespawn {
		t.Fatalf("dead match state = %+v", ms)
	}
	optionsFound := false
	for _, sp := range ms.Spawns {
		if sp.ID == "base" && sp.Available {
			optionsFound = true
		}
	}
	if !optionsFound {
		t.Fatalf("base spawn option missing: %+v", ms.Spawns)
	}
	_ = frames
	// Wait out cooldown, respawn, die again -> blue tickets 0 -> red wins.
	r.Step()
	r.Step()
	if err := r.RequestRespawn(blue, "base"); err != nil {
		t.Fatalf("respawn: %v", err)
	}
	r.Step()
	r.SetPlayerVitals(blue, 0, 0)
	_ = r.RequestMedicalAction(blue, protocol.MedicalActionGiveUp, 0)
	frames = r.Step()
	res := r.MatchResult()
	if res.Status != rules.StatusFinished || res.Winner != rules.TeamRed || res.Reason != "tickets_depleted" {
		t.Fatalf("result = %+v, want red tickets_depleted", res)
	}
	events := decodeEvents(t, frames)
	found := false
	for _, ev := range events {
		if ev.Kind == protocol.EventMatchEnded && ev.ActorID == uint32(TeamRed) && ev.Text == "tickets_depleted" {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing tickets_depleted MatchEnded: %+v", events)
	}
}

func TestRoomRulesReadControlPointsFromMapPackages(t *testing.T) {
	cases := []struct {
		mapID       string
		wantPoints  int
		wantBlueOwn string
		wantRedOwn  string
		wantNeutral int
	}{
		{mapID: "training-400m", wantPoints: 3, wantNeutral: 3},
		{mapID: "saltline-2km", wantPoints: 5, wantBlueOwn: "A", wantRedOwn: "E", wantNeutral: 3},
	}
	for _, tc := range cases {
		t.Run(tc.mapID, func(t *testing.T) {
			path := FindMapPath(tc.mapID)
			if path == "" {
				t.Fatalf("map %s not found", tc.mapID)
			}
			data, err := readFile(path)
			if err != nil {
				t.Fatalf("read %s: %v", path, err)
			}
			world, err := mapcollision.LoadCollision(data)
			if err != nil {
				t.Fatalf("load collision: %v", err)
			}
			r, err := New(Config{Name: "map-rules", World: world})
			if err != nil {
				t.Fatalf("New: %v", err)
			}
			points := r.MatchPoints()
			if len(points) != tc.wantPoints {
				t.Fatalf("points = %d, want %d", len(points), tc.wantPoints)
			}
			blueOwned, redOwned, neutral := 0, 0, 0
			for _, pt := range points {
				switch pt.Owner {
				case rules.TeamBlue:
					blueOwned++
					if tc.wantBlueOwn != "" && pt.ID != tc.wantBlueOwn {
						t.Fatalf("blue owned point = %s, want %s", pt.ID, tc.wantBlueOwn)
					}
				case rules.TeamRed:
					redOwned++
					if tc.wantRedOwn != "" && pt.ID != tc.wantRedOwn {
						t.Fatalf("red owned point = %s, want %s", pt.ID, tc.wantRedOwn)
					}
				default:
					neutral++
				}
			}
			if neutral != tc.wantNeutral || (tc.wantBlueOwn != "" && blueOwned != 1) || (tc.wantRedOwn != "" && redOwned != 1) {
				t.Fatalf("owners blue=%d red=%d neutral=%d, want %s/%s/%d", blueOwned, redOwned, neutral, tc.wantBlueOwn, tc.wantRedOwn, tc.wantNeutral)
			}
			// Spawn options: base + owned control point (saltline A is blue owned).
			opts := r.SpawnOptions(TeamBlue)
			if len(opts) < 1 || opts[0].ID != "base" || !opts[0].Available {
				t.Fatalf("blue spawn options = %+v", opts)
			}
			if tc.wantBlueOwn != "" {
				found := false
				for _, opt := range opts {
					if opt.ID == "cp:"+tc.wantBlueOwn && opt.Kind == SpawnKindControlPoint {
						found = true
					}
				}
				if !found {
					t.Fatalf("blue owned point spawn option missing: %+v", opts)
				}
			}
			// Map points configure initial tickets/time defaults.
			res := r.MatchResult()
			if res.BlueTickets != 500 || res.RedTickets != 500 || res.DurationSeconds != 1800 {
				t.Fatalf("default match result = %+v", res)
			}
		})
	}
}

func TestRoomBaseSpawnDeterministic(t *testing.T) {
	r := newRulesRoom(t, nil, nil)
	id, _ := r.Join()
	r.SetPlayerVitals(id, 0, 0)
	_ = r.RequestMedicalAction(id, protocol.MedicalActionGiveUp, 0)
	r.Step()
	if err := r.RequestRespawn(id, "base"); !errors.Is(err, ErrRespawnCooldown) {
		t.Fatalf("expected cooldown, got %v", err)
	}
	r.Step()
	if err := r.RequestRespawn(id, "base"); err != nil {
		t.Fatalf("respawn failed: %v", err)
	}
	pos1, _ := r.Position(id)
	// New identical room/player must resolve to the same deterministic pose.
	r2 := newRulesRoom(t, nil, nil)
	id2, _ := r2.Join()
	teleport(t, r2, id2, 0, 0)
	r2.SetPlayerVitals(id2, 0, 0)
	_ = r2.RequestMedicalAction(id2, protocol.MedicalActionGiveUp, 0)
	r2.Step()
	r2.Step()
	if err := r2.RequestRespawn(id2, "base"); err != nil {
		t.Fatalf("respawn 2 failed: %v", err)
	}
	pos2, _ := r2.Position(id2)
	if pos1 != pos2 {
		t.Fatalf("base respawn nondeterministic: %v vs %v", pos1, pos2)
	}
}
