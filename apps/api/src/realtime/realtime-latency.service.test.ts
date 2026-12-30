import { kstWeekStartOf } from '@buddha/shared';
import { Redis } from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hasTestInfra } from '../test/setup-env.js';
import { RealtimeLatencyService } from './realtime-latency.service.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('ignores missing, malformed and future times and never waits on metrics', async () => {
  const write = vi.fn().mockRejectedValue(new Error('offline'));
  const latency = new RealtimeLatencyService({ eval: write, hgetall: vi.fn(), pipeline: vi.fn() });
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

const HOUR = 3_600_000;
const empty = { trade: null, cancel: null };

describe('period latency (#467)', () => {
  const start = new Date('2026-12-13T15:00:00.000Z');
  const at = (hour: number) => new Date(start.getTime() + hour * HOUR);

  it('skips expired or partially retained periods, empty ranges and unbounded reads', async () => {
    const pipeline = vi.fn();
    const latency = new RealtimeLatencyService({ pipeline, eval: vi.fn(), hgetall: vi.fn() });
    vi.spyOn(Date, 'now').mockReturnValue(at(14 * 24 + 1).getTime());
    for (const [from, to] of [
      [0, 24],
      [0, 168],
      [168, 168],
      [168, 168 * 2 + 1],
    ] as const)
      expect(await latency.period(at(from), at(to))).toEqual(empty);
    expect(pipeline).not.toHaveBeenCalled();
  });

  it('bounds a silent pipeline and contains synchronous and asynchronous Redis failures', async () => {
    vi.useFakeTimers({ now: at(2) });
    const exec = vi.fn().mockReturnValue(new Promise(() => {}));
    const pipeline = vi.fn().mockReturnValue({ hgetall: vi.fn(), exec });
    const write = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('offline');
      })
      .mockRejectedValueOnce(new Error('unavailable'));
    const latency = new RealtimeLatencyService({ pipeline, eval: write, hgetall: vi.fn() });
    latency.recordCancel(1);
    latency.recordCancel(2);
    latency.recordCancel(-1);
    latency.recordCancel(Infinity);
    expect(write).toHaveBeenCalledTimes(2);
    const pending = latency.period(start, at(2));
    await vi.advanceTimersByTimeAsync(501);
    expect(await pending).toEqual(empty);
    exec.mockRejectedValue(new Error('unavailable'));
    expect(await latency.period(start, at(2))).toEqual(empty);
    pipeline.mockImplementation(() => {
      throw new Error('offline');
    });
    expect(await latency.period(start, at(2))).toEqual(empty);
  });

  it('includes the clipped current hour, failing only the kind with a damaged bin', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(at(1.5).getTime());
    const hgetall = vi.fn();
    const exec = vi
      .fn()
      .mockResolvedValueOnce([
        [null, { '4': '18' }],
        [null, { '17': '1', '60': '1' }],
      ])
      .mockResolvedValueOnce([
        [null, { '8': '1' }],
        [null, { '5': 'NaN' }],
      ]);
    const pipeline = vi.fn().mockReturnValue({ hgetall, exec });
    const latency = new RealtimeLatencyService({ pipeline, eval: vi.fn(), hgetall: vi.fn() });
    expect(await latency.period(start, at(1.5))).toEqual({
      trade: { count: 20, p95Ms: 17, maxMs: 60 },
      cancel: null,
    });
    expect(hgetall).toHaveBeenCalledTimes(4);
  });
});

it.skipIf(!hasTestInfra)(
  'combines exact daily and weekly frequency bins, with an exclusive end and no identifiers (#467)',
  async () => {
    const redis = new Redis(process.env.TEST_REDIS_URL!, { maxRetriesPerRequest: 1 });
    const end = kstWeekStartOf(new Date());
    const first = end.getTime() / HOUR - 168;
    const at = (offset: number) => new Date((first + offset) * HOUR);
    const key = (kind: string, offset: number) => `realtime:latency:v1:${kind}:${first + offset}`;
    const keys = Array.from({ length: 169 }, (_, i) => [key('trade', i), key('cancel', i)]).flat();
    const service = new RealtimeLatencyService(redis);
    try {
      await redis.del(...keys);
      expect(await service.period(at(0), end)).toEqual(empty);
      const now = vi.spyOn(Date, 'now').mockReturnValue(at(0).getTime());
      for (let i = 0; i < 18; i++) service.record('trade', new Date(Date.now() - 8).toISOString());
      service.record('trade', new Date(Date.now() - 500).toISOString());
      service.recordCancel(14.6);
      service.recordCancel(15);
      now.mockReturnValue(at(23).getTime());
      service.record('trade', new Date(Date.now() - 40).toISOString());
      now.mockReturnValue(at(167).getTime());
      service.record('trade', new Date(Date.now() - 1200).toISOString());
      service.recordCancel(13);
      now.mockReturnValue(end.getTime());
      service.recordCancel(999);
      now.mockRestore();
      expect(await redis.hgetall(key('cancel', 0))).toEqual({ '15': '2' });
      expect(await redis.ttl(key('cancel', 0))).toBeGreaterThan(0);
      expect(await service.period(at(0), at(24))).toEqual({
        trade: { count: 20, p95Ms: 40, maxMs: 500 },
        cancel: { count: 2, p95Ms: 15, maxMs: 15 },
      });
      expect(await service.period(at(0), end)).toEqual({
        trade: { count: 21, p95Ms: 500, maxMs: 1200 },
        cancel: { count: 3, p95Ms: 15, maxMs: 15 },
      });
      await redis.set(key('trade', 2), 'bad type');
      expect(await service.period(at(0), end)).toEqual({
        trade: null,
        cancel: { count: 3, p95Ms: 15, maxMs: 15 },
      });
    } finally {
      await redis.del(...keys);
      redis.disconnect();
    }
  },
);
