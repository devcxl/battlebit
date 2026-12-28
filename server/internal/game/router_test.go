package game_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

func TestHealthz(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	router := srv.Router()
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
}

func TestInternalEndpointsRequireServiceToken(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	router := srv.Router()
	for _, path := range []string{"/internal/rooms", "/internal/session"} {
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, path, nil)
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s without token status = %d, want 401", path, rec.Code)
		}

		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set(servicetoken.Header, "wrong")
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s with wrong token status = %d, want 401", path, rec.Code)
		}

		rec = httptest.NewRecorder()
		req = httptest.NewRequest(http.MethodGet, path, nil)
		req.Header.Set(servicetoken.Header, servicetoken.DefaultDevToken)
		router.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s with service token status = %d, want 200", path, rec.Code)
		}
	}
}

func TestWSRequiresUpgrade(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	rec := httptest.NewRecorder()
	srv.Router().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/ws", nil))
	if rec.Code == http.StatusOK || rec.Code == http.StatusNotImplemented {
		t.Fatalf("/ws plain GET status = %d, want websocket handshake error", rec.Code)
	}
	_ = game.DefaultLimits()
}
