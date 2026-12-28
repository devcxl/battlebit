# Load Test Report

- Mode: `headless`
- Transport: `ws`
- Target URL: `ws://127.0.0.1:18081/ws`
- Requested room: `room-1`
- Auth: `jwt-key`
- Clients: target 256, peak connected 256
- Input rate: 20 Hz/client, ramp: 5.00s
- Started: 2026-12-28T09:27:32Z
- Duration: 30.09s

## Client-side metrics

| Metric | Value |
| --- | --- |
| Assigned rooms | room-1 |
| Inputs sent | 140650 |
| Snapshots received (keyframe/delta) | 97792 (5015/92777) |
| Decode errors | 0 |
| Missed snapshots (approx, tick gaps) | 0 (0.000%) |
| Input→authority latency avg/p95/p99/max (ms) | 69.80 / 101.48 / 115.53 / 145.29 |
| Snapshot interval avg/p95/p99/max (ms) | 71.96 / 95.31 / 111.63 / 120.18 |
| Reconnects | 0 (0.000 per client) |
| Connect errors / disconnects / errors | 0 / 0 / 0 |
| Bandwidth up/down (Mbps) | 0.792 / 66.360 |
| Bytes sent/received (per sec) | 2977802 / 249634819 (98948 / 8294976 B/s) |

## Server-side metrics

| Metric | Value |
| --- | --- |
| Samples | 31 (errors 0) |
| Tick p95/p99/max (last sample, ms) | 58.467 / 70.526 / 95.664 |
| Tick p95/p99 (max over samples, ms) | 58.954 / 70.976 |
| CPU avg/peak cores (avg/peak %) | 1.544 / 1.761 (154.4% / 176.1%) |
| Memory avg/peak/first/last (MB) | 52.7 / 58.6 / 24.5 / 57.0 |
| Memory growth vs baseline (MB / %) | 16.27 / 39.93% |
| Server tx avg/peak, rx avg/peak (Mbps) | 66.364 / 82.713, 0.792 / 0.893 |
| Room dispatch egress avg (Mbps) | 66.313 |
| AOI snapshot avg / max (bytes) | 2515 / 3723 |
| Goroutines last/max | 13 / 525 |
| Active sessions last | 0 |

## Budget assertion (per-room target)

**Result: FAIL**

| Resource | Measured (avg/peak) | Limit |
| --- | --- | --- |
| CPU | 1.544 / 1.761 cores | 1.00 vCPU |
| Memory | peak 58.6 MB | 256 MB |
| Egress bandwidth | 66.364 / 82.713 Mbps | 40.0 Mbps |
- FAIL: cpu avg 1.544 cores > 1.000
- FAIL: egress avg 66.36 Mbps > 40.00 Mbps

## Stability assertion (memory growth)

**Result: PASS** — growth 16.27 MB / 39.93% (first-vs-last baseline), limit 64.0 MB

