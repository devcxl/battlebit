# Load Test Report

- Mode: `room-sim`
- Auth: `none`
- Room preset: `conquest-256`
- Sim bots (in-room, no network): 256
- Started: 2026-12-28T18:17:52Z
- Duration: 60.01s

## Server-side metrics

| Metric | Value |
| --- | --- |
| Samples | 62 (errors 0) |
| Tick p95/p99/max (last sample, ms) | 42.993 / 53.792 / 60.912 |
| Tick p95/p99 (max over samples, ms) | 49.839 / 56.610 |
| CPU avg/peak cores (avg/peak %) | 0.709 / 0.882 (70.9% / 88.2%) |
| Memory avg/peak/first/last (MB) | 116.9 / 118.7 / 79.6 / 117.5 |
| Memory growth vs baseline (MB / %) | 1.66 / 1.43% |
| Server tx avg/peak, rx avg/peak (Mbps) | 0.000 / 0.000, 0.000 / 0.000 |
| Room dispatch egress avg (Mbps) | 0.000 |
| AOI snapshot avg / max (bytes) | 2666 / 3723 |
| Goroutines last/max | 5 / 6 |
| Active sessions last | 0 |

## Budget assertion (per-room target)

**Result: PASS**

| Resource | Measured (avg/peak) | Limit |
| --- | --- | --- |
| CPU | 0.709 / 0.882 cores | 1.00 vCPU |
| Memory | peak 118.7 MB | 256 MB |
| Egress bandwidth | 0.000 / 0.000 Mbps | 40.0 Mbps |

## Stability assertion (memory growth)

**Result: PASS** — growth 1.66 MB / 1.43% (first-vs-last baseline), limit 64.0 MB

