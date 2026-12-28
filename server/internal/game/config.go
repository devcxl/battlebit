package game

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/devcxl/battlebit/server/internal/aoi"
	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/medical"
	simroom "github.com/devcxl/battlebit/server/internal/room"
	"github.com/devcxl/battlebit/server/internal/rules"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
	"github.com/devcxl/battlebit/server/internal/voice"
)

// TokenVerifier validates an EdDSA access token. *auth.TokenVerifier is the
// production implementation; an interface keeps the gateway easy to test.
type TokenVerifier interface {
	Verify(raw string) (*auth.Claims, error)
}

// Limits configures per-connection message size and rate limits.
type Limits struct {
	// MaxReliableMessage is the maximum application frame size on the
	// reliable channel (and WebSocket fallback), including the protocol type
	// byte. Default 4096 bytes.
	MaxReliableMessage int
	// MaxDatagramMessage is the maximum WebTransport datagram payload.
	// Default 1024 bytes.
	MaxDatagramMessage int
	// RateBurst is the token bucket size per connection. Default 240 messages.
	RateBurst float64
	// RatePerSecond is the sustained per-connection message rate. Default 120/s.
	RatePerSecond float64
}

// DefaultLimits returns the gateway's default per-connection limits.
func DefaultLimits() Limits {
	return Limits{
		MaxReliableMessage: 4096,
		MaxDatagramMessage: 1024,
		RateBurst:          240,
		RatePerSecond:      120,
	}
}

func (l Limits) normalize() (Limits, error) {
	if l.MaxReliableMessage == 0 {
		l.MaxReliableMessage = 4096
	}
	if l.MaxDatagramMessage == 0 {
		l.MaxDatagramMessage = 1024
	}
	if l.RateBurst == 0 {
		l.RateBurst = 240
	}
	if l.RatePerSecond == 0 {
		l.RatePerSecond = 120
	}
	if l.MaxReliableMessage < 1 {
		return l, errors.New("max reliable message must be positive")
	}
	if l.MaxDatagramMessage < 1 {
		return l, errors.New("max datagram message must be positive")
	}
	if l.RateBurst <= 0 || l.RatePerSecond <= 0 {
		return l, errors.New("rate limits must be positive")
	}
	return l, nil
}

// Config configures a game gateway Server.
type Config struct {
	// Verifier validates EdDSA access tokens presented in the handshake.
	Verifier TokenVerifier

	Limits Limits

	// HandshakeTimeout bounds how long a new connection may take to send its
	// first (Handshake) frame. Default 5s.
	HandshakeTimeout time.Duration
	// HeartbeatInterval is how often the server sends an empty heartbeat
	// datagram/frame to each session. Default 5s.
	HeartbeatInterval time.Duration
	// IdleTimeout closes a session that sends no frames (including heartbeat
	// responses) for this long. Default 30s.
	IdleTimeout time.Duration
	// MaxSessions is the maximum number of concurrent authenticated sessions.
	// Default 256.
	MaxSessions int
	// MaxSessionsPerAccount caps concurrent active sessions per JWT subject
	// (account id). Excess handshakes are rejected with ErrorTooManySessions
	// and audited. Default 1.
	MaxSessionsPerAccount int
	// AllowedOrigins lists extra browser Origins accepted for WS/WebTransport.
	// Same-host origins are always accepted.
	AllowedOrigins []string
	// RoomName is the name of the initial minimal room. Default "room-1".
	RoomName string
	// WebTransportPath is the URL path served over HTTP/3 for WebTransport.
	// Default "/webtransport".
	WebTransportPath string
	// WriteTimeout bounds reliable writes to a peer. Default 5s.
	WriteTimeout time.Duration
	// MapPath overrides the baked collision package used by every pool room.
	// When empty, each room template resolves its own Map -> MapPath (or
	// RoomTemplate.MapPath), e.g. shared/maps/<map>/baked/collision.json.
	MapPath string
	// WeaponsPath overrides shared/data/weapons.json used by the room combat
	// subsystem. Empty uses the repository default.
	WeaponsPath string
	// RulesPath overrides shared/data/rules.json used by Conquest rules.
	RulesPath string
	// DestructionPath overrides shared/data/destruction.json used by the
	// destruction/collapse system. Empty uses the repository default.
	DestructionPath string
	// ClassesPath overrides shared/data/classes.json used by the five-class
	// loadout system. Empty uses the repository default.
	ClassesPath string
	// MedicalPath overrides shared/data/medical.json used by the T20 medical
	// system. Empty uses the repository default.
	MedicalPath string
	// Medical supplies per-field non-zero overrides on top of medical.json.
	Medical medical.Config
	// Rules supplies per-field non-zero overrides on top of rules.json/defaults
	// (e.g. short match duration for headless integration tests).
	Rules rules.Config
	// Destruction supplies per-field non-zero overrides on top of
	// destruction.json/defaults.
	Destruction destruction.Config
	// SimSeed seeds the deterministic room simulation. Default 1.
	SimSeed int64
	// RoomInputLimits overrides per-player room input validation limits.
	RoomInputLimits simroom.InputLimits
	// RoomAOI overrides room interest management/snapshot settings.
	RoomAOI aoi.Config
	// RoomChat overrides room chat validation/rate limits (T29).
	RoomChat simroom.ChatConfig
	// RoomMarker overrides room marker TTL/cooldown/limit settings (T29).
	RoomMarker simroom.MarkerConfig
	// Voice configures server-side voice routing, validation and rate limits (T40).
	Voice voice.Config
	// Placeholders spawns deterministic non-session placeholder entities in
	// each pool room for the T12 256-entity render wind tunnel.
	Placeholders int
	// RoomPool configures the official room pool (map, mode, max players,
	// full-room policy, empty-room reclaim delay).
	RoomPool RoomPoolConfig
	// ServiceToken authenticates /internal/* requests (X-Service-Token header).
	// Defaults to servicetoken.DefaultDevToken when empty.
	ServiceToken string

	// MatchReportURL is the api endpoint that receives finished match reports
	// (typically http://api:8080/internal/matches). Empty disables reporting.
	MatchReportURL string
	// MatchReportToken authenticates report requests; defaults to
	// ServiceToken.
	MatchReportToken string
	// MatchReportAttempts bounds delivery retries (default 6).
	MatchReportAttempts int
	// MatchReportRetryBase / MatchReportRetryMax configure exponential backoff
	// between delivery attempts (default 100ms / 2s).
	MatchReportRetryBase time.Duration
	MatchReportRetryMax  time.Duration
	// MatchReportHTTPTimeout bounds each report POST (default 3s).
	MatchReportHTTPTimeout time.Duration
}

func (c Config) normalize() (Config, error) {
	if c.Verifier == nil {
		return c, errors.New("game.Config.Verifier is required")
	}
	limits, err := c.Limits.normalize()
	if err != nil {
		return c, fmt.Errorf("game.Config.Limits: %w", err)
	}
	c.Limits = limits
	c.Voice = voice.NormalizeConfig(c.Voice)
	if c.HandshakeTimeout <= 0 {
		c.HandshakeTimeout = 5 * time.Second
	}
	if c.HeartbeatInterval <= 0 {
		c.HeartbeatInterval = 5 * time.Second
	}
	if c.IdleTimeout <= 0 {
		c.IdleTimeout = 30 * time.Second
	}
	if c.MaxSessions <= 0 {
		c.MaxSessions = 256
	}
	if c.MaxSessionsPerAccount <= 0 {
		c.MaxSessionsPerAccount = 1
	}
	if c.RoomName == "" {
		c.RoomName = "room-1"
	}
	if c.WebTransportPath == "" {
		c.WebTransportPath = "/webtransport"
	}
	if c.WriteTimeout <= 0 {
		c.WriteTimeout = 5 * time.Second
	}
	if c.SimSeed == 0 {
		c.SimSeed = 1
	}
	if c.Placeholders < 0 || c.Placeholders > 1024 {
		return c, errors.New("game.Config.Placeholders: out of range")
	}
	if c.ServiceToken == "" {
		c.ServiceToken = servicetoken.DefaultDevToken
	}
	c.MatchReportURL = strings.TrimSpace(c.MatchReportURL)
	if c.MatchReportToken == "" {
		c.MatchReportToken = c.ServiceToken
	}
	if c.MatchReportAttempts <= 0 {
		c.MatchReportAttempts = 6
	}
	if c.MatchReportRetryBase <= 0 {
		c.MatchReportRetryBase = 100 * time.Millisecond
	}
	if c.MatchReportRetryMax <= 0 {
		c.MatchReportRetryMax = 2 * time.Second
	}
	if c.MatchReportRetryMax < c.MatchReportRetryBase {
		c.MatchReportRetryMax = c.MatchReportRetryBase
	}
	if c.MatchReportHTTPTimeout <= 0 {
		c.MatchReportHTTPTimeout = 3 * time.Second
	}
	poolCfg, err := c.RoomPool.normalize()
	if err != nil {
		return c, fmt.Errorf("game.Config.RoomPool: %w", err)
	}
	c.RoomPool = poolCfg
	// A full keyframe carrying all placeholder/bot entities may exceed the
	// default 4 KiB reliable frame limit; raise the outbound limit enough for
	// benchmark/validation runs (bots replace auto-fill when Bots > 0).
	extra := c.RoomPool.Template.Bots
	if extra == 0 {
		extra = 2 * c.RoomPool.Template.BotsPerTeam
	}
	maxEntities := c.Placeholders + extra
	if maxEntities > 0 {
		needed := 128 + maxEntities*32
		if needed > c.Limits.MaxReliableMessage {
			c.Limits.MaxReliableMessage = needed
		}
	}
	return c, nil
}
