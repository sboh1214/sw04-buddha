import { clockTimestamp, lockMarket, openScheduledMarket, schema, type Db } from '@buddha/db';
import { eq } from 'drizzle-orm';

/**
 * Opens a due SCHEDULED market as the worker's `market.open` job does (apps/worker
 * market-open.ts): under the market lock, at the database clock, source `job`.
 */
export async function openAsWorker(db: Db, marketId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockMarket(tx, marketId);
    const [market] = await tx
      .select()
      .from(schema.markets)
      .where(eq(schema.markets.id, marketId))
      .for('update');
    const result = await openScheduledMarket(tx, {
      market: market!,
      now: await clockTimestamp(tx),
      actorId: null,
      source: 'job',
    });
    if (!result.opened) throw new Error(`Market ${marketId} did not open: ${result.reason}`);
  });
}
