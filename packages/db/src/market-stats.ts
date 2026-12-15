import {
  RECOMMENDED_VOLUME_HOURS,
  isPreCloseMarketStatus,
  supersedes,
  type MarketFillStats,
} from '@buddha/shared';
import { and, desc, eq, lte, sql, type SQL } from 'drizzle-orm';
import { isFillExcludedSql } from './fill-classification-read.js';
import { isHumanAccountTypeSql } from './account-types.js';
import type { Db } from './client.js';
import type { FillRow } from './orders.js';
import { fills, marketPauses, markets } from './schema/index.js';

/*
 * 시장 통계 (#121, ADR-0116; ADR-0107 결정 1 #177 11–15항, 결정 4 #121 rows). The statistics on
 * `markets` — `last_price` (시장가격, the last fill's YES value), `last_fill_at` (its 갱신시각),
 * `volume_coin` (누적 거래량), `trade_count` and `trader_count` (사용자 참여자) — are written here
 * only, under the market lock. `placeOrder` records a filled intake; an approved #132
 * classification recounts only participants and advances `statsRevision`. Nothing else writes them: the open, the transitions, the close and its expiry
 * (#120), a cancel (#178), the quote (#179), a judgement, a settlement, the seed
 * (market-stats-writes.test.ts). The price history is the `fills` rows themselves, so the chart,
 * the recent fills and these values read one record, and each value can be recounted from it —
 * fills never change (`fills_keep_record`; `MARKET_STATS_CHECK_SQL`, test/orders.ts) — while #132 exclusions affect only participant/ranking views and #93 reads the raw financial facts. A person is judged by the account-type rule (#115) only,
 * as the book read already answered it (`OrderOwner.human`); this file never names the type.
 */

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Anything that reads: a transaction handle or the pooled `Db`. */
type Reader = Db | Tx;

/** The statistics columns: this module owns both fill increments and approved participant recounts. */
export type MarketStatsColumn =
  'lastPrice' | 'lastFillAt' | 'volumeCoin' | 'tradeCount' | 'traderCount' | 'statsRevision';

/**
 * What any other writer may set on a market row: every column but the statistics, which are
 * `never` rather than merely absent — TypeScript checks a missing key only on a fresh literal, so
 * a variable or a spread carrying `lastPrice` would pass an `Omit` alone. The status writers
 * (`transitionMarket`'s `set`), the admin create and edit, the supplement and the seed's column
 * helpers type their writes with it, so the compiler refuses a statistic there — the half of the
 * guard the static scan (market-stats-writes.test.ts) cannot read: an object handed to
 * `transitionMarket`, a variable or a spread passed to `.set(…)`/`.values(…)`. The scan pins each
 * such argument, so a new one is typed with this before it lands.
 */
export type MarketRowWrite = Partial<Omit<typeof markets.$inferInsert, MarketStatsColumn>> & {
  [K in MarketStatsColumn]?: never;
};

/**
 * How many of this intake's distinct human owners have no remaining normal fill in the market.
 * Both immutable incoming/resting owner snapshots count. A person whose every earlier fill was
 * excluded participates again on this new normal fill; hasMarketFill remains a separate raw fact.
 * Call under the market lock before writing the intake. Each wanted owner uses the corresponding
 * fills owner/market index and stops at its first normal fill.
 */
export async function newHumanParticipants(
  tx: Tx,
  marketId: string,
  humanOwnerIds: readonly string[],
): Promise<number> {
  const ids = [...new Set(humanOwnerIds)];
  if (ids.length === 0) return 0;
  const wanted = sql.join(
    ids.map((id) => sql`(${id}::text)`),
    sql`, `,
  );
  const result = await tx.execute<{ count: number }>(sql`
    SELECT count(*)::int AS count FROM (VALUES ${wanted}) wanted(id)
    WHERE EXISTS(SELECT 1 FROM ${fills} WHERE ${fills.marketId}=${marketId}::uuid
      AND ${fills.incomingOwnerId}=wanted.id AND ${isHumanAccountTypeSql(fills.incomingAccountType)}
      AND NOT ${isFillExcludedSql(fills.id)})
    OR EXISTS(SELECT 1 FROM ${fills} WHERE ${fills.marketId}=${marketId}::uuid
      AND ${fills.restingOwnerId}=wanted.id AND ${isHumanAccountTypeSql(fills.restingAccountType)}
      AND NOT ${isFillExcludedSql(fills.id)})`);
  const before = result.rows[0]?.count ?? 0;
  return ids.length - before;
}

/**
 * The last of an intake's fills by (`created_at`, `id`): the fill whose YES value is the market's
 * 시장가격 after the intake (`recordFillStats`' `last_price`, the badge's `lastPrice`). An intake's
 * fills share one instant, so it is the last in walk order. RangeError on an empty list.
 */
export function lastFillOf<Fill extends Pick<FillRow, 'id' | 'idText' | 'createdAt'>>(
  fills: readonly Fill[],
): Fill {
  if (fills.length === 0) throw new RangeError('an intake with no fill has no last fill');
  let last = fills[0]!;
  for (const fill of fills) {
    const at = fill.createdAt.getTime();
    const lastAt = last.createdAt.getTime();
    if (
      at > lastAt ||
      (at === lastAt && supersedes(fill.idText ?? fill.id, last.idText ?? last.id))
    ) {
      last = fill;
    }
  }
  return last;
}

export interface RecordFillStatsInput {
  marketId: string;
  /** The fills this intake recorded, every one of `marketId` (at least one). */
  fills: readonly FillRow[];
  /** `newHumanParticipants` of this intake, read before its first write. */
  newParticipants: number;
}

/**
 * The market's statistics after an intake's fills, in one UPDATE, read back (the `market:tick` the
 * caller publishes after COMMIT, @buddha/shared `marketTickEvent`):
 *
 * - `last_price`, `last_fill_at`: the YES value and the server time of the last fill by
 *   (`created_at`, `id`) — an intake's fills share one instant, so the last in walk order (#177
 *   11항: a NO fill at 37 is 63, a pair mint one fill at 100 − its NO price);
 * - `volume_coin` += Σ `amount_coin` (#177 12항: each match once, at the incoming contract's price
 *   × qty — the sum of the public recent fills' amounts), `trade_count` += the fills;
 * - `trader_count` += `newParticipants` (#177 13항); an independent approval may later recount it.
 *
 * Relative increments under the market's lock, after the intake's fills (a duplicate fill key
 * throws before, and the whole intake rolls back). `updated_at` is left as it is: a fill is no
 * edit of the market, and that instant is the `ts` a republished `market:status` carries.
 * RangeError on an empty list: an intake that filled nothing writes nothing here.
 */
export async function recordFillStats(
  tx: Tx,
  input: RecordFillStatsInput,
): Promise<MarketFillStats> {
  const { marketId, newParticipants } = input;
  if (input.fills.length === 0) throw new RangeError('an intake with no fill records no statistic');
  if (!(Number.isInteger(newParticipants) && newParticipants >= 0)) {
    throw new RangeError(`new participants must be a count, got ${String(newParticipants)}`);
  }
  let volume = 0n;
  for (const fill of input.fills) {
    if (fill.marketId !== marketId) {
      throw new RangeError(`fill ${String(fill.id)} is not of market ${marketId}`);
    }
    volume += fill.amountCoin;
  }
  const last = lastFillOf(input.fills);
  const [row] = await tx
    .update(markets)
    .set({
      lastPrice: last.yesPriceCoin,
      lastFillAt: last.createdAt,
      volumeCoin: sql`${markets.volumeCoin} + ${volume}`,
      tradeCount: sql`${markets.tradeCount} + ${input.fills.length}`,
      traderCount: sql`${markets.traderCount} + ${newParticipants}`,
      statsRevision: sql`${markets.statsRevision} + 1`,
      // A fill is not an edit: drizzle's `$onUpdate` would stamp the host clock here.
      updatedAt: sql`${markets.updatedAt}`,
    })
    .where(eq(markets.id, marketId))
    .returning({
      lastPrice: markets.lastPrice,
      lastFillAt: markets.lastFillAt,
      volumeCoin: markets.volumeCoin,
      tradeCount: markets.tradeCount,
      traderCount: markets.traderCount,
      statsRevision: markets.statsRevision,
    });
  if (row === undefined) throw new RangeError(`market ${marketId} does not exist`);
  return {
    fillId: last.idText ?? String(last.id),
    quantity: last.qty,
    lastPrice: row.lastPrice!,
    lastFillAt: row.lastFillAt!,
    volumeCoin: row.volumeCoin,
    tradeCount: row.tradeCount,
    traderCount: row.traderCount,
    statsRevision: row.statsRevision,
  };
}

/**
 * `RECOMMENDED_VOLUME_HOURS` hours before the database clock, to the millisecond (ADR-0065's
 * `asOf` rule, as `marketOrder`'s first page reads it): the instant `Market.lastPrice24hAgo` is
 * read at (ADR-0107 결정 4 #121 '변화량'). The closed end beside 추천's `(asOf − 24h, asOf]`: a
 * fill exactly 24 hours old is the baseline and not in the 24-hour volume.
 */
export const DAY_AGO: SQL = sql`date_trunc('milliseconds', now())
  - make_interval(hours => ${RECOMMENDED_VOLUME_HOURS})`;

/**
 * DAY_AGO taken at the instant `at` (#146, ADR-0183; 146-3): `RECOMMENDED_VOLUME_HOURS` hours
 * before it, to the millisecond (a JS Date holds no finer), with the same closed end in
 * `marketPriceAt` (`lte`: a fill exactly 24 hours before `at` is the baseline). The price alert
 * reads the badge's baseline as it stood at the intake's fill instant (ADR-0183 I-7).
 */
export function dayBefore(at: Date): SQL {
  return sql`${at.toISOString()}::timestamptz - make_interval(hours => ${RECOMMENDED_VOLUME_HOURS})`;
}

/**
 * The 시장가격 of `marketId` as of `at` (a timestamptz expression, read inside the statement): the
 * YES value of the last fill at or before it by (`created_at`, `id`), or null when it had none —
 * the open's 50% is never a price (N02 §5). One backward descent of
 * `fills_market_id_created_at_id_idx`. The change badge's baseline (`DAY_AGO`); #146's alerts
 * read it at a day before the intake's fill instant (`dayBefore(at)`, price-notifications.ts —
 * the badge's value at that instant, 146-3), and #64's chart may read it at other instants.
 */
export async function marketPriceAt(
  executor: Reader,
  marketId: string,
  at: SQL,
): Promise<number | null> {
  const [row] = await executor
    .select({ yesPriceCoin: fills.yesPriceCoin })
    .from(fills)
    .where(and(eq(fills.marketId, marketId), lte(fills.createdAt, at)))
    .orderBy(desc(fills.createdAt), desc(fills.id))
    .limit(1);
  return row?.yesPriceCoin ?? null;
}

/**
 * The instant trading in `market` ended, as the chart closes its window there (#64, ADR-0139;
 * ADR-0135 결과 4 '실제 거래 종료 시각'), or null while the window is still open:
 *
 * - a pre-close market (scheduled, open, paused) ended at `close_at` once that is due by `now` —
 *   it is already 마감 before the worker moves it (ADR-0115, the intake gate's own reading), a
 *   pause meeting `close_at` included — and is open otherwise;
 * - a market that never opened (cancelled before its opening) has no trading to end;
 * - any other ended at its early close — the `ended_at` of its `early_closed` pause, the column
 *   the public judging record carries as `pauses[].endedAt` — or else at `close_at`; never at
 *   its last fill. Cut to `now`: an early close is approved only before `close_at`
 *   (`endMarketPause`), so the cut binds only a clock read behind the row.
 *
 * `now` is the database clock the caller read the row with. Read outside the row's snapshot is
 * fine: an ended market's end is written by the transaction that closed it and never changes.
 */
export async function marketTradingEndedAt(
  reader: Reader,
  market: Pick<typeof markets.$inferSelect, 'id' | 'status' | 'openAt' | 'closeAt'>,
  now: Date,
): Promise<Date | null> {
  if (isPreCloseMarketStatus(market.status)) {
    return market.closeAt.getTime() <= now.getTime() ? market.closeAt : null;
  }
  if (market.openAt === null) return null;
  const [row] = await reader
    .select({ endedAt: marketPauses.endedAt })
    .from(marketPauses)
    .where(and(eq(marketPauses.marketId, market.id), eq(marketPauses.endKind, 'early_closed')))
    .orderBy(desc(marketPauses.endedAt))
    .limit(1);
  const ended = row?.endedAt ?? market.closeAt;
  return ended.getTime() < now.getTime() ? ended : now;
}

/** Approved classifications change participants alone, under the same market lock as intake. */
export async function recountClassifiedParticipants(tx: Tx, marketId: string) {
  const participants = sql`(SELECT count(DISTINCT participant.id)::int FROM fills f
    CROSS JOIN LATERAL (VALUES
      (f.incoming_owner_id, is_human_account_type(f.incoming_account_type)),
      (f.resting_owner_id, is_human_account_type(f.resting_account_type))
    ) participant(id,human)
    WHERE f.market_id=${marketId}::uuid AND participant.human
      AND NOT ${isFillExcludedSql(sql`f.id`)})`;
  const [row] = await tx
    .update(markets)
    .set({
      traderCount: participants,
      statsRevision: sql`${markets.statsRevision} + 1`,
      updatedAt: sql`${markets.updatedAt}`,
    })
    .where(eq(markets.id, marketId))
    .returning({
      traderCount: markets.traderCount,
      statsRevision: markets.statsRevision,
    });
  if (!row) throw new RangeError(`market ${marketId} does not exist`);
  return { marketId, traderCount: row.traderCount, statsRevision: row.statsRevision.toString() };
}
