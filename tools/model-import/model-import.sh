#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BIN="$(mktemp "${TMPDIR:-/tmp}/battlebit-model-import.XXXXXX")"
trap 'rm -f "$BIN"' EXIT

(cd "$ROOT/server" && go build -o "$BIN" ./cmd/model-import)
"$BIN" "$@"
