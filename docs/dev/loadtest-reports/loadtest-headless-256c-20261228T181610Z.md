# Load Test Report

- Mode: `headless`
- Transport: `wt`
- Target URL: `https://127.0.0.1:14433/webtransport`
- Requested room: `room-1`
- Auth: `jwt-key`
- Room preset: `conquest-256`
- Clients: target 256, peak connected 256
- Input rate: 20 Hz/client, ramp: 5.00s
- Started: 2026-12-28T18:16:13Z
- Duration: 30.06s

## Client-side metrics

| Metric | Value |
| --- | --- |
| Assigned rooms | room-1 |
| Inputs sent | 140618 |
| Snapshots received (keyframe/delta) | 139800 (7113/132687) |
| Decode errors | 0 |
| Missed snapshots (approx, tick gaps) | 0 (0.000%) |
| Input→authority latency avg/p95/p99/max (ms) | 58.11 / 85.47 / 96.52 / 198.38 |
| Snapshot interval avg/p95/p99/max (ms) | 50.31 / 69.29 / 76.21 / 101.87 |
| Reconnects | 0 (0.000 per client) |
| Connect errors / disconnects / errors | 0 / 0 / 0 |
| Bandwidth up/down (Mbps) | 1.008 / 119.834 |
| Bytes sent/received (per sec) | 3788376 / 450232107 (126040 / 14979276 B/s) |

## Server-side metrics

| Metric | Value |
| --- | --- |
| Samples | 31 (errors 0) |
| Tick p95/p99/max (last sample, ms) | 29.232 / 31.496 / 35.383 |
| Tick p95/p99 (max over samples, ms) | 29.232 / 31.551 |
| CPU avg/peak cores (avg/peak %) | 3.526 / 4.283 (352.6% / 428.3%) |
| Memory avg/peak/first/last (MB) | 141.8 / 160.3 / 81.9 / 155.5 |
| Memory growth vs baseline (MB / %) | 34.09 / 28.07% |
| Server tx avg/peak, rx avg/peak (Mbps) | 119.927 / 159.157, 0.860 / 0.980 |
| Room dispatch egress avg (Mbps) | 119.983 |
| AOI snapshot avg / max (bytes) | 1662 / 3723 |
| Goroutines last/max | 13 / 3853 |
| Active sessions last | 0 |

## Budget assertion (per-room target)

**Result: FAIL**

| Resource | Measured (avg/peak) | Limit |
| --- | --- | --- |
| CPU | 3.526 / 4.283 cores | 1.00 vCPU |
| Memory | peak 160.3 MB | 256 MB |
| Egress bandwidth | 119.927 / 159.157 Mbps | 40.0 Mbps |
- FAIL: cpu avg 3.526 cores > 1.000
- FAIL: egress avg 119.93 Mbps > 40.00 Mbps

## Stability assertion (memory growth)

**Result: PASS** — growth 34.09 MB / 28.07% (first-vs-last baseline), limit 64.0 MB

