#!/usr/bin/env bash
# BattleBit MySQL restore for Docker Compose deployments.
# Verifies checksum/gzip, stops application services (api/game/caddy) during the
# short maintenance window, restores the dump, verifies core tables, then
# restarts previously running services.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
PROJECT="${COMPOSE_PROJECT_NAME:-battlebit}"
BACKUP_FILE=""
USE_LATEST=0
ASSUME_YES=0
STOP_SERVICES=1
COMPOSE_FILES=("$ROOT/docker-compose.yml")

usage() {
  cat <<'USAGE'
Usage: scripts/restore.sh [options] <backup.sql.gz | --latest>
  --env-file PATH       Compose env file (default: <repo>/.env or $ENV_FILE)
  --project NAME        Compose project name (default: battlebit)
  --file PATH           Backup .sql.gz to restore (or positional argument)
  --latest              Use newest backups/battlebit-db-*.sql.gz
  --out DIR             Backup directory when using --latest (default: backups/)
  --compose-file PATH   Additional/replacement compose file (repeatable; default repo docker-compose.yml)
  --yes                 Do not prompt for confirmation
  --no-stop-services    Do not stop api/game/caddy before restoring (riskier)
  -h, --help            Show help
USAGE
}

OUT_DIR="${BACKUP_DIR:-$ROOT/backups}"
CUSTOM_COMPOSE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --file) BACKUP_FILE="$2"; shift 2 ;;
    --latest) USE_LATEST=1; shift ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --compose-file)
      if [[ "$CUSTOM_COMPOSE" == "0" ]]; then COMPOSE_FILES=(); CUSTOM_COMPOSE=1; fi
      COMPOSE_FILES+=("$2"); shift 2 ;;
    --yes|-y) ASSUME_YES=1; shift ;;
    --no-stop-services) STOP_SERVICES=0; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) echo "unknown option: $1" >&2; exit 2 ;;
    *) BACKUP_FILE="$1"; shift ;;
  esac
done

if [[ "$USE_LATEST" == "1" ]]; then
  BACKUP_FILE="$(find "$OUT_DIR" -maxdepth 1 -type f -name 'battlebit-db-*.sql.gz' -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n1 | cut -d' ' -f2-)"
fi
if [[ -z "$BACKUP_FILE" || ! -f "$BACKUP_FILE" ]]; then
  echo "restore: backup file not found (pass --file or --latest)" >&2
  exit 1
fi
if [[ ! -f "$ENV_FILE" ]]; then
  echo "restore: env file not found: $ENV_FILE" >&2
  exit 1
fi

# Integrity checks before touching the database.
if [[ -f "$BACKUP_FILE.sha256" ]]; then
  echo "restore: verifying checksum..." >&2
  (cd "$(dirname "$BACKUP_FILE")" && sha256sum -c "$(basename "$BACKUP_FILE.sha256")")
else
  echo "restore: warning: no .sha256 sidecar found; verifying gzip only" >&2
fi
gzip -t "$BACKUP_FILE"

if [[ "$ASSUME_YES" != "1" ]]; then
  read -r -p "Restore $BACKUP_FILE into compose project '$PROJECT'? This overwrites database tables. [y/N] " answer
  case "$answer" in
    y|Y|yes|YES) ;;
    *) echo "restore: aborted" >&2; exit 1 ;;
  esac
fi

COMPOSE=(docker compose -p "$PROJECT" --env-file "$ENV_FILE")
for f in "${COMPOSE_FILES[@]}"; do COMPOSE+=(-f "$f"); done

# Ensure MySQL is running, then wait until it accepts connections.
"${COMPOSE[@]}" up -d mysql >/dev/null
for _ in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqladmin ping -h 127.0.0.1 -uroot --silent' >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if ! "${COMPOSE[@]}" exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqladmin ping -h 127.0.0.1 -uroot --silent' >/dev/null 2>&1; then
  echo "restore: mysql did not become ready" >&2
  exit 1
fi

STOPPED_SERVICES=()
restart_services() {
  if [[ "${#STOPPED_SERVICES[@]}" -gt 0 ]]; then
    echo "restore: restarting services: ${STOPPED_SERVICES[*]}" >&2
    "${COMPOSE[@]}" start "${STOPPED_SERVICES[@]}" >/dev/null || true
  fi
}
trap restart_services EXIT

if [[ "$STOP_SERVICES" == "1" ]]; then
  running="$("${COMPOSE[@]}" ps --status running --services 2>/dev/null || true)"
  for svc in api game caddy; do
    if printf '%s\n' "$running" | grep -qx "$svc"; then
      STOPPED_SERVICES+=("$svc")
    fi
  done
  if [[ "${#STOPPED_SERVICES[@]}" -gt 0 ]]; then
    echo "restore: stopping services for maintenance window: ${STOPPED_SERVICES[*]}" >&2
    "${COMPOSE[@]}" stop "${STOPPED_SERVICES[@]}" >/dev/null
  fi
fi

echo "restore: importing $BACKUP_FILE ..." >&2
umask 077
gunzip -c "$BACKUP_FILE" | "${COMPOSE[@]}" exec -T mysql sh -c '
  set -eu
  MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot --default-character-set=utf8mb4
'

# Verify schema and core tables exist after restore.
TABLES_LIST="$("${COMPOSE[@]}" exec -T mysql sh -c '
  MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N -B -e "SELECT table_name FROM information_schema.tables WHERE table_schema=\"$MYSQL_DATABASE\" ORDER BY table_name"
' | tr -d '\r')"
for required in t_user t_user_identity t_player_profile t_refresh_token t_match_record t_match_participant; do
  if ! printf '%s\n' "$TABLES_LIST" | grep -qx "$required"; then
    echo "restore: verification failed: missing table $required" >&2
    exit 1
  fi
done
COUNTS="$("${COMPOSE[@]}" exec -T mysql sh -c '
  MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N -B "$MYSQL_DATABASE" -e "
    SELECT CONCAT(\"t_user=\", (SELECT COUNT(*) FROM t_user)),
           CONCAT(\"t_refresh_token=\", (SELECT COUNT(*) FROM t_refresh_token)),
           CONCAT(\"t_match_record=\", (SELECT COUNT(*) FROM t_match_record)),
           CONCAT(\"t_match_participant=\", (SELECT COUNT(*) FROM t_match_participant)),
           CONCAT(\"schema_migrations=\", (SELECT COUNT(*) FROM schema_migrations));"
' | tr -d '\r' | tail -n1)"
echo "restore: ok ($COUNTS)"
