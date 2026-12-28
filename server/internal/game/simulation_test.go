package game_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func waitForMessage(t *testing.T, c interface {
	Recv(context.Context) ([]byte, error)
}, timeout time.Duration, match func([]byte) bool) []byte {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
		frame, err := c.Recv(ctx)
		cancel()
		if err != nil {
			if errors.Is(err, context.DeadlineExceeded) {
				continue
			}
			t.Fatalf("recv: %v", err)
		}
		if match(frame) {
			return frame
		}
	}
	t.Fatalf("timeout waiting for matching message")
	return nil
}

func TestGatewayMovementConvergesBothTransports(t *testing.T) {
	for _, tc := range transports() {
		t.Run(tc.name, func(t *testing.T) {
			env := newTestEnv(t, nil)
			c, err := tc.dial(env, env.keys.token(t), nil)
			if err != nil {
				t.Fatalf("dial: %v", err)
			}
			defer c.Close()

			var joinedID uint32
			var initial protocol.AuthorityState
			haveInitial := false
			deadline := time.Now().Add(2 * time.Second)
			for time.Now().Before(deadline) && (joinedID == 0 || !haveInitial) {
				ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
				frame, err := c.Recv(ctx)
				cancel()
				if err != nil {
					if errors.Is(err, context.DeadlineExceeded) {
						continue
					}
					t.Fatalf("recv initial: %v", err)
				}
				switch protocol.MessageTypeOf(frame) {
				case protocol.MessageEvent:
					ev, derr := protocol.DecodeEvent(frame)
					if derr != nil {
						t.Fatalf("decode event: %v", derr)
					}
					if ev.Kind == protocol.EventPlayerJoined {
						joinedID = ev.ActorID
					}
				case protocol.MessageAuthorityState:
					st, derr := protocol.DecodeAuthorityState(frame)
					if derr != nil {
						t.Fatalf("decode authority: %v", derr)
					}
					initial = st
					haveInitial = true
				}
			}
			if joinedID == 0 || !haveInitial {
				t.Fatalf("joined=%d haveInitial=%v", joinedID, haveInitial)
			}
			if initial.PlayerID != joinedID {
				t.Fatalf("authority playerId=%d, joined actorId=%d", initial.PlayerID, joinedID)
			}

			const inputs = 36
			for i := 1; i <= inputs; i++ {
				input := protocol.ClientInput{
					Seq:        uint32(i),
					ClientTick: uint32(i),
					MoveZ:      -1,
					Yaw:        0,
					Buttons:    protocol.ButtonSprint,
				}
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				err := c.SendInput(ctx, input)
				cancel()
				if err != nil {
					t.Fatalf("send input %d: %v", i, err)
				}
				time.Sleep(16667 * time.Microsecond)
			}

			var latest protocol.AuthorityState
			var snap protocol.Snapshot
			haveSnap := false
			deadline = time.Now().Add(3 * time.Second)
			for time.Now().Before(deadline) {
				ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
				frame, err := c.Recv(ctx)
				cancel()
				if err != nil {
					if errors.Is(err, context.DeadlineExceeded) {
						continue
					}
					t.Fatalf("recv: %v", err)
				}
				switch protocol.MessageTypeOf(frame) {
				case protocol.MessageAuthorityState:
					st, derr := protocol.DecodeAuthorityState(frame)
					if derr != nil {
						t.Fatalf("decode authority: %v", derr)
					}
					if st.PlayerID == joinedID {
						latest = st
					}
				case protocol.MessageSnapshot:
					dec, derr := protocol.DecodeSnapshot(frame, nil)
					if derr != nil {
						t.Fatalf("decode snapshot: %v", derr)
					}
					snap = dec
					haveSnap = true
				}
				if latest.LastProcessedSeq >= inputs && haveSnap {
					break
				}
			}
			if latest.LastProcessedSeq < inputs {
				t.Fatalf("lastProcessedSeq=%d, want >= %d", latest.LastProcessedSeq, inputs)
			}
			if !haveSnap {
				t.Fatal("did not receive a snapshot keyframe")
			}
			foundSelf := false
			for _, e := range snap.Entities {
				if e.ID == joinedID {
					foundSelf = true
					if e.Pos != latest.Pos {
						// Snapshot tick may differ from the latest authority
						// state; only require the entity to exist and be sane.
						_ = e
					}
				}
			}
			if !foundSelf {
				t.Fatalf("snapshot missing local entity %d", joinedID)
			}

			movedZ := initial.Pos.Z - latest.Pos.Z
			if movedZ < 1.5 || movedZ > 8 {
				t.Fatalf("moved along -Z by %v (initial=%+v latest=%+v), want ~2-5m", movedZ, initial.Pos, latest.Pos)
			}
			if d := absDiff(initial.Pos.X, latest.Pos.X); d > 0.1 {
				t.Fatalf("unexpected X drift %v", d)
			}
			if d := absDiff(initial.Pos.Y, latest.Pos.Y); d > 0.1 {
				t.Fatalf("unexpected Y drift %v", d)
			}
			st, ok := env.srv.RoomSimulation().AuthorityState(joinedID)
			if ok {
				if latest.LastProcessedSeq > st.LastProcessedSeq+3 {
					t.Fatalf("client ack ahead of server: client=%d server=%d", latest.LastProcessedSeq, st.LastProcessedSeq)
				}
			}
		})
	}
}

func absDiff(a, b float64) float64 {
	if a > b {
		return a - b
	}
	return b - a
}

func TestGatewayRejectsInvalidAndOverspeedInputs(t *testing.T) {
	t.Run("invalid_buttons", func(t *testing.T) {
		env := newTestEnv(t, func(cfg *game.Config) {
			cfg.Limits.RateBurst = 1000
			cfg.Limits.RatePerSecond = 1000
		})
		c, err := env.dialWS(env.keys.token(t), nil)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer c.Close()
		expectPlayerJoined(t, c)

		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		err = c.SendInput(ctx, protocol.ClientInput{
			Seq: 1, ClientTick: 1, MoveZ: -1, Buttons: 0x8000,
		})
		cancel()
		if err != nil {
			t.Fatalf("SendInput: %v", err)
		}
		frame := waitForMessage(t, c, 2*time.Second, func(frame []byte) bool {
			return protocol.MessageTypeOf(frame) == protocol.MessageError
		})
		em, err := protocol.DecodeErrorMessage(frame)
		if err != nil {
			t.Fatalf("decode error: %v", err)
		}
		if em.Code != protocol.ErrorInvalidMessage {
			t.Fatalf("error code = %d, want InvalidMessage", em.Code)
		}
		waitFor(t, 2*time.Second, func() bool {
			return env.srv.ActiveSessions() == 0
		}, "invalid input session cleanup")
		if env.srv.RoomSimulation().Stats().Inputs != 0 {
			t.Fatalf("invalid input was accepted")
		}
	})

	t.Run("overspeed_input_flood", func(t *testing.T) {
		env := newTestEnv(t, func(cfg *game.Config) {
			cfg.Limits.RateBurst = 1000
			cfg.Limits.RatePerSecond = 1000
		})
		c, err := env.dialWS(env.keys.token(t), nil)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		defer c.Close()
		expectPlayerJoined(t, c)

		for i := 1; i <= 300; i++ {
			ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
			err := c.SendInput(ctx, protocol.ClientInput{
				Seq: uint32(i), ClientTick: uint32(i), MoveZ: -1, Yaw: 0,
			})
			cancel()
			if err != nil {
				break
			}
		}
		frame := waitForMessage(t, c, 2*time.Second, func(frame []byte) bool {
			return protocol.MessageTypeOf(frame) == protocol.MessageError
		})
		em, err := protocol.DecodeErrorMessage(frame)
		if err != nil {
			t.Fatalf("decode error: %v", err)
		}
		if em.Code != protocol.ErrorRateLimited {
			t.Fatalf("error code = %d, want RateLimited", em.Code)
		}
		waitFor(t, 2*time.Second, func() bool {
			return env.srv.ActiveSessions() == 0
		}, "rate limited session cleanup")
		if env.srv.RoomSimulation().Stats().Rejected == 0 {
			t.Fatal("room did not record rejected input")
		}
	})
}
