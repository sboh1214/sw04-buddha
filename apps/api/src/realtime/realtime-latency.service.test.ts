import { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasTestInfra } from '../test/setup-env.js';
import { RealtimeLatencyService } from './realtime-latency.service.js';

afterEach(() => vi.restoreAllMocks());

it('ignores legacy, malformed and future times and never waits on metrics', async () => {
  const write = vi.fn().mockRejectedValue(new Error('offline'));
  const latency = new RealtimeLatencyService({ eval: write, hgetall: vi.fn() });
  const at = Date.now();
  vi.spyOn(Date, 'now').mockReturnValue(at);
  latency.record('trade', undefined);
  latency.record('trade', 'garbage');
  latency.record('trade', new Date(at + 1).toISOString());
  expect(write).not.toHaveBeenCalled();
  expect(latency.record('trade', new Date(at).toISOString())).toBeUndefined();
  await Promise.resolve();
  expect(write).toHaveBeenCalledOnce();
});

describe.skipIf(!hasTestInfra)('hourly latency aggregates (#431)', () => {
  it('merges simultaneous writers across a KST hour and stores only frequency counts with expiry', async () => {
    const redis = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    const hour = Math.floor(Date.now() / 3_600_000);
    const start = hour * 3_600_000;
    const key = (kind: string, n: number) => `realtime:latency:v1:${kind}:${n}`;
    const keys = [key('book', hour), key('trade', hour), key('book', hour - 1)];
    const a = new RealtimeLatencyService(redis);
    const b = new RealtimeLatencyService(redis);
    const date = new Date(start);
    try {
      await redis.del(...keys);
      expect(await a.hourly('book', date)).toBeNull();
      const now = vi.spyOn(Date, 'now').mockReturnValue(start - 1);
      a.record('book', new Date(start - 2).toISOString());
      now.mockReturnValue(start);
      for (let n = 0; n < 20; n++) {
        (n % 2 ? a : b).record(
          'book',
          new Date(start - (n === 19 ? 2000 : n === 18 ? 40 : 8)).toISOString(),
        );
      }
      a.record('trade', date.toISOString());
      now.mockRestore();
      expect(await a.hourly('book', new Date(start - 1))).toEqual({ count: 1, p95Ms: 1, maxMs: 1 });
      expect(await b.hourly('book', date)).toEqual({ count: 20, p95Ms: 40, maxMs: 2000 });
      expect(await a.hourly('trade', date)).toEqual({ count: 1, p95Ms: 0, maxMs: 0 });
      expect(await redis.hgetall(keys[0]!)).toEqual({ '8': '18', '40': '1', '2000': '1' });
      for (const name of keys) expect(await redis.ttl(name)).toBeGreaterThan(0);
    } finally {
      await redis.del(...keys);
      redis.disconnect();
    }
  });
});
