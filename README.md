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
2. the pull request it came from must carry the `ci:build` label.

An internal author's pull request gets that label automatically. An external fork gets it only when a
maintainer adds it, which is what authorises the run and, with it, the secrets the build sees.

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

## Status

Stage 0: skeleton only. The dispatched workflow currently echoes its payload and does no real work.

## License

[MIT](./LICENSE)
