package api

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log/slog"
	"runtime"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
)

const requestIDHeader = "X-Request-ID"

type apiMetrics struct {
	startedAt            time.Time
	requestsTotal        atomic.Uint64
	requestsErrors       atomic.Uint64
	authFailures         atomic.Uint64
	authRateLimited      atomic.Uint64
	oauthFailures        atomic.Uint64
	matchReports         atomic.Uint64
	serviceTokenDenied   atomic.Uint64
	corsRejected         atomic.Uint64
	requestDurationSumMs atomic.Uint64
}

func newAPIMetrics() *apiMetrics { return &apiMetrics{startedAt: time.Now()} }

func requestIDMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		id := strings.TrimSpace(c.GetHeader(requestIDHeader))
		if !validRequestID(id) {
			id = newRequestID()
		}
		c.Set("request_id", id)
		c.Header(requestIDHeader, id)
		c.Next()
	}
}

func validRequestID(id string) bool {
	if len(id) == 0 || len(id) > 128 {
		return false
	}
	for _, r := range id {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			continue
		}
		return false
	}
	return true
}

func newRequestID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return fmt.Sprintf("rid-%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf)
}

func requestIDOf(c *gin.Context) string {
	if v, ok := c.Get("request_id"); ok {
		if s, ok := v.(string); ok {
			return s
		}
	}
	return ""
}

func auditLog(level slog.Level, c *gin.Context, event string, attrs ...any) {
	args := make([]any, 0, 6+len(attrs))
	args = append(args, "event", event)
	if id := requestIDOf(c); id != "" {
		args = append(args, "request_id", id)
	}
	if c != nil {
		args = append(args, "client_ip", c.ClientIP(), "path", c.Request.URL.Path)
	}
	args = append(args, attrs...)
	slog.Log(c.Request.Context(), level, event, args...)
}

func metricsMiddleware(m *apiMetrics) gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		c.Next()
		status := c.Writer.Status()
		m.requestsTotal.Add(1)
		if status >= 500 {
			m.requestsErrors.Add(1)
		}
		elapsed := time.Since(start)
		m.requestDurationSumMs.Add(uint64(elapsed.Milliseconds()))
		slog.Info("http request",
			"event", "http.request",
			"request_id", requestIDOf(c),
			"method", c.Request.Method,
			"path", c.Request.URL.Path,
			"status", status,
			"duration_ms", float64(elapsed.Microseconds())/1000.0,
			"client_ip", c.ClientIP(),
		)
	}
}

// PrometheusMetrics renders API metrics in Prometheus text exposition format.
func (m *apiMetrics) prometheus() string {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	uptime := time.Since(m.startedAt).Seconds()
	var b strings.Builder
	fmt.Fprintf(&b, "# HELP battlebit_api_up API service is up.\n# TYPE battlebit_api_up gauge\nbattlebit_api_up 1\n")
	fmt.Fprintf(&b, "# HELP battlebit_api_uptime_seconds API uptime seconds.\n# TYPE battlebit_api_uptime_seconds gauge\nbattlebit_api_uptime_seconds %g\n", uptime)
	fmt.Fprintf(&b, "# HELP battlebit_api_http_requests_total HTTP requests.\n# TYPE battlebit_api_http_requests_total counter\nbattlebit_api_http_requests_total %d\n", m.requestsTotal.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_http_request_duration_ms_sum Cumulative request duration.\n# TYPE battlebit_api_http_request_duration_ms_sum counter\nbattlebit_api_http_request_duration_ms_sum %d\n", m.requestDurationSumMs.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_http_errors_total HTTP 5xx responses.\n# TYPE battlebit_api_http_errors_total counter\nbattlebit_api_http_errors_total %d\n", m.requestsErrors.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_auth_failures_total Failed logins/registrations.\n# TYPE battlebit_api_auth_failures_total counter\nbattlebit_api_auth_failures_total %d\n", m.authFailures.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_auth_rate_limited_total Auth requests rate limited.\n# TYPE battlebit_api_auth_rate_limited_total counter\nbattlebit_api_auth_rate_limited_total %d\n", m.authRateLimited.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_oauth_failures_total OAuth failures/rejections.\n# TYPE battlebit_api_oauth_failures_total counter\nbattlebit_api_oauth_failures_total %d\n", m.oauthFailures.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_match_reports_total Match reports accepted.\n# TYPE battlebit_api_match_reports_total counter\nbattlebit_api_match_reports_total %d\n", m.matchReports.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_service_token_denied_total Internal service-token rejections.\n# TYPE battlebit_api_service_token_denied_total counter\nbattlebit_api_service_token_denied_total %d\n", m.serviceTokenDenied.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_cors_rejected_total CORS origin rejections.\n# TYPE battlebit_api_cors_rejected_total counter\nbattlebit_api_cors_rejected_total %d\n", m.corsRejected.Load())
	fmt.Fprintf(&b, "# HELP battlebit_api_goroutines Go goroutines.\n# TYPE battlebit_api_goroutines gauge\nbattlebit_api_goroutines %d\n", runtime.NumGoroutine())
	fmt.Fprintf(&b, "# HELP battlebit_api_memory_alloc_bytes Go heap allocations.\n# TYPE battlebit_api_memory_alloc_bytes gauge\nbattlebit_api_memory_alloc_bytes %d\n", ms.Alloc)
	return b.String()
}

func (m *apiMetrics) stats() gin.H {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	return gin.H{
		"service":            "api",
		"uptimeSeconds":      time.Since(m.startedAt).Seconds(),
		"requestsTotal":      m.requestsTotal.Load(),
		"requestsErrors":     m.requestsErrors.Load(),
		"authFailures":       m.authFailures.Load(),
		"authRateLimited":    m.authRateLimited.Load(),
		"oauthFailures":      m.oauthFailures.Load(),
		"matchReports":       m.matchReports.Load(),
		"serviceTokenDenied": m.serviceTokenDenied.Load(),
		"corsRejected":       m.corsRejected.Load(),
		"goroutines":         runtime.NumGoroutine(),
		"heapAllocBytes":     ms.Alloc,
		"heapInuseBytes":     ms.HeapInuse,
		"heapSysBytes":       ms.HeapSys,
	}
}
