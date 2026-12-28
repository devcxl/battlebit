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

// TestGameReportsFinishedMatchWithRetry drives a real WebSocket match to
// settlement and verifies the game service reports the match to the API with
// service-token auth, retrying transient failures without changing the payload.
func TestGameReportsFinishedMatchWithRetry(t *testing.T) {
	var mu sync.Mutex
	var attempts int32
	var received []matches.MatchReport
	var tokens []string
	var paths []string
	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := atomic.AddInt32(&attempts, 1)
		paths = append(paths, r.URL.Path)
		tokens = append(tokens, r.Header.Get(servicetoken.Header))
		var report matches.MatchReport
		if err := json.NewDecoder(r.Body).Decode(&report); err != nil {
			http.Error(w, "bad json", http.StatusBadRequest)
			return
		}
		mu.Lock()
		received = append(received, report)
		mu.Unlock()
		if n <= 2 {
			http.Error(w, "temporary outage", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"status":"created"}`))
	}))
	defer apiSrv.Close()

	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.Rules = rules.Config{
			InitialTickets:       10,
			MatchDurationSeconds: 0.4,
			TieRule:              rules.TieRuleDraw,
		}
		cfg.MatchReportURL = apiSrv.URL + "/internal/matches"
		cfg.MatchReportToken = "report-secret"
		cfg.MatchReportAttempts = 6
		cfg.MatchReportRetryBase = 5 * time.Millisecond
		cfg.MatchReportRetryMax = 20 * time.Millisecond
		cfg.MatchReportHTTPTimeout = time.Second
	})

	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer c.Close()
	ev := expectPlayerJoined(t, c)
	playerID := ev.ActorID
	sim := env.srv.RoomSimulation()
	waitFor(t, 2*time.Second, func() bool { return sim.PlayerCount() == 1 }, "player joined")
	// Record one death for the participant so stats include deaths.
	if !sim.SetPlayerVitals(playerID, 0, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	if err := sim.RequestMedicalAction(playerID, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("GiveUp: %v", err)
	}

	waitFor(t, 6*time.Second, func() bool {
		return atomic.LoadInt32(&attempts) >= 3
	}, "match report delivered after retries")
	waitFor(t, 2*time.Second, func() bool {
		st := env.srv.MatchReportStats()
		return st.Delivered == 1 && st.Retries >= 2
	}, "reporter stats")

	mu.Lock()
	defer mu.Unlock()
	if len(received) < 3 {
		t.Fatalf("received attempts = %d, want >= 3", len(received))
	}
	first := received[0]
	for _, attempt := range received {
		if attempt.MatchID == "" || attempt.MatchID != first.MatchID {
			t.Fatalf("matchId changed across retries: %+v vs %+v", attempt.MatchID, first.MatchID)
		}
		if len(attempt.Participants) != 1 || attempt.Participants[0].UserID != 42 {
			t.Fatalf("participants = %+v, want user 42", attempt.Participants)
		}
	}
	if first.Map != "training-400m" || first.Mode != "conquest" || first.Winner != 2 ||
		first.Reason != "time_limit" || first.BlueTickets != 9 || first.RedTickets != 10 ||
		first.DurationMs < 300 || first.DurationMs > 1000 {
		t.Fatalf("unexpected report header: %+v", first)
	}
	p := first.Participants[0]
	if p.Team != 1 || p.Class != "assault" || p.Deaths != 1 || p.Kills != 0 || p.Score < 0 {
		t.Fatalf("unexpected participant: %+v", p)
	}
	for i, tok := range tokens {
		if tok != "report-secret" {
			t.Fatalf("attempt %d token = %q, want report-secret", i, tok)
		}
		if paths[i] != "/internal/matches" {
			t.Fatalf("attempt %d path = %q", i, paths[i])
		}
	}
}
