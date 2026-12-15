import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../infra/redis/redis.provider.js';

type Kind = 'book' | 'trade';
const HOUR = 3_600_000;
const RETENTION_HOURS = 24 * 14;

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

@Injectable()
export class RealtimeLatencyService {
  constructor(@Inject(REDIS) private readonly redis: Pick<Redis, 'eval' | 'hgetall'>) {}

  // Called once per local room emission after COMMIT. Never await a
  // measurement on the delivery path, retry it or log its input.
  record(kind: Kind, confirmedAt: string | undefined): void {
    if (!confirmedAt) return;
    const now = Date.now();
    const elapsed = now - Date.parse(confirmedAt);
    if (!Number.isSafeInteger(elapsed) || elapsed < 0) return;
    const hour = Math.floor(now / HOUR);
    void this.redis
      .eval(INCREMENT, 1, key(kind, hour), elapsed, (hour + 1 + RETENTION_HOURS) * HOUR)
      .catch(() => undefined);
  }

  // Exact nearest-rank p95 and maximum. A single HGETALL reads a consistent
  // snapshot of the hour, even during concurrent increments from other nodes.
  async hourly(kind: Kind, at: Date) {
    const counts = await this.redis.hgetall(key(kind, Math.floor(at.getTime() / HOUR)));
    const bins = Object.keys(counts)
      .map(Number)
      .sort((a, b) => a - b);
    if (bins.length === 0) return null;
    const total = bins.reduce((sum, ms) => sum + Number(counts[ms]), 0);
    let rank = Math.ceil((95 * total) / 100);
    const p95Ms = bins.find((ms) => (rank -= Number(counts[ms])) <= 0);
    return { count: total, p95Ms: p95Ms!, maxMs: bins.at(-1)! };
  }
}
