import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../infra/redis/redis.provider.js';

type Kind = 'book' | 'trade' | 'cancel';
type Summary = { count: number; p95Ms: number; maxMs: number };
const HOUR = 3_600_000;
const RETENTION_HOURS = 24 * 14;
const PERIOD_TIMEOUT_MS = 500;

// One frequency table per kind and hour across all gateways. No individual
// samples, timestamps, per-market keys or subscriber identifiers. UTC and KST
// share hour boundaries. Even the TTL is anchored to the end of the hour.
function key(kind: Kind, hour: number) {
  return `realtime:latency:v1:${kind}:${hour}`;
}

const INCREMENT = `
  redis.call('HINCRBY', KEYS[1], ARGV[1], 1)
  redis.call('PEXPIREAT', KEYS[1], ARGV[2])
  return 1
`;

// Merge frequencies, never the individual hours' percentiles. A malformed
// hour invalidates its whole metric rather than quietly lowering the p95.
function summarize(hours: readonly unknown[]): Summary | null {
  const bins = new Map<number, number>();
  let count = 0;
  for (const table of hours) {
    if (!table || typeof table !== 'object' || Array.isArray(table)) return null;
    for (const [field, value] of Object.entries(table)) {
      const ms = Number(field);
      const frequency = Number(value);
      if (
        !Number.isSafeInteger(ms) ||
        ms < 0 ||
        field !== String(ms) ||
        !Number.isSafeInteger(frequency) ||
        frequency <= 0 ||
        value !== String(frequency)
      )
        return null;
      count += frequency;
      if (!Number.isSafeInteger(count)) return null;
      bins.set(ms, (bins.get(ms) ?? 0) + frequency);
    }
  }
  if (!count) return null;
  const times = [...bins.keys()].sort((a, b) => a - b);
  // ceil(0.95 * count), without a large intermediate product.
  let rank = count - Math.floor(count / 20);
  const p95Ms = times.find((ms) => (rank -= bins.get(ms)!) <= 0)!;
  return { count, p95Ms, maxMs: times.at(-1)! };
}

@Injectable()
export class RealtimeLatencyService {
  constructor(
    @Inject(REDIS) private readonly redis: Pick<Redis, 'eval' | 'hgetall' | 'pipeline'>,
  ) {}

  // A local subscriber room emission after COMMIT, timed from event publication.
  record(kind: 'book' | 'trade', confirmedAt: string | undefined): void {
    if (!confirmedAt) return;
    const now = Date.now();
    this.increment(kind, now - Date.parse(confirmedAt), now);
  }

  // Only owner cancels that actually ended a live order. The duration is
  // measured on the API's monotonic clock through transaction completion.
  recordCancel(elapsedMs: number): void {
    if (elapsedMs < 0) return;
    this.increment('cancel', Math.round(elapsedMs), Date.now());
  }

  private increment(kind: Kind, elapsed: number, now: number): void {
    if (!Number.isSafeInteger(elapsed) || elapsed < 0) return;
    const hour = Math.floor(now / HOUR);
    try {
      void this.redis
        .eval(INCREMENT, 1, key(kind, hour), elapsed, (hour + 1 + RETENTION_HOURS) * HOUR)
        .catch(() => undefined);
    } catch {
      // A synchronous Redis failure must not affect an order or a delivery either.
    }
  }

  async hourly(kind: Kind, at: Date): Promise<Summary | null> {
    return summarize([await this.redis.hgetall(key(kind, Math.floor(at.getTime() / HOUR)))]);
  }

  // The caller supplies one KST day or Monday-based week clipped to the
  // database clock. The open hour is the histogram at read time. There are
  // no individual event times to split a historical hour at a past minute.
  async period(from: Date, to: Date): Promise<{ trade: Summary | null; cancel: Summary | null }> {
    const first = from.getTime() / HOUR;
    const end = Math.ceil(to.getTime() / HOUR);
    const expiresAt = (first + 1 + RETENTION_HOURS) * HOUR;
    const empty = { trade: null, cancel: null };
    if (
      !Number.isInteger(first) ||
      !Number.isInteger(end) ||
      end <= first ||
      end - first > 7 * 24 ||
      Date.now() >= expiresAt
    )
      return empty;
    const [trade, cancel] = await Promise.all([
      this.readPeriod('trade', first, end),
      this.readPeriod('cancel', first, end),
    ]);
    // The oldest hour may expire during the read; never return a retained suffix.
    return Date.now() >= expiresAt ? empty : { trade, cancel };
  }

  private async readPeriod(kind: 'trade' | 'cancel', first: number, end: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pipeline = this.redis.pipeline();
      for (let hour = first; hour < end; hour++) pipeline.hgetall(key(kind, hour));
      const replies = await Promise.race([
        pipeline.exec(),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), PERIOD_TIMEOUT_MS);
        }),
      ]);
      if (!replies || replies.length !== end - first || replies.some(([error]) => error))
        return null;
      return summarize(replies.map(([, table]) => table));
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
