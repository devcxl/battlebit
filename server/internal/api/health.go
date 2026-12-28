package api

import (
	"context"
	"database/sql"
)

// HealthChecker verifies that a backing dependency is reachable.
type HealthChecker interface {
	Check(ctx context.Context) error
}

// MySQLChecker reads from MySQL to prove the connection is usable, not just open.
type MySQLChecker struct {
	DB *sql.DB
}

func (m MySQLChecker) Check(ctx context.Context) error {
	var one int
	return m.DB.QueryRowContext(ctx, "SELECT 1").Scan(&one)
}
