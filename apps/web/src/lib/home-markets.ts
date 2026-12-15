import type { MarketStatus } from '@buddha/shared';
import type { QueryClient } from '@tanstack/react-query';
import { HOME_MARKETS_KEY, MARKET_SCHEDULED_KEY, MARKETS_KEY } from './market-keys';
import { TrailingGate } from './market-live';
import { restartQueries } from './query-client';

/** Only the server can fill a vacated slot or decide when to combine
 * sections. A market edit can also change the ordinary and scheduled
 * grids. Keep searches, MY, theme grids and suggestions independent. */
export function refreshHomeMarkets(client: QueryClient, open = true, scheduled = true) {
  return restartQueries(client, MARKETS_KEY, ({ queryKey }) => {
    const section = queryKey[1];
    return (
      section === HOME_MARKETS_KEY[1] ||
      (open && typeof section === 'object') ||
      (scheduled && section === MARKET_SCHEDULED_KEY[1])
    );
  });
}

/** A burst of transitions can move cards between several lists. Queue
 * their union once. Existing rows still get the synchronous status patch. */
export function homeStatusRefresh(client: QueryClient, waitMs: number) {
  const gate = new TrailingGate(waitMs);
  const pending = new Set<MarketStatus>();
  return {
    arm(status: MarketStatus) {
      pending.add(status);
      gate.arm(() => {
        // A departing row can be in a compact section and still in flight
        // in the grid. Restart both reads before dropping the compact copy.
        const open = pending.has('open');
        const scheduled =
          open || pending.has('scheduled') || pending.has('draft') || pending.has('cancelled');
        pending.clear();
        void refreshHomeMarkets(client, true, scheduled);
      });
    },
    cancel() {
      pending.clear();
      gate.cancel();
    },
  };
}
