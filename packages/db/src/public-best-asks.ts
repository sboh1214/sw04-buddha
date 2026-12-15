import {
  type MarketSummary,
  marketTradingRejectReason,
  executableRiskLine,
  runsM15Rules,
  supplyCapsOf,
} from '@buddha/shared';
import { and, asc, eq, inArray, not, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { isMarketMakerRow } from './account-types.js';
import type { Db } from './client.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { currentMakerLossWindows } from './market-maker-protection-signals.js';
import { makerCapital, marketMakerRiskOf } from './market-maker-risk.js';
import { currentTrialPolicySql, trialConstraints } from './market-maker-trial-risk.js';
import { publicBookFromRows } from './order-book.js';
import { cardOrderRows, liveBookOrderOf, type LiveBookOrder } from './orders.js';
import {
  balances,
  ledgerAccounts,
  marketLiquidityVersions,
  marketMakerRuntime,
  markets,
  positions,
  user,
} from './schema/index.js';

type BestAsks = NonNullable<MarketSummary['bestAsks']>;
type Reader = Db | Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * One PostgreSQL snapshot for the open cards retained after pagination (#453).
 * No locks or writes. Each market has at most one row in each asset join and
 * one row per bot order (one total without bots). Human orders are grouped
 * in SQL. The uncorrelated clock subquery runs once, so every
 * market's close and every order's expiry use the same database instant.
 *
 * Only the two executable prices leave this module. A rejected market or a
 * damaged risk snapshot has no pair. An empty but usable book has two nulls.
 */
export async function readPublicBestAsks(
  reader: Reader,
  marketIds: readonly string[],
  /** A caller combining home sections has already sampled the DB clock in its snapshot. */
  asOf?: Date,
): Promise<Map<string, BestAsks>> {
  const result = new Map<string, BestAsks>();
  if (marketIds.length === 0) return result;
  const ids = [...new Set(marketIds)];
  const { live, human, order } = cardOrderRows(reader, ids);
  const capital = makerCapital(reader, ids).as('card_capital');
  const maker = alias(user, 'card_maker');
  const yes = alias(positions, 'card_yes');
  const no = alias(positions, 'card_no');
  const config = marketLiquidityVersions;
  const funds = ledgerAccounts;
  // This projection must stay above the one-to-many quote join. DISTINCT ON
  // gives the planner one incident lookup and one fill sum per marked market.
  const trials = reader
    .selectDistinctOn([markets.id], {
      marketId: markets.id,
      policy: currentTrialPolicySql(markets.id).as('trial_policy'),
    })
    .from(markets)
    .innerJoin(
      config,
      and(eq(config.marketId, markets.id), eq(config.version, markets.currentLiquidityVersion)),
    )
    .where(and(inArray(markets.id, ids), eq(config.m15Rules, true)))
    .as('card_trials');
  const timer = currentMakerLossWindows(reader, ids).as('card_loss_window');
  const rows = await reader
    .with(live)
    .select({
      marketId: markets.id,
      status: markets.status,
      closeAt: markets.closeAt,
      widthTicks: markets.priceProtectionTicks,
      ledgerHeld: ledgerHeldMarketSql(markets.id),
      ms: asOf
        ? sql<string>`${asOf.getTime()}::text`
        : sql<string>`(select (extract(epoch from clock_timestamp()) * 1000)::bigint::text)`,
      order,
      humanYes: human.yes,
      humanNo: human.no,
      enabled: marketMakerRuntime.desiredEnabled,
      trialPolicy: trials.policy,
      timer: {
        marketId: timer.marketId,
        since: timer.since,
        lossStatus: timer.lossStatus,
        lossValue: timer.lossValue,
        holdStatus: timer.holdStatus,
        holdValue: timer.holdValue,
      },
      config: {
        version: config.version,
        maxLossCoin: config.maxLossCoin,
        m15Rules: config.m15Rules,
        trialCap: config.trialCap,
        supplyIncreaseCap: config.supplyIncreaseCap,
        supplyDecreaseCap: config.supplyDecreaseCap,
      },
      ownerId: maker.id,
      funds: { id: funds.id, ownerId: funds.ownerId },
      balance: {
        availableCoin: balances.availableCoin,
        lockedCoin: balances.lockedCoin,
        ledgerCoin: balances.ledgerCoin,
      },
      yes: { outcome: yes.outcome, settled: yes.settled, qty: yes.qty, lockedQty: yes.lockedQty },
      no: { outcome: no.outcome, settled: no.settled, qty: no.qty, lockedQty: no.lockedQty },
      capital: { invested: capital.invested, recovered: capital.recovered },
    })
    .from(markets)
    .leftJoin(trials, eq(trials.marketId, markets.id))
    .leftJoin(human, eq(human.marketId, markets.id))
    .leftJoin(live, and(eq(live.marketId, markets.id), not(live.human)))
    .leftJoin(marketMakerRuntime, eq(marketMakerRuntime.marketId, markets.id))
    .leftJoin(
      config,
      and(eq(config.marketId, markets.id), eq(config.version, markets.currentLiquidityVersion)),
    )
    .leftJoin(timer, eq(timer.marketId, config.marketId))
    .leftJoin(maker, isMarketMakerRow(maker))
    .leftJoin(funds, and(eq(funds.marketId, markets.id), eq(funds.kind, 'market_maker_funds')))
    .leftJoin(balances, eq(balances.accountId, funds.id))
    .leftJoin(
      yes,
      and(eq(yes.marketId, markets.id), eq(yes.userId, maker.id), eq(yes.outcome, 'YES')),
    )
    .leftJoin(no, and(eq(no.marketId, markets.id), eq(no.userId, maker.id), eq(no.outcome, 'NO')))
    .leftJoin(capital, eq(capital.marketId, markets.id))
    .where(and(inArray(markets.id, ids), eq(markets.status, 'open')))
    .orderBy(asc(live.arrival));

  const grouped = new Map<string, { assets: (typeof rows)[number]; raw: LiveBookOrder[] }>();
  for (const row of rows) {
    let group = grouped.get(row.marketId);
    if (!group) {
      group = { assets: row, raw: [] };
      grouped.set(row.marketId, group);
    }
    if (row.order) group.raw.push(liveBookOrderOf(row.order));
  }
  for (const [marketId, { assets, raw }] of grouped) {
    const ms = Number(assets.ms);
    if (!Number.isSafeInteger(ms)) throw new Error('clock_timestamp() returned no value');
    const facts = {
      status: assets.status,
      widthTicks: assets.widthTicks,
      ledgerHeld: assets.ledgerHeld,
      closeAt: assets.closeAt,
      now: new Date(ms),
    };
    if (marketTradingRejectReason(facts) !== null) continue;
    const humanAsks = { yes: assets.humanYes, no: assets.humanNo };
    if (raw.length === 0) {
      result.set(marketId, humanAsks);
      continue;
    }
    const risk = await marketMakerRiskOf({
      marketId,
      book: raw,
      config: assets.config,
      ...(assets.config ? trialConstraints(assets.config, assets.trialPolicy) : {}),
      ownerId: assets.ownerId,
      funds: assets.funds,
      holdings: () => [assets.yes, assets.no].filter((holding) => holding !== null),
      balance: () => assets.balance ?? undefined,
      capital: () => assets.capital ?? undefined,
    });
    if (risk.kind === 'inconsistent') continue;
    const snapshot = await publicBookFromRows(
      reader,
      raw,
      risk,
      assets.enabled ?? undefined,
      facts.now,
      assets.timer?.since && assets.config && runsM15Rules(assets.config)
        ? { window: assets.timer, supplyCaps: supplyCapsOf(assets.config) }
        : null,
    );
    // A visitor's depth walk consumes every human order without changing the
    // bot projection. Its executable bot prices therefore stay identical
    // with or without the human orders interleaved (including at a tie).
    const ask = (outcome: 'YES' | 'NO', price: number | null) => {
      if (!snapshot.risk) return price;
      const bot = executableRiskLine(snapshot.book, outcome, 'buy', snapshot.risk)[0]?.priceCoin;
      return bot === undefined ? price : price === null ? bot : Math.min(price, bot);
    };
    result.set(marketId, { yes: ask('YES', humanAsks.yes), no: ask('NO', humanAsks.no) });
  }
  return result;
}
