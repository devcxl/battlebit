package game_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/rules"
)

func recvLoadoutState(t *testing.T, c *client.Client, timeout time.Duration, pred func(protocol.LoadoutState) bool) protocol.LoadoutState {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		frame, err := recvFrame(t, c, 200*time.Millisecond)
		if err != nil {
			continue
		}
		if protocol.MessageTypeOf(frame) != protocol.MessageLoadoutState {
			continue
		}
		st, err := protocol.DecodeLoadoutState(frame)
		if err != nil {
			t.Fatalf("decode loadout state: %v", err)
		}
		if pred(st) {
			return st
		}
	}
	t.Fatal("timeout waiting for LoadoutState")
	return protocol.LoadoutState{}
}

func TestGatewayHandshakeRejectsInvalidLoadout(t *testing.T) {
	env := newTestEnv(t, nil)
	_, err := env.dialWS(env.keys.token(t), func(opts *client.Options) {
		opts.Loadout = protocol.LoadoutRequest{
			ClassID: "medic", Primary: "m249", Secondary: "m9", Gadget: "medic_kit", Armor: "standard",
		}
	})
	if err == nil {
		t.Fatal("expected handshake rejection for illegal class weapon")
	}
	var hsErr *client.HandshakeError
	if !errors.As(err, &hsErr) {
		t.Fatalf("error = %v, want HandshakeError", err)
	}
	if hsErr.Ack.ErrorCode != protocol.ErrorInvalidLoadout {
		t.Fatalf("error code = %d, want InvalidLoadout (%d)", hsErr.Ack.ErrorCode, protocol.ErrorInvalidLoadout)
	}
	if hsErr.Ack.Message == "" {
		t.Fatal("rejection message should include loadout reason")
	}
	if env.srv.ActiveSessions() != 0 || env.srv.SnapshotStats().RoomPlayers != 0 {
		t.Fatalf("rejected session leaked: sessions=%d players=%d", env.srv.ActiveSessions(), env.srv.SnapshotStats().RoomPlayers)
	}
}

func TestGatewayLoadoutSelectionAndRespawnApplication(t *testing.T) {
	env := newTestEnv(t, func(cfg *game.Config) {
		cfg.Rules = rules.Config{
			InitialTickets:       10,
			MatchDurationSeconds: 30,
			RespawnDelaySeconds:  0.1,
			TieRule:              rules.TieRuleDraw,
		}
	})
	c, err := env.dialWS(env.keys.token(t), func(opts *client.Options) {
		opts.Loadout = protocol.LoadoutRequest{
			ClassID: "medic", Primary: "mp7", Secondary: "m9", Gadget: "medic_kit", Armor: "standard",
		}
	})
	if err != nil {
		t.Fatalf("dial medic: %v", err)
	}
	defer c.Close()
	ev := expectPlayerJoined(t, c)
	playerID := ev.ActorID
	sim := env.srv.RoomSimulation()

	// Handshake loadout is applied immediately and reported as captain of blue team.
	initial := recvLoadoutState(t, c, 2*time.Second, func(st protocol.LoadoutState) bool {
		return st.PlayerID == playerID && st.ClassID == "medic"
	})
	if !initial.Accepted || !initial.Applied || initial.Bandages != 20 || initial.MaxArmor != 30 ||
		initial.MaxHealth != 100 || !initial.IsCaptain {
		t.Fatalf("initial loadout state = %+v", initial)
	}
	st, ok := sim.CombatPlayerState(playerID)
	if !ok || st.WeaponID != "mp7" || st.Armor != 30 || st.Health != 100 {
		t.Fatalf("medic combat state = %+v ok=%v", st, ok)
	}

	// Illegal runtime loadout request is rejected with reason + audit; connection stays open.
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	err = c.SendLoadoutRequest(ctx, protocol.LoadoutRequest{
		ClassID: "medic", Primary: "m249", Secondary: "m9", Gadget: "medic_kit", Armor: "standard",
	})
	cancel()
	if err != nil {
		t.Fatalf("SendLoadoutRequest invalid: %v", err)
	}
	rejected := recvLoadoutState(t, c, 2*time.Second, func(st protocol.LoadoutState) bool {
		return st.PlayerID == playerID && !st.Accepted
	})
	if rejected.Reason != "weapon_not_allowed" || rejected.ClassID != "medic" {
		t.Fatalf("rejected loadout state = %+v", rejected)
	}
	waitFor(t, time.Second, func() bool {
		return sim.LoadoutRejectCounts()["weapon_not_allowed"] >= 1
	}, "loadout reject audit")

	// Valid support selection is accepted as pending and applied after respawn.
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	err = c.SendLoadoutRequest(ctx, protocol.LoadoutRequest{
		ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy",
	})
	cancel()
	if err != nil {
		t.Fatalf("SendLoadoutRequest support: %v", err)
	}
	pending := recvLoadoutState(t, c, 2*time.Second, func(st protocol.LoadoutState) bool {
		return st.PlayerID == playerID && st.ClassID == "support"
	})
	if !pending.Accepted || pending.Applied || pending.Bandages != 6 || pending.MaxArmor != 50 ||
		pending.MaxHealth != 125 || pending.Primary != "m249" {
		t.Fatalf("pending support state = %+v", pending)
	}

	if !sim.SetPlayerVitals(playerID, 0, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	if err := sim.RequestMedicalAction(playerID, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("give up: %v", err)
	}
	waitFor(t, 2*time.Second, func() bool {
		ms, ok := sim.MatchStateForPlayer(playerID)
		return ok && ms.Dead && ms.CanRespawn
	}, "respawn ready")
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	err = c.SendRespawnRequest(ctx, protocol.RespawnRequest{SpawnID: "base"})
	cancel()
	if err != nil {
		t.Fatalf("SendRespawnRequest: %v", err)
	}
	applied := recvLoadoutState(t, c, 2*time.Second, func(st protocol.LoadoutState) bool {
		return st.PlayerID == playerID && st.ClassID == "support" && st.Applied
	})
	if !applied.Accepted || applied.Bandages != 6 || applied.MaxArmor != 50 || applied.MaxHealth != 125 {
		t.Fatalf("applied support state = %+v", applied)
	}
	st, ok = sim.CombatPlayerState(playerID)
	if !ok || st.Dead || st.WeaponID != "m249" || st.Armor != 50 || st.Health != 125 {
		t.Fatalf("support combat state after respawn = %+v ok=%v", st, ok)
	}
	ls, ok := sim.LoadoutForPlayer(playerID)
	if !ok || ls.ClassID != "support" || ls.Bandages != 6 || !ls.IsCaptain {
		t.Fatalf("loadout after respawn = %+v ok=%v", ls, ok)
	}
}
