package room

import (
	"errors"
	"math"
	"testing"

	"github.com/devcxl/battlebit/server/internal/protocol"
)

type socialFrames struct {
	chat     map[uint32][]protocol.ChatMessage
	markers  map[uint32][]protocol.MarkerState
	events   map[uint32][]protocol.Event
	markerBy map[uint32]protocol.MarkerState
}

func stepSocialFrames(t *testing.T, r *Room) socialFrames {
	t.Helper()
	frames := r.Step()
	out := socialFrames{
		chat:     map[uint32][]protocol.ChatMessage{},
		markers:  map[uint32][]protocol.MarkerState{},
		events:   map[uint32][]protocol.Event{},
		markerBy: map[uint32]protocol.MarkerState{},
	}
	for _, f := range frames {
		switch protocol.MessageTypeOf(f.Data) {
		case protocol.MessageChatMessage:
			msg, err := protocol.DecodeChatMessage(f.Data)
			if err != nil {
				t.Fatalf("decode chat message: %v", err)
			}
			out.chat[f.PlayerID] = append(out.chat[f.PlayerID], msg)
		case protocol.MessageMarkerState:
			st, err := protocol.DecodeMarkerState(f.Data)
			if err != nil {
				t.Fatalf("decode marker state: %v", err)
			}
			out.markers[f.PlayerID] = append(out.markers[f.PlayerID], st)
			out.markerBy[f.PlayerID] = st
		case protocol.MessageEvent:
			ev, err := protocol.DecodeEvent(f.Data)
			if err != nil {
				t.Fatalf("decode event: %v", err)
			}
			out.events[f.PlayerID] = append(out.events[f.PlayerID], ev)
		}
	}
	return out
}

func newSocialRoom(t *testing.T, mutate func(*Config)) *Room {
	t.Helper()
	world := syntheticWorld(t, 400, 2, nil, nil, farSpawns())
	return newTestRoom(t, world, 1, mutate)
}

func joinTeams(t *testing.T, r *Room) (blueA, blueB, blueAlone, redA, redB uint32) {
	t.Helper()
	ids := make([]uint32, 5)
	for i := range ids {
		id, err := r.Join()
		if err != nil {
			t.Fatal(err)
		}
		ids[i] = id
	}
	blueA, blueB, blueAlone, redA, redB = ids[0], ids[1], ids[2], ids[3], ids[4]
	// Default team assignment alternates blue/red by slot; normalize explicitly.
	r.SetPlayerTeam(blueA, TeamBlue)
	r.SetPlayerTeam(blueB, TeamBlue)
	r.SetPlayerTeam(blueAlone, TeamBlue)
	r.SetPlayerTeam(redA, TeamRed)
	r.SetPlayerTeam(redB, TeamRed)
	return
}

func TestRoomChatChannelsIsolationAndIdentity(t *testing.T) {
	r := newSocialRoom(t, func(c *Config) {
		c.Chat.RateBurst = 20
		c.Chat.RatePerSecond = 20
	})
	blueA, blueB, blueAlone, redA, redB := joinTeams(t, r)
	if err := r.RequestSquad(blueA, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	sq, ok := r.SquadOf(blueA)
	if !ok {
		t.Fatal("squad not created")
	}
	if err := r.RequestSquad(blueB, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}

	// All channel reaches every team; sender receives own authoritative echo.
	if err := r.RequestChat(blueA, protocol.ChatChannelAll, "  hello all  "); err != nil {
		t.Fatalf("all chat: %v", err)
	}
	fr := stepSocialFrames(t, r)
	for _, id := range []uint32{blueA, blueB, blueAlone, redA, redB} {
		msgs := fr.chat[id]
		if len(msgs) != 1 {
			t.Fatalf("player %d got %d all messages, want 1", id, len(msgs))
		}
		m := msgs[0]
		if m.Channel != protocol.ChatChannelAll || m.SenderID != blueA || m.Text != "hello all" ||
			m.Team != uint32(TeamBlue) || m.SquadID != sq.ID || m.TimestampMs == 0 {
			t.Fatalf("all message = %+v", m)
		}
	}

	// Team channel reaches only same-team players (including non-squad blue).
	if err := r.RequestChat(blueA, protocol.ChatChannelTeam, "team only"); err != nil {
		t.Fatalf("team chat: %v", err)
	}
	fr = stepSocialFrames(t, r)
	for _, id := range []uint32{blueA, blueB, blueAlone} {
		if got := fr.chat[id]; len(got) != 1 || got[0].Channel != protocol.ChatChannelTeam {
			t.Fatalf("blue %d team messages = %+v", id, got)
		}
	}
	for _, id := range []uint32{redA, redB} {
		if got := fr.chat[id]; len(got) != 0 {
			t.Fatalf("red %d received team chat: %+v", id, got)
		}
	}

	// Squad channel reaches only members of the sender's squad.
	if err := r.RequestChat(blueA, protocol.ChatChannelSquad, "squad only"); err != nil {
		t.Fatalf("squad chat: %v", err)
	}
	fr = stepSocialFrames(t, r)
	for _, id := range []uint32{blueA, blueB} {
		if got := fr.chat[id]; len(got) != 1 || got[0].Channel != protocol.ChatChannelSquad || got[0].SquadID != sq.ID {
			t.Fatalf("squad member %d squad messages = %+v", id, got)
		}
	}
	for _, id := range []uint32{blueAlone, redA, redB} {
		if got := fr.chat[id]; len(got) != 0 {
			t.Fatalf("non-squad player %d received squad chat: %+v", id, got)
		}
	}

	// Non-squad player cannot bypass into Squad channel: rejected + audited + targeted event only.
	if err := r.RequestChat(blueAlone, protocol.ChatChannelSquad, "let me in"); !errors.Is(err, ErrChatNotInSquad) {
		t.Fatalf("non-squad squad chat = %v, want ErrChatNotInSquad", err)
	}
	fr = stepSocialFrames(t, r)
	if len(fr.chat) != 0 {
		t.Fatalf("rejected squad chat leaked messages: %+v", fr.chat)
	}
	for id, evs := range fr.events {
		for _, ev := range evs {
			if ev.Kind == protocol.EventChatRejected {
				if id != blueAlone {
					t.Fatalf("chat rejection delivered to wrong player %d", id)
				}
				if ev.ActorID != blueAlone || ev.Text != "not_in_squad" || ev.Param1 != protocol.ChatChannelSquad {
					t.Fatalf("rejection event = %+v", ev)
				}
			}
		}
	}
	if r.ChatRejectCounts()["not_in_squad"] != 1 {
		t.Fatalf("reject counts = %+v", r.ChatRejectCounts())
	}
	if log := r.ChatRejectLog(); len(log) != 1 || log[0].Reason != "not_in_squad" || log[0].PlayerID != blueAlone {
		t.Fatalf("reject log = %+v", log)
	}

	// Cross-team channel enforcement: red team message not seen by blue.
	if err := r.RequestChat(redA, protocol.ChatChannelTeam, "red only"); err != nil {
		t.Fatal(err)
	}
	fr = stepSocialFrames(t, r)
	for _, id := range []uint32{redA, redB} {
		if len(fr.chat[id]) != 1 || fr.chat[id][0].Text != "red only" {
			t.Fatalf("red %d = %+v", id, fr.chat[id])
		}
	}
	for _, id := range []uint32{blueA, blueB, blueAlone} {
		if len(fr.chat[id]) != 0 {
			t.Fatalf("blue %d saw red team chat: %+v", id, fr.chat[id])
		}
	}
}

func TestRoomChatValidationAuditAndTargetedRejections(t *testing.T) {
	r := newSocialRoom(t, nil)
	blue, _, _, red, _ := joinTeams(t, r)

	cases := []struct {
		name    string
		channel uint32
		text    string
		reason  string
		err     error
	}{
		{"empty", protocol.ChatChannelAll, "   ", "empty", ErrChatEmpty},
		{"control", protocol.ChatChannelAll, "bad\x00text", "control_chars", ErrChatControlChars},
		{"newline", protocol.ChatChannelAll, "line1\nline2", "control_chars", ErrChatControlChars},
		{"zero width", protocol.ChatChannelAll, "hi\u200b", "control_chars", ErrChatControlChars},
		{"invalid utf8", protocol.ChatChannelAll, string([]byte{0xff, 0xfe}), "invalid_utf8", ErrChatInvalidUTF8},
		{"long", protocol.ChatChannelAll, string(make([]rune, 201)), "too_long", ErrChatTooLong},
		{"invalid channel", 9, "hello", "invalid_channel", ErrChatInvalidChannel},
	}
	expected := map[string]uint64{}
	for i, tc := range cases {
		text := tc.text
		if tc.name == "long" {
			buf := make([]rune, 201)
			for j := range buf {
				buf[j] = 'a'
			}
			text = string(buf)
		}
		err := r.RequestChat(blue, tc.channel, text)
		if !errors.Is(err, tc.err) {
			t.Fatalf("%s: err = %v, want %v", tc.name, err, tc.err)
		}
		expected[tc.reason]++
		counts := r.ChatRejectCounts()
		if counts[tc.reason] != expected[tc.reason] {
			t.Fatalf("%s: reject counts = %+v, want %s=%d", tc.name, counts, tc.reason, expected[tc.reason])
		}
		_ = i
	}
	fr := stepSocialFrames(t, r)
	if len(fr.chat) != 0 {
		t.Fatalf("rejected messages leaked: %+v", fr.chat)
	}
	rejectedBy := map[uint32]int{}
	for id, evs := range fr.events {
		for _, ev := range evs {
			if ev.Kind == protocol.EventChatRejected {
				rejectedBy[id]++
			}
		}
	}
	if len(rejectedBy) != 1 || rejectedBy[blue] != len(cases) {
		t.Fatalf("chat rejection delivery = %+v, want only blue=%d", rejectedBy, len(cases))
	}
	if len(r.ChatRejectLog()) != len(cases) {
		t.Fatalf("reject log len = %d", len(r.ChatRejectLog()))
	}

	// Exactly 200 runes (including multibyte) is accepted; 201 is rejected.
	ok := make([]rune, 200)
	for i := range ok {
		ok[i] = '你'
	}
	if err := r.RequestChat(blue, protocol.ChatChannelAll, string(ok)); err != nil {
		t.Fatalf("200 rune message rejected: %v", err)
	}
	fr = stepSocialFrames(t, r)
	if len(fr.chat[red]) != 1 || len([]rune(fr.chat[red][0].Text)) != 200 {
		t.Fatalf("200 rune delivery = %+v", fr.chat[red])
	}
}

func TestRoomChatRateLimitPerChannelAndFloodStability(t *testing.T) {
	r := newSocialRoom(t, func(c *Config) {
		c.Chat.RateBurst = 3
		c.Chat.RatePerSecond = 1
		c.Chat.MaxLength = 200
	})
	blue, _, _, _, _ := joinTeams(t, r)
	for i := 0; i < 3; i++ {
		if err := r.RequestChat(blue, protocol.ChatChannelAll, "burst"); err != nil {
			t.Fatalf("burst message %d rejected: %v", i, err)
		}
	}
	if err := r.RequestChat(blue, protocol.ChatChannelAll, "too fast"); !errors.Is(err, ErrChatRateLimited) {
		t.Fatalf("4th rapid message = %v, want ErrChatRateLimited", err)
	}
	if r.ChatRejectCounts()["rate_limited"] != 1 {
		t.Fatalf("rate_limited count = %d", r.ChatRejectCounts()["rate_limited"])
	}
	// Per-channel buckets are independent: Team still has its burst.
	if err := r.RequestChat(blue, protocol.ChatChannelTeam, "team burst"); err != nil {
		t.Fatalf("other channel should have independent bucket: %v", err)
	}
	fr := stepSocialFrames(t, r)
	if len(fr.chat[blue]) != 4 {
		t.Fatalf("accepted deliveries = %d, want 4", len(fr.chat[blue]))
	}
	// Refill: 60 ticks at 1/s yields 1 token.
	for i := 0; i < 59; i++ {
		r.Step()
	}
	if err := r.RequestChat(blue, protocol.ChatChannelAll, "after refill"); err != nil {
		t.Fatalf("after refill = %v", err)
	}

	// Flood of invalid/oversized/rate-limited messages: bounded audit, no
	// unbounded state, main simulation channel keeps working.
	for i := 0; i < 600; i++ {
		_ = r.RequestChat(blue, protocol.ChatChannelAll, "spam")
	}
	fr = stepSocialFrames(t, r)
	if len(r.ChatRejectLog()) > 256 {
		t.Fatalf("audit log unbounded: %d", len(r.ChatRejectLog()))
	}
	if r.ChatMessageCount() != 5 {
		t.Fatalf("accepted messages = %d, want 5", r.ChatMessageCount())
	}
	if len(fr.chat[blue]) != 1 || fr.chat[blue][0].Text != "after refill" {
		t.Fatalf("during flood deliveries = %+v, want only the pre-flood accepted message", fr.chat[blue])
	}
	// Main input channel still accepted and simulated.
	if err := r.SubmitInput(blue, protocol.ClientInput{Seq: 1, ClientTick: 1, MoveZ: -1}); err != nil {
		t.Fatalf("main input channel affected by chat flood: %v", err)
	}
	if _, ok := r.AuthorityState(blue); !ok {
		t.Fatal("authority state unavailable after flood")
	}
}

func TestRoomMarkersPlaceDeleteVisibilityAndCrossClientSync(t *testing.T) {
	r := newSocialRoom(t, func(c *Config) {
		c.Marker.CooldownTicks = 1
		c.Marker.TTLSeconds = 15
	})
	blueA, blueB, blueAlone, redA, _ := joinTeams(t, r)
	// blueA and blueB share squad; blueAlone is same team without squad; redA enemy.
	if err := r.RequestSquad(blueA, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	sq, _ := r.SquadOf(blueA)
	if err := r.RequestSquad(blueB, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}
	posA, _ := r.Position(blueA)

	// Leader and non-leader members may both place markers; team scope visible to all same-team.
	reqTeam := protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeEnemy, Scope: protocol.MarkerScopeTeam,
		PosX: posA[0] + 5, PosY: posA[1], PosZ: posA[2] - 3, Yaw: 0.5,
	}
	if err := r.RequestMarker(blueA, reqTeam); err != nil {
		t.Fatalf("place team marker: %v", err)
	}
	stepSocialFrames(t, r)
	// Member (not leader) places squad-scope marker.
	if err := r.RequestMarker(blueB, protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeAttack, Scope: protocol.MarkerScopeSquad,
		PosX: posA[0] - 4, PosY: posA[1], PosZ: posA[2] + 2, Yaw: -1,
	}); err != nil {
		t.Fatalf("place squad marker: %v", err)
	}
	fr := stepSocialFrames(t, r)
	stateA := fr.markerBy[blueA]
	stateB := fr.markerBy[blueB]
	stateAlone := fr.markerBy[blueAlone]
	stateRed := fr.markerBy[redA]
	if len(stateA.Markers) != 2 || len(stateB.Markers) != 2 {
		t.Fatalf("squad members states A=%+v B=%+v", stateA.Markers, stateB.Markers)
	}
	if len(stateAlone.Markers) != 1 || stateAlone.Markers[0].Scope != protocol.MarkerScopeTeam {
		t.Fatalf("same-team non-squad state = %+v, want team marker only", stateAlone.Markers)
	}
	if len(stateRed.Markers) != 0 {
		t.Fatalf("enemy saw blue markers: %+v", stateRed.Markers)
	}
	// Check authoritative fields, identifiers and ordering.
	m0, m1 := stateA.Markers[0], stateA.Markers[1]
	if m0.OwnerID != blueA || m0.Team != uint32(TeamBlue) || m0.Type != protocol.MarkerTypeEnemy ||
		m0.Scope != protocol.MarkerScopeTeam || m0.PosX != posA[0]+5 || m0.PosZ != posA[2]-3 || m0.Yaw != 0.5 ||
		m0.ExpireTick <= m0.CreatedTick || m0.ID == 0 {
		t.Fatalf("team marker = %+v", m0)
	}
	if m1.OwnerID != blueB || m1.Type != protocol.MarkerTypeAttack || m1.Scope != protocol.MarkerScopeSquad ||
		m1.SquadID != sq.ID || m1.ID <= m0.ID {
		t.Fatalf("squad marker = %+v", m1)
	}

	// Cross-team player cannot see team marker; non-squad cannot see squad marker even if viewing state.
	if got, ok := r.MarkerStateForPlayer(redA); !ok || len(got.Markers) != 0 {
		t.Fatalf("red MarkerStateForPlayer = %+v", got)
	}
	if got, _ := r.MarkerStateForPlayer(blueAlone); len(got.Markers) != 1 || got.Markers[0].ID != m0.ID {
		t.Fatalf("blueAlone MarkerStateForPlayer = %+v", got)
	}

	// Delete: non-owner rejected; owner deletes; both squad members' state updates.
	if err := r.RequestMarker(blueB, protocol.MarkerRequest{Action: protocol.MarkerActionDelete, MarkerID: m0.ID}); !errors.Is(err, ErrMarkerNotOwner) {
		t.Fatalf("non-owner delete = %v, want ErrMarkerNotOwner", err)
	}
	if err := r.RequestMarker(blueA, protocol.MarkerRequest{Action: protocol.MarkerActionDelete, MarkerID: m0.ID}); err != nil {
		t.Fatalf("owner delete: %v", err)
	}
	fr = stepSocialFrames(t, r)
	if len(fr.markerBy[blueA].Markers) != 1 || fr.markerBy[blueA].Markers[0].ID != m1.ID {
		t.Fatalf("after delete blueA = %+v", fr.markerBy[blueA].Markers)
	}
	if len(fr.markerBy[blueAlone].Markers) != 0 {
		t.Fatalf("after delete blueAlone = %+v", fr.markerBy[blueAlone].Markers)
	}
	// Unknown marker delete rejected.
	if err := r.RequestMarker(blueA, protocol.MarkerRequest{Action: protocol.MarkerActionDelete, MarkerID: 999}); !errors.Is(err, ErrMarkerNotFound) {
		t.Fatalf("missing delete = %v", err)
	}
	if r.MarkerRejectCounts()["not_owner"] != 1 || r.MarkerRejectCounts()["not_found"] != 1 {
		t.Fatalf("marker reject counts = %+v", r.MarkerRejectCounts())
	}
}

func TestRoomMarkerCooldownCapAndValidation(t *testing.T) {
	r := newSocialRoom(t, func(c *Config) {
		c.Marker.TTLSeconds = 30
		c.Marker.CooldownTicks = 2
		c.Marker.MaxPerPlayer = 2
		c.Marker.MaxActive = 3
		c.Marker.MaxRange = 80
	})
	blueA, blueB, blueAlone, redA, _ := joinTeams(t, r)
	posA, _ := r.Position(blueA)
	place := func(id uint32, typ, scope uint32, dx, dz float64) error {
		return r.RequestMarker(id, protocol.MarkerRequest{
			Action: protocol.MarkerActionPlace, MarkerType: typ, Scope: scope,
			PosX: posA[0] + dx, PosY: posA[1], PosZ: posA[2] + dz, Yaw: 0,
		})
	}
	if err := r.RequestMarker(blueA, protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeLocation,
		Scope: protocol.MarkerScopeSquad, PosX: posA[0], PosY: posA[1], PosZ: posA[2],
	}); !errors.Is(err, ErrMarkerNotInSquad) {
		t.Fatalf("squad marker without squad = %v", err)
	}
	if err := place(blueA, 99, protocol.MarkerScopeTeam, 1, 1); !errors.Is(err, ErrMarkerInvalidType) {
		t.Fatalf("invalid type = %v", err)
	}
	if err := place(blueA, protocol.MarkerTypeEnemy, 7, 1, 1); !errors.Is(err, ErrMarkerInvalidScope) {
		t.Fatalf("invalid scope = %v", err)
	}
	if err := r.RequestMarker(blueA, protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeEnemy,
		Scope: protocol.MarkerScopeTeam, PosX: 5000, PosY: 0, PosZ: 0,
	}); !errors.Is(err, ErrMarkerInvalidPos) {
		t.Fatalf("out of bounds = %v", err)
	}
	if err := place(blueA, protocol.MarkerTypeEnemy, protocol.MarkerScopeTeam, 100, 0); !errors.Is(err, ErrMarkerOutOfRange) {
		t.Fatalf("out of range = %v", err)
	}
	if err := place(blueA, protocol.MarkerTypeEnemy, protocol.MarkerScopeTeam, math.NaN(), 0); !errors.Is(err, ErrMarkerInvalidPos) {
		t.Fatalf("NaN position = %v", err)
	}
	if err := r.RequestMarker(blueA, protocol.MarkerRequest{Action: 9}); !errors.Is(err, ErrMarkerInvalidAction) {
		t.Fatalf("invalid action = %v", err)
	}
	// Dead player cannot place.
	if !r.SetPlayerVitals(blueB, 0, 0) {
		t.Fatal("kill blueB failed")
	}
	if err := place(blueB, protocol.MarkerTypeEnemy, protocol.MarkerScopeTeam, 1, 1); !errors.Is(err, ErrMarkerDead) {
		t.Fatalf("dead marker = %v", err)
	}

	// Place first marker; immediate second is rejected by cooldown.
	if err := place(blueA, protocol.MarkerTypeEnemy, protocol.MarkerScopeTeam, 1, 0); err != nil {
		t.Fatalf("place 1: %v", err)
	}
	if err := place(blueA, protocol.MarkerTypeLocation, protocol.MarkerScopeTeam, 2, 0); !errors.Is(err, ErrMarkerCooldown) {
		t.Fatalf("cooldown = %v", err)
	}
	// Step past cooldown (2 ticks) then place; advance one more; place third ->
	// per-player cap overwrites oldest (ids 2,3 remain).
	r.Step()
	r.Step()
	if err := place(blueA, protocol.MarkerTypeLocation, protocol.MarkerScopeTeam, 2, 0); err != nil {
		t.Fatalf("place 2: %v", err)
	}
	r.Step()
	r.Step()
	if err := place(blueA, protocol.MarkerTypeAttack, protocol.MarkerScopeTeam, 3, 0); err != nil {
		t.Fatalf("place 3: %v", err)
	}
	active := r.ActiveMarkers()
	if len(active) != 2 || active[0].ID != 2 || active[1].ID != 3 {
		t.Fatalf("per-player overwrite active = %+v", active)
	}
	// Room-wide cap: 2 owned by blueA + 1 by blueAlone = 3; next placement rejected.
	teleport(t, r, blueAlone, posA[0], posA[2])
	if err := place(blueAlone, protocol.MarkerTypeDefend, protocol.MarkerScopeTeam, 4, 0); err != nil {
		t.Fatalf("place blueAlone: %v", err)
	}
	r.Step()
	r.Step()
	redPos, _ := r.Position(redA)
	if err := r.RequestMarker(redA, protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeEnemy, Scope: protocol.MarkerScopeTeam,
		PosX: redPos[0] + 1, PosY: redPos[1], PosZ: redPos[2],
	}); !errors.Is(err, ErrMarkerLimit) {
		t.Fatalf("room marker cap = %v, want ErrMarkerLimit", err)
	}
	counts := r.MarkerRejectCounts()
	if counts["not_in_squad"] != 1 || counts["invalid_type"] != 1 || counts["invalid_scope"] != 1 ||
		counts["invalid_position"] < 2 || counts["out_of_range"] != 1 || counts["dead"] != 1 ||
		counts["cooldown"] != 1 || counts["marker_limit"] != 1 || counts["invalid_action"] != 1 {
		t.Fatalf("marker reject counts = %+v", counts)
	}
	if len(r.MarkerRejectLog()) != 10 {
		t.Fatalf("marker reject log len = %d, want 10", len(r.MarkerRejectLog()))
	}
}

func TestRoomMarkerTTLExpiryAndStateSync(t *testing.T) {
	r := newSocialRoom(t, func(c *Config) {
		c.Marker.TTLSeconds = 3.0 / 60.0 // 3 ticks
		c.Marker.CooldownTicks = 1
		c.Marker.StateInterval = 6
	})
	blueA, blueB, _, redA, _ := joinTeams(t, r)
	posA, _ := r.Position(blueA)
	if err := r.RequestMarker(blueA, protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeEnemy, Scope: protocol.MarkerScopeTeam,
		PosX: posA[0] + 1, PosY: posA[1], PosZ: posA[2],
	}); err != nil {
		t.Fatal(err)
	}
	// Immediate change state contains marker for same-team players only.
	fr := stepSocialFrames(t, r)
	if len(fr.markerBy[blueA].Markers) != 1 || len(fr.markerBy[blueB].Markers) != 1 {
		t.Fatalf("tick1 states = %+v / %+v", fr.markerBy[blueA], fr.markerBy[blueB])
	}
	if len(fr.markerBy[redA].Markers) != 0 {
		t.Fatalf("enemy state = %+v", fr.markerBy[redA])
	}
	// Tick 2 marker still alive.
	fr = stepSocialFrames(t, r)
	if st, ok := fr.markerBy[blueA]; ok && len(st.Markers) != 1 {
		t.Fatalf("tick2 state = %+v", st)
	}
	// Tick 3 reaches ExpireTick: marker removed and dirty state pushed empty.
	fr = stepSocialFrames(t, r)
	if st, ok := fr.markerBy[blueA]; !ok || len(st.Markers) != 0 {
		t.Fatalf("tick3 expiry state = %+v (present=%v)", st, ok)
	}
	if len(r.ActiveMarkers()) != 0 {
		t.Fatalf("expired markers remain: %+v", r.ActiveMarkers())
	}
	if st, ok := r.MarkerStateForPlayer(blueA); !ok || len(st.Markers) != 0 {
		t.Fatalf("MarkerStateForPlayer after expiry = %+v", st)
	}
}

func TestRoomMarkerCleanupOnLeaveTeamSwitchAndSquadLeave(t *testing.T) {
	r := newSocialRoom(t, func(c *Config) {
		c.Marker.CooldownTicks = 1
	})
	blueA, blueB, _, redA, _ := joinTeams(t, r)
	if err := r.RequestSquad(blueA, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	sq, _ := r.SquadOf(blueA)
	if err := r.RequestSquad(blueB, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}
	pos, _ := r.Position(blueA)
	if err := r.RequestMarker(blueA, protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeEnemy, Scope: protocol.MarkerScopeTeam,
		PosX: pos[0] + 1, PosY: pos[1], PosZ: pos[2],
	}); err != nil {
		t.Fatal(err)
	}
	r.Step()
	r.Step()
	if err := r.RequestMarker(blueA, protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeAttack, Scope: protocol.MarkerScopeSquad,
		PosX: pos[0] + 2, PosY: pos[1], PosZ: pos[2],
	}); err != nil {
		t.Fatal(err)
	}
	if len(r.ActiveMarkers()) != 2 {
		t.Fatalf("active markers = %+v", r.ActiveMarkers())
	}
	// Leaving squad removes only that player's squad-scope markers; team marker stays.
	if err := r.RequestSquad(blueA, protocol.SquadActionLeave, ""); err != nil {
		t.Fatal(err)
	}
	active := r.ActiveMarkers()
	if len(active) != 1 || active[0].Scope != protocol.MarkerScopeTeam {
		t.Fatalf("after squad leave markers = %+v", active)
	}
	// Team switch removes all markers of the player.
	r.SetPlayerTeam(blueA, TeamRed)
	if len(r.ActiveMarkers()) != 0 {
		t.Fatalf("after team switch markers = %+v", r.ActiveMarkers())
	}
	// Offline cleanup: marker owned by blueB removed when they leave.
	posB, _ := r.Position(blueB)
	r.Step()
	r.Step()
	if err := r.RequestMarker(blueB, protocol.MarkerRequest{
		Action: protocol.MarkerActionPlace, MarkerType: protocol.MarkerTypeLocation, Scope: protocol.MarkerScopeTeam,
		PosX: posB[0] + 1, PosY: posB[1], PosZ: posB[2],
	}); err != nil {
		t.Fatal(err)
	}
	if len(r.ActiveMarkers()) != 1 {
		t.Fatalf("blueB marker missing: %+v", r.ActiveMarkers())
	}
	r.Leave(blueB)
	if len(r.ActiveMarkers()) != 0 {
		t.Fatalf("offline marker residue: %+v", r.ActiveMarkers())
	}
	// A state update reflects the cleanup.
	fr := stepSocialFrames(t, r)
	if _, ok := fr.markerBy[redA]; !ok {
		// redA only receives forced/dirty state; cleanup marks dirty so it must be present.
		t.Fatal("expected MarkerState update after cleanup")
	}
	if len(fr.markerBy[redA].Markers) != 0 {
		t.Fatalf("redA marker state = %+v", fr.markerBy[redA])
	}
}
