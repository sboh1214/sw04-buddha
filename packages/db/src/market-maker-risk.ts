import {
  runsM15Rules,
  type SupplyCaps,
  type BookOrder,
  type BotBook,
  type LiveBotOrder,
} from '@buddha/shared';
import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { marketMakerAccountId } from './account-types.js';
import { findLedgerAccount } from './ledger.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import {
  currentTrialPolicySql,
  trialConstraints,
  trialRoom,
  type TrialFacts,
} from './market-maker-trial-risk.js';
import { readLiveBook } from './orders.js';
import type * as schema from './schema/index.js';
import { balances, ledgerAccounts, ledgerEntries, positions, markets } from './schema/index.js';

/** Both a pooled reader and a read-only transaction; no write/lock capability is required. */
type Reader = Pick<NodePgDatabase<typeof schema>, 'select'>;

export type MarketMakerRiskUnavailable =
  'missing_config' | 'missing_market_maker' | 'missing_funds';
export type MarketMakerRiskInconsistency =
  | 'missing_market_maker'
  | 'missing_funds'
  | 'missing_balance'
  | 'owner_mismatch'
  | 'coin_gap'
  | 'coin_lock'
  | 'contract_lock'
  | 'asset_validation';

/** Internal facts only. Neither this snapshot nor its failure reasons belong in a public DTO. */
export type MarketMakerRiskSnapshot =
  | {
      kind: 'ready';
      marketId: string;
      /** The global MM auth-user id, not a ledger account id. */
      ownerId: string;
      fundsAccountId: number;
      configVersion: number;
      book: BotBook;
      /** Admission needs L alone; stage thresholds must never be invented here. */
      limits: { maxLoss: bigint };
      liveOrders: LiveBotOrder[];
      decreaseOnly?: boolean;
      trialRemainingQty?: number;
      trialDeadline?: number;
      trialPassed?: true;
      supplyCaps?: SupplyCaps | null;
    }
  | { kind: 'unavailable'; marketId: string; reason: MarketMakerRiskUnavailable }
  | { kind: 'inconsistent'; marketId: string; reason: MarketMakerRiskInconsistency };

/**
 * One market's actual MM assets and lifetime capital, SELECT-only (#128). Call inside the same
 * REPEATABLE READ READ ONLY transaction as a preview's book, or under the intake's market lock.
 * A supplied book must be that market's WHOLE live book from that same transaction/snapshot.
 * Cancellation intent is no release: until its transaction commits the live row still counts.
 *
 * Missing legacy configuration disables MM participation only. Concrete asset inconsistencies
 * are separate facts for the caller's #93 policy; this reader does not repair, cancel, hold or
 * pause anything, and does not reject unrelated human trading. These narrow lock/gap checks do
 * not replace the full reconciliation audit (contract supply, collateral and ledger history).
 */
export async function readMarketMakerRiskSnapshot(
  reader: Reader,
  marketId: string,
  liveBook?: readonly BookOrder[],
): Promise<MarketMakerRiskSnapshot> {
  return (await readMarketMakerRiskWithConfig(reader, marketId, liveBook)).snapshot;
}

/** Metrics also need this exact version's marker and quote policy, even
 * when the asset snapshot is incomplete. Keep them out of the public book. */
export async function readMarketMakerRiskWithConfig(
  reader: Reader,
  marketId: string,
  liveBook?: readonly BookOrder[],
) {
  const config = await readMarketMakerConfig(reader, marketId);
  const [latest] = runsM15Rules(config)
    ? await reader
        .select({ policy: currentTrialPolicySql(sql`${marketId}::uuid`) })
        .from(markets)
        .where(and(eq(markets.id, marketId), inArray(markets.status, ['open', 'paused'])))
    : [];
  const ownerId = await marketMakerAccountId(reader);
  const funds = await findLedgerAccount(reader, { kind: 'market_maker_funds', marketId });
  const book = liveBook ?? (await readLiveBook(reader, marketId));
  const snapshot = await marketMakerRiskOf({
    marketId,
    config,
    ...(config ? trialConstraints(config, latest?.policy) : {}),
    ownerId,
    funds,
    book,
    holdings: (owner) =>
      reader
        .select()
        .from(positions)
        .where(and(eq(positions.marketId, marketId), eq(positions.userId, owner))),
    balance: async (id) =>
      (await reader.select().from(balances).where(eq(balances.accountId, id)))[0],
    capital: async () => (await makerCapital(reader, [marketId]))[0],
  });
  return { config, snapshot };
}

type Holding = Pick<typeof positions.$inferSelect, 'settled' | 'outcome' | 'lockedQty' | 'qty'>;
type Balance = Pick<typeof balances.$inferSelect, 'availableCoin' | 'lockedCoin' | 'ledgerCoin'>;
type Capital = { invested: string; recovered: string };
type Loaded<T> = T | PromiseLike<T>;

/** Validate identical facts from a single market or a preloaded card batch.
 * Single-market reads remain lazy: a failed lock check never reads capital. */
export async function marketMakerRiskOf(input: {
  marketId: string;
  decreaseOnly?: boolean;
  supplyCaps?: SupplyCaps | null;
  trial?: TrialFacts;
  config: { version: number; maxLossCoin: bigint } | null;
  ownerId: string | null;
  funds: { id: number; ownerId: string | null } | null;
  book: readonly BookOrder[];
  holdings: (ownerId: string) => Loaded<readonly Holding[]>;
  balance: (fundsId: number) => Loaded<Balance | undefined>;
  capital: () => Loaded<Capital | undefined>;
}): Promise<MarketMakerRiskSnapshot> {
  const assets = await marketMakerAssetsOf(input);
  // Missing legacy configuration must not mask damaged Coin or locks.
  if (assets.kind === 'inconsistent') return assets;
  if (input.config === null)
    return { kind: 'unavailable', marketId: input.marketId, reason: 'missing_config' };
  if (assets.kind === 'unavailable') return assets;
  const book = assets.book(await input.capital());
  const trialRemainingQty = input.trial ? trialRoom(book, input.trial) : undefined;
  if (trialRemainingQty === null)
    return { kind: 'inconsistent', marketId: input.marketId, reason: 'asset_validation' };
  return {
    ...assets,
    configVersion: input.config.version,
    ...(input.decreaseOnly ? { decreaseOnly: true, supplyCaps: input.supplyCaps ?? null } : {}),
    limits: { maxLoss: input.config.maxLossCoin },
    book,
    // Re-entry preserves approval history for validation only. #417 sets
    // the protected order allowance independently of the old trial.
    ...(!input.decreaseOnly && trialRemainingQty !== undefined ? { trialRemainingQty } : {}),
    ...(!input.decreaseOnly && input.trial?.passed ? { trialPassed: true as const } : {}),
    ...(!input.decreaseOnly && input.trial?.deadline != null
      ? { trialDeadline: input.trial.deadline, supplyCaps: input.supplyCaps ?? null }
      : {}),
  };
}

/** #414 also values legacy funds without a configuration. Check the very same
 * concrete assets, deferring capital until the caller needs a valuation. */
export async function marketMakerAssetsOf(
  input: Omit<Parameters<typeof marketMakerRiskOf>[0], 'config' | 'capital'>,
) {
  const { marketId, ownerId, funds, book } = input;
  const botOrders = book.filter((order) => !order.owner.human);
  const unavailable = (reason: MarketMakerRiskUnavailable) => ({
    kind: 'unavailable' as const,
    marketId,
    reason,
  });
  const inconsistent = (reason: MarketMakerRiskInconsistency) => ({
    kind: 'inconsistent' as const,
    marketId,
    reason,
  });
  if (ownerId === null) {
    if (funds !== null || botOrders.length > 0) return inconsistent('missing_market_maker');
    return unavailable('missing_market_maker');
  }
  if (
    botOrders.some((order) => order.owner.id !== ownerId) ||
    (funds !== null && funds.ownerId !== ownerId)
  )
    return inconsistent('owner_mismatch');
  const rows = await input.holdings(ownerId);
  // Retired quantities do not pay again, but their impossible locks must not disappear from a
  // safety check merely because the valuation only considers unsettled holdings.
  if (rows.some((row) => row.settled && row.lockedQty !== 0)) return inconsistent('contract_lock');
  const holdings = rows.filter((row) => !row.settled);
  if (funds === null) {
    if (botOrders.length > 0 || holdings.length > 0) return inconsistent('missing_funds');
    return unavailable('missing_funds');
  }
  const balance = await input.balance(funds.id);
  if (balance === undefined) return inconsistent('missing_balance');
  const coin = balance.availableCoin + balance.lockedCoin;
  if (coin !== balance.ledgerCoin) return inconsistent('coin_gap');
  let buyLocks = 0n;
  const sellLocks = { YES: 0n, NO: 0n };
  for (const order of botOrders) {
    if (order.side === 'buy') buyLocks += BigInt(order.priceCoin) * BigInt(order.remainingQty);
    else sellLocks[order.outcome] += BigInt(order.remainingQty);
  }
  if (balance.lockedCoin !== buyLocks) return inconsistent('coin_lock');
  const yes = holdings.find((row) => row.outcome === 'YES');
  const no = holdings.find((row) => row.outcome === 'NO');
  if (BigInt(yes?.lockedQty ?? 0) !== sellLocks.YES || BigInt(no?.lockedQty ?? 0) !== sellLocks.NO)
    return inconsistent('contract_lock');
  return {
    kind: 'ready' as const,
    marketId,
    ownerId,
    fundsAccountId: funds.id,
    // SUM(bigint) is numeric. Gross flows can exceed the safe integer range.
    book: (capital: Capital | undefined): BotBook => ({
      coin,
      yesQty: yes?.qty ?? 0,
      noQty: no?.qty ?? 0,
      invested: BigInt(capital?.invested ?? '0'),
      recovered: BigInt(capital?.recovered ?? '0'),
    }),
    liveOrders: botOrders.map((order) => ({
      id: order.id,
      outcome: order.outcome,
      side: order.side,
      priceCoin: order.priceCoin,
      qty: order.remainingQty,
    })),
  };
}

/** Lifetime treasury flows. Keep the literal partial-index predicate even
 * in a generic prepared plan so trades never enlarge this capital scan. */
export function makerCapital(reader: Reader, marketIds: readonly string[]) {
  return makerCapitalWhere(reader, inArray(ledgerEntries.marketId, marketIds));
}

/** Accept a correlated predicate for a single-statement batch of cache misses. */
export function makerCapitalWhere(reader: Reader, markets: SQL) {
  const vault = alias(ledgerAccounts, 'maker_treasury');
  const funds = ledgerAccounts.id;
  const treasury = vault.id;
  const allocation = sql<boolean>`${ledgerEntries.fromAccountId} = ${treasury}
    AND ${ledgerEntries.toAccountId} = ${funds}
    AND ${ledgerEntries.type} IN ('BOT_ALLOCATION', 'RECONCILIATION_CORRECTION')`;
  const recall = sql<boolean>`${ledgerEntries.fromAccountId} = ${funds}
    AND ${ledgerEntries.toAccountId} = ${treasury}
    AND ${ledgerEntries.type} IN ('BOT_RECALL', 'RECONCILIATION_CORRECTION')`;
  return reader
    .select({
      marketId: ledgerEntries.marketId,
      invested:
        sql<string>`sum(CASE WHEN ${allocation} THEN ${ledgerEntries.amountCoin} ELSE 0 END)::text`.as(
          'invested',
        ),
      recovered:
        sql<string>`sum(CASE WHEN ${recall} THEN ${ledgerEntries.amountCoin} ELSE 0 END)::text`.as(
          'recovered',
        ),
    })
    .from(ledgerEntries)
    .innerJoin(
      ledgerAccounts,
      and(
        eq(ledgerAccounts.marketId, ledgerEntries.marketId),
        eq(ledgerAccounts.kind, 'market_maker_funds'),
      ),
    )
    .innerJoin(vault, eq(vault.kind, 'treasury'))
    .where(
      and(
        markets,
        sql`${ledgerEntries.type} IN ('BOT_ALLOCATION', 'BOT_RECALL', 'RECONCILIATION_CORRECTION')`,
        or(allocation, recall),
      ),
    )
    .groupBy(ledgerEntries.marketId);
}
