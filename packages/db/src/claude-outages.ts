import {
  CLAUDE_LASTING_FAILURES,
  CLAUDE_OUTAGE_FAILURES,
  CLAUDE_OUTAGE_WAITS,
  type ClaudeFailure,
} from '@buddha/shared';
import {
  and,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  not,
  or,
} from 'drizzle-orm';
import { enqueueAdminAlert } from './admin-alerts.js';
import type { Db } from './client.js';
import { claudeOutages as outages, claudeRuns as runs } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const minutes = (at: Date, count: number) => new Date(at.getTime() + count * 60_000);

/** How many calls about one article may fail before it is given up. */
export const CLAUDE_ATTEMPTS_MAX = 3;

/**
 * Whether a run counts toward CLAUDE_ATTEMPTS_MAX. A failure during an outage says nothing about
 * the article. A refused request or a worker that died may be the article's doing, so they count.
 */
export function countedAttempt(db: Pick<Db, 'select'>) {
  return and(
    eq(runs.status, 'provider_error'),
    or(
      inArray(runs.failure, ['request', 'stopped']),
      not(
        exists(
          db
            .select({ id: outages.id })
            .from(outages)
            .where(
              and(
                eq(outages.fake, runs.fake),
                lte(outages.startedAt, runs.finishedAt),
                or(isNull(outages.endedAt), gte(outages.endedAt, runs.finishedAt)),
              ),
            ),
        ),
      ),
    ),
  )!;
}

async function openOutage(tx: Tx, fake: boolean) {
  const [open] = await tx
    .select()
    .from(outages)
    .where(and(eq(outages.fake, fake), isNull(outages.endedAt)));
  return open;
}

// Every function below runs under the caller's spend lock, so admissions and
// settlements see one outage at a time.

/**
 * Whether an outage keeps scheduled calls from starting at `at`. After its wait one call may try
 * again, but none that is `behind` others kept waiting by it.
 */
export async function claudeCallsStopped(tx: Tx, at: Date, fake: boolean, behind = false) {
  const open = await openOutage(tx, fake);
  return open !== undefined && (behind || at < open.retryAt);
}

/**
 * The scheduled call being admitted tries for everybody. The others wait for its answer. A call an
 * admin asked for claims nothing: its failure would only put off the next scheduled try.
 */
export async function claimClaudeRetry(tx: Tx, at: Date, fake: boolean) {
  const open = await openOutage(tx, fake);
  if (open && open.retryAt <= at)
    await tx
      .update(outages)
      .set({ retryAt: minutes(at, open.waitMinutes) })
      .where(eq(outages.id, open.id));
}

// One alert for each outage. A failed outbox write must never undo the settled call or the outage.
async function alertOutage(tx: Tx, { id, cause, fake }: typeof outages.$inferSelect) {
  try {
    await tx.transaction((savepoint) =>
      enqueueAdminAlert(savepoint, {
        type: 'claude_unavailable',
        eventKey: `claude-outage:${id}`,
        urgency: 'regular',
        params: { cause, fake },
        // Simulated runs exercise the outbox but never trigger email.
        ...(fake ? { recipients: [] } : {}),
      }),
    );
  } catch {
    // Never log an exception containing recipient data.
    console.warn('Claude outage alert could not be recorded');
  }
}

type SettledCall = {
  fake: boolean;
  startedAt: Date;
  finishedAt: Date;
  /** Null when Claude answered, whatever the answer was. */
  failure: ClaudeFailure | null;
  /** False for a call an admin asked for: it may end an outage but never lengthens the wait. */
  scheduled: boolean;
};

/**
 * Opens, continues or ends an outage after a call was settled, and answers whether one is open.
 * One alert names the cause when it opens. If that could not be written, the next failure tries
 * again. Call it after the run itself was updated.
 */
export async function settleClaudeOutage(tx: Tx, call: SettledCall): Promise<boolean> {
  const { fake, startedAt, finishedAt: now, failure } = call;
  const open = await openOutage(tx, fake);
  if (failure === 'stopped') return open !== undefined;
  if (open) {
    // The same alert once more, in case the first write failed.
    if (failure !== null) await alertOutage(tx, open);
    // Calls already under way when the outage began or continued say nothing new.
    if (startedAt <= open.failedAt) return true;
    if (failure === null) {
      await tx.update(outages).set({ endedAt: now }).where(eq(outages.id, open.id));
      return false;
    }
    if (call.scheduled) {
      const waitMinutes =
        CLAUDE_OUTAGE_WAITS.find((wait) => wait > open.waitMinutes) ?? open.waitMinutes;
      await tx
        .update(outages)
        .set({ failedAt: now, waitMinutes, retryAt: minutes(now, waitMinutes) })
        .where(eq(outages.id, open.id));
    }
    return true;
  }
  if (failure === null) return false;
  if (!CLAUDE_LASTING_FAILURES.some((kind) => kind === failure)) {
    const last = await tx
      .select({ status: runs.status })
      .from(runs)
      .where(
        and(
          eq(runs.fake, fake),
          gt(runs.reservedUsdE7, 0n),
          isNotNull(runs.finishedAt),
          or(isNull(runs.failure), ne(runs.failure, 'stopped')),
        ),
      )
      .orderBy(desc(runs.finishedAt), desc(runs.id))
      .limit(CLAUDE_OUTAGE_FAILURES);
    if (
      last.length < CLAUDE_OUTAGE_FAILURES ||
      last.some(({ status }) => status !== 'provider_error')
    )
      return false;
  }
  const [waitMinutes] = CLAUDE_OUTAGE_WAITS;
  const [outage] = await tx
    .insert(outages)
    .values({
      fake,
      cause: failure,
      startedAt: now,
      failedAt: now,
      waitMinutes,
      retryAt: minutes(now, waitMinutes),
    })
    .returning();
  await alertOutage(tx, outage!);
  return true;
}
