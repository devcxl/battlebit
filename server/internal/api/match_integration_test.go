package api

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/matches"
)

// TestMatchRecordsIntegrationFlow exercises the real Compose stack
// (Caddy + api + game + mysql): register/login, join the game gateway, wait
// for a short match to finish, confirm the game service reported it and the
// api persisted it, and verify /api/me/stats + /api/players/{id}/stats.
//
// Enable with BATTLEBIT_API_URL=https://localhost and a Compose stack started
// with a short GAME_MATCH_DURATION_SECONDS (e.g. 8). BATTLEBIT_MATCH_WAIT
// overrides the wait timeout (default 180s).
func TestMatchRecordsIntegrationFlow(t *testing.T) {
	baseURL := strings.TrimRight(os.Getenv("BATTLEBIT_API_URL"), "/")
	if baseURL == "" {
		t.Skip("set BATTLEBIT_API_URL to run Compose integration test")
	}
	clientHTTP := &http.Client{Transport: &http.Transport{
		TLSClientConfig: &tls.Config{InsecureSkipVerify: true}, // self-signed Caddy local CA
	}, Timeout: 10 * time.Second}
	waitTimeout := 180 * time.Second
	if raw := os.Getenv("BATTLEBIT_MATCH_WAIT"); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			waitTimeout = d
		}
	}

	suffix := fmt.Sprintf("%012d_%03d", time.Now().UnixNano()%1_000_000_000_000, time.Now().Nanosecond()%1000)
	username := "mt_" + suffix
	nickname := "MT" + suffix
	password := "Passw0rd123"
	status, body, _ := integrationJSON(t, clientHTTP, baseURL, http.MethodPost, "/api/auth/register",
		map[string]string{"username": username, "password": password, "nickname": nickname}, "", nil)
	if status != http.StatusCreated {
		t.Fatalf("register status=%d body=%s", status, body)
	}
	status, body, _ = integrationJSON(t, clientHTTP, baseURL, http.MethodPost, "/api/auth/login",
		map[string]string{"username": username, "password": password}, "", nil)
	if status != http.StatusOK {
		t.Fatalf("login status=%d body=%s", status, body)
	}
	var login struct {
		AccessToken string `json:"accessToken"`
		User        struct {
			ID       string `json:"id"`
			Nickname string `json:"nickname"`
		} `json:"user"`
	}
	if err := json.Unmarshal(body, &login); err != nil || login.AccessToken == "" {
		t.Fatalf("decode login: %v body=%s", err, body)
	}
	if _, err := strconv.ParseInt(login.User.ID, 10, 64); err != nil {
		t.Fatalf("invalid user id %q: %v", login.User.ID, err)
	}

	// Unauthenticated /api/me/stats must be rejected.
	status, _, _ = integrationJSON(t, clientHTTP, baseURL, http.MethodGet, "/api/me/stats", nil, "", nil)
	if status != http.StatusUnauthorized {
		t.Fatalf("unauth me/stats status=%d, want 401", status)
	}
	// New user stats are empty.
	status, body, _ = integrationJSON(t, clientHTTP, baseURL, http.MethodGet, "/api/me/stats", nil, login.AccessToken, nil)
	if status != http.StatusOK {
		t.Fatalf("initial me/stats status=%d body=%s", status, body)
	}
	var initial struct {
		UserID        string                `json:"userId"`
		Nickname      string                `json:"nickname"`
		Summary       matches.Summary       `json:"summary"`
		RecentMatches []matches.RecentMatch `json:"recentMatches"`
	}
	if err := json.Unmarshal(body, &initial); err != nil {
		t.Fatalf("decode initial stats: %v body=%s", err, body)
	}
	if initial.Summary.Matches != 0 {
		t.Fatalf("new user matches = %d, want 0", initial.Summary.Matches)
	}

	// Join the gateway through Caddy /ws and stay idle until the short match
	// finishes; the game service reports the result to the api automatically.
	wsURL := strings.Replace(baseURL, "https://", "wss://", 1)
	wsURL = strings.Replace(wsURL, "http://", "ws://", 1) + "/ws"
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	gameClient, err := client.DialWebSocket(ctx, wsURL, client.Options{
		AccessToken:   login.AccessToken,
		ClientVersion: "integration-test",
		TLSConfig:     &tls.Config{InsecureSkipVerify: true},
	})
	cancel()
	if err != nil {
		t.Fatalf("dial gateway %s: %v", wsURL, err)
	}
	defer gameClient.Close()
	if !gameClient.Ack().Accepted {
		t.Fatalf("handshake rejected: %+v", gameClient.Ack())
	}
	// Drain frames so heartbeat replies keep flowing until match settlement.
	drainCtx, stopDrain := context.WithCancel(context.Background())
	defer stopDrain()
	go func() {
		for {
			_, err := gameClient.Recv(drainCtx)
			if err != nil {
				return
			}
		}
	}()

	deadline := time.Now().Add(waitTimeout)
	var stats struct {
		UserID        string                `json:"userId"`
		Nickname      string                `json:"nickname"`
		Summary       matches.Summary       `json:"summary"`
		RecentMatches []matches.RecentMatch `json:"recentMatches"`
	}
	for {
		status, body, _ = integrationJSON(t, clientHTTP, baseURL, http.MethodGet, "/api/me/stats", nil, login.AccessToken, nil)
		if status == http.StatusOK {
			if err := json.Unmarshal(body, &stats); err == nil && len(stats.RecentMatches) > 0 {
				break
			}
		}
		if time.Now().After(deadline) {
			t.Fatalf("match report not persisted within %s (last status=%d body=%s)", waitTimeout, status, body)
		}
		time.Sleep(300 * time.Millisecond)
	}
	if stats.UserID != login.User.ID || stats.Nickname != nickname {
		t.Fatalf("stats identity = %+v, want id=%s nick=%s", stats, login.User.ID, nickname)
	}
	latest := stats.RecentMatches[0]
	if latest.MatchID == "" || latest.Map == "" || latest.Mode == "" || latest.DurationMs < 0 {
		t.Fatalf("incomplete persisted match: %+v", latest)
	}
	if latest.Result != "win" && latest.Result != "loss" && latest.Result != "draw" {
		t.Fatalf("invalid result %q", latest.Result)
	}
	if stats.Summary.Matches != len(stats.RecentMatches) && len(stats.RecentMatches) >= 10 {
		t.Fatalf("unexpected summary matches=%d recent=%d", stats.Summary.Matches, len(stats.RecentMatches))
	}

	// Public player stats match personal stats, idempotent query, invalid ids 404.
	status, body, _ = integrationJSON(t, clientHTTP, baseURL, http.MethodGet,
		"/api/players/"+login.User.ID+"/stats", nil, "", nil)
	if status != http.StatusOK {
		t.Fatalf("public player stats status=%d body=%s", status, body)
	}
	var publicStats struct {
		UserID        string                `json:"userId"`
		Nickname      string                `json:"nickname"`
		Summary       matches.Summary       `json:"summary"`
		RecentMatches []matches.RecentMatch `json:"recentMatches"`
	}
	if err := json.Unmarshal(body, &publicStats); err != nil || publicStats.UserID != login.User.ID {
		t.Fatalf("public player stats decode=%v body=%s", err, body)
	}
	if publicStats.Summary != stats.Summary || len(publicStats.RecentMatches) == 0 ||
		publicStats.RecentMatches[0].MatchID != latest.MatchID {
		t.Fatalf("public stats mismatch: %+v vs %+v", publicStats, stats)
	}
	for _, bad := range []string{"abc", "0", "999999999999"} {
		status, _, _ = integrationJSON(t, clientHTTP, baseURL, http.MethodGet, "/api/players/"+bad+"/stats", nil, "", nil)
		if status != http.StatusNotFound {
			t.Fatalf("player id %q status=%d, want 404", bad, status)
		}
	}
}
