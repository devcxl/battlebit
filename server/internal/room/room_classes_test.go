package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/protocol"
)

func decodeLoadoutStates(t *testing.T, frames []Outbound) map[uint32]protocol.LoadoutState {
	t.Helper()
	out := make(map[uint32]protocol.LoadoutState)
	for _, f := range frames {
		if protocol.MessageTypeOf(f.Data) != protocol.MessageLoadoutState {
			continue
		}
		st, err := protocol.DecodeLoadoutState(f.Data)
		if err != nil {
			t.Fatalf("decode loadout state: %v", err)
		}
		out[st.PlayerID] = st
	}
	return out
}

func loadoutRoom(t *testing.T) *Room {
	t.Helper()
	return newRulesRoom(t, []mapbake.ControlPoint{
		{ID: "A", Name: "A", Position: mapbake.Vec3{60, 0, 60}, Radius: 10},
	}, nil)
}

func TestRoomJoinWithLoadoutAppliesFiveClasses(t *testing.T) {
	loadouts := []struct {
		class     string
		loadout   classes.Loadout
		primary   string
		bandages  int
		armor     uint8
		maxHealth uint8
		speed     float64
	}{
		{"assault", classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"}, "m4a1", 6, 50, 100, 1.0},
		{"medic", classes.Loadout{ClassID: "medic", Primary: "mp7", Secondary: "m9", Gadget: "medic_kit", Armor: "standard"}, "mp7", 20, 30, 100, 1.0},
		{"engineer", classes.Loadout{ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9", Gadget: "repair_tool", Armor: "standard"}, "scorpion_evo", 6, 30, 100, 0.98},
		{"support", classes.Loadout{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy"}, "m249", 6, 50, 125, 0.92},
		{"recon", classes.Loadout{ClassID: "recon", Primary: "m200", Secondary: "m9", Gadget: "air_drone", Armor: "light"}, "m200", 5, 15, 90, 1.03},
	}
	for _, tc := range loadouts {
		t.Run(tc.class, func(t *testing.T) {
			r := loadoutRoom(t)
			id, err := r.JoinWithLoadout(tc.loadout)
			if err != nil {
				t.Fatalf("JoinWithLoadout: %v", err)
			}
			st, ok := r.CombatPlayerState(id)
			if !ok {
				t.Fatal("missing combat state")
			}
			if st.WeaponID != tc.primary || st.Armor != tc.armor || st.Health != tc.maxHealth {
				t.Fatalf("state = %+v, want primary=%s armor=%d health=%d", st, tc.primary, tc.armor, tc.maxHealth)
			}
			ls, ok := r.LoadoutForPlayer(id)
			if !ok {
				t.Fatal("missing loadout state")
			}
			if !ls.Accepted || !ls.Applied || ls.ClassID != tc.class ||
				ls.Primary != tc.primary || int(ls.Bandages) != tc.bandages ||
				int(ls.MaxArmor) != int(tc.armor) || int(ls.MaxHealth) != int(tc.maxHealth) ||
				ls.MoveSpeedMultiplier != tc.speed {
				t.Fatalf("loadout state = %+v, want class=%s primary=%s bandages=%d armor=%d health=%d speed=%v",
					ls, tc.class, tc.primary, tc.bandages, tc.armor, tc.maxHealth, tc.speed)
			}
			p := r.players[id]
			if p.Bandages != tc.bandages || p.MaxBandages != tc.bandages || p.MaxHealth != tc.maxHealth ||
				p.MoveSpeedMultiplier != tc.speed {
				t.Fatalf("player class fields = class=%s bandages=%d/%d health=%d speed=%v",
					p.ClassID, p.Bandages, p.MaxBandages, p.MaxHealth, p.MoveSpeedMultiplier)
			}
			if tc.class == "assault" && p.Weapon.ReloadSpeedMultiplier != 1.25 {
				t.Fatalf("assault reload passive = %v, want 1.25", p.Weapon.ReloadSpeedMultiplier)
			}
			// First emitted step carries an accepted LoadoutState and the
			// class/loadout changed event.
			frames := r.Step()
			states := decodeLoadoutStates(t, frames)
			sent, ok := states[id]
			if !ok || sent.ClassID != tc.class || !sent.Applied {
				t.Fatalf("sent loadout state = %+v ok=%v", sent, ok)
			}
			foundEvent := false
			for _, ev := range decodeEvents(t, frames) {
				if ev.Kind == protocol.EventPlayerLoadoutChanged && ev.ActorID == id && ev.Text == tc.class {
					foundEvent = true
				}
			}
			if !foundEvent {
				t.Fatalf("missing PlayerLoadoutChanged event for %s", tc.class)
			}
		})
	}
}

func TestRoomJoinWithLoadoutRejectsIllegal(t *testing.T) {
	cases := []struct {
		name    string
		loadout classes.Loadout
		reason  string
	}{
		{"invalid_class", classes.Loadout{ClassID: "squad_leader"}, classes.ReasonInvalidClass},
		{"medic_lmg", classes.Loadout{ClassID: "medic", Primary: "m249"}, classes.ReasonWeaponNotAllowed},
		{"support_ar", classes.Loadout{ClassID: "support", Primary: "m4a1"}, classes.ReasonWeaponNotAllowed},
		{"recon_smg", classes.Loadout{ClassID: "recon", Primary: "mp7"}, classes.ReasonWeaponNotAllowed},
		{"unknown_weapon", classes.Loadout{ClassID: "assault", Primary: "missing_gun"}, classes.ReasonUnknownWeapon},
		{"pistol_as_primary", classes.Loadout{ClassID: "assault", Primary: "m9"}, classes.ReasonInvalidSlot},
		{"rifle_as_secondary", classes.Loadout{ClassID: "assault", Secondary: "m4a1"}, classes.ReasonInvalidSlot},
		{"wrong_gadget", classes.Loadout{ClassID: "medic", Gadget: "rpg7"}, classes.ReasonInvalidGadget},
		{"wrong_armor", classes.Loadout{ClassID: "recon", Armor: "exo"}, classes.ReasonInvalidArmor},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := loadoutRoom(t)
			_, err := r.JoinWithLoadout(tc.loadout)
			if err == nil {
				t.Fatal("expected rejection")
			}
			var verr *classes.ValidationError
			if !errors.As(err, &verr) || verr.Reason != tc.reason {
				t.Fatalf("error = %v, want reason %s", err, tc.reason)
			}
			if r.PlayerCount() != 0 {
				t.Fatalf("player count = %d after rejected join, want 0", r.PlayerCount())
			}
		})
	}
}

func TestRoomRequestLoadoutValidatesAndAppliesOnRespawn(t *testing.T) {
	r := loadoutRoom(t)
	id, err := r.JoinWithLoadout(classes.Loadout{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"})
	if err != nil {
		t.Fatalf("join: %v", err)
	}

	// Invalid loadout is rejected, audited, and acknowledged with reason.
	err = r.RequestLoadout(id, classes.Loadout{ClassID: "medic", Primary: "m249", Secondary: "m9", Gadget: "medic_kit", Armor: "standard"})
	if err == nil {
		t.Fatal("expected invalid loadout error")
	}
	frames := r.Step()
	states := decodeLoadoutStates(t, frames)
	rej, ok := states[id]
	if !ok || rej.Accepted || rej.Reason != classes.ReasonWeaponNotAllowed || rej.ClassID != "assault" {
		t.Fatalf("rejection state = %+v ok=%v", rej, ok)
	}
	if r.LoadoutRejectCounts()[classes.ReasonWeaponNotAllowed] != 1 {
		t.Fatalf("reject counts = %+v", r.LoadoutRejectCounts())
	}
	if len(r.LoadoutRejectLog()) != 1 || r.LoadoutRejectLog()[0].Reason != classes.ReasonWeaponNotAllowed {
		t.Fatalf("reject log = %+v", r.LoadoutRejectLog())
	}

	// Valid medic selection is pending until the next respawn.
	err = r.RequestLoadout(id, classes.Loadout{ClassID: "medic", Primary: "m4a1", Secondary: "m9", Gadget: "medic_kit", Armor: "standard"})
	if err != nil {
		t.Fatalf("RequestLoadout medic: %v", err)
	}
	frames = r.Step()
	states = decodeLoadoutStates(t, frames)
	pending, ok := states[id]
	if !ok || !pending.Accepted || pending.Applied || pending.ClassID != "medic" ||
		pending.Primary != "m4a1" || pending.Bandages != 20 || pending.MaxArmor != 30 {
		t.Fatalf("pending state = %+v ok=%v", pending, ok)
	}
	// Still assault before respawn.
	if st, _ := r.CombatPlayerState(id); st.WeaponID != "m4a1" || st.Armor != 50 {
		t.Fatalf("pre-respawn state = %+v, want assault active", st)
	}

	// Kill and respawn: pending medic loadout is applied on respawn.
	r.SetPlayerVitals(id, 0, 0)
	if err := r.RequestMedicalAction(id, protocol.MedicalActionGiveUp, 0); err != nil {
		t.Fatalf("GiveUp: %v", err)
	}
	r.Step() // death processed, 1 tick cooldown
	r.Step() // cooldown elapsed
	if err := r.RequestRespawn(id, "base"); err != nil {
		t.Fatalf("RequestRespawn: %v", err)
	}
	frames = r.Step()
	states = decodeLoadoutStates(t, frames)
	applied, ok := states[id]
	if !ok || !applied.Accepted || !applied.Applied || applied.ClassID != "medic" ||
		applied.Bandages != 20 || applied.MaxArmor != 30 || applied.MaxHealth != 100 {
		t.Fatalf("applied state = %+v ok=%v", applied, ok)
	}
	st, _ := r.CombatPlayerState(id)
	if st.Dead || st.WeaponID != "m4a1" || st.Armor != 30 || st.Health != 100 {
		t.Fatalf("post-respawn state = %+v, want medic m4a1 armor 30", st)
	}
	p := r.players[id]
	if p.Bandages != 20 || p.ClassID != "medic" {
		t.Fatalf("post-respawn player = class=%s bandages=%d", p.ClassID, p.Bandages)
	}
}

func TestRoomClassMoveSpeedAndArmorReductionApplied(t *testing.T) {
	// Recon moves faster than Support in the same number of ticks.
	r := loadoutRoom(t)
	recon, err := r.JoinWithLoadout(classes.Loadout{ClassID: "recon", Primary: "m200", Secondary: "m9", Gadget: "air_drone", Armor: "light"})
	if err != nil {
		t.Fatalf("recon join: %v", err)
	}
	support, err := r.JoinWithLoadout(classes.Loadout{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy"})
	if err != nil {
		t.Fatalf("support join: %v", err)
	}
	r.TeleportPlayer(recon, mapbake.Vec3{0, 0, 0}, 0, 0)
	r.TeleportPlayer(support, mapbake.Vec3{0, 0, 0}, 0, 0)
	for i := uint32(1); i <= 20; i++ {
		submit(t, r, recon, protocol.ClientInput{Seq: i, ClientTick: i, MoveX: 1, Yaw: 0})
		submit(t, r, support, protocol.ClientInput{Seq: i, ClientTick: i, MoveX: 1, Yaw: 0})
		r.Step()
	}
	rp, _ := r.Position(recon)
	sp, _ := r.Position(support)
	reconDist := math.Hypot(rp[0], rp[2])
	supportDist := math.Hypot(sp[0], sp[2])
	if reconDist <= supportDist {
		t.Fatalf("recon distance %.3f should exceed support %.3f", reconDist, supportDist)
	}
	// Armor reduction is stored per active armor option.
	if r.players[recon].ArmorReduction <= 0 || r.players[support].ArmorReduction <= r.players[recon].ArmorReduction {
		t.Fatalf("armor reductions recon=%v support=%v", r.players[recon].ArmorReduction, r.players[support].ArmorReduction)
	}
}

func TestRoomCaptainAnyClass(t *testing.T) {
	r := loadoutRoom(t)
	classLoadouts := []classes.Loadout{
		{ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy"},
		{ClassID: "medic", Primary: "mp7", Secondary: "m9", Gadget: "medic_kit", Armor: "standard"},
		{ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9", Gadget: "repair_tool", Armor: "standard"},
		{ClassID: "support", Primary: "m249", Secondary: "m9", Gadget: "heavy_ammo_kit", Armor: "heavy"},
		{ClassID: "recon", Primary: "m200", Secondary: "m9", Gadget: "air_drone", Armor: "light"},
	}
	ids := make([]uint32, 0, len(classLoadouts))
	for _, l := range classLoadouts {
		id, err := r.JoinWithLoadout(l)
		if err != nil {
			t.Fatalf("join %s: %v", l.ClassID, err)
		}
		ids = append(ids, id)
	}
	// Each team (blue slots 1,3,5 and red slots 2,4) has a captain automatically.
	if capID, ok := r.CaptainForTeam(TeamBlue); !ok || capID != ids[0] {
		t.Fatalf("blue auto captain = %d ok=%v, want %d", capID, ok, ids[0])
	}
	if capID, ok := r.CaptainForTeam(TeamRed); !ok || capID != ids[1] {
		t.Fatalf("red auto captain = %d ok=%v, want %d", capID, ok, ids[1])
	}
	// Any class can be assigned captain; LoadoutState reports it.
	for i, id := range ids {
		if err := r.SetCaptain(id); err != nil {
			t.Fatalf("SetCaptain(%d): %v", id, err)
		}
		if !r.IsCaptain(id) {
			t.Fatalf("player %d class %s not captain", id, classLoadouts[i].ClassID)
		}
		ls, ok := r.LoadoutForPlayer(id)
		if !ok || !ls.IsCaptain || ls.ClassID != classLoadouts[i].ClassID {
			t.Fatalf("loadout state after captain = %+v ok=%v", ls, ok)
		}
		// Only one captain per team.
		capCount := 0
		for _, other := range ids {
			if r.players[other].Team == r.players[id].Team && r.players[other].IsCaptain {
				capCount++
			}
		}
		if capCount != 1 {
			t.Fatalf("team captain count = %d, want 1", capCount)
		}
	}
	// Captain leaving promotes a teammate of a different class.
	blueCaptain := ids[0]
	if err := r.SetCaptain(blueCaptain); err != nil {
		t.Fatal(err)
	}
	r.Leave(blueCaptain)
	newCap, ok := r.CaptainForTeam(TeamBlue)
	if !ok || newCap == blueCaptain || !r.IsCaptain(newCap) {
		t.Fatalf("promoted captain = %d ok=%v", newCap, ok)
	}
}
