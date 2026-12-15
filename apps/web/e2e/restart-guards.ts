import { lookup } from 'node:dns/promises';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import type { FullConfig } from '@playwright/test';
import { checkLocalOrigin } from './latency/setup';
import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

export const webDir = path.resolve(__dirname, '..');

function origin(value: string) {
  checkLocalOrigin(value);
  const url = new URL(value);
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || Number(url.port) < 1024)
    throw new Error('Restart E2E requires explicit non-privileged local service ports');
  return url;
}

function guardStores() {
  const { appUrl, database } = correctionFixtureUrls();
  const ci =
    process.env.GITHUB_ACTIONS === 'true' && process.env.CI === 'true' && database === 'buddha';
  if (new URL(appUrl).username !== 'buddha_app' || (!ci && !database.startsWith('buddha_e2e_')))
    throw new Error('Restart E2E requires a dedicated app-role E2E database');
  const redis = process.env.REDIS_URL;
  if (!redis || redis !== process.env.TEST_REDIS_URL || !URL.canParse(redis))
    throw new Error('Restart E2E requires an explicit matching TEST_REDIS_URL');
  const url = new URL(redis);
  // Reject URL parameters (which can override connection options), socket paths,
  // the development service and a shared default Redis database.
  if (
    url.protocol !== 'redis:' ||
    redis !== `redis://${url.hostname}:${url.port}${url.pathname}` ||
    !['localhost', '127.0.0.1'].includes(url.hostname) ||
    url.search ||
    url.hash ||
    url.username ||
    url.password ||
    (ci
      ? url.port !== '6379' || !['', '/', '/0'].includes(url.pathname)
      : Number(url.port) < 6380 || !/^\/([1-9]|1[0-5])$/.test(url.pathname))
  )
    throw new Error('Restart E2E refuses a non-test Redis');
}

// Probe ownership again just before every start. Never adopt an already running
// service and never look up (or signal) a process by port.
export async function requireFreePort(url: URL) {
  // Fastify tolerates a failed secondary bind and the browser can prefer the
  // other address. A successful probe of the first DNS result is insufficient.
  const resolved = new Set(
    (await lookup(url.hostname, { all: true })).map(({ address }) => address),
  );
  const addresses = url.hostname === 'localhost' ? ['127.0.0.1', '::1'] : ['127.0.0.1'];
  if (!resolved.size || [...resolved].some((address) => !addresses.includes(address)))
    throw new Error('Restart E2E requires loopback addresses');
  for (const host of addresses) {
    await new Promise<void>((resolve, reject) => {
      const probe = createServer((socket) => socket.destroy());
      probe.once('error', (error: NodeJS.ErrnoException) => {
        // Allow a single-stack host only when DNS also omits that family.
        if (
          !resolved.has(host) &&
          (error.code === 'EAFNOSUPPORT' || error.code === 'EADDRNOTAVAIL')
        )
          return resolve();
        reject(new Error('Restart E2E requires unused service ports'));
      });
      probe.listen(Number(url.port), host, () => probe.close(() => resolve()));
    });
  }
}

export interface Stack {
  stopApiAndWorker: () => Promise<void>;
  startApi: () => Promise<void>;
  startWorker: () => Promise<void>;
  ensureApiForCleanup: () => Promise<void>;
}

// A test timeout can overlap a port probe, shutdown or readiness check.
// Wait through the entire operation, including disposal of a failed launch.
// Preserve the original failure for the caller and let cleanup retry safely.
export function restartLifecycle(actions: Stack): Stack {
  let pending = Promise.resolve();
  let cleaning = false;
  const enqueue = (action: () => Promise<void>) => {
    const running = pending.then(action);
    pending = running.catch(() => undefined);
    return running;
  };
  const duringTest = (action: () => Promise<void>) => () =>
    cleaning ? Promise.reject(new Error('Restart E2E cleanup already started')) : enqueue(action);
  return {
    stopApiAndWorker: duringTest(actions.stopApiAndWorker),
    startApi: duringTest(actions.startApi),
    startWorker: duringTest(actions.startWorker),
    ensureApiForCleanup() {
      cleaning = true;
      return enqueue(actions.ensureApiForCleanup);
    },
  };
}

export async function restartOrigins(config: FullConfig) {
  if (
    config.configFile !== path.join(webDir, 'playwright.restart.config.ts') ||
    config.workers !== 1 ||
    config.metadata.marketMakerProfile !== 'quotes'
  )
    throw new Error('Use only the dedicated, serial restart profile');
  guardStores();
  const env = process.env;
  const web = origin(env.E2E_BASE_URL ?? 'http://localhost:3000');
  const api = origin(env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000');
  const mail = origin(env.MAILPIT_URL ?? 'http://127.0.0.1:8025');
  const smtpHost = env.SMTP_HOST ?? 'localhost';
  const worker = origin(
    `http://${env.WORKER_HOST ?? 'localhost'}:${env.WORKER_HEALTH_PORT ?? '4100'}`,
  );
  if (
    !config.projects.every(({ use }) => origin(use.baseURL ?? '').origin === web.origin) ||
    origin(env.BETTER_AUTH_URL ?? 'http://localhost:3000').origin !== web.origin ||
    origin(env.WEB_ORIGIN ?? web.origin).origin !== web.origin ||
    web.hostname !== api.hostname ||
    (env.API_HOST ?? 'localhost') !== api.hostname ||
    (env.API_PORT ?? '4000') !== api.port ||
    !['localhost', '127.0.0.1'].includes(smtpHost) ||
    (env.SMTP_PORT ?? '1025') !== '1025' ||
    new Set([web.port, api.port, worker.port, mail.port, '1025']).size !== 5
  )
    throw new Error('Restart E2E requires separate local ports and matching app origins');

  // Rewrites in a restored Next build can point at yesterday's API even if the
  // runtime environment looks right. Check before starting Next or signing in.
  type Rewrite = { source: string; destination: string };
  const manifest = JSON.parse(
    await readFile(path.join(webDir, '.next/routes-manifest.json'), 'utf8'),
  ) as {
    rewrites: Record<string, Rewrite[]>;
  };
  const rewrites = Object.values(manifest.rewrites).flat();
  if (
    rewrites.length !== 1 ||
    rewrites[0]?.source !== '/api/:path*' ||
    rewrites[0].destination !== `${api.origin}/api/:path*`
  )
    throw new Error('Restart E2E requires a web build targeting this local test API');
  for (const url of [web, api, worker]) await requireFreePort(url);
  return { web, api, worker, mail, smtpHost };
}
