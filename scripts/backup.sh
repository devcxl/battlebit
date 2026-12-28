#!/usr/bin/env bash
# BattleBit MySQL backup for Docker Compose deployments.
# Produces a gzip-compressed mysqldump with checksum + manifest, 0600 permissions,
# and prunes old archives by retention days/count. Secrets (.env, cert keys) are
# intentionally NOT included; back them up separately with encryption.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
PROJECT="${COMPOSE_PROJECT_NAME:-battlebit}"
OUT_DIR="${BACKUP_DIR:-$ROOT/backups}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-14}"
KEEP_COUNT="${BACKUP_KEEP_COUNT:-20}"
COMPOSE_FILES=("$ROOT/docker-compose.yml")

usage() {
  cat <<'USAGE'
Usage: scripts/backup.sh [options]
  --env-file PATH       Compose env file (default: <repo>/.env or $ENV_FILE)
  --project NAME        Compose project name (default: battlebit)
  --out DIR             Backup directory (default: backups/)
  --retention-days N    Delete archives older than N days (default: 14)
  --keep N              Keep at least the newest N archives (default: 20)
  --compose-file PATH   Additional/replacement compose file (repeatable; default repo docker-compose.yml)
  -h, --help            Show help
USAGE
}

CUSTOM_COMPOSE=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --out) OUT_DIR="$2"; shift 2 ;;
    --retention-days) RETENTION_DAYS="$2"; shift 2 ;;
    --keep) KEEP_COUNT="$2"; shift 2 ;;
    --compose-file)
      if [[ "$CUSTOM_COMPOSE" == "0" ]]; then COMPOSE_FILES=(); CUSTOM_COMPOSE=1; fi
      COMPOSE_FILES+=("$2"); shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ ! -f "$ENV_FILE" ]]; then
  echo "backup: env file not found: $ENV_FILE" >&2
  exit 1
fi

COMPOSE=(docker compose -p "$PROJECT" --env-file "$ENV_FILE")
for f in "${COMPOSE_FILES[@]}"; do COMPOSE+=(-f "$f"); done

mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"
umask 077
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
BASENAME="battlebit-db-$STAMP.sql.gz"
TMP_FILE="$OUT_DIR/.$BASENAME.tmp"
FINAL_FILE="$OUT_DIR/$BASENAME"
CHECKSUM_FILE="$FINAL_FILE.sha256"
MANIFEST_FILE="$OUT_DIR/battlebit-db-$STAMP.manifest.txt"

cleanup() { rm -f "$TMP_FILE"; }
trap cleanup EXIT

if ! "${COMPOSE[@]}" exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqladmin ping -h 127.0.0.1 -uroot --silent' >/dev/null 2>&1; then
  echo "backup: mysql service is not running/healthy for compose project '$PROJECT'" >&2
  exit 1
fi

echo "backup: dumping MySQL database to $FINAL_FILE ..." >&2
"${COMPOSE[@]}" exec -T mysql sh -c '
  set -eu
  MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysqldump -uroot \
    --single-transaction --quick --routines --triggers --events \
    --hex-blob --default-character-set=utf8mb4 \
    --databases "$MYSQL_DATABASE"
' | gzip -9 > "$TMP_FILE"

gzip -t "$TMP_FILE"
if [[ ! -s "$TMP_FILE" ]]; then
  echo "backup: generated dump is empty" >&2
  exit 1
fi
mv "$TMP_FILE" "$FINAL_FILE"
chmod 600 "$FINAL_FILE"
(cd "$OUT_DIR" && sha256sum "$BASENAME" > "$(basename "$CHECKSUM_FILE")")
chmod 600 "$CHECKSUM_FILE"

GIT_COMMIT="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
SIZE_BYTES="$(stat -c %s "$FINAL_FILE")"
SHA256="$(cut -d' ' -f1 "$CHECKSUM_FILE")"
TABLES="$("${COMPOSE[@]}" exec -T mysql sh -c '
  MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N -B -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=\"$MYSQL_DATABASE\"" 2>/dev/null
' | tr -d '\r' | tail -n1 || true)"
cat > "$MANIFEST_FILE" <<EOF
created_at_utc=$STAMP
compose_project=$PROJECT
compose_files=$(IFS=,; echo "${COMPOSE_FILES[*]}")
database=mysql (name omitted from backup metadata; credentials not stored)
git_commit=$GIT_COMMIT
backup_file=$BASENAME
size_bytes=$SIZE_BYTES
sha256=$SHA256
tables_at_backup=${TABLES:-unknown}
format=mysqldump --single-transaction --routines --triggers --events --databases
includes_secrets=false
note=Back up the env file, JWT keys, OAuth secrets and TLS/ACME data separately with encryption.
EOF
chmod 600 "$MANIFEST_FILE"

# Retention: delete archives older than retention days, but always keep the newest KEEP_COUNT.
mapfile -t ARCHIVES < <(find "$OUT_DIR" -maxdepth 1 -type f -name 'battlebit-db-*.sql.gz' -printf '%T@ %p\n' | sort -nr | cut -d' ' -f2-)
if [[ "${#ARCHIVES[@]}" -gt 0 ]]; then
  idx=0
  for archive in "${ARCHIVES[@]}"; do
    idx=$((idx + 1))
    if [[ "$idx" -le "$KEEP_COUNT" ]]; then continue; fi
    if [[ -n "$(find "$archive" -mtime +"$RETENTION_DAYS" -print -quit)" ]]; then
      base="$(basename "$archive" .sql.gz)"
      rm -f "$archive" "$archive.sha256" "$OUT_DIR/$base.manifest.txt"
      echo "backup: pruned $archive" >&2
    fi
  done
fi

echo "backup: ok $FINAL_FILE ($SIZE_BYTES bytes, sha256=$SHA256)"
