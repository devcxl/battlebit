#!/usr/bin/env bash
# BattleBit Docker Compose deployment wrapper with preflight validation,
# migration/health wait, and security header verification.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env"
PROJECT="battlebit"
MODE="dev"
BUILD=1
COMPOSE_FILES=()

usage() {
  cat <<'USAGE'
Usage: scripts/deploy.sh [options]
  --env-file PATH   Compose env file (default: <repo>/.env)
  --project NAME    Compose project name (default: battlebit)
  --prod            Use docker-compose.prod.yml (Caddy ACME, shared cert volume)
  --rehearsal       Local production-hardened rehearsal (strong secrets + APP_ENV=production, local Caddy tls internal)
  --no-build        Skip image rebuild
  -h, --help        Show help
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --project) PROJECT="$2"; shift 2 ;;
    --prod) MODE="prod"; shift ;;
    --rehearsal) MODE="rehearsal"; shift ;;
    --no-build) BUILD=0; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if [[ ! -f "$ENV_FILE" ]]; then
  echo "deploy: env file not found: $ENV_FILE" >&2
  exit 1
fi

# Read a key from the env file without executing it.
env_get() {
  local key="$1"
  awk -v k="$key" '
    /^[[:space:]]*#/ || /^[[:space:]]*$/ { next }
    {
      line=$0
      sub(/\r$/, "", line)
      idx=index(line, "=")
      if (idx == 0) next
      name=substr(line, 1, idx-1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", name)
      if (name != k) next
      val=substr(line, idx+1)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", val)
      if (val ~ /^".*"$/) val=substr(val, 2, length(val)-2)
      print val
      exit
    }
  ' "$ENV_FILE"
}

COMPOSE=(docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f "$ROOT/docker-compose.yml")
if [[ "$MODE" == "prod" ]]; then
  COMPOSE+=(-f "$ROOT/docker-compose.prod.yml")
fi

check_production_env() {
  local failures=0
  local app_env service_token jwt_priv mysql_root mysql_pass site cors oauth_pub oauth_redir mock
  app_env="$(env_get APP_ENV)"
  service_token="$(env_get SERVICE_TOKEN)"
  jwt_priv="$(env_get JWT_PRIVATE_KEY)"
  mysql_root="$(env_get MYSQL_ROOT_PASSWORD)"
  mysql_pass="$(env_get MYSQL_PASSWORD)"
  site="$(env_get SITE_ADDRESS)"
  cors="$(env_get CORS_ALLOWED_ORIGINS)"
  oauth_pub="$(env_get OAUTH_PUBLIC_URL)"
  oauth_redir="$(env_get OAUTH_REDIRECT_URIS)"
  mock="$(env_get GITHUB_OAUTH_MOCK)"
  local require_https_origin="${1:-0}"

  fail() { echo "deploy preflight: $*" >&2; failures=$((failures+1)); }
  [[ "$app_env" == "production" ]] || fail "APP_ENV must be production"
  [[ ${#service_token} -ge 32 && "$service_token" != "battlebit-dev-service-token" && "$service_token" != *REPLACE_WITH* && "$service_token" != *changeme* ]] || fail "SERVICE_TOKEN must be a random value >=32 chars (not dev/placeholder)"
  [[ -n "$jwt_priv" && "$jwt_priv" != *REPLACE_WITH* ]] || fail "JWT_PRIVATE_KEY must be generated"
  [[ ${#mysql_root} -ge 12 && "$mysql_root" != "battlebit_root" && "$mysql_root" != *REPLACE_WITH* ]] || fail "MYSQL_ROOT_PASSWORD must be a strong random value"
  [[ ${#mysql_pass} -ge 12 && "$mysql_pass" != "battlebit" && "$mysql_pass" != *REPLACE_WITH* ]] || fail "MYSQL_PASSWORD must be a strong random value"
  [[ "$mock" == "false" || -z "$mock" ]] || fail "GITHUB_OAUTH_MOCK must be false in production"
  [[ -n "$cors" ]] || fail "CORS_ALLOWED_ORIGINS is required"
  [[ -n "$oauth_pub" ]] || fail "OAUTH_PUBLIC_URL is required"
  [[ -n "$oauth_redir" ]] || fail "OAUTH_REDIRECT_URIS is required"
  if [[ "$require_https_origin" == "1" ]]; then
    [[ "$cors" != *localhost* && "$cors" != *127.0.0.1* ]] || fail "CORS_ALLOWED_ORIGINS must be the public origin(s)"
    [[ "$oauth_pub" != *localhost* ]] || fail "OAUTH_PUBLIC_URL must be the public URL"
    [[ "$oauth_redir" != *localhost* && "$oauth_redir" != *127.0.0.1* ]] || fail "OAUTH_REDIRECT_URIS must be the public origin(s)"
    [[ -n "$site" && "$site" != *example.com* ]] || fail "SITE_ADDRESS must be your real public domain"
    [[ "$cors" == https://* ]] || fail "CORS_ALLOWED_ORIGINS should be https"
    [[ "$oauth_pub" == https://* ]] || fail "OAUTH_PUBLIC_URL should be https"
    [[ -n "$(env_get ACME_EMAIL)" && "$(env_get ACME_EMAIL)" != *example.com* ]] || fail "ACME_EMAIL must be a real mailbox"
    [[ -n "$(env_get WT_CERT_FILE)" && -n "$(env_get WT_KEY_FILE)" ]] || fail "WT_CERT_FILE/WT_KEY_FILE shared Caddy cert paths required"
    [[ "$(env_get WT_CERT_FILE)" == *"/$site/"* ]] || fail "WT_CERT_FILE should point inside Caddy ACME data for SITE_ADDRESS ($site)"
  fi
  if [[ "$failures" -gt 0 ]]; then
    echo "deploy preflight: $failures check(s) failed; refusing to start production stack" >&2
    exit 1
  fi
  echo "deploy: production preflight OK" >&2
}

wait_health() {
  local base="$1"
  local insecure="$2"
  local curl_args=(-fsS --max-time 10)
  if [[ "$insecure" == "1" ]]; then curl_args+=(-k); fi
  local ok=0
  for _ in $(seq 1 90); do
    if curl "${curl_args[@]}" "$base/api/health" 2>/dev/null | grep -q '"status":"ok"'; then
      ok=1; break
    fi
    sleep 2
  done
  if [[ "$ok" != "1" ]]; then
    echo "deploy: health check failed at $base/api/health" >&2
    "${COMPOSE[@]}" ps >&2 || true
    exit 1
  fi
  echo "deploy: health OK at $base/api/health" >&2
  local headers
  headers="$(curl "${curl_args[@]}" -sSI "$base/" 2>/dev/null || true)"
  for h in 'Strict-Transport-Security:' 'X-Content-Type-Options:' 'X-Frame-Options:' 'Referrer-Policy:' 'Permissions-Policy:' 'Content-Security-Policy:'; do
    if ! printf '%s\n' "$headers" | grep -qi "^$h"; then
      echo "deploy: missing security header $h" >&2
      exit 1
    fi
  done
  echo "deploy: security headers OK" >&2
  local internal_status
  internal_status="$(curl "${curl_args[@]}" -s -o /dev/null -w '%{http_code}' "$base/internal/metrics" 2>/dev/null || true)"
  if [[ "$internal_status" == "200" ]]; then
    echo "deploy: internal metrics exposed publicly!" >&2
    exit 1
  fi
  echo "deploy: internal endpoint blocked publicly (status $internal_status)" >&2
}

base_url=""
insecure="0"
case "$MODE" in
  prod)
    check_production_env 1
    https_port="$(env_get HTTPS_PORT)"; https_port="${https_port:-443}"
    site="$(env_get SITE_ADDRESS)"
    if [[ "$https_port" == "443" ]]; then base_url="https://$site"; else base_url="https://$site:$https_port"; fi
    ;;
  rehearsal)
    check_production_env 0
    https_port="$(env_get HTTPS_PORT)"; https_port="${https_port:-443}"
    base_url="https://localhost:${https_port}"
    insecure="1"
    ;;
  dev)
    https_port="$(env_get HTTPS_PORT)"; https_port="${https_port:-443}"
    base_url="https://localhost:${https_port}"
    insecure="1"
    ;;
esac

up_args=(up -d)
if [[ "$BUILD" == "1" ]]; then up_args+=(--build); fi
echo "deploy: docker compose ${up_args[*]} (mode=$MODE project=$PROJECT)" >&2
"${COMPOSE[@]}" "${up_args[@]}"
wait_health "$base_url" "$insecure"
"${COMPOSE[@]}" ps
