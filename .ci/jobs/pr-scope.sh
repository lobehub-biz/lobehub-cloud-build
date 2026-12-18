#!/usr/bin/env bash
# Decides what the rest of the suite has to cover, and parks the answer for the other jobs.
# Fails open everywhere: an unreadable file list means the full suite runs.
set -uo pipefail

wcontent=false wcompat=false wtests=false chtests=false skip=false
publish() {
  curl -sS -o /dev/null -m 15 -X PUT -H 'content-type: application/json' -H "x-ingest-sig: $SCOPE_SIG" \
    --data-binary "{\"workspace-content\":$wcontent,\"workspace-compat\":$wcompat,\"workspace-tests\":$wtests,\"channel-tests\":$chtests,\"skip-tests\":$skip}" \
    "$VIEWER_BASE/scope/$SHA"
}

if ! files=$(gh api --paginate "repos/$REPO/pulls/$PR/files" --jq '.[].filename') || [ -z "$files" ]; then
  wcontent=true wcompat=true wtests=true chtests=true
  publish
  echo "file list unreadable; running everything"
  exit 0
fi

# Workspace OSS readiness: the compatibility check copies packages/workspace into a fresh
# community clone, so only the package, the check and the toolchain it installs matter. The
# content scans also read open-source env names from the submodule, so a gitlink move reruns them.
readiness='^(packages/workspace/|scripts/check-workspace-|package\.json$|\.github/workflows/test\.yml$)'
printf '%s\n' "$files" | grep -Eq "$readiness" && wcompat=true
printf '%s\n' "$files" | grep -Eq "$readiness|^lobehub$|^\.github/gitleaks-workspace\.toml$" && wcontent=true

# @lobechat/workspace's tests read the package, the business packages, the install inputs and the
# OSS tree. A gitlink move counts only when the PR's own OSS work exists under this branch name.
if printf '%s\n' "$files" | grep -Eq '^(packages/workspace/|packages/business/|package\.json$|pnpm-workspace\.yaml$|\.npmrc$|patches/|\.github/workflows/test\.yml$)'; then
  wtests=true
elif printf '%s\n' "$files" | grep -qx lobehub; then
  paired=$(gh api "repos/lobehub/lobehub/pulls?head=lobehub:${HEAD_REF}&state=all&per_page=100" \
    --jq '[.[] | select(.state == "open" or .merged_at)] | length' 2>/dev/null) || paired=1
  [ "$paired" = 0 ] && wtests=true
fi

# @lobechat/channel reads the package, shared types, business packages, install inputs and the
# OSS tree, so a gitlink move reruns it too.
printf '%s\n' "$files" | grep -Eq '^(packages/channel/|packages/types/|packages/business/|package\.json$|pnpm-workspace\.yaml$|\.npmrc$|patches/|lobehub$|\.github/workflows/test\.yml$)' && chtests=true

# Docs and non-test CI config cannot reach app or package tests. Checked after the gitlink case so
# a submodule bump still routes through the shared sync PR.
if printf '%s\n' "$files" | grep -Evq '^(lobehub|AGENTS\.md|\.agents/skills/[^/]+)$'; then
  if ! printf '%s\n' "$files" | grep -Evq '^(docs/|\.github/(self-hosted-runner/|ISSUE_TEMPLATE/|PULL_REQUEST_TEMPLATE\.md$|CODEOWNERS$|workflows/[^/]+\.ya?ml$))' &&
    ! printf '%s\n' "$files" | grep -Eq '^\.github/workflows/test\.yml$'; then
    skip=true
    echo "docs or non-test CI only; app and package tests stay off"
  fi
  publish
  exit 0
fi

skip=true
if [ "$HEAD_REF" = chore/sync-canary ]; then
  echo "shared sync PR: tested by the sync workflow, not here"
  publish
  exit 0
fi

publish
echo "::error::This PR only moves the lobehub gitlink. Ship the bump through the shared sync PR: bun run .agents/skills/sync-submodule/scripts/shared-pr.ts"
exit 1
