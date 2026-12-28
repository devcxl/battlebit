package game

import (
	"log/slog"
	"sync/atomic"
)

// securityCounters tracks rejection/kick/limit reasons for metrics and audit.
type securityCounters struct {
	rateLimited        atomic.Uint64
	messageTooLarge    atomic.Uint64
	invalidMessage     atomic.Uint64
	idleTimeout        atomic.Uint64
	accountLimit       atomic.Uint64
	serverFull         atomic.Uint64
	authFailed         atomic.Uint64
	protocolMismatch   atomic.Uint64
	originRejected     atomic.Uint64
	serviceTokenDenied atomic.Uint64
	inputRateLimited   atomic.Uint64
}

func (s *Server) auditReject(reason string, attrs ...any) {
	args := append([]any{"event", "gateway.session_rejected", "reason", reason}, attrs...)
	slog.Warn("gateway session rejected", args...)
}

func (s *Server) auditKick(sess *Session, reason string) {
	slog.Info("gateway session ended", "event", "gateway.session_ended", "reason", reason,
		"session_id", sess.id, "user_id", sess.userID, "transport", sess.transport.Name())
}
