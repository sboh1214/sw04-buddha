import { fork } from 'node:child_process';
import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

type Reply = { id: number; data?: unknown; error?: string };

/** One market the fixture makes: as the spec's admin, in its category, due a minute ago. */
export interface OpenHoldMarketInput {
  /** Its creator, submitter, approver and 담당 관리자: the spec's admin (`GET /me`'s id). */
  createdBy: string;
  /** The category of a draft the spec made, so the market sits with the spec's own. */
  categoryId: number;
  /** ASCII: `/markets/[slug]` does not reach a slug with Hangul in it. */
  slug: string;
  title: string;
  /** Its one tag, the spec's fresh one. */
  tag: string;
}

/**
 * The 공개 보류 markets a spec needs that no route makes (#406, ADR-0228), made in a native child
 * process (open-hold-fixture-worker.mjs) — the repository's way to reach a state neither the API
 * nor a browser can (seed-opening-fixture.ts, notification-fixture.ts): an approved 개장 예정
 * market whose 내용 버전 moved past its 승인 버전 (`forceVersion`, AC 1), a 개장 예정 market with no
 * liquidity setting (`noLiquidity`, AC 3) and one approved before #399 with no 승인 버전
 * (`versionlessApproval`, AC 5). The child is forked without Playwright's loader flags, so the
 * database graph stays out of Playwright's transformed module cache; it validates the database
 * URLs (`correctionFixtureUrls`) before it imports anything of the database or connects, and sends
 * back sanitised errors only. `close` ends the child (call it in a `finally`).
 */
export async function openHoldFixture({ operationTimeoutMs = 60_000 } = {}) {
  const urls = correctionFixtureUrls();
  const child = fork(
    require.resolve('./open-hold-fixture-worker.mjs'),
    ['open-hold-fixture-worker'],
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
      fail('Open-hold E2E fixture timed out');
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
  child.on('error', () => fail('Open-hold E2E fixture could not start'));
  child.on('exit', () => {
    fail('Open-hold E2E fixture exited');
    process.off('exit', kill);
  });
  const call = <T>(operation: string, args: Record<string, string | number> = {}) =>
    new Promise<T>((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        fail('Open-hold E2E fixture timed out');
        kill();
      }, operationTimeoutMs);
      calls.set(id, { resolve: (value) => resolve(value as T), reject, timer });
      child.send({ id, operation, args }, (error) => {
        if (error) {
          fail('Open-hold E2E fixture disconnected');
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
    forceVersion: (marketId: string) => call<{ version: number }>('forceVersion', { marketId }),
    noLiquidity: (input: OpenHoldMarketInput) =>
      call<{ id: string; slug: string }>('noLiquidity', { ...input }),
    versionlessApproval: (input: OpenHoldMarketInput) =>
      call<{ id: string; slug: string }>('versionlessApproval', { ...input }),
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
