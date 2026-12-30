import { fork } from 'node:child_process';
import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

type Reply = { id: number; data?: unknown; error?: string };

/** One seed draft (ADR-0227) as `seedDraft` makes it. */
export interface SeedDraftInput {
  /** The seed admin it names as its creator: the spec's admin (`GET /me`'s id). */
  createdBy: string;
  /** A sub-category the spec made, so the screen narrowed to its parent counts these alone. */
  categoryId: number;
  /** Its close (ms): more than 48 hours ahead to be eligible, less to be `close_soon`. */
  closeAt: number;
  /** Its address, unique on the run's database. */
  slug: string;
  title: string;
}

/**
 * The seed's drafts a spec needs (ADR-0213, ADR-0227), made in a native child process
 * (seed-opening-fixture-worker.mjs) — the repository's way to reach a state neither the API nor a
 * browser can (notification-fixture.ts, reconciliation-correction-fixture.ts): no route makes a
 * draft whose status event is the seed's insert. The child is forked without Playwright's loader
 * flags, so the database graph stays out of Playwright's transformed module cache; it validates the
 * database URLs (`correctionFixtureUrls`) before it imports anything of the database or connects,
 * connects with the app URL alone, and sends back sanitised errors only.
 *
 * `seedDraft` answers the market's id and slug. `close` ends the child (call it in a `finally`).
 */
export async function seedOpeningFixture({ operationTimeoutMs = 60_000 } = {}) {
  const urls = correctionFixtureUrls();
  const child = fork(
    require.resolve('./seed-opening-fixture-worker.mjs'),
    ['seed-opening-fixture-worker'],
    {
      // Do not inherit Playwright's loader flags. Credentials remain in the child environment.
      execArgv: [],
      env: {
        ...process.env,
        DATABASE_URL: urls.appUrl,
        DATABASE_MIGRATE_URL: urls.migrateUrl,
      },
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    },
  );
  let nextId = 0;
  let closing = false;
  const calls = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();
  const kill = () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGTERM');
    const forced = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 1_000);
    forced.unref();
  };
  process.once('exit', kill);
  const fail = (message: string) => {
    for (const call of calls.values()) {
      clearTimeout(call.timer);
      call.reject(new Error(message));
    }
    calls.clear();
  };
  const boot = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      fail('Seed-opening E2E fixture timed out');
      kill();
    }, operationTimeoutMs);
    calls.set(0, { resolve: () => resolve(), reject, timer });
  });
  child.on('message', (reply: Reply) => {
    const call = calls.get(reply.id);
    if (!call) return;
    calls.delete(reply.id);
    clearTimeout(call.timer);
    if (reply.error) call.reject(new Error(reply.error));
    else call.resolve(reply.data);
  });
  // The worker returns sanitized operation errors over IPC; stderr is never echoed with env data.
  child.stderr?.resume();
  child.on('error', () => fail('Seed-opening E2E fixture could not start'));
  child.on('exit', () => {
    fail('Seed-opening E2E fixture exited');
    process.off('exit', kill);
  });
  const call = <T>(operation: string, args: Record<string, string | number> = {}) =>
    new Promise<T>((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        fail('Seed-opening E2E fixture timed out');
        kill();
      }, operationTimeoutMs);
      calls.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      child.send({ id, operation, args }, (error) => {
        if (error) {
          fail('Seed-opening E2E fixture disconnected');
          kill();
        }
      });
    });
  try {
    await boot;
    await call('ready');
  } catch (error) {
    kill();
    process.off('exit', kill);
    throw error;
  }
  return {
    seedEvidence: () => call<null>('seedEvidence'),
    seedDraft: (input: SeedDraftInput) =>
      call<{ id: string; slug: string }>('seedDraft', { ...input }),
    async close() {
      if (closing) return;
      closing = true;
      try {
        await call('close');
      } finally {
        kill();
        process.off('exit', kill);
      }
    },
  };
}
