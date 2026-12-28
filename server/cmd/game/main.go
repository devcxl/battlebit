package main

import (
	"crypto/tls"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/medical"
	simroom "github.com/devcxl/battlebit/server/internal/room"
	"github.com/devcxl/battlebit/server/internal/rules"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
	"github.com/devcxl/battlebit/server/internal/voice"
)

func main() {
	port := getenv("PORT", "8081")
	httpAddr := ":" + port

	verifier, err := auth.NewTokenVerifier(os.Getenv("JWT_PUBLIC_KEY"), getenv("JWT_ISSUER", auth.JWTIssuer))
	if err != nil {
		log.Fatalf("init jwt verifier: %v", err)
	}

	limits := game.DefaultLimits()
	limits.MaxReliableMessage = intEnv("GAME_MAX_RELIABLE_MESSAGE", limits.MaxReliableMessage)
	limits.MaxDatagramMessage = intEnv("GAME_MAX_DATAGRAM_MESSAGE", limits.MaxDatagramMessage)
	limits.RateBurst = floatEnv("GAME_RATE_BURST", limits.RateBurst)
	limits.RatePerSecond = floatEnv("GAME_RATE_PER_SEC", limits.RatePerSecond)

	roomPool, err := game.RoomPoolConfigForPreset(getenv("GAME_ROOM_PRESET", game.RoomPresetDebug400m))
	if err != nil {
		log.Fatalf("init room pool preset: %v", err)
	}
	roomPool.IDPrefix = getenv("GAME_ROOM_PREFIX", roomPool.IDPrefix)
	roomPool.Template.Map = getenv("GAME_ROOM_MAP", roomPool.Template.Map)
	roomPool.Template.MapPath = getenv("GAME_ROOM_MAP_PATH", roomPool.Template.MapPath)
	roomPool.Template.Mode = getenv("GAME_ROOM_MODE", roomPool.Template.Mode)
	roomPool.Template.MaxPlayers = intEnv("GAME_ROOM_MAX_PLAYERS", roomPool.Template.MaxPlayers)
	roomPool.Template.FullPolicy = game.FullPolicy(getenv("GAME_ROOM_FULL_POLICY", string(roomPool.Template.FullPolicy)))
	roomPool.Template.MaxRooms = intEnv("GAME_ROOM_MAX_ROOMS", roomPool.Template.MaxRooms)
	roomPool.Template.InitialRooms = intEnv("GAME_ROOM_INITIAL_ROOMS", roomPool.Template.InitialRooms)
	roomPool.Template.EmptyReclaimDelay = durationEnv("GAME_ROOM_EMPTY_RECLAIM_DELAY", roomPool.Template.EmptyReclaimDelay)
	roomPool.Template.Bots = nonNegIntEnv("GAME_SIM_BOTS", roomPool.Template.Bots)

	// Conquest rule overrides (all values are design parameters; see
	// docs/dev/rules.md). GAME_RULES_PATH loads a full rules.json; individual
	// env vars below override non-zero fields on top of the file/defaults.
	rulesCfg := rules.Config{
		InitialTickets:       floatEnv("GAME_INITIAL_TICKETS", 0),
		MatchDurationSeconds: floatEnv("GAME_MATCH_DURATION_SECONDS", 0),
		RespawnDelaySeconds:  floatEnv("GAME_RESPAWN_DELAY_SECONDS", 0),
		TieRule:              rules.TieRule(os.Getenv("GAME_TIE_RULE")),
	}

	serviceToken := getenv("SERVICE_TOKEN", servicetoken.DefaultDevToken)
	matchReportURL := strings.TrimSpace(os.Getenv("MATCH_REPORT_URL"))
	if matchReportURL == "" {
		if base := strings.TrimRight(strings.TrimSpace(os.Getenv("API_INTERNAL_URL")), "/"); base != "" {
			matchReportURL = base + "/internal/matches"
		}
	}

	chatCfg := simroom.ChatConfig{
		MaxLength:     intEnv("GAME_CHAT_MAX_LENGTH", 0),
		RateBurst:     floatEnv("GAME_CHAT_RATE_BURST", 0),
		RatePerSecond: floatEnv("GAME_CHAT_RATE_PER_SEC", 0),
	}
	markerCfg := simroom.MarkerConfig{
		TTLSeconds:    floatEnv("GAME_MARKER_TTL_SECONDS", 0),
		CooldownTicks: uint32(nonNegativeIntEnv("GAME_MARKER_COOLDOWN_TICKS", 0)),
		MaxPerPlayer:  nonNegativeIntEnv("GAME_MARKER_MAX_PER_PLAYER", 0),
		MaxActive:     nonNegativeIntEnv("GAME_MARKER_MAX_ACTIVE", 0),
		MaxRange:      floatEnv("GAME_MARKER_MAX_RANGE", 0),
		StateInterval: uint32(nonNegativeIntEnv("GAME_MARKER_STATE_INTERVAL", 0)),
	}

	voiceCfg := voice.Config{
		MaxDistance:            floatEnv("GAME_VOICE_MAX_DISTANCE", 0),
		MaxSpeakersPerListener: intEnv("GAME_VOICE_MAX_SPEAKERS", 0),
		MaxPayloadBytes:        intEnv("GAME_VOICE_MAX_PAYLOAD_BYTES", 0),
		MaxFrameBytes:          intEnv("GAME_VOICE_MAX_FRAME_BYTES", 0),
		RatePerSecond:          floatEnv("GAME_VOICE_RATE_PER_SEC", 0),
		RateBurst:              floatEnv("GAME_VOICE_RATE_BURST", 0),
		QueueSize:              intEnv("GAME_VOICE_QUEUE_SIZE", 0),
	}
	srv, err := game.NewServer(game.Config{
		Verifier:          verifier,
		Limits:            limits,
		HandshakeTimeout:  durationEnv("GAME_HANDSHAKE_TIMEOUT", 5*time.Second),
		HeartbeatInterval: durationEnv("GAME_HEARTBEAT_INTERVAL", 5*time.Second),
		IdleTimeout:       durationEnv("GAME_IDLE_TIMEOUT", 30*time.Second),
		MaxSessions:       intEnv("GAME_MAX_SESSIONS", 256),
		AllowedOrigins:    splitList(os.Getenv("CORS_ALLOWED_ORIGINS")),
		RoomName:          getenv("GAME_ROOM_NAME", "room-1"),
		WebTransportPath:  getenv("GAME_WT_PATH", "/webtransport"),
		MapPath:           os.Getenv("GAME_MAP_PATH"),
		WeaponsPath:       os.Getenv("GAME_WEAPONS_PATH"),
		RulesPath:         os.Getenv("GAME_RULES_PATH"),
		Rules:             rulesCfg,
		DestructionPath:   os.Getenv("GAME_DESTRUCTION_PATH"),
		ClassesPath:       os.Getenv("GAME_CLASSES_PATH"),
		MedicalPath:       os.Getenv("GAME_MEDICAL_PATH"),
		Medical: medical.Config{
			BeaconDemo:                 envBool("GAME_MEDICAL_BEACON_DEMO"),
			VehicleDemo:                envBool("GAME_MEDICAL_VEHICLE_DEMO"),
			SquadBeaconCooldownSeconds: floatEnv("GAME_SQUAD_BEACON_COOLDOWN_SECONDS", 0),
			SquadBeaconHealth:          nonNegativeIntEnv("GAME_SQUAD_BEACON_HEALTH", 0),
		},
		RoomChat:               chatCfg,
		RoomMarker:             markerCfg,
		Voice:                  voiceCfg,
		SimSeed:                int64Env("GAME_SIM_SEED", 1),
		Placeholders:           nonNegativeIntEnv("GAME_PLACEHOLDERS", 0),
		RoomPool:               roomPool,
		ServiceToken:           serviceToken,
		MatchReportURL:         matchReportURL,
		MatchReportToken:       serviceToken,
		MatchReportAttempts:    intEnv("MATCH_REPORT_ATTEMPTS", 6),
		MatchReportRetryBase:   durationEnv("MATCH_REPORT_RETRY_BASE", 100*time.Millisecond),
		MatchReportRetryMax:    durationEnv("MATCH_REPORT_RETRY_MAX", 2*time.Second),
		MatchReportHTTPTimeout: durationEnv("MATCH_REPORT_HTTP_TIMEOUT", 3*time.Second),
	})
	if err != nil {
		log.Fatalf("init game server: %v", err)
	}

	httpServer := &http.Server{Addr: httpAddr, Handler: srv.Router()}
	go func() {
		log.Printf("game HTTP/WS listening on %s", httpAddr)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("game HTTP server: %v", err)
		}
	}()

	wtAddr := getenv("WT_ADDR", ":4433")
	wtErr := make(chan error, 1)
	if wtAddr != "" && wtAddr != "off" && wtAddr != "disabled" {
		cert, err := loadTLSCert()
		if err != nil {
			log.Fatalf("load WebTransport TLS cert: %v", err)
		}
		udpAddr, err := net.ResolveUDPAddr("udp", wtAddr)
		if err != nil {
			log.Fatalf("resolve WT_ADDR %q: %v", wtAddr, err)
		}
		conn, err := net.ListenUDP("udp", udpAddr)
		if err != nil {
			log.Fatalf("listen WebTransport UDP %s: %v", wtAddr, err)
		}
		errCh, err := srv.StartWebTransport(conn, &tls.Config{Certificates: []tls.Certificate{cert}})
		if err != nil {
			log.Fatalf("start WebTransport: %v", err)
		}
		log.Printf("game WebTransport listening on udp %s path=%s", conn.LocalAddr(), getenv("GAME_WT_PATH", "/webtransport"))
		go func() { wtErr <- <-errCh }()
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	select {
	case sig := <-sigCh:
		log.Printf("game shutting down on %s", sig)
	case err := <-wtErr:
		if err != nil {
			log.Printf("game WebTransport stopped: %v", err)
		}
	}
	_ = httpServer.Close()
	_ = srv.Close()
}

func loadTLSCert() (tls.Certificate, error) {
	certFile := strings.TrimSpace(os.Getenv("WT_CERT_FILE"))
	keyFile := strings.TrimSpace(os.Getenv("WT_KEY_FILE"))
	if certFile != "" || keyFile != "" {
		if certFile == "" || keyFile == "" {
			return tls.Certificate{}, errors.New("WT_CERT_FILE and WT_KEY_FILE must both be set")
		}
		return tls.LoadX509KeyPair(certFile, keyFile)
	}
	log.Printf("WT_CERT_FILE/WT_KEY_FILE not set, using self-signed development certificate")
	return game.GenerateSelfSignedTLSCert()
}

func envBool(key string) bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	return v == "1" || v == "true" || v == "yes" || v == "on"
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func int64Env(key string, fallback int64) int64 {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.ParseInt(v, 10, 64)
	if err != nil {
		log.Printf("invalid %s=%q, using %d", key, v, fallback)
		return fallback
	}
	return n
}

func nonNegIntEnv(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		log.Printf("invalid %s=%q, using %d", key, v, fallback)
		return fallback
	}
	return n
}

func intEnv(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		log.Printf("invalid %s=%q, using %d", key, v, fallback)
		return fallback
	}
	return n
}

func nonNegativeIntEnv(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		log.Printf("invalid %s=%q, using %d", key, v, fallback)
		return fallback
	}
	return n
}

func floatEnv(key string, fallback float64) float64 {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	f, err := strconv.ParseFloat(v, 64)
	if err != nil || f <= 0 {
		log.Printf("invalid %s=%q, using %v", key, v, fallback)
		return fallback
	}
	return f
}

func durationEnv(key string, fallback time.Duration) time.Duration {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	d, err := time.ParseDuration(v)
	if err != nil || d <= 0 {
		log.Printf("invalid %s=%q, using %s", key, v, fallback)
		return fallback
	}
	return d
}

func splitList(v string) []string {
	if strings.TrimSpace(v) == "" {
		return nil
	}
	parts := strings.Split(v, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
