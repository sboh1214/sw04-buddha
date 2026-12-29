import {
  ADMIN_ALERT_GROUP_TYPES,
  OPERATIONS_STUCK_AFTER_MINUTES,
  kstDateOf,
  kstStartOfDate,
  openHoldOf,
} from '@buddha/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import { readOperationsCounts } from './admin-alerts.js';
import type { Db } from './client.js';
import { payoutDelayedSql } from './ledger-held-markets.js';
import { readKnownResultHolds } from './market-known-result-hold.js';
import { readMarketMakerOpenAttempts } from './market-maker-runtime.js';
import {
  adminAlerts,
  marketEvents,
  markets,
  reconciliationHolds,
  reconciliationResults,
} from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Same hold as the openings list, without loading assigned admins, warnings
// or profiles. A due market is not necessarily held during its first five minutes.
async function countOpeningHolds(tx: Tx, at: Date) {
  const scheduled = await tx
    .select({
      id: markets.id,
      scheduledOpenAt: markets.scheduledOpenAt,
      closeAt: markets.closeAt,
      statusEventAt: marketEvents.createdAt,
    })
    .from(markets)
    .leftJoin(marketEvents, eq(marketEvents.id, markets.statusEventId))
    .where(eq(markets.status, 'scheduled'));
  const ids = scheduled.map((row) => row.id);
  const holds = await readKnownResultHolds(tx, ids);
  const attempts = await readMarketMakerOpenAttempts(tx, ids);
  // The openings list also flags active known-result holds before the
  // planned opening time. Ordinary attempts still follow the grace period.
  return scheduled.filter(
    (row) =>
      holds.has(row.id) ||
      openHoldOf(
        {
          status: 'scheduled',
          scheduledOpenAt: row.scheduledOpenAt,
          closeAt: row.closeAt,
          statusEventAt: row.statusEventAt,
          // Only whether it is held is counted, not which settings hold it.
          settingKeys: [],
          knownResultHoldActive: holds.has(row.id),
          attempt: attempts.get(row.id) ?? null,
        },
        at,
      ),
  ).length;
}

/** #465. Read in the caller's REPEATABLE READ snapshot. Only incidents reset
 * at midnight KST. Unresolved queues carry over, including #450's two counts.
 * Every alert counts once, even with no recipients (notably #423 while off). */
export async function readDailyOperationsCounts(tx: Tx, at: Date) {
  const start = kstStartOfDate(kstDateOf(at)).toISOString();
  const through = at.toISOString();
  const stuck = new Date(at.getTime() - OPERATIONS_STUCK_AFTER_MINUTES * 60_000).toISOString();
  // readOperationsFailures marks settlement_failed and stuck at complete as
  // retryable. The same settling event anchors the latter's timeout.
  const {
    rows: [counts],
  } = await tx.execute<{
    reconciliationHolds: number;
    reconciliationFailures: number;
    settlementRetries: number;
    generationFailures: number;
    makerProtections: number;
    makerFaults: number;
    urgentStops: number;
  }>(sql`
    SELECT
      (SELECT count(*)::int FROM ${reconciliationHolds}
       WHERE recovered_at IS NULL) AS "reconciliationHolds",
      (SELECT count(*)::int FROM ${reconciliationResults}
       WHERE NOT passed AND checked_at BETWEEN ${start} AND ${through}) AS "reconciliationFailures",
      (SELECT count(*)::int FROM ${markets}
       LEFT JOIN ${marketEvents} e ON e.id = ${markets.statusEventId}
       WHERE ${markets.status} = 'settling' AND (
         ${payoutDelayedSql(markets.id)} OR
         coalesce(e.created_at, ${markets.resolvedAt}, ${markets.updatedAt}) <= ${stuck}
       )) AS "settlementRetries",
      count(*) FILTER (WHERE ${inArray(adminAlerts.type, [...ADMIN_ALERT_GROUP_TYPES.generation])})::int AS "generationFailures",
      count(*) FILTER (WHERE ${inArray(adminAlerts.type, [...ADMIN_ALERT_GROUP_TYPES.protection])})::int AS "makerProtections",
      count(*) FILTER (WHERE ${inArray(adminAlerts.type, [...ADMIN_ALERT_GROUP_TYPES.fault])})::int AS "makerFaults",
      count(*) FILTER (WHERE ${inArray(adminAlerts.type, [...ADMIN_ALERT_GROUP_TYPES.urgent])})::int AS "urgentStops"
    FROM ${adminAlerts}
    WHERE created_at BETWEEN ${start} AND ${through}
  `);
  if (!counts) throw new Error('Missing daily operations counts');
  const { drafts, reviews } = await readOperationsCounts(tx);
  return {
    ...counts,
    unreviewedDrafts: drafts,
    pendingReviews: reviews,
    openingHolds: await countOpeningHolds(tx, at),
  };
}
