import { closeDb, createDb, type Db } from '@buddha/db';
import { createObjectStorage } from '@buddha/storage';
import { isNotConnectionError, type Queue, type Worker } from 'bullmq';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { waitForDb } from './db-ready.js';
import { getEnv } from './env.js';
import { startHealthServer, type HealthServer } from './health.js';
import { createProcessor } from './jobs/index.js';
import { LEDGER_AUDIT_QUERY_TIMEOUT_MS } from './jobs/reconciliation.js';
import { logger } from './logger.js';
import {
  createEnqueueMarketMakerRecall,
  withMarketMakerRecall,
} from './market-maker-recall-jobs.js';
import { createEnqueueFinalize } from './market-jobs.js';
import { createEnqueueMarketMaker } from './market-maker-jobs.js';
import {
  BULLMQ_REDIS_OPTIONS,
  createQueues,
  createWorker,
  installJobSchedule,
  JOB_NAMES,
  JOB_SCHEDULES,
  OUTBOUND_QUEUES,
  QUEUE_NAMES,
} from './queues.js';
import { createPublisher, createPublisherRedis } from './realtime.js';
import { SHUTDOWN_TIMEOUT_MS, stopGenerationAfterDrain } from './shutdown.js';
import {
  CHECK_TICK_LEASE_TTL_MS,
  CHECK_TICK_QUERY_TIMEOUT_MS,
  createCheckTick,
  type CheckTick,
} from './tick/check-tick.js';
import { createCheckTickChecks } from './tick/checks.js';
import { createLeaseRedis, createRedisLeaderLease } from './tick/leader-lease.js';

function describeRedis(url: string): { host: string; db: string } {
  const parsed = new URL(url);
  return { host: parsed.host, db: parsed.pathname.replace(/^\//, '') || '0' };
}

interface Handles {
  /** null when WORKER_HEALTH_PORT is 0. */
  health: HealthServer | null;
  redis: Redis;
  publishRedis: Redis;
  db: Db;
  auditDb: Db;
  queues: Queue[];
  workers: Worker[];
  collectionDrain: AbortController;
  generationStop: AbortController;
  checkTick: CheckTick;
  tickDb: Db;
  /** null when no check is registered: the tick then takes no lease. */
  tickRedis: Redis | null;
}

async function main(): Promise<void> {
  const env = getEnv();

  // Up first, answering 503, so a runner that polls /health from the moment the process
  // starts (Playwright's webServer, CI) sees "starting" rather than a refused connection it
  // might read as "not this port". Bound before anything else is opened: an EADDRINUSE then
  // fails startup with nothing to tear down.
  let ready = false;
  let checkTick: CheckTick | null = null;
  const health = await startHealthServer({
    port: env.WORKER_HEALTH_PORT,
    host: env.WORKER_HOST,
    isReady: () => ready,
    queues: QUEUE_NAMES,
    // Absent from the body until the tick below is built.
    checkTick: () => checkTick?.status() ?? null,
    logger,
  });

  // One shared ioredis connection for every Queue and for the workers'
  // non-blocking commands. BullMQ duplicates it internally for each Worker's
  // blocking connection and closes those duplicates in Worker.close(); this
  // instance is ours to close.
  const redis = new Redis(env.REDIS_URL, BULLMQ_REDIS_OPTIONS);
  redis.on('error', (err) => logger.error({ err }, 'redis error'));
  redis.on('reconnecting', () => logger.warn('redis reconnecting'));
  redis.on('end', () => logger.info('redis connection ended'));

  // Jobs read and write Postgres (ledger audit, close, settlement), so the worker owns a
  // small pool of its own: it never talks to apps/api (PLAN 9).
  const db = createDb(env.DATABASE_URL, { max: 4, applicationName: 'buddha-worker' });
  // The daily audit scans every account and the total supply, so it gets its own single
  // connection with a longer timeout; per-minute market audits use the pool above with its
  // 30-second guard and the audit queue's second slot (see LEDGER_AUDIT_QUERY_TIMEOUT_MS).
  // Named apart from the manual
  // script's 'buddha-worker-audit' so pg_stat_activity tells the two apart. A SIGTERM during
  // the audit hits SHUTDOWN_TIMEOUT_MS below and force-exits; Postgres then finishes or
  // times out the orphaned statement on its own, and the next run records the same accounts.
  const auditDb = createDb(env.DATABASE_URL, {
    max: 1,
    applicationName: 'buddha-worker-audit-job',
    queryTimeoutMs: LEDGER_AUDIT_QUERY_TIMEOUT_MS,
  });
  // Realtime events (PLAN 8) go out on a connection of their OWN, not the shared one. Subscriber
  // mode is not the reason — the worker never subscribes — the option sets are: the connection
  // above must keep `maxRetriesPerRequest: null` for BullMQ's blocking reads, and a client with
  // that option never rejects a command it has queued, nor may it carry a `commandTimeout` that
  // would. A publish on it can therefore park forever, and because both publishes happen after
  // their transaction commits, `runScan` is sequential and the `markets` queue is
  // `concurrency: 1`, one parked publish stops every market behind it and every later close and
  // settlement job — with `/health` still answering ready. `createPublisherRedis` (realtime.ts)
  // bounds it, the way the API splits `REDIS_QUEUE` off its shared client for the same reason.
  const publishRedis = createPublisherRedis(env.REDIS_URL, logger);
  // The media store the API writes uploads to (MEDIA_STORAGE, @buddha/storage): the same bucket in
  // a deployment, the same directory in development and the e2e suite.
  const storage = createObjectStorage(env);
  if (storage.driver === 'unconfigured') {
    logger.warn('MEDIA_STORAGE is s3 but MEDIA_S3_BUCKET is not set: orphan uploads stay');
  }
  const queueByName = createQueues(redis);
  const queues = Object.values(queueByName);
  const publish = createPublisher(publishRedis, logger);
  const enqueueMarketMaker = createEnqueueMarketMaker(queueByName.maker, logger);
  const enqueueMarketMakerRecall = createEnqueueMarketMakerRecall(queueByName.markets, logger);
  const collectionDrain = new AbortController();
  const generationStop = new AbortController();
  const processor = createProcessor({
    collectionDrain: collectionDrain.signal,
    db,
    auditDb,
    generation: {
      apiKey: env.ANTHROPIC_API_KEY,
      fake: env.CLAUDE_FAKE_RESPONSES,
      signal: generationStop.signal,
    },
    publish,
    // #152: a confirmation's `market.finalize`, on the queue the workers below consume.
    enqueueFinalize: createEnqueueFinalize(queueByName.markets, logger),
    enqueueMarketMaker,
    enqueueMarketMakerRecall,
    storage,
    logger,
  });

  // #416 (ADR-0234): the 1-second 상태·만료 점검 tick and the checks registered on it. Its own
  // small pool, so the minute's burst of scans never delays a tick and a tick never takes a job's
  // connection; node-postgres connects on first use, so with no check registered it opens none.
  // Likewise its lease connection exists only when a check does (leader-lease.ts).
  const checks = createCheckTickChecks({
    publish: withMarketMakerRecall(publish, enqueueMarketMakerRecall),
    enqueueMarketMaker,
  });
  const tickDb = createDb(env.DATABASE_URL, {
    max: 2,
    applicationName: 'buddha-worker-tick',
    queryTimeoutMs: CHECK_TICK_QUERY_TIMEOUT_MS,
  });
  const tickRedis = checks.length > 0 ? createLeaseRedis(env.REDIS_URL, logger) : null;
  checkTick = createCheckTick({
    checks,
    db: tickDb,
    ...(tickRedis
      ? { lease: createRedisLeaderLease(tickRedis, { ttlMs: CHECK_TICK_LEASE_TTL_MS }) }
      : {}),
    logger,
  });

  const workers = QUEUE_NAMES.map((name) => createWorker(name, processor, redis));

  // Every Queue/Worker re-emits errors of the shared connection. Connection
  // errors are already logged once by the ioredis handler above, so they are
  // demoted to debug here; anything else is a real problem.
  const logInstanceError = (kind: 'queue' | 'worker', name: string) => (err: Error) => {
    if (isNotConnectionError(err)) {
      logger.error({ err, queue: name }, `${kind} error`);
    } else {
      logger.debug({ err: err.message, queue: name }, `${kind} connection error`);
    }
  };
  for (const queue of queues) {
    queue.on('error', logInstanceError('queue', queue.name));
  }
  for (const worker of workers) {
    worker.on('error', logInstanceError('worker', worker.name));
    worker.on('failed', (job, err) => {
      // Rejected envelopes may have a forged name or ID containing private input.
      if (worker.name === 'urgent' || job?.name === JOB_NAMES.urgentIssue) {
        logger.warn({ queue: worker.name }, 'urgent job failed');
        return;
      }
      logger.warn({ queue: worker.name, jobId: job?.id, jobName: job?.name, err }, 'job failed');
    });
    worker.on('completed', (job) =>
      logger.debug({ queue: worker.name, jobId: job.id, jobName: job.name }, 'job completed'),
    );
  }

  await Promise.all([...queues, ...workers].map((instance) => instance.waitUntilReady()));

  // One scheduled scan and one independent urgent input can run concurrently
  // across all replicas, including a rolling deploy. No scheduled scan holds
  // the urgent slot while waiting on other feeds.
  await queueByName.collection.setGlobalConcurrency(1);
  await queueByName.urgent.setGlobalConcurrency(1);
  for (const schedule of JOB_SCHEDULES) {
    await installJobSchedule(queueByName[schedule.queue], schedule);
  }

  // Everything awaited above proved REDIS. `createDb` only constructs a pool — node-postgres
  // connects on first checkout — so without this the flag promised a settlement worker on a
  // database it had never reached, and `/health` answered 200 while every close and finalize
  // transaction failed. env.ts says the runners wait for this "the way they wait for the API",
  // and the API's probe covers db AND redis (health.controller.ts); closing and settling are
  // Postgres transactions, so the flag has to have touched Postgres once.
  //
  // Retries rather than throwing, and `waitForDb` says why at length: a rejecting one-shot would
  // reach `main().catch` and `process.exit(1)`, killing the health port that was bound first
  // precisely so a poller sees 503 rather than a refused connection. The Redis half already
  // parks the same way.
  //
  // Except for outbound jobs, this gates the probe only: workers are already consuming, and a scan
  // that runs while we wait fails and is retried (A-M5-15). `db` only, not `auditDb` — same
  // DATABASE_URL, so probing it would prove the same server twice while holding the audit pool's
  // single slot. It is a fact about BOOT: a Postgres that dies later leaves this flag at 200
  // (Q-M5-11).
  const dbReady = await waitForDb(() => db.execute(sql`select 1`), { logger });

  logger.info(
    {
      redis: describeRedis(env.REDIS_URL),
      db: { attempts: dbReady.attempts },
      queues: QUEUE_NAMES,
      schedules: JOB_SCHEDULES.map((schedule) => `${schedule.name}@${schedule.repeat.pattern}`),
    },
    'worker ready',
  );
  ready = true;
  // After the database answered: a tick before it would only log a failed read.
  checkTick.start();

  const shutdown = installShutdownHandlers({
    collectionDrain,
    generationStop,
    health,
    redis,
    publishRedis,
    db,
    auditDb,
    queues,
    workers,
    checkTick,
    tickDb,
    tickRedis,
  });
  // A boot failure or SIGTERM during boot must never interrupt an outbound request.
  for (const name of OUTBOUND_QUEUES) {
    const worker = workers.find((candidate) => candidate.name === name)!;
    void worker.run().catch(async (err: unknown) => {
      logger.fatal({ err }, `${name} worker stopped`);
      process.exitCode = 1;
      await shutdown(name);
    });
  }
}

function installShutdownHandlers(handles: Handles) {
  let shuttingDown = false;

  const shutdown = async (
    signal: NodeJS.Signals | (typeof OUTBOUND_QUEUES)[number],
  ): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    // Finish in-flight feeds, without starting a second wave during the shutdown grace period.
    handles.collectionDrain.abort();
    logger.info({ signal }, 'shutting down');

    // Worker.close() can hang while Redis is unreachable (bullmq#4656); never
    // let a stuck shutdown keep the process alive forever.
    const forceExit = setTimeout(() => {
      logger.fatal({ timeoutMs: SHUTDOWN_TIMEOUT_MS }, 'shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();
    // Part of that time, so that the rest is enough to settle an aborted call.
    stopGenerationAfterDrain(handles.generationStop);

    // Each step runs to completion even if an earlier one rejects: the shared
    // connection must always be closed, otherwise its socket keeps the event
    // loop alive and the process never exits.
    const steps: Array<[string, () => Promise<unknown>]> = [
      // 0. Stop answering /health: a poller must not take a worker that is draining for one
      //    that will pick up the next job.
      ['health', () => handles.health?.close() ?? Promise.resolve()],
      // 1. Stop taking new jobs, wait for in-flight ones, close blocking duplicates. Alongside, no
      //    new tick and no further check: the checks still running finish and the lease is given
      //    up (#416, ADR-0234 결정 8) — side by side, so a slow check never takes the jobs' share
      //    of the watchdog. `stop` never rejects.
      [
        'workers',
        () =>
          Promise.all([
            handles.checkTick.stop(),
            ...handles.workers.map((worker) => worker.close()),
          ]),
      ],
      // 2. Release queue-side resources (the shared connection stays open).
      ['queues', () => Promise.all(handles.queues.map((queue) => queue.close()))],
      // 3. Close the connections we own. The publisher's `quit()` runs under its own
      //    `commandTimeout`, so a Redis that has stopped answering cannot hold the shutdown
      //    here either; the shared one has no such bound and is what the watchdog is for.
      ['redis', () => handles.redis.quit()],
      ['publishRedis', () => handles.publishRedis.quit()],
      ['tickRedis', () => handles.tickRedis?.quit() ?? Promise.resolve()],
      ['db', () => closeDb(handles.db)],
      ['auditDb', () => closeDb(handles.auditDb)],
      ['tickDb', () => closeDb(handles.tickDb)],
    ];
    let failed = false;
    for (const [name, run] of steps) {
      try {
        await run();
      } catch (err) {
        failed = true;
        logger.error({ err, step: name }, 'shutdown step failed');
      }
    }
    if (failed) {
      // Leave the watchdog armed: if a handle is still open, it will force the exit.
      process.exitCode = 1;
      return;
    }
    clearTimeout(forceExit);
    logger.info('shutdown complete');
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  return shutdown;
}

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'unhandled promise rejection');
  process.exit(1);
});
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  process.exit(1);
});

main().catch((err: unknown) => {
  logger.fatal({ err }, 'worker failed to start');
  process.exit(1);
});
