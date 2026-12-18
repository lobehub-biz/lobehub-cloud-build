const encoder = new TextEncoder();

const toHex = (buf: ArrayBuffer) =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

const hmacKey = (secret: string) =>
  crypto.subtle.importKey('raw', encoder.encode(secret), { hash: 'SHA-256', name: 'HMAC' }, false, ['sign']);

export async function hmac(message: string, secret: string): Promise<string> {
  return toHex(await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(message)));
}

/** Length-independent compare: never short-circuit on the first differing byte. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** `X-Hub-Signature-256: sha256=<hex>` over the raw body. */
export async function verifyGithub(raw: string, header: string | null, secret: string): Promise<boolean> {
  if (!header?.startsWith('sha256=')) return false;
  return timingSafeEqual(await hmac(raw, secret), header.slice(7));
}

/** Dispatch signature: `sha.job.timestamp`, checked again inside the workflow. */
export const dispatchSignature = (repo: string, sha: string, job: string, ts: string, secret: string) =>
  hmac(`${repo}.${sha}.${job}.${ts}`, secret);

/** Log viewer signature: `<key>.<exp>`, so the key cannot be guessed and expires. */
export const logSignature = (key: string, exp: number, secret: string) => hmac(`${key}.${exp}`, secret);
