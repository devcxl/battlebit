package game

import (
	"fmt"
	"strings"
)

// PrometheusMetrics renders the gateway's key metrics in Prometheus text
// exposition format. It is served on the service-token protected
// /internal/metrics endpoint (internal network only).
func (s *Server) PrometheusMetrics() string {
	st := s.CollectStats()
	voice := s.VoiceMetrics()
	sec := &s.security
	var b strings.Builder
	metric := func(name, typ, help string, samples map[string]float64) {
		fmt.Fprintf(&b, "# HELP %s %s\n# TYPE %s %s\n", name, help, name, typ)
		for labels, value := range samples {
			fmt.Fprintf(&b, "%s%s %g\n", name, labels, value)
		}
	}
	metric("battlebit_game_up", "gauge", "Game gateway is up.", map[string]float64{"": 1})
	metric("battlebit_game_uptime_seconds", "gauge", "Gateway uptime in seconds.", map[string]float64{"": st.UptimeSeconds})
	metric("battlebit_game_sessions_active", "gauge", "Active authenticated sessions.", map[string]float64{"": float64(st.ActiveSessions)})
	metric("battlebit_game_sessions_accepted_total", "counter", "Accepted sessions.", map[string]float64{"": float64(st.TotalAccepted)})
	metric("battlebit_game_sessions_rejected_total", "counter", "Rejected handshakes.", map[string]float64{"": float64(st.TotalRejected)})
	metric("battlebit_game_rooms", "gauge", "Active rooms.", map[string]float64{"": float64(st.RoomCount)})
	metric("battlebit_game_players", "gauge", "Players in rooms.", map[string]float64{"": float64(st.TotalPlayers)})
	metric("battlebit_game_bots", "gauge", "In-room bots.", map[string]float64{"": float64(st.TotalBots)})
	metric("battlebit_game_room_sessions_rejected_total", "counter", "Rejected sessions by reason.", map[string]float64{
		`{reason="rate_limited"}`:         float64(sec.rateLimited.Load()),
		`{reason="message_too_large"}`:    float64(sec.messageTooLarge.Load()),
		`{reason="invalid_message"}`:      float64(sec.invalidMessage.Load()),
		`{reason="idle_timeout"}`:         float64(sec.idleTimeout.Load()),
		`{reason="account_limit"}`:        float64(sec.accountLimit.Load()),
		`{reason="server_full"}`:          float64(sec.serverFull.Load()),
		`{reason="auth_failed"}`:          float64(sec.authFailed.Load()),
		`{reason="protocol_mismatch"}`:    float64(sec.protocolMismatch.Load()),
		`{reason="origin_rejected"}`:      float64(sec.originRejected.Load()),
		`{reason="service_token_denied"}`: float64(sec.serviceTokenDenied.Load()),
		`{reason="input_rate_limited"}`:   float64(sec.inputRateLimited.Load()),
	})
	metric("battlebit_game_tick_p95_ms", "gauge", "Max room tick p95 milliseconds.", map[string]float64{"": st.TickP95Ms})
	metric("battlebit_game_tick_p99_ms", "gauge", "Max room tick p99 milliseconds.", map[string]float64{"": st.TickP99Ms})
	metric("battlebit_game_tick_max_ms", "gauge", "Max room tick milliseconds.", map[string]float64{"": st.TickMaxMs})
	metric("battlebit_game_tx_bytes_total", "counter", "Bytes transmitted.", map[string]float64{"": float64(st.TxBytes)})
	metric("battlebit_game_rx_bytes_total", "counter", "Bytes received.", map[string]float64{"": float64(st.RxBytes)})
	metric("battlebit_game_tx_messages_total", "counter", "Frames transmitted.", map[string]float64{"": float64(st.TxMessages)})
	metric("battlebit_game_rx_messages_total", "counter", "Frames received.", map[string]float64{"": float64(st.RxMessages)})
	metric("battlebit_game_tx_mbps", "gauge", "Current transmit rate Mbps.", map[string]float64{"": st.TxBytesPerSec * 8 / 1e6})
	metric("battlebit_game_rx_mbps", "gauge", "Current receive rate Mbps.", map[string]float64{"": st.RxBytesPerSec * 8 / 1e6})
	metric("battlebit_game_snapshot_avg_bytes", "gauge", "Average AOI snapshot bytes.", map[string]float64{"": st.SnapshotAvgBytes})
	metric("battlebit_game_goroutines", "gauge", "Go goroutines.", map[string]float64{"": float64(st.Runtime.Goroutines)})
	metric("battlebit_game_memory_bytes", "gauge", "Process RSS/allocated memory bytes.", map[string]float64{"": float64(st.Runtime.MemoryBytes)})
	metric("battlebit_game_cpu_seconds_total", "counter", "Process CPU seconds.", map[string]float64{"": st.Runtime.CPUSeconds})
	metric("battlebit_game_voice_forwarded_total", "counter", "Voice frames forwarded.", map[string]float64{"": float64(voice.Forwarded)})
	metric("battlebit_game_voice_dropped_total", "counter", "Voice frames dropped by reason.", map[string]float64{
		`{reason="invalid"}`:      float64(voice.DroppedInvalid),
		`{reason="too_large"}`:    float64(voice.DroppedTooLarge),
		`{reason="payload"}`:      float64(voice.DroppedPayload),
		`{reason="forged"}`:       float64(voice.DroppedForged),
		`{reason="rate_limit"}`:   float64(voice.DroppedRateLimit),
		`{reason="dead"}`:         float64(voice.DroppedDead),
		`{reason="not_in_squad"}`: float64(voice.DroppedNotInSquad),
		`{reason="range"}`:        float64(voice.DroppedRange),
		`{reason="max_speakers"}`: float64(voice.DroppedMaxSpeakers),
		`{reason="queue_full"}`:   float64(voice.DroppedQueueFull),
		`{reason="congested"}`:    float64(voice.DroppedCongested),
		`{reason="no_room"}`:      float64(voice.DroppedNoRoom),
	})
	metric("battlebit_game_match_report_enqueued_total", "counter", "Match reports enqueued.", map[string]float64{"": float64(s.MatchReportStats().Enqueued)})
	metric("battlebit_game_match_report_delivered_total", "counter", "Match reports delivered.", map[string]float64{"": float64(s.MatchReportStats().Delivered)})
	metric("battlebit_game_match_report_failed_total", "counter", "Match reports failed.", map[string]float64{"": float64(s.MatchReportStats().Failed)})
	return b.String()
}
