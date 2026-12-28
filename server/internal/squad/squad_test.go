package squad

import (
	"errors"
	"testing"
)

func TestCreateJoinLeaveAndDeterministicLeaderTransfer(t *testing.T) {
	m := NewManager(8)
	ch, err := m.CreateSquad(5, 1)
	if err != nil {
		t.Fatalf("CreateSquad: %v", err)
	}
	if ch.SquadID != "blue-1" || ch.LeaderID != 5 {
		t.Fatalf("create change = %+v", ch)
	}
	if _, err := m.CreateSquad(5, 1); !errors.Is(err, ErrAlreadyInSquad) {
		t.Fatalf("duplicate create = %v, want ErrAlreadyInSquad", err)
	}
	// Join out of order; members remain sorted ascending.
	for _, id := range []uint32{9, 3, 7} {
		ch, err := m.JoinSquad(id, 1, "blue-1")
		if err != nil {
			t.Fatalf("JoinSquad(%d): %v", id, err)
		}
		if ch.SquadID != "blue-1" || ch.LeaderID != 5 {
			t.Fatalf("join change = %+v", ch)
		}
	}
	sq, ok := m.SquadOf(7)
	if !ok || sq.LeaderID != 5 {
		t.Fatalf("squad = %+v ok=%v", sq, ok)
	}
	want := []uint32{3, 5, 7, 9}
	if len(sq.Members) != len(want) {
		t.Fatalf("members = %v, want %v", sq.Members, want)
	}
	for i := range want {
		if sq.Members[i] != want[i] {
			t.Fatalf("members = %v, want %v", sq.Members, want)
		}
	}
	// Duplicate join of the same squad is rejected.
	if _, err := m.JoinSquad(7, 1, "blue-1"); !errors.Is(err, ErrAlreadyInSquad) {
		t.Fatalf("duplicate join = %v, want ErrAlreadyInSquad", err)
	}

	// Leader leaves: leadership transfers deterministically to lowest id (3).
	ch, err = m.LeaveSquad(5)
	if err != nil {
		t.Fatalf("LeaveSquad leader: %v", err)
	}
	if ch.Action != "leader_changed" || ch.OldLeaderID != 5 || ch.LeaderID != 3 || ch.Disbanded {
		t.Fatalf("leader leave change = %+v", ch)
	}
	sq, _ = m.Get("blue-1")
	if sq.LeaderID != 3 || len(sq.Members) != 3 {
		t.Fatalf("after leader leave squad = %+v", sq)
	}
	// Leaves by non-leaders keep leader.
	ch, err = m.LeaveSquad(9)
	if err != nil || ch.Action != "left" || ch.LeaderID != 3 {
		t.Fatalf("leave non-leader = %+v err=%v", ch, err)
	}
	// Remaining last two leave; squad is deleted when emptied.
	if _, err := m.LeaveSquad(3); err != nil {
		t.Fatalf("leave 3: %v", err)
	}
	ch, err = m.LeaveSquad(7)
	if err != nil || !ch.Disbanded || ch.LeaderID != 0 {
		t.Fatalf("final leave = %+v err=%v", ch, err)
	}
	if _, ok := m.Get("blue-1"); ok {
		t.Fatal("empty squad must be removed")
	}
	if m.Count() != 0 {
		t.Fatalf("squad count = %d, want 0", m.Count())
	}
	// Leave when not in a squad is rejected.
	if _, err := m.LeaveSquad(7); !errors.Is(err, ErrNotInSquad) {
		t.Fatalf("leave not in squad = %v, want ErrNotInSquad", err)
	}
}

func TestSquadCapacityAndIllegalOperations(t *testing.T) {
	m := NewManager(8)
	if _, err := m.CreateSquad(1, 1); err != nil {
		t.Fatal(err)
	}
	for id := uint32(2); id <= 8; id++ {
		if _, err := m.JoinSquad(id, 1, "blue-1"); err != nil {
			t.Fatalf("join %d at capacity edge: %v", id, err)
		}
	}
	if _, err := m.JoinSquad(9, 1, "blue-1"); !errors.Is(err, ErrSquadFull) {
		t.Fatalf("9th join = %v, want ErrSquadFull", err)
	}
	if _, err := m.JoinSquad(9, 1, "missing"); !errors.Is(err, ErrSquadNotFound) {
		t.Fatalf("missing squad join = %v, want ErrSquadNotFound", err)
	}
	if _, err := m.JoinSquad(9, 2, "blue-1"); !errors.Is(err, ErrCrossTeam) {
		t.Fatalf("cross-team join = %v, want ErrCrossTeam", err)
	}
	// Different team creates an independent squad with its own id sequence.
	ch, err := m.CreateSquad(10, 2)
	if err != nil {
		t.Fatalf("red create: %v", err)
	}
	if ch.SquadID != "red-1" || ch.LeaderID != 10 {
		t.Fatalf("red create change = %+v", ch)
	}
	// Auto-join uses first non-full squad of the team; full blue-1 creates blue-2.
	ch, created, err := m.AutoJoin(11, 1)
	if err != nil {
		t.Fatalf("auto join: %v", err)
	}
	if !created || ch.SquadID != "blue-2" || ch.LeaderID != 11 {
		t.Fatalf("auto join change = %+v created=%v", ch, created)
	}
	// Auto-join to red fills red-1 instead of creating red-2.
	ch, created, err = m.AutoJoin(12, 2)
	if err != nil {
		t.Fatalf("auto join red: %v", err)
	}
	if created || ch.SquadID != "red-1" || ch.LeaderID != 10 {
		t.Fatalf("auto join red change = %+v created=%v", ch, created)
	}
	// Auto-join when already in a squad is rejected.
	if _, _, err := m.AutoJoin(12, 2); !errors.Is(err, ErrAlreadyInSquad) {
		t.Fatalf("auto join duplicate = %v, want ErrAlreadyInSquad", err)
	}
}

func TestChangeTeamAndRemovePlayerCleanup(t *testing.T) {
	m := NewManager(8)
	if _, err := m.CreateSquad(1, 1); err != nil {
		t.Fatal(err)
	}
	if _, err := m.JoinSquad(2, 1, "blue-1"); err != nil {
		t.Fatal(err)
	}
	ch := m.ChangeTeam(1, 2)
	if ch == nil || ch.Action != "leader_changed" || ch.LeaderID != 2 {
		t.Fatalf("change team leader = %+v", ch)
	}
	sq, ok := m.SquadOf(1)
	if ok {
		t.Fatalf("player 1 still in squad after team change: %+v", sq)
	}
	// Moving to the new team allows joining/creating there without residue.
	if _, err := m.CreateSquad(1, 2); err != nil {
		t.Fatalf("create on new team: %v", err)
	}
	// RemovePlayer on non-member is a no-op.
	if ch := m.RemovePlayer(99); ch != nil {
		t.Fatalf("remove unknown = %+v", ch)
	}
	if ch := m.RemovePlayer(2); ch == nil || !ch.Disbanded {
		t.Fatalf("remove last member = %+v", ch)
	}
	if ids := m.MemberIDs(2); len(ids) != 0 {
		t.Fatalf("stale member ids = %v", ids)
	}
}

func TestReasonMapping(t *testing.T) {
	cases := map[error]string{
		ErrAlreadyInSquad: "already_in_squad",
		ErrSquadNotFound:  "squad_not_found",
		ErrSquadFull:      "squad_full",
		ErrCrossTeam:      "cross_team",
		ErrNotInSquad:     "not_in_squad",
		ErrInvalidAction:  "invalid_action",
	}
	for err, want := range cases {
		if got := Reason(err); got != want {
			t.Fatalf("Reason(%v) = %q, want %q", err, got, want)
		}
	}
}
