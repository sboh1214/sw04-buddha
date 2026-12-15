import type { ReconciliationFinding } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import type { Db } from './client.js';

/** Read the same numeric variances as the pre-deployment baseline.
 * checkMarketSettlementBooks remains the authority for the hold, including
 * judgement and rule diagnostics with no corresponding asset discrepancy. */
export async function readSettlementWatch(
  reader: Pick<Db, 'execute'>,
  marketId: string,
): Promise<ReconciliationFinding[]> {
  const { rows } = await reader.execute<ReconciliationFinding>(sql`
    SELECT code,detail,expected::text,actual::text
    FROM public.maker_watch_settlement(${marketId}::uuid) ORDER BY code,detail`);
  return rows;
}
