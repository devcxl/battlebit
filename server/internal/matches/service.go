package matches

import (
	"context"
	"errors"
	"strconv"
	"time"
)

// IDGenerator produces unique snowflake IDs.
type IDGenerator interface {
	Next() int64
}

// Service validates and persists match reports and aggregates player stats.
type Service struct {
	store Store
	ids   IDGenerator
	now   func() time.Time
}

// NewService creates a match service backed by store and snowflake IDs.
func NewService(store Store, ids IDGenerator) *Service {
	return &Service{store: store, ids: ids, now: time.Now}
}

// SetClock overrides time.Now (tests).
func (s *Service) SetClock(now func() time.Time) {
	if now != nil {
		s.now = now
	}
}

// Record validates and stores a match report. It is idempotent on MatchID:
// duplicate reports return the existing record with created=false and do not
// modify participants.
func (s *Service) Record(ctx context.Context, report MatchReport) (*Record, bool, error) {
	if err := report.Normalize(); err != nil {
		return nil, false, err
	}
	record := &Record{
		ID:          s.ids.Next(),
		MatchID:     report.MatchID,
		Map:         report.Map,
		Mode:        report.Mode,
		Winner:      report.Winner,
		Reason:      report.Reason,
		BlueTickets: report.BlueTickets,
		RedTickets:  report.RedTickets,
		DurationMs:  report.DurationMs,
		StartedAt:   report.StartedAt,
		EndedAt:     report.EndedAt,
		Status:      1,
		Deleted:     0,
	}
	participants := make([]Participant, 0, len(report.Participants))
	for _, p := range report.Participants {
		participants = append(participants, Participant{
			ID:            s.ids.Next(),
			MatchRecordID: record.ID,
			MatchID:       record.MatchID,
			UserID:        p.UserID,
			Team:          p.Team,
			Class:         p.Class,
			Kills:         p.Kills,
			Deaths:        p.Deaths,
			Score:         p.Score,
			Captures:      p.Captures,
			Status:        1,
			Deleted:       0,
		})
	}
	existing, created, err := s.store.SaveMatch(ctx, record, participants)
	if err != nil {
		return nil, false, err
	}
	if !created && existing != nil {
		return existing, false, nil
	}
	return record, true, nil
}

// Stats aggregates a user's match history and recent matches.
func (s *Service) Stats(ctx context.Context, userID int64, nickname string, recentLimit int) (*Stats, error) {
	if userID <= 0 {
		return nil, ErrNotFound
	}
	if recentLimit <= 0 {
		recentLimit = DefaultRecentLimit
	}
	rows, err := s.store.ListPlayerMatches(ctx, userID)
	if err != nil {
		return nil, err
	}
	out := &Stats{
		UserID:        userID,
		Nickname:      nickname,
		Summary:       aggregate(rows),
		RecentMatches: make([]RecentMatch, 0, minInt(recentLimit, len(rows))),
	}
	for i, row := range rows {
		if i >= recentLimit {
			break
		}
		result := "draw"
		if row.Winner != 0 {
			if row.Team == row.Winner {
				result = "win"
			} else {
				result = "loss"
			}
		}
		out.RecentMatches = append(out.RecentMatches, RecentMatch{
			MatchID:     row.MatchID,
			Map:         row.Map,
			Mode:        row.Mode,
			Winner:      row.Winner,
			Reason:      row.Reason,
			Result:      result,
			BlueTickets: row.BlueTickets,
			RedTickets:  row.RedTickets,
			DurationMs:  row.DurationMs,
			StartedAt:   row.StartedAt.UTC().Format(time.RFC3339Nano),
			EndedAt:     row.EndedAt.UTC().Format(time.RFC3339Nano),
			Team:        row.Team,
			Class:       row.Class,
			Kills:       row.Kills,
			Deaths:      row.Deaths,
			Score:       row.Score,
			Captures:    row.Captures,
		})
	}
	return out, nil
}

func aggregate(rows []PlayerMatchRow) Summary {
	var sum Summary
	sum.Matches = len(rows)
	for _, row := range rows {
		switch {
		case row.Winner == 0:
			sum.Draws++
		case row.Team == row.Winner:
			sum.Wins++
		default:
			sum.Losses++
		}
		sum.Kills += row.Kills
		sum.Deaths += row.Deaths
		sum.Score += row.Score
		sum.Captures += row.Captures
	}
	if sum.Matches > 0 {
		sum.WinRate = float64(sum.Wins) / float64(sum.Matches)
	}
	if sum.Deaths > 0 {
		sum.KD = float64(sum.Kills) / float64(sum.Deaths)
	} else {
		sum.KD = float64(sum.Kills)
	}
	return sum
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// IsInvalidReport reports whether err is a validation error.
func IsInvalidReport(err error) bool {
	return errors.Is(err, ErrInvalidReport)
}

// ValidateRecordID parses and validates a positive user/player id string.
func ValidateRecordID(raw string) (int64, error) {
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, ErrNotFound
	}
	return id, nil
}
