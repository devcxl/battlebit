package game_test

import (
	"context"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/room"
	"github.com/devcxl/battlebit/server/internal/rules"
)

// TestGatewayConquestRespawnAndTicketSettlement drives a real WebSocket game
// to settlement: death -> ticket cost -> cooldown rejection -> respawn ->
// second death -> tickets depleted -> MatchEnded broadcast.
func TestGatewayConquestRespawnAndTicketSettlement(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.Rules = rules.Config{
			InitialTickets:       2,
			MatchDurationSeconds: 10,
			RespawnDelaySeconds:  0.2,
			TieRule:              rules.TieRuleDraw,
		}
	})
	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	ev := expectPlayerJoined(t, c)
	playerID := ev.ActorID
	col := startEventCollector(c)
	defer col.close()

	sim := env.srv.RoomSimulation()
	waitFor(t, 2*time.Second, func() bool {
		return sim.PlayerCount() == 1
	}, "player joined simulation")

	// Kill the blue player once: ticket deducted, respawn cooldown active.
	if !sim.SetPlayerVitals(playerID, 0, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	if err := sim.RequestMedicalAction(playerID, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("give up: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		res := sim.MatchResult()
		return res.Status == rules.StatusRunning && res.BlueTickets == 1
	}, "death ticket deduction")
	ms, ok := sim.MatchStateForPlayer(playerID)
	if !ok || !ms.Dead || ms.RespawnRemainingMs == 0 || ms.CanRespawn {
		t.Fatalf("dead match state = %+v ok=%v", ms, ok)
	}

	// Early respawn request is rejected and audited, connection stays alive.
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	err = c.SendRespawnRequest(ctx, protocol.RespawnRequest{SpawnID: "base"})
	cancel()
	if err != nil {
		t.Fatalf("SendRespawnRequest: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		return sim.RespawnRejectCounts()["cooldown"] >= 1 &&
			col.hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventRespawnDenied && ev.ActorID == playerID && ev.Text == "cooldown"
			})
	}, "cooldown denial event + audit")

	// Wait for respawn readiness, then respawn at base.
	waitFor(t, 3*time.Second, func() bool {
		m, ok := sim.MatchStateForPlayer(playerID)
		return ok && m.Dead && m.CanRespawn
	}, "respawn ready")
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	err = c.SendRespawnRequest(ctx, protocol.RespawnRequest{SpawnID: "base"})
	cancel()
	if err != nil {
		t.Fatalf("SendRespawnRequest after cooldown: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		st, ok := sim.CombatPlayerState(playerID)
		return ok && !st.Dead && st.Health == 100 &&
			col.hasEvent(func(ev protocol.Event) bool {
				return ev.Kind == protocol.EventPlayerSpawned && ev.ActorID == playerID && ev.Text == "base"
			})
	}, "respawn accepted")

	// Second death drains blue's last ticket and ends the match.
	if !sim.SetPlayerVitals(playerID, 0, 0) {
		t.Fatal("second SetPlayerVitals failed")
	}
	if err := sim.RequestMedicalAction(playerID, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("second give up: %v", err)
	}
	waitFor(t, 3*time.Second, func() bool {
		res := sim.MatchResult()
		return res.Status == rules.StatusFinished && res.Winner == rules.TeamRed && res.Reason == "tickets_depleted"
	}, "match finished by tickets")
	waitFor(t, 2*time.Second, func() bool {
		return col.hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventMatchEnded && ev.ActorID == uint32(room.TeamRed) && ev.Text == "tickets_depleted"
		})
	}, "MatchEnded event broadcast")

	// After settlement respawn requests are denied as match_finished.
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	err = c.SendRespawnRequest(ctx, protocol.RespawnRequest{SpawnID: "base"})
	cancel()
	if err != nil {
		t.Fatalf("SendRespawnRequest after finish: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		return sim.RespawnRejectCounts()["match_finished"] >= 1
	}, "match_finished denial")
}

// TestGatewayConquestTimeLimitDraw verifies the configurable tie rule
// (default draw) using a short match duration over the real gateway.
func TestGatewayConquestTimeLimitDraw(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.Rules = rules.Config{
			InitialTickets:       10,
			MatchDurationSeconds: 0.35,
			TieRule:              rules.TieRuleDraw,
		}
	})
	c, err := env.dialWS(env.keys.token(t), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	expectPlayerJoined(t, c)
	col := startEventCollector(c)
	defer col.close()

	sim := env.srv.RoomSimulation()
	waitFor(t, 3*time.Second, func() bool {
		res := sim.MatchResult()
		return res.Status == rules.StatusFinished && res.Winner == rules.TeamNeutral && res.Reason == "time_limit_tie"
	}, "time limit draw settlement")
	waitFor(t, 2*time.Second, func() bool {
		return col.hasEvent(func(ev protocol.Event) bool {
			return ev.Kind == protocol.EventMatchEnded && ev.ActorID == 0 && ev.Text == "time_limit_tie"
		})
	}, "time limit MatchEnded event")
}
