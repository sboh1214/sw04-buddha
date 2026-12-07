import {
  schema,
  seedScheduledEventSql,
  withdrawSeedScheduledMarket,
  type Db,
  type SeedWithdrawSkipReason,
} from '@buddha/db';
import { MARKET_SCAN_BATCH_MAX, marketChannel, type MarketStatusEvent } from '@buddha/shared';
import { and, asc, eq, lte, sql } from 'drizzle-orm';
import { type Publish } from '../realtime.js';
import { runScan, type ScanFailure } from './scan.js';

export type SeedWithdrawResult =
  | { outcome: 'withdrawn'; marketId: string; statusEventId: number; withdrawnAt: Date }
  | { outcome: 'skipped'; marketId: string; reason: SeedWithdrawSkipReason };

export interface SeedWithdrawScanResult {
  /** Seed 개장 예정 markets the scan took down to a draft. */
  withdrawn: number;
  /** Found by the read, then no longer due, SCHEDULED or the seed's under the lock. */
  skipped: number;
  /** Markets whose withdraw rejected; the scan went on to the next one (scan.ts). */
  failed: number;
  failures: ScanFailure[];
}

/**
 * One seed 개장 예정 market (ADR-0210) back to a draft at its close: `withdrawSeedScheduledMarket`
 * (@buddha/db seed-scheduled.ts) in a transaction of its own — the market lock, the row, the DB
 * clock, then SCHEDULED, the close and the seed's status event re-checked under the lock, and the
 * scheduled → draft transition (`seed_withdrawn`, actor null). No admin record, notice or job.
 *
 * Published after COMMIT, best effort (`Publish` never throws): `market:status` with `draft`, its
 * ordering key the `seed_withdrawn` event — the list and the detail drop the market as an admin's
 * 되돌리기 makes them. Nothing on a skip.
 */
export async function withdrawSeedMarket(
  db: Db,
  marketId: string,
  publish: Publish,
): Promise<SeedWithdrawResult> {
  const done = await db.transaction((tx) => withdrawSeedScheduledMarket(tx, marketId));
  if (!done.withdrawn) return { outcome: 'skipped', marketId, reason: done.reason };
  const event: MarketStatusEvent = {
    type: 'market:status',
    marketId,
    status: 'draft',
    resolvedResult: null,
    statusEventId: String(done.statusEventId),
    ts: done.at.toISOString(),
  };
  await publish(marketChannel(marketId), event);
  return {
    outcome: 'withdrawn',
    marketId,
    statusEventId: done.statusEventId,
    withdrawnAt: done.at,
  };
}

/**
 * The close scan's first step (ADR-0210): every seed 개장 예정 market whose close has passed, taken
 * down to a draft so no '개장 예정 · 마감됨' stays public — the open never opens one (its scheduled
 * open is null) and the close takes OPEN and PAUSED alone. SCHEDULED, `close_at <= now()` and the
 * status event the seed's own (`seedScheduledEventSql`) in the read, oldest close first, at most
 * MARKET_SCAN_BATCH_MAX per run: an approved market whose close came before its open is no
 * candidate, and waits for an admin as before. Each in its own transaction with each failure caught
 * (`runScan`); the read is plain, and `withdrawSeedMarket` re-checks everything under the lock. No
 * index of its own: the SCHEDULED set is small, and `markets_status_close_at_idx` serves the
 * status and close prefix.
 */
export async function withdrawLapsedSeedScheduledMarkets(
  db: Db,
  publish: Publish,
): Promise<SeedWithdrawScanResult> {
  const due = await db
    .select({ id: schema.markets.id })
    .from(schema.markets)
    .innerJoin(schema.marketEvents, eq(schema.marketEvents.id, schema.markets.statusEventId))
    .where(
      and(
        eq(schema.markets.status, 'scheduled'),
        lte(schema.markets.closeAt, sql`now()`),
        eq(schema.marketEvents.marketId, schema.markets.id),
        seedScheduledEventSql(schema.marketEvents),
      ),
    )
    .orderBy(asc(schema.markets.closeAt), asc(schema.markets.id))
    .limit(MARKET_SCAN_BATCH_MAX);

  const { results, failed, failures } = await runScan(
    due.map(({ id }) => id),
    (id) => withdrawSeedMarket(db, id, publish),
  );
  const withdrawn = results.filter((result) => result.outcome === 'withdrawn').length;
  return { withdrawn, skipped: results.length - withdrawn, failed, failures };
}
