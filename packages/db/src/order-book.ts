import {
  OUTCOMES,
  runsM15Rules,
  supplyCapsOf,
  type BookOrder,
  type BotMatchSnapshot,
  type HoldingFacts,
  type MarketTradingFacts,
  type SupplyCaps,
} from '@buddha/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import { pendingProtection } from './market-maker-protection.js';
import {
  currentMakerLossWindows,
  publicLossDeadline,
  type CurrentMakerLossWindow,
} from './market-maker-protection-signals.js';
import {
  readMarketMakerRiskWithConfig,
  type MarketMakerRiskSnapshot,
} from './market-maker-risk.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { executableBookAt, readLiveBook, type LiveBookOrder } from './orders.js';
import { markets, positions } from './schema/index.js';
import { clockTimestamp } from './tx-helpers.js';

/*
 * 공개 호가와 견적의 읽기 (#179, ADR-0114): what the public book, the quote and a holder's sellable figures
 * read — the market's status, width and close (with the DB clock, #120), its live book without the
 * owners' account types, and one holder's two position rows. Readers only: no lock (never
 * `lockMarket`, so a read never waits on an intake or delays one) and no write. The API runs them
 * in one REPEATABLE READ READ ONLY transaction, so the status, the width, the book and the rows are
 * one snapshot: every writer of a market's status or orders holds its `lockMarket` and commits
 * whole, so the snapshot sees each intake, cancel or transition whole or not at all, and Postgres
 * refuses any write in it.
 */

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Anything that reads: a transaction handle or the pooled `Db`. */
type Reader = Db | Tx;

/**
 * A public market's trading facts (@buddha/shared `quoteOrder`, `orderBookOf`): its status, its
 * 가격 보호 폭, its 거래 마감 시각 and the DB clock read right after them, for
 * `marketTradingRejectReason`'s `close_at` refusal (#120); null for no such market and for one not
 * public yet (DRAFT, REVIEW → NOT_FOUND). In the API's snapshot transaction the SELECT is its first
 * statement and fixes the snapshot, and the clock read after it can only be later: a close the
 * snapshot sees committed (at or after `close_at`) always reads 'closed', and a read a moment
 * early errs toward 'closed'. Not `now()`, which is the transaction's start and can precede it.
 */
export async function readMarketTradingFacts(
  executor: Reader,
  marketId: string,
): Promise<(MarketTradingFacts & { readStartedAt: Date }) | null> {
  const [row] = await executor
    .select({
      // Lower bound for the snapshot instant. Use the same DB clock as the
      // upper bound below, and never use this earlier time for trading rules.
      readStartedAt:
        sql<string>`floor(extract(epoch FROM transaction_timestamp()) * 1000)::bigint::text`.mapWith(
          (ms: string) => new Date(Number(ms)),
        ),
      status: markets.status,
      widthTicks: markets.priceProtectionTicks,
      closeAt: markets.closeAt,
      ledgerHeld: ledgerHeldMarketSql(sql`${marketId}`),
    })
    .from(markets)
    .where(eq(markets.id, marketId));
  if (!row || row.status === 'draft' || row.status === 'review') return null;
  const now = await clockTimestamp(executor);
  return { ...row, now };
}

/**
 * The live book as the matcher and the public reads take it (`readLiveBook` without the owners'
 * account types): each field copied by name, so an account type cannot ride a spread into an
 * answer (ADR-0107 결정 5 '#179·#119'). The owners stay inside the walk (its self-trade rule).
 */
export async function readPublicBook(executor: Reader, marketId: string): Promise<BookOrder[]> {
  return publicOrders(executor, await readLiveBook(executor, marketId));
}

/** Use the market gate's instant. Only a standalone read needs its own DB clock (#424). */
async function publicOrders(
  executor: Reader,
  raw: LiveBookOrder[],
  asOf?: Date,
): Promise<BookOrder[]> {
  const eligible = raw.some((row) => row.expiresAt !== undefined)
    ? executableBookAt(raw, asOf ?? (await clockTimestamp(executor)))
    : raw;
  return eligible.map((order) => ({
    id: order.id,
    owner: { id: order.owner.id, human: order.owner.human },
    outcome: order.outcome,
    side: order.side,
    priceCoin: order.priceCoin,
    remainingQty: order.remainingQty,
    arrival: order.arrival,
  }));
}

/**
 * Internal input for public depth/quotes: the whole raw book and its risk share one snapshot.
 * Call in REPEATABLE READ READ ONLY after the market gate. Normal legacy absence removes only
 * MM participation; damaged MM assets cannot be silently treated as zero. This reader never
 * writes a hold/cancellation or takes a market/balance lock. Only aggregate mappers may expose it.
 */
export async function readPublicBookSnapshot(
  executor: Reader,
  marketId: string,
  /** readMarketTradingFacts().now, so close and expiry cannot straddle a clock boundary. */
  asOf?: Date,
): Promise<{ book: BookOrder[]; risk: BotMatchSnapshot | null }> {
  const raw = await readLiveBook(executor, marketId);
  if (!raw.some((order) => !order.owner.human))
    return { book: await publicOrders(executor, raw, asOf), risk: null };
  // Pending expiry still locks Coin or contracts. Validate every lock before removing elapsed
  // bot orders from depth and price protection, just as the intake does.
  const { snapshot, config } = await readMarketMakerRiskWithConfig(executor, marketId, raw);
  if (snapshot.kind === 'inconsistent')
    throw new Error('Market maker risk snapshot is inconsistent');
  // An exhausted bot stops participating before its separate cancellation can finish. Keep
  // the same ordering as intake: damaged assets still fail closed, then omit stopped liquidity.
  const runtime = await readMarketMakerRuntime(executor, marketId);
  const [window] =
    runtime?.desiredEnabled &&
    runsM15Rules(config) &&
    snapshot.kind === 'ready' &&
    !snapshot.decreaseOnly
      ? await currentMakerLossWindows(executor, [marketId], asOf)
      : [];
  return publicBookFromRows(
    executor,
    raw,
    snapshot,
    runtime?.desiredEnabled,
    window ? new Date(Number(window.ms)) : asOf,
    window && config ? { window, supplyCaps: supplyCapsOf(config) } : null,
  );
}

/** Both the detail and a page of cards validate all locks before expiry,
 * retain expired reservations in the risk snapshot and omit stopped bots. */
export async function publicBookFromRows(
  executor: Reader,
  raw: LiveBookOrder[],
  snapshot: MarketMakerRiskSnapshot | null,
  desiredEnabled: boolean | undefined,
  asOf?: Date,
  timer: { window: CurrentMakerLossWindow; supplyCaps: SupplyCaps | null } | null = null,
): Promise<{ book: BookOrder[]; risk: BotMatchSnapshot | null }> {
  const trialDeadline = snapshot?.kind === 'ready' ? snapshot.trialDeadline : undefined;
  const at =
    asOf ?? (timer || trialDeadline !== undefined ? await clockTimestamp(executor) : undefined);
  const book = await publicOrders(executor, raw, at);
  if (
    snapshot?.kind === 'ready' &&
    desiredEnabled &&
    !snapshot.decreaseOnly &&
    (timer || trialDeadline !== undefined)
  ) {
    const lossDeadline = timer ? publicLossDeadline(snapshot.book, timer.window) : null;
    const projected = pendingProtection(
      book,
      snapshot,
      {
        deadline:
          trialDeadline === undefined
            ? lossDeadline
            : Math.min(lossDeadline ?? Infinity, trialDeadline),
        supplyCaps: timer?.supplyCaps ?? snapshot.supplyCaps ?? null,
      },
      at,
    );
    if (projected) {
      return {
        book: projected.book,
        risk: projected.book.some((order) => !order.owner.human) ? projected.risk : null,
      };
    }
  }
  return snapshot?.kind === 'ready' &&
    desiredEnabled !== false &&
    book.some((order) => !order.owner.human)
    ? {
        book,
        risk: {
          book: snapshot.book,
          limits: snapshot.limits,
          ...(snapshot.trialRemainingQty !== undefined
            ? { trialRemainingQty: snapshot.trialRemainingQty }
            : {}),
          ...(snapshot.decreaseOnly
            ? { decreaseOnly: true, supplyCaps: snapshot.supplyCaps ?? null }
            : {}),
          ...(book.length < raw.length ? { liveOrders: snapshot.liveOrders } : {}),
        },
      }
    : { book: book.filter((order) => order.owner.human), risk: null };
}

/**
 * `userId`'s two position rows of `marketId`, YES then NO — the held quantity and the part in
 * resting sells (`locked_qty`, #118) — a missing row as 0 and 0. Keyed by the holder alone: no
 * other account's row is read.
 */
export async function readHoldings(
  executor: Reader,
  userId: string,
  marketId: string,
): Promise<HoldingFacts[]> {
  const rows = await executor
    .select({ outcome: positions.outcome, qty: positions.qty, lockedQty: positions.lockedQty })
    .from(positions)
    .where(and(eq(positions.userId, userId), eq(positions.marketId, marketId)));
  return OUTCOMES.map((outcome) => {
    const row = rows.find((candidate) => candidate.outcome === outcome);
    return { outcome, qty: row?.qty ?? 0, lockedQty: row?.lockedQty ?? 0 };
  });
}
