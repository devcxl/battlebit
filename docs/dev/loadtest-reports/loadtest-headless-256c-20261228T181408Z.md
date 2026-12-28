# Load Test Report

- Mode: `headless`
- Transport: `ws`
- Target URL: `ws://127.0.0.1:18081/ws`
- Requested room: `room-1`
- Auth: `jwt-key`
- Room preset: `conquest-256`
- Clients: target 256, peak connected 256
- Input rate: 20 Hz/client, ramp: 10.00s
- Started: 2026-12-28T18:14:10Z
- Duration: 120.06s

## Client-side metrics

| Metric | Value |
| --- | --- |
| Assigned rooms | room-1 |
| Inputs sent | 588658 |
| Snapshots received (keyframe/delta) | 585759 (29415/556344) |
| Decode errors | 0 |
| Missed snapshots (approx, tick gaps) | 0 (0.000%) |
| Input→authority latency avg/p95/p99/max (ms) | 51.54 / 77.95 / 85.25 / 127.94 |
| Snapshot interval avg/p95/p99/max (ms) | 50.26 / 65.52 / 71.38 / 118.51 |
| Reconnects | 0 (0.000 per client) |
| Connect errors / disconnects / errors | 0 / 0 / 0 |
| Bandwidth up/down (Mbps) | 0.901 / 114.212 |
| Bytes sent/received (per sec) | 13521740 / 1714075401 (112622 / 14276480 B/s) |

## Server-side metrics

| Metric | Value |
| --- | --- |
| Samples | 121 (errors 0) |
| Tick p95/p99/max (last sample, ms) | 25.951 / 28.368 / 49.311 |
| Tick p95/p99 (max over samples, ms) | 27.866 / 30.734 |
| CPU avg/peak cores (avg/peak %) | 2.700 / 3.349 (270.0% / 334.9%) |
| Memory avg/peak/first/last (MB) | 99.6 / 106.3 / 86.8 / 100.6 |
| Memory growth vs baseline (MB / %) | 0.00 / 0.00% |
| Server tx avg/peak, rx avg/peak (Mbps) | 114.214 / 158.345, 0.901 / 0.974 |
| Room dispatch egress avg (Mbps) | 114.224 |
| AOI snapshot avg / max (bytes) | 1526 / 3723 |
| Goroutines last/max | 13 / 1037 |
| Active sessions last | 0 |

## Budget assertion (per-room target)

**Result: FAIL**

| Resource | Measured (avg/peak) | Limit |
| --- | --- | --- |
| CPU | 2.700 / 3.349 cores | 1.00 vCPU |
| Memory | peak 106.3 MB | 256 MB |
| Egress bandwidth | 114.214 / 158.345 Mbps | 40.0 Mbps |
- FAIL: cpu avg 2.700 cores > 1.000
- FAIL: egress avg 114.21 Mbps > 40.00 Mbps

## Stability assertion (memory growth)

**Result: PASS** — growth 0.00 MB / 0.00% (first-vs-last baseline), limit 64.0 MB

