# Load Test Report

- Mode: `headless`
- Transport: `ws`
- Target URL: `ws://127.0.0.1:18081/ws`
- Requested room: `room-1`
- Auth: `jwt-key`
- Room preset: `debug-400m`
- Clients: target 32, peak connected 32
- Input rate: 20 Hz/client, ramp: 1.00s
- Started: 2026-12-28T18:17:45Z
- Duration: 5.03s

## Client-side metrics

| Metric | Value |
| --- | --- |
| Assigned rooms | room-1 |
| Inputs sent | 2863 |
| Snapshots received (keyframe/delta) | 2862 (158/2704) |
| Decode errors | 0 |
| Missed snapshots (approx, tick gaps) | 0 (0.000%) |
| Input→authority latency avg/p95/p99/max (ms) | 26.17 / 48.79 / 51.83 / 53.71 |
| Snapshot interval avg/p95/p99/max (ms) | 50.01 / 51.99 / 52.48 / 53.45 |
| Reconnects | 0 (0.000 per client) |
| Connect errors / disconnects / errors | 0 / 0 / 0 |
| Bandwidth up/down (Mbps) | 0.105 / 4.377 |
| Bytes sent/received (per sec) | 65843 / 2749520 (13101 / 547084 B/s) |

## Server-side metrics

| Metric | Value |
| --- | --- |
| Samples | 6 (errors 0) |
| Tick p95/p99/max (last sample, ms) | 2.208 / 2.823 / 20.731 |
| Tick p95/p99 (max over samples, ms) | 2.253 / 3.310 |
| CPU avg/peak cores (avg/peak %) | 0.367 / 0.417 (36.7% / 41.7%) |
| Memory avg/peak/first/last (MB) | 34.9 / 37.6 / 28.7 / 37.3 |
| Memory growth vs baseline (MB / %) | 3.04 / 8.89% |
| Server tx avg/peak, rx avg/peak (Mbps) | 4.378 / 5.099, 0.105 / 0.118 |
| Room dispatch egress avg (Mbps) | 4.426 |
| AOI snapshot avg / max (bytes) | 314 / 475 |
| Goroutines last/max | 13 / 141 |
| Active sessions last | 0 |

## Budget assertion (per-room target)

**Result: PASS**

| Resource | Measured (avg/peak) | Limit |
| --- | --- | --- |
| CPU | 0.367 / 0.417 cores | 1.00 vCPU |
| Memory | peak 37.6 MB | 256 MB |
| Egress bandwidth | 4.378 / 5.099 Mbps | 40.0 Mbps |

## Stability assertion (memory growth)

**Result: PASS** — growth 3.04 MB / 8.89% (first-vs-last baseline), limit 64.0 MB

