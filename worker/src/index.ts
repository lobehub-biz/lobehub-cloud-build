import { dispatchSignature, hmac, logSignature, timingSafeEqual, verifyGithub } from './crypto';
import { JOBS, LABEL, WATCHDOG_SECONDS, type Env, type Job } from './env';
import { addLabel, createCheck, dispatch, installToken } from './github';
import { viewerPage } from './viewer';

export { LogRoom } from './room';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const text = (body: string, status: number) => new Response(body, { status });

const checkName = (job: string) => `relay / ${job}`;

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
    if (url.pathname.startsWith('/watch/')) return watch(url, env, request);
    if (url.pathname.startsWith('/v/')) return view(url, env);
    if (url.pathname.startsWith('/a/')) return archive(url, env);

    return text('not found', 404);
  },

  /**
   * Watchdog. A run that never reports keeps its pull request pending forever, so the queue
   * message writes the failure the workflow could not.
   */
  async queue(batch: MessageBatch<{ job: Job; pr: number | null; sha: string }>, env: Env) {
    for (const message of batch.messages) {
      const { job, pr, sha } = message.body;
      if (!(await env.KV.get(`done:${sha}:${job}`))) {
        const token = await installToken(env, env.PRIVATE_REPO, { checks: 'write' });
        await createCheck(env, token, sha, checkName(job), {
          conclusion: 'failure',
          title: `${job} timed out`,
          summary: `No result after ${WATCHDOG_SECONDS / 60} minutes. The mirror repository may be down, or the run never reached its reporting step.${pr ? ` PR #${pr} can be merged past this once investigated.` : ''}`,
        });
      }
      message.ack();
    }
  },
};

async function webhook(request: Request, env: Env): Promise<Response> {
  const raw = await request.text();
  if (!(await verifyGithub(raw, request.headers.get('x-hub-signature-256'), env.GH_WEBHOOK_SECRET))) {
    return text('bad signature', 401);
  }

  const event = request.headers.get('x-github-event');
  if (event !== 'pull_request' && event !== 'push') return text('', 204);

  const body = await request.json<Record<string, any>>();
  if (body.repository?.full_name !== env.PRIVATE_REPO) return text('', 204);

  const pr = body.pull_request;
  if (pr) {
    if (!['opened', 'synchronize', 'reopened', 'labeled', 'unlabeled'].includes(body.action)) return text('', 204);
    if (pr.draft) return text('', 204);
    if (pr.base?.ref !== 'main') return text('', 204);

    const labelled = (pr.labels ?? []).some((label: { name: string }) => label.name === LABEL);
    const internal = env.ALLOWED_ACTORS.split(',').map((actor) => actor.trim()).includes(body.sender.login);

    if (!labelled) {
      // An internal author's pull request earns the label; a fork's waits for a maintainer.
      if (!internal) return text('', 204);
      await addLabel(env, await installToken(env, env.PRIVATE_REPO, { issues: 'write' }), pr.number, LABEL);
    }
  } else if (body.ref !== 'refs/heads/main') {
    return text('', 204);
  }

  // One counter per day: the shape of an abusive account is a lot of runs, not deep ones.
  const day = new Date().toISOString().slice(0, 10);
  const used = Number((await env.KV.get(`quota:${day}`)) ?? 0);
  if (used >= Number(env.DAILY_CAP)) return text('daily cap reached', 429);
  await env.KV.put(`quota:${day}`, String(used + 1), { expirationTtl: 172_800 });

  const sha: string = pr?.head.sha ?? body.after;
  const number: number | null = pr?.number ?? null;
  const base: string | null = pr?.base?.ref ?? null;
  const token = await installToken(env, env.MIRROR_REPO, { contents: 'write' });

  for (const job of JOBS) {
    const ts = String(Date.now());
    const key = `logs/${job}/${sha}-${ts}-${crypto.randomUUID()}`;
    await dispatch(env, token, {
      job,
      key,
      base,
      pr: number,
      sha,
      ts,
      sig: await dispatchSignature(sha, job, ts, env.RELAY_SECRET),
    });
    await env.WATCHDOG.send({ job, pr: number, sha }, { delaySeconds: WATCHDOG_SECONDS });
  }

  return text('', 202);
}

async function ingest(request: Request, url: URL, env: Env): Promise<Response> {
  const key = url.pathname.slice('/ingest/'.length);
  const expected = await hmac(key, env.RELAY_SECRET);
  if (!timingSafeEqual(expected, request.headers.get('x-ingest-sig') ?? '')) return text('bad signature', 403);

  return env.ROOMS.get(env.ROOMS.idFromName(key)).fetch(new Request(`https://room/${key}`, request));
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

async function watch(url: URL, env: Env, request: Request): Promise<Response> {
  const key = await signed(url, env);
  if (!key) return text('bad signature or expired', 403);

  return env.ROOMS.get(env.ROOMS.idFromName(key)).fetch(new Request(`https://room/${key}`, request));
}

async function view(url: URL, env: Env): Promise<Response> {
  const key = await signed(url, env);
  if (!key) return text('bad signature or expired', 410);

  const [, job, run] = key.split('/');
  return new Response(
    viewerPage({
      job,
      run,
      socketPath: `/watch/${key}?exp=${url.searchParams.get('exp')}&sig=${url.searchParams.get('sig')}`,
      archivePath: `/a/${key}?exp=${url.searchParams.get('exp')}&sig=${url.searchParams.get('sig')}`,
    }),
    {
      headers: {
        'cache-control': 'private, max-age=60',
        'content-type': 'text/html; charset=utf-8',
        'x-robots-tag': 'noindex',
      },
    },
  );
}

async function archive(url: URL, env: Env): Promise<Response> {
  const key = await signed(url, env);
  if (!key) return text('bad signature or expired', 410);

  const object = await env.LOGS.get(key);
  if (!object) return text('gone', 404);

  return new Response(object.body, {
    headers: {
      'cache-control': 'private, max-age=3600',
      'content-encoding': 'gzip',
      'content-type': 'text/plain; charset=utf-8',
      'x-robots-tag': 'noindex',
      'content-disposition': `attachment; filename="${key.split('/').pop()}.log.gz"`,
    },
  });
}
