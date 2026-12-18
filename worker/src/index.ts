import { dispatchSignature, hmac, logSignature, timingSafeEqual, verifyGithub } from './crypto';
import { DEFAULT_JOBS, JOBS_KEY, LABEL, WATCHDOG_RETRY_SECONDS, WATCHDOG_SECONDS, WATCHDOG_TRIES, type Env, type JobSpec, type WatchdogMessage } from './env';
import { addLabel, closeCheck, createCheck, dispatch, installToken } from './github';
import { viewer } from './viewer';

export { LogRoom } from './room';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const text = (body: string, status: number) => new Response(body, { status });

/** A job may pin its check name, because a required-check ruleset matches the name, not the id. */
const checkName = (job: string, pinned?: string) => pinned ?? `relay / ${job}`;

/** Signature check shared by ingest, viewer and archive. */
async function signed(url: URL, env: Env) {
  const key = url.pathname.replace(/^\/(?:v|a|watch)\//, '');
  const exp = Number(url.searchParams.get('exp') ?? 0);
  if (!key) return null;
  if (exp && Date.now() / 1000 > exp) return null;
  return timingSafeEqual(await logSignature(key, exp, env.RELAY_SECRET), url.searchParams.get('sig') ?? '') ? key : null;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') return json({ ok: true });
    if (url.pathname === '/webhook' && request.method === 'POST') return webhook(request, env);

    if (url.pathname.startsWith('/ingest/')) return ingest(request, url, env);
    if (url.pathname.startsWith('/put/')) return put(request, url, env);
    if (url.pathname.startsWith('/done/')) return done(request, url, env);
    if (url.pathname.startsWith('/started/')) return started(request, url, env);
    if (url.pathname.startsWith('/scope/')) return scope(request, url, env);
    if (url.pathname.startsWith('/watch/')) return watch(url, env, request);
    if (url.pathname.startsWith('/v/')) return view(url, env);
    if (url.pathname.startsWith('/a/')) return archive(url, env);

    return text('not found', 404);
  },

  /**
   * Watchdog. A run that never reports keeps its pull request pending forever, so the queue
   * message writes the failure the workflow could not.
   */
  async queue(batch: MessageBatch<WatchdogMessage>, env: Env) {
    for (const message of batch.messages) {
      const body = message.body;
      const { job, pr, sha } = body;

      if (await env.KV.get(`done:${sha}:${job}`)) {
        message.ack();
        continue;
      }

      // A queued runner is not a stuck one, and an org can queue for a long time, so the first
      // deadline only starts a countdown instead of reporting. Both states are named separately
      // because they are fixed differently: one by freeing runners, the other by reading logs.
      if (body.tries < WATCHDOG_TRIES) {
        await env.WATCHDOG.send({ ...body, tries: body.tries + 1 }, { delaySeconds: WATCHDOG_RETRY_SECONDS });
        message.ack();
        continue;
      }

      const ranAtAll = await env.KV.get(`started:${sha}:${job}`);
      const token = await installToken(env, body.repo, { checks: 'write' });
      await closeCheck(env, token, body.repo, sha, checkName(job, body.name), {
        conclusion: 'failure' as const,
        title: `${job} timed out`,
        summary: [
          ranAtAll
            ? 'The run started but never reached its reporting step.'
            : 'No runner picked the job up at all — the queue is the thing to look at.',
          `Waited ${(WATCHDOG_SECONDS + WATCHDOG_TRIES * WATCHDOG_RETRY_SECONDS) / 60} minutes.`,
          pr ? `PR #${pr} can be merged past this once investigated.` : '',
        ]
          .filter(Boolean)
          .join(' '),
        },
        body.key,
      );
      message.ack();
    }
  },
};

const empty = () => new Response(null, { status: 204 });

async function webhook(request: Request, env: Env): Promise<Response> {
  const raw = await request.text();
  if (!(await verifyGithub(raw, request.headers.get('x-hub-signature-256'), env.GH_WEBHOOK_SECRET))) {
    return text('bad signature', 401);
  }

  const event = request.headers.get('x-github-event');
  if (event !== 'pull_request' && event !== 'push') return empty();

  const body = JSON.parse(raw) as Record<string, any>;
  if (body.repository?.full_name !== env.PRIVATE_REPO) return empty();

  const pr = body.pull_request;
  if (pr) {
    if (!['opened', 'synchronize', 'reopened', 'ready_for_review', 'labeled', 'unlabeled'].includes(body.action)) {
      return empty();
    }
    if (pr.base?.ref !== 'main') return empty();

    // The label is a "run it now" switch, not an approval: nothing here is untrusted on a
    // private repository. Drafts are the only thing held back, until they are marked ready.
    const forced = body.action === 'labeled' && body.label?.name === LABEL;
    if (body.action === 'unlabeled') return empty();
    if (pr.draft && !forced) return empty();

    // Best effort: the label is also the marker a later event reads. A missing permission only
    // costs that marker, never the run.
    if (!(pr.labels ?? []).some((label: { name: string }) => label.name === LABEL)) {
      try {
        await addLabel(env, await installToken(env, env.PRIVATE_REPO, { issues: 'write' }, body.installation?.id), pr.number, LABEL);
      } catch {
        /* advisory only */
      }
    }
  } else if (body.ref !== 'refs/heads/main') {
    return empty();
  }

  // One counter per day: the shape of an abusive account is a lot of runs, not deep ones.
  const day = new Date().toISOString().slice(0, 10);
  const used = Number((await env.KV.get(`quota:${day}`)) ?? 0);
  if (used >= Number(env.DAILY_CAP)) return text('daily cap reached', 429);
  await env.KV.put(`quota:${day}`, String(used + 1), { expirationTtl: 172_800 });

  const sha: string = pr?.head.sha ?? body.after;
  const number: number | null = pr?.number ?? null;
  const base: string | null = pr?.base?.ref ?? null;
  const token = await installToken(env, env.MIRROR_REPO, { contents: 'write' }, body.installation?.id);

  const jobs = await env.KV.get<JobSpec[]>(JOBS_KEY, 'json').catch(() => null);
  const specs = jobs?.length ? jobs : DEFAULT_JOBS;

  for (const spec of specs) {
    const { id: job, repo } = spec;
    // The checks token differs per repository, so it is issued once per job's repo.
    const checks = await installToken(env, repo, { checks: 'write' }, body.installation?.id);
    const ts = String(Date.now());
    const key = `logs/${job}/${sha}-${ts}-${crypto.randomUUID()}`;

    // The check exists before the run does, so its details link works while the log is still
    // being written. The workflow only updates this same run afterwards.
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const detailsUrl = `${env.VIEWER_BASE}/v/${key}?exp=${exp}&sig=${await logSignature(key, exp, env.RELAY_SECRET)}`;
    await createCheck(env, checks, repo, sha, checkName(job, spec.name), {
      detailsUrl,
      status: 'in_progress',
      summary: `\`${sha}\`${number ? ` · #${number}` : ''}`,
      title: 'running',
    });

    // One nested object: `client_payload` accepts at most ten top-level properties.
    await dispatch(env, token, {
      key,
      sig: await dispatchSignature(repo, sha, job, ts, env.RELAY_SECRET),
      ctx: {
        job,
        repo,
        script: spec.script ?? job,
        name: spec.name ?? '',
        args: spec.args ?? '',
        base,
        baseSha: pr?.base?.sha ?? null,
        headRef: pr?.head?.ref ?? null,
        pr: number,
        sha,
        ts,
      },
    });
    await env.WATCHDOG.send(
      { job, name: spec.name, repo, key, pr: number, sha, tries: 0 },
      { delaySeconds: spec.timeout ?? WATCHDOG_SECONDS },
    );
  }

  return text('', 202);
}

async function ingest(request: Request, url: URL, env: Env): Promise<Response> {
  const key = url.pathname.slice('/ingest/'.length);
  const expected = await hmac(key, env.RELAY_SECRET);
  if (!timingSafeEqual(expected, request.headers.get('x-ingest-sig') ?? '')) return text('bad signature', 403);

  // Forwarded as-is: rebuilding the Request drops the URL's `from` and can break the upgrade.
  return env.ROOMS.get(env.ROOMS.idFromName(key)).fetch(request);
}

/** Archive upload through the worker, so the workflow holds no R2 credential. */
async function put(request: Request, url: URL, env: Env): Promise<Response> {
  const key = url.pathname.slice('/put/'.length);
  if (!timingSafeEqual(await hmac(key, env.RELAY_SECRET), request.headers.get('x-ingest-sig') ?? '')) {
    return text('bad signature', 403);
  }
  await env.LOGS.put(key, request.body, {
    httpMetadata: {
      contentType: url.searchParams.get('type') ?? 'application/gzip',
      contentEncoding: 'gzip',
    },
  });
  return json({ key });
}

const marker = (key: string) => {
  const [, job, rest] = key.split('/');
  return { job, sha: (rest ?? '').split('-')[0] };
};

/**
 * The workflow calls this from its first step. A queued runner reports nothing, so a missing
 * marker is how the watchdog tells "still waiting for a runner" from "started and stalled".
 */
async function started(request: Request, url: URL, env: Env): Promise<Response> {
  const key = url.pathname.slice('/started/'.length);
  if (!timingSafeEqual(await hmac(key, env.RELAY_SECRET), request.headers.get('x-ingest-sig') ?? '')) {
    return text('bad signature', 403);
  }
  const { job, sha } = marker(key);
  await env.KV.put(`started:${sha}:${job}`, '1', { expirationTtl: 86_400 });
  return text('ok', 200);
}

/**
 * Cross-job scratch: `pr-scope` writes what the later jobs need to decide, they read it. GitHub
 * job outputs do not survive into another run, and the log is not structured enough to parse.
 */
async function scope(request: Request, url: URL, env: Env): Promise<Response> {
  const sha = url.pathname.slice('/scope/'.length);
  if (!timingSafeEqual(await hmac(sha, env.RELAY_SECRET), request.headers.get('x-ingest-sig') ?? '')) {
    return text('bad signature', 403);
  }
  const object = `scopes/${sha}.json`;

  if (request.method === 'GET') {
    const body = await env.LOGS.get(object);
    return body ? new Response(body.body, { headers: { 'content-type': 'application/json' } }) : text('no scope', 404);
  }

  const value = JSON.stringify(await request.json());
  await env.LOGS.put(object, value, { httpMetadata: { contentType: 'application/json' } });
  return text('ok', 200);
}

/** The workflow calls this once the log is archived; the room then drops its ring. */
async function done(request: Request, url: URL, env: Env): Promise<Response> {
  const key = url.pathname.slice('/done/'.length);
  if (!timingSafeEqual(await hmac(key, env.RELAY_SECRET), request.headers.get('x-ingest-sig') ?? '')) {
    return text('bad signature', 403);
  }
  // The marker the watchdog reads. Key is `logs/<job>/<sha>-<ts>-<uuid>`.
  const { job, sha } = marker(key);
  if (job && sha) await env.KV.put(`done:${sha}:${job}`, '1', { expirationTtl: 86_400 });

  return env.ROOMS.get(env.ROOMS.idFromName(key)).fetch(new Request(`https://room/${key}/done`, { method: 'POST' }));
}

async function watch(url: URL, env: Env, request: Request): Promise<Response> {
  const key = await signed(url, env);
  if (!key) return text('bad signature or expired', 403);

  // Forwarded as-is: rebuilding the Request drops the URL's `from` and can break the upgrade.
  return env.ROOMS.get(env.ROOMS.idFromName(key)).fetch(request);
}

async function view(url: URL, env: Env): Promise<Response> {
  const key = await signed(url, env);
  if (!key) return text('bad signature or expired', 410);
  return viewer(key, url.search);
}

async function archive(url: URL, env: Env): Promise<Response> {
  const key = await signed(url, env);
  if (!key) return text('bad signature or expired', 410);

  const object = await env.LOGS.get(key);
  if (!object) return text('gone', 404);

  return new Response(object.body, {
    headers: {
      'cache-control': 'private, max-age=3600',
      'content-type': 'application/gzip',
      'x-robots-tag': 'noindex',
      'content-disposition': `attachment; filename="${key.split('/').pop()}.log.gz"`,
    },
  });
}
