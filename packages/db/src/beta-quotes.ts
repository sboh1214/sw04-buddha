import { sql } from 'drizzle-orm';
import { isMarketMakerRow } from './account-types.js';
import { user } from './schema/index.js';

/** #466, #467. Expects orders o joined to its owner. An incoming fill
 * counts only its posted remainder. A later withdrawal cannot erase it. */
export const postedMakerQuote = sql`${isMarketMakerRow(user)}
  AND o.time_in_force='gtc' AND o.status<>'rejected'
  AND o.cancel_reason IS DISTINCT FROM 'self_trade'
  AND (o.status<>'filled' OR EXISTS(SELECT 1 FROM fills f WHERE f.resting_order_id=o.id))
  AND NOT EXISTS(SELECT 1 FROM market_maker_protection_events e WHERE e.unposted_order_id=o.id)`;
