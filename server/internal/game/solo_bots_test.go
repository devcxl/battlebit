package game_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/matches"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/rules"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

// TestConquest256PresetBotAutoFillAndYield verifies the official 2km preset
// fills each team with 6 bots while empty, keeps the match clock paused until
// the first human joins, and yields a bot when the human takes a blue slot.
func TestConquest256PresetBotAutoFillAndYield(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool = game.DefaultConquest256RoomPoolConfig()
	})
	sim := env.srv.RoomSimulation()
	if sim == nil {
		t.Fatal("missing room simulation")
	}
	if sim.BotCount() != 12 {
		t.Fatalf("initial bot count = %d, want 12 (6 per team)", sim.BotCount())
	}
	if blue, red := sim.BotCounts(); blue != 6 || red != 6 {
		t.Fatalf("initial bot counts = %d/%d, want 6/6", blue, red)
	}
	// Empty-room auto-fill bots must not start the 30-minute match clock.
	time.Sleep(60 * time.Millisecond)
	if tick := sim.Stats().Tick; tick != 0 {
		t.Fatalf("empty room with auto-fill bots ticked to %d, want 0 before human joins", tick)
	}
	rs := fetchRooms(t, env)
	if len(rs.Rooms) != 1 || rs.Rooms[0].Status != "empty" || rs.Rooms[0].Players != 0 || rs.Rooms[0].Bots != 12 {
		t.Fatalf("unexpected empty room listing with bots: %+v", rs.Rooms)
	}

	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()
	if c.Ack().RoomID != "room-1" || c.Ack().Queued {
		t.Fatalf("ack = %+v, want assigned room-1", c.Ack())
	}
	expectPlayerJoined(t, c)
	waitFor(t, 3*time.Second, func() bool {
		return sim.PlayerCount() == 1 && sim.BotCount() == 11
	}, "human joined and blue bot yielded")
	if blue, red := sim.BotCounts(); blue != 5 || red != 6 {
		t.Fatalf("post-join bot counts = %d/%d, want 5/6", blue, red)
	}
	waitFor(t, 2*time.Second, func() bool {
		rs := fetchRooms(t, env)
		return len(rs.Rooms) == 1 && rs.Rooms[0].Players == 1 && rs.Rooms[0].Bots == 11 && rs.Rooms[0].Status == "open"
	}, "room listing reflects human + yielded bots")
	waitFor(t, time.Second, func() bool { return sim.Stats().Tick > 0 }, "room tick loop starts on human join")
}

// TestConquest256BotFillCanBeDisabled confirms BotFillPerTeam=0 restores pure
// PvP without auto-fill bots.
func TestConquest256BotFillCanBeDisabled(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool = game.DefaultConquest256RoomPoolConfig()
		cfg.RoomPool.Template.BotsPerTeam = 0
	})
	sim := env.srv.RoomSimulation()
	if sim.BotCount() != 0 {
		t.Fatalf("disabled auto-fill spawned %d bots, want 0", sim.BotCount())
	}
	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()
	expectPlayerJoined(t, c)
	waitFor(t, 2*time.Second, func() bool { return sim.PlayerCount() == 1 }, "human joined")
	if sim.BotCount() != 0 {
		t.Fatalf("bot count after human join = %d, want 0 when disabled", sim.BotCount())
	}
}

// TestSoloBotsMatchSettlesAndReportExcludesBots drives a real WebSocket solo
// match with auto-fill bots to settlement and checks the match report contains
// only account-backed humans (never bots) while bots still tick and take part
// in the authoritative match.
func TestSoloBotsMatchSettlesAndReportExcludesBots(t *testing.T) {
	var mu sync.Mutex
	var attempts int32
	var received []matches.MatchReport
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&attempts, 1)
		if r.Header.Get(servicetoken.Header) != "bot-report-token" {
			http.Error(w, "bad token", http.StatusUnauthorized)
			return
		}
		var report matches.MatchReport
		if err := json.NewDecoder(r.Body).Decode(&report); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		mu.Lock()
		received = append(received, report)
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"status":"created"}`))
	}))
	defer apiSrv.Close()

	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool = game.DefaultRoomPoolConfig()
		cfg.RoomPool.Template.BotsPerTeam = 1
		cfg.RoomPool.Template.MaxPlayers = 4
		cfg.RoomPool.Template.InitialRooms = 1
		cfg.Rules = rules.Config{
			InitialTickets:       20,
			MatchDurationSeconds: 1.2,
			RespawnDelaySeconds:  0.2,
			TieRule:              rules.TieRuleDraw,
		}
		cfg.MatchReportURL = apiSrv.URL + "/internal/matches"
		cfg.MatchReportToken = "bot-report-token"
		cfg.MatchReportAttempts = 3
		cfg.MatchReportRetryBase = 5 * time.Millisecond
		cfg.MatchReportRetryMax = 20 * time.Millisecond
		cfg.MatchReportHTTPTimeout = time.Second
	})
	sim := env.srv.RoomSimulation()
	if sim.BotCount() != 2 {
		t.Fatalf("initial bot count = %d, want 2 (1 per team)", sim.BotCount())
	}

	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()
	expectPlayerJoined(t, c)
	col := startEventCollector(c)
	defer col.close()

	waitFor(t, 2*time.Second, func() bool {
		return sim.PlayerCount() == 1 && sim.BotCount() == 1
	}, "human joined and blue bot yielded")

	waitFor(t, 6*time.Second, func() bool {
		return sim.MatchResult().Status == rules.StatusFinished
	}, "match settles with bots")

	waitFor(t, 2*time.Second, func() bool {
		st := env.srv.MatchReportStats()
		return st.Delivered == 1
	}, "match report delivered")
	waitFor(t, 2*time.Second, func() bool {
		return col.hasEvent(func(ev protocol.Event) bool { return ev.Kind == protocol.EventMatchEnded })
	}, "MatchEnded event broadcast")

	mu.Lock()
	defer mu.Unlock()
	if len(received) != 1 {
		t.Fatalf("received reports = %d, want 1", len(received))
	}
	report := received[0]
	if report.Map != "training-400m" || report.Mode != "conquest" {
		t.Fatalf("report header = %+v", report)
	}
	if len(report.Participants) != 1 || report.Participants[0].UserID != 42 {
		t.Fatalf("report participants = %+v, want only human account 42", report.Participants)
	}
	if report.DurationMs < 900 || report.DurationMs > 3000 {
		t.Fatalf("report durationMs = %d, want ~1200", report.DurationMs)
	}
	st := env.srv.CollectStats()
	if len(st.Rooms) != 1 || st.Rooms[0].Bots != 1 || st.Rooms[0].Players != 1 {
		t.Fatalf("room stats = %+v, want 1 human + 1 bot", st.Rooms)
	}
}

// TestAutoFillRoomReclaimedWhenEmpty verifies auto-fill bots do not pin an
// empty room: the pool still reclaims it after the delay once all humans
// leave (unlike explicit GAME_SIM_BOTS rooms).
func TestAutoFillRoomReclaimedWhenEmpty(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.RoomPool = game.DefaultRoomPoolConfig()
		cfg.RoomPool.Template.BotsPerTeam = 1
		cfg.RoomPool.Template.MaxPlayers = 4
		cfg.RoomPool.Template.EmptyReclaimDelay = 350 * time.Millisecond
		cfg.RoomPool.ReclaimCheckInterval = 20 * time.Millisecond
	})
	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	expectPlayerJoined(t, c)
	waitFor(t, 2*time.Second, func() bool {
		rs := fetchRooms(t, env)
		return len(rs.Rooms) == 1 && rs.Rooms[0].Players == 1 && rs.Rooms[0].Bots == 1
	}, "human joined reduced bots")
	if err := c.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}
	waitFor(t, 3*time.Second, func() bool {
		return len(fetchRooms(t, env).Rooms) == 0
	}, "empty auto-fill room reclaimed")
}
