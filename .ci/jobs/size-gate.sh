#!/usr/bin/env bash
# Size gate: the diff must not grow the web bundle past the budget.
exec bun run .agents/scripts/check/size-gate.ts --base "origin/$BASE"
