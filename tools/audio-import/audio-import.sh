#!/usr/bin/env bash
# Thin wrapper around the Go audio-import CLI (server/cmd/audio-import).
set -euo pipefail
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root/server"
exec go run ./cmd/audio-import "$@"
