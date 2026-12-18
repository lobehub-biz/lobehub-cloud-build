#!/usr/bin/env bash
# Package suites, plus the two that need real PostgreSQL. Both of those run even when a package
# suite fails, so one push shows everything that is wrong.
set -uo pipefail

scope=$(bash "$GITHUB_WORKSPACE/.ci/wait-scope.sh")
[ "$(printf '%s' "$scope" | jq -r '."skip-tests"')" = true ] && { echo "scope says skip"; exit 0; }

read -r ws_tests channel_tests <<<"$(printf '%s' "$scope" | jq -r '[."workspace-tests", ."channel-tests"]|@tsv')"

rc=0
suite() {
  local dir=$1
  echo ""
  echo "--- $dir"
  ( cd "$dir" && bunx vitest run --maxWorkers=2 ) || { rc=1; echo "::error title=$dir::failed"; }
}

# The registry occasionally 404s a tarball it has listed; a few attempts get past it.
installed=0
for attempt in 1 2 3; do
  if bun i; then installed=1; break; fi
  echo "install failed (attempt $attempt)"
  sleep 15
done
[ "$installed" = 1 ] || exit 1

# Vitest's default `cpus - 1` spawns ~15 workers on a 16 vCPU host and thrashes sibling runners.
for dir in \
  packages/utils packages/const packages/types packages/env \
  packages/business/model-runtime packages/business/config packages/business/const packages/business/model-bank \
  packages/prompts packages/builtin-tool-channel; do
  suite "$dir"
done
bunx vitest run --root devtools/topic-labeling --maxWorkers=2 ||
  { rc=1; echo "::error title=topic-labeling::failed"; }

# The devtools packages are outside the root workspaces, so they have no vitest of their own: run
# them from the root with `--root`, which still picks up their config.
bunx vitest run --root devtools/agent-evals scenarios helpers --maxWorkers=2 ||
  { rc=1; echo "::error title=agent-evals::failed"; }

# The root install leaves this package out, and its tests never load the model files.
for attempt in 1 2 3; do
  ( cd devtools/agent-tracing-distill && bun i --ignore-scripts ) && break
  echo "distill install failed (attempt $attempt)"
  sleep 15
done
bunx vitest run --root devtools/agent-tracing-distill --maxWorkers=2 ||
  { rc=1; echo "::error title=agent-tracing-distill::failed"; }

# Both packages resolve `@/...` through the OSS mappings only, so these also prove they build
# there. `tsrs` rather than `tsc`: the client graph runs tsc out of memory.
if [ "$ws_tests" = true ]; then
  suite packages/workspace
  ( cd packages/workspace && bunx tsrs --noEmit -p tsconfig.json ) || { rc=1; echo "::error title=workspace-types::failed"; }
else
  echo "workspace tests not scoped in"
fi

if [ "$channel_tests" = true ]; then
  suite packages/channel
  ( cd packages/channel && bunx tsrs --noEmit -p tsconfig.type-check.json ) || { rc=1; echo "::error title=channel-types::failed"; }
else
  echo "channel tests not scoped in"
fi

# Billing suites that need real PostgreSQL; Test App has no database, so they live here.
echo ""
echo "--- database"
( cd packages/database && CLOUD_DATABASE_TEST_URL="$PG_URL" bunx vitest run ) || { rc=1; echo "::error title=packages/database::failed"; }
CLOUD_DATABASE_TEST_URL="$PG_URL" bunx vitest run --maxWorkers=1 \
  apps/server/src/services/cost/WorkspaceCostService.agentBudget.test.ts \
  apps/server/src/services/ccDeviceBundle/giftGrant.pg.test.ts \
  apps/server/src/services/ccDeviceBundle/giftDelivery.pg.test.ts \
  apps/server/src/services/LobebaseSubscriptionService.pg.test.ts ||
  { rc=1; echo "::error title=billing-pg::failed"; }

exit $rc
