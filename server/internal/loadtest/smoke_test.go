package loadtest_test

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/loadtest"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

type smokeEnv struct {
	srv     *game.Server
	httpSrv *httptest.Server
	wsURL   string
	priv    string
}

func newSmokeEnv(t *testing.T, bots int) *smokeEnv {
	t.Helper()
	priv, pub, err := loadtest.GenerateKeyPair()
	if err != nil {
		t.Fatalf("GenerateKeyPair: %v", err)
	}
	verifier, err := auth.NewTokenVerifier(pub, auth.JWTIssuer)
	if err != nil {
		t.Fatalf("NewTokenVerifier: %v", err)
	}
	poolCfg := game.DefaultRoomPoolConfig()
	poolCfg.Template.MaxPlayers = 32
	poolCfg.Template.InitialRooms = 1
	poolCfg.Template.MaxRooms = 1
	poolCfg.Template.FullPolicy = game.FullPolicyQueue
	poolCfg.Template.Bots = bots
	poolCfg.Template.EmptyReclaimDelay = 2 * time.Second
	srv, err := game.NewServer(game.Config{
		Verifier:          verifier,
		Limits:            game.DefaultLimits(),
		HandshakeTimeout:  2 * time.Second,
		HeartbeatInterval: time.Second,
		IdleTimeout:       10 * time.Second,
		MaxSessions:       64,
		WriteTimeout:      2 * time.Second,
		RoomPool:          poolCfg,
		ServiceToken:      servicetoken.DefaultDevToken,
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	httpSrv := httptest.NewServer(srv.Router())
	wsURL := "ws" + strings.TrimPrefix(httpSrv.URL, "http") + "/ws"
	t.Cleanup(func() {
		_ = srv.Close()
		httpSrv.Close()
	})
	return &smokeEnv{srv: srv, httpSrv: httpSrv, wsURL: wsURL, priv: priv}
}

func TestSmoke32ConcurrentClients(t *testing.T) {
	env := newSmokeEnv(t, 0)

	duration := 3 * time.Second
	if v := strings.TrimSpace(os.Getenv("BATTLEBIT_SMOKE_DURATION")); v != "" {
		if d, err := time.ParseDuration(v); err == nil && d > 0 {
			duration = d
		}
	}

	// Check internal endpoint auth and pprof gating before the load phase.
	resp, err := http.Get(env.httpSrv.URL + "/internal/stats")
	if err != nil {
		t.Fatalf("stats request: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("unauthenticated /internal/stats status = %d, want 401", resp.StatusCode)
	}
	req, _ := http.NewRequest(http.MethodGet, env.httpSrv.URL+"/internal/stats", nil)
	req.Header.Set(servicetoken.Header, servicetoken.DefaultDevToken)
	resp, err = http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("authorized stats request: %v", err)
	}
	var probe game.ServerStats
	if err := json.NewDecoder(resp.Body).Decode(&probe); err != nil {
		t.Fatalf("decode stats: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK || probe.RoomCount != 1 {
		t.Fatalf("authorized stats status=%d rooms=%d", resp.StatusCode, probe.RoomCount)
	}
	pprofReq, _ := http.NewRequest(http.MethodGet, env.httpSrv.URL+"/internal/debug/pprof/", nil)
	pprofReq.Header.Set(servicetoken.Header, servicetoken.DefaultDevToken)
	pprofResp, err := http.DefaultClient.Do(pprofReq)
	if err != nil {
		t.Fatalf("pprof request: %v", err)
	}
	_, _ = io.ReadAll(io.LimitReader(pprofResp.Body, 1024))
	_ = pprofResp.Body.Close()
	if pprofResp.StatusCode != http.StatusOK {
		t.Fatalf("authorized pprof status = %d, want 200", pprofResp.StatusCode)
	}

	tokens, err := loadtest.NewKeyTokenProvider(env.priv, auth.JWTIssuer, time.Hour)
	if err != nil {
		t.Fatalf("NewKeyTokenProvider: %v", err)
	}
	limits := loadtest.DefaultBudgetLimits()
	// The smoke test runs the gateway and 32 clients in the same process, so
	// process-wide CPU includes client work; tick latency and memory/egress are
	// asserted here, while per-room CPU is validated by the external-process
	// loadtest script/report.
	limits.MaxCPUCores = 0
	runner, err := loadtest.NewRunner(loadtest.Config{
		Mode:          "headless",
		Transport:     "ws",
		URL:           env.wsURL,
		RoomID:        "room-1",
		Clients:       32,
		Duration:      duration,
		InputHz:       20,
		ClientVersion: "smoke-test",
		Tokens:        tokens,
		Stats: loadtest.FuncStatsSource{Fn: func(context.Context) (*game.ServerStats, error) {
			st := env.srv.CollectStats()
			return &st, nil
		}},
		SampleInterval: 500 * time.Millisecond,
		BudgetLimits:   limits,
	})
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	baseline := runtime.NumGoroutine()
	report, err := runner.Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if report.ClientsPeak != 32 {
		t.Fatalf("clients peak = %d, want 32", report.ClientsPeak)
	}
	if len(report.Client.AssignedRooms) != 1 || report.Client.AssignedRooms[0] != "room-1" {
		t.Fatalf("assigned rooms = %v, want [room-1]", report.Client.AssignedRooms)
	}
	if report.Client.InputsSent == 0 || report.Client.SnapshotsReceived == 0 {
		t.Fatalf("client activity missing: inputs=%d snapshots=%d", report.Client.InputsSent, report.Client.SnapshotsReceived)
	}
	if report.Client.DecodeErrors != 0 || report.Client.Errors != 0 || report.Client.Reconnects != 0 {
		t.Fatalf("client errors: decode=%d errors=%d reconnects=%d first=%q", report.Client.DecodeErrors, report.Client.Errors, report.Client.Reconnects, report.Client.FirstError)
	}
	if report.Client.InputLatencyMs.Count == 0 || report.Client.InputLatencyMs.P95Ms <= 0 {
		t.Fatalf("input latency stats missing: %+v", report.Client.InputLatencyMs)
	}
	if !report.Server.Available {
		t.Fatal("server stats unavailable")
	}
	if report.Server.TickP95Ms <= 0 || report.Server.TickP95Ms > 50 {
		t.Fatalf("tick p95 = %.3f ms, want (0, 50]", report.Server.TickP95Ms)
	}
	if report.Server.SnapshotMaxBytes == 0 {
		t.Fatal("snapshot max bytes is 0")
	}
	if !report.Budget.Evaluated || !report.Budget.Pass {
		t.Fatalf("budget failed: %+v", report.Budget)
	}
	if !report.Stability.Evaluated || !report.Stability.Pass {
		t.Fatalf("stability failed: %+v", report.Stability)
	}

	// Session/room cleanup and no goroutine leak after all clients closed.
	deadline := time.Now().Add(3 * time.Second)
	for {
		st := env.srv.SnapshotStats()
		if st.ActiveSessions == 0 && st.RoomPlayers == 0 && runtime.NumGoroutine() <= baseline+16 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("cleanup timeout: stats=%+v goroutines=%d baseline=%d", st, runtime.NumGoroutine(), baseline)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestRoomSimModeRunsInRoomBots(t *testing.T) {
	env := newSmokeEnv(t, 16)
	runner, err := loadtest.NewRunner(loadtest.Config{
		Mode:     "room-sim",
		SimBots:  16,
		Duration: 400 * time.Millisecond,
		Stats: loadtest.FuncStatsSource{Fn: func(context.Context) (*game.ServerStats, error) {
			st := env.srv.CollectStats()
			return &st, nil
		}},
		SampleInterval: 100 * time.Millisecond,
		BudgetLimits:   loadtest.DefaultBudgetLimits(),
		AuthMode:       "none",
	})
	if err != nil {
		t.Fatalf("NewRunner: %v", err)
	}
	report, err := runner.Run(context.Background())
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if report.SimBots != 16 {
		t.Fatalf("report sim bots = %d, want 16", report.SimBots)
	}
	if len(report.Server.RoomsLast) != 1 {
		t.Fatalf("rooms last = %+v, want 1 room", report.Server.RoomsLast)
	}
	room := report.Server.RoomsLast[0]
	if room.Bots != 16 || room.Players != 0 {
		t.Fatalf("room bots=%d players=%d, want bots=16 players=0", room.Bots, room.Players)
	}
	if room.Tick == 0 || room.TickMs.Count == 0 || room.TickMs.P95Ms <= 0 {
		t.Fatalf("bot room did not tick: %+v", room)
	}
	if room.Inputs == 0 {
		t.Fatal("bot inputs were not accepted")
	}
	if report.Server.ActiveSessionsLast != 0 {
		t.Fatalf("active sessions = %d, want 0 in room-sim", report.Server.ActiveSessionsLast)
	}
}
