import { sql } from 'drizzle-orm';
import { isMarketMakerRow } from './account-types.js';
import { user } from './schema/index.js';

/** #466, #467. Expects orders o joined to its owner. The bot only rests, so an accepted order was
 * posted whole, and a later withdrawal cannot erase it. */
export const postedMakerQuote = sql`${isMarketMakerRow(user)}
  AND o.status<>'rejected' AND NOT o.maker_quote_unposted`;
