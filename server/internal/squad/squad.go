// Package squad implements the authoritative 8-player squad membership rules:
// creation, joining (specific or auto-assigned), leaving, leader transfer and
// cleanup. It is independent from network/protocol details so the room, rules
// and later spawn-beacon/marker systems can share the authoritative state.
package squad

import (
	"errors"
	"fmt"
	"sort"
	"sync"
)

// DefaultMaxMembers is the squad size cap from the design spec (8 players).
const DefaultMaxMembers = 8

// Membership errors (audited by the room, never disconnect the client).
var (
	ErrAlreadyInSquad = errors.New("squad: player already in a squad")
	ErrSquadNotFound  = errors.New("squad: squad not found")
	ErrSquadFull      = errors.New("squad: squad full")
	ErrCrossTeam      = errors.New("squad: squad belongs to another team")
	ErrNotInSquad     = errors.New("squad: player not in a squad")
	ErrInvalidAction  = errors.New("squad: invalid action")
)

// Reason maps a membership error to a stable audit/protocol reason string.
func Reason(err error) string {
	switch {
	case errors.Is(err, ErrAlreadyInSquad):
		return "already_in_squad"
	case errors.Is(err, ErrSquadNotFound):
		return "squad_not_found"
	case errors.Is(err, ErrSquadFull):
		return "squad_full"
	case errors.Is(err, ErrCrossTeam):
		return "cross_team"
	case errors.Is(err, ErrNotInSquad):
		return "not_in_squad"
	case errors.Is(err, ErrInvalidAction):
		return "invalid_action"
	default:
		return "invalid_action"
	}
}

// Squad is one authoritative squad. Members are kept sorted ascending by
// player id for deterministic replication and leader transfer.
type Squad struct {
	ID       string
	Team     uint8
	LeaderID uint32
	Members  []uint32
}

// Clone returns a deep copy of the squad.
func (s Squad) Clone() Squad {
	return Squad{
		ID:       s.ID,
		Team:     s.Team,
		LeaderID: s.LeaderID,
		Members:  append([]uint32(nil), s.Members...),
	}
}

// Change describes the membership mutation caused by a create/join/leave/
// cleanup operation so callers can emit reliable events.
type Change struct {
	Action      string // "created", "joined", "left", "leader_changed"
	PlayerID    uint32
	SquadID     string
	LeaderID    uint32
	OldLeaderID uint32
	FromSquadID string
	Disbanded   bool
}

// Manager owns all squads in one room. It is safe for concurrent use.
type Manager struct {
	mu          sync.Mutex
	maxMembers  int
	squads      map[string]*Squad
	order       []string // creation order of all squads
	memberOf    map[uint32]string
	nextByTeam  map[uint8]uint64
	totalJoined uint64
}

// NewManager creates an empty squad manager with the given member cap (<=0
// uses DefaultMaxMembers).
func NewManager(maxMembers int) *Manager {
	if maxMembers <= 0 {
		maxMembers = DefaultMaxMembers
	}
	return &Manager{
		maxMembers: maxMembers,
		squads:     make(map[string]*Squad),
		memberOf:   make(map[uint32]string),
		nextByTeam: make(map[uint8]uint64),
	}
}

// MaxMembers returns the per-squad member cap.
func (m *Manager) MaxMembers() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.maxMembers
}

func teamKey(team uint8) string {
	switch team {
	case 1:
		return "blue"
	case 2:
		return "red"
	default:
		return fmt.Sprintf("team%d", team)
	}
}

func (m *Manager) newSquadLocked(team uint8, leaderID uint32) *Squad {
	m.nextByTeam[team]++
	id := fmt.Sprintf("%s-%d", teamKey(team), m.nextByTeam[team])
	sq := &Squad{ID: id, Team: team, LeaderID: leaderID, Members: []uint32{leaderID}}
	m.squads[id] = sq
	m.order = append(m.order, id)
	m.memberOf[leaderID] = id
	m.totalJoined++
	return sq
}

// CreateSquad creates a new squad of the player's team with the player as
// leader. A player already in a squad must leave first.
func (m *Manager) CreateSquad(playerID uint32, team uint8) (Change, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.memberOf[playerID]; ok {
		return Change{}, ErrAlreadyInSquad
	}
	sq := m.newSquadLocked(team, playerID)
	return Change{
		Action:   "created",
		PlayerID: playerID,
		SquadID:  sq.ID,
		LeaderID: sq.LeaderID,
	}, nil
}

// AutoJoin places the player into the first non-full squad of their team in
// deterministic creation order, creating a new squad (player becomes leader)
// when none has capacity. A player already in a squad must leave first.
func (m *Manager) AutoJoin(playerID uint32, team uint8) (Change, bool, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.memberOf[playerID]; ok {
		return Change{}, false, ErrAlreadyInSquad
	}
	for _, id := range m.order {
		sq := m.squads[id]
		if sq == nil || sq.Team != team || len(sq.Members) >= m.maxMembers {
			continue
		}
		insertMember(sq, playerID)
		m.memberOf[playerID] = id
		m.totalJoined++
		return Change{Action: "joined", PlayerID: playerID, SquadID: id, LeaderID: sq.LeaderID}, false, nil
	}
	sq := m.newSquadLocked(team, playerID)
	return Change{Action: "created", PlayerID: playerID, SquadID: sq.ID, LeaderID: sq.LeaderID}, true, nil
}

// JoinSquad adds the player to the specific squad. Rejects unknown squads,
// cross-team joins, full squads and duplicate membership.
func (m *Manager) JoinSquad(playerID uint32, team uint8, squadID string) (Change, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.memberOf[playerID]; ok {
		return Change{}, ErrAlreadyInSquad
	}
	sq, ok := m.squads[squadID]
	if !ok {
		return Change{}, ErrSquadNotFound
	}
	if sq.Team != team {
		return Change{}, ErrCrossTeam
	}
	if len(sq.Members) >= m.maxMembers {
		return Change{}, ErrSquadFull
	}
	insertMember(sq, playerID)
	m.memberOf[playerID] = squadID
	m.totalJoined++
	return Change{Action: "joined", PlayerID: playerID, SquadID: squadID, LeaderID: sq.LeaderID}, nil
}

// LeaveSquad removes the player from their current squad. When the leader
// leaves, leadership transfers deterministically to the lowest-id remaining
// member; an emptied squad is deleted.
func (m *Manager) LeaveSquad(playerID uint32) (Change, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	id, ok := m.memberOf[playerID]
	if !ok {
		return Change{}, ErrNotInSquad
	}
	return m.removeLocked(playerID, id), nil
}

// RemovePlayer cleans up membership without error (used on leave/disconnect/
// team switch). Returns nil when the player was not in a squad.
func (m *Manager) RemovePlayer(playerID uint32) *Change {
	m.mu.Lock()
	defer m.mu.Unlock()
	id, ok := m.memberOf[playerID]
	if !ok {
		return nil
	}
	ch := m.removeLocked(playerID, id)
	return &ch
}

func (m *Manager) removeLocked(playerID uint32, squadID string) Change {
	sq := m.squads[squadID]
	delete(m.memberOf, playerID)
	if sq == nil {
		return Change{Action: "left", PlayerID: playerID, SquadID: squadID, Disbanded: true}
	}
	sq.Members = removeID(sq.Members, playerID)
	ch := Change{
		Action:      "left",
		PlayerID:    playerID,
		SquadID:     squadID,
		LeaderID:    sq.LeaderID,
		OldLeaderID: sq.LeaderID,
	}
	if len(sq.Members) == 0 {
		delete(m.squads, squadID)
		m.order = removeString(m.order, squadID)
		ch.Disbanded = true
		ch.LeaderID = 0
		return ch
	}
	if sq.LeaderID == playerID {
		// Members stay sorted ascending, so [0] is the deterministic successor.
		sq.LeaderID = sq.Members[0]
		ch.Action = "leader_changed"
		ch.LeaderID = sq.LeaderID
	}
	return ch
}

// ChangeTeam removes the player from any current squad (used when a player
// switches teams or leaves). Returns nil if the player was not in a squad.
func (m *Manager) ChangeTeam(playerID uint32, _ uint8) *Change {
	return m.RemovePlayer(playerID)
}

// SquadOf returns a copy of the player's current squad.
func (m *Manager) SquadOf(playerID uint32) (Squad, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	id, ok := m.memberOf[playerID]
	if !ok {
		return Squad{}, false
	}
	sq := m.squads[id]
	if sq == nil {
		return Squad{}, false
	}
	return sq.Clone(), true
}

// Get returns a copy of the squad with the given id.
func (m *Manager) Get(squadID string) (Squad, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sq, ok := m.squads[squadID]
	if !ok {
		return Squad{}, false
	}
	return sq.Clone(), true
}

// MemberIDs returns the sorted member ids of the squad containing listenerID
// (nil when the listener is not in a squad). Used by the room's always-send
// AOI policy.
func (m *Manager) MemberIDs(listenerID uint32) []uint32 {
	m.mu.Lock()
	defer m.mu.Unlock()
	id, ok := m.memberOf[listenerID]
	if !ok {
		return nil
	}
	sq := m.squads[id]
	if sq == nil {
		return nil
	}
	return append([]uint32(nil), sq.Members...)
}

// TeamSquads returns copies of all squads of the team in creation order.
func (m *Manager) TeamSquads(team uint8) []Squad {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]Squad, 0)
	for _, id := range m.order {
		sq := m.squads[id]
		if sq != nil && sq.Team == team {
			out = append(out, sq.Clone())
		}
	}
	return out
}

// Count returns the number of active squads.
func (m *Manager) Count() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.squads)
}

// DigestString returns a deterministic textual snapshot of squad state.
func (m *Manager) DigestString() string {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := ""
	for _, id := range m.order {
		sq := m.squads[id]
		if sq == nil {
			continue
		}
		out += fmt.Sprintf("%s:%d:%d:", sq.ID, sq.Team, sq.LeaderID)
		for _, member := range sq.Members {
			out += fmt.Sprintf("%d,", member)
		}
		out += ";"
	}
	return out
}

func insertMember(sq *Squad, playerID uint32) {
	sq.Members = append(sq.Members, playerID)
	sort.Slice(sq.Members, func(i, j int) bool { return sq.Members[i] < sq.Members[j] })
}

func removeID(ids []uint32, target uint32) []uint32 {
	out := ids[:0]
	for _, id := range ids {
		if id != target {
			out = append(out, id)
		}
	}
	return out
}

func removeString(list []string, target string) []string {
	out := list[:0]
	for _, item := range list {
		if item != target {
			out = append(out, item)
		}
	}
	return out
}
