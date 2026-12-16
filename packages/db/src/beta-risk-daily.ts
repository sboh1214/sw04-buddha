import { kstDateOf } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { observedMakerLosses } from './market-maker-reservation-total.js';
import { betaRiskDaily } from './schema/index.js';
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
        return { day, losses: await observedMakerLosses(tx) };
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

function mergeObservation(
  db: Db,
  day: string,
  losses: Awaited<ReturnType<typeof observedMakerLosses>>,
) {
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
    },
    { isolationLevel: 'read committed' },
  );
}

export async function readBetaRisk(tx: Tx, startDay: string, endDay: string) {
  const t = betaRiskDaily;
  const {
    rows: [result],
  } = await tx.execute<{
    observations: string;
    missed: string;
    maxHeldLossCoin: string | null;
    maxReservedLossCoin: string | null;
  }>(sql`SELECT coalesce(sum(${t.observations}),0)::text AS observations,
          coalesce(sum(${t.missed}),0)::text AS missed,
          max(${t.maxHeldLossCoin})::text AS "maxHeldLossCoin",
          max(${t.maxReservedLossCoin})::text AS "maxReservedLossCoin"
        FROM ${t} WHERE ${t.day} >= ${startDay} AND ${t.day} < ${endDay}`);
  if (!result) throw new Error('Missing daily risk aggregate');
  return result;
}
