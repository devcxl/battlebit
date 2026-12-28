package matches

import (
	"context"
	"errors"
	"testing"
	"time"
)

type seqIDs struct{ n int64 }

func (s *seqIDs) Next() int64 { s.n++; return s.n }

func validReport(matchID string, userID int64) MatchReport {
	start := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	return MatchReport{
		MatchID:     matchID,
		Map:         "training-400m",
		Mode:        "conquest",
		Winner:      1,
		Reason:      "time_limit",
		BlueTickets: 500,
		RedTickets:  420,
		DurationMs:  75000,
		StartedAt:   start,
		EndedAt:     start.Add(75 * time.Second),
		Participants: []ParticipantReport{
			{UserID: userID, Team: 1, Class: "assault", Kills: 3, Deaths: 1, Score: 550, Captures: 1},
			{UserID: userID + 1, Team: 2, Kills: 1, Deaths: 3, Score: 100, Captures: 0},
		},
	}
}

func TestValidateReport(t *testing.T) {
	r := validReport("m1", 10)
	if err := r.Normalize(); err != nil {
		t.Fatalf("valid report rejected: %v", err)
	}
	if r.Participants[1].Class != DefaultClass {
		t.Fatalf("default class = %q", r.Participants[1].Class)
	}
	cases := []struct {
		name string
		edit func(*MatchReport)
	}{
		{"missing match id", func(r *MatchReport) { r.MatchID = "" }},
		{"missing map", func(r *MatchReport) { r.Map = "" }},
		{"missing mode", func(r *MatchReport) { r.Mode = "" }},
		{"bad winner", func(r *MatchReport) { r.Winner = 3 }},
		{"negative duration", func(r *MatchReport) { r.DurationMs = -1 }},
		{"negative tickets", func(r *MatchReport) { r.BlueTickets = -1 }},
		{"start after end", func(r *MatchReport) { r.StartedAt = r.EndedAt.Add(time.Second) }},
		{"zero user id", func(r *MatchReport) { r.Participants[0].UserID = 0 }},
		{"bad team", func(r *MatchReport) { r.Participants[0].Team = 3 }},
		{"negative stats", func(r *MatchReport) { r.Participants[0].Kills = -1 }},
		{"duplicate user", func(r *MatchReport) { r.Participants[1].UserID = r.Participants[0].UserID }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rep := validReport("m1", 10)
			rep.Participants = append([]ParticipantReport(nil), rep.Participants...)
			tc.edit(&rep)
			if err := rep.Normalize(); !errors.Is(err, ErrInvalidReport) {
				t.Fatalf("err = %v, want ErrInvalidReport", err)
			}
		})
	}
}

func TestServiceRecordIdempotentAndStatsAggregation(t *testing.T) {
	store := NewMemoryStore()
	svc := NewService(store, &seqIDs{})
	ctx := context.Background()

	// Match 1: blue win for user 10.
	rep := validReport("m1", 10)
	rec, created, err := svc.Record(ctx, rep)
	if err != nil || !created || rec.ID == 0 {
		t.Fatalf("first record = rec:%+v created:%v err:%v", rec, created, err)
	}
	// Duplicate report must be a no-op returning existing record.
	dup, created, err := svc.Record(ctx, rep)
	if err != nil || created || dup.ID != rec.ID {
		t.Fatalf("duplicate = rec:%+v created:%v err:%v, want existing id %d", dup, created, err, rec.ID)
	}
	rows, _ := store.ListPlayerMatches(ctx, 10)
	if len(rows) != 1 {
		t.Fatalf("duplicate created rows: %d", len(rows))
	}

	// Match 2: red win (loss for user 10).
	rep2 := validReport("m2", 10)
	rep2.Winner = 2
	rep2.Reason = "tickets_depleted"
	rep2.EndedAt = rep.EndedAt.Add(time.Hour)
	rep2.StartedAt = rep.StartedAt.Add(time.Hour)
	rep2.Participants = []ParticipantReport{
		{UserID: 10, Team: 1, Kills: 2, Deaths: 4, Score: 200, Captures: 0},
	}
	if _, created, err := svc.Record(ctx, rep2); err != nil || !created {
		t.Fatalf("record m2 created=%v err=%v", created, err)
	}
	// Match 3: draw.
	rep3 := validReport("m3", 10)
	rep3.Winner = 0
	rep3.Reason = "time_limit_tie"
	rep3.EndedAt = rep.EndedAt.Add(2 * time.Hour)
	rep3.StartedAt = rep.StartedAt.Add(2 * time.Hour)
	rep3.Participants = []ParticipantReport{
		{UserID: 10, Team: 1, Class: "medic", Kills: 5, Deaths: 0, Score: 1250, Captures: 3},
	}
	if _, _, err := svc.Record(ctx, rep3); err != nil {
		t.Fatalf("record m3: %v", err)
	}

	stats, err := svc.Stats(ctx, 10, "Nick", 2)
	if err != nil {
		t.Fatalf("stats: %v", err)
	}
	s := stats.Summary
	if s.Matches != 3 || s.Wins != 1 || s.Losses != 1 || s.Draws != 1 {
		t.Fatalf("summary counts = %+v", s)
	}
	if s.Kills != 10 || s.Deaths != 5 || s.Score != 2000 || s.Captures != 4 {
		t.Fatalf("summary totals = %+v", s)
	}
	if s.KD != 2 || s.WinRate < 0.333 || s.WinRate > 0.334 {
		t.Fatalf("summary ratios = %+v", s)
	}
	if stats.Nickname != "Nick" || len(stats.RecentMatches) != 2 {
		t.Fatalf("stats meta = %+v", stats)
	}
	if stats.RecentMatches[0].MatchID != "m3" || stats.RecentMatches[0].Result != "draw" ||
		stats.RecentMatches[1].MatchID != "m2" || stats.RecentMatches[1].Result != "loss" {
		t.Fatalf("recent order = %+v", stats.RecentMatches)
	}

	// Unknown user has zero stats.
	empty, err := svc.Stats(ctx, 999, "Nobody", 10)
	if err != nil || empty.Summary.Matches != 0 || len(empty.RecentMatches) != 0 {
		t.Fatalf("empty stats = %+v err=%v", empty, err)
	}
}

func TestValidateRecordID(t *testing.T) {
	if _, err := ValidateRecordID("123"); err != nil {
		t.Fatalf("valid id rejected: %v", err)
	}
	for _, raw := range []string{"", "0", "-1", "abc", "12x", "99999999999999999999999"} {
		if _, err := ValidateRecordID(raw); !errors.Is(err, ErrNotFound) {
			t.Fatalf("ValidateRecordID(%q) err=%v, want ErrNotFound", raw, err)
		}
	}
}
