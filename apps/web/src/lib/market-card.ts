import { copy } from '@/copy';
import { type MarketSummary } from './api';
import { CLOSING_SOON_MS, formatNoPrice, formatYesPrice } from './market-admin';

/** M15-D11, D28: exactly 24 elapsed hours from the actual opening. */
const NEW_MARKET_MS = 24 * 60 * 60 * 1000;
export type CardLabelsInput = Pick<
  MarketSummary,
  'status' | 'openAt' | 'closeAt' | 'operatorRecommendation'
>;

export function cardLabels(market: CardLabelsInput, now: number | undefined) {
  const labels: ('recommendation' | 'new' | 'closing')[] = [];
  if (market.status !== 'open' || now === undefined) return labels;
  const remaining = Date.parse(market.closeAt) - now;
  const open = market.openAt === null ? null : Date.parse(market.openAt);
  if (!(remaining > 0) || (open !== null && now < open)) return labels;
  const recommendation = market.operatorRecommendation;
  if (recommendation && now < Date.parse(recommendation.expiresAt)) labels.push('recommendation');
  if (open !== null && now < open + NEW_MARKET_MS) labels.push('new');
  if (remaining <= CLOSING_SOON_MS) labels.push('closing');
  return labels;
}

/** One timer for all label changes and closing the card's buy links. */
export function cardChangeWait(
  openAt: string | null,
  closeAt: string,
  expiresAt: string | undefined,
  now: number,
): number | null {
  const close = Date.parse(closeAt);
  if (!(close > now)) return null;
  const changes = [close - CLOSING_SOON_MS, close];
  if (openAt !== null) {
    const open = Date.parse(openAt);
    changes.push(open, open + NEW_MARKET_MS);
  }
  if (expiresAt) changes.push(Date.parse(expiresAt));
  // Keep even a distant close within the timeout range. Recheck on wakeup.
  return Math.min(86_400_000, Math.min(...changes.filter((at) => at > now)) - now);
}

/**
 * The arithmetic behind the card's two outcome rows (ADR-0041's Kalshi tile, PLAN 11.1-1): the
 * price each row shows and the words a screen reader hears for it — and the footer's 참여자
 * line beside them. Pure functions of the row, so a node test pins the text and the component
 * only lays it out. A market with no fill has no `lastPrice`, so its two rows keep their labels
 * and carry no reading: the card prints '—' in the pills and says 체결 없음 once beside them (N02
 * §5, owner decision #125 in ADR-0048). No initial setting stands in for a price.
 *
 * Nothing here is domain maths in PLAN 11.5's sense: `lastPrice` is the last fill's price as the
 * API sends it (1..99, `priceSchema`), and the two rows are that number and its complement. The
 * NO row is a display complement (ADR-0061 decision 1, item 2): YES and NO on one card add up
 * to 100, while what a NO contract costs is what the order book offers, never this. The card
 * once printed Kalshi's payout multiple ("1.59x") beside each row; it no longer does (O-21 in
 * ADR-0047, ADR-0062).
 */

/** One of the tile's two rows: YES first, NO second, as `outcomeRows` orders them. */
export interface OutcomeRow {
  key: 'yes' | 'no';
  /** The visible label, `copy.yes` / `copy.no`: the words that carry the meaning (PLAN 11.2). */
  label: string;
  /**
   * The bar's colour token, `row.first`/`row.second`: the design's pair (ADR-0217 I-3) — Kalshi's
   * green and blue in `current`, the YES and NO strokes in clean and 돌맹. theme/system.ts says
   * why it is no contrast pair: the label beside it carries the meaning.
   */
  accent: 'row.first' | 'row.second';
  /** What the row reads at the last fill's price, or `null` before the first fill (N02 §5). */
  reading: OutcomeReading | null;
}

/** A row's reading, both halves from the same `lastPrice`. */
export interface OutcomeReading {
  /** The whole-Coin reading the pill shows: `lastPrice` for YES, its complement for NO. */
  percent: number;
  /**
   * `formatYesPrice` / `formatNoPrice` — "YES 63 Coin" / "NO 37 Coin": the bar's `aria-label`, so the
   * row is read by its reading and not by the bare "63 Coin" the pill paints.
   */
  accessibleName: string;
}

/**
 * The NO side of a reading, the complement of the same `lastPrice`, for the reason
 * `formatNoPrice` gives: YES and NO on one card always add up to 100.
 */
export function noPrice(lastPrice: number): number {
  return 100 - lastPrice;
}

/**
 * The two rows in the order the tile draws them: YES (`row.first`) then NO (`row.second`), in the
 * design's colours (ADR-0217 I-3).
 * `null` — no fill yet — gives the same two rows with no reading, never a made-up one.
 */
export function outcomeRows(lastPrice: number | null): [OutcomeRow, OutcomeRow] {
  return [
    {
      key: 'yes',
      label: copy.yes,
      accent: 'row.first',
      reading: lastPrice === null ? null : readingOf(lastPrice, formatYesPrice(lastPrice)),
    },
    {
      key: 'no',
      label: copy.no,
      accent: 'row.second',
      reading: lastPrice === null ? null : readingOf(noPrice(lastPrice), formatNoPrice(lastPrice)),
    },
  ];
}

function readingOf(percent: number, accessibleName: string): OutcomeReading {
  return { percent, accessibleName };
}

/**
 * The footer's '참여자 N' (ADR-0062): `traderCount`, the market's participants — never
 * `tradeCount`, the number of fills, which the same `MarketSummary` carries and which is 0
 * alongside it on every market that has not traded. A 0 is written as 0, not hidden (ADR-0061
 * decision 1, item 4). The spelling is the detail header's (market-detail.tsx): the count as
 * `String` writes it, not through `toLocaleString`, so the server's ICU data and the browser's
 * never have to agree on the string.
 */
export function participantsText(market: Pick<MarketSummary, 'traderCount'>): string {
  return `${copy.marketTraders} ${String(market.traderCount)}`;
}

/**
 * The footer's '최근 체결 <절대 시각>' (#61, ADR-0136; ADR-0135 decision 1 item 1): the instant of
 * the fill that set the price, `lastFillAt`, in every status — an ended or cancelled card keeps
 * its last price and its time (ADR-0135 A2). Null with no fill ('체결 없음'), and the slot stays
 * empty. The ISO instant as the API sent it: the card formats it, and no clock is read.
 */
export function lastFillLine(market: Pick<MarketSummary, 'lastFillAt'>): string | null {
  return market.lastFillAt;
}

/**
 * The close line's '예정 개장 <절대 시각>' (#61, ADR-0136; ADR-0135 A3): the scheduled open while
 * the market is 개장 예정, by its status alone — one whose scheduled time has passed and which the
 * worker has not opened yet (a close already passed, a held ledger, a few seconds' lag) still
 * says it, as the detail's rules show the time until the open (ADR-0098). Null in every other
 * status, and on a market made before #22, which has none: nothing stands in for it.
 */
export function opensAtLine(
  market: Pick<MarketSummary, 'status' | 'scheduledOpenAt'>,
): string | null {
  return market.status === 'scheduled' ? market.scheduledOpenAt : null;
}

/**
 * What the card's close line holds (#61, ADR-0136; ADR-0135 결과 4): the countdown, which reads
 * 마감됨 once a market has closed or was cancelled after its open (ADR-0062 decision 2), or
 * nothing for a market cancelled before it ever opened (`openAt` null, the two-admin cancel of a
 * 개장 예정 market, #20) — it had no trading to close. The card keeps the line's height either way.
 */
export function closeLineKind(
  market: Pick<MarketSummary, 'status' | 'openAt'>,
): 'countdown' | 'blank' {
  return market.status === 'cancelled' && market.openAt === null ? 'blank' : 'countdown';
}
