#!/usr/bin/env bash
# Thin wrapper around the Go audio-import CLI (server/cmd/audio-import).
# Relative path flags are resolved against the caller's working directory so
# documented commands work from the repository root even though the Go module
# lives under server/.
set -euo pipefail
orig_pwd="$PWD"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

abs_path() {
  case "$1" in
    /*) printf '%s' "$1" ;;
    *) printf '%s/%s' "$orig_pwd" "$1" ;;
  esac
}

args=()
while (($# > 0)); do
  case "$1" in
    -dir|-tools|-slots|-in|-out|-manifest|-config|-spec)
      args+=("$1")
      shift
      if (($# > 0)); then
        args+=("$(abs_path "$1")")
        shift
      fi
      ;;
    -dir=*|-tools=*|-slots=*|-in=*|-out=*|-manifest=*|-config=*|-spec=*)
      flag="${1%%=*}"
      value="${1#*=}"
      args+=("${flag}=$(abs_path "$value")")
      shift
      ;;
    *)
      args+=("$1")
      shift
      ;;
  esac
done

cd "$repo_root/server"
exec go run ./cmd/audio-import "${args[@]}"
