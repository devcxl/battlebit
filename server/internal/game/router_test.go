package game_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/devcxl/battlebit/server/internal/game"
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

func TestInternalPlaceholders(t *testing.T) {
	srv, _ := newTestServer(t, nil)
	router := srv.Router()
	for _, path := range []string{"/internal/rooms", "/internal/session"} {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("%s status = %d, want 200", path, rec.Code)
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
