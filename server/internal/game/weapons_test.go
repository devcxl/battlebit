package game_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/devcxl/battlebit/server/internal/game/client"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func TestGatewayHandshakeRejectsIllegalAttachmentCombination(t *testing.T) {
	env := newTestEnv(t, nil)
	_, err := env.dialWS(env.keys.token(t), func(opts *client.Options) {
		opts.Loadout = protocol.LoadoutRequest{
			ClassID: "assault", Primary: "m4a1", Secondary: "m9",
			Gadget: "sledge_hammer", Armor: "heavy",
			Attachments: "primary=red_dot,primary=holo_sight",
		}
	})
	if err == nil {
		t.Fatal("expected handshake rejection for duplicate attachment slot")
	}
	var hsErr *client.HandshakeError
	if !errors.As(err, &hsErr) {
		t.Fatalf("error = %v, want HandshakeError", err)
	}
	if hsErr.Ack.ErrorCode != protocol.ErrorInvalidLoadout {
		t.Fatalf("error code = %d, want InvalidLoadout", hsErr.Ack.ErrorCode)
	}
	if env.srv.ActiveSessions() != 0 || env.srv.SnapshotStats().RoomPlayers != 0 {
		t.Fatalf("rejected attachment handshake leaked session: sessions=%d players=%d",
			env.srv.ActiveSessions(), env.srv.SnapshotStats().RoomPlayers)
	}
}

func TestGatewayAttachmentLoadoutStateAndRuntimeRejection(t *testing.T) {
	env := newTestEnv(t, nil)
	c, err := env.dialWS(env.keys.token(t), func(opts *client.Options) {
		opts.Loadout = protocol.LoadoutRequest{
			ClassID: "assault", Primary: "m4a1", Secondary: "m9",
			Gadget: "sledge_hammer", Armor: "heavy",
			Attachments: "secondary=laser_sight,primary=red_dot,primary=extended_mag",
		}
	})
	if err != nil {
		t.Fatalf("dial legal attachments: %v", err)
	}
	defer c.Close()
	ev := expectPlayerJoined(t, c)
	playerID := ev.ActorID
	sim := env.srv.RoomSimulation()

	initial := recvLoadoutState(t, c, 2*time.Second, func(st protocol.LoadoutState) bool {
		return st.PlayerID == playerID && st.ClassID == "assault"
	})
	if !initial.Accepted || !initial.Applied ||
		initial.Attachments != "primary=extended_mag,primary=red_dot,secondary=laser_sight" {
		t.Fatalf("initial loadout state = %+v", initial)
	}
	if initial.EffectiveStats == "" {
		t.Fatal("initial loadout state missing effectiveStats")
	}
	var effective struct {
		Primary struct {
			ID           string  `json:"id"`
			MagazineSize int     `json:"magazineSize"`
			ReserveAmmo  int     `json:"reserveAmmo"`
			ADSTime      float64 `json:"adsTime"`
		} `json:"primary"`
	}
	if err := json.Unmarshal([]byte(initial.EffectiveStats), &effective); err != nil {
		t.Fatalf("unmarshal effectiveStats: %v", err)
	}
	if effective.Primary.ID != "m4a1" || effective.Primary.MagazineSize != 40 || effective.Primary.ReserveAmmo != 140 {
		t.Fatalf("effectiveStats primary = %+v", effective.Primary)
	}
	st, ok := sim.CombatPlayerState(playerID)
	if !ok || st.WeaponID != "m4a1" || st.Ammo != 40 || st.Reserve != 140 {
		t.Fatalf("attachment effective combat state = %+v ok=%v", st, ok)
	}

	// Runtime illegal attachment is rejected with reason and audited; connection stays open.
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	err = c.SendLoadoutRequest(ctx, protocol.LoadoutRequest{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9",
		Gadget: "sledge_hammer", Armor: "heavy",
		Attachments: "primary=sniper_scope",
	})
	cancel()
	if err != nil {
		t.Fatalf("SendLoadoutRequest: %v", err)
	}
	rejected := recvLoadoutState(t, c, 2*time.Second, func(st protocol.LoadoutState) bool {
		return st.PlayerID == playerID && !st.Accepted
	})
	if rejected.Reason != "attachment_not_compatible" {
		t.Fatalf("rejected loadout state = %+v", rejected)
	}
	waitFor(t, time.Second, func() bool {
		return sim.LoadoutRejectCounts()["attachment_not_compatible"] >= 1
	}, "attachment reject audit")
}
