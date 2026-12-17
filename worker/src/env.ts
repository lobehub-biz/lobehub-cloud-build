export interface Env {
  ALLOWED_ACTORS: string;
  APP_ID: string;
  APP_PRIVATE_KEY: string;
  DAILY_CAP: string;
  GH_WEBHOOK_SECRET: string;
  KV: KVNamespace;
  LOGS: R2Bucket;
  MIRROR_REPO: string;
  PRIVATE_REPO: string;
  RELAY_SECRET: string;
  ROOMS: DurableObjectNamespace<import('./room').LogRoom>;
  VIEWER_BASE: string;
  WATCHDOG: Queue<WatchdogMessage>;
}

export interface WatchdogMessage {
  job: string;
  pr: number | null;
  sha: string;
}

export const JOBS = ['web-build', 'size-gate'] as const;
export type Job = (typeof JOBS)[number];

export const LABEL = 'ci:build';
export const WATCHDOG_SECONDS = 20 * 60;
export const VIEWER_TTL_SECONDS = 60 * 60;
