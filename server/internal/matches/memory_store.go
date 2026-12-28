package matches

import (
	"context"
	"sort"
	"sync"
)

// MemoryStore is a thread-safe in-memory Store used by tests.
type MemoryStore struct {
	mu           sync.Mutex
	records      map[string]*Record
	participants map[string][]Participant
}

// NewMemoryStore creates an empty in-memory match store.
func NewMemoryStore() *MemoryStore {
	return &MemoryStore{
		records:      make(map[string]*Record),
		participants: make(map[string][]Participant),
	}
}

func (s *MemoryStore) SaveMatch(ctx context.Context, record *Record, participants []Participant) (*Record, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if existing, ok := s.records[record.MatchID]; ok {
		cp := *existing
		return &cp, false, nil
	}
	cp := *record
	s.records[record.MatchID] = &cp
	list := make([]Participant, len(participants))
	copy(list, participants)
	s.participants[record.MatchID] = list
	return &cp, true, nil
}

func (s *MemoryStore) FindByMatchID(ctx context.Context, matchID string) (*Record, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	record, ok := s.records[matchID]
	if !ok {
		return nil, ErrNotFound
	}
	cp := *record
	return &cp, nil
}

func (s *MemoryStore) ListPlayerMatches(ctx context.Context, userID int64) ([]PlayerMatchRow, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var rows []PlayerMatchRow
	for matchID, list := range s.participants {
		rec := s.records[matchID]
		if rec == nil || rec.Deleted != 0 || rec.Status != 1 {
			continue
		}
		for _, p := range list {
			if p.UserID != userID || p.Deleted != 0 || p.Status != 1 {
				continue
			}
			rows = append(rows, PlayerMatchRow{
				MatchID:     rec.MatchID,
				Map:         rec.Map,
				Mode:        rec.Mode,
				Winner:      rec.Winner,
				Reason:      rec.Reason,
				BlueTickets: rec.BlueTickets,
				RedTickets:  rec.RedTickets,
				DurationMs:  rec.DurationMs,
				StartedAt:   rec.StartedAt,
				EndedAt:     rec.EndedAt,
				Team:        p.Team,
				Class:       p.Class,
				Kills:       p.Kills,
				Deaths:      p.Deaths,
				Score:       p.Score,
				Captures:    p.Captures,
			})
		}
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].EndedAt.Equal(rows[j].EndedAt) {
			return rows[i].MatchID > rows[j].MatchID
		}
		return rows[i].EndedAt.After(rows[j].EndedAt)
	})
	return rows, nil
}

var _ Store = (*MemoryStore)(nil)
