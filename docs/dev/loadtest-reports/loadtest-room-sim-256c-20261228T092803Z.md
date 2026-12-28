# Load Test Report

- Mode: `room-sim`
- Auth: `none`
- Sim bots (in-room, no network): 256
- Started: 2026-12-28T09:28:04Z
- Duration: 30.01s

## Server-side metrics

| Metric | Value |
| --- | --- |
| Samples | 32 (errors 0) |
| Tick p95/p99/max (last sample, ms) | 55.633 / 66.865 / 112.832 |
| Tick p95/p99 (max over samples, ms) | 59.140 / 66.865 |
| CPU avg/peak cores (avg/peak %) | 0.825 / 0.896 (82.5% / 89.6%) |
| Memory avg/peak/first/last (MB) | 108.8 / 114.4 / 23.5 / 114.4 |
| Memory growth vs baseline (MB / %) | 4.43 / 4.03% |
| Server tx avg/peak, rx avg/peak (Mbps) | 0.000 / 0.000, 0.000 / 0.000 |
| Room dispatch egress avg (Mbps) | 0.000 |
| AOI snapshot avg / max (bytes) | 3723 / 3723 |
| Goroutines last/max | 5 / 6 |
| Active sessions last | 0 |

## Budget assertion (per-room target)

**Result: PASS**

| Resource | Measured (avg/peak) | Limit |
| --- | --- | --- |
| CPU | 0.825 / 0.896 cores | 1.00 vCPU |
| Memory | peak 114.4 MB | 256 MB |
| Egress bandwidth | 0.000 / 0.000 Mbps | 40.0 Mbps |

## Stability assertion (memory growth)

**Result: PASS** — growth 4.43 MB / 4.03% (first-vs-last baseline), limit 64.0 MB

