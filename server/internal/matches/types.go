// Package matches persists finished match records and participant statistics.
// The api service owns all writes to MySQL; the game service reports finished
// matches over POST /internal/matches with a service token.
package matches

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	// DefaultClass is recorded when a report omits the participant class.
	DefaultClass = "assault"
	// MaxParticipants bounds a single validated match report.
	MaxParticipants = 512
	// DefaultRecentLimit is the number of recent matches returned by stats.
	DefaultRecentLimit = 10

	// ScoreKill / ScoreCapture define the deterministic per-participant score
	// used by the authoritative game room and persisted unchanged.
	ScoreKill    = 100
	ScoreCapture = 250
)

var (
	ErrInvalidReport = errors.New("invalid match report")
	ErrNotFound      = errors.New("not found")
)

// ParticipantReport is one player's contribution to a finished match.
type ParticipantReport struct {
	UserID   int64  `json:"userId"`
	Team     uint8  `json:"team"`
	Class    string `json:"class,omitempty"`
	Kills    int    `json:"kills"`
	Deaths   int    `json:"deaths"`
	Score    int    `json:"score"`
	Captures int    `json:"captures"`
}

// MatchReport is the wire payload sent by the game service to
// POST /internal/matches.
type MatchReport struct {
	MatchID      string              `json:"matchId"`
	Map          string              `json:"map"`
	Mode         string              `json:"mode"`
	Winner       uint8               `json:"winner"` // 0=draw, 1=blue, 2=red
	Reason       string              `json:"reason"`
	BlueTickets  float64             `json:"blueTickets"`
	RedTickets   float64             `json:"redTickets"`
	DurationMs   int64               `json:"durationMs"`
	StartedAt    time.Time           `json:"startedAt"`
	EndedAt      time.Time           `json:"endedAt"`
	Participants []ParticipantReport `json:"participants"`
}

// Normalize trims strings and fills defaults; it also validates the report.
func (r *MatchReport) Normalize() error {
	r.MatchID = strings.TrimSpace(r.MatchID)
	r.Map = strings.TrimSpace(r.Map)
	r.Mode = strings.TrimSpace(r.Mode)
	r.Reason = strings.TrimSpace(r.Reason)
	if r.MatchID == "" || len(r.MatchID) > 128 {
		return fmt.Errorf("%w: matchId is required (<=128 chars)", ErrInvalidReport)
	}
	if r.Map == "" || len(r.Map) > 64 {
		return fmt.Errorf("%w: map is required (<=64 chars)", ErrInvalidReport)
	}
	if r.Mode == "" || len(r.Mode) > 32 {
		return fmt.Errorf("%w: mode is required (<=32 chars)", ErrInvalidReport)
	}
	if r.Winner > 2 {
		return fmt.Errorf("%w: winner must be 0, 1 or 2", ErrInvalidReport)
	}
	if len(r.Reason) > 64 {
		return fmt.Errorf("%w: reason too long", ErrInvalidReport)
	}
	if r.BlueTickets < 0 || r.RedTickets < 0 {
		return fmt.Errorf("%w: tickets must not be negative", ErrInvalidReport)
	}
	if r.DurationMs < 0 {
		return fmt.Errorf("%w: durationMs must not be negative", ErrInvalidReport)
	}
	if r.EndedAt.IsZero() {
		r.EndedAt = time.Now().UTC()
	} else {
		r.EndedAt = r.EndedAt.UTC()
	}
	if r.StartedAt.IsZero() {
		r.StartedAt = r.EndedAt.Add(-time.Duration(r.DurationMs) * time.Millisecond)
	} else {
		r.StartedAt = r.StartedAt.UTC()
	}
	if r.StartedAt.After(r.EndedAt) {
		return fmt.Errorf("%w: startedAt is after endedAt", ErrInvalidReport)
	}
	// Accept up to 1s clock rounding between duration and timestamps.
	if r.DurationMs == 0 {
		r.DurationMs = r.EndedAt.Sub(r.StartedAt).Milliseconds()
	}
	if r.DurationMs < 0 {
		return fmt.Errorf("%w: durationMs must not be negative", ErrInvalidReport)
	}
	if len(r.Participants) > MaxParticipants {
		return fmt.Errorf("%w: too many participants (max %d)", ErrInvalidReport, MaxParticipants)
	}
	seen := make(map[int64]struct{}, len(r.Participants))
	for i := range r.Participants {
		p := &r.Participants[i]
		p.Class = strings.TrimSpace(p.Class)
		if p.Class == "" {
			p.Class = DefaultClass
		}
		if len(p.Class) > 32 {
			return fmt.Errorf("%w: participant %d class too long", ErrInvalidReport, i)
		}
		if p.UserID <= 0 {
			return fmt.Errorf("%w: participant %d userId must be positive", ErrInvalidReport, i)
		}
		if p.Team != 1 && p.Team != 2 {
			return fmt.Errorf("%w: participant %d team must be 1 (blue) or 2 (red)", ErrInvalidReport, i)
		}
		if p.Kills < 0 || p.Deaths < 0 || p.Score < 0 || p.Captures < 0 {
			return fmt.Errorf("%w: participant %d stats must not be negative", ErrInvalidReport, i)
		}
		if _, dup := seen[p.UserID]; dup {
			return fmt.Errorf("%w: duplicate participant userId %d", ErrInvalidReport, p.UserID)
		}
		seen[p.UserID] = struct{}{}
	}
	return nil
}

// Record is a persisted t_match_record row.
type Record struct {
	ID          int64
	MatchID     string
	Map         string
	Mode        string
	Winner      uint8
	Reason      string
	BlueTickets float64
	RedTickets  float64
	DurationMs  int64
	StartedAt   time.Time
	EndedAt     time.Time
	Status      int8
	Deleted     int8
}

// Participant is a persisted t_match_participant row.
type Participant struct {
	ID            int64
	MatchRecordID int64
	MatchID       string
	UserID        int64
	Team          uint8
	Class         string
	Kills         int
	Deaths        int
	Score         int
	Captures      int
	Status        int8
	Deleted       int8
}

// Store persists match records and queries player history. SaveMatch must be
// idempotent on MatchID and atomic for the record plus its participants.
type Store interface {
	SaveMatch(ctx context.Context, record *Record, participants []Participant) (existing *Record, created bool, err error)
	FindByMatchID(ctx context.Context, matchID string) (*Record, error)
	ListPlayerMatches(ctx context.Context, userID int64) ([]PlayerMatchRow, error)
}

// PlayerMatchRow joins a participant row with its match record for stats
// aggregation and recent-match display.
type PlayerMatchRow struct {
	MatchID     string
	Map         string
	Mode        string
	Winner      uint8
	Reason      string
	BlueTickets float64
	RedTickets  float64
	DurationMs  int64
	StartedAt   time.Time
	EndedAt     time.Time
	Team        uint8
	Class       string
	Kills       int
	Deaths      int
	Score       int
	Captures    int
}

// Summary is the aggregated personal/player statistics block.
type Summary struct {
	Matches  int     `json:"matches"`
	Wins     int     `json:"wins"`
	Losses   int     `json:"losses"`
	Draws    int     `json:"draws"`
	WinRate  float64 `json:"winRate"`
	Kills    int     `json:"kills"`
	Deaths   int     `json:"deaths"`
	KD       float64 `json:"kd"`
	Score    int     `json:"score"`
	Captures int     `json:"captures"`
}

// RecentMatch is one entry in the stats response's recentMatches list.
type RecentMatch struct {
	MatchID     string  `json:"matchId"`
	Map         string  `json:"map"`
	Mode        string  `json:"mode"`
	Winner      uint8   `json:"winner"`
	Reason      string  `json:"reason"`
	Result      string  `json:"result"`
	BlueTickets float64 `json:"blueTickets"`
	RedTickets  float64 `json:"redTickets"`
	DurationMs  int64   `json:"durationMs"`
	StartedAt   string  `json:"startedAt"`
	EndedAt     string  `json:"endedAt"`
	Team        uint8   `json:"team"`
	Class       string  `json:"class"`
	Kills       int     `json:"kills"`
	Deaths      int     `json:"deaths"`
	Score       int     `json:"score"`
	Captures    int     `json:"captures"`
}

// Stats is the complete stats response for one user.
type Stats struct {
	UserID        int64         `json:"userId"`
	Nickname      string        `json:"nickname"`
	Summary       Summary       `json:"summary"`
	RecentMatches []RecentMatch `json:"recentMatches"`
}
