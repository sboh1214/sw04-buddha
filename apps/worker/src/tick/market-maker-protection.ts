import { checkMarketMakerProtection, marketMakerProtectionCandidates } from '@buddha/db';
import { marketBookEvent, marketChannel } from '@buddha/shared';
import { runScan } from '../jobs/scan.js';
import type { CheckTickCheck } from './check-tick.js';
import type { CheckTickDeps } from './checks.js';

/** #419. The tick clock narrows the set in one batch. Each candidate gets a
 * fresh decision under its market lock, including fills since that snapshot. */
export function marketMakerProtectionCheck({
  publish,
  enqueueMarketMaker,
}: CheckTickDeps): CheckTickCheck {
  return {
    name: 'market-maker-protection',
    async run({ markets, now, db }) {
      const active = markets
        .filter((market) => market.m15Rules && market.status === 'open' && market.closeAt > now)
        .map((market) => market.id);
      if (active.length === 0) return;
      const candidates = await marketMakerProtectionCandidates(db, active, now);
      const { failed, failures } = await runScan(candidates, async (marketId) => {
        const entry = await checkMarketMakerProtection(db, marketId);
        if (!entry) return;
        // Entry always requests a refresh, even when every resting order was safe.
        await Promise.all([
          entry.bookChanged &&
            publish(marketChannel(marketId), marketBookEvent(marketId, entry.enteredAt)),
          enqueueMarketMaker(marketId, entry.generation),
        ]);
      });
      const first = failures[0];
      if (first) {
        throw new Error(`Bot protection failed in ${failed} market(s), first ${first.marketId}`, {
          cause: first.err,
        });
      }
    },
  };
}
