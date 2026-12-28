package matches

import (
	"context"
	"database/sql"
	"os"
	"testing"
	"time"

	_ "github.com/go-sql-driver/mysql"

	"github.com/devcxl/battlebit/server/internal/db"
)

// TestMySQLStoreMatchFlow runs against a real MySQL database when
// BATTLEBIT_TEST_MYSQL_DSN (with multiStatements or plain DSN) is set.
func TestMySQLStoreMatchFlow(t *testing.T) {
	dsn := os.Getenv("BATTLEBIT_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("set BATTLEBIT_TEST_MYSQL_DSN to run MySQL match store test")
	}
	if err := db.Migrate(dsn); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	database, err := sql.Open("mysql", dsn)
	if err != nil {
		t.Fatalf("open mysql: %v", err)
	}
	defer database.Close()
	if err := database.Ping(); err != nil {
		t.Fatalf("ping mysql: %v", err)
	}

	store := NewMySQLStore(database)
	svc := NewService(store, &seqIDs{n: time.Now().UnixNano()})
	ctx := context.Background()
	matchID := "mysql-test-" + time.Now().UTC().Format("20060102150405.000000000")
	rep := validReport(matchID, 777001)
	rep.Participants = append(rep.Participants, ParticipantReport{UserID: 777002, Team: 1, Kills: 1, Deaths: 0, Score: 100})

	rec, created, err := svc.Record(ctx, rep)
	if err != nil || !created {
		t.Fatalf("record = %+v created=%v err=%v", rec, created, err)
	}
	dup, created, err := svc.Record(ctx, rep)
	if err != nil || created || dup.ID != rec.ID {
		t.Fatalf("duplicate record = %+v created=%v err=%v", dup, created, err)
	}
	rows, err := store.ListPlayerMatches(ctx, 777001)
	if err != nil {
		t.Fatalf("list player matches: %v", err)
	}
	if len(rows) != 1 || rows[0].MatchID != matchID || rows[0].Kills != 3 || rows[0].Captures != 1 {
		t.Fatalf("rows = %+v", rows)
	}
	var count int
	if err := database.QueryRow(`SELECT COUNT(*) FROM t_match_participant WHERE match_id = ?`, matchID).Scan(&count); err != nil {
		t.Fatalf("count participants: %v", err)
	}
	if count != 2 {
		t.Fatalf("participant rows = %d, want 2 (duplicate report must not add rows)", count)
	}
	// Cleanup test rows.
	_, _ = database.Exec(`DELETE FROM t_match_participant WHERE match_id = ?`, matchID)
	_, _ = database.Exec(`DELETE FROM t_match_record WHERE match_id = ?`, matchID)
}
