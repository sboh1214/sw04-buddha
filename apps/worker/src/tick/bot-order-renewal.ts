import { marketMakerRenewalCandidates, renewMarketMakerOrders } from '@buddha/db';
import { runScan } from '../jobs/scan.js';
import type { CheckTickCheck } from './check-tick.js';

/** #425. Use the shared snapshot only to narrow the batch. After expiry and
 * signal checks, recheck every candidate under its market lock. Extending a
 * deadline in place leaves the public book and the bot generation unchanged. */
export const botOrderRenewalCheck: CheckTickCheck = {
  name: 'bot-order-renewal',
  botOrders: true,
  async run({ markets, now, db }) {
    const active = markets
      .filter(
        ({ status, closeAt, runtime, botOrders }) =>
          status === 'open' &&
          closeAt > now &&
          runtime.desiredEnabled &&
          runtime.state === 'ready' &&
          runtime.completedGeneration === runtime.generation &&
          botOrders?.some(({ expiresAt }) => expiresAt > now),
      )
      .map(({ id }) => id);
    if (!active.length) return;
    const candidates = await marketMakerRenewalCandidates(db, active, now);
    const { failed, failures } = await runScan(candidates, (id) => renewMarketMakerOrders(db, id));
    const first = failures[0];
    if (first) {
      throw new Error(`Bot order renewal failed in ${failed} market(s), first ${first.marketId}`, {
        cause: first.err,
      });
    }
  },
};
