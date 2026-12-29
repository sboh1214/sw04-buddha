import { MARKET_MAKER_PROTECTION_SETTINGS, RELEASE_SETTINGS, kstDateOf } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { observedMakerLosses } from './market-maker-reservation-total.js';
import { getReleaseSetting } from './release-settings.js';
import { betaRiskDaily, betaRiskMarketDaily } from './schema/index.js';
import { clockTimestamp } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Compute each market's worst result first. Adding market peaks taken
// at different times would overstate the observed portfolio maximum.
export async function recordBetaRisk(db: Db) {
  let attemptedDay: string | undefined;
  const { day, losses } = await db
    .transaction(
      async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
        const day = kstDateOf(await clockTimestamp(tx));
        attemptedDay = day;
        const losses = await observedMakerLosses(tx);
        const { value } = await getReleaseSetting(
          tx,
          RELEASE_SETTINGS,
          MARKET_MAKER_PROTECTION_SETTINGS.lossCoin,
        );
        return {
          day,
          losses: losses && { ...losses, limit: value === null ? null : BigInt(value) },
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    )
    .catch(async (error: unknown) => {
      // A timeout aborts the snapshot. Count it only after rollback, against
      // the scan's database day even if the clock has since crossed midnight.
      if (attemptedDay !== undefined) {
        try {
          await mergeObservation(db, attemptedDay, null);
        } catch (writeError) {
          throw new AggregateError([error, writeError], 'Risk scan and missed count both failed', {
            cause: writeError,
          });
        }
      }
      throw error;
    });
  return mergeObservation(db, day, losses);
}

type Observation = NonNullable<Awaited<ReturnType<typeof observedMakerLosses>>> & {
  /** The cumulative-risk limit in force; null while undecided. */
  limit: bigint | null;
};

function mergeObservation(db: Db, day: string, losses: Observation | null) {
  // A concurrent scan may already have changed this day since our snapshot.
  // Merge the captured amounts into the latest row without repeating the scan.
  return db.transaction(
    async (tx) => {
      await tx.execute(sql`SET LOCAL statement_timeout = '5s'`);
      const t = betaRiskDaily;
      await tx
        .insert(t)
        .values({
          day,
          observations: losses ? 1 : 0,
          missed: losses ? 0 : 1,
          maxHeldLossCoin: losses?.held ?? null,
          maxReservedLossCoin: losses?.reserved ?? null,
        })
        .onConflictDoUpdate({
          target: t.day,
          set: {
            observations: sql`${t.observations} + excluded.observations`,
            missed: sql`${t.missed} + excluded.missed`,
            maxHeldLossCoin: sql`greatest(${t.maxHeldLossCoin}, excluded.max_held_loss_coin)`,
            maxReservedLossCoin: sql`greatest(${t.maxReservedLossCoin}, excluded.max_reserved_loss_coin)`,
          },
        });
      // The day's row above orders concurrent writers. The first loss merged stays the first.
      if (!losses?.markets.length) return;
      const m = betaRiskMarketDaily;
      await tx
        .insert(m)
        .values(
          losses.markets.map(({ marketId, held }) => ({
            day,
            marketId,
            firstHeldLossCoin: held,
            maxHeldLossCoin: held,
            limitReached: losses.limit !== null && held >= losses.limit,
          })),
        )
        .onConflictDoUpdate({
          target: [m.day, m.marketId],
          set: {
            maxHeldLossCoin: sql`greatest(${m.maxHeldLossCoin}, excluded.max_held_loss_coin)`,
            limitReached: sql`${m.limitReached} OR excluded.limit_reached`,
          },
        });
    },
    { isolationLevel: 'read committed' },
  );
}

export async function readBetaRisk(tx: Tx, startDay: string, endDay: string) {
  const t = betaRiskDaily;
  const m = betaRiskMarketDaily;
  const {
    rows: [result],
  } = await tx.execute<{
    observations: string;
    missed: string;
    maxHeldLossCoin: string | null;
    maxReservedLossCoin: string | null;
    slowLossMarkets: string;
  }>(sql`SELECT coalesce(sum(${t.observations}),0)::text AS observations,
          coalesce(sum(${t.missed}),0)::text AS missed,
          max(${t.maxHeldLossCoin})::text AS "maxHeldLossCoin",
          max(${t.maxReservedLossCoin})::text AS "maxReservedLossCoin",
          (SELECT count(*)::text FROM (
            SELECT 1 FROM ${m} WHERE ${m.day} >= ${startDay} AND ${m.day} < ${endDay}
            GROUP BY ${m.marketId}
            HAVING NOT bool_or(${m.limitReached})
              AND max(${m.maxHeldLossCoin}) > (array_agg(${m.firstHeldLossCoin} ORDER BY ${m.day}))[1]
          ) slow) AS "slowLossMarkets"
        FROM ${t} WHERE ${t.day} >= ${startDay} AND ${t.day} < ${endDay}`);
  if (!result) throw new Error('Missing daily risk aggregate');
  return result;
}
