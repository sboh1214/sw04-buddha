import { type Db } from '@buddha/db';
import { pino } from 'pino';
import { describe, expect, it, vi, type Mock } from 'vitest';
import {
  CHECK_TICK_CHECK_TIMEOUT_MS,
  CHECK_TICK_INTERVAL_MS,
  CHECK_TICK_LEASE_TTL_MS,
  createCheckTick,
  systemCheckTickClock,
  type CheckTickCheck,
  type CheckTickClock,
  type CheckTickContext,
  type CheckTickOptions,
  type CheckTickReport,
} from './check-tick.js';
import { type LeaderLease } from './leader-lease.js';
import { type TickMarketSet } from './market-set.js';

/** Lets every promise chain started so far settle (none of them waits on a real timer). */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * The injectable clock of #416 AC1 (가짜 시계): time moves only by `advance`, which fires the
 * timers due on the way in order and lets the work each one starts settle before the next.
 */
class FakeClock implements CheckTickClock {
  private timers: { at: number; id: number; callback: () => void }[] = [];
  private ids = 0;
  time: number;
  constructor(start: number) {
    this.time = start;
  }
  now = () => this.time;
  setTimer = (callback: () => void, delayMs: number) => {
    const timer = { at: this.time + delayMs, id: ++this.ids, callback };
    this.timers.push(timer);
    return timer;
  };
  clearTimer = (handle: unknown) => {
    this.timers = this.timers.filter((timer) => timer !== handle);
  };
  /** A check's own wait on this clock, e.g. to take 1.5 seconds. */
  sleep = (ms: number) => new Promise<void>((resolve) => this.setTimer(resolve, ms));
  pending = () => this.timers.length;
  /** A blocked event loop: every timer armed so far fires `ms` late. */
  delayPending = (ms: number) => {
    for (const timer of this.timers) timer.at += ms;
  };
  async advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      await settle();
      const due = this.timers
        .filter((timer) => timer.at <= end)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!due) break;
      this.clearTimer(due);
      this.time = due.at;
      due.callback();
    }
    this.time = end;
    await settle();
  }
}

/** A database handle the tick must never touch: any use throws. */
const untouchableDb = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(`the database was used (${String(property)})`);
    },
  },
) as Db;

const set = (now: number, markets = 2): TickMarketSet => ({
  now: new Date(now),
  markets: Array.from({ length: markets }, (_, i) => ({
    id: `market-${i}`,
    status: 'open' as const,
    closeAt: new Date(now + 3_600_000),
    m15Rules: i === 0,
    runtime: {
      desiredEnabled: true,
      state: 'ready' as const,
      generation: 1n,
      completedGeneration: 1n,
      lastAttemptAt: new Date(now - 1_000),
      lastConfigVersion: 1,
    },
  })),
  botOrderCount: 0,
});

const LEVELS: Record<number, string> = { 20: 'debug', 30: 'info', 40: 'warn', 50: 'error' };

type FakeLease = {
  acquire: Mock<LeaderLease['acquire']>;
  release: Mock<LeaderLease['release']>;
};

const fakeLease = (holds: boolean): FakeLease => ({
  acquire: vi.fn(() => Promise.resolve(holds)),
  release: vi.fn(() => Promise.resolve()),
});

function harness(
  checks: CheckTickCheck[],
  overrides: Partial<CheckTickOptions> & { start?: number } = {},
) {
  const clock = new FakeClock(overrides.start ?? 10_250);
  const reports: CheckTickReport[] = [];
  const lines: { level: string; msg: string; obj: Record<string, unknown> }[] = [];
  const logger = pino(
    { level: 'debug' },
    {
      write: (line: string) => {
        const parsed = JSON.parse(line) as Record<string, unknown> & { level: number; msg: string };
        lines.push({ level: LEVELS[parsed.level]!, msg: parsed.msg, obj: parsed });
      },
    },
  );
  const load = vi.fn((_db: Db, _options: { botOrders: boolean }) =>
    Promise.resolve(set(clock.now())),
  );
  const lease = overrides.lease === undefined && checks.length > 0 ? fakeLease(true) : undefined;
  const tick = createCheckTick({
    checks,
    db: untouchableDb,
    logger,
    clock,
    loadMarketSet: load,
    onTick: (report) => reports.push(report),
    ...(lease ? { lease } : {}),
    ...overrides,
  });
  return { clock, tick, reports, lines, load, lease };
}

const recording = (name: string, calls: CheckTickContext[], extra: Partial<CheckTickCheck> = {}) =>
  ({
    name,
    run: vi.fn((context: CheckTickContext) => {
      calls.push(context);
      return Promise.resolve();
    }),
    ...extra,
  }) satisfies CheckTickCheck;

describe('the 1-second check tick (#416, ADR-0234)', () => {
  it('is the plan’s 1초, a code constant', () => {
    expect(CHECK_TICK_INTERVAL_MS).toBe(1_000);
  });

  it('ticks every second on the fake clock and calls each registered check once per tick (AC1)', async () => {
    const first: CheckTickContext[] = [];
    const second: CheckTickContext[] = [];
    const order: string[] = [];
    const checks = [recording('first', first), recording('second', second)];
    for (const check of checks) {
      const run = check.run;
      check.run = vi.fn(async (context: CheckTickContext) => {
        order.push(`${check.name}@${context.seq}`);
        await run(context);
      });
    }
    const { clock, tick, reports, load } = harness(checks);
    tick.start();
    // Started at 10.250 s: the first tick is the next whole second, then one a second.
    await clock.advance(749);
    expect(reports).toHaveLength(0);
    await clock.advance(1);
    expect(reports).toHaveLength(1);
    await clock.advance(9_000);
    expect(reports.map((r) => r.scheduledAt)).toEqual(
      Array.from({ length: 10 }, (_, i) => 11_000 + i * 1_000),
    );
    expect(reports.map((r) => r.seq)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(first.map((c) => c.seq)).toEqual(reports.map((r) => r.seq));
    expect(second.map((c) => c.seq)).toEqual(reports.map((r) => r.seq));
    expect(order.slice(0, 4)).toEqual(['first@1', 'second@1', 'first@2', 'second@2']);
    // One set read a tick, shared by the checks.
    expect(load).toHaveBeenCalledTimes(10);
    expect(first[0]!.markets).toBe(second[0]!.markets);
    expect(first[0]!.scheduledAt).toEqual(new Date(11_000));
    expect(first[0]!.markets).toHaveLength(2);
    await tick.stop();
  });

  it('keeps to the grid however long a tick under a second takes (drift)', async () => {
    const durations = [300, 990, 10, 700];
    let i = 0;
    const { clock, tick, reports } = harness([
      { name: 'slow', run: async () => clockRef.sleep(durations[i++ % durations.length]!) },
    ]);
    const clockRef = clock;
    tick.start();
    await clock.advance(10_000);
    expect(reports.map((r) => r.scheduledAt).slice(0, 8)).toEqual(
      Array.from({ length: 8 }, (_, k) => 11_000 + k * 1_000),
    );
    expect(tick.status()).toMatchObject({ overruns: 0, skippedTicks: 0 });
    // The tick of 20 s is still in its 990 ms: the stop waits for it.
    const stopped = tick.stop();
    await clock.advance(1_000);
    await stopped;
  });

  it('never runs two ticks at once: an overrun skips the seconds it passed (no pile-up)', async () => {
    let running = 0;
    let most = 0;
    let call = 0;
    const { clock, tick, reports, lines } = harness([
      {
        name: 'sometimes-slow',
        run: async () => {
          running += 1;
          most = Math.max(most, running);
          // The second tick takes 2.5 s: the ticks of 13 s and 14 s are skipped.
          if (++call === 2) await clockRef.sleep(2_500);
          running -= 1;
        },
      },
    ]);
    const clockRef = clock;
    tick.start();
    await clock.advance(8_000);
    expect(most).toBe(1);
    expect(reports.map((r) => r.scheduledAt)).toEqual([
      11_000, 12_000, 15_000, 16_000, 17_000, 18_000,
    ]);
    expect(reports[1]!.durationMs).toBe(2_500);
    expect(tick.status()).toMatchObject({ overruns: 1, skippedTicks: 2, ticks: 6 });
    // A tick exactly a second long is not an overrun of the next one: it runs at once.
    expect(lines.filter((l) => l.level === 'error')).toEqual([]);
    await tick.stop();
  });

  it('counts the seconds an overrun skips in its own minute’s summary, at the boundary too', async () => {
    let call = 0;
    const { clock, tick, reports, lines } = harness([
      {
        name: 'sixtieth-slow',
        run: async () => (++call === 60 ? clockRef.sleep(2_500) : undefined),
      },
    ]);
    const clockRef = clock;
    tick.start();
    // Ticks at 11 s to 70 s: the 60th, the minute's last, ends at 72.5 s and skips 71 s and 72 s.
    await clock.advance(750 + 59_000 + 2_500);
    const summaries = () => lines.filter((l) => l.msg === 'check tick summary');
    expect(summaries()).toHaveLength(1);
    expect(summaries()[0]).toMatchObject({
      level: 'warn',
      obj: { ticks: 60, overruns: 1, skippedTicks: 2 },
    });
    // The next minute (73 s to 132 s) is clean: quiet, nothing carried over into it.
    await clock.advance(60_000);
    expect(reports.slice(58, 61).map((r) => r.scheduledAt)).toEqual([69_000, 70_000, 73_000]);
    expect(summaries()).toHaveLength(2);
    expect(summaries()[1]).toMatchObject({
      level: 'debug',
      obj: { ticks: 60, overruns: 0, skippedTicks: 0 },
    });
    expect(tick.status()).toMatchObject({ ticks: 120, overruns: 1, skippedTicks: 2 });
    await tick.stop();
  });

  it('runs the next tick at once when one took exactly its second', async () => {
    let call = 0;
    const { clock, tick, reports } = harness([
      { name: 'one-second', run: async () => (++call === 1 ? clockRef.sleep(1_000) : undefined) },
    ]);
    const clockRef = clock;
    tick.start();
    await clock.advance(3_000);
    expect(reports.map((r) => r.scheduledAt)).toEqual([11_000, 12_000, 13_000]);
    expect(tick.status().skippedTicks).toBe(0);
    await tick.stop();
  });

  it('counts a late timer as an overrun on the grid, so every skipped second is explained', async () => {
    // No registered check, as in production now: the tick itself takes no time.
    const { clock, tick, reports, lines } = harness([]);
    tick.start();
    await clock.advance(750);
    expect(reports.map((r) => r.scheduledAt)).toEqual([11_000]);
    // The event loop blocks for 1.3 s: the timer of 12 s fires at 13.3 s.
    clock.delayPending(1_300);
    await clock.advance(3_000);
    expect(reports.map((r) => r.scheduledAt)).toEqual([11_000, 12_000, 14_000]);
    expect(reports[1]).toMatchObject({ lateMs: 1_300, durationMs: 0 });
    expect(tick.status()).toMatchObject({ overruns: 1, skippedTicks: 1 });
    // A tick that began 5 ms late and ran 998 ms ended after its second too.
    let calls = 0;
    const slow = harness([
      { name: 'almost', run: async () => (++calls === 2 ? slowClock.sleep(998) : undefined) },
    ]);
    const slowClock = slow.clock;
    slow.tick.start();
    await slow.clock.advance(750);
    slow.clock.delayPending(5);
    await slow.clock.advance(3_000);
    expect(slow.reports.map((r) => r.scheduledAt)).toEqual([11_000, 12_000, 14_000]);
    expect(slow.tick.status()).toMatchObject({ overruns: 1, skippedTicks: 1 });
    expect(lines.filter((l) => l.level === 'error')).toEqual([]);
    await tick.stop();
    await slow.tick.stop();
  });

  it('isolates a failing check: the others and the next ticks still run, logged once a minute', async () => {
    const after: CheckTickContext[] = [];
    let throws = 0;
    const { clock, tick, reports, lines } = harness([
      {
        name: 'throws',
        run: () => {
          throws += 1;
          // A synchronous throw, then rejections.
          if (throws === 1) throw new Error('sync boom');
          return Promise.reject(new Error('async boom'));
        },
      },
      recording('after', after),
    ]);
    tick.start();
    await clock.advance(70_000);
    expect(reports).toHaveLength(70);
    expect(after).toHaveLength(70);
    expect(reports.every((r) => r.checks[0]!.outcome === 'failed')).toBe(true);
    expect(reports.every((r) => r.checks[1]!.outcome === 'ok')).toBe(true);
    expect(tick.status().failures).toBe(70);
    const errors = lines.filter((l) => l.msg === 'check tick check failed');
    // The first, then one at the minute with the 59 in between counted.
    expect(errors.map((l) => l.obj.suppressedSinceLast)).toEqual([0, 59]);
    expect(errors[0]!.obj).toMatchObject({ check: 'throws', message: 'sync boom' });
    // The minute's summary says so at warn.
    expect(lines.some((l) => l.msg === 'check tick summary' && l.level === 'warn')).toBe(true);
    await tick.stop();
  });

  it('leaves a stuck check running and skips it until it finishes; the others go on', async () => {
    let release!: () => void;
    let calls = 0;
    const after: CheckTickContext[] = [];
    const { clock, tick, reports, lines } = harness([
      {
        name: 'stuck',
        run: () => {
          calls += 1;
          if (calls > 1) return Promise.resolve();
          return new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      },
      recording('after', after),
    ]);
    tick.start();
    await clock.advance(1_000);
    // The first tick waits CHECK_TICK_CHECK_TIMEOUT_MS for it, then calls the next check.
    expect(reports).toHaveLength(0);
    // The tick of 11 s began at 11 s; now is 11.25 s.
    await clock.advance(CHECK_TICK_CHECK_TIMEOUT_MS - 251);
    expect(reports).toHaveLength(0);
    await clock.advance(1);
    // It ended on the second of 16 s, which runs at once; the four before it were skipped.
    expect(reports.map((r) => r.scheduledAt)).toEqual([11_000, 16_000]);
    expect(reports[0]!.checks.map((c) => c.outcome)).toEqual(['timed_out', 'ok']);
    expect(after).toHaveLength(2);
    expect(lines.some((l) => l.msg.startsWith('check tick check timed out'))).toBe(true);
    await clock.advance(3_000);
    expect(reports.slice(1).map((r) => r.checks.map((c) => c.outcome))).toEqual([
      ['busy', 'ok'],
      ['busy', 'ok'],
      ['busy', 'ok'],
      ['busy', 'ok'],
    ]);
    expect(tick.status()).toMatchObject({
      failures: 1,
      skippedTicks: 4,
      overruns: 1,
      busy: ['stuck'],
      busySkips: 4,
    });
    expect(calls).toBe(1);
    release();
    await clock.advance(1_000);
    expect(reports.at(-1)!.checks.map((c) => c.outcome)).toEqual(['ok', 'ok']);
    expect(calls).toBe(2);
    expect(tick.status()).toMatchObject({ busy: [], busySkips: 4 });
    await tick.stop();
  });

  it('keeps a check stuck past its timeout in sight: every minute it stays busy is a warn', async () => {
    let release!: () => void;
    let calls = 0;
    const { clock, tick, lines } = harness([
      {
        name: 'stuck',
        run: () => {
          calls += 1;
          if (calls > 1) return Promise.resolve();
          return new Promise<void>((resolve) => {
            release = resolve;
          });
        },
      },
      recording('after', []),
    ]);
    tick.start();
    // Ticks at 11 s (the timeout, ending at 16 s), then 16 s to 140 s: two minutes' summaries.
    await clock.advance(130_000);
    const summaries = lines.filter((l) => l.msg === 'check tick summary');
    expect(summaries).toHaveLength(2);
    // The second minute has no failure, overrun or skip — only the stuck check, never called.
    expect(summaries[1]!.obj).toMatchObject({
      failures: 0,
      overruns: 0,
      skippedTicks: 0,
      busySkips: 60,
      busy: ['stuck'],
    });
    expect(summaries.map((l) => l.level)).toEqual(['warn', 'warn']);
    expect(tick.status()).toMatchObject({ failures: 1, busy: ['stuck'], busySkips: 125 });
    // Once it settles, a clean minute is quiet again (the third still had six busy ticks).
    release();
    await clock.advance(120_000);
    expect(tick.status().busy).toEqual([]);
    expect(calls).toBeGreaterThan(1);
    const next = lines.filter((l) => l.msg === 'check tick summary');
    expect(next.map((l) => l.level)).toEqual(['warn', 'warn', 'warn', 'debug']);
    expect(next[2]!.obj).toMatchObject({ failures: 0, busySkips: 6 });
    await tick.stop();
  });

  it('with no registered check, touches neither the database nor a lease (AC3)', async () => {
    const lease = fakeLease(true);
    // No `loadMarketSet` override: the real loader against a database that throws on any use.
    const clock = new FakeClock(0);
    const reports: CheckTickReport[] = [];
    const tick = createCheckTick({
      checks: [],
      db: untouchableDb,
      lease,
      logger: pino({ level: 'silent' }),
      clock,
      onTick: (report) => reports.push(report),
    });
    tick.start();
    await clock.advance(30_000);
    expect(reports).toHaveLength(30);
    expect(reports.every((r) => r.kind === 'idle' && r.markets === 0)).toBe(true);
    expect(lease.acquire).not.toHaveBeenCalled();
    expect(tick.status()).toMatchObject({ checks: [], leader: null, ticks: 30, failures: 0 });
    await tick.stop();
    expect(lease.release).not.toHaveBeenCalled();
    // And with a loader handed in, it is never called.
    const other = harness([]);
    other.tick.start();
    await other.clock.advance(5_000);
    expect(other.reports.map((r) => r.kind)).toEqual(Array(5).fill('idle'));
    expect(other.load).not.toHaveBeenCalled();
    await other.tick.stop();
  });

  it('skips the checks of a tick whose set read failed, and reads again the next second', async () => {
    const calls: CheckTickContext[] = [];
    const { clock, tick, reports, load, lines } = harness([recording('check', calls)]);
    load.mockRejectedValueOnce(new Error('connection refused'));
    tick.start();
    await clock.advance(3_000);
    expect(reports.map((r) => r.kind)).toEqual(['load_failed', 'ran', 'ran']);
    expect(calls.map((c) => c.seq)).toEqual([2, 3]);
    expect(lines.find((l) => l.msg === 'check tick market set read failed')?.obj).toMatchObject({
      message: 'connection refused',
    });
    expect(tick.status().failures).toBe(1);
    await tick.stop();
  });

  it('loads the bot orders only when a registered check asks for them', async () => {
    // `mock.calls`, not `toHaveBeenCalledWith`: the matcher would walk the untouchable handle.
    const plain = harness([recording('plain', [])]);
    await plain.tick.runOnce();
    expect(plain.load.mock.calls.map(([db, options]) => [db === untouchableDb, options])).toEqual([
      [true, { botOrders: false }],
    ]);
    const orders = harness([recording('plain', []), recording('orders', [], { botOrders: true })]);
    await orders.tick.runOnce();
    expect(orders.load.mock.calls.map(([, options]) => options)).toEqual([{ botOrders: true }]);
  });

  describe('one process at a time (the lease)', () => {
    it('does nothing in a process that does not hold the lease', async () => {
      const calls: CheckTickContext[] = [];
      const lease = fakeLease(false);
      const { clock, tick, reports, load } = harness([recording('check', calls)], { lease });
      tick.start();
      await clock.advance(5_000);
      expect(reports.map((r) => r.kind)).toEqual(Array(5).fill('follower'));
      expect(load).not.toHaveBeenCalled();
      expect(calls).toEqual([]);
      expect(tick.status().leader).toBe(false);
      await tick.stop();
      // It never held it, so it gives nothing up.
      expect(lease.release).not.toHaveBeenCalled();
    });

    it('treats an unreachable Redis as not holding it — a failure, not a follower', async () => {
      const calls: CheckTickContext[] = [];
      const lease = {
        acquire: vi.fn<() => Promise<boolean>>().mockRejectedValueOnce(new Error('timeout')),
        release: vi.fn(() => Promise.resolve()),
      };
      lease.acquire.mockResolvedValue(true);
      const { clock, tick, reports, lines, load } = harness([recording('check', calls)], {
        lease,
      });
      tick.start();
      await clock.advance(1_000);
      expect(reports.map((r) => r.kind)).toEqual(['lease_failed']);
      expect(load).not.toHaveBeenCalled();
      // Not a healthy follower: /health counts it.
      expect(tick.status()).toMatchObject({ leader: false, failures: 1 });
      expect(lines.some((l) => l.msg === 'check tick lease unavailable')).toBe(true);
      // Takes it when Redis answers.
      await clock.advance(1_000);
      expect(reports.map((r) => r.kind)).toEqual(['lease_failed', 'ran']);
      expect(calls).toHaveLength(1);
      await tick.stop();
      expect(lease.release).toHaveBeenCalledTimes(1);
    });

    it('a minute of an unreachable Redis is a warn summary, not a quiet one', async () => {
      const lease = {
        acquire: vi.fn<() => Promise<boolean>>().mockRejectedValue(new Error('timeout')),
        release: vi.fn(() => Promise.resolve()),
      };
      const { clock, tick, lines } = harness([recording('check', [])], { lease });
      tick.start();
      await clock.advance(60_000);
      expect(tick.status()).toMatchObject({ leader: false, failures: 60, ticks: 60 });
      const summary = lines.find((l) => l.msg === 'check tick summary');
      expect(summary).toMatchObject({ level: 'warn', obj: { failures: 60, leader: false } });
      await tick.stop();
      // It never held it, so it gives nothing up.
      expect(lease.release).not.toHaveBeenCalled();
    });

    it('a follower’s minute stays quiet: another process holding the lease is no failure', async () => {
      const { clock, tick, lines } = harness([recording('check', [])], { lease: fakeLease(false) });
      tick.start();
      await clock.advance(60_000);
      expect(tick.status()).toMatchObject({ leader: false, failures: 0 });
      expect(lines.find((l) => l.msg === 'check tick summary')?.level).toBe('debug');
      await tick.stop();
    });

    it('counts a lease error renewing it before a check, and calls no further check', async () => {
      const calls: string[] = [];
      const lease = {
        acquire: vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true),
        release: vi.fn(() => Promise.resolve()),
      };
      lease.acquire.mockRejectedValue(new Error('timeout'));
      const { clock, tick, reports } = harness(
        [
          {
            name: 'slow',
            run: async () => {
              calls.push('slow');
              await clockRef.sleep(1_200);
            },
          },
          { name: 'after', run: () => Promise.resolve(void calls.push('after')) },
        ],
        { lease },
      );
      const clockRef = clock;
      tick.start();
      await clock.advance(1_000 + 1_200);
      expect(calls).toEqual(['slow']);
      expect(reports[0]).toMatchObject({ kind: 'ran', leaseFailed: true });
      expect(tick.status().failures).toBe(1);
      await tick.stop();
    });

    it('renews before a check when a second has passed, and stops the tick if it lost it', async () => {
      const calls: string[] = [];
      const lease = {
        acquire: vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true),
        release: vi.fn(() => Promise.resolve()),
      };
      lease.acquire.mockResolvedValue(false);
      const { clock, tick, reports } = harness(
        [
          {
            name: 'slow',
            run: async () => {
              calls.push('slow');
              await clockRef.sleep(1_200);
            },
          },
          {
            name: 'after',
            run: () => {
              calls.push('after');
              return Promise.resolve();
            },
          },
        ],
        { lease },
      );
      const clockRef = clock;
      tick.start();
      await clock.advance(1_000 + 1_200);
      expect(calls).toEqual(['slow']);
      expect(lease.acquire).toHaveBeenCalledTimes(2);
      expect(reports[0]!.checks.map((c) => c.name)).toEqual(['slow']);
      expect(tick.status().leader).toBe(false);
      await tick.stop();
    });

    it('renews it through a set read longer than the lease: two workers never take turns', async () => {
      // One Redis for two processes: the lease of leader-lease.ts, its lifetime on the fake clock.
      const clock = new FakeClock(10_250);
      let holder: string | null = null;
      let expiresAt = 0;
      const leaseOf = (name: string): LeaderLease => ({
        acquire: () => {
          if (holder !== null && holder !== name && clock.now() < expiresAt)
            return Promise.resolve(false);
          holder = name;
          expiresAt = clock.now() + CHECK_TICK_LEASE_TTL_MS;
          return Promise.resolve(true);
        },
        release: () => {
          if (holder === name) holder = null;
          return Promise.resolve();
        },
      });
      const calls: string[] = [];
      const worker = (name: string) =>
        createCheckTick({
          checks: [{ name: 'check', run: () => Promise.resolve(void calls.push(name)) }],
          db: untouchableDb,
          logger: pino({ level: 'silent' }),
          clock,
          lease: leaseOf(name),
          // Four slow statements: a read of 12 seconds, longer than the lease.
          loadMarketSet: async () => {
            await clock.sleep(12_000);
            return set(clock.now());
          },
        });
      const first = worker('first');
      const second = worker('second');
      first.start();
      second.start();
      await clock.advance(750 + 60_000);
      // Without the renewal under the read, the lease lapses at 21 s, the second worker takes it
      // and reads in turn, and neither ever calls its check.
      expect(calls).toEqual(['first', 'first', 'first', 'first', 'first']);
      expect(second.status().leader).toBe(false);
      const stopped = Promise.all([first.stop(), second.stop()]);
      await clock.advance(12_000);
      await stopped;
      expect(holder).toBeNull();
      expect(clock.pending()).toBe(0);
    });

    it('calls no check after a set read under which the lease was lost', async () => {
      const calls: string[] = [];
      const lease = {
        acquire: vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(true),
        release: vi.fn(() => Promise.resolve()),
      };
      lease.acquire.mockResolvedValue(false);
      const { clock, tick, reports } = harness(
        [{ name: 'check', run: () => Promise.resolve(void calls.push('check')) }],
        {
          lease,
          loadMarketSet: async () => {
            await clockRef.sleep(2_000);
            return set(clockRef.now());
          },
        },
      );
      const clockRef = clock;
      tick.start();
      // The tick of 11 s holds it; the renewal at 12 s under the read finds another holder.
      await clock.advance(750 + 2_000);
      expect(lease.acquire.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(calls).toEqual([]);
      expect(reports[0]).toMatchObject({ kind: 'follower', loadMs: 2_000, checks: [] });
      expect(tick.status().leader).toBe(false);
      await tick.stop();
      expect(lease.release).not.toHaveBeenCalled();
    });

    it('counts a Redis error renewing it under the set read, even when the next renewal holds', async () => {
      const calls: string[] = [];
      const lease = {
        acquire: vi
          .fn<() => Promise<boolean>>()
          .mockResolvedValueOnce(true)
          .mockRejectedValueOnce(new Error('timeout'))
          .mockResolvedValue(true),
        release: vi.fn(() => Promise.resolve()),
      };
      const { clock, tick, reports, lines } = harness(
        [{ name: 'check', run: () => Promise.resolve(void calls.push('check')) }],
        {
          lease,
          loadMarketSet: async () => {
            await clockRef.sleep(2_200);
            return set(clockRef.now());
          },
        },
      );
      const clockRef = clock;
      tick.start();
      // The renewal at 12 s fails, the one at 13 s holds, and the read ends at 13.2 s.
      await clock.advance(750 + 2_200);
      expect(lease.acquire).toHaveBeenCalledTimes(3);
      expect(calls).toEqual(['check']);
      expect(reports[0]).toMatchObject({ kind: 'ran', leaseFailed: true });
      expect(tick.status().failures).toBe(1);
      expect(lines.filter((l) => l.msg === 'check tick lease unavailable')).toHaveLength(1);
      await tick.stop();
    });

    it('reports a failed set read only after the renewal in flight settles, error included', async () => {
      let acquired = 0;
      const lease = {
        acquire: vi.fn(async () => {
          // The renewal at 14 s answers at 15.2 s, with an error.
          if (++acquired === 4) {
            await clockRef.sleep(1_200);
            throw new Error('timeout');
          }
          return true;
        }),
        release: vi.fn(() => Promise.resolve()),
      };
      let reads = 0;
      const { clock, tick, reports } = harness([{ name: 'check', run: () => Promise.resolve() }], {
        lease,
        // The first read fails at 14.9 s, while that renewal is in flight.
        loadMarketSet: async () => {
          if (++reads === 1) {
            await clockRef.sleep(3_900);
            throw new Error('read failed');
          }
          return set(clockRef.now());
        },
      });
      const clockRef = clock;
      tick.start();
      await clock.advance(750 + 5_000);
      expect(reports[0]).toMatchObject({
        kind: 'load_failed',
        leaseFailed: true,
        lateMs: 0,
        durationMs: 4_200,
      });
      // Ended at 15.2 s: the seconds 12 to 15 are skipped, none run late.
      expect(reports.map((r) => r.scheduledAt)).toEqual([11_000, 16_000]);
      expect(tick.status()).toMatchObject({ overruns: 1, skippedTicks: 4, failures: 2 });
      await tick.stop();
    });
  });

  describe('start and stop with the worker', () => {
    it('a stop while the renewal before a check waits on Redis calls no further check', async () => {
      const calls: string[] = [];
      let renew!: (held: boolean) => void;
      const lease = {
        acquire: vi
          .fn<() => Promise<boolean>>()
          .mockResolvedValueOnce(true)
          .mockReturnValueOnce(new Promise<boolean>((resolve) => (renew = resolve))),
        release: vi.fn(() => Promise.resolve()),
      };
      const { clock, tick, reports } = harness(
        [
          {
            name: 'slow',
            run: async () => {
              calls.push('slow');
              await clockRef.sleep(1_200);
            },
          },
          { name: 'after', run: () => Promise.resolve(void calls.push('after')) },
        ],
        { lease },
      );
      const clockRef = clock;
      tick.start();
      // The tick of 11 s: 'slow' ends at 12.2 s and the renewal before 'after' is pending.
      await clock.advance(750 + 1_200);
      expect(lease.acquire).toHaveBeenCalledTimes(2);
      const stopped = tick.stop();
      await settle();
      renew(true);
      await stopped;
      expect(calls).toEqual(['slow']);
      expect(reports.map((r) => r.checks.map((c) => c.name))).toEqual([['slow']]);
      // The renewal it got is given up with the stop.
      expect(lease.release).toHaveBeenCalledTimes(1);
      expect(clock.pending()).toBe(0);
    });

    it('stop waits for the tick in flight, then schedules nothing and gives the lease up', async () => {
      let finished = false;
      const { clock, tick, reports, lease } = harness([
        {
          name: 'slowish',
          run: async () => {
            await clockRef.sleep(400);
            finished = true;
          },
        },
      ]);
      const clockRef = clock;
      tick.start();
      await clock.advance(1_000);
      const stopped = tick.stop();
      // A second stop shares the first: one wait, one release.
      expect(tick.stop()).toBe(stopped);
      let done = false;
      void stopped.then(() => (done = true));
      await settle();
      expect(done).toBe(false);
      await clock.advance(400);
      await stopped;
      expect(finished).toBe(true);
      expect(reports).toHaveLength(1);
      expect(lease?.release).toHaveBeenCalledTimes(1);
      expect(clock.pending()).toBe(0);
      await clock.advance(5_000);
      expect(reports).toHaveLength(1);
      expect(tick.status().running).toBe(false);
    });

    it('a stop calls no further check: it waits only for the one running', async () => {
      const calls: string[] = [];
      const { clock, tick, reports, lease } = harness([
        {
          name: 'first',
          run: async () => {
            calls.push('first');
            await clockRef.sleep(400);
          },
        },
        { name: 'second', run: () => Promise.resolve(void calls.push('second')) },
        { name: 'third', run: () => Promise.resolve(void calls.push('third')) },
      ]);
      const clockRef = clock;
      tick.start();
      // 100 ms into the first check of the tick of 11 s.
      await clock.advance(750 + 100);
      expect(calls).toEqual(['first']);
      const stopped = tick.stop();
      await clock.advance(300);
      await stopped;
      expect(calls).toEqual(['first']);
      expect(reports.map((r) => r.checks.map((c) => c.name))).toEqual([['first']]);
      expect(lease?.release).toHaveBeenCalledTimes(1);
      expect(clock.pending()).toBe(0);
    });

    it('a stop waits for a check still running past its timeout, then gives the lease up', async () => {
      let release!: () => void;
      const { clock, tick, lease, lines } = harness([
        {
          name: 'stuck',
          run: () =>
            new Promise<void>((resolve) => {
              release = resolve;
            }),
        },
      ]);
      tick.start();
      // The tick of 11 s gave up on it at 16 s; the tick of 16 s skipped it as busy.
      await clock.advance(750 + CHECK_TICK_CHECK_TIMEOUT_MS);
      expect(tick.status().failures).toBe(1);
      expect(lease?.acquire).toHaveBeenCalledTimes(2);
      const stopped = tick.stop();
      let done = false;
      void stopped.then(() => (done = true));
      await clock.advance(10_000);
      expect(done).toBe(false);
      expect(lease?.release).not.toHaveBeenCalled();
      // No tick renews it now: the stop does, once a second (17 s to 26 s), so it never lapses
      // under the call still running and no successor overlaps it.
      expect(lease?.acquire).toHaveBeenCalledTimes(12);
      expect(lines.some((l) => l.msg === 'check tick waiting for checks still running')).toBe(true);
      release();
      await stopped;
      expect(lease?.release).toHaveBeenCalledTimes(1);
      expect(lease?.acquire).toHaveBeenCalledTimes(12);
      expect(clock.pending()).toBe(0);
    });

    it('a stop gives the lease up only after the renewal in flight has settled', async () => {
      let renew!: (held: boolean) => void;
      const lease = {
        acquire: vi
          .fn<() => Promise<boolean>>()
          .mockResolvedValueOnce(true)
          .mockResolvedValueOnce(true)
          .mockReturnValueOnce(new Promise<boolean>((resolve) => (renew = resolve))),
        release: vi.fn(() => Promise.resolve()),
      };
      let finish!: () => void;
      const { clock, tick } = harness(
        [{ name: 'stuck', run: () => new Promise<void>((resolve) => (finish = resolve)) }],
        { lease },
      );
      tick.start();
      await clock.advance(750 + CHECK_TICK_CHECK_TIMEOUT_MS);
      const stopped = tick.stop();
      // The renewal of 17 s is waiting on Redis when the call ends.
      await clock.advance(1_000);
      expect(lease.acquire).toHaveBeenCalledTimes(3);
      finish();
      await settle();
      // Released before that renewal lands, the renewal would take the lease again.
      expect(lease.release).not.toHaveBeenCalled();
      renew(true);
      await stopped;
      expect(lease.release).toHaveBeenCalledTimes(1);
      expect(clock.pending()).toBe(0);
    });

    it('a stop keeps renewing through a Redis error, but not a lease another process took', async () => {
      const lease = {
        acquire: vi
          .fn<() => Promise<boolean>>()
          .mockResolvedValueOnce(true)
          .mockResolvedValueOnce(true)
          .mockRejectedValueOnce(new Error('redis away'))
          .mockResolvedValue(false),
        release: vi.fn(() => Promise.resolve()),
      };
      let finish!: () => void;
      const { clock, tick, lines } = harness(
        [{ name: 'stuck', run: () => new Promise<void>((resolve) => (finish = resolve)) }],
        { lease },
      );
      tick.start();
      await clock.advance(750 + CHECK_TICK_CHECK_TIMEOUT_MS);
      const stopped = tick.stop();
      // 17 s: Redis does not answer, tried again; 18 s: it lapsed and another process holds it.
      await clock.advance(10_000);
      expect(lease.acquire).toHaveBeenCalledTimes(4);
      expect(lines.some((l) => l.msg === 'check tick lease unavailable')).toBe(true);
      finish();
      await stopped;
      // Not this process's to give up.
      expect(lease.release).not.toHaveBeenCalled();
      expect(tick.status().leader).toBe(false);
      expect(clock.pending()).toBe(0);
    });

    it('stops between ticks with nothing pending, and cannot start again', async () => {
      const { clock, tick, reports } = harness([recording('check', [])]);
      tick.start();
      expect(() => tick.start()).toThrow(/running/);
      await clock.advance(2_500);
      await tick.stop();
      expect(clock.pending()).toBe(0);
      expect(reports).toHaveLength(2);
      expect(() => tick.start()).toThrow(/stopped/);
      await expect(tick.runOnce()).resolves.toMatchObject({ kind: 'ran' });
    });

    it('a stop before the start is a no-op', async () => {
      const { tick, clock } = harness([]);
      await tick.stop();
      expect(clock.pending()).toBe(0);
    });

    it('runOnce is refused while the schedule runs', async () => {
      const { tick } = harness([]);
      tick.start();
      await expect(tick.runOnce()).rejects.toThrow(/running/);
      await tick.stop();
    });
  });

  it('refuses blank or duplicate names, and checks without a lease', () => {
    const check = recording('same', []);
    expect(() => harness([check, recording('same', [])])).toThrow(/unique/);
    expect(() => harness([recording(' ', [])])).toThrow(/unique/);
    expect(() =>
      createCheckTick({ checks: [check], db: untouchableDb, logger: pino({ level: 'silent' }) }),
    ).toThrow(/lease/);
  });

  it('reports its state for /health', async () => {
    const { clock, tick } = harness([recording('a', []), recording('b', [])]);
    expect(tick.status()).toEqual({
      intervalMs: 1_000,
      running: false,
      checks: ['a', 'b'],
      leader: null,
      ticks: 0,
      overruns: 0,
      skippedTicks: 0,
      failures: 0,
      busy: [],
      busySkips: 0,
      lastTickAt: null,
      lastDurationMs: null,
    });
    tick.start();
    await clock.advance(2_000);
    expect(tick.status()).toMatchObject({
      running: true,
      leader: true,
      ticks: 2,
      lastTickAt: new Date(12_000).toISOString(),
      lastDurationMs: 0,
    });
    await tick.stop();
  });

  it('uses a monotonic clock by default whose timers never hold the process', () => {
    const before = systemCheckTickClock.now();
    expect(systemCheckTickClock.now()).toBeGreaterThanOrEqual(before);
    const handle = systemCheckTickClock.setTimer(() => undefined, 60_000) as NodeJS.Timeout;
    expect(handle.hasRef()).toBe(false);
    systemCheckTickClock.clearTimer(handle);
  });
});
