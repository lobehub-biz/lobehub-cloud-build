#!/usr/bin/env bash
# The gitlink `lobehub` must point at a commit on that project's canary: a pointer into an
# unmerged branch cannot be reproduced by anyone else.
set -uo pipefail

git fetch --no-tags --depth=1 origin "$BASE"
BASE_SHA=$(git rev-parse "origin/$BASE")
BASE_COMMIT=$(git ls-tree "$BASE_SHA" lobehub | awk '{print $3}')
SUBMODULE_COMMIT=$(git ls-tree HEAD lobehub | awk '{print $3}')
echo "Base submodule commit: $BASE_COMMIT"
echo "PR submodule commit:   $SUBMODULE_COMMIT"

if [ "$SUBMODULE_COMMIT" = "$BASE_COMMIT" ]; then
  echo "✅ Submodule pointer unchanged; nothing to check"
  exit 0
fi

# Commit graph only (`tree:0`): ancestry needs every canary commit, however old the pointer.
work=$(mktemp -d)
git init -q "$work/lobehub"
(
  cd "$work/lobehub" || exit 1
  git fetch -q --no-tags --filter=tree:0 https://github.com/lobehub/lobehub.git canary
  if git merge-base --is-ancestor "$SUBMODULE_COMMIT" FETCH_HEAD 2>/dev/null; then exit 0; fi

  echo ""
  echo "::error::❌ Submodule commit $SUBMODULE_COMMIT is NOT on 'canary' branch!"
  OSS_PRS=$(gh api "repos/lobehub/lobehub/commits/$SUBMODULE_COMMIT/pulls" \
    --jq '.[] | "\(.html_url) (\(.state))"' 2>/dev/null || true)
  if [ -n "$OSS_PRS" ]; then
    echo "Waiting for the lobehub PR that contains this commit:"
    echo "$OSS_PRS"
  fi
  echo ""
  echo "This usually happens when:"
  echo "  1. The lobehub PR has not been merged yet"
  echo "  2. The submodule was not updated after the lobehub PR was merged"
  echo ""
  echo "Please ensure:"
  echo "  - [ ] lobehub PR is merged to 'canary' branch"
  echo "  - [ ] Sync the submodule to canary: bun run .agents/skills/sync-submodule/scripts/run.ts"
  exit 1
)
status=$?
rm -rf "$work"
exit $status
