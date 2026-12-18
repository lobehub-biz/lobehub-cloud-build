export interface Env {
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
  name?: string;
  repo: string;
  key: string;
  pr: number | null;
  sha: string;
  tries: number;
}

/**
 * One entry per dispatched run. The list lives in KV under `jobs` rather than in code: jobs are
 * added per repository and change far more often than the worker does.
 */
export interface JobSpec {
  /** Unique per run; the log key and check name default to it. */
  id: string;
  /** Script under `.ci/jobs/` when it differs from the id (one script, several shards). */
  script?: string;
  /** Check name, when a required-check ruleset already matches one. Defaults to `relay / <id>`. */
  name?: string;
  /** Repo the job runs against, `owner/name`. */
  repo: string;
  /** Minutes before the watchdog starts its countdown; 0 keeps the default. */
  timeout?: number;
  /** Free-form argument passed to the script (a shard, for instance). */
  args?: string;
}

export const JOBS_KEY = 'jobs';
/** Used when KV has no list yet, so a fresh deployment still has something to run. */
export const DEFAULT_JOBS: JobSpec[] = [
  { id: 'web-build', repo: 'lobehub-biz/lobehub-cloud' },
  { id: 'size-gate', repo: 'lobehub-biz/lobehub-cloud' },
];

export const LABEL = 'ci:build';
export const WATCHDOG_SECONDS = 20 * 60;
/** Extra waits granted while the dispatch's run is still queued or running. */
export const WATCHDOG_RETRY_SECONDS = 10 * 60;
export const WATCHDOG_TRIES = 6;
export const VIEWER_TTL_SECONDS = 60 * 60;
