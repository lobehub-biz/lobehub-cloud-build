# lobehub-cloud-build

Build mirror for the private [`lobehub-cloud`](https://github.com/lobehub-biz/lobehub-cloud) repository.

This repo holds **no application source**. It exists so that CI runs on public-repo runners; the
private repository is checked out for the duration of a run and nothing else is kept here.

## How a run is triggered

A GitHub App watches the private repository. On a pull request it asks a relay (Cloudflare Worker)
to dispatch `build` here, carrying only a commit SHA and a job id. The workflow file lives on this
repository's default branch, so a pull request cannot rewrite the logic that executes it.

The workflow itself is gated twice:

1. the dispatch must carry a valid HMAC signature over `sha.job.timestamp`, inside a 5-minute window;
2. the pull request must not be a draft.

Drafts are held back so that writing code does not burn runners; marking a draft ready builds it,
and every push afterwards does too. The `ci:build` label is no longer an approval step — a private
repository has no untrusted author — and is only a "run it now" switch.

## Jobs

| Job | What it does |
| --- | --- |
| `web-build` | installs, builds the web app, uploads the dist to R2 |
| `size-gate` | compares the build against the size baseline kept in the private repository |

`size-gate` is a required status check on the private repository, so a regression blocks the merge.

## Where the output goes

Nothing is published as a GitHub artifact — public artifacts are downloadable by any account.
Build logs are written to a file, gzipped and uploaded to a private R2 bucket; the check run links to
a signed viewer URL instead of to this run page. The run page only shows stage names and exit codes.

## The log pipe, as measured

A paced flood of 200,000 lines was pushed through the pipe with a viewer attached for the whole
run:

- every line arrived, in order, with no gap (checked by numbering: 300,000/300,000 sequential on
  an earlier burst);
- the page stayed pinned to the bottom as text arrived;
- a viewer opened after the run had finished still got the whole log, because the page backfills
  from the archive first and only then subscribes from that byte offset — the realtime ring never
  has to replay what the archive already holds;
- the archive of that run was 480 KB gzipped for ~1.4 MB of text.

The check run is created as `in_progress` before the dispatch, so its details link is usable while
the log is still being written; the workflow only closes it afterwards.

## Adding or changing a job

A job is one entry in the KV list under `jobs` plus one script at `.ci/jobs/<id>.sh`. Nothing in the
worker knows any particular job, and no workflow edit is needed:

```bash
wrangler kv key put --binding=KV --remote jobs '[
  {"id":"web-build","repo":"lobehub-biz/lobehub-cloud"},
  {"id":"test-app-1","script":"test-app-shard","args":"1/2","name":"Test App (src/) (1/2)",
   "repo":"lobehub-biz/lobehub-cloud","timeout":900}
]'
```

- `id` must be unique per dispatch; it names the log key.
- `script` reuses one script for several jobs (shards), `args` is passed to it.
- `name` pins the check name — required-check rulesets match names, not ids, so a migrated job keeps
  the name it had.
- `timeout` (seconds) is when the watchdog first looks, before its own back-off.

Jobs that need another job's decision read it through `/scope/<sha>` instead of a GitHub job output,
which does not survive into a foreign run: `pr-scope` publishes, the rest wait with
`wait-scope.sh` and fall back to the full suite rather than to silence.

## Retention

Nothing here grows forever:

| Object | Rule |
| --- | --- |
| `logs/**` | expires after 30 days |
| `builds/**` | expires after 7 days |
| incomplete multipart uploads | aborted after 7 days |
| the realtime ring | dropped when the run calls `/done`; a 24-hour alarm is the backstop for a run that dies without calling it |

The ring is not the record. Once `/done` lands, the archive is the only copy, and a viewer opened
later backfills from it — so nothing is lost by dropping the ring immediately.

## Status

Stage 2 works end to end on a real pull request: signature verified, private repository checked
out into `app/`, `install`, `build:spa` / `size-gate`, log archived to R2, both check runs
reported with a signed viewer link. The archive and the viewer are reachable only with a
signature; the run page itself shows nothing but the stage names.

Triggering is draft-based rather than approval-based: a draft pull request does not build, nudging
it ready does, and every push after that builds too. Nothing here is untrusted on a private
repository, so the old "a maintainer must label it" gate was only costing a round trip.
`ci:build` survives as a "run it now" switch and can be applied at any time.

The App is still missing `pull_requests: write`, so it cannot apply that label itself. It only
matters for the marker on the pull request, never for the run.

Required status checks on the private repository are not enabled yet — the old jobs still run
first and nothing here should block a merge until the new path has a week of history.

## License

[MIT](./LICENSE)
