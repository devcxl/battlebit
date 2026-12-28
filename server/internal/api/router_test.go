package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/devcxl/battlebit/server/internal/servicetoken"

	"github.com/gin-gonic/gin"
)

type fakeChecker struct {
	err error
}

func (f fakeChecker) Check(context.Context) error { return f.err }

func init() {
	gin.SetMode(gin.TestMode)
}

func TestHealthOK(t *testing.T) {
	router := NewRouter(fakeChecker{})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200, body=%s", rec.Code, rec.Body.String())
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode body: %v", err)
	}
	if body["status"] != "ok" || body["mysql"] != "ok" {
		t.Fatalf("unexpected body: %v", body)
	}
}

func TestHealthUnavailableWhenMySQLFails(t *testing.T) {
	router := NewRouter(fakeChecker{err: errors.New("mysql down")})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
}

func TestServersPlaceholder(t *testing.T) {
	router := NewRouter(fakeChecker{})
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/servers", nil)
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
}

func TestInternalMetricsStatsAndPprofRequireServiceToken(t *testing.T) {
	const token = "test-internal-service-token-0123456789abcdef"
	router := NewRouter(fakeChecker{}, WithConfig(Config{ServiceToken: token}))
	for _, path := range []string{"/internal/metrics", "/internal/stats", "/internal/debug/pprof/"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s without token status = %d, want 401", path, rec.Code)
		}
		rec = httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set(servicetoken.Header, token)
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s with token status = %d, want 200", path, rec.Code)
		}
		if path == "/internal/metrics" {
			body := rec.Body.String()
			for _, want := range []string{"battlebit_api_up", "battlebit_api_http_requests_total", "battlebit_api_auth_failures_total", "battlebit_api_oauth_failures_total"} {
				if !strings.Contains(body, want) {
					t.Fatalf("metrics missing %q: %s", want, body)
				}
			}
		}
	}
}

func TestRequestIDAndSecurityHeadersInResponses(t *testing.T) {
	router := NewRouter(fakeChecker{}, WithConfig(Config{AllowedOrigins: []string{"https://game.example"}}))
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	req.Header.Set("Origin", "https://game.example")
	req.Header.Set("X-Request-ID", "req-test-123")
	router.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
	if got := rec.Header().Get("X-Request-ID"); got != "req-test-123" {
		t.Fatalf("X-Request-ID = %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "https://game.example" {
		t.Fatalf("ACAO = %q", got)
	}
	// Invalid request ids are replaced with a generated one.
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/health", nil)
	req.Header.Set("X-Request-ID", "bad id\n")
	router.ServeHTTP(rec, req)
	if got := rec.Header().Get("X-Request-ID"); got == "" || got == "bad id\n" {
		t.Fatalf("generated X-Request-ID = %q", got)
	}
}
