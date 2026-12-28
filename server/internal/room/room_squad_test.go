package room

import (
	"errors"
	"testing"

	"github.com/devcxl/battlebit/server/internal/classes"
	"github.com/devcxl/battlebit/server/internal/protocol"
	"github.com/devcxl/battlebit/server/internal/squad"
)

func stepSquadFrames(t *testing.T, r *Room) (map[uint32]protocol.SquadState, []protocol.Event) {
	t.Helper()
	frames := r.Step()
	states := make(map[uint32]protocol.SquadState)
	var events []protocol.Event
	for _, f := range frames {
		switch protocol.MessageTypeOf(f.Data) {
		case protocol.MessageSquadState:
			st, err := protocol.DecodeSquadState(f.Data)
			if err != nil {
				t.Fatalf("decode squad state: %v", err)
			}
			states[f.PlayerID] = st
		case protocol.MessageEvent:
			ev, err := protocol.DecodeEvent(f.Data)
			if err != nil {
				t.Fatalf("decode event: %v", err)
			}
			events = append(events, ev)
		}
	}
	return states, events
}

func hasSquadEvent(events []protocol.Event, kind protocol.EventKind, actor uint32, text string) bool {
	for _, ev := range events {
		if ev.Kind == kind && ev.ActorID == actor && ev.Text == text {
			return true
		}
	}
	return false
}

func newSquadRoom(t *testing.T, mutate func(*Config)) *Room {
	t.Helper()
	world := syntheticWorld(t, 400, 2, nil, nil, farSpawns())
	return newTestRoom(t, world, 1, mutate)
}

func TestRoomSquadLifecycleStateEventsAndLeaderTransfer(t *testing.T) {
	r := newSquadRoom(t, nil)
	blue, _ := r.Join() // id 1, blue
	red, _ := r.Join()  // id 2, red
	if err := r.RequestSquad(blue, protocol.SquadActionCreate, ""); err != nil {
		t.Fatalf("create squad: %v", err)
	}
	// Cross-team join is rejected and audited.
	if err := r.RequestSquad(red, protocol.SquadActionJoin, "blue-1"); !errors.Is(err, squad.ErrCrossTeam) {
		t.Fatalf("cross-team join = %v, want ErrCrossTeam", err)
	}
	if r.SquadRejectCounts()["cross_team"] != 1 {
		t.Fatalf("cross_team rejects = %d, want 1", r.SquadRejectCounts()["cross_team"])
	}
	if log := r.SquadRejectLog(); len(log) != 1 || log[0].Reason != "cross_team" || log[0].PlayerID != red {
		t.Fatalf("reject log = %+v", log)
	}
	// Move the second player to blue; old squad state has no residue.
	if !r.SetPlayerTeam(red, TeamBlue) {
		t.Fatal("SetPlayerTeam failed")
	}
	if err := r.RequestSquad(red, protocol.SquadActionJoin, "blue-1"); err != nil {
		t.Fatalf("same-team join: %v", err)
	}
	states, events := stepSquadFrames(t, r)
	if !hasSquadEvent(events, protocol.EventSquadJoined, blue, "blue-1") ||
		!hasSquadEvent(events, protocol.EventSquadJoined, red, "blue-1") {
		t.Fatalf("missing SquadJoined events: %+v", events)
	}
	for _, id := range []uint32{blue, red} {
		st, ok := states[id]
		if !ok {
			t.Fatalf("missing SquadState for player %d", id)
		}
		if st.SquadID != "blue-1" || st.LeaderID != blue || len(st.Members) != 2 {
			t.Fatalf("squad state for %d = %+v", id, st)
		}
		if len(st.Squads) != 1 || st.Squads[0].ID != "blue-1" || st.Squads[0].MemberCount != 2 || st.Squads[0].Full {
			t.Fatalf("team squads for %d = %+v", id, st.Squads)
		}
		members := map[uint32]protocol.SquadMember{}
		for _, m := range st.Members {
			members[m.PlayerID] = m
		}
		if !members[blue].Alive || !members[blue].Leader || members[red].Leader {
			t.Fatalf("member status = %+v", st.Members)
		}
	}

	// Member death + position status propagate at the 10Hz state boundary.
	if !r.SetPlayerVitals(blue, 0, 0) {
		t.Fatal("SetPlayerVitals failed")
	}
	teleport(t, r, red, 30, -20)
	states, _ = stepSquadFrames(t, r)
	st := states[red]
	for _, m := range st.Members {
		if m.PlayerID == blue && (m.Alive || m.Health != 0) {
			t.Fatalf("dead leader status = %+v", m)
		}
		if m.PlayerID == red {
			if !m.Alive || m.Health != 100 || m.PosX != 30 || m.PosZ != -20 {
				t.Fatalf("member position/status = %+v", m)
			}
		}
	}

	// Leader leaves: deterministic transfer to remaining member + events.
	if err := r.RequestSquad(blue, protocol.SquadActionLeave, ""); err != nil {
		t.Fatalf("leader leave: %v", err)
	}
	states, events = stepSquadFrames(t, r)
	if !hasSquadEvent(events, protocol.EventSquadLeft, blue, "blue-1") ||
		!hasSquadEvent(events, protocol.EventSquadLeaderChanged, red, "blue-1") {
		t.Fatalf("leader leave events = %+v", events)
	}
	if st := states[red]; st.LeaderID != red || len(st.Members) != 1 || st.Members[0].PlayerID != red || !st.Members[0].Leader {
		t.Fatalf("post-transfer state = %+v", st)
	}
	if st := states[blue]; st.SquadID != "" || st.LeaderID != 0 || len(st.Members) != 0 {
		t.Fatalf("leaver state = %+v", st)
	}
	// Leaving when not in a squad is rejected and audited.
	if err := r.RequestSquad(blue, protocol.SquadActionLeave, ""); !errors.Is(err, squad.ErrNotInSquad) {
		t.Fatalf("leave not in squad = %v, want ErrNotInSquad", err)
	}
	if r.SquadRejectCounts()["not_in_squad"] != 1 {
		t.Fatalf("not_in_squad rejects = %d", r.SquadRejectCounts()["not_in_squad"])
	}

	// Last member leaves -> squad disbanded and cleaned up.
	if err := r.RequestSquad(red, protocol.SquadActionLeave, ""); err != nil {
		t.Fatalf("final leave: %v", err)
	}
	states, events = stepSquadFrames(t, r)
	if !hasSquadEvent(events, protocol.EventSquadLeft, red, "blue-1") {
		t.Fatalf("final leave events = %+v", events)
	}
	if st := states[red]; st.SquadID != "" || len(st.Members) != 0 || len(st.Squads) != 0 {
		t.Fatalf("final state = %+v", st)
	}
	if len(r.TeamSquads(TeamBlue)) != 0 {
		t.Fatalf("disbanded squad residue: %+v", r.TeamSquads(TeamBlue))
	}
}

func TestRoomSquadCapacityRejectionsAuditAndNoResidue(t *testing.T) {
	r := newSquadRoom(t, nil)
	ids := make([]uint32, 0, 9)
	for i := 0; i < 9; i++ {
		id, err := r.Join()
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
		if i < 8 {
			r.SetPlayerTeam(id, TeamBlue)
		}
	}
	// Put the 9th on blue too so cross-team is not the rejection reason.
	r.SetPlayerTeam(ids[8], TeamBlue)
	leader := ids[0]
	if err := r.RequestSquad(leader, protocol.SquadActionCreate, ""); err != nil {
		t.Fatalf("create: %v", err)
	}
	sq, _ := r.SquadOf(leader)
	if len(sq.Members) != 1 {
		t.Fatalf("created squad = %+v", sq)
	}
	for _, id := range ids[1:8] {
		if err := r.RequestSquad(id, protocol.SquadActionJoin, sq.ID); err != nil {
			t.Fatalf("join %d: %v", id, err)
		}
	}
	if err := r.RequestSquad(ids[8], protocol.SquadActionJoin, sq.ID); !errors.Is(err, squad.ErrSquadFull) {
		t.Fatalf("9th join = %v, want ErrSquadFull", err)
	}
	if err := r.RequestSquad(ids[8], protocol.SquadActionJoin, "does-not-exist"); !errors.Is(err, squad.ErrSquadNotFound) {
		t.Fatalf("missing join = %v, want ErrSquadNotFound", err)
	}
	if err := r.RequestSquad(ids[0], protocol.SquadActionCreate, ""); !errors.Is(err, squad.ErrAlreadyInSquad) {
		t.Fatalf("duplicate create = %v, want ErrAlreadyInSquad", err)
	}
	if err := r.RequestSquad(ids[1], protocol.SquadActionAutoJoin, ""); !errors.Is(err, squad.ErrAlreadyInSquad) {
		t.Fatalf("duplicate auto join = %v, want ErrAlreadyInSquad", err)
	}
	if err := r.RequestSquad(ids[8], 99, ""); !errors.Is(err, squad.ErrInvalidAction) {
		t.Fatalf("invalid action = %v, want ErrInvalidAction", err)
	}
	counts := r.SquadRejectCounts()
	if counts["squad_full"] != 1 || counts["squad_not_found"] != 1 ||
		counts["already_in_squad"] != 2 || counts["invalid_action"] != 1 {
		t.Fatalf("reject counts = %+v", counts)
	}
	if len(r.SquadRejectLog()) != 5 {
		t.Fatalf("reject log = %+v", r.SquadRejectLog())
	}
	// Rejected 9th player has no membership residue; squad is exactly 8/full.
	if _, ok := r.SquadOf(ids[8]); ok {
		t.Fatal("rejected player must not be in squad")
	}
	states, events := stepSquadFrames(t, r)
	st := states[ids[8]]
	if st.SquadID != "" || len(st.Members) != 0 {
		t.Fatalf("rejected player state = %+v", st)
	}
	if len(st.Squads) != 1 || st.Squads[0].MemberCount != 8 || !st.Squads[0].Full || st.Squads[0].MaxMembers != 8 {
		t.Fatalf("team squads = %+v", st.Squads)
	}
	if !hasSquadEvent(events, protocol.EventSquadRequestDenied, ids[8], "squad_full") {
		t.Fatalf("missing denial events: %+v", events)
	}
}

func TestRoomSquadMembersAreAlwaysSentDespiteAOI(t *testing.T) {
	r := newSquadRoom(t, func(c *Config) {
		c.AOI.KeyframeInterval = 6
		c.SquadStateInterval = 100 // isolate snapshot cadence
	})
	a, _ := r.Join() // blue at -150,-150
	b, _ := r.Join() // red at 150,150
	r.SetPlayerTeam(b, TeamBlue)
	if err := r.RequestSquad(a, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	sq, _ := r.SquadOf(a)
	if err := r.RequestSquad(b, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}
	// Drain any pending state frames and advance to a far-cadence snapshot.
	for tick := 1; tick <= 6; tick++ {
		frames := r.Step()
		if tick == 6 {
			byPlayer := map[uint32]protocol.Snapshot{}
			for _, f := range frames {
				if protocol.MessageTypeOf(f.Data) != protocol.MessageSnapshot {
					continue
				}
				snap, err := protocol.DecodeSnapshot(f.Data, nil)
				if err != nil {
					t.Fatalf("decode snapshot: %v", err)
				}
				byPlayer[f.PlayerID] = snap
			}
			if r.AOINear(a) || r.AOINear(b) {
				t.Fatal("test players should be far apart in the far AOI tier")
			}
			for _, id := range []uint32{a, b} {
				snap := byPlayer[id]
				if len(snap.Entities) != 2 {
					t.Fatalf("player %d snapshot entities = %+v, want both squad members", id, snap.Entities)
				}
			}
		}
	}
}

func TestRoomSquadCleanupOnLeaveAndTeamSwitch(t *testing.T) {
	r := newSquadRoom(t, nil)
	a, _ := r.Join() // blue 1
	b, _ := r.Join() // red 2
	c, _ := r.Join() // blue 3
	r.SetPlayerTeam(b, TeamBlue)
	if err := r.RequestSquad(a, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	sq, _ := r.SquadOf(a)
	if err := r.RequestSquad(b, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}
	if err := r.RequestSquad(c, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}
	// Disconnect cleanup removes the leaving member from squad and state.
	r.Leave(c)
	if members := r.SquadMembers(a); len(members) != 2 {
		t.Fatalf("members after Leave = %v, want 2", members)
	}
	if _, ok := r.SquadOf(c); ok {
		t.Fatal("departed player still in squad")
	}
	states, _ := stepSquadFrames(t, r)
	if st := states[a]; len(st.Members) != 2 {
		t.Fatalf("state after leave = %+v", st)
	}
	// Team switch by leader removes them and transfers to remaining member.
	r.SetPlayerTeam(a, TeamRed)
	if _, ok := r.SquadOf(a); ok {
		t.Fatal("team-switched player still in squad")
	}
	sq, ok := r.SquadOf(b)
	if !ok || sq.LeaderID != b || len(sq.Members) != 1 || sq.Members[0] != b {
		t.Fatalf("squad after leader team switch = %+v ok=%v", sq, ok)
	}
	// Nothing left on blue team's squad list.
	if len(r.TeamSquads(TeamBlue)) != 1 {
		t.Fatalf("blue squads = %+v", r.TeamSquads(TeamBlue))
	}
	// b leaves -> no squads remain anywhere.
	if err := r.RequestSquad(b, protocol.SquadActionLeave, ""); err != nil {
		t.Fatal(err)
	}
	if len(r.TeamSquads(TeamBlue)) != 0 || len(r.TeamSquads(TeamRed)) != 0 {
		t.Fatalf("squad residue blue=%+v red=%+v", r.TeamSquads(TeamBlue), r.TeamSquads(TeamRed))
	}
	// a can start fresh on red without duplicate membership errors.
	if err := r.RequestSquad(a, protocol.SquadActionAutoJoin, ""); err != nil {
		t.Fatalf("auto join after team switch: %v", err)
	}
	redSq, ok := r.SquadOf(a)
	if !ok || redSq.Team != TeamRed || redSq.ID != "red-1" || redSq.LeaderID != a {
		t.Fatalf("red squad = %+v ok=%v", redSq, ok)
	}
}

func TestRoomSquadStateCadence(t *testing.T) {
	r := newSquadRoom(t, func(c *Config) {
		c.SquadStateInterval = 6
	})
	id, _ := r.Join()
	if err := r.RequestSquad(id, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	// Membership change forces a state on the next tick.
	states, _ := stepSquadFrames(t, r)
	if _, ok := states[id]; !ok {
		t.Fatal("expected forced SquadState after membership change")
	}
	// Then only every 6 ticks (10Hz at 60Hz).
	for tick := 2; tick <= 7; tick++ {
		states, _ = stepSquadFrames(t, r)
		_, got := states[id]
		if tick == 6 && !got {
			t.Fatalf("expected periodic SquadState at tick %d", tick)
		}
		if tick != 6 && got {
			t.Fatalf("unexpected SquadState at tick %d", tick)
		}
	}
}

func TestRoomSquadPositionStatusAt10HzTickBoundary(t *testing.T) {
	r := newSquadRoom(t, func(c *Config) {
		c.TickRate = 60
		c.SquadStateInterval = 6
	})
	a, _ := r.Join()
	b, _ := r.Join()
	r.SetPlayerTeam(b, TeamBlue)
	if err := r.RequestSquad(a, protocol.SquadActionAutoJoin, ""); err != nil {
		t.Fatal(err)
	}
	sq, _ := r.SquadOf(a)
	if err := r.RequestSquad(b, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}
	stepSquadFrames(t, r)
	teleport(t, r, a, 12, -8)
	if !r.SetPlayerVitals(b, 0, 0) {
		t.Fatal("kill b failed")
	}
	// Next periodic state is tick 6; state at tick 1 is stale.
	var states map[uint32]protocol.SquadState
	for tick := 2; tick <= 6; tick++ {
		states, _ = stepSquadFrames(t, r)
	}
	st := states[b]
	if len(st.Members) != 2 {
		t.Fatalf("state members = %+v", st.Members)
	}
	for _, m := range st.Members {
		if m.PlayerID == a && (m.PosX != 12 || m.PosZ != -8 || !m.Alive) {
			t.Fatalf("member a = %+v", m)
		}
		if m.PlayerID == b && (m.Alive || m.Health != 0) {
			t.Fatalf("member b = %+v", m)
		}
	}
}

func TestRoomSquadMemberClassIDFromLoadout(t *testing.T) {
	r := newSquadRoom(t, nil)
	medic, err := r.JoinWithLoadout(classes.Loadout{ClassID: "medic"})
	if err != nil {
		t.Fatalf("JoinWithLoadout medic: %v", err)
	}
	assault, err := r.Join()
	if err != nil {
		t.Fatalf("Join legacy: %v", err)
	}
	r.SetPlayerTeam(assault, TeamBlue)
	if err := r.RequestSquad(medic, protocol.SquadActionCreate, ""); err != nil {
		t.Fatal(err)
	}
	sq, _ := r.SquadOf(medic)
	if err := r.RequestSquad(assault, protocol.SquadActionJoin, sq.ID); err != nil {
		t.Fatal(err)
	}
	states, _ := stepSquadFrames(t, r)
	st := states[medic]
	if len(st.Members) != 2 {
		t.Fatalf("members = %+v", st.Members)
	}
	classesByID := map[uint32]string{}
	for _, m := range st.Members {
		classesByID[m.PlayerID] = m.ClassID
	}
	if classesByID[medic] != "medic" || classesByID[assault] != "assault" {
		t.Fatalf("member class ids = %+v, want medic/assault from T17 Player.ClassID", classesByID)
	}
}
