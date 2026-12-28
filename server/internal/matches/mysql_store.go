package matches

import (
	"context"
	"database/sql"
	"errors"

	mysqldriver "github.com/go-sql-driver/mysql"
)

// MySQLStore persists match records in t_match_record/t_match_participant.
type MySQLStore struct {
	DB *sql.DB
}

// NewMySQLStore creates a MySQL-backed match store.
func NewMySQLStore(db *sql.DB) *MySQLStore {
	return &MySQLStore{DB: db}
}

func isDuplicateKey(err error) bool {
	var mysqlErr *mysqldriver.MySQLError
	return errors.As(err, &mysqlErr) && mysqlErr.Number == 1062
}

func scanRecord(scanner interface{ Scan(...any) error }) (*Record, error) {
	var rec Record
	err := scanner.Scan(
		&rec.ID, &rec.MatchID, &rec.Map, &rec.Mode, &rec.Winner, &rec.Reason,
		&rec.BlueTickets, &rec.RedTickets, &rec.DurationMs, &rec.StartedAt, &rec.EndedAt,
		&rec.Status, &rec.Deleted,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

const recordColumns = `id, match_id, map_name, mode, winner, reason, blue_tickets, red_tickets,
	duration_ms, start_time, end_time, status, deleted`

func (s *MySQLStore) SaveMatch(ctx context.Context, record *Record, participants []Participant) (*Record, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer func() { _ = tx.Rollback() }()

	_, err = tx.ExecContext(ctx, `
		INSERT INTO t_match_record
			(id, match_id, map_name, mode, winner, reason, blue_tickets, red_tickets,
			 duration_ms, start_time, end_time, status, deleted)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		record.ID, record.MatchID, record.Map, record.Mode, record.Winner, record.Reason,
		record.BlueTickets, record.RedTickets, record.DurationMs,
		record.StartedAt.UTC(), record.EndedAt.UTC(), record.Status, record.Deleted)
	if err != nil {
		if isDuplicateKey(err) {
			_ = tx.Rollback()
			existing, findErr := s.FindByMatchID(ctx, record.MatchID)
			if findErr != nil {
				return nil, false, findErr
			}
			return existing, false, nil
		}
		return nil, false, err
	}

	for _, p := range participants {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO t_match_participant
				(id, match_record_id, match_id, user_id, team, class_name,
				 kills, deaths, score, captures, status, deleted)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON DUPLICATE KEY UPDATE id = id`,
			p.ID, p.MatchRecordID, p.MatchID, p.UserID, p.Team, p.Class,
			p.Kills, p.Deaths, p.Score, p.Captures, p.Status, p.Deleted); err != nil {
			return nil, false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	cp := *record
	return &cp, true, nil
}

func (s *MySQLStore) FindByMatchID(ctx context.Context, matchID string) (*Record, error) {
	row := s.DB.QueryRowContext(ctx, `
		SELECT `+recordColumns+`
		FROM t_match_record
		WHERE match_id = ? AND deleted = 0
		LIMIT 1`, matchID)
	return scanRecord(row)
}

func (s *MySQLStore) ListPlayerMatches(ctx context.Context, userID int64) ([]PlayerMatchRow, error) {
	rows, err := s.DB.QueryContext(ctx, `
		SELECT r.match_id, r.map_name, r.mode, r.winner, r.reason,
		       r.blue_tickets, r.red_tickets, r.duration_ms, r.start_time, r.end_time,
		       p.team, p.class_name, p.kills, p.deaths, p.score, p.captures
		FROM t_match_participant p
		JOIN t_match_record r ON r.match_id = p.match_id
		WHERE p.user_id = ? AND p.deleted = 0 AND p.status = 1
		  AND r.deleted = 0 AND r.status = 1
		ORDER BY r.end_time DESC, r.id DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]PlayerMatchRow, 0)
	for rows.Next() {
		var row PlayerMatchRow
		if err := rows.Scan(
			&row.MatchID, &row.Map, &row.Mode, &row.Winner, &row.Reason,
			&row.BlueTickets, &row.RedTickets, &row.DurationMs, &row.StartedAt, &row.EndedAt,
			&row.Team, &row.Class, &row.Kills, &row.Deaths, &row.Score, &row.Captures,
		); err != nil {
			return nil, err
		}
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

var _ Store = (*MySQLStore)(nil)
