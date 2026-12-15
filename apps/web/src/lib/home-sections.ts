import { type HomeMarkets, type MarketSummary } from './api';
import { CLOSING_SOON_MS } from './market-admin';
import { joinMarket } from './market-live';

/**
 * Keep the API's order, limits and low-volume fallback. The paged list and the
 * compact sections are separate snapshots. An id in both can already have a
 * newer status or price in one of them. Resolve that before assigning its place.
 */
export function arrangeHomeMarkets(
  pages: MarketSummary[],
  sections: HomeMarkets | undefined,
  category: string | undefined,
  now: number | undefined,
  gridReadLater = false,
) {
  const leads = category === undefined ? (sections?.featured ?? []) : [];
  const closing = sections?.closing ?? [];
  const settled = sections?.settled ?? [];
  const current = new Map<string, MarketSummary>();
  const grid = new Map<string, MarketSummary>();
  for (const row of pages) {
    grid.set(row.id, joinMarket(grid.get(row.id), row));
  }
  for (const [id, row] of grid) current.set(id, row);
  for (const row of [...leads, ...closing, ...settled]) {
    const joined = joinMarket(current.get(row.id), row);
    const listed = grid.get(row.id);
    // Section membership and quotes are independent. On a common status
    // revision prefer the later fill count, then the more recent read.
    const newerBook =
      listed &&
      listed.status === row.status &&
      listed.statusEventId === row.statusEventId &&
      (listed.tradeCount > row.tradeCount ||
        (listed.tradeCount === row.tradeCount && gridReadLater));
    current.set(row.id, newerBook ? { ...joined, bestAsks: listed.bestAsks } : joined);
  }
  const shown = new Set<string>();
  let nextChange: number | undefined;
  const schedule = (time: number) => {
    if (Number.isFinite(time) && (nextChange === undefined || nextChange > time)) nextChange = time;
  };
  function pick(source: MarketSummary[], eligible: (row: MarketSummary) => boolean) {
    const result: MarketSummary[] = [];
    for (const { id } of source) {
      const row = current.get(id);
      if (!row || shown.has(id) || !eligible(row)) continue;
      shown.add(id);
      if (row.status === 'open') schedule(Date.parse(row.closeAt));
      result.push(row);
    }
    return result;
  }

  const trading = (row: MarketSummary) =>
    row.status === 'open' && (now === undefined || Date.parse(row.closeAt) > now);
  const featured = pick(leads, (row) => {
    const selection = row.operatorRecommendation;
    if (!trading(row) || !selection?.slot) return false;
    const expiry = Date.parse(selection.expiresAt);
    if (now !== undefined && !(expiry > now)) return false;
    schedule(expiry);
    return true;
  });
  const closingSoon = pick(closing, (row) => {
    if (!trading(row)) return false;
    // A later poll may have crossed the 24h boundary since the last timer.
    const enters = Date.parse(row.closeAt) - CLOSING_SOON_MS;
    if (now === undefined || enters <= now) return true;
    schedule(enters);
    return false;
  });
  const tradable = pick(pages, trading);
  const recentlySettled = pick(settled, (row) => row.status === 'settled');
  return { featured, tradable, closing: closingSoon, settled: recentlySettled, shown, nextChange };
}
