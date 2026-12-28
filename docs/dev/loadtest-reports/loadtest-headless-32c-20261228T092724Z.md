# Load Test Report

- Mode: `headless`
- Transport: `wt`
- Target URL: `https://127.0.0.1:14433/webtransport`
- Requested room: `room-1`
- Auth: `jwt-key`
- Clients: target 32, peak connected 32
- Input rate: 20 Hz/client, ramp: 0.00s
- Started: 2026-12-28T09:27:26Z
- Duration: 5.03s

## Client-side metrics

| Metric | Value |
| --- | --- |
| Assigned rooms | room-1 |
| Inputs sent | 3168 |
| Snapshots received (keyframe/delta) | 3168 (160/3008) |
| Decode errors | 0 |
| Missed snapshots (approx, tick gaps) | 0 (0.000%) |
| Input→authority latency avg/p95/p99/max (ms) | 45.11 / 50.74 / 52.38 / 54.78 |
| Snapshot interval avg/p95/p99/max (ms) | 50.01 / 52.39 / 54.16 / 55.39 |
| Reconnects | 0 (0.000 per client) |
| Connect errors / disconnects / errors | 0 / 0 / 0 |
| Bandwidth up/down (Mbps) | 0.136 / 1.849 |
| Bytes sent/received (per sec) | 85536 / 1161440 (17017 / 231069 B/s) |

## Server-side metrics

| Metric | Value |
| --- | --- |
| Samples | 6 (errors 0) |
| Tick p95/p99/max (last sample, ms) | 2.606 / 3.555 / 4.442 |
| Tick p95/p99 (max over samples, ms) | 2.713 / 3.797 |
| CPU avg/peak cores (avg/peak %) | 0.403 / 0.516 (40.3% / 51.6%) |
| Memory avg/peak/first/last (MB) | 36.5 / 39.8 / 24.5 / 39.8 |
| Memory growth vs baseline (MB / %) | 0.92 / 2.36% |
| Server tx avg/peak, rx avg/peak (Mbps) | 1.851 / 2.038, 0.116 / 0.118 |
| Room dispatch egress avg (Mbps) | 1.846 |
| AOI snapshot avg / max (bytes) | 331 / 475 |
| Goroutines last/max | 13 / 429 |
| Active sessions last | 0 |

## Budget assertion (per-room target)

**Result: PASS**

| Resource | Measured (avg/peak) | Limit |
| --- | --- | --- |
| CPU | 0.403 / 0.516 cores | 1.00 vCPU |
| Memory | peak 39.8 MB | 256 MB |
| Egress bandwidth | 1.851 / 2.038 Mbps | 40.0 Mbps |

## Stability assertion (memory growth)

**Result: PASS** — growth 0.92 MB / 2.36% (first-vs-last baseline), limit 64.0 MB

