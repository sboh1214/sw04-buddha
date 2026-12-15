import { pgTable, uuid } from 'drizzle-orm/pg-core';
import { timestampTz } from './columns.js';
import { marketMakerRuntime } from './market-maker-runtime.js';

/** #419. Only an uninterrupted crossing needs state. A settings change
 * invalidates the timer, including a round trip through undecided. */
export const marketMakerLossWindows = pgTable('market_maker_loss_windows', {
  marketId: uuid()
    .primaryKey()
    .references(() => marketMakerRuntime.marketId, { onDelete: 'restrict' }),
  aboveSince: timestampTz().notNull(),
  lossSettingAt: timestampTz().notNull(),
  holdSettingAt: timestampTz().notNull(),
});
