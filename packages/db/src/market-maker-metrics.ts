import {
  CONTRACT_TERMS,
  MARKET_MAKER_CONCENTRATION_TOP_N_SETTING,
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING as lossBudget,
  MARKET_MAKER_MAX_ALLOCATED_COIN_SETTING as allocationLimit,
  MARKET_MAKER_MAX_FUNDED_MARKETS_SETTING as fundingLimit,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING as reservationLimit,
  PAYOUT_PER_CONTRACT_COIN,
  RELEASE_SETTINGS,
  decodeKeyset,
  encodeKeyset,
  listMarketMakerMetricsQuerySchema,
  matchLine,
  projectMarketMakerStage,
  referencePriceCoin,
  reservedPnl,
  resultPnl,
  worstLoss,
  type AdminMarketMakerMetrics,
  type AdminMarketMakerMetricsListItem,
  type AdminMarketMakerMetricsOverview,
  type BookOrder,
  type ByResult,
  type ListMarketMakerMetricsQuery,
  type MatchLineEntry,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import { isHumanAccountSql, isMarketMakerTypeSql } from './account-types.js';
import type { Db } from './client.js';
import type { MarketLiquidityVersionRow } from './market-liquidity.js';
import { readMarketMakerFunding } from './market-maker-budget.js';
import {
  marketMakerLossAssessment,
  marketMakerReservationAssessment,
} from './market-maker-reservation-total.js';
import {
  readMarketMakerRiskWithConfig,
  type MarketMakerRiskSnapshot,
} from './market-maker-risk.js';
import { readMarketMakerPeriodMetrics } from './market-maker-period-metrics.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import {
  adminMakerAssetsValidSql,
  readAdminMarketMakerOperation,
} from './market-maker-operation.js';
import {
  marketMakerPlanInput,
  readMarketMakerSettings,
  type MarketMakerSettingsReading,
} from './market-maker-settings.js';
import { checkMarketSettlementBooks } from './market-settlement.js';
import { executableBookAt, readLiveBook, type LiveBookOrder } from './orders.js';
import { getReleaseSetting, getReleaseSettings } from './release-settings.js';
import {
  balances,
  fills,
  marketMakerLossBudgetEvents,
  marketMakerRuntime,
  markets,
  marketSettlementSteps,
  positions,
  positionSettlements,
  profiles,
} from './schema/index.js';
import { clockTimestamp } from './tx-helpers.js';
import { readAdminTreasurySnapshot } from './treasury-snapshot.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Market = typeof markets.$inferSelect;
type Risk = AdminMarketMakerMetrics['risk'];
type Depth = AdminMarketMakerMetrics['depth']['bot'];

/** Same domain for a page and the whole subtotal: every market whose open funded a bot. An empty
 * account is no allocation, and a full recall stays here. */
const funded = sql`EXISTS (SELECT 1 FROM market_maker_allocations a WHERE a.market_id=${markets.id})`;

function wirePnl(pnl: ByResult<bigint>) {
  return { YES: String(pnl.YES), NO: String(pnl.NO), VOID: String(pnl.VOID) };
}

/** Use the canonical converted-price line, but aggregate quantities with bigint rather than
 * public bookLevels' number accumulator. No execution risk trim or hidden top-level cap.
 */
function levels(line: readonly MatchLineEntry[]): Depth['YES']['bids'] {
  const grouped: { priceCoin: number; qty: bigint }[] = [];
  for (const entry of line) {
    const last = grouped.at(-1);
    if (last?.priceCoin === entry.priceCoin) last.qty += BigInt(entry.order.remainingQty);
    else grouped.push({ priceCoin: entry.priceCoin, qty: BigInt(entry.order.remainingQty) });
  }
  return grouped.map(({ priceCoin, qty }) => ({ priceCoin, qty: String(qty) }));
}
function depth(book: readonly BookOrder[]): Depth {
  const one = (outcome: 'YES' | 'NO') => ({
    bids: levels(matchLine(book, outcome, 'sell')),
    asks: levels(matchLine(book, outcome, 'buy')),
  });
  return { YES: one('YES'), NO: one('NO') };
}

/** The best executable quote of each contract. An elapsed order waiting for its release is none. */
function bestQuotes(book: readonly LiveBookOrder[], asOf: Date) {
  const { YES, NO } = depth(executableBookAt(book, asOf));
  const best = ({ bids, asks }: Depth['YES']) => ({ bid: bids[0] ?? null, ask: asks[0] ?? null });
  return { YES: best(YES), NO: best(NO) };
}

async function lastMakerFill(
  tx: Tx,
  marketId: string,
): Promise<AdminMarketMakerMetrics['lastFill']> {
  const [fill] = await tx
    .select({ id: sql<string>`${fills.id}::text`, at: fills.createdAt })
    .from(fills)
    .where(and(eq(fills.marketId, marketId), isMarketMakerTypeSql(fills.restingAccountType)))
    .orderBy(desc(fills.id))
    .limit(1);
  return fill ? { id: fill.id, at: fill.at.toISOString() } : null;
}

/** The bot settings read once per snapshot. Without `asOf` no quote plan is made: the all-market
 * totals need none. */
interface StagePolicy {
  read: MarketMakerSettingsReading;
  asOf?: Date;
}

const stageLimitsOf = ({ read }: StagePolicy) =>
  read.kind === 'ready'
    ? { reduceAtBp: read.settings.reduceAtBp, haltAtBp: read.settings.haltAtBp }
    : null;

/** What the cycle would plan now, even while the operator has stopped posting.
 * Simulate expiry and pair burn in cycle order. Keep every actual balance, order,
 * lock and PnL in the read-only snapshot intact.
 */
function projectStage(
  config: MarketLiquidityVersionRow | null,
  snapshot: Extract<MarketMakerRiskSnapshot, { kind: 'ready' }>,
  book: readonly LiveBookOrder[],
  { read, asOf }: StagePolicy,
) {
  if (!asOf || !config || read.kind !== 'ready') return;
  const unlocked = { YES: snapshot.book.yesQty, NO: snapshot.book.noQty };
  const kept = new Set<string>();
  for (const order of executableBookAt(book, asOf)) {
    if (order.owner.id !== snapshot.ownerId) continue;
    if (order.side === 'sell') unlocked[order.outcome] -= order.remainingQty;
    kept.add(order.id);
  }
  const pairs = Math.min(unlocked.YES, unlocked.NO);
  return projectMarketMakerStage({
    ...marketMakerPlanInput(config, snapshot, read.settings),
    book: {
      ...snapshot.book,
      coin: snapshot.book.coin + BigInt(pairs) * PAYOUT_PER_CONTRACT_COIN,
      yesQty: snapshot.book.yesQty - pairs,
      noQty: snapshot.book.noQty - pairs,
    },
    liveOrders: snapshot.liveOrders.filter((order) => kept.has(order.id)),
  });
}

async function riskOf(tx: Tx, market: Market, policy: StagePolicy, book: readonly LiveBookOrder[]) {
  const { config, snapshot } = await readMarketMakerRiskWithConfig(tx, market.id, book);
  const risk = await metricsRisk(tx, market, policy, book, snapshot, config);
  return {
    risk,
    observed: {
      ...(config ? { cap: config.trialCap } : {}),
      snapshot,
      validatedRiskKind: risk.kind,
    },
  };
}

async function metricsRisk(
  tx: Tx,
  market: Market,
  policy: StagePolicy,
  book: readonly LiveBookOrder[],
  snapshot: MarketMakerRiskSnapshot,
  config: MarketLiquidityVersionRow | null,
): Promise<Risk> {
  if (snapshot.kind !== 'ready') return { kind: snapshot.kind, reason: snapshot.reason };
  if (!config) throw new Error('A valued market has no liquidity version');
  // Operations end at close. The asset proof still applies to every
  // subsequent snapshot, including paid, recalled and cancelled markets.
  const [balance] = await tx
    .select({
      availableCoin: balances.availableCoin,
      lockedCoin: balances.lockedCoin,
      assetsValid: sql<boolean>`CASE WHEN EXISTS (SELECT 1 FROM ${marketMakerRuntime}
          WHERE ${marketMakerRuntime.marketId}=${market.id}::uuid)
        THEN ${adminMakerAssetsValidSql(market.id)} ELSE true END`,
    })
    .from(balances)
    .where(eq(balances.accountId, snapshot.fundsAccountId));
  // The caller's repeatable snapshot guarantees the row read by #128 still exists here.
  if (!balance) return { kind: 'inconsistent', reason: 'missing_balance' };
  if (!balance.assetsValid) {
    // The proof also covers collateral, contract supply and human sell locks.
    // Only diagnose a maker Coin gap if its own ledger confirms one.
    const { rows } = await tx.execute<{ gap: boolean }>(sql`
      SELECT b->>'ledger' IS DISTINCT FROM b->>'sum'
          OR b->>'ledger' IS DISTINCT FROM b->>'last' AS gap
      FROM public.reconciliation_correction_book(${snapshot.fundsAccountId}::bigint) AS maker(b)`);
    if (rows[0]?.gap) return { kind: 'inconsistent', reason: 'coin_gap' };
  }
  const holdings = await tx.select().from(positions).where(eq(positions.marketId, market.id));
  const botHoldings = holdings.filter((p) => p.userId === snapshot.ownerId && !p.settled);
  const [coinStep] = await tx
    .select()
    .from(marketSettlementSteps)
    .where(
      and(eq(marketSettlementSteps.marketId, market.id), eq(marketSettlementSteps.step, 'coin')),
    );
  const paid =
    market.status === 'settled' || (market.status === 'settling' && coinStep?.status === 'done');
  if (paid) {
    const claims = await tx
      .select()
      .from(positionSettlements)
      .where(eq(positionSettlements.marketId, market.id));
    try {
      // SELECT-only common validation: do not label a damaged done marker as paid profit.
      await checkMarketSettlementBooks(tx, market, holdings, claims, true);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith(`Market ${market.id} settlement:`))
        throw error;
      return { kind: 'inconsistent', reason: 'settlement_books' };
    }
  }
  if (market.status === 'cancelled') {
    const { rows } = await tx.execute<{ ready: boolean }>(sql`SELECT
      public.reconciliation_correction_obligation(${market.id}::uuid) IS NOT DISTINCT FROM 0::bigint
      AND NOT EXISTS(SELECT 1 FROM ledger_accounts a LEFT JOIN balances b ON b.account_id=a.id
        WHERE a.market_id=${market.id} AND a.kind='market_collateral'
          AND (b.account_id IS NULL OR b.available_coin<>0 OR b.locked_coin<>0 OR b.ledger_coin<>0)) AS ready`);
    if (
      !rows[0]?.ready ||
      book.length ||
      market.resolvedResult !== null ||
      holdings.some((p) => p.qty !== 0 || p.lockedQty !== 0 || p.costBasisCoin !== 0n)
    )
      return { kind: 'inconsistent', reason: 'cancelled_books' };
  }
  if (!balance.assetsValid) return { kind: 'inconsistent', reason: 'asset_validation' };
  const pnl = resultPnl(snapshot.book, CONTRACT_TERMS);
  const reserved = reservedPnl(snapshot.book, snapshot.liveOrders, CONTRACT_TERMS);
  const loss = worstLoss(pnl);
  const { read, asOf } = policy;
  const projected =
    asOf && market.status === 'open' && market.closeAt > asOf
      ? projectStage(config, snapshot, book, policy)
      : undefined;
  const { yesQty, noQty } = snapshot.book;
  return {
    kind: 'ready',
    assets: {
      coin: String(snapshot.book.coin),
      availableCoin: String(balance.availableCoin),
      lockedCoin: String(balance.lockedCoin),
      yesQty: String(snapshot.book.yesQty),
      noQty: String(snapshot.book.noQty),
      yesLockedQty: String(botHoldings.find((p) => p.outcome === 'YES')?.lockedQty ?? 0),
      noLockedQty: String(botHoldings.find((p) => p.outcome === 'NO')?.lockedQty ?? 0),
    },
    qDiff: String(noQty - yesQty),
    referencePriceCoin: referencePriceCoin(noQty - yesQty, config.b, CONTRACT_TERMS.payoutCoin),
    pairCollateralCoin: String(BigInt(Math.min(yesQty, noQty)) * PAYOUT_PER_CONTRACT_COIN),
    capital: {
      investedCoin: String(snapshot.book.invested),
      recoveredCoin: String(snapshot.book.recovered),
    },
    maxLossCoin: String(snapshot.limits.maxLoss),
    worstLossCoin: String(loss),
    reservedWorstLossCoin: String(worstLoss(reserved)),
    plannedWorstLossCoin: projected ? String(projected.plannedWorstLoss) : null,
    utilizationBp: String((loss * 10_000n) / snapshot.limits.maxLoss),
    stage: projected?.stage ?? null,
    stageStatus: read.kind === 'ready' ? 'ready' : read.reason,
    pnl:
      paid || market.status === 'cancelled'
        ? {
            kind: 'actual',
            amountCoin: String(
              snapshot.book.coin + snapshot.book.recovered - snapshot.book.invested,
            ),
            reason: paid ? 'paid' : 'cancelled',
            result: market.resolvedResult,
          }
        : {
            kind: 'scenarios',
            holdings: wirePnl(pnl),
            reserved: wirePnl(reserved),
            provisionalResult: market.resolvedResult,
          },
  };
}

async function concentration(
  tx: Tx,
  marketId: string,
  registry: ReleaseSettingsRegistry,
): Promise<AdminMarketMakerMetrics['concentration']> {
  const setting = await getReleaseSetting(tx, registry, MARKET_MAKER_CONCENTRATION_TOP_N_SETTING);
  const one = async (
    outcome: 'YES' | 'NO',
  ): Promise<AdminMarketMakerMetrics['concentration']['YES']> => {
    const where = and(
      eq(positions.marketId, marketId),
      eq(positions.outcome, outcome),
      eq(positions.settled, false),
      sql`${positions.qty}>0`,
      isHumanAccountSql(positions.userId),
    );
    const [total] = await tx
      .select({ qty: sql<string>`coalesce(sum(${positions.qty}::bigint),0)::text` })
      .from(positions)
      .where(where);
    const totalQty = BigInt(total!.qty);
    if (setting.value === null)
      return { totalQty: String(totalQty), topQty: null, topShareBp: null, holders: null };
    const top = await tx
      .select({ userId: positions.userId, nickname: profiles.nickname, qty: positions.qty })
      .from(positions)
      .leftJoin(profiles, eq(profiles.userId, positions.userId))
      .where(where)
      .orderBy(desc(positions.qty), positions.userId)
      .limit(setting.value);
    const topQty = top.reduce((sum, p) => sum + BigInt(p.qty), 0n);
    return {
      totalQty: String(totalQty),
      topQty: String(topQty),
      topShareBp: totalQty ? String((topQty * 10_000n) / totalQty) : null,
      holders: top.map((p) => ({
        userId: p.userId,
        nickname: p.nickname,
        qty: String(p.qty),
        shareBp: String((BigInt(p.qty) * 10_000n) / totalQty),
      })),
    };
  };
  return { setting, YES: await one('YES'), NO: await one('NO') };
}

/** Call in REPEATABLE READ READ ONLY; no ensure, advisory/row lock, audit or mutation occurs. */
export async function readMarketMakerMetrics(
  tx: Tx,
  marketId: string,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<AdminMarketMakerMetrics | null> {
  const asOf = await clockTimestamp(tx);
  const [market] = await tx.select().from(markets).where(eq(markets.id, marketId));
  if (!market) return null;
  const book = await readLiveBook(tx, marketId);
  const policy: StagePolicy = { read: await readMarketMakerSettings(tx, registry), asOf };
  const { risk, observed } = await riskOf(tx, market, policy, book);
  const runtime = await readMarketMakerRuntime(tx, marketId);
  const bot = book.filter((order) => !order.owner.human);
  return {
    operation: await readAdminMarketMakerOperation(tx, market, runtime, asOf, observed),
    operationControlGeneration: runtime?.controlGeneration.toString() ?? null,
    marketId: market.id,
    title: market.title,
    status: market.status,
    asOf: asOf.toISOString(),
    period: await readMarketMakerPeriodMetrics(tx, market, asOf),
    configVersion: market.currentLiquidityVersion,
    openedVersion: market.openedLiquidityVersion,
    risk,
    stageLimits: stageLimitsOf(policy),
    bestQuotes: bestQuotes(bot, asOf),
    lastFill: await lastMakerFill(tx, market.id),
    depth: {
      bot: depth(bot),
      human: depth(book.filter((o) => o.owner.human)),
    },
    concentration: await concentration(tx, market.id, registry),
  };
}

/** #428. Admission counts funding and reserved risk through recall. The
 * cumulative budget instead carries realized losses beyond recall. Only
 * the writer may stop/release funding or emit an alert, even at the cap. */
async function readLimits(
  tx: Tx,
  registry: ReleaseSettingsRegistry,
): Promise<AdminMarketMakerMetricsOverview['limits']> {
  const definitions = [fundingLimit, allocationLimit, reservationLimit, lossBudget];
  const readings = await getReleaseSettings(tx, registry, definitions);
  function usage(key: string, used: string, complete = true) {
    const setting = readings.find((row) => row.key === key);
    return {
      used,
      complete,
      cap: setting?.value == null ? null : String(setting.value),
      status: setting?.status ?? 'undecided',
    } as const;
  }
  const funding = await readMarketMakerFunding(tx);
  const risk = await marketMakerReservationAssessment(tx);
  const budget = await marketMakerLossAssessment(tx);
  const [last] = await tx
    .select({
      stopped: marketMakerLossBudgetEvents.stopped,
      budgetCoin: marketMakerLossBudgetEvents.budgetCoin,
    })
    .from(marketMakerLossBudgetEvents)
    .orderBy(desc(marketMakerLossBudgetEvents.id))
    .limit(1);
  return {
    fundedMarkets: usage(fundingLimit.key, funding.funded),
    allocatedCoin: usage(allocationLimit.key, funding.allocated),
    reservedLossCoin: usage(reservationLimit.key, String(risk.reserved), risk.complete),
    lossBudgetCoin: {
      ...usage(lossBudget.key, String(budget.realized + budget.reserved), budget.complete),
      realizedCoin: String(budget.realized),
      reservedCoin: String(budget.reserved),
      stopped: last?.stopped ?? false,
      stoppedBudgetCoin: last?.stopped ? String(last.budgetCoin) : null,
    },
  };
}

/** All funded markets, not the current page; positive PnL never cancels another market's loss.
 * A missing/invalid market contributes to missing, not a fabricated zero or full total.
 */
export async function readMarketMakerMetricsOverview(
  tx: Tx,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<AdminMarketMakerMetricsOverview> {
  const rows = await tx.select().from(markets).where(funded).orderBy(markets.id);
  const asOf = (await clockTimestamp(tx)).toISOString();
  const read = await readMarketMakerSettings(tx, registry);
  let loss = 0n,
    reserved = 0n,
    limit = 0n,
    ready = 0n,
    invested = 0n,
    recovered = 0n,
    funds = 0n;
  const missing: AdminMarketMakerMetricsOverview['missing'] = [];
  for (const market of rows) {
    const { risk } = await riskOf(tx, market, { read }, await readLiveBook(tx, market.id));
    if (risk.kind !== 'ready') {
      missing.push({ marketId: market.id, ...risk });
      continue;
    }
    ready++;
    loss += BigInt(risk.worstLossCoin);
    reserved += BigInt(risk.reservedWorstLossCoin);
    limit += BigInt(risk.maxLossCoin);
    invested += BigInt(risk.capital.investedCoin);
    recovered += BigInt(risk.capital.recoveredCoin);
    funds += BigInt(risk.assets.coin);
  }
  const treasury = await readAdminTreasurySnapshot(tx);
  return {
    asOf,
    scope: 'funded_markets',
    marketCount: String(rows.length),
    readyCount: String(ready),
    complete: missing.length === 0 && treasury.status !== 'inconsistent',
    treasury,
    limits: await readLimits(tx, registry),
    totals: {
      worstLossCoin: String(loss),
      reservedWorstLossCoin: String(reserved),
      maxLossCoin: String(limit),
      investedCoin: String(invested),
      recoveredCoin: String(recovered),
      fundsCoin: String(funds),
    },
    missing,
  };
}

/** Controls close before the worker necessarily records the status change.
 * A paused market can still stop its bot. Resume requires an open market. */
export function marketMakerControlWindowOpen(
  market: Pick<typeof markets.$inferSelect, 'status' | 'closeAt'>,
  asOf: Date,
) {
  return (market.status === 'open' || market.status === 'paused') && market.closeAt > asOf;
}

/** Keyset pagination is only for the list; use the independent overview for whole-domain sums. */
export async function readMarketMakerMetricsPage(
  tx: Tx,
  input: Partial<ListMarketMakerMetricsQuery> = {},
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<{ data: AdminMarketMakerMetricsListItem[]; meta: { nextCursor: string | null } }> {
  const query = listMarketMakerMetricsQuerySchema.parse(input);
  const cursor = decodeKeyset(query.cursor, 'uuid');
  const rows = await tx
    .select()
    .from(markets)
    .where(
      and(
        funded,
        cursor
          ? sql`(${markets.createdAt},${markets.id}) < (${cursor.createdAt.toISOString()}::timestamptz,${cursor.id}::uuid)`
          : undefined,
      ),
    )
    .orderBy(desc(markets.createdAt), desc(markets.id))
    .limit(query.limit + 1);
  const asOf = await clockTimestamp(tx);
  const policy: StagePolicy = { read: await readMarketMakerSettings(tx, registry), asOf };
  const data: AdminMarketMakerMetricsListItem[] = [];
  for (const market of rows.slice(0, query.limit)) {
    const runtime = await readMarketMakerRuntime(tx, market.id);
    const book = await readLiveBook(tx, market.id);
    const { risk, observed } = await riskOf(tx, market, policy, book);
    // Use actual still-reserved rows, including elapsed orders waiting
    // for release. Converted book levels can show an order twice.
    const orders = book.filter((o) => !o.owner.human);
    data.push({
      operation: await readAdminMarketMakerOperation(tx, market, runtime, asOf, observed),
      operationControlGeneration: runtime?.controlGeneration.toString() ?? null,
      controlWindowOpen: marketMakerControlWindowOpen(market, asOf),
      botOrders: {
        count: String(orders.length),
        remainingQty: String(orders.reduce((sum, o) => sum + BigInt(o.remainingQty), 0n)),
      },
      marketId: market.id,
      title: market.title,
      status: market.status,
      asOf: asOf.toISOString(),
      configVersion: market.currentLiquidityVersion,
      openedVersion: market.openedLiquidityVersion,
      risk,
      stageLimits: stageLimitsOf(policy),
      bestQuotes: bestQuotes(orders, asOf),
      lastFill: await lastMakerFill(tx, market.id),
      runtime: runtime
        ? {
            controlGeneration: runtime.controlGeneration.toString(),
            desiredEnabled: runtime.desiredEnabled,
            state: runtime.state,
            reason: runtime.reason,
          }
        : null,
    });
  }
  const last = rows[query.limit - 1];
  return {
    data,
    meta: {
      nextCursor:
        rows.length > query.limit && last
          ? encodeKeyset({ createdAt: last.createdAt, id: last.id })
          : null,
    },
  };
}
