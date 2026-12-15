import { sql, type SQL } from 'drizzle-orm';
import { marketRecommendations as r, markets as m } from './schema/index.js';

/**
 * One condition for public cards, leads, admin previews and slot reuse. Join by market id
 * before applying it. A pause, even when followed by a resume, ends an assignment.
 * Writers pass the database clock sampled after taking the relevant locks.
 */
export function activeMarketRecommendationSql(at?: Date): SQL {
  const now = at ? sql`${at.toISOString()}::timestamptz` : sql`statement_timestamp()`;
  return sql`(${m.status} = 'open'
    AND ${m.closeAt} > ${now}
    AND ${r.statusEventId} IS NOT DISTINCT FROM ${m.statusEventId}
    AND ${r.startsAt} <= ${now} AND ${r.expiresAt} > ${now})`;
}
