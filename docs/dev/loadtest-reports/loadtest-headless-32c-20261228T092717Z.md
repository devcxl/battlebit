# Load Test Report

- Mode: `headless`
- Transport: `ws`
- Target URL: `ws://127.0.0.1:18081/ws`
- Requested room: `room-1`
- Auth: `jwt-key`
- Clients: target 32, peak connected 32
- Input rate: 20 Hz/client, ramp: 1.00s
- Started: 2026-12-28T09:27:19Z
- Duration: 5.03s

## Client-side metrics

| Metric | Value |
| --- | --- |
| Assigned rooms | room-1 |
| Inputs sent | 2862 |
| Snapshots received (keyframe/delta) | 2862 (158/2704) |
| Decode errors | 0 |
| Missed snapshots (approx, tick gaps) | 0 (0.000%) |
| Input→authority latency avg/p95/p99/max (ms) | 27.59 / 50.75 / 52.49 / 55.28 |
| Snapshot interval avg/p95/p99/max (ms) | 50.02 / 51.86 / 52.32 / 53.27 |
| Reconnects | 0 (0.000 per client) |
| Connect errors / disconnects / errors | 0 / 0 / 0 |
| Bandwidth up/down (Mbps) | 0.105 / 1.595 |
| Bytes sent/received (per sec) | 65826 / 1001967 (13097 / 199361 B/s) |

## Server-side metrics

| Metric | Value |
| --- | --- |
| Samples | 6 (errors 0) |
| Tick p95/p99/max (last sample, ms) | 4.555 / 5.330 / 6.023 |
| Tick p95/p99 (max over samples, ms) | 4.564 / 5.542 |
| CPU avg/peak cores (avg/peak %) | 0.293 / 0.320 (29.3% / 32.0%) |
| Memory avg/peak/first/last (MB) | 28.3 / 29.5 / 24.5 / 29.2 |
| Memory growth vs baseline (MB / %) | 0.00 / 0.00% |
| Server tx avg/peak, rx avg/peak (Mbps) | 1.596 / 1.899, 0.105 / 0.118 |
| Room dispatch egress avg (Mbps) | 1.591 |
| AOI snapshot avg / max (bytes) | 314 / 475 |
| Goroutines last/max | 13 / 77 |
| Active sessions last | 0 |

## Budget assertion (per-room target)

**Result: PASS**

| Resource | Measured (avg/peak) | Limit |
| --- | --- | --- |
| CPU | 0.293 / 0.320 cores | 1.00 vCPU |
| Memory | peak 29.5 MB | 256 MB |
| Egress bandwidth | 1.596 / 1.899 Mbps | 40.0 Mbps |

## Stability assertion (memory growth)

**Result: PASS** — growth 0.00 MB / 0.00% (first-vs-last baseline), limit 64.0 MB

