package loadtest

import (
	"fmt"
	"strings"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
)

// ClientReport aggregates client-side load test observations.
type ClientReport struct {
	AssignedRooms          []string     `json:"assignedRooms"`
	InputsSent             uint64       `json:"inputsSent"`
	SnapshotsReceived      uint64       `json:"snapshotsReceived"`
	KeyframesReceived      uint64       `json:"keyframesReceived"`
	DeltasReceived         uint64       `json:"deltasReceived"`
	DecodeErrors           uint64       `json:"decodeErrors"`
	MissedSnapshotsApprox  uint64       `json:"missedSnapshotsApprox"`
	SnapshotLossPct        float64      `json:"snapshotLossPct"`
	InputLatencyMs         LatencyStats `json:"inputLatencyMs"`
	SnapshotIntervalMs     LatencyStats `json:"snapshotIntervalMs"`
	Reconnects             uint64       `json:"reconnects"`
	ReconnectRatePerClient float64      `json:"reconnectRatePerClient"`
	ConnectErrors          uint64       `json:"connectErrors"`
	Disconnects            uint64       `json:"disconnects"`
	Errors                 uint64       `json:"errors"`
	FirstError             string       `json:"firstError,omitempty"`
	HeartbeatsReceived     uint64       `json:"heartbeatsReceived"`
	BytesSent              uint64       `json:"bytesSent"`
	BytesReceived          uint64       `json:"bytesReceived"`
	BytesSentPerSec        float64      `json:"bytesSentPerSec"`
	BytesReceivedPerSec    float64      `json:"bytesReceivedPerSec"`
	UpMbps                 float64      `json:"upMbps"`
	DownMbps               float64      `json:"downMbps"`
	RespawnsSent           uint64       `json:"respawnsSent,omitempty"`
	MatchEnded             bool         `json:"matchEnded,omitempty"`
	MatchWinner            uint32       `json:"matchWinner,omitempty"`
	MatchReason            string       `json:"matchReason,omitempty"`
}

// ServerReport summarizes server stats samples collected during the run.
type ServerReport struct {
	Available           bool             `json:"available"`
	Samples             int              `json:"samples"`
	StatsErrors         int              `json:"statsErrors"`
	TickP95Ms           float64          `json:"tickP95Ms"`
	TickP99Ms           float64          `json:"tickP99Ms"`
	TickP95MaxMs        float64          `json:"tickP95MaxMs"`
	TickP99MaxMs        float64          `json:"tickP99MaxMs"`
	TickMaxMs           float64          `json:"tickMaxMs"`
	CPUAvgCores         float64          `json:"cpuAvgCores"`
	CPUPeakCores        float64          `json:"cpuPeakCores"`
	CPUAvgPercent       float64          `json:"cpuAvgPercent"`
	CPUPeakPercent      float64          `json:"cpuPeakPercent"`
	MemoryAvgMB         float64          `json:"memoryAvgMB"`
	MemoryPeakMB        float64          `json:"memoryPeakMB"`
	MemoryFirstMB       float64          `json:"memoryFirstMB"`
	MemoryLastMB        float64          `json:"memoryLastMB"`
	MemoryBaselineMB    float64          `json:"memoryBaselineMB"`
	MemoryGrowthMB      float64          `json:"memoryGrowthMB"`
	MemoryGrowthPct     float64          `json:"memoryGrowthPct"`
	TxAvgMbps           float64          `json:"txAvgMbps"`
	TxPeakMbps          float64          `json:"txPeakMbps"`
	RxAvgMbps           float64          `json:"rxAvgMbps"`
	RxPeakMbps          float64          `json:"rxPeakMbps"`
	TxAvgBytesPerSec    float64          `json:"txAvgBytesPerSec"`
	RxAvgBytesPerSec    float64          `json:"rxAvgBytesPerSec"`
	TxAvgMbpsRoom       float64          `json:"txAvgMbpsRoom"`
	SnapshotAvgBytes    float64          `json:"snapshotAvgBytes"`
	SnapshotAvgBytesMax float64          `json:"snapshotAvgBytesMax"`
	SnapshotMaxBytes    uint32           `json:"snapshotMaxBytes"`
	GoroutinesLast      int              `json:"goroutinesLast"`
	GoroutinesMax       int              `json:"goroutinesMax"`
	ActiveSessionsLast  int              `json:"activeSessionsLast"`
	RoomsLast           []game.RoomStats `json:"roomsLast,omitempty"`
}

// BudgetCheck records the per-room resource budget assertions.
type BudgetCheck struct {
	Evaluated      bool     `json:"evaluated"`
	Pass           bool     `json:"pass"`
	MaxCPUCores    float64  `json:"maxCpuCores"`
	MaxMemoryMB    float64  `json:"maxMemoryMb"`
	MaxEgressMbps  float64  `json:"maxEgressMbps"`
	CPUCoresAvg    float64  `json:"cpuCoresAvg"`
	CPUCoresPeak   float64  `json:"cpuCoresPeak"`
	MemoryPeakMB   float64  `json:"memoryPeakMb"`
	EgressMbpsAvg  float64  `json:"egressMbpsAvg"`
	EgressMbpsPeak float64  `json:"egressMbpsPeak"`
	Failures       []string `json:"failures,omitempty"`
}

// StabilityCheck records memory-growth soak assertions.
type StabilityCheck struct {
	Evaluated           bool    `json:"evaluated"`
	Pass                bool    `json:"pass"`
	MemoryGrowthLimitMB float64 `json:"memoryGrowthLimitMb"`
	MemoryGrowthMB      float64 `json:"memoryGrowthMb"`
	MemoryGrowthPct     float64 `json:"memoryGrowthPct"`
	Failure             string  `json:"failure,omitempty"`
}

// Report is the full load test report emitted as JSON/Markdown.
type Report struct {
	Mode            string         `json:"mode"`
	Transport       string         `json:"transport,omitempty"`
	URL             string         `json:"url,omitempty"`
	RoomIDRequested string         `json:"roomIdRequested,omitempty"`
	AuthMode        string         `json:"authMode"`
	RoomPreset      string         `json:"roomPreset,omitempty"`
	ClientVersion   string         `json:"clientVersion,omitempty"`
	ClientsTarget   int            `json:"clientsTarget"`
	ClientsPeak     int            `json:"clientsPeak"`
	SimBots         int            `json:"simBots,omitempty"`
	InputHz         int            `json:"inputHz,omitempty"`
	RampSeconds     float64        `json:"rampSeconds,omitempty"`
	StartedAt       time.Time      `json:"startedAt"`
	EndedAt         time.Time      `json:"endedAt"`
	DurationSeconds float64        `json:"durationSeconds"`
	Client          ClientReport   `json:"client"`
	Server          ServerReport   `json:"server"`
	Budget          BudgetCheck    `json:"budget"`
	Stability       StabilityCheck `json:"stability"`
}

// BudgetLimits are the configurable budget thresholds.
type BudgetLimits struct {
	MaxCPUCores         float64
	MaxMemoryMB         float64
	MaxEgressMbps       float64
	MemoryGrowthLimitMB float64
}

// DefaultBudgetLimits returns the spec per-room budget: <=1 vCPU, <=256MB,
// <=40 Mbps egress, plus a default soak memory-growth threshold.
func DefaultBudgetLimits() BudgetLimits {
	return BudgetLimits{
		MaxCPUCores:         1.0,
		MaxMemoryMB:         256,
		MaxEgressMbps:       40,
		MemoryGrowthLimitMB: 64,
	}
}

func (r *Report) evaluateBudget(limits BudgetLimits) {
	b := BudgetCheck{
		Evaluated:      r.Server.Available,
		MaxCPUCores:    limits.MaxCPUCores,
		MaxMemoryMB:    limits.MaxMemoryMB,
		MaxEgressMbps:  limits.MaxEgressMbps,
		CPUCoresAvg:    r.Server.CPUAvgCores,
		CPUCoresPeak:   r.Server.CPUPeakCores,
		MemoryPeakMB:   r.Server.MemoryPeakMB,
		EgressMbpsAvg:  r.Server.TxAvgMbps,
		EgressMbpsPeak: r.Server.TxPeakMbps,
	}
	if !b.Evaluated {
		r.Budget = b
		r.Stability = StabilityCheck{
			Evaluated:           false,
			MemoryGrowthLimitMB: limits.MemoryGrowthLimitMB,
		}
		return
	}
	b.Pass = true
	if limits.MaxCPUCores > 0 && b.CPUCoresAvg > limits.MaxCPUCores {
		b.Pass = false
		b.Failures = append(b.Failures, fmt.Sprintf("cpu avg %.3f cores > %.3f", b.CPUCoresAvg, limits.MaxCPUCores))
	}
	if limits.MaxMemoryMB > 0 && b.MemoryPeakMB > limits.MaxMemoryMB {
		b.Pass = false
		b.Failures = append(b.Failures, fmt.Sprintf("memory peak %.1f MB > %.1f MB", b.MemoryPeakMB, limits.MaxMemoryMB))
	}
	if limits.MaxEgressMbps > 0 && b.EgressMbpsAvg > limits.MaxEgressMbps {
		b.Pass = false
		b.Failures = append(b.Failures, fmt.Sprintf("egress avg %.2f Mbps > %.2f Mbps", b.EgressMbpsAvg, limits.MaxEgressMbps))
	}
	r.Budget = b
	st := StabilityCheck{
		Evaluated:           true,
		Pass:                true,
		MemoryGrowthLimitMB: limits.MemoryGrowthLimitMB,
		MemoryGrowthMB:      r.Server.MemoryGrowthMB,
		MemoryGrowthPct:     r.Server.MemoryGrowthPct,
	}
	if limits.MemoryGrowthLimitMB > 0 && r.Server.MemoryGrowthMB > limits.MemoryGrowthLimitMB {
		st.Pass = false
		st.Failure = fmt.Sprintf("memory growth %.1f MB > %.1f MB", r.Server.MemoryGrowthMB, limits.MemoryGrowthLimitMB)
	}
	r.Stability = st
}

// RenderMarkdown renders a human-readable Markdown load test report.
func (r *Report) RenderMarkdown(limits BudgetLimits) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Load Test Report\n\n")
	fmt.Fprintf(&b, "- Mode: `%s`\n", r.Mode)
	if r.Transport != "" {
		fmt.Fprintf(&b, "- Transport: `%s`\n", r.Transport)
	}
	if r.URL != "" {
		fmt.Fprintf(&b, "- Target URL: `%s`\n", r.URL)
	}
	if r.RoomIDRequested != "" {
		fmt.Fprintf(&b, "- Requested room: `%s`\n", r.RoomIDRequested)
	}
	fmt.Fprintf(&b, "- Auth: `%s`\n", r.AuthMode)
	if r.RoomPreset != "" {
		fmt.Fprintf(&b, "- Room preset: `%s`\n", r.RoomPreset)
	}
	if r.Mode == "room-sim" {
		fmt.Fprintf(&b, "- Sim bots (in-room, no network): %d\n", r.SimBots)
	} else {
		fmt.Fprintf(&b, "- Clients: target %d, peak connected %d\n", r.ClientsTarget, r.ClientsPeak)
	}
	if r.Mode != "room-sim" {
		fmt.Fprintf(&b, "- Input rate: %d Hz/client, ramp: %.2fs\n", r.InputHz, r.RampSeconds)
	}
	fmt.Fprintf(&b, "- Started: %s\n", r.StartedAt.UTC().Format(time.RFC3339))
	fmt.Fprintf(&b, "- Duration: %.2fs\n\n", r.DurationSeconds)

	if r.Mode != "room-sim" {
		fmt.Fprintf(&b, "## Client-side metrics\n\n")
		fmt.Fprintf(&b, "| Metric | Value |\n| --- | --- |\n")
		fmt.Fprintf(&b, "| Assigned rooms | %s |\n", strings.Join(r.Client.AssignedRooms, ", "))
		fmt.Fprintf(&b, "| Inputs sent | %d |\n", r.Client.InputsSent)
		fmt.Fprintf(&b, "| Snapshots received (keyframe/delta) | %d (%d/%d) |\n", r.Client.SnapshotsReceived, r.Client.KeyframesReceived, r.Client.DeltasReceived)
		fmt.Fprintf(&b, "| Decode errors | %d |\n", r.Client.DecodeErrors)
		fmt.Fprintf(&b, "| Missed snapshots (approx, tick gaps) | %d (%.3f%%) |\n", r.Client.MissedSnapshotsApprox, r.Client.SnapshotLossPct)
		fmt.Fprintf(&b, "| Input→authority latency avg/p95/p99/max (ms) | %.2f / %.2f / %.2f / %.2f |\n", r.Client.InputLatencyMs.AvgMs, r.Client.InputLatencyMs.P95Ms, r.Client.InputLatencyMs.P99Ms, r.Client.InputLatencyMs.MaxMs)
		fmt.Fprintf(&b, "| Snapshot interval avg/p95/p99/max (ms) | %.2f / %.2f / %.2f / %.2f |\n", r.Client.SnapshotIntervalMs.AvgMs, r.Client.SnapshotIntervalMs.P95Ms, r.Client.SnapshotIntervalMs.P99Ms, r.Client.SnapshotIntervalMs.MaxMs)
		fmt.Fprintf(&b, "| Reconnects | %d (%.3f per client) |\n", r.Client.Reconnects, r.Client.ReconnectRatePerClient)
		fmt.Fprintf(&b, "| Connect errors / disconnects / errors | %d / %d / %d |\n", r.Client.ConnectErrors, r.Client.Disconnects, r.Client.Errors)
		fmt.Fprintf(&b, "| Bandwidth up/down (Mbps) | %.3f / %.3f |\n", r.Client.UpMbps, r.Client.DownMbps)
		fmt.Fprintf(&b, "| Bytes sent/received (per sec) | %d / %d (%.0f / %.0f B/s) |\n\n", r.Client.BytesSent, r.Client.BytesReceived, r.Client.BytesSentPerSec, r.Client.BytesReceivedPerSec)
	}

	fmt.Fprintf(&b, "## Server-side metrics\n\n")
	if !r.Server.Available {
		fmt.Fprintf(&b, "Server stats unavailable (no stats source configured).\n\n")
	} else {
		fmt.Fprintf(&b, "| Metric | Value |\n| --- | --- |\n")
		fmt.Fprintf(&b, "| Samples | %d (errors %d) |\n", r.Server.Samples, r.Server.StatsErrors)
		fmt.Fprintf(&b, "| Tick p95/p99/max (last sample, ms) | %.3f / %.3f / %.3f |\n", r.Server.TickP95Ms, r.Server.TickP99Ms, r.Server.TickMaxMs)
		fmt.Fprintf(&b, "| Tick p95/p99 (max over samples, ms) | %.3f / %.3f |\n", r.Server.TickP95MaxMs, r.Server.TickP99MaxMs)
		fmt.Fprintf(&b, "| CPU avg/peak cores (avg/peak %%) | %.3f / %.3f (%.1f%% / %.1f%%) |\n", r.Server.CPUAvgCores, r.Server.CPUPeakCores, r.Server.CPUAvgPercent, r.Server.CPUPeakPercent)
		fmt.Fprintf(&b, "| Memory avg/peak/first/last (MB) | %.1f / %.1f / %.1f / %.1f |\n", r.Server.MemoryAvgMB, r.Server.MemoryPeakMB, r.Server.MemoryFirstMB, r.Server.MemoryLastMB)
		fmt.Fprintf(&b, "| Memory growth vs baseline (MB / %%) | %.2f / %.2f%% |\n", r.Server.MemoryGrowthMB, r.Server.MemoryGrowthPct)
		fmt.Fprintf(&b, "| Server tx avg/peak, rx avg/peak (Mbps) | %.3f / %.3f, %.3f / %.3f |\n", r.Server.TxAvgMbps, r.Server.TxPeakMbps, r.Server.RxAvgMbps, r.Server.RxPeakMbps)
		fmt.Fprintf(&b, "| Room dispatch egress avg (Mbps) | %.3f |\n", r.Server.TxAvgMbpsRoom)
		fmt.Fprintf(&b, "| AOI snapshot avg / max (bytes) | %.0f / %d |\n", r.Server.SnapshotAvgBytes, r.Server.SnapshotMaxBytes)
		fmt.Fprintf(&b, "| Goroutines last/max | %d / %d |\n", r.Server.GoroutinesLast, r.Server.GoroutinesMax)
		fmt.Fprintf(&b, "| Active sessions last | %d |\n\n", r.Server.ActiveSessionsLast)
	}

	fmt.Fprintf(&b, "## Budget assertion (per-room target)\n\n")
	if !r.Budget.Evaluated {
		fmt.Fprintf(&b, "Not evaluated (server stats unavailable).\n\n")
	} else {
		status := "PASS"
		if !r.Budget.Pass {
			status = "FAIL"
		}
		fmt.Fprintf(&b, "**Result: %s**\n\n", status)
		fmt.Fprintf(&b, "| Resource | Measured (avg/peak) | Limit |\n| --- | --- | --- |\n")
		fmt.Fprintf(&b, "| CPU | %.3f / %.3f cores | %.2f vCPU |\n", r.Budget.CPUCoresAvg, r.Budget.CPUCoresPeak, r.Budget.MaxCPUCores)
		fmt.Fprintf(&b, "| Memory | peak %.1f MB | %.0f MB |\n", r.Budget.MemoryPeakMB, r.Budget.MaxMemoryMB)
		fmt.Fprintf(&b, "| Egress bandwidth | %.3f / %.3f Mbps | %.1f Mbps |\n", r.Budget.EgressMbpsAvg, r.Budget.EgressMbpsPeak, r.Budget.MaxEgressMbps)
		for _, f := range r.Budget.Failures {
			fmt.Fprintf(&b, "- FAIL: %s\n", f)
		}
		fmt.Fprintf(&b, "\n")
	}

	fmt.Fprintf(&b, "## Stability assertion (memory growth)\n\n")
	if !r.Stability.Evaluated {
		fmt.Fprintf(&b, "Not evaluated (server stats unavailable).\n\n")
	} else {
		status := "PASS"
		if !r.Stability.Pass {
			status = "FAIL"
		}
		fmt.Fprintf(&b, "**Result: %s** — growth %.2f MB / %.2f%% (first-vs-last baseline), limit %.1f MB\n", status, r.Stability.MemoryGrowthMB, r.Stability.MemoryGrowthPct, r.Stability.MemoryGrowthLimitMB)
		if r.Stability.Failure != "" {
			fmt.Fprintf(&b, "- FAIL: %s\n", r.Stability.Failure)
		}
		fmt.Fprintf(&b, "\n")
	}
	return b.String()
}
