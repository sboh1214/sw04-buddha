import { schema } from '@buddha/db';
import type { MarketPauseNotice } from '@buddha/shared';
import { desc, eq } from 'drizzle-orm';
import type { Executor } from './market-item-rules.js';

export type PauseNotices = ReadonlyMap<string, MarketPauseNotice[]>;

/**
 * One query per detail, shared by both views of the admin response. Only the confirmed
 * notices live here: a pause the reconciliation made has none until an admin adds one.
 * The join key groups episodes internally and is not part of any public notice.
 */
export async function readPauseNotices(reader: Executor, marketId: string): Promise<PauseNotices> {
  const { marketPauses, marketPauseNotices: notices } = schema;
  const rows = await reader
    .select({
      pauseId: notices.pauseId,
      revision: notices.revision,
      note: notices.note,
      confirmedAt: notices.confirmedAt,
      nextNoticeAt: notices.nextNoticeAt,
    })
    .from(marketPauses)
    .innerJoin(notices, eq(notices.pauseId, marketPauses.id))
    .where(eq(marketPauses.marketId, marketId))
    .orderBy(desc(notices.revision));
  const byPause = new Map<string, MarketPauseNotice[]>();
  for (const row of rows) {
    const history = byPause.get(row.pauseId) ?? [];
    history.push({
      revision: row.revision,
      note: row.note,
      confirmedAt: row.confirmedAt.toISOString(),
      nextNoticeAt: row.nextNoticeAt.toISOString(),
    });
    byPause.set(row.pauseId, history);
  }
  return byPause;
}
