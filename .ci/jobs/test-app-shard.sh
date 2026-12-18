#!/usr/bin/env bash
# App tests, one shard per job. Related-file selection comes from pr-scope; a failed selection
# falls back to the whole suite rather than to silence.
set -uo pipefail

SHARD="${1:?shard required}"
scope=$(bash "$GITHUB_WORKSPACE/.ci/wait-scope.sh")
[ "$(printf '%s' "$scope" | jq -r '."skip-tests"')" = true ] && { echo "scope says skip"; exit 0; }

bun i

selection="$RUNNER_TEMP/related-files.txt"
if GH_TOKEN="$GH_TOKEN" HEAD_REF="$HEAD_REF" bun scripts/select-app-tests.ts "$selection" >/dev/null 2>&1 &&
  [ -s "$selection" ]; then
  mapfile -t files < "$selection"
  echo "related to this change: ${#files[@]} file(s)"
  NODE_OPTIONS=--max-old-space-size=4096 bunx vitest related "${files[@]}" --run --shard="$SHARD" --maxWorkers=2
else
  echo "selection failed or empty; running the suite"
  NODE_OPTIONS=--max-old-space-size=4096 bunx vitest run --shard="$SHARD" --maxWorkers=2
fi
