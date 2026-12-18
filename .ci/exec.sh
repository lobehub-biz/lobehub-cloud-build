#!/usr/bin/env bash
# Single entry for every business command: the body of a step goes to the log file, never to
# stdout. `continue-on-error` on the step keeps the run going so later stages and the reporter
# still happen; the exit code is kept for the conclusion.
set -uo pipefail

# The checked-out private repository; the script itself lives on the mirror repository.
[ -n "${APP_DIR:-}" ] && cd "$APP_DIR"

name=$1
shift

printf '\n===== %s @ %s =====\n' "$name" "$(date -Is)" >>"$CI_LOG"
"$@" >>"$CI_LOG" 2>&1
rc=$?
printf '===== %s exit %d =====\n' "$name" "$rc" >>"$CI_LOG"

if [ "$rc" -ne 0 ]; then
  printf '%s:%d\n' "$name" "$rc" >>"$CI_FAILED"
  # One line in the public run page, the tail stays behind the log link.
  echo "::error title=$name::exit $rc"
fi

exit "$rc"
