package game

import (
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// TickStats summarizes tick duration samples (milliseconds).
type TickStats struct {
	Count uint64  `json:"count"`
	AvgMs float64 `json:"avgMs"`
	MinMs float64 `json:"minMs"`
	P50Ms float64 `json:"p50Ms"`
	P95Ms float64 `json:"p95Ms"`
	P99Ms float64 `json:"p99Ms"`
	MaxMs float64 `json:"maxMs"`
}

// RuntimeStats reports Go runtime and process-level resource usage.
type RuntimeStats struct {
	Goroutines      int     `json:"goroutines"`
	CPUSeconds      float64 `json:"cpuSeconds"`
	HeapAllocBytes  uint64  `json:"heapAllocBytes"`
	HeapInuseBytes  uint64  `json:"heapInuseBytes"`
	HeapSysBytes    uint64  `json:"heapSysBytes"`
	StackInuseBytes uint64  `json:"stackInuseBytes"`
	SysBytes        uint64  `json:"sysBytes"`
	RSSBytes        uint64  `json:"rssBytes"`
	MemoryBytes     uint64  `json:"memoryBytes"`
	NumGC           uint32  `json:"numGC"`
	NumGoroutine    int     `json:"numGoroutine"`
}

// RoomStats is the detailed per-room stats returned by /internal/stats.
type RoomStats struct {
	ID               string    `json:"id"`
	Name             string    `json:"name"`
	Map              string    `json:"map"`
	Mode             string    `json:"mode"`
	Players          int       `json:"players"`
	Bots             int       `json:"bots"`
	MaxPlayers       int       `json:"maxPlayers"`
	Status           string    `json:"status"`
	Queue            int       `json:"queue"`
	Inputs           uint64    `json:"inputs"`
	Rejected         uint64    `json:"rejected"`
	Tick             uint32    `json:"tick"`
	TickMs           TickStats `json:"tickMs"`
	TxBytes          uint64    `json:"txBytes"`
	TxMessages       uint64    `json:"txMessages"`
	OutboundFrames   uint64    `json:"outboundFrames"`
	OutboundBytes    uint64    `json:"outboundBytes"`
	SnapshotFrames   uint64    `json:"snapshotFrames"`
	SnapshotBytes    uint64    `json:"snapshotBytes"`
	SnapshotAvgBytes float64   `json:"snapshotAvgBytes"`
	SnapshotMaxBytes uint32    `json:"snapshotMaxBytes"`
	AuthorityFrames  uint64    `json:"authorityFrames"`
}

// ServerStats is the point-in-time snapshot served by GET /internal/stats.
type ServerStats struct {
	Timestamp        time.Time    `json:"timestamp"`
	UptimeSeconds    float64      `json:"uptimeSeconds"`
	ActiveSessions   int          `json:"activeSessions"`
	TotalAccepted    uint64       `json:"totalAccepted"`
	TotalRejected    uint64       `json:"totalRejected"`
	RoomCount        int          `json:"roomCount"`
	TotalPlayers     int          `json:"totalPlayers"`
	TotalBots        int          `json:"totalBots"`
	Rooms            []RoomStats  `json:"rooms"`
	TickP95Ms        float64      `json:"tickP95Ms"`
	TickP99Ms        float64      `json:"tickP99Ms"`
	TickMaxMs        float64      `json:"tickMaxMs"`
	TxBytes          uint64       `json:"txBytes"`
	RxBytes          uint64       `json:"rxBytes"`
	TxMessages       uint64       `json:"txMessages"`
	RxMessages       uint64       `json:"rxMessages"`
	TxBytesPerSec    float64      `json:"txBytesPerSec"`
	RxBytesPerSec    float64      `json:"rxBytesPerSec"`
	TxMessagesPerSec float64      `json:"txMessagesPerSec"`
	RxMessagesPerSec float64      `json:"rxMessagesPerSec"`
	SnapshotFrames   uint64       `json:"snapshotFrames"`
	SnapshotBytes    uint64       `json:"snapshotBytes"`
	SnapshotAvgBytes float64      `json:"snapshotAvgBytes"`
	SnapshotMaxBytes uint32       `json:"snapshotMaxBytes"`
	Runtime          RuntimeStats `json:"runtime"`
}

// CollectStats builds a full stats snapshot including runtime metrics and
// network rates since the previous call.
func (s *Server) CollectStats() ServerStats {
	now := time.Now()
	stats := ServerStats{
		Timestamp:      now,
		ActiveSessions: s.ActiveSessions(),
		TotalAccepted:  s.totalAccepted.Load(),
		TotalRejected:  s.totalRejected.Load(),
		TxBytes:        s.txBytes.Load(),
		RxBytes:        s.rxBytes.Load(),
		TxMessages:     s.txMessages.Load(),
		RxMessages:     s.rxMessages.Load(),
		Runtime:        collectRuntimeStats(),
	}
	s.mu.Lock()
	stats.UptimeSeconds = now.Sub(s.createdAt).Seconds()
	s.mu.Unlock()

	rooms := s.pool.detailedRooms()
	stats.Rooms = rooms
	stats.RoomCount = len(rooms)
	for _, r := range rooms {
		stats.TotalPlayers += r.Players
		stats.TotalBots += r.Bots
		if r.TickMs.P95Ms > stats.TickP95Ms {
			stats.TickP95Ms = r.TickMs.P95Ms
		}
		if r.TickMs.P99Ms > stats.TickP99Ms {
			stats.TickP99Ms = r.TickMs.P99Ms
		}
		if r.TickMs.MaxMs > stats.TickMaxMs {
			stats.TickMaxMs = r.TickMs.MaxMs
		}
		stats.SnapshotFrames += r.SnapshotFrames
		stats.SnapshotBytes += r.SnapshotBytes
		if r.SnapshotMaxBytes > stats.SnapshotMaxBytes {
			stats.SnapshotMaxBytes = r.SnapshotMaxBytes
		}
	}
	if stats.SnapshotFrames > 0 {
		stats.SnapshotAvgBytes = float64(stats.SnapshotBytes) / float64(stats.SnapshotFrames)
	}

	s.rateMu.Lock()
	if !s.lastStatsAt.IsZero() {
		dt := now.Sub(s.lastStatsAt).Seconds()
		if dt > 1e-6 {
			stats.TxBytesPerSec = float64(stats.TxBytes-s.lastTxBytes) / dt
			stats.RxBytesPerSec = float64(stats.RxBytes-s.lastRxBytes) / dt
			stats.TxMessagesPerSec = float64(stats.TxMessages-s.lastTxMessages) / dt
			stats.RxMessagesPerSec = float64(stats.RxMessages-s.lastRxMessages) / dt
		}
	}
	s.lastStatsAt = now
	s.lastTxBytes = stats.TxBytes
	s.lastRxBytes = stats.RxBytes
	s.lastTxMessages = stats.TxMessages
	s.lastRxMessages = stats.RxMessages
	s.rateMu.Unlock()
	return stats
}

func collectRuntimeStats() RuntimeStats {
	var ms runtime.MemStats
	runtime.ReadMemStats(&ms)
	rt := RuntimeStats{
		Goroutines:      runtime.NumGoroutine(),
		NumGoroutine:    runtime.NumGoroutine(),
		HeapAllocBytes:  ms.HeapAlloc,
		HeapInuseBytes:  ms.HeapInuse,
		HeapSysBytes:    ms.HeapSys,
		StackInuseBytes: ms.StackInuse,
		SysBytes:        ms.Sys,
		NumGC:           ms.NumGC,
	}
	if cpu, ok := processCPUSeconds(); ok {
		rt.CPUSeconds = cpu
	}
	if rss, ok := processRSS(); ok {
		rt.RSSBytes = rss
		rt.MemoryBytes = rss
	} else {
		rt.MemoryBytes = ms.Sys
	}
	return rt
}

var pageSize = os.Getpagesize()

func processCPUSeconds() (float64, bool) {
	var ru syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &ru); err != nil {
		return 0, false
	}
	user := float64(ru.Utime.Sec) + float64(ru.Utime.Usec)/1e6
	sys := float64(ru.Stime.Sec) + float64(ru.Stime.Usec)/1e6
	return user + sys, true
}

func processRSS() (uint64, bool) {
	data, err := os.ReadFile("/proc/self/statm")
	if err != nil {
		return 0, false
	}
	fields := strings.Fields(string(data))
	if len(fields) < 2 {
		return 0, false
	}
	pages, err := strconv.ParseUint(fields[1], 10, 64)
	if err != nil {
		return 0, false
	}
	return pages * uint64(pageSize), true
}
