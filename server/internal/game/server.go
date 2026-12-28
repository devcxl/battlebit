package game

import (
	"crypto/tls"
	"errors"
	"fmt"
	"log"
	"log/slog"
	"net"
	"net/http"
	"net/http/pprof"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/webtransport-go"

	simroom "github.com/devcxl/battlebit/server/internal/room"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

// Stats is a point-in-time snapshot of gateway counters.
type Stats struct {
	ActiveSessions int    `json:"activeSessions"`
	TotalAccepted  uint64 `json:"totalAccepted"`
	TotalRejected  uint64 `json:"totalRejected"`
	RoomName       string `json:"roomName"`
	RoomPlayers    int    `json:"roomPlayers"`
	RoomInputs     uint64 `json:"roomInputs"`
	RoomCount      int    `json:"roomCount"`
}

// Server is the game network gateway: HTTP handler for WebSocket + health/
// internal endpoints, plus a WebTransport (HTTP/3 over UDP) endpoint. It owns
// sessions and the official room pool.
type Server struct {
	cfg      Config
	verifier TokenVerifier
	pool     *RoomPool
	reporter *matchReporter

	mu            sync.Mutex
	sessions      map[string]*Session
	closed        bool
	nextSessionID atomic.Uint64

	totalAccepted atomic.Uint64
	totalRejected atomic.Uint64
	voiceCounters voiceCounters
	security      securityCounters

	txBytes    atomic.Uint64
	rxBytes    atomic.Uint64
	txMessages atomic.Uint64
	rxMessages atomic.Uint64

	createdAt      time.Time
	rateMu         sync.Mutex
	lastStatsAt    time.Time
	lastTxBytes    uint64
	lastRxBytes    uint64
	lastTxMessages uint64
	lastRxMessages uint64

	wg sync.WaitGroup

	wtMu     sync.Mutex
	wtServer *webtransport.Server
}

// NewServer creates a game gateway with validated configuration.
func NewServer(cfg Config) (*Server, error) {
	normalized, err := cfg.normalize()
	if err != nil {
		return nil, err
	}
	reporter := newMatchReporter(normalized.MatchReportURL, normalized.MatchReportToken,
		normalized.MatchReportAttempts, normalized.MatchReportRetryBase,
		normalized.MatchReportRetryMax, normalized.MatchReportHTTPTimeout, nil)
	pool, err := newRoomPool(normalized.RoomPool, normalized.MapPath, normalized.WeaponsPath, normalized.RulesPath, normalized.Rules, normalized.DestructionPath, normalized.Destruction, normalized.ClassesPath, normalized.MedicalPath, normalized.Medical, normalized.SimSeed, normalized.Placeholders, normalized.RoomInputLimits, normalized.RoomAOI, normalized.RoomChat, normalized.RoomMarker, normalized.Voice, reporter)
	if err != nil {
		reporter.Close()
		return nil, fmt.Errorf("init room pool: %w", err)
	}
	return &Server{
		cfg:       normalized,
		verifier:  normalized.Verifier,
		pool:      pool,
		reporter:  reporter,
		sessions:  make(map[string]*Session),
		createdAt: time.Now(),
	}, nil
}

// Router returns the HTTP handler serving health, internal endpoints and the
// `/ws` WebSocket fallback.
func (s *Server) Router() *gin.Engine {
	router := gin.New()
	router.Use(gin.Recovery())

	router.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok", "service": "game"})
	})

	internal := router.Group("/internal", s.requireServiceToken)
	internal.GET("/rooms", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"rooms": s.pool.Rooms()})
	})
	internal.GET("/session", func(c *gin.Context) {
		stats := s.SnapshotStats()
		c.JSON(http.StatusOK, gin.H{
			"ready":          true,
			"activeSessions": stats.ActiveSessions,
			"room":           stats.RoomName,
			"roomPlayers":    stats.RoomPlayers,
			"roomCount":      stats.RoomCount,
		})
	})
	internal.GET("/stats", func(c *gin.Context) {
		c.JSON(http.StatusOK, s.CollectStats())
	})
	internal.GET("/metrics", func(c *gin.Context) {
		c.Data(http.StatusOK, "text/plain; version=0.0.4; charset=utf-8", []byte(s.PrometheusMetrics()))
	})
	pprofMux := http.NewServeMux()
	pprofMux.HandleFunc("/debug/pprof/", pprof.Index)
	pprofMux.HandleFunc("/debug/pprof/cmdline", pprof.Cmdline)
	pprofMux.HandleFunc("/debug/pprof/profile", pprof.Profile)
	pprofMux.HandleFunc("/debug/pprof/symbol", pprof.Symbol)
	pprofMux.HandleFunc("/debug/pprof/trace", pprof.Trace)
	internal.Any("/debug/pprof/*any", gin.WrapH(http.StripPrefix("/internal", pprofMux)))

	router.GET("/ws", func(c *gin.Context) {
		s.handleWS(c.Writer, c.Request)
	})

	return router
}

func (s *Server) requireServiceToken(c *gin.Context) {
	if !servicetoken.CheckRequest(c.Request, s.cfg.ServiceToken) {
		s.security.serviceTokenDenied.Add(1)
		slog.Warn("service token rejected", "event", "service_token.rejected", "scope", "game", "path", c.Request.URL.Path, "client_ip", c.ClientIP())
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "invalid service token"})
		return
	}
	c.Next()
}

// RoomSimulation returns the first active room's authoritative simulation
// (tests/debug compatibility helper).
func (s *Server) RoomSimulation() *simroom.Room { return s.pool.FirstSimulation() }

// ActiveSessions returns the number of authenticated sessions currently open.
func (s *Server) ActiveSessions() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.sessions)
}

// SnapshotStats returns gateway counters.
func (s *Server) SnapshotStats() Stats {
	name, players, rooms, inputs := s.pool.Summary(s.cfg.RoomName)
	return Stats{
		ActiveSessions: s.ActiveSessions(),
		TotalAccepted:  s.totalAccepted.Load(),
		TotalRejected:  s.totalRejected.Load(),
		RoomName:       name,
		RoomPlayers:    players,
		RoomInputs:     inputs,
		RoomCount:      rooms,
	}
}

func (s *Server) countTx(frame []byte) {
	s.txBytes.Add(uint64(len(frame)))
	s.txMessages.Add(1)
}

func (s *Server) countRx(frame []byte) {
	s.rxBytes.Add(uint64(len(frame)))
	s.rxMessages.Add(1)
}

func (s *Server) unregister(sess *Session) {
	s.mu.Lock()
	if _, ok := s.sessions[sess.id]; ok {
		delete(s.sessions, sess.id)
	}
	s.mu.Unlock()
}

func (s *Server) originAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	trimmedOrigin := strings.TrimRight(origin, "/")
	for _, allowed := range s.cfg.AllowedOrigins {
		if allowed = strings.TrimRight(strings.TrimSpace(allowed), "/"); allowed != "" && strings.EqualFold(allowed, trimmedOrigin) {
			return true
		}
	}
	ou, err := url.Parse(origin)
	if err != nil {
		s.security.originRejected.Add(1)
		slog.Warn("origin rejected", "event", "origin.rejected", "scope", "game", "origin", origin)
		return false
	}
	originHost, _, err := net.SplitHostPort(ou.Host)
	if err != nil {
		originHost = ou.Host
	}
	reqHost, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		reqHost = r.Host
	}
	if !strings.EqualFold(originHost, reqHost) {
		s.security.originRejected.Add(1)
		slog.Warn("origin rejected", "event", "origin.rejected", "scope", "game", "origin", origin)
		return false
	}
	return true
}

// StartWebTransport starts serving WebTransport on an existing UDP
// PacketConn using the provided TLS configuration (which must contain a server
// certificate). It returns a channel that receives the serve error when the
// server stops.
func (s *Server) StartWebTransport(conn net.PacketConn, tlsConf *tls.Config) (<-chan error, error) {
	if conn == nil {
		return nil, errors.New("webtransport packet conn is required")
	}
	if tlsConf == nil || (len(tlsConf.Certificates) == 0 && tlsConf.GetCertificate == nil) {
		return nil, errors.New("webtransport TLS certificate is required")
	}

	h3 := &http3.Server{
		TLSConfig: http3.ConfigureTLSConfig(tlsConf.Clone()),
		QUICConfig: &quic.Config{
			EnableDatagrams:                  true,
			EnableStreamResetPartialDelivery: true,
		},
	}
	mux := http.NewServeMux()
	h3.Handler = mux
	wt := &webtransport.Server{
		H3:          h3,
		CheckOrigin: s.originAllowed,
	}
	mux.HandleFunc(s.cfg.WebTransportPath, func(w http.ResponseWriter, r *http.Request) {
		s.handleWebTransport(w, r, wt)
	})

	s.wtMu.Lock()
	s.mu.Lock()
	closed := s.closed
	s.mu.Unlock()
	if closed {
		s.wtMu.Unlock()
		return nil, net.ErrClosed
	}
	s.wtServer = wt
	s.wtMu.Unlock()

	errCh := make(chan error, 1)
	go func() {
		err := wt.Serve(conn)
		errCh <- err
	}()
	return errCh, nil
}

// ServeWebTransport is the blocking variant of StartWebTransport.
func (s *Server) ServeWebTransport(conn net.PacketConn, tlsConf *tls.Config) error {
	errCh, err := s.StartWebTransport(conn, tlsConf)
	if err != nil {
		return err
	}
	return <-errCh
}

// Close stops WebTransport, closes all sessions, stops room goroutines and
// waits for session goroutines to exit. It is safe to call more than once.
func (s *Server) Close() error {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil
	}
	s.closed = true
	sessions := make([]*Session, 0, len(s.sessions))
	for _, sess := range s.sessions {
		sessions = append(sessions, sess)
	}
	s.mu.Unlock()

	s.wtMu.Lock()
	wt := s.wtServer
	s.wtMu.Unlock()
	if wt != nil {
		if err := wt.Close(); err != nil {
			log.Printf("gateway: close webtransport: %v", err)
		}
	}
	for _, sess := range sessions {
		sess.Close()
	}
	s.wg.Wait()
	s.pool.Close()
	if s.reporter != nil {
		s.reporter.Close()
	}
	return nil
}

// MatchReportStats exposes match reporting delivery counters (tests/debug).
func (s *Server) MatchReportStats() matchReporterStats {
	if s.reporter == nil {
		return matchReporterStats{}
	}
	return s.reporter.Stats()
}

// String implements fmt.Stringer for debugging.
func (s *Server) String() string {
	st := s.SnapshotStats()
	return fmt.Sprintf("game.Server{sessions=%d room=%s players=%d}", st.ActiveSessions, st.RoomName, st.RoomPlayers)
}
