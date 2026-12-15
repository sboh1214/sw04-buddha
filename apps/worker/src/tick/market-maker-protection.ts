import {
  checkMarketMakerProtection,
  checkMarketMakerTrial,
  marketMakerProtectionCandidates,
  marketMakerTrialCandidates,
} from '@buddha/db';
import { marketBookEvent, marketChannel } from '@buddha/shared';
import { runScan } from '../jobs/scan.js';
import type { CheckTickCheck } from './check-tick.js';
import type { CheckTickDeps } from './checks.js';

/** #419, #421. The tick clock narrows the set in one batch. Each candidate gets a
 * fresh decision under its market lock, including fills since that snapshot. */
export function marketMakerSignalCheck(
  { publish, enqueueMarketMaker }: CheckTickDeps,
  signal: 'protection' | 'trial',
): CheckTickCheck {
  const find = signal === 'trial' ? marketMakerTrialCandidates : marketMakerProtectionCandidates;
  const check = signal === 'trial' ? checkMarketMakerTrial : checkMarketMakerProtection;
  return {
    name: `market-maker-${signal}`,
    async run({ markets, now, db }) {
      const active = markets
        .filter((market) => market.m15Rules && market.status === 'open' && market.closeAt > now)
        .map((market) => market.id);
      if (active.length === 0) return;
      const candidates = await find(db, active, now);
      const { failed, failures } = await runScan(candidates, async (marketId) => {
        const entry = await check(db, marketId);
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
        throw new Error(`Bot ${signal} failed in ${failed} market(s), first ${first.marketId}`, {
          cause: first.err,
        });
      }
    },
  };
}
