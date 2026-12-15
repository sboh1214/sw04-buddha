import { type Db } from '@buddha/db';
import { type Logger } from 'pino';
import { messageOf } from '../jobs/scan.js';
import { type LeaderLease } from './leader-lease.js';
import { loadTickMarketSet, type TickMarket, type TickMarketSet } from './market-set.js';

/**
 * 상태·만료 점검 — 1초마다 (N07 §6.1, #416). A code constant, not a release setting (M15-D6;
 * ADR-0215 결정 7 '출시 설정이 아닌 것'). The plan's 계측용 시작값 — the bot order lifetime, its
 * refresh and the recalculation batch — are release settings of #424 and #425, not this.
 */
export const CHECK_TICK_INTERVAL_MS = 1_000;

/**
 * How long the tick waits for one check before it goes on to the next (ADR-0234 결정 6). The check
 * keeps running — a promise cannot be cancelled — and is skipped ('busy') until it settles, so a
 * stuck check never stops the others or piles up calls.
 */
export const CHECK_TICK_CHECK_TIMEOUT_MS = 5_000;

/**
 * The statement bound of the tick's own database pool (main.ts), so the set's read never holds the
 * tick for the pool's usual 30 seconds. It bounds every statement on that pool — a registered
 * check's on `CheckTickContext.db` too, its wait for a market lock (`lockMarket`) included: a
 * check whose lock waits longer behind a bot's cycle is cancelled and counted as failed
 * (ADR-0234 결정 7).
 */
export const CHECK_TICK_QUERY_TIMEOUT_MS = 5_000;

/**
 * The lease's lifetime (leader-lease.ts). The holder renews it at each tick, once a second while
 * the tick reads the set, again before a check when a second has passed since, and once a second
 * while its stop waits for the checks still running, so it lapses only when the holder is gone: a
 * crashed worker's successor takes over within this time. Longer than one check's timeout plus a
 * renewal, so a holder that is merely slow keeps it.
 */
export const CHECK_TICK_LEASE_TTL_MS = 10_000;

/** A summary line once a minute (ticks), and one line per kind of failure a minute at most. */
const SUMMARY_EVERY_TICKS = 60;
const FAILURE_LOG_INTERVAL_MS = 60_000;

/**
 * The tick's clock, injectable for tests (AC1: 가짜 시계). `now` schedules the ticks only; what a
 * check judges time by is the database clock read with the set (`CheckTickContext.now`), as every
 * rule of the service does (ADR-0115).
 */
export interface CheckTickClock {
  /** Milliseconds; must not step backwards (the default is the process's monotonic clock). */
  now(): number;
  setTimer(callback: () => void, delayMs: number): unknown;
  clearTimer(handle: unknown): void;
}

/**
 * The process's clock: `performance` is monotonic, so a wall clock stepped by NTP neither stalls
 * the tick nor bursts it. Its timers are unref'd — the tick never keeps a process alive by itself.
 */
export const systemCheckTickClock: CheckTickClock = {
  now: () => performance.timeOrigin + performance.now(),
  setTimer: (callback, delayMs) => setTimeout(callback, delayMs).unref(),
  clearTimer: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

/** What a check is handed, once per tick. */
export interface CheckTickContext {
  /** The tick's number since the worker started, from 1. */
  readonly seq: number;
  /** The second this tick is for, on the tick's clock. */
  readonly scheduledAt: Date;
  /** The database clock, read with the set: the time a check judges by (ADR-0115). */
  readonly now: Date;
  /**
   * Every market with a bot that is open or paused (`loadTickMarketSet`), marked or not — a check
   * applies its own scope, e.g. `m15Rules` for a per-market M15 rule (ADR-0215 결정 7).
   */
  readonly markets: readonly TickMarket[];
  /**
   * The tick's own pool. The set is a snapshot to decide from: a check that writes does so per
   * market in its own transaction under the market lock (`lockMarket`), reading again what it
   * decides on, as the minute scans do (GUARDS.md: one writer per market). Each statement, the
   * lock's wait included, is bounded by CHECK_TICK_QUERY_TIMEOUT_MS.
   */
  readonly db: Db;
  /** The worker's logger with the check's name. */
  readonly logger: Logger;
}

/**
 * A check registered on the tick (점검 등록 방식, #416): later issues register theirs in
 * `createCheckTickChecks` (checks.ts) instead of starting a timer of their own — the 3-second
 * persistence of a protection signal (#419), the end of a trial supply's observation (#421), the
 * expiry of bot orders (#424) and their in-place renewal (#425).
 */
export interface CheckTickCheck {
  /** Unique among the registered checks; it names the check in logs and `/health`. */
  readonly name: string;
  /** Load the 운영 마켓메이커's live orders of the set for it (one more set-level read a tick). */
  readonly botOrders?: boolean;
  /**
   * Called once per tick, after the set is loaded, in registration order. A throw or a rejection
   * is logged and counted and the tick goes on; a call still running after
   * CHECK_TICK_CHECK_TIMEOUT_MS is left to finish and the check is skipped until it does. Once the
   * worker stops, no further check is called; `stop` waits for the ones still running.
   */
  run(context: CheckTickContext): Promise<void>;
}

/** What `/health` shows of the tick (health.ts). */
export interface CheckTickStatus {
  readonly intervalMs: number;
  readonly running: boolean;
  /** The registered checks' names; empty — the tick reads and writes nothing. */
  readonly checks: readonly string[];
  /**
   * Whether this process held the lease at its last tick; null while it has not asked. False
   * either because another process holds it or because Redis did not answer — the latter is
   * counted in `failures`.
   */
  readonly leader: boolean | null;
  readonly ticks: number;
  /**
   * Ticks that ended after their second was over — measured from the second on the grid, so a
   * timer that fired late (a blocked event loop) counts as well as a tick that ran long.
   */
  readonly overruns: number;
  /** Seconds left out after an overrun (never run late, never queued). */
  readonly skippedTicks: number;
  /** Failed set reads, lease errors (Redis), failed and timed-out checks, since the start. */
  readonly failures: number;
  /**
   * The checks whose call is still running past CHECK_TICK_CHECK_TIMEOUT_MS: each is skipped at
   * every tick until that call settles, so a check stuck here does not run (ADR-0234 결정 6).
   */
  readonly busy: readonly string[];
  /** The calls left out because their check was busy, since the start. */
  readonly busySkips: number;
  /** The scheduled second of the last tick (ISO), and how long it took. */
  readonly lastTickAt: string | null;
  readonly lastDurationMs: number | null;
}

/** One check's outcome in a tick. */
export type CheckOutcome = 'ok' | 'failed' | 'timed_out' | 'busy';

/** One tick's account, for the tests and the load measurement (`runOnce`, `onTick`). */
export interface CheckTickReport {
  readonly seq: number;
  readonly scheduledAt: number;
  /**
   * 'idle' with no registered check; 'follower' when another process holds the lease;
   * 'lease_failed' when Redis did not answer; 'stopped' when the worker stopped before the read.
   */
  readonly kind: 'idle' | 'follower' | 'lease_failed' | 'stopped' | 'load_failed' | 'ran';
  readonly markets: number;
  readonly botOrders: number;
  readonly loadMs: number | null;
  /** How long after its second the tick began (its timer's lateness). */
  readonly lateMs: number;
  readonly durationMs: number;
  /** A lease call failed in this tick (Redis away): at its start, or renewing it before a check. */
  readonly leaseFailed: boolean;
  readonly checks: readonly { name: string; outcome: CheckOutcome; ms: number }[];
}

export interface CheckTickOptions {
  checks: readonly CheckTickCheck[];
  db: Db;
  /** Required with a registered check; the tick then runs only in the process holding it. */
  lease?: LeaderLease;
  logger: Logger;
  clock?: CheckTickClock;
  /** For tests: the set's loader (default `loadTickMarketSet`). */
  loadMarketSet?: (db: Db, options: { botOrders: boolean }) => Promise<TickMarketSet>;
  /** For tests and the load measurement: called after each tick. */
  onTick?: (report: CheckTickReport) => void;
}

export interface CheckTick {
  /** Starts the ticks at the next whole second. Once only. */
  start(): void;
  /**
   * Stops scheduling; the tick in flight calls no further check. Waits for it and for every check
   * call still running (one past its timeout too), keeping the lease renewed meanwhile, then gives
   * the lease up. Never rejects.
   */
  stop(): Promise<void>;
  status(): CheckTickStatus;
  /** One tick now, outside the schedule (tests, the load measurement); not while started. */
  runOnce(scheduledAt?: number): Promise<CheckTickReport>;
}

/**
 * The 1-second 상태·만료 점검 tick of the market-maker worker (#416, ADR-0234): one pass a second
 * that loads the market set with set-level reads and calls each registered check once.
 *
 * - Grid: ticks fall on whole seconds of the clock, each timer aimed at its second, so lateness
 *   never accumulates (drift).
 * - Overrun: a tick runs to its end — never two at once. One that ends after its second is over
 *   (it began late, ran long, or both) is an overrun; the seconds that passed meanwhile are
 *   skipped, not queued, and the next tick is the next second still ahead (ADR-0234 결정 2).
 * - No registered check: the tick only counts; it takes no lease, reads nothing and writes nothing
 *   (#416 AC3).
 * - One process: with checks, a tick runs only where the lease is held (leader-lease.ts); a lease
 *   Redis does not answer is a failure, not a follower.
 * - Isolation: a failed read skips that tick's checks; a failing or stuck check never stops the
 *   others or the tick; failures are logged at most once a minute per kind, with counts.
 * - Stop: no further check is called; the stop waits for the calls still running, renewing the
 *   lease once a second meanwhile, then gives it up — so the resources they use stay open and no
 *   successor overlaps them (unless the shutdown watchdog ends the process first: ADR-0234 결정 8).
 */
export function createCheckTick(options: CheckTickOptions): CheckTick {
  const { checks, db, lease, logger } = options;
  const clock = options.clock ?? systemCheckTickClock;
  const load = options.loadMarketSet ?? loadTickMarketSet;
  const interval = CHECK_TICK_INTERVAL_MS;
  const names = checks.map((check) => check.name);
  if (names.some((name) => name.trim() === '') || new Set(names).size !== names.length)
    throw new Error(`Check tick: check names must be unique and not blank (${names.join(', ')})`);
  if (checks.length > 0 && !lease) throw new Error('Check tick: registered checks need a lease');
  const wantsBotOrders = checks.some((check) => check.botOrders === true);
  const loggers = new Map(checks.map((check) => [check.name, logger.child({ check: check.name })]));

  let state: 'new' | 'running' | 'stopped' = 'new';
  let timer: unknown = null;
  let inFlight: Promise<void> | null = null;
  let seq = 0;
  let leader: boolean | null = null;
  let leaseRenewedAt = Number.NEGATIVE_INFINITY;
  const busy = new Set<string>();
  /** The calls still running after their timeout, each settling once and never rejecting. */
  const late = new Set<Promise<void>>();
  const totals = { ticks: 0, overruns: 0, skippedTicks: 0, failures: 0, busySkips: 0 };
  let last: { at: number; ms: number } | null = null;
  // The minute's window for the summary line.
  const freshWindow = () => ({
    ticks: 0,
    overruns: 0,
    skippedTicks: 0,
    failures: 0,
    busySkips: 0,
    maxMs: 0,
    maxLateMs: 0,
  });
  let window = freshWindow();
  const failureLog = new Map<string, { at: number; suppressed: number }>();

  /** An error line per kind (`key`) once a minute; the ones in between are counted into it. */
  const logFailure = (key: string, fields: Record<string, unknown>, message: string) => {
    const now = clock.now();
    const seen = failureLog.get(key);
    if (seen && now - seen.at < FAILURE_LOG_INTERVAL_MS) {
      seen.suppressed += 1;
      return;
    }
    failureLog.set(key, { at: now, suppressed: 0 });
    logger.error({ ...fields, suppressedSinceLast: seen?.suppressed ?? 0 }, message);
  };

  /** 'elsewhere' when another process holds it; 'failed' when Redis did not answer. */
  const holdLease = async (): Promise<'held' | 'elsewhere' | 'failed'> => {
    if (!lease) return 'held';
    try {
      leader = await lease.acquire();
    } catch (err) {
      // Redis away: this process cannot know it is alone, so it does nothing this tick — and
      // counts it, so that an outage never looks like a healthy follower.
      leader = false;
      logFailure('lease', { err, message: messageOf(err) }, 'check tick lease unavailable');
      return 'failed';
    }
    if (!leader) return 'elsewhere';
    leaseRenewedAt = clock.now();
    return 'held';
  };

  /**
   * While a tick reads the set, or `stop` waits for the calls still running, renews the lease once
   * a second, so it cannot lapse under them and let another process take it or overlap them
   * (ADR-0234 결정 5) — only while this process holds it: a lease already lost (a Redis flap) is
   * not taken back. The end it returns settles the renewal in flight, so a release after it is the
   * last word in Redis. `onFailure` hears of a Redis error, so a tick counts it as its own.
   */
  const keepLease = (onFailure?: () => void): (() => Promise<void>) => {
    if (!lease || leader !== true) return () => Promise.resolve();
    let ended = false;
    let handle: unknown = null;
    let renewing: Promise<void> = Promise.resolve();
    const renew = async () => {
      try {
        // False only if it lapsed and another process took it: nothing left to keep.
        if (await lease.acquire()) leaseRenewedAt = clock.now();
        else leader = false;
      } catch (err) {
        // Redis away: tried again in a second; if it stays away, the lease lapses on its own.
        onFailure?.();
        logFailure('lease', { err, message: messageOf(err) }, 'check tick lease unavailable');
      }
    };
    const schedule = (delayMs: number) => {
      handle = clock.setTimer(() => {
        handle = null;
        renewing = renew().then(() => {
          if (!ended && leader === true) schedule(interval);
        });
      }, delayMs);
    };
    schedule(Math.max(0, leaseRenewedAt + interval - clock.now()));
    return async () => {
      ended = true;
      if (handle !== null) clock.clearTimer(handle);
      handle = null;
      await renewing;
    };
  };

  /** Settles to the check's outcome, or 'timed_out' with the call left running. */
  const callCheck = async (check: CheckTickCheck, context: CheckTickContext) => {
    // A synchronous throw becomes a rejection like any other.
    const call = Promise.resolve().then(() => check.run(context));
    let handle: unknown = null;
    const timedOut = new Promise<'timed_out'>((resolve) => {
      handle = clock.setTimer(() => resolve('timed_out'), CHECK_TICK_CHECK_TIMEOUT_MS);
    });
    const outcome = await Promise.race([
      call.then(
        () => 'ok' as const,
        (err: unknown) => ({ err }),
      ),
      timedOut,
    ]);
    clock.clearTimer(handle);
    if (outcome === 'timed_out') {
      busy.add(check.name);
      const settled: Promise<void> = call
        .then(
          () => undefined,
          (err: unknown) => {
            logFailure(
              `check:${check.name}:late`,
              { check: check.name, err, message: messageOf(err) },
              'check tick check failed after its timeout',
            );
          },
        )
        .finally(() => {
          busy.delete(check.name);
          late.delete(settled);
        });
      late.add(settled);
      logFailure(
        `check:${check.name}:timeout`,
        { check: check.name, timeoutMs: CHECK_TICK_CHECK_TIMEOUT_MS },
        'check tick check timed out; skipped until it finishes',
      );
      return 'timed_out' as const;
    }
    if (outcome !== 'ok') {
      logFailure(
        `check:${check.name}`,
        { check: check.name, err: outcome.err, message: messageOf(outcome.err) },
        'check tick check failed',
      );
      return 'failed' as const;
    }
    return 'ok' as const;
  };

  /** `scheduled`: a tick of the schedule, which a stop cuts short (not `runOnce`'s). */
  const tick = async (scheduledAt: number, scheduled: boolean): Promise<CheckTickReport> => {
    const started = clock.now();
    seq += 1;
    let leaseFailed = false;
    const report = (
      kind: CheckTickReport['kind'],
      rest: Partial<Pick<CheckTickReport, 'markets' | 'botOrders' | 'loadMs' | 'checks'>> = {},
    ): CheckTickReport => ({
      seq,
      scheduledAt,
      kind,
      markets: rest.markets ?? 0,
      botOrders: rest.botOrders ?? 0,
      loadMs: rest.loadMs ?? null,
      lateMs: started - scheduledAt,
      durationMs: clock.now() - started,
      leaseFailed,
      checks: rest.checks ?? [],
    });
    const stopping = () => scheduled && state !== 'running';
    // #416 AC3: with nothing registered the tick touches neither Redis nor the database.
    if (checks.length === 0) return report('idle');
    const held = await holdLease();
    if (held === 'failed') {
      leaseFailed = true;
      return report('lease_failed');
    }
    if (held === 'elsewhere') return report('follower');
    if (stopping()) return report('stopped');
    const loadStarted = clock.now();
    // The read is up to four statements of up to 5 s each (and a wait for a connection), longer
    // than the lease: it is renewed once a second meanwhile, or two workers would take turns at
    // reading, each losing the lease under its read before calling a check (ADR-0234 결정 5).
    // A Redis error meanwhile is a failure of this tick, as one before a check is.
    const endKeeping = keepLease(() => {
      leaseFailed = true;
    });
    // A synchronous throw becomes a rejection like any other.
    const read = await Promise.resolve()
      .then(() => load(db, { botOrders: wantsBotOrders }))
      .then(
        (value) => ({ set: value }),
        (err: unknown) => ({ err }),
      );
    // The renewal in flight settles before the report, failed read or not: the tick's time (and so
    // the seconds it skips) and its failures include it.
    await endKeeping();
    const loadMs = clock.now() - loadStarted;
    if (!('set' in read)) {
      logFailure(
        'load',
        { err: read.err, message: messageOf(read.err) },
        'check tick market set read failed',
      );
      return report('load_failed', { loadMs });
    }
    const set: TickMarketSet = read.set;
    // It lapsed under the read and another process took it: that one calls the checks.
    if (leader !== true) return report('follower', { loadMs });
    const outcomes: { name: string; outcome: CheckOutcome; ms: number }[] = [];
    for (const check of checks) {
      // After a stop the tick calls no further check: the shutdown waits only for the one running.
      if (stopping()) break;
      if (busy.has(check.name)) {
        outcomes.push({ name: check.name, outcome: 'busy', ms: 0 });
        continue;
      }
      // A slow tick renews before the next check; one that lost the lease stops here.
      if (clock.now() - leaseRenewedAt >= interval) {
        const renewed = await holdLease();
        if (renewed === 'failed') leaseFailed = true;
        if (renewed !== 'held') break;
        // A stop that came while the renewal waited on Redis calls no further check either.
        if (stopping()) break;
      }
      const checkStarted = clock.now();
      const outcome = await callCheck(check, {
        seq,
        scheduledAt: new Date(scheduledAt),
        now: set.now,
        markets: set.markets,
        db,
        logger: loggers.get(check.name)!,
      });
      outcomes.push({ name: check.name, outcome, ms: clock.now() - checkStarted });
    }
    return report('ran', {
      markets: set.markets.length,
      botOrders: set.botOrderCount,
      loadMs,
      checks: outcomes,
    });
  };

  /** From the tick's second on the grid to its end: the overrun and the skipping both use it. */
  const elapsedOf = (result: CheckTickReport) => result.lateMs + result.durationMs;

  /** The seconds on the grid a tick passed, ending `elapsed` after its own: none if no overrun. */
  const missedBy = (elapsed: number) =>
    elapsed > interval ? Math.ceil((elapsed - interval) / interval) : 0;

  /**
   * An overrun and, for a tick of the schedule, the seconds it skipped — counted together, before
   * the minute's summary, so a summary's `skippedTicks` are always those of its own `overruns`
   * (ADR-0234 결정 2). `runOnce` skips nothing: it has no schedule.
   */
  const countLateness = (elapsed: number, scheduled: boolean) => {
    const overrun = elapsed > interval ? 1 : 0;
    const skipped = scheduled ? missedBy(elapsed) : 0;
    totals.overruns += overrun;
    totals.skippedTicks += skipped;
    window.overruns += overrun;
    window.skippedTicks += skipped;
  };

  const account = (result: CheckTickReport, scheduled: boolean) => {
    const failures =
      (result.kind === 'load_failed' ? 1 : 0) +
      (result.leaseFailed ? 1 : 0) +
      result.checks.filter((c) => c.outcome === 'failed' || c.outcome === 'timed_out').length;
    const busySkips = result.checks.filter((c) => c.outcome === 'busy').length;
    countLateness(elapsedOf(result), scheduled);
    totals.ticks += 1;
    totals.failures += failures;
    totals.busySkips += busySkips;
    window.ticks += 1;
    window.failures += failures;
    window.busySkips += busySkips;
    window.maxMs = Math.max(window.maxMs, result.durationMs);
    window.maxLateMs = Math.max(window.maxLateMs, result.lateMs);
    last = { at: result.scheduledAt, ms: result.durationMs };
    options.onTick?.(result);
    if (window.ticks >= SUMMARY_EVERY_TICKS) {
      const quiet =
        window.overruns === 0 &&
        window.skippedTicks === 0 &&
        window.failures === 0 &&
        window.busySkips === 0 &&
        busy.size === 0;
      // Debug when all went well: it would be a line a minute for nothing. A check still busy past
      // its timeout keeps every minute at warn: its one timeout line is not all an operator sees.
      logger[quiet ? 'debug' : 'warn'](
        { ...window, leader, checks: names, busy: [...busy] },
        'check tick summary',
      );
      window = freshWindow();
    }
  };

  const arm = (at: number) => {
    timer = clock.setTimer(() => fire(at), Math.max(0, at - clock.now()));
  };

  const fire = (at: number) => {
    timer = null;
    if (state !== 'running') return;
    let elapsed: number | null = null;
    inFlight = tick(at, true)
      .then((result) => {
        elapsed = elapsedOf(result);
        account(result, true);
      })
      .catch((err: unknown) => {
        // `tick` catches what it calls; this is a bug in it (or in `onTick`), logged and survived.
        logFailure('tick', { err, message: messageOf(err) }, 'check tick failed');
        if (elapsed !== null) return;
        // The tick itself failed, so `account` never saw it: its overrun and skipped seconds still
        // count, so every skipped second stays explained.
        elapsed = clock.now() - at;
        countLateness(elapsed, true);
      })
      .finally(() => {
        inFlight = null;
        // The next second on the grid still ahead; the ones the tick passed were counted with it.
        if (state === 'running') arm(at + (missedBy(elapsed ?? clock.now() - at) + 1) * interval);
      });
  };

  /** The stop, once: a second call shares it, so two never keep and release the lease at once. */
  let stopped: Promise<void> | null = null;
  const stopOnce = async () => {
    const wasRunning = state === 'running';
    state = 'stopped';
    if (timer !== null) clock.clearTimer(timer);
    timer = null;
    // No tick renews the lease from here: the stop does, until the calls it waits for end.
    const endKeeping = keepLease();
    await inFlight;
    // A call still running past its timeout uses the tick's pool, the publisher and the queues,
    // which main.ts closes after this, and holds what a successor would take with the lease: wait
    // for it — bounded, like a job in flight, by the shutdown watchdog (ADR-0234 결정 8).
    if (late.size > 0)
      logger.warn({ checks: [...busy] }, 'check tick waiting for checks still running');
    while (late.size > 0) await Promise.all([...late]);
    await endKeeping();
    if (lease && leader) {
      try {
        await lease.release();
      } catch (err) {
        // It lapses on its own within CHECK_TICK_LEASE_TTL_MS.
        logger.warn({ err, message: messageOf(err) }, 'check tick lease not released');
      }
      leader = false;
    }
    if (wasRunning) logger.info({ ticks: totals.ticks }, 'check tick stopped');
  };

  return {
    start() {
      if (state !== 'new') throw new Error(`Check tick cannot start: it is ${state}`);
      state = 'running';
      arm(Math.floor(clock.now() / interval) * interval + interval);
      logger.info(
        { intervalMs: interval, checks: names, botOrders: wantsBotOrders },
        names.length > 0 ? 'check tick started' : 'check tick started with no checks: idle',
      );
    },
    stop() {
      stopped ??= stopOnce();
      return stopped;
    },
    status: () => ({
      intervalMs: interval,
      running: state === 'running',
      checks: names,
      leader,
      ...totals,
      busy: [...busy],
      lastTickAt: last === null ? null : new Date(last.at).toISOString(),
      lastDurationMs: last?.ms ?? null,
    }),
    async runOnce(scheduledAt = clock.now()) {
      if (state === 'running') throw new Error('Check tick runOnce: it is running on its own');
      const result = await tick(scheduledAt, false);
      account(result, false);
      return result;
    },
  };
}
