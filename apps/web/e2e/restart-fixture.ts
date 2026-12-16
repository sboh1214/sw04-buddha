import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import globalSetup from './global-setup';
import { test as base } from './helpers';
import {
  requireFreePort,
  restartLifecycle,
  restartOrigins,
  type Stack,
  webDir,
} from './restart-guards';
import { restartTtl } from './restart-ttl';

const run = promisify(execFile);

export type BotOrder = {
  id: string;
  status: string;
  outcome: string;
  side: string;
  price: number;
  remaining: number;
  strategy: string;
  deadline: string | null;
};
type Snapshot = { now: string; overlap: boolean; rows: BotOrder[] };

// The native reader also validates the connected DB, the app role and disabled
// feed collection before the first service may start. Never echo its stderr.
export async function botSnapshot(marketId: string): Promise<Snapshot>;
export async function botSnapshot(): Promise<null>;
export async function botSnapshot(marketId?: string): Promise<Snapshot | null> {
  try {
    const { stdout } = await run(
      process.execPath,
      [require.resolve('./restart-book.mjs'), 'restart-book', ...(marketId ? [marketId] : [])],
      { timeout: 15_000 },
    );
    return JSON.parse(stdout) as Snapshot | null;
  } catch {
    throw new Error('Restart E2E requires a migrated, isolated test DB with no enabled feeds');
  }
}

type Service = 'web' | 'api' | 'worker';

async function ready(url: URL, child?: ChildProcess, listening = () => true, timeout = 60_000) {
  const until = Date.now() + timeout;
  do {
    if (child && (child.exitCode !== null || child.signalCode !== null))
      throw new Error(`Restart E2E service exited before readiness on port ${url.port}`);
    if (!listening()) {
      await delay(100);
      continue;
    }
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(2_000),
    }).catch(() => null);
    await response?.body?.cancel();
    if (response?.ok) return;
    await delay(200);
  } while (Date.now() < until);
  throw new Error(`Restart E2E readiness timeout on port ${url.port}`);
}

function launch(
  name: Service,
  origins: Awaited<ReturnType<typeof restartOrigins>>,
  mediaDir: string,
) {
  const url = origins[name];
  const args =
    name === 'web'
      ? [
          require.resolve('next/dist/bin/next'),
          'start',
          '--hostname',
          url.hostname,
          '--port',
          url.port,
        ]
      : ['dist/main.js'];
  // Direct node children, never pnpm/shell wrappers or detached process groups.
  // Pinned test adapters also override any app-local dotenv files.
  const child = spawn(process.execPath, args, {
    cwd: path.join(webDir, '..', name),
    env: {
      ...process.env,
      NODE_ENV: name === 'web' ? 'production' : 'test',
      LOG_LEVEL: 'info',
      NEXT_TELEMETRY_DISABLED: '1',
      CLAUDE_FAKE_RESPONSES: 'true',
      ANTHROPIC_API_KEY: '',
      PAYMENT_PROVIDER: 'mock',
      SMS_PROVIDER: 'dev',
      MEDIA_STORAGE: 'local',
      MEDIA_LOCAL_DIR: mediaDir,
      AUTH_COOKIE_DOMAIN: '',
      E2E_BASE_URL: origins.web.origin,
      BETTER_AUTH_URL: origins.web.origin,
      WEB_ORIGIN: origins.web.origin,
      NEXT_PUBLIC_API_URL: origins.api.origin,
      API_HOST: origins.api.hostname,
      API_PORT: origins.api.port,
      WORKER_HOST: origins.worker.hostname,
      WORKER_HEALTH_PORT: origins.worker.port,
      MAILPIT_URL: origins.mail.origin,
      SMTP_HOST: origins.smtpHost,
      SMTP_PORT: '1025',
      SMTP_SECURE: 'false',
      SMTP_USER: '',
      SMTP_PASS: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      KAKAO_CLIENT_ID: '',
      KAKAO_CLIENT_SECRET: '',
      NAVER_CLIENT_ID: '',
      NAVER_CLIENT_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  // A successful HTTP probe alone could be a different process which won the
  // port race. Require this child's startup announcement too. Never log output.
  const marker = {
    web: 'Ready in',
    api: `API listening on ${url.origin}/api`,
    worker: 'worker ready',
  }[name];
  let listening = false;
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!listening && line.includes(marker)) listening = true;
  });
  const alive = () => child.exitCode === null && child.signalCode === null && !child.killed;
  const kill = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  process.once('exit', kill);
  const done = new Promise<void>((resolve) => {
    child.once('close', () => {
      process.off('exit', kill);
      resolve();
    });
  });
  const started = new Promise<void>((resolve, reject) => {
    child.once('spawn', resolve);
    child.once('error', () => reject(new Error(`Could not launch restart E2E ${name}`)));
  });
  const health = new URL({ api: '/api/health', worker: '/health', web: '/' }[name], url);
  return {
    alive,
    ready: (timeout?: number) => started.then(() => ready(health, child, () => listening, timeout)),
    async stop(crash = false) {
      if (crash) kill();
      else if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      const force = setTimeout(kill, 8_000);
      try {
        await done;
      } finally {
        clearTimeout(force);
      }
    },
  };
}

export const test = base.extend<{ activateTtl: () => Promise<void> }, { stack: Stack }>({
  // Fixture teardown has its own time budget, even when the test timed out
  // before the PATCH or approval returned. Keep both admin contexts alive.
  activateTtl: [
    async ({ stack, admin, secondAdmin }, provide, info) => {
      const ttl = await restartTtl(admin, secondAdmin);
      try {
        await provide(() => ttl.activate());
      } finally {
        await ttl
          .restore(() => stack.ensureApiForCleanup())
          .catch((error: unknown) => {
            if (info.status === 'passed') throw error;
            info.annotations.push({
              type: 'cleanup',
              description: 'Restart TTL restoration failed. Discard this isolated fixture.',
            });
          });
      }
    },
    { timeout: 90_000 },
  ],
  // Worker-scoped and automatic so that even the reviewer fixture signs in only
  // after the owned stack and the normal two-admin global setup are ready.
  stack: [
    async ({ browserName }, provide, info) => {
      if (browserName !== 'chromium') throw new Error('Restart E2E requires the Chromium runtime');
      const origins = await restartOrigins(info.config);
      await botSnapshot();
      await ready(new URL('/readyz', origins.mail));
      const media = await mkdtemp(path.join(tmpdir(), 'buddha-restart-'));
      const owned = new Map<Service, ReturnType<typeof launch>>();
      let closing = false;
      const start = async (name: Service, timeout?: number) => {
        if (owned.has(name)) throw new Error(`Restart E2E already owns ${name}`);
        const url = origins[name];
        await requireFreePort(url);
        if (closing) throw new Error('Restart E2E is closing');
        const child = launch(name, origins, media);
        owned.set(name, child);
        try {
          await child.ready(timeout);
        } catch (error) {
          await child.stop();
          owned.delete(name);
          throw error;
        }
      };
      try {
        await start('api');
        await start('worker');
        await start('web');
        // CI verifies the Linux font fallback. On macOS the clean theme uses Apple fonts.
        if (process.platform !== 'darwin') {
          await run(process.execPath, [require.resolve('./verify-runtime.mjs')], {
            timeout: 90_000,
          });
        }
        await globalSetup(info.config);
        await provide(
          restartLifecycle({
            async stopApiAndWorker() {
              // Abrupt transport loss, not a Socket.IO server-initiated disconnect.
              await Promise.all([owned.get('api')!.stop(true), owned.get('worker')!.stop()]);
              owned.delete('api');
              owned.delete('worker');
            },
            // Leave enough of the teardown budget for a failed restart, its
            // disposal, a fresh API launch and the version-checked TTL restore.
            startApi: () => start('api', 20_000),
            startWorker: () => start('worker', 20_000),
            async ensureApiForCleanup() {
              if (!owned.get('web')?.alive()) throw new Error('Restart E2E no longer owns web');
              if (!owned.get('api')?.alive()) {
                owned.delete('api');
                await start('api', 15_000);
              }
              if (!owned.get('web')?.alive() || !owned.get('api')?.alive())
                throw new Error('Restart E2E cannot verify cleanup ownership');
            },
          }),
        );
      } finally {
        closing = true;
        await Promise.all([...owned.values()].map((child) => child.stop()));
        await rm(media, { recursive: true, force: true });
      }
    },
    { scope: 'worker', auto: true, timeout: 420_000 },
  ],
});
