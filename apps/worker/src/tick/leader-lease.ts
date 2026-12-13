import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Redis } from 'ioredis';
import { type Logger } from 'pino';

/**
 * Which worker process runs the 1-second tick when more than one runs (#416, ADR-0234 결정 5): a
 * lease in Redis that one process holds and renews, and the others find taken. Production runs one
 * worker (deploy/compose.yaml), so this is the guard for a second one — a debugging `run`, a
 * replacement started before the old one stopped — not a load balancer.
 */
export interface LeaderLease {
  /** Takes the lease, or renews it if this process holds it; false when another one does. */
  acquire(): Promise<boolean>;
  /** Gives it up if this process holds it, so a successor need not wait for it to lapse. */
  release(): Promise<void>;
}

/** The key, under the project's `buddha:` prefix; one per Redis database. */
export const CHECK_TICK_LEASE_KEY = 'buddha:worker:check-tick:leader';

// GET-then-PEXPIRE/SET in one script: Redis runs a script atomically, so a renewal can never
// extend a lease another process took after this one's lapsed.
const ACQUIRE = `
local holder = redis.call('GET', KEYS[1])
if holder == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
if not holder then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return 1
end
return 0`;

const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0`;

export function createRedisLeaderLease(
  redis: Pick<Redis, 'eval'>,
  options: { ttlMs: number; key?: string; holder?: string },
): LeaderLease {
  if (!Number.isSafeInteger(options.ttlMs) || options.ttlMs < 1)
    throw new RangeError('A lease needs a positive whole number of milliseconds');
  const key = options.key ?? CHECK_TICK_LEASE_KEY;
  // Unique per process and start: a restarted worker never mistakes its predecessor's lease for its
  // own. Host and pid only help whoever reads the key.
  const holder = options.holder ?? `${hostname()}:${String(process.pid)}:${randomUUID()}`;
  return {
    acquire: async () => (await redis.eval(ACQUIRE, 1, key, holder, options.ttlMs)) === 1,
    release: async () => {
      await redis.eval(RELEASE, 1, key, holder);
    },
  };
}

/**
 * The tick's own Redis connection — not the shared BullMQ one, for the reason
 * `createPublisherRedis` (realtime.ts) gives: that one never fails a command, so a lease call on it
 * could park the tick for as long as Redis is away. Here a command answers or fails within
 * LEASE_COMMAND_TIMEOUT_MS, and one made while the connection is down fails at once, so an
 * unreachable Redis costs a tick, and the tick goes on without the lease — doing nothing
 * (ADR-0234 결정 5). Nothing is kept to send after a reconnect: a renewal that already failed would
 * then take the lease, for a process that may have stopped in between and never gives it back.
 */
export const LEASE_COMMAND_TIMEOUT_MS = 500;

export function createLeaseRedis(url: string, logger: Logger): Redis {
  const redis = new Redis(url, {
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: LEASE_COMMAND_TIMEOUT_MS,
    // Strictly greater than the command bound (see realtime.ts).
    socketTimeout: LEASE_COMMAND_TIMEOUT_MS * 4,
    autoResendUnfulfilledCommands: false,
    // Not queued while disconnected either: ioredis sends its offline queue on reconnect, after the
    // caller's command has already timed out.
    enableOfflineQueue: false,
    retryStrategy: (times) => Math.min(times * 200, 2_000),
    connectionName: 'buddha-worker-tick',
  });
  redis.on('error', (err) => logger.warn({ err }, 'check tick lease connection error'));
  return redis;
}
