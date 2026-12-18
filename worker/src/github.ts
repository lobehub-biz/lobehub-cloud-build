import type { Env } from './env';

const API = 'https://api.github.com';
// GitHub rejects requests without one; the fetch API does not add it.
const HEADERS = {
  accept: 'application/vnd.github+json',
  'user-agent': 'lobehub-cloud-relay',
  'x-github-api-version': '2022-11-28',
} as const;

const b64url = (input: ArrayBuffer | string) => {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};

const pemToKey = (pem: string) => {
  // WebCrypto has no `pkcs1` import format, so the secret must hold the PKCS#8 form GitHub's
  // PKCS#1 download converts to: `openssl pkcs8 -topk8 -nocrypt -in key.pem`. A PKCS#1 secret
  // fails here with "Unrecognized key import format".
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replaceAll(/\s/g, '');
  const raw = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', raw, { hash: 'SHA-256', name: 'RSASSA-PKCS1-v1_5' }, false, ['sign']);
};

/** App JWT, 9 minutes, backdated 60s for clock skew. */
async function appJwt(env: Env): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: env.APP_ID }));
  const sig = await crypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    await pemToKey(env.APP_PRIVATE_KEY),
    new TextEncoder().encode(`${head}.${body}`),
  );
  return `${head}.${body}.${b64url(sig)}`;
}

/** Installation token narrowed to one repository and the permissions a step needs. */
export async function installToken(
  env: Env,
  repo: string,
  permissions: Record<string, string>,
  knownInstallationId?: number,
): Promise<string> {
  const jwt = await appJwt(env);
  // The webhook payload carries the installation id; only look it up when it is missing.
  let id = knownInstallationId;
  if (!id) {
    const installation = await fetch(`${API}/repos/${repo}/installation`, {
      headers: { ...HEADERS, authorization: `Bearer ${jwt}` },
    });
    if (!installation.ok) throw new Error(`installation lookup failed: ${installation.status}`);
    id = ((await installation.json()) as { id: number }).id;
  }
  const token = await fetch(`${API}/app/installations/${id}/access_tokens`, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
    body: JSON.stringify({ permissions, repositories: [repo.split('/')[1]] }),
  });
  if (!token.ok) throw new Error(`token exchange failed: ${token.status} ${await token.text()}`);

  return ((await token.json()) as { token: string }).token;
}

export interface CheckInput {
  conclusion?: 'success' | 'failure' | 'cancelled';
  status?: 'in_progress' | 'completed';
  detailsUrl?: string;
  summary: string;
  title: string;
}

export async function createCheck(env: Env, token: string, sha: string, name: string, input: CheckInput) {
  const response = await fetch(`${API}/repos/${env.PRIVATE_REPO}/check-runs`, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      name,
      head_sha: sha,
      status: input.status ?? 'completed',
      ...(input.conclusion ? { conclusion: input.conclusion } : {}),
      details_url: input.detailsUrl,
      output: { title: input.title, summary: input.summary },
    }),
  });
  if (!response.ok) throw new Error(`check run failed: ${response.status} ${await response.text()}`);
  return ((await response.json()) as { id: number }).id;
}

/**
 * Closes a check by name, whether or not the relay pre-created it. Used by the watchdog, which
 * cannot know the id it needs: the workflow normally closes the same check itself.
 */
export async function closeCheck(env: Env, token: string, sha: string, name: string, input: CheckInput) {
  const headers = { ...HEADERS, authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const found = await fetch(
    `${API}/repos/${env.PRIVATE_REPO}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&per_page=1`,
    { headers },
  );
  const id = ((await found.json()) as { check_runs?: { id: number }[] }).check_runs?.[0]?.id;
  const body = JSON.stringify({
    name,
    head_sha: sha,
    status: 'completed',
    conclusion: input.conclusion,
    ...(input.detailsUrl ? { details_url: input.detailsUrl } : {}),
    output: { title: input.title, summary: input.summary },
  });
  const response = id
    ? await fetch(`${API}/repos/${env.PRIVATE_REPO}/check-runs/${id}`, { method: 'PATCH', headers, body })
    : await fetch(`${API}/repos/${env.PRIVATE_REPO}/check-runs`, { method: 'POST', headers, body });
  if (!response.ok) throw new Error(`check close failed: ${response.status} ${await response.text()}`);
}

/** True while a dispatched run for this commit still queued or running. */
export async function runActive(env: Env, token: string, sha: string) {
  const response = await fetch(
    `${API}/repos/${env.PRIVATE_REPO}/actions/runs?head_sha=${sha}&event=repository_dispatch&per_page=100`,
    { headers: { ...HEADERS, authorization: `Bearer ${token}` } },
  );
  if (!response.ok) return false;
  const { workflow_runs } = (await response.json()) as { workflow_runs?: { status: string }[] };
  return (workflow_runs ?? []).some((run) => run.status === 'queued' || run.status === 'in_progress');
}

export async function addLabel(env: Env, token: string, issue: number, label: string) {
  const response = await fetch(`${API}/repos/${env.PRIVATE_REPO}/issues/${issue}/labels`, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ labels: [label] }),
  });
  // A missing label only costs the next event its gate, so it must not fail the webhook.
  if (!response.ok) console.log(`label failed: ${response.status} ${await response.text()}`);
}

export async function dispatch(env: Env, token: string, payload: Record<string, unknown>) {
  const response = await fetch(`${API}/repos/${env.MIRROR_REPO}/dispatches`, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${token}` },
    body: JSON.stringify({ event_type: 'build', client_payload: payload }),
  });
  if (!response.ok) throw new Error(`dispatch failed: ${response.status} ${await response.text()}`);
}
