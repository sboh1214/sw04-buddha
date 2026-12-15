import { expireBotOrders } from '@buddha/db';
import { marketBookEvent, marketChannel } from '@buddha/shared';
import { runScan } from '../jobs/scan.js';
import type { CheckTickCheck } from './check-tick.js';
import type { CheckTickDeps } from './checks.js';

/**
 * #424: the snapshot only picks markets. A missed second is harmless: compare the stored
 * deadline to the DB clock, even if the bot has stopped or the setting has changed since posting.
 * expireBotOrders checks again under the market lock, including races and ledger holds.
 */
export function botOrderExpiryCheck({
  publish,
  enqueueMarketMaker,
}: CheckTickDeps): CheckTickCheck {
  return {
    name: 'bot-order-expiry',
    botOrders: true,
    async run({ markets, now, db }) {
      const due = markets
        .filter(
          (market) =>
            market.m15Rules &&
            market.botOrders?.some((order) => order.expiresAt !== null && order.expiresAt <= now),
        )
        .map((market) => market.id);
      const { failed, failures } = await runScan(due, async (marketId) => {
        const result = await expireBotOrders(db, marketId);
        if (!result) return;
        // Both are best effort after COMMIT. The minute scan can still find the dirty generation.
        await Promise.all([
          publish(marketChannel(marketId), marketBookEvent(marketId, result.expiredAt)),
          result.generation !== null && enqueueMarketMaker(marketId, result.generation),
        ]);
      });
      // Finish the other markets first, then let the tick count and rate-limit the failure.
      const first = failures[0];
      if (first) {
        throw new Error(`Bot order expiry failed in ${failed} market(s), first ${first.marketId}`, {
          cause: first.err,
        });
      }
    },
  };
}
