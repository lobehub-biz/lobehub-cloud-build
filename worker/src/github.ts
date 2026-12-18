import type { Env } from './env';

const API = 'https://api.github.com';

const b64url = (input: ArrayBuffer | string) => {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};

const pemToKey = (pem: string) => {
  // GitHub hands out PKCS#1 ("BEGIN RSA PRIVATE KEY"); WebCrypto needs to be told which.
  const format = pem.includes('BEGIN RSA PRIVATE KEY') ? 'pkcs1' : 'pkcs8';
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, '')
    .replace(/-----END [^-]+-----/, '')
    .replaceAll(/\s/g, '');
  const raw = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey(format, raw, { hash: 'SHA-256', name: 'RSASSA-PKCS1-v1_5' }, false, ['sign']);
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
export async function installToken(env: Env, repo: string, permissions: Record<string, string>): Promise<string> {
  const jwt = await appJwt(env);
  const installation = await fetch(`${API}/repos/${repo}/installation`, {
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${jwt}` },
  });
  if (!installation.ok) throw new Error(`installation lookup failed: ${installation.status}`);

  const { id } = (await installation.json()) as { id: number };
  const token = await fetch(`${API}/app/installations/${id}/access_tokens`, {
    method: 'POST',
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ permissions, repositories: [repo.split('/')[1]] }),
  });
  if (!token.ok) throw new Error(`token exchange failed: ${token.status}`);

  return ((await token.json()) as { token: string }).token;
}

export interface CheckInput {
  conclusion: 'success' | 'failure' | 'cancelled';
  detailsUrl?: string;
  summary: string;
  title: string;
}

export async function createCheck(env: Env, token: string, sha: string, name: string, input: CheckInput) {
  const response = await fetch(`${API}/repos/${env.PRIVATE_REPO}/check-runs`, {
    method: 'POST',
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      name,
      head_sha: sha,
      status: 'completed',
      conclusion: input.conclusion,
      details_url: input.detailsUrl,
      output: { title: input.title, summary: input.summary },
    }),
  });
  if (!response.ok) throw new Error(`check run failed: ${response.status} ${await response.text()}`);
  return ((await response.json()) as { id: number }).id;
}

export async function addLabel(env: Env, token: string, issue: number, label: string) {
  await fetch(`${API}/repos/${env.PRIVATE_REPO}/issues/${issue}/labels`, {
    method: 'POST',
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ labels: [label] }),
  });
}

export async function dispatch(env: Env, token: string, payload: Record<string, unknown>) {
  const response = await fetch(`${API}/repos/${env.MIRROR_REPO}/dispatches`, {
    method: 'POST',
    headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ event_type: 'build', client_payload: payload }),
  });
  if (!response.ok) throw new Error(`dispatch failed: ${response.status} ${await response.text()}`);
}
