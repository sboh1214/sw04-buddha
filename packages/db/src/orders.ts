import { lockReconciliationUserKey, reconciliationUserHeld } from './reconciliation-holds.js';
import {
  idempotencyKeySchema,
  BOT_ORDER_TTL_SECONDS_SETTING,
  CONTRACT_TERMS,
  intakeMarketGate,
  marketTradingRejectReason,
  intakeRemainderRelease,
  isContractPrice,
  isLiveOrderStatus,
  isOrderIntakeOpen,
  MARKET_MAKER_HALT_AT_BP_SETTING,
  fillProcessInput,
  orderIntakeLock,
  ORDER_ACCEPTING_SETTING,
  ORDER_BUDGET_MAX_COIN,
  ORDER_QTY_MAX,
  planIntakeMatch,
  planRiskIntakeMatch,
  RELEASE_SETTINGS,
  requestTermsEqual,
  restingStateAfterFill,
  runsM15Rules,
  type AccountType,
  type BookOrder,
  type MarketFillStats,
  type MarketTradingFacts,
  type OrderLock,
  type OrderLockFacts,
  type OrderRejectReason,
  type OrderSide,
  type Outcome,
  type MatchFill,
  type OrderOwner,
  type ReleaseSettingsRegistry,
  type TimeInForce,
} from '@buddha/shared';
import { and, asc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { isHumanAccountTypeSql, isTradingAccountTypeSql } from './account-types.js';
import type { Db } from './client.js';
import {
  applyPairMintFill,
  applyTradeFill,
  lockForOrder,
  lockOrderHolders,
  releaseForOrder,
  type PositionRow,
} from './contracts.js';
import type { BalanceRow, LedgerEntryRow } from './ledger.js';
import { ledgerHeldMarketSql } from './ledger-held-markets.js';
import type { NotificationInput } from './notifications.js';
import { restingFillNotificationInputs, type RestingFill } from './order-notifications.js';
import { latestAdminRevocation } from './role-boundary.js';
import { burnAvailableMarketMakerPairs } from './market-maker-burn.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { readBotOrderTtlSeconds } from './market-maker-settings.js';
import { readMarketMakerRuntime, requestMarketMakerRefresh } from './market-maker-runtime.js';
import { readMarketMakerRiskWithConfig } from './market-maker-risk.js';
import { lossBudgetRoom } from './market-maker-loss-budget.js';
import { observeTrialOrder, pinTrialCriteria } from './market-maker-trial-observation.js';
import { pendingProtection } from './market-maker-protection.js';
import { prepareMakerProtection } from './market-maker-protection-signals.js';
import { prepareBotReservation, type CycleReservation } from './market-maker-reservation.js';
import { cancelOrder } from './order-cancel.js';
import { lastFillOf, newHumanParticipants, recordFillStats } from './market-stats.js';
import { priceAlertInputs } from './price-notifications.js';
import { getReleaseSetting } from './release-settings.js';
import { balances, fills, markets, orders, positions, user } from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

/*
 * 주문 접수와 체결 (#119, ADR-0112; ADR-0107 결정 1 #177 2·3·7·8·9·11·12·15항, 결정 3 '주문 접수', 결정 5 #119 rows;
 * ADR-0110 결정 4·8, ADR-0111 결정 6): the one writer of `fills` and of `orders` beside the cancel
 * (order-cancel.ts, #178 and the expiry #120), which ends live orders (order-writes.test.ts). One
 * intake runs in its caller's transaction — the API's for a member, after the checks that write no
 * row (the address and account rate limits, onboarding, `assertCanTrade`, the admin role, the shown
 * account), and the bot runtime's (M10 #129) for the 운영 마켓메이커 — and either writes nothing (the
 * request was answered before, intake is closed, no such public market) or writes the order once in
 * its final state of the intake, with every fill it made and, when it filled, the market's
 * statistics (#121, market-stats.ts: their one writer).
 *
 * Every writer of `orders` or `fills` holds the market's `lockMarket` (the arrival key is drawn
 * under it, and `fills_check` reads both orders by key trusting it). The lock order of an intake
 * (ADR-0112 10-16): (the API's: the caller's own profile FOR KEY SHARE, `assertCanTrade`) →
 * `lockMarket` (the API takes it before this call, to read the role under it; taken again here,
 * which holds nothing new) → (the API's: that profile FOR SHARE with its role) → the request lock
 * (its own advisory lock space) → the market row and the live book → every owner's Coin account at
 * once (`lockOrderHolders`) → positions under the market lock → the clock. Nothing an order holds
 * while it waits on a market lock is a lock a role grant waits for, and no global admin-roles lock
 * is taken. Coin and contracts move only through contracts.ts; this module writes no balance,
 * position or ledger entry.
 */

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Anything that reads: a transaction handle or the pooled `Db`. */
type Reader = Db | Tx;

export type OrderRow = typeof orders.$inferSelect;
/** Inserted rows also carry the lossless ID for ledger references and live events. */
export type FillRow = typeof fills.$inferSelect & { readonly idText?: string };

/** What a member (or the bot runtime) asks for: the terms a request id names. */
export interface PlaceOrderInput {
  /** The owner: a person, or the 운영 마켓메이커 (its holder is the market's 마켓메이커 자금). */
  ownerId: string;
  marketId: string;
  /** The request id (`Idempotency-Key`), unique per owner: `orders.idempotency_key`. */
  requestId: string;
  outcome: Outcome;
  side: OrderSide;
  timeInForce: TimeInForce;
  /** The confirmed limit, 1..99 — every order has one, a budget order too (#177 2항). */
  limitPriceCoin: number;
  /** 1..ORDER_QTY_MAX contracts; null exactly for a budget order. */
  qty: number | null;
  /** An IOC buy's budget, 1..ORDER_BUDGET_MAX_COIN Coin (#177 3항); null for any other order. */
  budgetCoin: bigint | null;
}

export interface PlaceOrderOptions {
  /**
   * The registry `order.accepting` is read through (apps/api passes its injected one, as
   * `ReleaseSettingsService` does), and the price alerts' two on an intake that changed the price
   * (#146, `readPriceAlertRule` — such a registry must hold both keys, or that intake throws).
   * Default RELEASE_SETTINGS.
   */
  registry?: ReleaseSettingsRegistry;
  /**
   * Internal only (#424): the approved duration the bot cycle read once for its marked market,
   * or null when inactive. A standalone bot placement reads it here. Never a request term.
   */
  botOrderTtlSeconds?: number | null;
  /** Internal only (#414), bound to this transaction and market. */
  reservation?: CycleReservation;
}

/**
 * What an intake changed that a person's screen follows, for the caller to publish after COMMIT
 * (ADR-0112: `user:balance` and `user:position`; the 운영 마켓메이커 has no screen and is left out).
 */
export interface PlaceOrderTouched {
  /**
   * Each person with a ledger entry in this processing — the incoming owner or a resting one —
   * its balance at the end and the last of its entries here (the event's ordering key). A change
   * of locks alone (an order that rested or was refused) records no entry and is not listed.
   */
  balances: { userId: string; balance: BalanceRow; entry: LedgerEntryRow }[];
  /** Each person's position row a fill or a sell lock wrote, as it stands at the end. */
  positions: PositionRow[];
}

export type PlaceOrderResult =
  /**
   * A new order: taken (resting, filled, cancelled) or rejected with its reason. `stats` is the
   * market's statistics after its fills (`market:tick`, #121), null when it filled nothing.
   */
  | {
      kind: 'placed';
      order: OrderRow;
      fills: FillRow[];
      stats: MarketFillStats | null;
      touched: PlaceOrderTouched;
      /** Internal MM remainder cancellations; a zero-fill cancellation still changes the book. */
      cancelledBotOrderIds: string[];
      /** #419. Protection can expire a bot quote without any fill or cancellation. */
      protectionChangedBook?: boolean;
      /** Internal durable refresh trigger, only when this intake changed the MM's fills/reservations. */
      marketMakerGeneration?: bigint;
      /**
       * The notices of the resting orders' fills (#134, ADR-0158: `order_filled` to each person
       * whose resting order filled, 52-2), then the price alerts of an intake that changed the
       * price (#146, ADR-0183: `market_price_moved` to the market's opted-in watchers but the
       * requester, price-notifications.ts), for the caller's ONE `createNotifications` after its
       * other writes — the API's `OrderService.place`, the cycle's `finish()`. Empty for a
       * rejected order and an intake that filled no person's resting order and told no move.
       */
      notifications: NotificationInput[];
    }
  /** The request id named an order before, with the same terms: that order as it stands now. */
  | { kind: 'replayed'; order: OrderRow }
  /** The request id named an order before with other terms (DUPLICATE_REQUEST). */
  | { kind: 'conflict' }
  /** Internal bot admission only: no public reason, order row, asset write or spent request id. */
  | { kind: 'bot_risk_rejected'; reason: 'loss_limit' | 'unavailable' }
  /**
   * Nothing written: intake is closed (`order.accepting` not `true`, ORDER_INTAKE_CLOSED), or an
   * immediate order meets a market with no 가격 보호 폭 (a market submitted before #119's deploy,
   * until an admin enters one through the after-open change).
   */
  | { kind: 'closed'; why: 'intake' | 'price_protection' }
  /** No such market, or one not public yet (DRAFT, REVIEW): nothing written (NOT_FOUND). */
  | { kind: 'not_found' };

/** A live resting order as the book read gives it: the matcher's entry and its owner's type. */
export interface LiveBookOrder extends BookOrder {
  /** Exclusive deadline on a timed bot quote (#424). The raw book still holds its lock. */
  readonly expiresAt?: Date;
  /** Copied onto the fill (never compared here: `owner.human` is the rule's answer). */
  readonly accountType: AccountType;
}

/** RangeError for terms no member request can carry (the body schema refuses them first). */
function assertOrderTerms(input: PlaceOrderInput): void {
  if (input.ownerId === '' || input.marketId === '') {
    throw new RangeError('an order names its owner and its market');
  }
  if (!idempotencyKeySchema.safeParse(input.requestId).success) {
    throw new RangeError(`request id ${JSON.stringify(input.requestId)} is not a request id`);
  }
  if (!isContractPrice(input.limitPriceCoin)) {
    throw new RangeError(`the limit must be a contract price, got ${String(input.limitPriceCoin)}`);
  }
  if ((input.qty === null) === (input.budgetCoin === null)) {
    throw new RangeError('an order has a quantity or a budget, exactly one');
  }
  if (input.qty !== null && !(Number.isInteger(input.qty) && input.qty >= 1)) {
    throw new RangeError(`qty must be a positive integer, got ${String(input.qty)}`);
  }
  if (input.qty !== null && input.qty > ORDER_QTY_MAX) {
    throw new RangeError(`qty ${String(input.qty)} is above ${String(ORDER_QTY_MAX)}`);
  }
  if (input.budgetCoin !== null) {
    if (input.budgetCoin < 1n || input.budgetCoin > ORDER_BUDGET_MAX_COIN) {
      throw new RangeError(`a budget of ${String(input.budgetCoin)} Coin is out of range`);
    }
    if (input.side !== 'buy' || input.timeInForce !== 'ioc') {
      throw new RangeError('a budget order is an immediate (ioc) buy (#177 3항)');
    }
  }
}

/**
 * The order lock rule's facts of a row (`OrderLockFacts`, @buddha/shared contract.ts): its
 * protected limit — what it locked and rests at — and, for a budget order, no limit (it locks its
 * budget). `orderRemainingLock(orderLockFactsOf(row))` is what a live order still holds: the
 * cancel (#178) and the expiry (#120) release it, the reconciliation (#93) sums it.
 */
export function orderLockFactsOf(row: OrderRow): OrderLockFacts {
  return {
    side: row.side,
    outcome: row.outcome,
    limitPriceCoin: row.budgetCoin === null ? row.protectedLimitPrice : null,
    qty: row.qty,
    filledQty: row.filledQty,
    budgetCoin: row.budgetCoin,
    live: isLiveOrderStatus(row.status),
  };
}

/** The order `ownerId`'s request id named, or null (another account's id is never read). */
export async function findOrderByRequest(
  executor: Reader,
  ownerId: string,
  requestId: string,
): Promise<OrderRow | null> {
  const [row] = await executor
    .select()
    .from(orders)
    .where(and(eq(orders.userId, ownerId), eq(orders.idempotencyKey, requestId)))
    .limit(1);
  return row ?? null;
}

/**
 * The live book of `marketId` (ADR-0111 결과 5): every resting order (대기·부분 체결), in arrival
 * order, as the matcher reads it — its protected limit as its price, qty − filled as its remaining,
 * `arrival_seq` as its arrival, and whether its owner is a person (the one rule,
 * `is_human_account_type`). The whole book, never filtered by a limit: the intake reads it under
 * `lockMarket` (so it is the book the fills meet); a quote (#179) or a bot check (#128) may read
 * it without and get a snapshot — the public reads (#179, order-book.ts `readPublicBook`) read it
 * in a REPEATABLE READ READ ONLY snapshot without `lockMarket`.
 */
export async function readLiveBook(
  executor: Pick<Db, 'select'>,
  marketId: string,
): Promise<LiveBookOrder[]> {
  const rows = await liveBookRows(executor, [marketId]).orderBy(asc(orders.arrivalSeq));
  return rows.map(liveBookOrderOf);
}

/** The same raw order set feeds a single market and a page of public cards (#453). */
export function liveBookRows(executor: Pick<Db, 'select'>, marketIds: readonly string[]) {
  return executor
    .select({
      marketId: orders.marketId,
      id: orders.id,
      ownerId: orders.userId,
      human: isHumanAccountTypeSql(user.accountType).as('human'),
      accountType: user.accountType,
      outcome: orders.outcome,
      side: orders.side,
      priceCoin: orders.protectedLimitPrice,
      qty: orders.qty,
      filledQty: orders.filledQty,
      arrival: orders.arrivalSeq,
      expiresAt: orders.expiresAt,
    })
    .from(orders)
    .innerJoin(user, eq(user.id, orders.userId))
    .where(
      and(
        inArray(orders.marketId, marketIds),
        inArray(orders.status, ['open', 'partially_filled']),
      ),
    );
}

/**
 * The two human asks of a page (#453). Keep only the lowest price of each
 * buy line from matching.ts: a sale of that contract, or an opposite buy at
 * its pair price. Human orders cannot have deadlines (migration 0100) and
 * order status guarantees positive remaining quantity. Only the bot line
 * needs its individual orders, including expired reservations for risk.
 */
export function cardOrderRows(
  executor: Pick<Db, 'select' | '$with'>,
  marketIds: readonly string[],
) {
  const live = executor.$with('card_orders').as(liveBookRows(executor, marketIds));
  const best = (outcome: Outcome) => sql<number | null>`min(case
    when ${live.side} = 'sell' and ${live.outcome} = ${outcome} then ${live.priceCoin}
    when ${live.side} = 'buy' and ${live.outcome} <> ${outcome}
      then ${CONTRACT_TERMS.payoutCoin}::integer - ${live.priceCoin}
    end)`;
  const human = executor
    .select({
      marketId: live.marketId,
      yes: best('YES').as('human_yes'),
      no: best('NO').as('human_no'),
    })
    .from(live)
    .where(sql`${live.human}`)
    .groupBy(live.marketId)
    .as('human_asks');
  return {
    live,
    human,
    order: {
      marketId: live.marketId,
      id: live.id,
      ownerId: live.ownerId,
      human: live.human,
      accountType: live.accountType,
      outcome: live.outcome,
      side: live.side,
      priceCoin: live.priceCoin,
      qty: live.qty,
      filledQty: live.filledQty,
      arrival: live.arrival,
      expiresAt: live.expiresAt,
    },
  };
}

export function liveBookOrderOf(
  row: Awaited<ReturnType<typeof liveBookRows>>[number],
): LiveBookOrder {
  return {
    id: row.id,
    owner: { id: row.ownerId, human: row.human },
    accountType: row.accountType,
    outcome: row.outcome,
    side: row.side,
    priceCoin: row.priceCoin,
    // A live order is a quantity order (orders_status_check).
    remainingQty: row.qty! - row.filledQty,
    arrival: row.arrival,
    ...(row.expiresAt === null ? {} : { expiresAt: row.expiresAt }),
  };
}

/**
 * A timed quote stops participating at the deadline, even while waiting for the worker to
 * release its lock. Always reconcile the raw book before this filter (#424).
 */
export function executableBookAt(book: readonly LiveBookOrder[], at: Date): LiveBookOrder[] {
  return book.filter((order) => order.expiresAt === undefined || order.expiresAt > at);
}

/** A standalone placement and a cycle both use the market's marker and an approved TTL only. */
async function botOrderTtl(
  tx: Tx,
  marketId: string,
  options: PlaceOrderOptions,
): Promise<number | null> {
  const registry = options.registry ?? RELEASE_SETTINGS;
  if (options.botOrderTtlSeconds === null || !registry.has(BOT_ORDER_TTL_SECONDS_SETTING.key))
    return null;
  if (!runsM15Rules(await readMarketMakerConfig(tx, marketId))) return null;
  return options.botOrderTtlSeconds ?? readBotOrderTtlSeconds(tx, registry);
}

/**
 * An order's owner as the matcher reads it — its id and the rule's answer (`OrderOwner`) — and its
 * type, or null when unknown or barred from trading: the intake's incoming owner and the holder whose sellable figures
 * (#179) walk like their own immediate sell.
 */
export async function ownerOf(
  executor: Reader,
  ownerId: string,
): Promise<{ id: string; human: boolean; accountType: AccountType } | null> {
  const [row] = await executor
    .select({
      id: user.id,
      human: isHumanAccountTypeSql(user.accountType),
      accountType: user.accountType,
    })
    .from(user)
    .where(and(eq(user.id, ownerId), isTradingAccountTypeSql(user.accountType)));
  return row ?? null;
}

/**
 * The request lock: one owner's request id at a time, so a re-sent request waits for the first and
 * then reads its order. Taken after `lockMarket`, by every caller. The two-key form is a lock space
 * of its own, apart from the one-key market and admin-role locks: a hash collision can only make
 * two requests wait for each other, never join a cycle with those. The unique index
 * (`orders_user_id_idempotency_key_unique`) stays the backstop.
 */
async function lockRequest(tx: Tx, ownerId: string, requestId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('buddha:order_request'), hashtext(${ownerId} || ':' || ${requestId}))`,
  );
}

const zeroLock = (lock: OrderLock): boolean =>
  lock.kind === 'coin' ? lock.amountCoin === 0n : lock.qty === 0;

/** The people among an intake's owners: the incoming one and each resting one its fills meet. */
function humanOwnersOf(
  owner: OrderOwner,
  planned: readonly MatchFill[],
  restingById: ReadonlyMap<string, LiveBookOrder>,
): string[] {
  const ids = new Set<string>();
  if (owner.human) ids.add(owner.id);
  for (const fill of planned) {
    const resting = restingById.get(fill.restingOrderId)!.owner;
    if (resting.human) ids.add(resting.id);
  }
  return [...ids];
}

/**
 * 주문 접수 (#119): takes one order in `input.marketId` for `input.ownerId`, in the caller's
 * transaction (ADR-0112). In order:
 *
 * 1. `lockMarket` (the caller may hold it already), the request lock, then the request id: an
 *    order it named before is answered as it stands now (`replayed`), or `conflict` when the terms
 *    differ — before any other answer, so a lost answer can be read back while intake is closed;
 * 2. `order.accepting` not `true` → `closed` (ADR-0107 결정 3: the 운영 마켓메이커 too);
 * 3. the market: none, DRAFT or REVIEW → `not_found`; any status but OPEN, or an OPEN market
 *    whose `close_at` has come by the DB clock read after the locks so far (#120) → a rejected
 *    order '개장 전', '일시 중단' or '마감' with nothing locked (`marketTradingRejectReason`);
 * 4. an immediate order on a market with no width → `closed` (a GTC order never uses it) — 3
 *    and 4 are `intakeMarketGate`;
 * 5. the live book (with deadlines, lock potential counterparties and exclude elapsed orders at
 *    the fill instant first, #424); an immediate order's limit narrowed to the best opposite entry ± the market's
 *    width (`protectedLimit`, #177 2항 — the own resting order counts as the reference too), the
 *    match and its end state. #128 supplies the evolving market-specific MM risk snapshot to
 *    the same walker and records exact remainder cancellations separately from its fills;
 * 6. every owner the match meets locked at once (`lockOrderHolders`), the market's close again
 *    at the fill instant read after it (a rejected order '마감', nothing locked — no fill carries
 *    an instant at or past `close_at`, #120), then the order's intake lock (`orderIntakeLock` at
 *    the protected limit, a budget whole): a shortfall → a rejected order '잔액 부족' or '보유량
 *    부족', nothing filled;
 * 7. the order in its end state (`orderEndState`: ADR-0111 결정 6), then each fill in walk order —
 *    its row first (its id keys the ledger events, migration 0062 binds them), #118's process, the
 *    resting order's fill — and the lock left over released (`intakeRemainderRelease`: an IOC
 *    remainder, a budget's unspent Coin, a self-trade stop; a resting GTC order keeps it), then
 *    each planned risk-limited MM remainder cancelled through the existing cancel processing;
 * 8. when it filled, the market's statistics once for the intake (#121, `recordFillStats`), with
 *    the people new to the market read before step 7's first write (`newHumanParticipants`);
 * 9. the notices of the resting orders' fills (#134, ADR-0158: `order_filled` to each person whose
 *    resting order filled — never the incoming owner, 52-2), returned in `notifications` for the
 *    caller's one `createNotifications`: this function never calls it, because a caller may place
 *    several orders and write after them in one transaction (the cycle's `finish()`), and the
 *    write path is one call after the event's other writes (ADR-0157 결정 4);
 * 10. when it filled, the price alerts (#146, ADR-0183; price-notifications.ts `priceAlertInputs`)
 *    appended to the same `notifications`: only when the last fill's YES value differs from the
 *    `last_price` read in step 3 (ADR-0183 I-8), both settings are '승인됨' (146-4), a fill 24
 *    hours before the fill instant exists (146-3) and the change reaches the threshold (146-11) —
 *    to the market's opted-in watchers but the requester of this intake (146-7, 146-15; the bot
 *    excludes nobody) and those told of the market within the interval (146-10). Plain reads under
 *    the market lock, no row lock; nothing written here.
 *
 * A rejected order is a row with its request id and reason (#177 7항); `replayed`, `conflict`,
 * `closed`, `not_found` and internal `bot_risk_rejected` write nothing, so the request id stays
 * free. A contract process that
 * does not apply exactly as planned throws, and the caller's transaction rolls the whole intake
 * back. RangeError for terms the body schema refuses; the database refuses an admin's order
 * (`orders_refuse_admin_owner`), which the API answers FORBIDDEN first.
 */
export async function placeOrder(
  tx: Tx,
  input: PlaceOrderInput,
  options: PlaceOrderOptions = {},
): Promise<PlaceOrderResult> {
  assertOrderTerms(input);
  const { ownerId, marketId } = input;

  // The market's lock first, then the request's: one order for every caller (the API holds the
  // market's already, ADR-0112 10-16; a second `pg_advisory_xact_lock` of it does not wait).
  await lockMarket(tx, marketId);
  await lockRequest(tx, ownerId, input.requestId);
  const earlier = await findOrderByRequest(tx, ownerId, input.requestId);
  if (earlier !== null) {
    const same = requestTermsEqual(
      {
        marketId: earlier.marketId,
        outcome: earlier.outcome,
        side: earlier.side,
        timeInForce: earlier.timeInForce,
        limitPriceCoin: earlier.limitPrice,
        qty: earlier.qty,
        budgetCoin: earlier.budgetCoin,
      },
      input,
    );
    return same ? { kind: 'replayed', order: earlier } : { kind: 'conflict' };
  }

  const accepting = await getReleaseSetting(
    tx,
    options.registry ?? RELEASE_SETTINGS,
    ORDER_ACCEPTING_SETTING,
  );
  if (!isOrderIntakeOpen(accepting)) return { kind: 'closed', why: 'intake' };

  // Every writer of a market's status or `close_at` holds its `lockMarket`, so the row read now
  // stays as it is; the DB clock is read after it, after every lock taken so far.
  const [row] = await tx
    .select({
      status: markets.status,
      slug: markets.slug,
      title: markets.title,
      // #146: the 시장가격 before this intake's fills — only `recordFillStats` writes it, under
      // this lock, so it changes after this read only by this intake's own fills.
      priceBefore: markets.lastPrice,
      widthTicks: markets.priceProtectionTicks,
      closeAt: markets.closeAt,
      createdAt: markets.createdAt,
      ledgerHeld: ledgerHeldMarketSql(sql`${marketId}`),
    })
    .from(markets)
    .where(eq(markets.id, marketId));
  if (!row || row.status === 'draft' || row.status === 'review') {
    return { kind: 'not_found' };
  }
  const market: MarketTradingFacts = { ...row, now: await clockTimestamp(tx) };

  /** The order's row values all its paths share. */
  const terms = {
    userId: ownerId,
    marketId,
    outcome: input.outcome,
    side: input.side,
    timeInForce: input.timeInForce,
    limitPrice: input.limitPriceCoin,
    qty: input.qty,
    budgetCoin: input.budgetCoin,
    idempotencyKey: input.requestId,
  };
  const insertOrder = async (values: Partial<typeof orders.$inferInsert>) => {
    const [row] = await tx
      .insert(orders)
      .values({
        ...terms,
        protectedLimitPrice: input.limitPriceCoin,
        status: 'rejected',
        ...values,
      })
      .returning();
    return row!;
  };
  const rejected = async (
    reason: OrderRejectReason,
    at: Date,
    protection: {
      protectedLimitPrice: number;
      referencePrice: number | null;
      ticks: number | null;
    },
  ): Promise<PlaceOrderResult> => {
    const order = await insertOrder({
      protectedLimitPrice: protection.protectedLimitPrice,
      referencePrice: protection.referencePrice,
      protectionTicks: protection.ticks,
      unspentCoin: input.budgetCoin,
      rejectReason: reason,
      createdAt: at,
      updatedAt: at,
      endedAt: at,
    });
    return {
      kind: 'placed',
      order,
      fills: [],
      stats: null,
      touched: { balances: [], positions: [] },
      cancelledBotOrderIds: [],
      notifications: [],
    };
  };

  // A refusal of the market alone records the limit as sent, no reference and no width: the
  // gate's row and the fill instant's '마감' row have one shape.
  const gateProtection = {
    protectedLimitPrice: input.limitPriceCoin,
    referencePrice: null,
    ticks: null,
  };
  // The market gate the quote (#179) runs too: its `marketTradingRejectReason` (the status, and
  // the `close_at` of an OPEN market by the clock, #120) is the check the public book shares; the
  // row records the instant judged. Per-account refusals (#143's role-revoke reason, #93's account
  // hold) need the owner, which the public quote has not, so they go below beside the asset lock,
  // not into the gate.
  const refusal = intakeMarketGate(market, input.timeInForce);
  if (refusal?.kind === 'closed') return refusal;
  if (refusal?.kind === 'reject') return rejected(refusal.reason, market.now, gateProtection);

  const owner = await ownerOf(tx, ownerId);
  if (owner === null) throw new RangeError(`account ${ownerId} does not exist`);
  if (owner.human) {
    const revokedAt = await latestAdminRevocation(tx, ownerId);
    if (revokedAt !== null && row.createdAt.getTime() <= revokedAt.getTime())
      return rejected('admin_role_revoked', market.now, gateProtection);
    await lockReconciliationUserKey(tx, ownerId);
    if (await reconciliationUserHeld(tx, ownerId))
      return rejected('ledger_hold', market.now, gateProtection);
  } else if (!options.reservation) {
    // #422. Cycles already hold the supply lock and have checked the risk stages.
    // Standalone placements have the market lock first, so never wait here for
    // a global stop that may itself be waiting for this market.
    const gate = await tx.execute(
      sql`SELECT pg_try_advisory_xact_lock_shared(hashtext('buddha:bot_supply'), 1) AS admitted`,
    );
    if (
      !gate.rows[0]?.admitted ||
      (await getReleaseSetting(tx, RELEASE_SETTINGS, MARKET_MAKER_HALT_AT_BP_SETTING)).status ===
        'undecided'
    )
      return { kind: 'bot_risk_rejected', reason: 'unavailable' };
  }
  const liveBook = await readLiveBook(tx, marketId);
  // Every writer of these market-specific funds, positions and orders holds this market lock.
  // Human-only legacy markets need no MM configuration or funds to keep trading.
  const { snapshot, config } =
    !owner.human || liveBook.some((order) => !order.owner.human)
      ? await readMarketMakerRiskWithConfig(tx, marketId, liveBook)
      : { snapshot: null, config: null };
  if (snapshot?.kind === 'inconsistent') {
    // Do not normalize damaged assets into zero funds, or release their locks. The existing
    // reconciliation audit records/holds the mismatch; this intake makes no asset change.
    throw new Error(`Market maker risk snapshot is inconsistent: ${snapshot.reason}`);
  }
  const runtime = snapshot === null ? null : await readMarketMakerRuntime(tx, marketId);
  const stopped = runtime?.desiredEnabled === false;
  if (!owner.human && stopped) return { kind: 'bot_risk_rejected', reason: 'unavailable' };
  if (
    !owner.human &&
    snapshot?.kind !== 'ready' &&
    !(snapshot?.kind === 'unavailable' && snapshot.reason === 'missing_funds')
  )
    return { kind: 'bot_risk_rejected', reason: 'unavailable' };
  // A configured bot with no allocated funds keeps #119's asset-refusal row. The ordinary
  // lockForOrder path below reads zero available assets without creating a ledger account;
  // missing funds are not reclassified as a loss-limit/configuration refusal.
  // Missing legacy settings disable MM participation. Its old locks remain for an explicit
  // cancellation/recovery; human-to-human matching retains its ordinary price/time ordering.
  const participants =
    snapshot?.kind === 'unavailable' || stopped
      ? liveBook.filter((order) => order.owner.human)
      : liveBook;
  const ttlSeconds =
    !owner.human && input.timeInForce === 'gtc' ? await botOrderTtl(tx, marketId, options) : null;

  // An expiry during a balance wait can change the IOC reference and counterparties. Removing
  // every bot gives the widest reachable human prefix: bot fills can only spend more budget or
  // quantity, tighten protection or stop the match. Prelock that prefix and the single bot, not
  // every trader inside the submitted limit. Untimed books keep their exact lock set below.
  const incomingOwner = { id: owner.id, human: owner.human };
  const trialCriteria =
    !owner.human &&
    snapshot?.kind === 'ready' &&
    snapshot.trialRemainingQty !== undefined &&
    !snapshot.trialPassed &&
    snapshot.trialDeadline === undefined
      ? await pinTrialCriteria(tx, options.registry)
      : null;
  const protectionCheck =
    runtime?.desiredEnabled && snapshot?.kind === 'ready' && !snapshot.decreaseOnly
      ? await prepareMakerProtection(
          tx,
          marketId,
          snapshot.book,
          config,
          options.registry,
          snapshot.trialDeadline,
        )
      : null;
  // Take the growth lock only after holder locks, before the final clock
  // read. A timed book may lose orders while a standalone placement waits.
  let admission: Awaited<ReturnType<typeof prepareBotReservation>> | undefined;
  let lockedAt: Date | undefined;
  if (
    protectionCheck?.biasedAt ||
    protectionCheck?.deadline != null ||
    participants.some((order) => order.expiresAt !== undefined)
  ) {
    const humanPlan = planIntakeMatch(
      participants.filter((order) => order.owner.human),
      input,
      market.widthTicks,
      incomingOwner,
    );
    await lockOrderHolders(tx, marketId, [
      ownerId,
      ...humanPlan.result.counterpartyOwnerIds,
      ...(snapshot?.kind === 'ready' ? [snapshot.ownerId] : []),
    ]);
    // Expiry can remove every bot order, but cannot remove or worsen
    // the best human price while this transaction holds the market.
    if (!owner.human && snapshot?.kind === 'ready')
      admission = await prepareBotReservation(
        tx,
        snapshot,
        { ...input, limitPriceCoin: humanPlan.protectedLimitPriceCoin },
        options.reservation,
        options.registry,
      );
    lockedAt = await clockTimestamp(tx);
  }
  const executable =
    lockedAt === undefined ? participants : executableBookAt(participants, lockedAt);
  const biasedAtEntry = !!(
    lockedAt &&
    protectionCheck?.biasedAt &&
    (await protectionCheck.biasedAt(lockedAt))
  );
  const pending =
    snapshot?.kind === 'ready'
      ? pendingProtection(
          executable,
          snapshot,
          biasedAtEntry && protectionCheck ? { ...protectionCheck, deadline: 0 } : protectionCheck,
          lockedAt,
        )
      : null;
  const book = pending?.book ?? executable;
  const risk =
    snapshot?.kind === 'ready' && !stopped
      ? planRiskIntakeMatch(
          book,
          input,
          market.widthTicks,
          incomingOwner,
          pending?.risk ?? snapshot,
        )
      : null;
  if (risk?.kind === 'bot_risk_rejected') return { kind: 'bot_risk_rejected', reason: risk.reason };
  const plan =
    risk === null
      ? planIntakeMatch(book, input, market.widthTicks, incomingOwner)
      : risk.kind === 'planned'
        ? risk.plan
        : null;
  const prepared = risk?.kind === 'bot_asset_rejected' ? risk : plan!;
  const protectedLimitPrice = prepared.protectedLimitPriceCoin;
  const referencePrice = prepared.referencePriceCoin;
  const widthTicks = prepared.widthTicks;
  const protection = { protectedLimitPrice, referencePrice, ticks: widthTicks };
  const botCancellations = risk?.kind === 'planned' ? risk.botCancellations : [];

  // Every owner's Coin account before the first lock, release or fill (ADR-0110 결정 4): the
  // last lock that can wait, so the clock is read after it.
  if (lockedAt === undefined) {
    await lockOrderHolders(tx, marketId, [
      ownerId,
      ...(plan?.result.counterpartyOwnerIds ?? []),
      ...botCancellations.map((order) => order.ownerId),
    ]);
    if (!owner.human && snapshot?.kind === 'ready' && risk?.kind !== 'bot_asset_rejected')
      admission = await prepareBotReservation(
        tx,
        snapshot,
        { ...input, limitPriceCoin: protectedLimitPrice },
        options.reservation,
        options.registry,
      );
  }
  const at = lockedAt ?? (await clockTimestamp(tx));
  if (owner.human && (await reconciliationUserHeld(tx, ownerId)))
    return rejected('ledger_hold', at, gateProtection);
  // The close again at the fill instant (#120, ADR-0115): the gate's clock came before
  // `lockOrderHolders`, which can wait on another market's intake, and no order or fill may carry
  // an instant at or past `close_at`. Only 'closed' can answer here (the status cannot change under
  // the market lock), and nothing is locked yet.
  const late = marketTradingRejectReason({ ...market, now: at });
  if (late !== null) return rejected(late, at, gateProtection);
  if (risk?.kind === 'bot_asset_rejected') return rejected(risk.reason, at, protection);
  if (admission && !admission.accepts(protectedLimitPrice))
    return { kind: 'bot_risk_rejected', reason: 'loss_limit' };
  if (plan === null) throw new Error('An executable intake plan is missing');
  const { incoming, result, end } = plan;
  const facts: OrderLockFacts = {
    side: input.side,
    outcome: input.outcome,
    limitPriceCoin: input.budgetCoin === null ? protectedLimitPrice : null,
    qty: input.qty,
    filledQty: 0,
    budgetCoin: input.budgetCoin,
    live: true,
  };
  const locked = await lockForOrder(tx, { marketId, ownerId, lock: orderIntakeLock(facts), at });
  if (!locked.locked) return rejected(locked.reason, at, protection);
  const touchedPositions = new Map<string, string>();
  const touchPosition = (userId: string, outcome: Outcome) =>
    touchedPositions.set(`${userId}:${outcome}`, userId);
  if (locked.position !== null) touchPosition(ownerId, input.outcome);

  const restingById = new Map(book.map((resting) => [resting.id, resting]));
  // #121: who among this intake's people fills in this market for the first time, read before the
  // order and the resting orders record their fills (the `hasMarketFill` basis, market-stats.ts).
  const newParticipants =
    result.fills.length === 0
      ? 0
      : await newHumanParticipants(
          tx,
          marketId,
          humanOwnersOf({ id: owner.id, human: owner.human }, result.fills, restingById),
        );

  const order = await insertOrder({
    protectedLimitPrice,
    referencePrice,
    protectionTicks: widthTicks,
    filledQty: result.filledQty,
    filledAmountCoin: result.amountCoin,
    unspentCoin: end.unspentCoin,
    status: end.status,
    rejectReason: end.rejectReason,
    cancelReason: end.cancelReason,
    createdAt: at,
    updatedAt: at,
    expiresAt:
      ttlSeconds !== null && isLiveOrderStatus(end.status)
        ? new Date(at.getTime() + ttlSeconds * 1_000)
        : null,
    endedAt: isLiveOrderStatus(end.status) ? null : at,
  });

  const lastEntry = new Map<string, LedgerEntryRow>();
  const noteEntry = (userId: string, entry: LedgerEntryRow) => {
    const before = lastEntry.get(userId);
    if (before === undefined || before.id < entry.id) lastEntry.set(userId, entry);
  };
  const made: FillRow[] = [];
  const restingFills: RestingFill[] = [];
  for (const planned of result.fills) {
    const resting = restingById.get(planned.restingOrderId)!;
    const [fill] = await tx
      .insert(fills)
      .values({
        marketId,
        kind: planned.kind,
        incomingOrderId: order.id,
        restingOrderId: resting.id,
        incomingOwnerId: ownerId,
        restingOwnerId: resting.owner.id,
        incomingAccountType: owner.accountType,
        restingAccountType: resting.accountType,
        outcome: input.outcome,
        side: input.side,
        qty: planned.qty,
        priceCoin: planned.priceCoin,
        yesPriceCoin: planned.yesPriceCoin,
        amountCoin: planned.amountCoin,
        createdAt: at,
      })
      // Drizzle maps fills.id to number. Preserve the original value before
      // that conversion so consecutive IDs above 2^53 cannot become one.
      .returning({ ...getTableColumns(fills), idText: sql<string>`${fills.id}::text` });
    made.push(fill!);
    const fillId = fill!.idText;
    const call = fillProcessInput(incoming, planned);
    if (call.process === 'trade') {
      const done = await applyTradeFill(tx, { marketId, fillId, at, ...call.input });
      if (done.outcome !== 'filled') throw new Error(`fill ${fillId} was recorded before`);
      noteEntry(call.input.buyer.ownerId, done.entry);
      noteEntry(call.input.sellerId, done.entry);
      touchPosition(call.input.buyer.ownerId, call.input.outcome);
      touchPosition(call.input.sellerId, call.input.outcome);
    } else {
      const done = await applyPairMintFill(tx, { marketId, fillId, at, ...call.input });
      if (done.outcome !== 'minted') throw new Error(`fill ${fillId} was recorded before`);
      noteEntry(call.input.yes.ownerId, done.entries.YES);
      noteEntry(call.input.no.ownerId, done.entries.NO);
      touchPosition(call.input.yes.ownerId, 'YES');
      touchPosition(call.input.no.ownerId, 'NO');
    }
    const restingStatus = restingStateAfterFill(planned.restingRemainingQty);
    const [after] = await tx
      .update(orders)
      .set({
        filledQty: sql`${orders.filledQty} + ${planned.qty}`,
        filledAmountCoin: sql`${orders.filledAmountCoin} + ${BigInt(planned.restingPriceCoin) * BigInt(planned.qty)}`,
        status: restingStatus,
        updatedAt: at,
        endedAt: restingStatus === 'filled' ? at : null,
      })
      .where(eq(orders.id, resting.id))
      .returning({ qty: orders.qty, filledQty: orders.filledQty });
    // A resting order is a quantity order (orders_status_check).
    restingFills.push({ fill: fill!, resting, planned, order: { ...after!, qty: after!.qty! } });
  }

  const release = intakeRemainderRelease(facts, result);
  if (!zeroLock(release)) {
    await releaseForOrder(tx, { marketId, ownerId, lock: release, at });
  }

  // All cancellation owners were prelocked above, including zero-fill entries. cancelOrder
  // reuses those locks and the established whole-remainder release; no new balance lock can
  // be acquired after the fills. A mismatch rolls the whole intake back.
  const cancelledBotOrderIds: string[] = [];
  for (const cancellation of botCancellations) {
    const done = await cancelOrder(tx, {
      ownerId: cancellation.ownerId,
      orderId: cancellation.orderId,
      reason: 'by_owner',
    });
    if (
      done.kind !== 'cancelled' ||
      done.order.marketId !== marketId ||
      done.order.qty! - done.order.filledQty !== cancellation.qty
    ) {
      throw new Error('A bot remainder did not cancel exactly as planned');
    }
    cancelledBotOrderIds.push(done.order.id);
  }

  // Actual MM fills change the curve inventory. Burn only unlocked pairs immediately while
  // this intake still holds all assets, before another order can reuse the collateral/funds.
  // A posting/cancellation by the quote cycle itself never creates an endless refresh loop.
  const makerFilled = made.some(
    (fill) =>
      fill.incomingAccountType === 'market_maker' || fill.restingAccountType === 'market_maker',
  );
  if (makerFilled) await burnAvailableMarketMakerPairs(tx, marketId, `fill:${order.id}`);
  // The last fill still belongs to this trial if it also causes protection.
  if (
    snapshot?.kind === 'ready' &&
    !snapshot.decreaseOnly &&
    snapshot.trialRemainingQty !== undefined &&
    !snapshot.trialPassed &&
    (makerFilled || (!owner.human && isLiveOrderStatus(order.status)))
  ) {
    await observeTrialOrder(tx, marketId, order, made, !owner.human, trialCriteria);
  }
  // #419. A batch shares one execution timestamp and a final projection.
  // Releasing any new unsafe remainder must precede the next intake.
  const entry =
    (makerFilled || pending) &&
    runtime &&
    protectionCheck &&
    snapshot?.kind === 'ready' &&
    !snapshot.decreaseOnly &&
    risk?.kind === 'planned'
      ? await protectionCheck.observe({
          at,
          ...(!owner.human && isLiveOrderStatus(order.status) ? { incomingOrderId: order.id } : {}),
          after: risk.projectedBook,
          biasedAtEntry,
          ...(pending ? { discard: pending.discard } : {}),
          liquidityVersion: snapshot.configVersion,
          controlGeneration: runtime.controlGeneration,
        })
      : null;
  if (entry) cancelledBotOrderIds.push(...entry.cancelledOrderIds);
  const refresh =
    entry ??
    (makerFilled || cancelledBotOrderIds.length > 0
      ? await requestMarketMakerRefresh(
          tx,
          marketId,
          // Protection entries and safety cancellations never wait for a batch.
          makerFilled &&
            !cancelledBotOrderIds.length &&
            config &&
            runsM15Rules(config) &&
            risk?.kind === 'planned' &&
            snapshot?.kind === 'ready' &&
            !snapshot.decreaseOnly
            ? {
                normal: true,
                filledAt: at,
                fillRisk: { config, book: risk.projectedBook },
                registry: options.registry ?? RELEASE_SETTINGS,
                fromCycle: !!options.reservation,
              }
            : undefined,
        )
      : null);
  const finalOrder =
    entry?.cancelledOrderIds.includes(order.id) || entry?.expiredOrderIds.includes(order.id)
      ? (await tx.select().from(orders).where(eq(orders.id, order.id)))[0]!
      : order;

  const stats =
    made.length === 0
      ? null
      : await recordFillStats(tx, { marketId, fills: made, newParticipants });
  // #146 (step 10): the price alerts of an intake that filled, after its statistics.
  const priceInputs =
    stats === null
      ? []
      : await priceAlertInputs(tx, {
          marketId,
          slug: row.slug,
          title: row.title,
          priceBefore: row.priceBefore,
          lastFill: lastFillOf(made),
          lastPrice: stats.lastPrice,
          requesterId: owner.human ? ownerId : null,
          registry: options.registry ?? RELEASE_SETTINGS,
        });

  // Standalone bot orders have no cycle to finalize the reservation.
  // Never latch on a projection, a rejected order or a partial cycle.
  if (admission?.lossBudget != null) await lossBudgetRoom(tx, admission.lossBudget);
  return {
    kind: 'placed',
    order: finalOrder,
    fills: made,
    stats,
    touched: await touchedOf(tx, marketId, lastEntry, touchedPositions),
    cancelledBotOrderIds,
    ...(entry?.bookChanged ? { protectionChangedBook: true } : {}),
    ...(refresh === null ? {} : { marketMakerGeneration: refresh.generation }),
    notifications: [
      ...restingFillNotificationInputs({ marketTitle: row.title, at, fills: restingFills }),
      ...priceInputs,
    ],
  };
}

/**
 * Whether an intake changed the market's live book, so its public book changed (#179: the caller
 * publishes `market:book` after COMMIT): a new order that rests, or any fill (a resting order
 * filled or partly filled), or an MM remainder cancelled by #128. Even an immediate order that
 * filled nothing may cancel or expire an unsafe MM remainder. Every answer that writes nothing leaves
 * the book unchanged.
 * `market:trade` and `market:tick` follow the result's `fills` and `stats` (#121).
 */
export function placeOrderChangedBook(result: PlaceOrderResult): boolean {
  return (
    result.kind === 'placed' &&
    (result.fills.length > 0 ||
      isLiveOrderStatus(result.order.status) ||
      result.protectionChangedBook === true ||
      result.cancelledBotOrderIds.length > 0)
  );
}

/** The persons' balances and positions an intake changed, read at its end. */
async function touchedOf(
  tx: Tx,
  marketId: string,
  lastEntry: Map<string, LedgerEntryRow>,
  touchedPositions: Map<string, string>,
): Promise<PlaceOrderTouched> {
  const touched: PlaceOrderTouched = { balances: [], positions: [] };
  const named = [...new Set([...lastEntry.keys(), ...touchedPositions.values()])];
  if (named.length === 0) return touched;
  // The 운영 마켓메이커 has no screen to follow (the one rule tells it apart).
  const people = new Set(
    (
      await tx
        .select({ id: user.id })
        .from(user)
        .where(and(inArray(user.id, named), isHumanAccountTypeSql(user.accountType)))
    ).map((row) => row.id),
  );
  const withEntries = [...lastEntry.keys()].filter((id) => people.has(id)).sort();
  if (withEntries.length > 0) {
    const rows = await tx.select().from(balances).where(inArray(balances.userId, withEntries));
    for (const balance of rows) {
      touched.balances.push({
        userId: balance.userId!,
        balance,
        entry: lastEntry.get(balance.userId!)!,
      });
    }
  }
  const owners = [...new Set(touchedPositions.values())].filter((id) => people.has(id));
  if (owners.length > 0) {
    const rows = await tx
      .select()
      .from(positions)
      .where(and(eq(positions.marketId, marketId), inArray(positions.userId, owners)));
    touched.positions = rows.filter((row) => touchedPositions.has(`${row.userId}:${row.outcome}`));
  }
  return touched;
}
