#!/usr/bin/env bash
# Blocks until pr-scope has published its decision, or gives up. Prints the JSON.
set -uo pipefail

deadline=$(( $(date +%s) + ${1:-900} ))
while [ "$(date +%s)" -lt "$deadline" ]; do
  if body=$(curl -sS -m 10 -H "x-ingest-sig: $SCOPE_SIG" "$VIEWER_BASE/scope/$SHA") && [ -n "$body" ] && [ "${body:0:1}" = '{' ]; then
    printf '%s' "$body"
    exit 0
  fi
  sleep 10
done

echo "::warning::pr-scope published nothing; running everything"
printf '%s' '{"workspace-content":true,"workspace-compat":true,"workspace-tests":true,"channel-tests":true,"skip-tests":false}'
