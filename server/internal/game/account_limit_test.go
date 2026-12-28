package game_test

import (
	"errors"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func TestAccountSessionLimitRejectAndReconnect(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.MaxSessionsPerAccount = 1
	})
	token := env.keys.token(t)
	c1, err := env.dialWS(token, nil)
	if err != nil {
		t.Fatalf("dial c1: %v", err)
	}
	expectPlayerJoined(t, c1)

	// Second concurrent session for the same account is rejected.
	_, err = env.dialWS(token, nil)
	if err == nil {
		t.Fatal("second session for same account was accepted")
	}
	var hs *client.HandshakeError
	if !errors.As(err, &hs) {
		t.Fatalf("error = %v, want HandshakeError", err)
	}
	if hs.Ack.ErrorCode != protocol.ErrorTooManySessions {
		t.Fatalf("error code = %d, want %d", hs.Ack.ErrorCode, protocol.ErrorTooManySessions)
	}

	// A different account is unaffected.
	otherToken, err := env.keys.tm.Issue(43, 8, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	cOther, err := env.dialWS(otherToken, nil)
	if err != nil {
		t.Fatalf("dial other account: %v", err)
	}
	expectPlayerJoined(t, cOther)
	if err := cOther.Close(); err != nil {
		t.Fatal(err)
	}

	// Closing the first session releases the account slot for reconnect.
	if err := c1.Close(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, time.Second, func() bool { return env.srv.ActiveSessions() == 0 }, "session teardown")
	c2, err := env.dialWS(token, nil)
	if err != nil {
		t.Fatalf("reconnect after close: %v", err)
	}
	expectPlayerJoined(t, c2)
	if err := c2.Close(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, time.Second, func() bool { return env.srv.ActiveSessions() == 0 }, "final teardown")
}
