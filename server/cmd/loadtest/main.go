package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/loadtest"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "loadtest:", err)
		os.Exit(1)
	}
}

func run() error {
	mode := flag.String("mode", "headless", "run mode: headless | room-sim | keygen")
	transport := flag.String("transport", "ws", "transport for headless mode: ws | wt")
	urlFlag := flag.String("url", "ws://127.0.0.1:8081/ws", "gateway URL (ws://host:port/ws or https://host:port/webtransport)")
	clients := flag.Int("clients", 32, "number of concurrent headless clients (or bots when -mode room-sim and -sim-bots=0)")
	clientOffset := flag.Int("client-offset", 0, "offset virtual client indices (for multi-machine runs against one room)")
	duration := flag.Duration("duration", 30*time.Second, "test duration (e.g. 30s, 30m, 24h)")
	ramp := flag.Duration("ramp", 0, "spread client joins evenly over this duration (0 = all at once)")
	inputHz := flag.Int("input-hz", 20, "per-client ClientInput send rate")
	roomID := flag.String("room", "", "official room id to join (empty = any/queue); use the same room on all machines")
	clientVersion := flag.String("client-version", "loadtest-0.1.0", "handshake client version")
	insecure := flag.Bool("insecure", false, "skip TLS verification (self-signed dev certs for WT/HTTPS)")
	disableReconnect := flag.Bool("disable-reconnect", false, "do not reconnect clients after transport errors")

	privateKey := flag.String("jwt-private-key", os.Getenv("JWT_PRIVATE_KEY"), "EdDSA JWT signing key material for local token generation (or JWT_PRIVATE_KEY env)")
	issuer := flag.String("jwt-issuer", envDefault("JWT_ISSUER", auth.JWTIssuer), "JWT issuer")
	tokenTTL := flag.Duration("token-ttl", 0, "access token TTL (defaults to duration + 1h, minimum 1h)")
	apiURL := flag.String("api-url", "", "optional API base URL: register/login each client via REST instead of local JWT signing")
	apiPrefix := flag.String("api-prefix", "loadtest", "username/nickname prefix for API auth mode")
	apiPassword := flag.String("api-password", "Loadtest-pass-123!", "password for API auth mode")

	statsURL := flag.String("stats-url", "", "game internal stats URL (e.g. http://127.0.0.1:8081/internal/stats)")
	serviceToken := flag.String("service-token", envDefault("SERVICE_TOKEN", servicetoken.DefaultDevToken), "service token for /internal/stats")
	sampleInterval := flag.Duration("sample-interval", time.Second, "server stats sampling interval")

	simBots := flag.Int("sim-bots", 0, "in-room bot count for room-sim mode (0 uses -clients)")
	simSeed := flag.Int64("sim-seed", 1, "simulation seed for room-sim mode")
	mapPath := flag.String("map-path", "", "collision map path override for room-sim mode")
	preset := flag.String("preset", "", "official room preset label for reports (debug-400m | conquest-256); room-sim selects it")
	autoRespawn := flag.Bool("auto-respawn", false, "headless clients automatically request an available respawn after death")
	mapID := flag.String("map", "", "map id used to load control points for steering (e.g. saltline-2km)")
	steerObjectives := flag.Bool("steer-objectives", false, "headless clients steer toward map control points instead of circling near spawn")

	reportJSON := flag.String("report-json", "", "write JSON report to this path")
	reportMD := flag.String("report-md", "", "write Markdown report to this path")
	maxCPUCores := flag.Float64("max-cpu-cores", 1.0, "per-room CPU budget in cores (vCPU)")
	maxMemoryMB := flag.Float64("max-memory-mb", 256, "per-room memory budget in MB")
	maxEgressMbps := flag.Float64("max-egress-mbps", 40, "per-room egress bandwidth budget in Mbps")
	maxMemoryGrowthMB := flag.Float64("max-memory-growth-mb", 64, "soak memory growth threshold in MB (0 disables)")
	assertBudget := flag.Bool("assert-budget", false, "exit non-zero when CPU/memory/bandwidth budget fails")
	assertStability := flag.Bool("assert-stability", false, "exit non-zero when memory growth exceeds threshold")
	flag.Parse()

	if *mode == "keygen" {
		priv, pub, err := loadtest.GenerateKeyPair()
		if err != nil {
			return err
		}
		fmt.Printf("JWT_PRIVATE_KEY=%s\n", priv)
		fmt.Printf("JWT_PUBLIC_KEY=%s\n", pub)
		return nil
	}

	limits := loadtest.BudgetLimits{
		MaxCPUCores:         *maxCPUCores,
		MaxMemoryMB:         *maxMemoryMB,
		MaxEgressMbps:       *maxEgressMbps,
		MemoryGrowthLimitMB: *maxMemoryGrowthMB,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	switch *mode {
	case "headless":
		ttl := *tokenTTL
		if ttl <= 0 {
			ttl = *duration + time.Hour
			if ttl < time.Hour {
				ttl = time.Hour
			}
		}
		tlsConf := &tls.Config{InsecureSkipVerify: *insecure}
		var tokens loadtest.TokenProvider
		authMode := "jwt-key"
		if *apiURL != "" {
			tokens = loadtest.NewAPITokenProvider(*apiURL, *apiPrefix, *apiPassword, tlsConf)
			authMode = "api"
		} else {
			key := *privateKey
			if key == "" {
				return errors.New("-jwt-private-key or JWT_PRIVATE_KEY is required (or use -api-url / -mode keygen)")
			}
			provider, err := loadtest.NewKeyTokenProvider(key, *issuer, ttl)
			if err != nil {
				return fmt.Errorf("init token provider: %w", err)
			}
			tokens = provider
		}
		var stats loadtest.StatsSource
		if *statsURL != "" {
			stats = loadtest.NewHTTPStatsSource(*statsURL, *serviceToken, tlsConf)
		}
		runner, err := loadtest.NewRunner(loadtest.Config{
			Mode:               "headless",
			Transport:          *transport,
			URL:                *urlFlag,
			RoomID:             *roomID,
			Clients:            *clients,
			ClientOffset:       *clientOffset,
			Duration:           *duration,
			Ramp:               *ramp,
			InputHz:            *inputHz,
			ClientVersion:      *clientVersion,
			InsecureSkipVerify: *insecure,
			Tokens:             tokens,
			Stats:              stats,
			SampleInterval:     *sampleInterval,
			DisableReconnect:   *disableReconnect,
			BudgetLimits:       limits,
			AuthMode:           authMode,
			Preset:             *preset,
			AutoRespawn:        *autoRespawn,
			MapID:              *mapID,
			SteerObjectives:    *steerObjectives,
		})
		if err != nil {
			return err
		}
		report, err := runner.Run(ctx)
		if err != nil {
			return err
		}
		// ClientOffset token base must apply to KeyTokenProvider indices:
		return finish(report, limits, *reportJSON, *reportMD, *assertBudget, *assertStability)

	case "room-sim":
		bots := *simBots
		if bots == 0 {
			bots = *clients
		}
		if bots <= 0 {
			return errors.New("room-sim requires -sim-bots or -clients > 0")
		}
		_, pub, err := loadtest.GenerateKeyPair()
		if err != nil {
			return err
		}
		verifier, err := auth.NewTokenVerifier(pub, auth.JWTIssuer)
		if err != nil {
			return err
		}
		simPreset := *preset
		if simPreset == "" {
			// Legacy debug map is limited to 32 players; larger in-room
			// simulations use the official 2km conquest-256 template.
			if bots > 32 {
				simPreset = game.RoomPresetConquest256
			} else {
				simPreset = game.RoomPresetDebug400m
			}
		}
		poolCfg, err := game.RoomPoolConfigForPreset(simPreset)
		if err != nil {
			return err
		}
		if bots > poolCfg.Template.MaxPlayers {
			poolCfg.Template.MaxPlayers = bots
		}
		poolCfg.Template.InitialRooms = 1
		poolCfg.Template.MaxRooms = 1
		poolCfg.Template.Bots = bots
		poolCfg.Template.FullPolicy = game.FullPolicyQueue
		srv, err := game.NewServer(game.Config{
			Verifier:     verifier,
			Limits:       game.DefaultLimits(),
			MaxSessions:  256,
			RoomPool:     poolCfg,
			MapPath:      *mapPath,
			SimSeed:      *simSeed,
			ServiceToken: *serviceToken,
		})
		if err != nil {
			return err
		}
		defer srv.Close()
		statsSource := loadtest.FuncStatsSource{Fn: func(context.Context) (*game.ServerStats, error) {
			st := srv.CollectStats()
			return &st, nil
		}}
		runner, err := loadtest.NewRunner(loadtest.Config{
			Mode:           "room-sim",
			SimBots:        bots,
			Duration:       *duration,
			Stats:          statsSource,
			SampleInterval: *sampleInterval,
			BudgetLimits:   limits,
			AuthMode:       "none",
			Preset:         simPreset,
		})
		if err != nil {
			return err
		}
		report, err := runner.Run(ctx)
		if err != nil {
			return err
		}
		return finish(report, limits, *reportJSON, *reportMD, *assertBudget, *assertStability)

	default:
		return fmt.Errorf("unknown mode %q (use headless, room-sim or keygen)", *mode)
	}
}

func finish(report *loadtest.Report, limits loadtest.BudgetLimits, jsonPath, mdPath string, assertBudget, assertStability bool) error {
	md := report.RenderMarkdown(limits)
	fmt.Print(md)
	if jsonPath != "" {
		data, err := json.MarshalIndent(report, "", "  ")
		if err != nil {
			return err
		}
		data = append(data, '\n')
		if err := os.WriteFile(jsonPath, data, 0o644); err != nil {
			return fmt.Errorf("write json report: %w", err)
		}
	}
	if mdPath != "" {
		if err := os.WriteFile(mdPath, []byte(md), 0o644); err != nil {
			return fmt.Errorf("write markdown report: %w", err)
		}
	}
	if assertBudget {
		if !report.Budget.Evaluated {
			return errors.New("budget assertion requires server stats (-stats-url or room-sim mode)")
		}
		if !report.Budget.Pass {
			return fmt.Errorf("budget assertion failed: %v", report.Budget.Failures)
		}
	}
	if assertStability {
		if !report.Stability.Evaluated {
			return errors.New("stability assertion requires server stats")
		}
		if !report.Stability.Pass {
			return fmt.Errorf("stability assertion failed: %s", report.Stability.Failure)
		}
	}
	return nil
}

func envDefault(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
