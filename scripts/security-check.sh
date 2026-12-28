#!/usr/bin/env bash
# Static security checklist checks for CI/local verification. Complements
# server/internal/... security unit tests (OAuth/CORS/Argon2/JWT/protocol).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail=0
check() {
  local desc="$1"; shift
  if "$@"; then
    echo "PASS: $desc"
  else
    echo "FAIL: $desc" >&2
    fail=1
  fi
}

# 1. Secrets must never be tracked in git; only templates may be.
if git ls-files | grep -E '(^|/)\.env($|\.production$)' | grep -vqE '\.example$'; then
  echo "FAIL: tracked private env file" >&2
  fail=1
else
  echo "PASS: no private env file tracked"
fi

check ".gitignore ignores .env" bash -c 'git check-ignore --no-index -q .env'

if git ls-files -z | xargs -0 grep -IlE '-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----' 2>/dev/null | grep -vE '(^|/)\.env\.example$' | grep -q .; then
  echo "FAIL: private key material committed" >&2
  fail=1
else
  echo "PASS: no private key block in tracked files"
fi

# 2. Production compose must require strong secrets / production mode.
check "prod compose sets APP_ENV=production" grep -q 'APP_ENV: "production"' docker-compose.prod.yml
check "prod compose requires SERVICE_TOKEN (no dev default)" grep -q 'SERVICE_TOKEN: "${SERVICE_TOKEN:?' docker-compose.prod.yml
check "prod compose disables OAuth mock" grep -q 'GITHUB_OAUTH_MOCK: "false"' docker-compose.prod.yml
check "prod compose mounts shared Caddy data read-only" grep -q 'caddy_data:/caddy-data:ro' docker-compose.prod.yml
check "prod compose uses ACME Caddyfile" grep -q 'caddy/Caddyfile.prod' docker-compose.prod.yml

# 3. Caddy security headers + internal endpoint blocking in both configs.
for cfg in Caddyfile caddy/Caddyfile.prod; do
  for header in 'Strict-Transport-Security' 'X-Content-Type-Options' 'X-Frame-Options' 'Referrer-Policy' 'Permissions-Policy' 'Content-Security-Policy'; do
    check "$cfg sets $header" grep -q "$header" "$cfg"
  done
  check "$cfg blocks /internal publicly" grep -q 'handle /internal/\*' "$cfg"
  check "$cfg removes Server header" grep -q -- '-Server' "$cfg"
done

# 4. Shell scripts syntax + executable bits.
for f in scripts/*.sh; do
  check "$f syntax" bash -n "$f"
done
for f in scripts/backup.sh scripts/restore.sh scripts/deploy.sh scripts/loadtest.sh scripts/security-check.sh scripts/release-version-check.sh; do
  check "$f executable" test -x "$f"
done

# 5. Release workflow must validate tag/version and publish checksums.
check "release workflow matches v* tags" grep -q "'v\*'" .github/workflows/release.yml
check "release workflow validates package version" grep -q 'package.json' .github/workflows/release.yml
check "release workflow builds multi-arch images" grep -q 'linux/arm64' .github/workflows/release.yml

# 6. Fast targeted Go security tests (full suite runs separately in CI).
if [[ "${SECURITY_CHECK_SKIP_GO:-0}" != "1" ]]; then
  check "Go protocol/servicetoken/auth security tests" bash -c 'cd server && go test ./internal/protocol ./internal/servicetoken ./internal/auth ./internal/api -run "Test(ErrorCodes|Token|Password|RateLimit|CORS|OAuth|Cookie|InternalMetrics|RequestID|ValidateForProduction)" -count=1 >/dev/null'
fi

if [[ "$fail" != "0" ]]; then
  echo "security-check: FAILED" >&2
  exit 1
fi
echo "security-check: OK"
