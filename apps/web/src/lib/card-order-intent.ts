import { type MarketStatus, type Outcome, PRICE_MAX, PRICE_MIN } from '@buddha/shared';
import { type Route } from 'next';
import { type OrderBook } from './api';
import { type PersonalAreaView } from './market-detail';

export interface CardOrderIntent {
  outcome: Outcome;
  price: number | null;
}

function validPrice(price: number): boolean {
  return Number.isInteger(price) && price >= PRICE_MIN && price <= PRICE_MAX;
}

/** A card can suggest a limit. Only the reader can enter a quantity. */
export function cardOrderHref(slug: string, contract: Outcome, price: number | null): Route {
  const params = new URLSearchParams({ contract, side: 'buy', kind: 'gtc' });
  if (price !== null && validPrice(price)) params.set('price', String(price));
  return `/markets/${encodeURIComponent(slug)}?${params.toString()}` as Route;
}

export function parseCardOrderIntent(
  params: Pick<URLSearchParams, 'getAll'>,
): CardOrderIntent | null {
  const contracts = params.getAll('contract');
  const sides = params.getAll('side');
  const kinds = params.getAll('kind');
  const prices = params.getAll('price');
  const outcome = contracts[0];
  if (
    params.getAll('order').length !== 0 ||
    contracts.length !== 1 ||
    (outcome !== 'YES' && outcome !== 'NO') ||
    sides.length !== 1 ||
    sides[0] !== 'buy' ||
    kinds.length !== 1 ||
    kinds[0] !== 'gtc' ||
    prices.length > 1
  )
    return null;
  if (prices[0] === undefined) return { outcome, price: null };
  const price = Number(prices[0]);
  if (!validPrice(price) || String(price) !== prices[0]) return null;
  return { outcome, price };
}

/** Remove only the card fields from this entry, keeping unrelated filters and anchors. */
export function withoutCardOrderIntent(pathname: string, search: string, hash: string): string {
  const params = new URLSearchParams(search);
  for (const key of ['contract', 'side', 'kind', 'price']) params.delete(key);
  const rest = params.toString();
  return `${pathname}${rest ? `?${rest}` : ''}${hash}`;
}

/** HydrationBoundary updates a cached row in an effect, which can reset the query's
 * update count. Once this navigation's seed has arrived, a later successful read
 * on a slower browser clock must not put it back behind the hydration gate. */
export function marketReadiness(
  market: {
    fetchStatus: 'idle' | 'fetching' | 'paused';
    dataUpdatedAt: number;
    isFetchedAfterMount: boolean;
  },
  marketId: string,
  seedUpdatedAt: number,
  acceptedSeed?: string,
) {
  const seed = `${marketId}:${String(seedUpdatedAt)}`;
  const accepted =
    acceptedSeed === seed || market.isFetchedAfterMount || market.dataUpdatedAt >= seedUpdatedAt;
  return {
    acceptedSeed: accepted ? seed : undefined,
    pending: !accepted || market.fetchStatus !== 'idle',
  };
}

/** An expired or moved ask cannot supply a limit, and a no-ask link stays
 * blank even if liquidity has arrived since the card was shown. */
export function cardOrderEntry(
  intent: CardOrderIntent,
  facts: {
    marketId: string;
    status: MarketStatus | undefined;
    viewer: PersonalAreaView;
    accountKnown: boolean;
    accountFailed: boolean;
    blocked: boolean;
    closed: boolean;
    untouched: boolean;
    marketPending: boolean;
    bookPending: boolean;
    freshBook: OrderBook | undefined;
  },
): CardOrderIntent | 'wait' | 'drop' {
  if (!facts.untouched || facts.accountFailed || facts.blocked) return 'drop';
  if (facts.marketPending || facts.bookPending || !facts.status) return 'wait';
  if (facts.status !== 'open') return 'drop';
  if (facts.viewer === 'unknown' || !facts.accountKnown) return 'wait';
  if (facts.closed) return 'drop';
  const { freshBook } = facts;
  if (freshBook && (freshBook.marketId !== facts.marketId || freshBook.marketRejectReason !== null))
    return 'drop';
  const ask = freshBook?.contracts.find((c) => c.outcome === intent.outcome)?.bestAskCoin;
  return { outcome: intent.outcome, price: ask === intent.price ? intent.price : null };
}
