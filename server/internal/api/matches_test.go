package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/matches"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

type matchTestEnv struct {
	router http.Handler
	store  *matches.MemoryStore
}

func newMatchTestEnv(t *testing.T, serviceToken string) *matchTestEnv {
	t.Helper()
	store := matches.NewMemoryStore()
	router, _ := newAuthTestRouter(t, Config{
		ServiceToken: serviceToken,
		Matches:      matches.NewService(store, auth.NewSnowflake(2)),
	})
	return &matchTestEnv{router: router, store: store}
}

func registerAndLogin(t *testing.T, router http.Handler, username, nickname string) (int64, string) {
	t.Helper()
	rec := doJSONRequest(router, http.MethodPost, "/api/auth/register", map[string]string{
		"username": username, "password": "Passw0rd123", "nickname": nickname,
	}, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("register status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": username, "password": "Passw0rd123",
	}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("login status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body struct {
		AccessToken string `json:"accessToken"`
		User        struct {
			ID       string `json:"id"`
			Nickname string `json:"nickname"`
		} `json:"user"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode login: %v", err)
	}
	id, err := strconv.ParseInt(body.User.ID, 10, 64)
	if err != nil || id <= 0 {
		t.Fatalf("user id = %q err=%v", body.User.ID, err)
	}
	return id, body.AccessToken
}

func TestInternalMatchesAuthValidationAndIdempotency(t *testing.T) {
	env := newMatchTestEnv(t, "shared-secret")
	userA, _ := registerAndLogin(t, env.router, "MatchUserA", "MatchUserA")
	userB, _ := registerAndLogin(t, env.router, "MatchUserB", "MatchUserB")

	report := matches.MatchReport{
		MatchID:     "room-1-1000",
		Map:         "training-400m",
		Mode:        "conquest",
		Winner:      1,
		Reason:      "time_limit",
		BlueTickets: 500,
		RedTickets:  480,
		DurationMs:  75000,
		StartedAt:   time.Now().UTC().Add(-75 * time.Second).Truncate(time.Millisecond),
		EndedAt:     time.Now().UTC().Truncate(time.Millisecond),
		Participants: []matches.ParticipantReport{
			{UserID: userA, Team: 1, Class: "assault", Kills: 4, Deaths: 2, Score: 900, Captures: 2},
			{UserID: userB, Team: 2, Kills: 1, Deaths: 4, Score: 100, Captures: 0},
		},
	}

	// Missing / wrong service token rejected.
	rec := doJSONRequest(env.router, http.MethodPost, "/internal/matches", report, nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("no token status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSONRequest(env.router, http.MethodPost, "/internal/matches", report, map[string]string{servicetoken.Header: "wrong"})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong token status=%d body=%s", rec.Code, rec.Body.String())
	}

	authHeader := map[string]string{servicetoken.Header: "shared-secret"}
	// Invalid parameters rejected with 400.
	bad := report
	bad.MatchID = ""
	rec = doJSONRequest(env.router, http.MethodPost, "/internal/matches", bad, authHeader)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("missing matchId status=%d body=%s", rec.Code, rec.Body.String())
	}
	bad = report
	bad.Participants = []matches.ParticipantReport{{UserID: userA, Team: 9}}
	rec = doJSONRequest(env.router, http.MethodPost, "/internal/matches", bad, authHeader)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid participant status=%d body=%s", rec.Code, rec.Body.String())
	}
	// Malformed JSON.
	req := doJSONRequest(env.router, http.MethodPost, "/internal/matches", "not-an-object", authHeader)
	if req.Code != http.StatusBadRequest {
		t.Fatalf("malformed json status=%d body=%s", req.Code, req.Body.String())
	}

	// Valid report (also accept Authorization: Bearer service token).
	rec = doJSONRequest(env.router, http.MethodPost, "/internal/matches", report, map[string]string{
		"Authorization": "Bearer shared-secret",
	})
	if rec.Code != http.StatusCreated || !strings.Contains(rec.Body.String(), `"status":"created"`) {
		t.Fatalf("create status=%d body=%s", rec.Code, rec.Body.String())
	}
	// Duplicate report returns success/exists and does not duplicate rows.
	rec = doJSONRequest(env.router, http.MethodPost, "/internal/matches", report, authHeader)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"exists"`) {
		t.Fatalf("duplicate status=%d body=%s", rec.Code, rec.Body.String())
	}
	rows, err := env.store.ListPlayerMatches(t.Context(), userA)
	if err != nil || len(rows) != 1 || rows[0].Kills != 4 {
		t.Fatalf("rows after duplicate = %+v err=%v", rows, err)
	}
}

func TestStatsEndpointsAuthAndAggregation(t *testing.T) {
	env := newMatchTestEnv(t, "shared-secret")
	userA, tokenA := registerAndLogin(t, env.router, "StatsUserA", "StatsNickA")
	userB, _ := registerAndLogin(t, env.router, "StatsUserB", "StatsNickB")

	authHeader := map[string]string{servicetoken.Header: "shared-secret"}
	now := time.Now().UTC().Truncate(time.Millisecond)
	reports := []matches.MatchReport{
		{
			MatchID: "stats-m1", Map: "training-400m", Mode: "conquest", Winner: 1,
			Reason: "time_limit", BlueTickets: 500, RedTickets: 400, DurationMs: 60000,
			StartedAt: now.Add(-2 * time.Hour), EndedAt: now.Add(-2*time.Hour + time.Minute),
			Participants: []matches.ParticipantReport{
				{UserID: userA, Team: 1, Kills: 5, Deaths: 1, Score: 750, Captures: 1},
				{UserID: userB, Team: 2, Kills: 1, Deaths: 5, Score: 100},
			},
		},
		{
			MatchID: "stats-m2", Map: "training-400m", Mode: "conquest", Winner: 2,
			Reason: "tickets_depleted", BlueTickets: 0, RedTickets: 120, DurationMs: 30000,
			StartedAt: now.Add(-time.Hour), EndedAt: now.Add(-time.Hour + 30*time.Second),
			Participants: []matches.ParticipantReport{
				{UserID: userA, Team: 1, Kills: 2, Deaths: 3, Score: 200},
			},
		},
	}
	for _, report := range reports {
		rec := doJSONRequest(env.router, http.MethodPost, "/internal/matches", report, authHeader)
		if rec.Code != http.StatusCreated {
			t.Fatalf("post %s status=%d body=%s", report.MatchID, rec.Code, rec.Body.String())
		}
	}

	// /api/me/stats requires a valid JWT.
	rec := doJSONRequest(env.router, http.MethodGet, "/api/me/stats", nil, nil)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("me stats without token status=%d", rec.Code)
	}
	rec = doJSONRequest(env.router, http.MethodGet, "/api/me/stats", nil, map[string]string{"Authorization": "Bearer bad"})
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("me stats bad token status=%d", rec.Code)
	}
	rec = doJSONRequest(env.router, http.MethodGet, "/api/me/stats", nil, map[string]string{"Authorization": "Bearer " + tokenA})
	if rec.Code != http.StatusOK {
		t.Fatalf("me stats status=%d body=%s", rec.Code, rec.Body.String())
	}
	var myStats struct {
		UserID        string                `json:"userId"`
		Nickname      string                `json:"nickname"`
		Summary       matches.Summary       `json:"summary"`
		RecentMatches []matches.RecentMatch `json:"recentMatches"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &myStats); err != nil {
		t.Fatalf("decode my stats: %v", err)
	}
	if myStats.Nickname != "StatsNickA" || myStats.UserID != strconv.FormatInt(userA, 10) {
		t.Fatalf("identity fields = %+v", myStats)
	}
	sum := myStats.Summary
	if sum.Matches != 2 || sum.Wins != 1 || sum.Losses != 1 || sum.Draws != 0 ||
		sum.Kills != 7 || sum.Deaths != 4 || sum.Score != 950 || sum.Captures != 1 {
		t.Fatalf("unexpected summary: %+v", sum)
	}
	if len(myStats.RecentMatches) != 2 || myStats.RecentMatches[0].MatchID != "stats-m2" ||
		myStats.RecentMatches[0].Result != "loss" || myStats.RecentMatches[1].MatchID != "stats-m1" ||
		myStats.RecentMatches[1].Result != "win" {
		t.Fatalf("recent matches = %+v", myStats.RecentMatches)
	}

	// /api/players/{id}/stats is a public aggregate without private fields.
	playerID := strconv.FormatInt(userA, 10)
	rec = doJSONRequest(env.router, http.MethodGet, "/api/players/"+playerID+"/stats", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("player stats status=%d body=%s", rec.Code, rec.Body.String())
	}
	var playerStats struct {
		UserID        string                `json:"userId"`
		Nickname      string                `json:"nickname"`
		Summary       matches.Summary       `json:"summary"`
		RecentMatches []matches.RecentMatch `json:"recentMatches"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &playerStats); err != nil {
		t.Fatalf("decode player stats: %v", err)
	}
	if playerStats.UserID != strconv.FormatInt(userA, 10) || playerStats.Nickname != "StatsNickA" ||
		playerStats.Summary != myStats.Summary || len(playerStats.RecentMatches) != len(myStats.RecentMatches) {
		t.Fatalf("player stats mismatch: %+v vs %+v", playerStats, myStats)
	}
	body := rec.Body.String()
	for _, forbidden := range []string{"password", "identity", "token", "refresh"} {
		if strings.Contains(strings.ToLower(body), forbidden) {
			t.Fatalf("public player stats leaked %q: %s", forbidden, body)
		}
	}

	// Invalid/missing player ids are 404.
	for _, path := range []string{
		"/api/players/abc/stats",
		"/api/players/0/stats",
		"/api/players/-5/stats",
		"/api/players/999999999999/stats",
	} {
		rec = doJSONRequest(env.router, http.MethodGet, path, nil, nil)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s status=%d body=%s, want 404", path, rec.Code, rec.Body.String())
		}
	}
}
