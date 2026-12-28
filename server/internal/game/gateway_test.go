package game_test

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

type testKeys struct {
	tm       *auth.TokenManager
	verifier *auth.TokenVerifier
}

func newTestKeys(t *testing.T) *testKeys {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatalf("generate key: %v", err)
	}
	privMaterial := base64.StdEncoding.EncodeToString(priv.Seed())
	pubMaterial := base64.StdEncoding.EncodeToString(pub)
	tm, err := auth.NewTokenManager(privMaterial, "", auth.JWTIssuer, 15*time.Minute)
	if err != nil {
		t.Fatalf("NewTokenManager: %v", err)
	}
	verifier, err := auth.NewTokenVerifier(pubMaterial, auth.JWTIssuer)
	if err != nil {
		t.Fatalf("NewTokenVerifier: %v", err)
	}
	return &testKeys{tm: tm, verifier: verifier}
}

func (k *testKeys) token(t *testing.T) string {
	t.Helper()
	tok, err := k.tm.Issue(42, 7, time.Now())
	if err != nil {
		t.Fatalf("Issue: %v", err)
	}
	return tok
}

func newTestServer(t *testing.T, mutate func(*game.Config)) (*game.Server, *testKeys) {
	t.Helper()
	keys := newTestKeys(t)
	cfg := game.Config{
		Verifier:              keys.verifier,
		Limits:                game.DefaultLimits(),
		HandshakeTimeout:      500 * time.Millisecond,
		HeartbeatInterval:     time.Second,
		IdleTimeout:           5 * time.Second,
		MaxSessions:           16,
		MaxSessionsPerAccount: 256,
		WriteTimeout:          2 * time.Second,
	}
	if mutate != nil {
		mutate(&cfg)
	}
	srv, err := game.NewServer(cfg)
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	return srv, keys
}

type testEnv struct {
	srv     *game.Server
	keys    *testKeys
	httpSrv *httptest.Server
	wsURL   string
	wtURL   string
	wtConn  net.PacketConn
}

func newTestEnv(t *testing.T, mutate func(*game.Config)) *testEnv {
	t.Helper()
	srv, keys := newTestServer(t, mutate)
	httpSrv := httptest.NewServer(srv.Router())
	wsURL := "ws" + strings.TrimPrefix(httpSrv.URL, "http") + "/ws"

	cert, err := game.GenerateSelfSignedTLSCert()
	if err != nil {
		t.Fatalf("GenerateSelfSignedTLSCert: %v", err)
	}
	udpConn, err := net.ListenUDP("udp", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		t.Fatalf("ListenUDP: %v", err)
	}
	if _, err := srv.StartWebTransport(udpConn, &tls.Config{Certificates: []tls.Certificate{cert}}); err != nil {
		t.Fatalf("StartWebTransport: %v", err)
	}
	wtURL := fmt.Sprintf("https://%s/webtransport", udpConn.LocalAddr().String())

	env := &testEnv{
		srv:     srv,
		keys:    keys,
		httpSrv: httpSrv,
		wsURL:   wsURL,
		wtURL:   wtURL,
		wtConn:  udpConn,
	}
	t.Cleanup(func() {
		_ = srv.Close()
		httpSrv.Close()
		_ = udpConn.Close()
	})
	return env
}

func (e *testEnv) dialWS(token string, mutate func(*client.Options)) (*client.Client, error) {
	opts := client.Options{AccessToken: token, ClientVersion: "test-client"}
	if mutate != nil {
		mutate(&opts)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return client.DialWebSocket(ctx, e.wsURL, opts)
}

func (e *testEnv) dialWT(token string, mutate func(*client.Options)) (*client.Client, error) {
	opts := client.Options{
		AccessToken:   token,
		ClientVersion: "test-client",
		TLSConfig:     &tls.Config{InsecureSkipVerify: true},
	}
	if mutate != nil {
		mutate(&opts)
	}
	deadline := time.Now().Add(2 * time.Second)
	var lastErr error
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		c, err := client.DialWebTransport(ctx, e.wtURL, opts)
		cancel()
		if err == nil {
			return c, nil
		}
		var hsErr *client.HandshakeError
		if errors.As(err, &hsErr) {
			return nil, err
		}
		lastErr = err
		if time.Now().After(deadline) {
			return nil, lastErr
		}
		time.Sleep(10 * time.Millisecond)
	}
}

type dialFunc func(env *testEnv, token string, mutate func(*client.Options)) (*client.Client, error)

func transports() []struct {
	name string
	dial dialFunc
} {
	return []struct {
		name string
		dial dialFunc
	}{
		{"websocket", func(e *testEnv, token string, m func(*client.Options)) (*client.Client, error) {
			return e.dialWS(token, m)
		}},
		{"webtransport", func(e *testEnv, token string, m func(*client.Options)) (*client.Client, error) {
			return e.dialWT(token, m)
		}},
	}
}

func waitFor(t *testing.T, timeout time.Duration, cond func() bool, msg string) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timeout waiting for %s", msg)
}

func recvFrame(t *testing.T, c *client.Client, timeout time.Duration) ([]byte, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	return c.Recv(ctx)
}

func expectPlayerJoined(t *testing.T, c *client.Client) protocol.Event {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for {
		if time.Now().After(deadline) {
			t.Fatal("timeout waiting for PlayerJoined event")
		}
		frame, err := recvFrame(t, c, 500*time.Millisecond)
		if err != nil {
			t.Fatalf("recv event: %v", err)
		}
		if protocol.MessageTypeOf(frame) != protocol.MessageEvent {
			continue
		}
		ev, err := protocol.DecodeEvent(frame)
		if err != nil {
			t.Fatalf("decode event: %v", err)
		}
		if ev.Kind == protocol.EventPlayerJoined {
			return ev
		}
	}
}

func TestGatewayHandshakeSuccessBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			c, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial: %v", err)
			}
			defer c.Close()

			ack := c.Ack()
			if !ack.Accepted || ack.ErrorCode != protocol.ErrorOK || ack.ProtocolVersion != protocol.ProtocolVersion {
				t.Fatalf("unexpected ack: %+v", ack)
			}
			if c.TransportName() != tc.name {
				t.Fatalf("transport = %q, want %q", c.TransportName(), tc.name)
			}
			ev := expectPlayerJoined(t, c)
			if ev.ActorID == 0 {
				t.Fatalf("PlayerJoined actorId = 0")
			}

			stats := env.srv.SnapshotStats()
			if stats.ActiveSessions != 1 || stats.RoomPlayers != 1 {
				t.Fatalf("stats = %+v, want 1 active session / 1 room player", stats)
			}

			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			err = c.SendInput(ctx, protocol.ClientInput{Seq: 1, ClientTick: 1, MoveZ: -1, Buttons: protocol.ButtonSprint})
			cancel()
			if err != nil {
				t.Fatalf("SendInput: %v", err)
			}
			waitFor(t, time.Second, func() bool {
				return env.srv.SnapshotStats().RoomInputs >= 1
			}, "server to record input")

			if err := c.Close(); err != nil {
				t.Fatalf("close client: %v", err)
			}
			waitFor(t, 2*time.Second, func() bool {
				st := env.srv.SnapshotStats()
				return st.ActiveSessions == 0 && st.RoomPlayers == 0
			}, "session cleanup")
		})
	}
}

func TestGatewayHandshakeRejections(t *testing.T) {
	otherKeys := newTestKeys(t)
	expiredToken := func(env *testEnv) string {
		tok, err := env.keys.tm.Issue(42, 7, time.Now().Add(-20*time.Minute))
		if err != nil {
			t.Fatalf("Issue expired: %v", err)
		}
		return tok
	}
	cases := []struct {
		name     string
		token    func(*testing.T, *testEnv) string
		mutate   func(*client.Options)
		wantCode protocol.ErrorCode
	}{
		{
			name: "missing_token",
			token: func(t *testing.T, _ *testEnv) string {
				return ""
			},
			wantCode: protocol.ErrorAuthenticationFailed,
		},
		{
			name: "malformed_token",
			token: func(t *testing.T, _ *testEnv) string {
				return "not-a-jwt"
			},
			wantCode: protocol.ErrorAuthenticationFailed,
		},
		{
			name: "wrong_key",
			token: func(t *testing.T, _ *testEnv) string {
				return otherKeys.token(t)
			},
			wantCode: protocol.ErrorAuthenticationFailed,
		},
		{
			name: "expired_token",
			token: func(t *testing.T, env *testEnv) string {
				return expiredToken(env)
			},
			wantCode: protocol.ErrorAuthenticationFailed,
		},
		{
			name: "version_mismatch",
			token: func(t *testing.T, env *testEnv) string {
				return env.keys.token(t)
			},
			mutate: func(o *client.Options) {
				o.ProtocolVersion = protocol.ProtocolVersion + 1
			},
			wantCode: protocol.ErrorProtocolVersionMismatch,
		},
	}
	for _, tc := range transports() {
		for _, cs := range cases {
			t.Run(tc.name+"/"+cs.name, func(t *testing.T) {
				env := newTestEnv(t, nil)
				_, err := tc.dial(env, cs.token(t, env), cs.mutate)
				if err == nil {
					t.Fatal("expected handshake rejection")
				}
				var hsErr *client.HandshakeError
				if !errors.As(err, &hsErr) {
					t.Fatalf("error = %v, want *client.HandshakeError", err)
				}
				if hsErr.Ack.Accepted {
					t.Fatalf("ack accepted = true: %+v", hsErr.Ack)
				}
				if hsErr.Ack.ErrorCode != cs.wantCode {
					t.Fatalf("error code = %d, want %d (%+v)", hsErr.Ack.ErrorCode, cs.wantCode, hsErr.Ack)
				}
				if cs.wantCode == protocol.ErrorProtocolVersionMismatch && hsErr.Ack.ProtocolVersion != protocol.ProtocolVersion {
					t.Fatalf("ack protocol version = %d, want %d", hsErr.Ack.ProtocolVersion, protocol.ProtocolVersion)
				}
				waitFor(t, time.Second, func() bool {
					return env.srv.ActiveSessions() == 0
				}, "no active session after rejection")
				if env.srv.SnapshotStats().TotalRejected == 0 {
					t.Fatal("TotalRejected did not increment")
				}
			})
		}
	}
}

func TestGatewayRateLimit(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, func(cfg *game.Config) {
				cfg.Limits.RateBurst = 5
				cfg.Limits.RatePerSecond = 0.001
			})
			c, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial: %v", err)
			}
			defer c.Close()
			expectPlayerJoined(t, c)

			for i := 0; i < 30; i++ {
				ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
				_ = c.SendInput(ctx, protocol.ClientInput{Seq: uint32(i + 1)})
				cancel()
			}

			limitReached := false
			disconnected := false
			deadline := time.Now().Add(2 * time.Second)
			for time.Now().Before(deadline) {
				frame, err := recvFrame(t, c, 300*time.Millisecond)
				if err != nil {
					disconnected = true
					break
				}
				if protocol.MessageTypeOf(frame) == protocol.MessageError {
					em, derr := protocol.DecodeErrorMessage(frame)
					if derr == nil && em.Code == protocol.ErrorRateLimited {
						limitReached = true
						break
					}
				}
			}
			if !limitReached && !disconnected {
				t.Fatal("expected RateLimited error or disconnect from rate limit")
			}
			waitFor(t, 2*time.Second, func() bool {
				return env.srv.ActiveSessions() == 0
			}, "rate-limited session cleanup")
		})
	}
}

func TestGatewayMessageSizeLimits(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name+"/oversized_reliable", func(t *testing.T) {
			env := newTestEnv(t, func(cfg *game.Config) {
				cfg.Limits.MaxReliableMessage = 1024
				cfg.Limits.RateBurst = 1000
				cfg.Limits.RatePerSecond = 1000
			})
			c, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial: %v", err)
			}
			defer c.Close()
			expectPlayerJoined(t, c)

			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			_ = c.SendReliable(ctx, make([]byte, 2048))
			cancel()

			// Server should reject (Error frame or close) and drop the session.
			deadline := time.Now().Add(2 * time.Second)
			gotTooLargeOrClose := false
			for time.Now().Before(deadline) {
				frame, err := recvFrame(t, c, 250*time.Millisecond)
				if err != nil {
					gotTooLargeOrClose = true
					break
				}
				if protocol.MessageTypeOf(frame) == protocol.MessageError {
					em, derr := protocol.DecodeErrorMessage(frame)
					if derr == nil && em.Code == protocol.ErrorMessageTooLarge {
						gotTooLargeOrClose = true
						break
					}
				}
			}
			if !gotTooLargeOrClose {
				t.Fatal("expected MessageTooLarge error or disconnect")
			}
			waitFor(t, 2*time.Second, func() bool {
				return env.srv.ActiveSessions() == 0
			}, "oversized session cleanup")
		})
	}

	t.Run("webtransport/oversized_datagram", func(t *testing.T) {
		env := newTestEnv(t, func(cfg *game.Config) {
			cfg.Limits.MaxDatagramMessage = 64
			cfg.Limits.RateBurst = 1000
			cfg.Limits.RatePerSecond = 1000
		})
		c, err := env.dialWT(env.keys.token(t), nil)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer c.Close()
		expectPlayerJoined(t, c)

		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		_ = c.SendDatagram(ctx, make([]byte, 100))
		cancel()

		deadline := time.Now().Add(2 * time.Second)
		gotTooLargeOrClose := false
		for time.Now().Before(deadline) {
			frame, err := recvFrame(t, c, 250*time.Millisecond)
			if err != nil {
				gotTooLargeOrClose = true
				break
			}
			if protocol.MessageTypeOf(frame) == protocol.MessageError {
				em, derr := protocol.DecodeErrorMessage(frame)
				if derr == nil && em.Code == protocol.ErrorMessageTooLarge {
					gotTooLargeOrClose = true
					break
				}
			}
		}
		if !gotTooLargeOrClose {
			t.Fatal("expected MessageTooLarge error or disconnect for oversized datagram")
		}
		waitFor(t, 2*time.Second, func() bool {
			return env.srv.ActiveSessions() == 0
		}, "oversized datagram session cleanup")
	})
}

func TestGatewayHeartbeatAndIdleTimeout(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name+"/heartbeat_keeps_session_alive", func(t *testing.T) {
			env := newTestEnv(t, func(cfg *game.Config) {
				cfg.HeartbeatInterval = 40 * time.Millisecond
				cfg.IdleTimeout = 200 * time.Millisecond
			})
			c, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial: %v", err)
			}
			defer c.Close()
			expectPlayerJoined(t, c)

			time.Sleep(650 * time.Millisecond)
			if env.srv.ActiveSessions() != 1 {
				t.Fatalf("session closed despite heartbeat replies: active=%d", env.srv.ActiveSessions())
			}
			if c.HeartbeatsReceived() == 0 {
				t.Fatal("client received no heartbeat frames")
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			err = c.SendInput(ctx, protocol.ClientInput{Seq: 5})
			cancel()
			if err != nil {
				t.Fatalf("SendInput after heartbeat: %v", err)
			}
			waitFor(t, time.Second, func() bool {
				return env.srv.SnapshotStats().RoomInputs >= 1
			}, "input after heartbeat")
		})

		t.Run(tc.name+"/idle_timeout", func(t *testing.T) {
			env := newTestEnv(t, func(cfg *game.Config) {
				cfg.HeartbeatInterval = 40 * time.Millisecond
				cfg.IdleTimeout = 200 * time.Millisecond
			})
			c, err := tc.dial(env, env.keys.token(t), func(o *client.Options) {
				o.DisableAutoHeartbeat = true
			})
			if err != nil {
				t.Fatalf("dial: %v", err)
			}
			defer c.Close()
			expectPlayerJoined(t, c)

			waitFor(t, 2*time.Second, func() bool {
				return env.srv.ActiveSessions() == 0 && env.srv.SnapshotStats().RoomPlayers == 0
			}, "idle timeout cleanup")

			deadline := time.Now().Add(2 * time.Second)
			sawIdleTimeout := false
			for time.Now().Before(deadline) {
				frame, err := recvFrame(t, c, 250*time.Millisecond)
				if err != nil {
					break
				}
				if protocol.MessageTypeOf(frame) == protocol.MessageError {
					em, derr := protocol.DecodeErrorMessage(frame)
					if derr == nil && em.Code == protocol.ErrorIdleTimeout {
						sawIdleTimeout = true
						break
					}
				}
			}
			if !sawIdleTimeout {
				t.Fatal("expected IdleTimeout error message")
			}
		})
	}
}

func TestGatewayTimeoutAndDisconnectNoCrashOrLeak(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.HandshakeTimeout = 100 * time.Millisecond
		cfg.HeartbeatInterval = 100 * time.Millisecond
		cfg.IdleTimeout = 2 * time.Second
		cfg.MaxSessions = 8
	})

	// 1. A client that connects but never sends a Handshake must time out.
	raw, _, err := websocket.Dial(context.Background(), env.wsURL, nil)
	if err != nil {
		t.Fatalf("raw ws dial: %v", err)
	}
	readCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	_, _, err = raw.Read(readCtx)
	cancel()
	if err == nil {
		t.Fatal("expected handshake timeout close")
	}
	_ = raw.CloseNow()
	if env.srv.ActiveSessions() != 0 {
		t.Fatalf("active sessions after handshake timeout = %d", env.srv.ActiveSessions())
	}

	// 2. Repeated connect/relogin and abrupt disconnects must not leak
	// sessions or crash the server.
	for i := 0; i < 12; i++ {
		dial := env.dialWS
		if i%2 == 1 {
			dial = env.dialWT
		}
		c, err := dial(env.keys.token(t), nil)
		if err != nil {
			t.Fatalf("iteration %d dial: %v", i, err)
		}
		expectPlayerJoined(t, c)
		if err := c.Close(); err != nil {
			t.Fatalf("iteration %d close: %v", i, err)
		}
		waitFor(t, 2*time.Second, func() bool {
			st := env.srv.SnapshotStats()
			return st.ActiveSessions == 0 && st.RoomPlayers == 0
		}, "session cleanup after iteration")
	}

	// 3. Abrupt raw WebSocket disconnect after authentication is cleaned up.
	raw2, _, err := websocket.Dial(context.Background(), env.wsURL, nil)
	if err != nil {
		t.Fatalf("raw ws dial 2: %v", err)
	}
	tok := env.keys.token(t)
	hs := protocol.EncodeHandshake(protocol.Handshake{Version: protocol.ProtocolVersion, AccessToken: tok, ClientVersion: "raw"})
	if err := raw2.Write(context.Background(), websocket.MessageBinary, hs); err != nil {
		t.Fatalf("raw handshake write: %v", err)
	}
	_, ackFrame, err := raw2.Read(context.Background())
	if err != nil {
		t.Fatalf("raw ack read: %v", err)
	}
	ack, err := protocol.DecodeHandshakeAck(ackFrame)
	if err != nil || !ack.Accepted {
		t.Fatalf("raw ack = %+v err=%v", ack, err)
	}
	waitFor(t, time.Second, func() bool {
		return env.srv.ActiveSessions() == 1
	}, "raw session active")
	_ = raw2.CloseNow()
	waitFor(t, 2*time.Second, func() bool {
		st := env.srv.SnapshotStats()
		return st.ActiveSessions == 0 && st.RoomPlayers == 0
	}, "raw abrupt disconnect cleanup")

	// 4. Server still accepts new valid sessions after timeouts/disconnects.
	for _, tc := range transports() {
		c, err := tc.dial(env, env.keys.token(t), nil)
		if err != nil {
			t.Fatalf("post-disconnect dial %s: %v", tc.name, err)
		}
		expectPlayerJoined(t, c)
		_ = c.Close()
	}
	waitFor(t, 2*time.Second, func() bool {
		return env.srv.ActiveSessions() == 0 && env.srv.SnapshotStats().RoomPlayers == 0
	}, "final cleanup")
}
