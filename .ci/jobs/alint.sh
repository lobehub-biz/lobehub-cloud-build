#!/usr/bin/env bash
# Model-backed lint rules over the change. Never fails the job on findings: the rail is a separate
# check that alint's own reporter publishes.
set -uo pipefail

scope=$(bash "$GITHUB_WORKSPACE/.ci/wait-scope.sh")
[ "$(printf '%s' "$scope" | jq -r '."skip-tests"')" = true ] && { echo "scope says skip"; exit 0; }

if [ -z "${ALINT_API_KEY:-}" ]; then
  echo '::notice::ALint skipped: no provider key in this repository'
  exit 0
fi

bun i

# `--dirty` lints the working tree against HEAD and keeps only findings on changed lines, so
# moving HEAD to the merge base makes the whole change dirty and nothing else.
merge_base=$(gh api "repos/$REPO/compare/$BASE_SHA...$SHA" --jq .merge_base_commit.sha)
echo "merge base: $merge_base"
git -c "http.extraheader=AUTHORIZATION: basic $(printf 'x-access-token:%s' "$GH_TOKEN" | base64 -w0)" \
  fetch --no-tags --depth=1 origin "$merge_base"
git reset --mixed "$merge_base"
git status --short | head -50

bun run alint:setup
node_modules/.bin/alint plugin install
node_modules/.bin/alint --dirty --format json > alint-output.json || status=$?
if [ "${status:-0}" = "2" ]; then cat alint-output.json; exit 2; fi
[ -s alint-output.json ] || echo '{"diagnostics":[]}' > alint-output.json
bun lobehub/packages/alint/report.ts alint-output.json || echo '::warning::report publish failed'

# `--dirty` never re-lints unchanged fixtures, so a rule edit is only calibrated here.
if git status --porcelain -- alint.config.toml .agents/alint | grep -q .; then
  bunx vitest run .agents/alint/fixtures.test.ts
fi
