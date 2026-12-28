#!/usr/bin/env bash
# BattleBit load test runner: 32-client CI smoke, 256-client 30m, 24h soak,
# and in-room no-network simulation mode all use server/cmd/loadtest.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
ORIGINAL_ARGS=("$@")

PROFILE=""
MODE="headless"
CLIENTS=32
DURATION="30s"
TRANSPORT="ws"
ROOM="room-1"
RAMP="0s"
INPUT_HZ=20
OUT_DIR="reports/loadtest"
TARGET=""
STATS_URL=""
SERVICE_TOKEN="${SERVICE_TOKEN:-battlebit-dev-service-token}"
SIM_BOTS=0
CLIENT_OFFSET=0
ASSERTS=1
MAX_CPU_CORES="1.0"
MAX_MEMORY_MB="256"
MAX_EGRESS_MBPS="40"
MAX_MEMORY_GROWTH_MB="64"
SAMPLE_INTERVAL="1s"
PRESET=""
AUTO_RESPAWN=1
EXTRA=()

usage() {
  cat <<'USAGE'
Usage: scripts/loadtest.sh [options] [-- extra cmd/loadtest flags]

Options:
  --profile smoke|30m|24h|sim   presets (default: explicit values; smoke=32c/5s, 30m=256c/30m, 24h=256c/24h, sim=256 bots room-sim)
  --preset debug-400m|conquest-256  official room preset/map (default: conquest-256 when clients > 32 or 30m/24h/sim, else debug-400m)
  --no-auto-respawn              headless clients do not auto-request respawns after death
  --mode headless|room-sim      default headless (sim starts an in-process game server with in-room bots)
  --clients N                   concurrent headless clients (default 32)
  --duration D                  e.g. 5s, 30m, 24h (default 30s)
  --transport ws|wt             headless transport (default ws)
  --room ID                     room id to pin clients to (default room-1)
  --ramp D                      spread joins over D (default 0s)
  --input-hz N                  per-client input rate (default 20)
  --client-offset N             virtual client index offset for multi-machine runs (default 0)
  --sim-bots N                  bots for room-sim (default same as --clients)
  --target URL                  use an already running gateway (requires --stats-url for budget checks)
  --stats-url URL               game /internal/stats URL for external targets
  --service-token TOKEN         service token (default env or dev token)
  --out DIR                     report output directory (default reports/loadtest)
  --sample-interval D           server stats sampling interval (default 1s)
  --max-cpu-cores N             per-room CPU budget (default 1.0)
  --max-memory-mb N             per-room memory budget (default 256)
  --max-egress-mbps N           per-room egress budget (default 40)
  --max-memory-growth-mb N      soak memory growth threshold (default 64; 0 disables)
  --no-assert                   do not fail on budget/stability violations
  -h, --help                    show this help

Local headless runs launch a temporary game process with a fresh Ed25519 keypair
and a single official room sized for --clients. Reports are written as JSON and
Markdown to --out.
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE="$2"; shift 2 ;;
    --preset) PRESET="$2"; shift 2 ;;
    --no-auto-respawn) AUTO_RESPAWN=0; shift ;;
    --mode) MODE="$2"; shift 2 ;;
    --clients) CLIENTS="$2"; shift 2 ;;
    --duration) DURATION="$2"; shift 2 ;;
    --transport) TRANSPORT="$2"; shift 2 ;;
    --room) ROOM="$2"; shift 2 ;;
    --ramp) RAMP="$2"; shift 2 ;;
    --input-hz) INPUT_HZ="$2"; shift 2 ;;
    --client-offset) CLIENT_OFFSET="$2"; shift 2 ;;
    --sim-bots) SIM_BOTS="$2"; shift 2 ;;
    --target) TARGET="$2"; shift 2 ;;
    --stats-url) STATS_URL="$2"; shift 2 ;;
    --service-token) SERVICE_TOKEN="$2"; shift 2 ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --sample-interval) SAMPLE_INTERVAL="$2"; shift 2 ;;
    --max-cpu-cores) MAX_CPU_CORES="$2"; shift 2 ;;
    --max-memory-mb) MAX_MEMORY_MB="$2"; shift 2 ;;
    --max-egress-mbps) MAX_EGRESS_MBPS="$2"; shift 2 ;;
    --max-memory-growth-mb) MAX_MEMORY_GROWTH_MB="$2"; shift 2 ;;
    --no-assert) ASSERTS=0; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; EXTRA+=("$@"); break ;;
    *) echo "unknown option: $1 (use --help)" >&2; exit 2 ;;
  esac
done

case "$PROFILE" in
  "") ;;
  smoke) CLIENTS=32; DURATION=5s; RAMP=1s ;;
  30m) CLIENTS=256; DURATION=30m; RAMP=10s; SAMPLE_INTERVAL=2s ;;
  24h) CLIENTS=256; DURATION=24h; RAMP=30s; SAMPLE_INTERVAL=10s; MAX_MEMORY_GROWTH_MB=128 ;;
  sim) MODE=room-sim; CLIENTS=256; SIM_BOTS=256; DURATION=30s ;;
  *) echo "unknown profile: $PROFILE" >&2; exit 2 ;;
esac

if [[ "$MODE" == "room-sim" && "$SIM_BOTS" == "0" ]]; then
  SIM_BOTS="$CLIENTS"
fi

if [[ -z "$PRESET" ]]; then
  if [[ "$PROFILE" == "30m" || "$PROFILE" == "24h" || "$PROFILE" == "sim" || "$MODE" == "room-sim" || "$CLIENTS" -gt 32 ]]; then
    PRESET="conquest-256"
  else
    PRESET="debug-400m"
  fi
fi
if [[ "$PRESET" != "debug-400m" && "$PRESET" != "conquest-256" ]]; then
  echo "unknown preset: $PRESET (use debug-400m or conquest-256)" >&2
  exit 2
fi
if [[ "$PRESET" == "debug-400m" && "$CLIENTS" -gt 32 ]]; then
  echo "preset debug-400m (training-400m) supports at most 32 clients; use --preset conquest-256 for 256-player runs" >&2
  exit 2
fi

mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REPORT_JSON="$OUT_DIR/loadtest-${MODE}-${CLIENTS}c-${STAMP}.json"
REPORT_MD="$OUT_DIR/loadtest-${MODE}-${CLIENTS}c-${STAMP}.md"
META_FILE="$OUT_DIR/loadtest-${MODE}-${CLIENTS}c-${STAMP}.meta.txt"
{
  echo "started_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "mode=$MODE transport=$TRANSPORT clients=$CLIENTS duration=$DURATION ramp=$RAMP input_hz=$INPUT_HZ preset=$PRESET room=$ROOM"
  echo "profile=${PROFILE:-custom} sim_bots=$SIM_BOTS client_offset=$CLIENT_OFFSET sample_interval=$SAMPLE_INTERVAL asserts=$ASSERTS"
  echo "repo_commit=$(git rev-parse HEAD 2>/dev/null || echo unknown)"
  echo "host_kernel=$(uname -srmo 2>/dev/null || uname -a)"
  echo "host_cpus=$(nproc 2>/dev/null || echo unknown)"
  echo "host_mem_mb=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo 2>/dev/null || echo unknown)"
  echo "budget max_cpu_cores=$MAX_CPU_CORES max_memory_mb=$MAX_MEMORY_MB max_egress_mbps=$MAX_EGRESS_MBPS max_memory_growth_mb=$MAX_MEMORY_GROWTH_MB"
  printf 'command=scripts/loadtest.sh'
  for a in "${ORIGINAL_ARGS[@]}"; do printf ' %q' "$a"; done
  printf '\n'
} > "$META_FILE"
COMMON_FLAGS=(
  -duration "$DURATION"
  -report-json "$REPORT_JSON"
  -report-md "$REPORT_MD"
  -max-cpu-cores "$MAX_CPU_CORES"
  -max-memory-mb "$MAX_MEMORY_MB"
  -max-egress-mbps "$MAX_EGRESS_MBPS"
  -max-memory-growth-mb "$MAX_MEMORY_GROWTH_MB"
  -sample-interval "$SAMPLE_INTERVAL"
  -preset "$PRESET"
)
if [[ "$ASSERTS" == "1" ]]; then
  COMMON_FLAGS+=(-assert-budget -assert-stability)
fi

TMP="$(mktemp -d "${TMPDIR:-/tmp}/battlebit-loadtest.XXXXXX")"
GAME_PID=""
cleanup() {
  if [[ -n "$GAME_PID" ]] && kill -0 "$GAME_PID" 2>/dev/null; then
    kill "$GAME_PID" 2>/dev/null || true
    wait "$GAME_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP"
}
trap cleanup EXIT INT TERM

echo "building loadtest/game binaries..." >&2
(cd server && go build -o "$TMP/loadtest" ./cmd/loadtest && go build -o "$TMP/game" ./cmd/game)

if [[ "$MODE" == "room-sim" ]]; then
  echo "running room-sim bots=$SIM_BOTS duration=$DURATION" >&2
  set +e
  "$TMP/loadtest" -mode room-sim -sim-bots "$SIM_BOTS" -preset "$PRESET" "${COMMON_FLAGS[@]}" "${EXTRA[@]}"
  RC=$?
  set -e
  { echo "ended_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"; echo "exit_code=$RC"; } >> "$META_FILE"
  echo "reports: $REPORT_JSON $REPORT_MD (meta: $META_FILE)" >&2
  exit "$RC"
fi

if [[ -z "$TARGET" ]]; then
  GAME_HTTP_PORT="${GAME_HTTP_PORT:-18081}"
  GAME_WT_PORT="${GAME_WT_PORT:-14433}"
  echo "generating ephemeral Ed25519 JWT keypair..." >&2
  "$TMP/loadtest" -mode keygen > "$TMP/keys.env"
  JWT_PRIVATE_KEY="$(sed -n 's/^JWT_PRIVATE_KEY=//p' "$TMP/keys.env")"
  JWT_PUBLIC_KEY="$(sed -n 's/^JWT_PUBLIC_KEY=//p' "$TMP/keys.env")"
  export JWT_PRIVATE_KEY JWT_PUBLIC_KEY
  MAX_SESSIONS="$CLIENTS"
  if [[ "$PRESET" == "conquest-256" ]]; then
    ROOM_MAX_PLAYERS=256
  else
    ROOM_MAX_PLAYERS="$CLIENTS"
  fi
  echo "starting local game gateway on :$GAME_HTTP_PORT (ws) / :$GAME_WT_PORT (wt) preset=$PRESET map=$PRESET max_players=$ROOM_MAX_PLAYERS... " >&2
  (
    cd server
    PORT="$GAME_HTTP_PORT" \
    JWT_PUBLIC_KEY="$JWT_PUBLIC_KEY" \
    JWT_ISSUER="${JWT_ISSUER:-battlebit-api}" \
    WT_ADDR="127.0.0.1:${GAME_WT_PORT}" \
    SERVICE_TOKEN="$SERVICE_TOKEN" \
    GAME_ROOM_PREFIX="room" \
    GAME_ROOM_PRESET="$PRESET" \
    GAME_ROOM_INITIAL_ROOMS=1 \
    GAME_ROOM_MAX_ROOMS=1 \
    GAME_ROOM_FULL_POLICY="queue" \
    GAME_ROOM_MAX_PLAYERS="$ROOM_MAX_PLAYERS" \
    GAME_ROOM_EMPTY_RECLAIM_DELAY="30s" \
    GAME_MAX_SESSIONS="$MAX_SESSIONS" \
    GAME_SIM_BOTS="${GAME_SIM_BOTS:-0}" \
    GAME_SIM_SEED="${GAME_SIM_SEED:-1}" \
    GAME_HANDSHAKE_TIMEOUT="5s" \
    GAME_HEARTBEAT_INTERVAL="5s" \
    GAME_IDLE_TIMEOUT="30s" \
    exec "$TMP/game"
  ) > "$OUT_DIR/game-$STAMP.log" 2>&1 &
  GAME_PID=$!

  ready=0
  for _ in $(seq 1 100); do
    if curl -fsS "http://127.0.0.1:${GAME_HTTP_PORT}/healthz" >/dev/null 2>&1; then
      ready=1
      break
    fi
    if ! kill -0 "$GAME_PID" 2>/dev/null; then
      echo "game process exited early; see $OUT_DIR/game-$STAMP.log" >&2
      cat "$OUT_DIR/game-$STAMP.log" >&2 || true
      exit 1
    fi
    sleep 0.1
  done
  if [[ "$ready" != "1" ]]; then
    echo "game health check timed out; see $OUT_DIR/game-$STAMP.log" >&2
    exit 1
  fi
  if [[ "$TRANSPORT" == "ws" ]]; then
    TARGET="ws://127.0.0.1:${GAME_HTTP_PORT}/ws"
  else
    TARGET="https://127.0.0.1:${GAME_WT_PORT}/webtransport"
  fi
  STATS_URL="http://127.0.0.1:${GAME_HTTP_PORT}/internal/stats"
fi

echo "running headless loadtest: clients=$CLIENTS transport=$TRANSPORT url=$TARGET room=$ROOM preset=$PRESET duration=$DURATION ramp=$RAMP input_hz=$INPUT_HZ" >&2
HEADLESS_EXTRA=()
if [[ "$AUTO_RESPAWN" == "1" ]]; then
  HEADLESS_EXTRA+=(-auto-respawn)
fi
if [[ "$PRESET" == "conquest-256" ]]; then
  HEADLESS_EXTRA+=(-map saltline-2km -steer-objectives)
fi
set +e
"$TMP/loadtest" \
  -mode headless \
  -transport "$TRANSPORT" \
  -url "$TARGET" \
  -clients "$CLIENTS" \
  -client-offset "$CLIENT_OFFSET" \
  -room "$ROOM" \
  -ramp "$RAMP" \
  -input-hz "$INPUT_HZ" \
  -insecure \
  -jwt-private-key "${JWT_PRIVATE_KEY:-}" \
  -stats-url "$STATS_URL" \
  -service-token "$SERVICE_TOKEN" \
  "${COMMON_FLAGS[@]}" \
  "${HEADLESS_EXTRA[@]}" \
  "${EXTRA[@]}"
RC=$?
set -e
{
  echo "ended_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "exit_code=$RC"
} >> "$META_FILE"
echo "reports: $REPORT_JSON $REPORT_MD (meta: $META_FILE)" >&2
exit "$RC"
