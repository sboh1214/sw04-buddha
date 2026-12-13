import { randomUUID } from 'node:crypto';
import { type Db } from '@buddha/db';
import { hasTestDb } from '@buddha/db/test';
import { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCheckTick, type CheckTickReport } from './check-tick.js';
import {
  CHECK_TICK_LEASE_KEY,
  createLeaseRedis,
  createRedisLeaderLease,
  LEASE_COMMAND_TIMEOUT_MS,
} from './leader-lease.js';
import { type TickMarketSet } from './market-set.js';

// hasTestDb() loads the root .env first, so TEST_REDIS_URL is visible after it.
const hasRedis = hasTestDb() && Boolean(process.env.TEST_REDIS_URL);
const logger = pino({ level: 'silent' });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('the check tick lease (#416, ADR-0234 결정 5)', () => {
  it('refuses a lifetime that is not a positive whole number of milliseconds', () => {
    const redis = { eval: () => Promise.resolve(1) } as unknown as Redis;
    for (const ttlMs of [0, -1, 1.5, Number.NaN])
      expect(() => createRedisLeaderLease(redis, { ttlMs })).toThrow(RangeError);
  });

  it('builds its own bounded connection: every reply bounded, none resent or queued', () => {
    const redis = createLeaseRedis('redis://127.0.0.1:1/0', logger);
    try {
      expect(redis.options).toMatchObject({
        maxRetriesPerRequest: 1,
        commandTimeout: LEASE_COMMAND_TIMEOUT_MS,
        connectionName: 'buddha-worker-tick',
        autoResendUnfulfilledCommands: false,
        enableOfflineQueue: false,
      });
      expect(redis.options.socketTimeout).toBeGreaterThan(LEASE_COMMAND_TIMEOUT_MS);
    } finally {
      redis.disconnect();
    }
  });

  it('fails a lease call at once while the connection is down, keeping nothing to send later', async () => {
    const redis = createLeaseRedis('redis://127.0.0.1:1/0', logger);
    try {
      const lease = createRedisLeaderLease(redis, { ttlMs: 10_000 });
      await expect(lease.acquire()).rejects.toThrow(/enableOfflineQueue/);
      await expect(lease.release()).rejects.toThrow(/enableOfflineQueue/);
    } finally {
      redis.disconnect();
    }
  });

  describe.skipIf(!hasRedis)('on the test Redis', () => {
    let redis: Redis;
    const key = `${CHECK_TICK_LEASE_KEY}:test:${randomUUID()}`;
    beforeAll(() => {
      redis = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    });
    afterAll(async () => {
      await redis?.del(key);
      await redis?.quit();
    });

    it('is held by one process at a time, renewed by it, and taken over when given up', async () => {
      const first = createRedisLeaderLease(redis, { key, ttlMs: 2_000, holder: 'first' });
      const second = createRedisLeaderLease(redis, { key, ttlMs: 2_000, holder: 'second' });
      expect(await first.acquire()).toBe(true);
      expect(await second.acquire()).toBe(false);
      expect(await redis.get(key)).toBe('first');
      // A renewal extends it.
      await sleep(50);
      expect(await first.acquire()).toBe(true);
      expect(await redis.pttl(key)).toBeGreaterThan(1_900);
      // The other's release leaves it alone.
      await second.release();
      expect(await redis.get(key)).toBe('first');
      await first.release();
      expect(await redis.exists(key)).toBe(0);
      expect(await second.acquire()).toBe(true);
      await second.release();
    });

    it('lapses when its holder stops renewing, and a successor takes it', async () => {
      const gone = createRedisLeaderLease(redis, { key, ttlMs: 150, holder: 'gone' });
      const next = createRedisLeaderLease(redis, { key, ttlMs: 150, holder: 'next' });
      expect(await gone.acquire()).toBe(true);
      expect(await next.acquire()).toBe(false);
      await sleep(300);
      expect(await next.acquire()).toBe(true);
      // The old holder, back, does not take it nor renew someone else's.
      expect(await gone.acquire()).toBe(false);
      expect(await redis.get(key)).toBe('next');
      await next.release();
    });

    it('runs the checks of two ticks on one Redis in one of them only', async () => {
      const set: TickMarketSet = { now: new Date(), markets: [], botOrderCount: 0 };
      const runs: string[] = [];
      const ticks = ['a', 'b'].map((holder) => {
        const reports: CheckTickReport[] = [];
        const tick = createCheckTick({
          checks: [{ name: 'record', run: () => Promise.resolve(void runs.push(holder)) }],
          db: {} as Db,
          lease: createRedisLeaderLease(redis, { key, ttlMs: 10_000, holder }),
          logger,
          loadMarketSet: () => Promise.resolve(set),
          onTick: (report) => reports.push(report),
        });
        return { tick, reports };
      });
      for (let i = 0; i < 3; i++) for (const { tick } of ticks) await tick.runOnce();
      expect(runs).toEqual(['a', 'a', 'a']);
      expect(ticks[1]!.reports.map((r) => r.kind)).toEqual(['follower', 'follower', 'follower']);
      // A stop gives it up: the other takes over at its next tick, not after the lifetime.
      await ticks[0]!.tick.stop();
      await ticks[1]!.tick.runOnce();
      expect(runs).toEqual(['a', 'a', 'a', 'b']);
      await ticks[1]!.tick.stop();
      expect(await redis.exists(key)).toBe(0);
    });
  });
});
