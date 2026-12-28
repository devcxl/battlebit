#!/usr/bin/env bash
# Validates that a release tag v{version} matches package.json (root and client).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TAG="${1:-${GITHUB_REF_NAME:-}}"
if [[ -z "$TAG" ]]; then
  echo "usage: scripts/release-version-check.sh v{version}" >&2
  exit 2
fi
if [[ "$TAG" != v* ]]; then
  echo "release-version-check: tag must start with 'v' (got '$TAG')" >&2
  exit 1
fi
VERSION="${TAG#v}"
if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
  echo "release-version-check: tag '$TAG' is not semantic version v{version}" >&2
  exit 1
fi
read_version() {
  node -e "const v=require(process.argv[1]).version; process.stdout.write(String(v))" "$1"
}
ROOT_VERSION="$(read_version "$ROOT/package.json")"
CLIENT_VERSION="$(read_version "$ROOT/client/package.json")"
if [[ "$ROOT_VERSION" != "$VERSION" ]]; then
  echo "release-version-check: tag $TAG does not match package.json version $ROOT_VERSION" >&2
  exit 1
fi
if [[ "$CLIENT_VERSION" != "$VERSION" ]]; then
  echo "release-version-check: tag $TAG does not match client/package.json version $CLIENT_VERSION" >&2
  exit 1
fi
echo "release-version-check: OK $TAG (version $VERSION)"
