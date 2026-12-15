import {
  JOB_NAMES,
  QUEUE_NAMES,
  claudeGenerationJobDataSchema,
  type ClaudeGenerationJobData,
  type JobName,
  type QueueName,
} from '@buddha/shared';
import {
  Queue,
  Worker,
  getNextMillis,
  type ConnectionOptions,
  type Job,
  type JobSchedulerJobOptions,
  type JobsOptions,
  type Processor,
  type QueueOptions,
  type WorkerOptions,
} from 'bullmq';
import { type RedisOptions } from 'ioredis';
import { ENQUEUE_TIMEOUT_MS } from './market-jobs.js';

/**
 * Queue and job names live in @buddha/shared (jobs.ts) since M5: the API is the producer of
 * `market.open` (#21) / `market.close` / `market.resolve` (#152), the worker of `market.finalize`
 * after its confirmation (market-jobs.ts), and one module keeps a renamed job from leaving either
 * adding work no worker handles. Re-exported so the worker's own modules keep one import site.
 */
export { JOB_NAMES, QUEUE_NAMES, type JobName, type QueueName };

/**
 * The options of the ONE connection every Queue and Worker shares (main.ts builds it). Exported
 * so the constraint that shapes it is a value a test can read — main.ts has no test of its own,
 * and this is the reason the worker opens a second connection for realtime events.
 *
 * `maxRetriesPerRequest: null` is BullMQ's requirement for a connection its Workers use: a
 * blocking read must never fail because of a transient reconnect. It is also what makes this
 * connection unusable for a PUBLISH — ioredis flushes its offline queue with an error only when
 * that option is a NUMBER, so a queued command here is never rejected.
 *
 * `commandTimeout` and `socketTimeout` must NEVER be added here, tempting as it is: ioredis arms
 * the per-command timer for every command, blocking ones included, so a two-second bound would
 * reject BullMQ's BRPOPLPUSH/BZPOPMIN every two seconds and the worker would thrash. The bounds
 * live on the publisher's own connection instead (`createPublisherRedis`, realtime.ts).
 */
export const BULLMQ_REDIS_OPTIONS = {
  maxRetriesPerRequest: null,
  // Same backoff BullMQ applies to connections it creates itself (1s..20s).
  retryStrategy: (times: number) => Math.max(Math.min(Math.exp(times), 20_000), 1_000),
  connectionName: 'buddha-worker',
} as const satisfies RedisOptions;

/** Which jobs belong to which queue. */
export const QUEUE_JOBS: Record<QueueName, readonly JobName[]> = {
  markets: [
    JOB_NAMES.marketMakerRecall,
    JOB_NAMES.marketOpen,
    JOB_NAMES.marketClose,
    JOB_NAMES.marketResolve,
    JOB_NAMES.marketFinalize,
  ],
  maker: [JOB_NAMES.marketMakerRefresh, JOB_NAMES.marketMakerScan],
  audit: [JOB_NAMES.ledgerAudit, JOB_NAMES.marketAudit],
  // Series jobs run separately from market transitions and feed collection.
  // market.trader_count stays reserved (#121, ADR-0116).
  stats: [
    JOB_NAMES.marketTraderCount,
    JOB_NAMES.seriesScan,
    JOB_NAMES.weeklyPlan,
    JOB_NAMES.sourceAlerts,
    JOB_NAMES.operationsDigest,
  ],
  wallet: [JOB_NAMES.startGrantPay],
  media: [JOB_NAMES.mediaOrphanCleanup],
  community: [JOB_NAMES.communityRecordsPurge],
  retention: [JOB_NAMES.retentionPurge],
  generation: [JOB_NAMES.claudeGenerate],
  collection: [JOB_NAMES.collectionScan],
  urgent: [JOB_NAMES.urgentIssue],
};

// The worker starts these only once the DB, queue limits and drain handler are ready.
export const OUTBOUND_QUEUES = [
  'generation',
  'collection',
  'urgent',
  'stats',
] as const satisfies readonly QueueName[];

function outbound(name: QueueName) {
  return OUTBOUND_QUEUES.some((queue) => queue === name);
}

/**
 * PLAN 9: jobs other than paid generation and collection get 3 attempts with exponential
 * backoff. Failed jobs are kept (bounded) so they can be inspected; completed
 * jobs are trimmed to keep Redis small.
 */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 1_000 },
  removeOnComplete: { count: 1_000 },
  removeOnFail: { count: 5_000 },
} as const satisfies JobsOptions;

const SINGLE_ATTEMPT_OPTIONS = { ...DEFAULT_JOB_OPTIONS, attempts: 1 } as const;

/**
 * A caller can repeat an uncertain add with the same run id. BullMQ coalesces duplicates
 * while the job is retained, then the database run id still guards against a second charge.
 */
export async function enqueueClaudeGeneration(
  queue: Pick<Queue<ClaudeGenerationJobData>, 'add' | 'name'>,
  input: ClaudeGenerationJobData,
  timeoutMs = ENQUEUE_TIMEOUT_MS,
): Promise<void> {
  if (queue.name !== 'generation') throw new Error('Invalid generation queue');
  const parsed = claudeGenerationJobDataSchema.safeParse(input);
  if (!parsed.success) throw new Error('Invalid claude.generate payload');
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      queue.add(JOB_NAMES.claudeGenerate, parsed.data, {
        jobId: `${JOB_NAMES.claudeGenerate}.${parsed.data.runId}`,
        attempts: SINGLE_ATTEMPT_OPTIONS.attempts,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Generation enqueue timed out')), timeoutMs);
      }),
    ]);
  } catch {
    throw new Error('Could not enqueue claude.generate');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The per-minute safety-net scans of PLAN 5.5, #21 and #152: the job registered per market
 * (by the API, delayed to `scheduled_open_at`, `close_at` or the dispute deadline; by the worker,
 * immediate after its confirmation — ADR-0046, ADR-0103) is the fast path, and a market whose job
 * was lost (Redis restarted, a best-effort add failed after COMMIT) is still opened, closed,
 * confirmed or settled within a minute. Each runs the same per-market transaction as that job, so
 * a scan and the job for one market are one open, close, confirmation or settlement, never two
 * (market-open.ts, market-close.ts, market-resolve.ts, market-finalize.ts).
 */
const EVERY_MINUTE = { pattern: '* * * * *', tz: 'Asia/Seoul' } as const;

/**
 * Repeatable jobs this worker installs at boot (PLAN 9). `upsertJobScheduler` is keyed by
 * id, so restarting the worker updates the schedule instead of piling up duplicates.
 */
export const JOB_SCHEDULES = [
  {
    id: 'market-maker-recall-scan',
    queue: 'markets',
    name: JOB_NAMES.marketMakerRecall,
    repeat: EVERY_MINUTE,
  },
  {
    id: 'market-maker-scan',
    queue: 'maker',
    name: JOB_NAMES.marketMakerScan,
    repeat: EVERY_MINUTE,
  },
  {
    id: 'ledger-audit-daily',
    queue: 'audit',
    name: JOB_NAMES.ledgerAudit,
    // 04:00 KST every day; BullMQ resolves the pattern in this zone, DST-free for Seoul.
    repeat: { pattern: '0 4 * * *', tz: 'Asia/Seoul' },
  },
  {
    // #93: a new scheduler id; the existing daily ledger audit keeps its own id and hour.
    id: 'market-audit-scan',
    queue: 'audit',
    name: JOB_NAMES.marketAudit,
    repeat: EVERY_MINUTE,
  },
  // No `data`: a scan is the job without a market id (marketJobDataSchema).
  // #21 (ADR-0100): the SCHEDULED markets whose scheduled open has come. Never rename this id or
  // the job: the scheduler persists in Redis under it, and the old one would be left running.
  { id: 'market-open-scan', queue: 'markets', name: JOB_NAMES.marketOpen, repeat: EVERY_MINUTE },
  { id: 'market-close-scan', queue: 'markets', name: JOB_NAMES.marketClose, repeat: EVERY_MINUTE },
  // #152 (ADR-0103): the PROVISIONAL markets whose dispute deadline has passed with nothing held —
  // also one whose hold (#175's disputes, #176's waiting correction) cleared after its deadline
  // and whose job after the last dismissal (ADR-0104) or the correction's 반려 or 철회 (ADR-0105)
  // was lost.
  {
    id: 'market-resolve-scan',
    queue: 'markets',
    name: JOB_NAMES.marketResolve,
    repeat: EVERY_MINUTE,
  },
  {
    id: 'market-finalize-scan',
    queue: 'markets',
    name: JOB_NAMES.marketFinalize,
    repeat: EVERY_MINUTE,
  },
  // #70 (ADR-0071): the start grants that waited for an amount are paid within a minute of an
  // admin entering one. A run while the amount is undecided reads one row and stops.
  {
    id: 'start-grant-pay',
    queue: 'wallet',
    name: JOB_NAMES.startGrantPay,
    repeat: EVERY_MINUTE,
  },
  // #46 (ADR-0073): the uploads no post took within ORPHAN_MEDIA_HOURS, hourly at :17 — a day's
  // grace makes the minute of the hour immaterial, and off the hour keeps it apart from the rest.
  {
    id: 'media-orphan-cleanup',
    queue: 'media',
    name: JOB_NAMES.mediaOrphanCleanup,
    repeat: { pattern: '17 * * * *', tz: 'Asia/Seoul' },
  },
  // #187 (ADR-0083): the write limits' and the repetition rules' records older than their 24-hour
  // windows, hourly at :37 — off the hour and away from the orphan clean-up.
  {
    id: 'community-records-purge',
    queue: 'community',
    name: JOB_NAMES.communityRecordsPurge,
    repeat: { pattern: '37 * * * *', tz: 'Asia/Seoul' },
  },
  // #184 (ADR-0087): the records past their retention period, once a day at 04:30 KST — after the
  // ledger audit (04:00), in the quiet hours. A period counts in days, so the hour is immaterial,
  // and a run while every period is undecided only reads the settings and the expired holds.
  {
    id: 'retention-purge-daily',
    queue: 'retention',
    name: JOB_NAMES.retentionPurge,
    repeat: { pattern: '30 4 * * *', tz: 'Asia/Seoul' },
  },
  // #438: every quarter-hour through 22:45. The second pattern contributes
  // the last general scan (23:00) and hourly overnight archives (00:00–07:00).
  {
    id: 'collection-scan-day',
    queue: 'collection',
    name: JOB_NAMES.collectionScan,
    repeat: { pattern: '*/15 8-22 * * *', tz: 'Asia/Seoul' },
  },
  {
    id: 'collection-scan-night',
    queue: 'collection',
    name: JOB_NAMES.collectionScan,
    repeat: { pattern: '0 0-7,23 * * *', tz: 'Asia/Seoul' },
  },
  {
    id: 'series-scan-daily',
    queue: 'stats',
    name: JOB_NAMES.seriesScan,
    repeat: { pattern: '0 8 * * *', tz: 'Asia/Seoul' },
  },
  {
    id: 'series-weekly-plan',
    queue: 'stats',
    name: JOB_NAMES.weeklyPlan,
    repeat: { pattern: '0 9 * * 1', tz: 'Asia/Seoul' },
  },
  {
    id: 'operations-sources',
    queue: 'stats',
    name: JOB_NAMES.sourceAlerts,
    repeat: { pattern: '*/15 * * * *', tz: 'Asia/Seoul' },
  },
  {
    id: 'operations-digest',
    queue: 'stats',
    name: JOB_NAMES.operationsDigest,
    repeat: { pattern: '0 9,18 * * *', tz: 'Asia/Seoul' },
  },
] as const satisfies readonly {
  id: string;
  queue: QueueName;
  name: JobName;
  repeat: { pattern: string; tz: string };
}[];

export async function installJobSchedule(
  queue: Queue,
  schedule: (typeof JOB_SCHEDULES)[number],
): Promise<void> {
  const { id, name, repeat } = schedule;
  if (schedule.queue === 'collection' || schedule.queue === 'stats') {
    // Upserting a cron scheduler replaces even a due, undelivered iteration.
    // Preserve the original slot across restarts for time-sensitive scans.
    const saved = await queue.getJobScheduler(id);
    if (saved?.name === name && saved.pattern === repeat.pattern && saved.tz === repeat.tz) {
      const pending = await queue.getJobs(['delayed', 'waiting']);
      if (pending.some((job) => job?.repeatJobKey === id && job.opts.prevMillis === saved.next)) {
        return;
      }
    }
  }
  await queue.upsertJobScheduler(id, repeat, { name });
}

/** BullMQ sets prevMillis to this iteration's scheduled time. The job timestamp
 * is its creation time and a worker may start it later than the original slot. */
function scheduledAt(job: Pick<Job, 'repeatJobKey' | 'opts'>, name: JobName): Date | null {
  const schedule = JOB_SCHEDULES.find((s) => s.name === name && s.id === job.repeatJobKey);
  const opts: JobSchedulerJobOptions = job.opts;
  const millis = opts?.prevMillis;
  const repeat = opts?.repeat;
  if (
    !schedule ||
    repeat?.pattern !== schedule.repeat.pattern ||
    repeat.tz !== schedule.repeat.tz ||
    repeat.every !== undefined ||
    millis === undefined ||
    !Number.isSafeInteger(millis) ||
    millis <= 0 ||
    millis > Date.now() ||
    getNextMillis(millis - 1, schedule.repeat) !== millis
  )
    return null;
  return new Date(millis);
}

export function collectionScheduledAt(job: Pick<Job, 'repeatJobKey' | 'opts'>): Date | null {
  return scheduledAt(job, JOB_NAMES.collectionScan);
}

export function seriesScheduledAt(
  job: Pick<Job, 'name' | 'id' | 'repeatJobKey' | 'opts'>,
): Date | null {
  if (job.name !== JOB_NAMES.seriesScan && job.name !== JOB_NAMES.weeklyPlan) return null;
  return statsScheduledAt(job, job.name);
}

export function operationsScheduledAt(
  job: Pick<Job, 'name' | 'id' | 'repeatJobKey' | 'opts'>,
): Date | null {
  if (job.name !== JOB_NAMES.sourceAlerts && job.name !== JOB_NAMES.operationsDigest) return null;
  return statsScheduledAt(job, job.name);
}

function statsScheduledAt(job: Pick<Job, 'id' | 'repeatJobKey' | 'opts'>, name: JobName) {
  const at = scheduledAt(job, name);
  if (
    !at ||
    !job.repeatJobKey ||
    job.id !== `repeat:${job.repeatJobKey}:${String(at.getTime())}` ||
    job.opts.jobId !== job.id
  )
    return null;
  return at;
}

export function createQueue(
  name: QueueName,
  connection: ConnectionOptions,
  opts: Pick<QueueOptions, 'prefix'> = {},
): Queue {
  // The weekly plan can use generation. Gate stats startup, but retain local slot retries.
  const defaultJobOptions =
    outbound(name) && name !== 'stats' ? SINGLE_ATTEMPT_OPTIONS : DEFAULT_JOB_OPTIONS;
  return new Queue(name, { ...opts, connection, defaultJobOptions });
}

export function createQueues(connection: ConnectionOptions): Record<QueueName, Queue> {
  const entries = QUEUE_NAMES.map((name) => [name, createQueue(name, connection)] as const);
  return Object.fromEntries(entries) as Record<QueueName, Queue>;
}

export function createWorker(
  name: QueueName,
  processor: Processor,
  connection: ConnectionOptions,
  opts: Omit<WorkerOptions, 'connection'> = {},
): Worker {
  // A daily whole-ledger scan may take minutes. One other audit slot lets market checks keep
  // running meanwhile; the two handlers also use different database pools. Each market run is
  // serialised by its database lock, including a scheduler retry that overlaps an earlier run.
  return new Worker(name, processor, {
    concurrency: name === 'audit' ? 2 : 1,
    // Start outbound jobs only after main has installed its drain handlers.
    autorun: !outbound(name),
    // BullMQ exempts repeatable jobs from maxStalledCount. A lost lock after a
    // request must never let a second worker start the same scan.
    ...(name === 'collection' || name === 'urgent'
      ? { maxStartedAttempts: 1, maxStalledCount: 0 }
      : {}),
    ...opts,
    connection,
  });
}
