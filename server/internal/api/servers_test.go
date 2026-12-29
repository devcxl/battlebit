package api

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/game"
	gameclient "github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func TestServersCacheAndResponseFields(t *testing.T) {
	var hits atomic.Int32
	gameSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/internal/rooms" {
			http.NotFound(w, r)
			return
		}
		if r.Header.Get(servicetoken.Header) != "api-secret" {
			http.Error(w, "bad token", http.StatusUnauthorized)
			return
		}
		n := hits.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"rooms": []map[string]any{
				{
					"id":         "room-1",
					"map":        "training-400m",
					"mode":       "conquest",
					"players":    3 + int(n),
					"maxPlayers": 32,
					"status":     "open",
					"queue":      2,
					"bots":       3,
				},
			},
		})
	}))
	defer gameSrv.Close()

	clock := &fakeClock{t: time.Unix(1700000000, 0)}
	router := NewRouter(fakeChecker{}, WithConfig(Config{
		ServersGameURL:  gameSrv.URL,
		ServiceToken:    "api-secret",
		ServersCacheTTL: 2 * time.Second,
		Now:             clock.Now,
	}))

	get := func() (int, []ServerInfo) {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/servers", nil))
		var body struct {
			Servers []ServerInfo `json:"servers"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		return rec.Code, body.Servers
	}

	code, servers := get()
	if code != http.StatusOK || len(servers) != 1 {
		t.Fatalf("first list code=%d servers=%+v", code, servers)
	}
	s := servers[0]
	if s.ID != "room-1" || s.Map != "training-400m" || s.Mode != "conquest" ||
		s.Players != 4 || s.MaxPlayers != 32 || s.Status != "open" || s.Queue != 2 || s.Bots != 3 {
		t.Fatalf("unexpected server fields: %+v", s)
	}
	if hits.Load() != 1 {
		t.Fatalf("hits = %d, want 1", hits.Load())
	}

	// Inside TTL: cached, game not called again.
	clock.Advance(1500 * time.Millisecond)
	code, servers = get()
	if code != http.StatusOK || len(servers) != 1 || servers[0].Players != 4 || hits.Load() != 1 {
		t.Fatalf("cached list code=%d servers=%+v hits=%d", code, servers, hits.Load())
	}

	// After TTL: refreshed from game.
	clock.Advance(time.Second)
	code, servers = get()
	if code != http.StatusOK || len(servers) != 1 || servers[0].Players != 5 || hits.Load() != 2 {
		t.Fatalf("refreshed list code=%d servers=%+v hits=%d", code, servers, hits.Load())
	}
}

func TestServersReturns503WhenGameUnavailable(t *testing.T) {
	gameSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "invalid service token", http.StatusUnauthorized)
	}))
	defer gameSrv.Close()

	router := NewRouter(fakeChecker{}, WithConfig(Config{
		ServersGameURL: gameSrv.URL,
		ServiceToken:   "wrong-token",
	}))
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/servers", nil))
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d body=%s, want 503", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "servers_unavailable") {
		t.Fatalf("unexpected body: %s", rec.Body.String())
	}
}

func TestServersRequiresJWTWhenAuthEnabled(t *testing.T) {
	gameSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get(servicetoken.Header) != "svc" {
			http.Error(w, "bad token", http.StatusUnauthorized)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"rooms": []any{}})
	}))
	defer gameSrv.Close()

	router, _ := newAuthTestRouter(t, Config{
		ServersGameURL: gameSrv.URL,
		ServiceToken:   "svc",
	})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/servers", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("without JWT status = %d, want 401", rec.Code)
	}

	rec = doJSONRequest(router, http.MethodPost, "/api/auth/register", map[string]string{
		"username": "ServerViewer", "password": "Passw0rd123", "nickname": "ServerViewer",
	}, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("register status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSONRequest(router, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "ServerViewer", "password": "Passw0rd123",
	}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("login status=%d body=%s", rec.Code, rec.Body.String())
	}
	var login struct {
		AccessToken string `json:"accessToken"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &login); err != nil || login.AccessToken == "" {
		t.Fatalf("decode login: %v body=%s", err, rec.Body.String())
	}
	req := httptest.NewRequest(http.MethodGet, "/api/servers", nil)
	req.Header.Set("Authorization", "Bearer "+login.AccessToken)
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("with JWT status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestInternalMatchesRequiresServiceToken(t *testing.T) {
	router := NewRouter(fakeChecker{}, WithConfig(Config{ServiceToken: "shared-secret"}))

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/internal/matches", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("without token status = %d, want 401", rec.Code)
	}

	req := httptest.NewRequest(http.MethodPost, "/internal/matches", nil)
	req.Header.Set("Authorization", "Bearer shared-secret")
	rec = httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("with service token but no match service status = %d, want 503", rec.Code)
	}
}

func TestServersIntegrationWithRealGameGateway(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	privMaterial := base64.StdEncoding.EncodeToString(priv.Seed())
	pubMaterial := base64.StdEncoding.EncodeToString(priv.Public().(ed25519.PublicKey))
	tm, err := auth.NewTokenManager(privMaterial, "", auth.JWTIssuer, 15*time.Minute)
	if err != nil {
		t.Fatalf("token manager: %v", err)
	}
	verifier, err := auth.NewTokenVerifier(pubMaterial, auth.JWTIssuer)
	if err != nil {
		t.Fatalf("verifier: %v", err)
	}
	store := auth.NewMemoryStore()
	svc, err := auth.NewService(store, auth.TestPasswordHasher(), tm, auth.NewSnowflake(1), 30*24*time.Hour)
	if err != nil {
		t.Fatalf("auth service: %v", err)
	}

	const token = "integration-service-token"
	gameSrv, err := game.NewServer(game.Config{
		Verifier:          verifier,
		MaxSessions:       16,
		HeartbeatInterval: time.Second,
		IdleTimeout:       5 * time.Second,
		ServiceToken:      token,
		RoomPool: game.RoomPoolConfig{
			Template: game.RoomTemplate{
				Map:        "training-400m",
				Mode:       "conquest",
				MaxPlayers: 2,
				FullPolicy: game.FullPolicyQueue,
			},
		},
	})
	if err != nil {
		t.Fatalf("game server: %v", err)
	}
	defer gameSrv.Close()
	gameHTTP := httptest.NewServer(gameSrv.Router())
	defer gameHTTP.Close()

	apiRouter := NewRouter(fakeChecker{}, WithConfig(Config{
		Auth:            svc,
		ServersGameURL:  gameHTTP.URL,
		ServiceToken:    token,
		ServersCacheTTL: 30 * time.Millisecond,
	}))
	rec := doJSONRequest(apiRouter, http.MethodPost, "/api/auth/register", map[string]string{
		"username": "IntegUser", "password": "Passw0rd123", "nickname": "IntegUser",
	}, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("register status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = doJSONRequest(apiRouter, http.MethodPost, "/api/auth/login", map[string]string{
		"username": "IntegUser", "password": "Passw0rd123",
	}, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("login status=%d body=%s", rec.Code, rec.Body.String())
	}
	var login struct {
		AccessToken string `json:"accessToken"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &login); err != nil || login.AccessToken == "" {
		t.Fatalf("decode login: %v", err)
	}

	listServers := func() []ServerInfo {
		req := httptest.NewRequest(http.MethodGet, "/api/servers", nil)
		req.Header.Set("Authorization", "Bearer "+login.AccessToken)
		rec := httptest.NewRecorder()
		apiRouter.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("servers status=%d body=%s", rec.Code, rec.Body.String())
		}
		var body struct {
			Servers []ServerInfo `json:"servers"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode servers: %v", err)
		}
		return body.Servers
	}

	servers := listServers()
	if len(servers) != 1 || servers[0].ID != "room-1" || servers[0].Players != 0 || servers[0].MaxPlayers != 2 {
		t.Fatalf("initial servers = %+v", servers)
	}

	// Headless helper exposes the same list through the API.
	apiServer := httptest.NewServer(apiRouter)
	defer apiServer.Close()
	headlessServers, err := gameclient.ListServers(context.Background(), apiServer.URL, login.AccessToken, nil)
	if err != nil {
		t.Fatalf("headless ListServers: %v", err)
	}
	if len(headlessServers) != 1 || headlessServers[0].ID != "room-1" || headlessServers[0].MaxPlayers != 2 {
		t.Fatalf("headless servers = %+v", headlessServers)
	}

	// Connect a real headless client to room-1 through the gateway.
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	wsURL := "ws" + strings.TrimPrefix(gameHTTP.URL, "http") + "/ws"
	c, err := gameclient.DialWebSocket(ctx, wsURL, gameclient.Options{
		AccessToken:   login.AccessToken,
		ClientVersion: "integration",
		RoomID:        "room-1",
	})
	if err != nil {
		t.Fatalf("dial game ws: %v", err)
	}
	defer c.Close()
	if c.Ack().RoomID != "room-1" || c.Ack().Queued {
		t.Fatalf("game ack = %+v", c.Ack())
	}
	// Wait past the cache TTL and confirm live membership is reflected.
	time.Sleep(60 * time.Millisecond)
	servers = listServers()
	if len(servers) != 1 || servers[0].Players != 1 || servers[0].Status != "open" {
		t.Fatalf("servers after join = %+v", servers)
	}
	if err := c.Close(); err != nil {
		t.Fatalf("close client: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for {
		time.Sleep(40 * time.Millisecond)
		if servers = listServers(); len(servers) == 1 && servers[0].Players == 0 && servers[0].Status == "empty" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("servers after leave = %+v", servers)
		}
	}
}
