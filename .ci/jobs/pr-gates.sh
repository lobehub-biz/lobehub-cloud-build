#!/usr/bin/env bash
# Cheap structural gates, one checkout. Every gate runs even when an earlier one failed, so a
# push does not have to be repeated to see the rest; the job fails if any of them did.
set -uo pipefail

rc=0
gate() {
  local name=$1
  shift
  echo ""
  echo "--- $name"
  "$@" || { rc=1; echo "::error title=$name::failed"; }
}

# New files over 800 lines, or files this PR pushes over 800, fail; growth of legacy over-limit
# files is a warning (source-layout skill §3).
gate "File Size Gate" bun run .agents/scripts/check/size-gate.ts --base "origin/$BASE"
# A changed Cloud model needs a getTestCloudDB() test; node builtins only.
gate "Model PG Tests" bun run check:model-pg-tests --base "origin/$BASE"
# @lobechat/workspace and @lobechat/channel must resolve in the OSS tree alone.
gate "Workspace Package Boundary" bun run check:workspace-boundary
gate "Channel Package Boundary" bun run check:channel-boundary
gate "Skill links" bun run .agents/scripts/skill-inventory.mts --check
gate "AGENTS.md is generated" bun run .agents/scripts/agents-md.mts --check
gate "Agent file paths" bun run .agents/scripts/agent-file-paths.mts

exit $rc
