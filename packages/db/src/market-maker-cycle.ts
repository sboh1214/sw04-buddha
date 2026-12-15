import { randomUUID } from 'node:crypto';
import {
  BOT_ORDER_RENEW_SECONDS_SETTING,
  CONTRACT_TERMS,
  MARKET_MAKER_PLAN_SETTINGS,
  MARKET_MAKER_TIMING_SETTINGS,
  RECALC_BATCH_MS_SETTING,
  ORDER_ACCEPTING_SETTING,
  ORDER_FILLED_NOTIFICATION,
  RELEASE_SETTINGS,
  isOrderIntakeOpen,
  reconcileBotQuotes,
  runsM15Rules,
  supplyCapsOf,
  type Outcome,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { lockOrderHolders } from './contracts.js';
import { ledgerHeldMarketIds } from './ledger-held-markets.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { lossBudgetRoom } from './market-maker-loss-budget.js';
import { burnAvailableMarketMakerPairs } from './market-maker-burn.js';
import {
  admitMarketMakerPlan,
  currentReservation,
  storeMarketMakerReservation,
} from './market-maker-reservation.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import {
  normalRecalcMs,
  readMarketMakerRuntime,
  recordMarketMakerRun,
  type MarketMakerRuntimeRow,
} from './market-maker-runtime.js';
import { readBotOrderTtlSeconds, readQuoteStagePolicy } from './market-maker-settings.js';
import { createNotifications, notifiedUserIds } from './notifications.js';
import { cancelOrder, expireDueBotOrders } from './order-cancel.js';
import {
  placeOrder,
  readLiveBook,
  placeOrderChangedBook,
  type PlaceOrderResult,
} from './orders.js';
import { getReleaseSetting } from './release-settings.js';
import { marketMakerRuns, marketMakerRuntime, markets } from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * #425. A setting's updated_at strictly advances per key (0020). #426:
 * omit unapproved timing settings, just like absent keys. Withdrawal
 * removes a previously approved entry. Comparing timestamps matters: a write can
 * commit after our read with a timestamp before this run's finished_at,
 * or even before a different key's timestamp. Keep only a digest, never
 * any setting value or admin identity. No query round trip for the cycle.
 */
const planStamp = sql<
  string | null
>`(SELECT md5(jsonb_object_agg(key,extract(epoch FROM updated_at))::text)
  FROM release_settings WHERE key IN (${sql.join(
    MARKET_MAKER_PLAN_SETTINGS.map(({ key }) => sql`${key}`),
    sql`,`,
  )}) AND (status='approved' OR key NOT IN (${sql.join(
    MARKET_MAKER_TIMING_SETTINGS.map(({ key }) => sql`${key}`),
    sql`,`,
  )})))`;

// Renewal without batching also needs to see a change hidden by a run's
// finish timestamp. The renewal cadence itself is not an input to the plan.
const monitoredPlanStamp = sql<string | null>`CASE WHEN EXISTS (
  SELECT 1 FROM release_settings WHERE status='approved'
    AND key IN (${RECALC_BATCH_MS_SETTING.key}, ${BOT_ORDER_RENEW_SECONDS_SETTING.key})
) AND EXISTS (
  SELECT 1 FROM market_liquidity_versions v WHERE v.market_id=markets.id
    AND v.version=markets.current_liquidity_version AND v.m15_rules
) THEN ${planStamp} END`;

/** #425. Compare the observed settings both in the scan of markets joined
 * to market_maker_runtime and again after locking. Matching the completed
 * generation avoids a second ready run in the same millisecond masking
 * the current one. A pending batch without a reliable stamp wakes immediately.
 * Withdrawing the last timing setting also invalidates the old stamp. */
export function makerPlanChangedSql() {
  const r = marketMakerRuntime;
  return sql<boolean>`EXISTS (
    SELECT 1 FROM (SELECT ${monitoredPlanStamp} AS stamp) current_plan
    LEFT JOIN market_maker_runs prior ON prior.market_id=${r.marketId}
      AND prior.finished_at=${r.lastAttemptAt}
      AND prior.control_generation=${r.controlGeneration}
      AND prior.outcome=${r.state} AND prior.outcome IN ('ready','waiting','error')
      AND (prior.outcome<>'ready' OR prior.generation=${r.completedGeneration})
    WHERE (prior.detail->>'planStamp') IS DISTINCT FROM current_plan.stamp
       OR (${r.normalDueAt} IS NOT NULL AND prior.detail->>'planStamp' IS NULL)
  )`;
}

// A waiting attempt consumes its timer. A failed attempt does not: keep
// the BullMQ key of the delivery that failed, including during backoff.
// Only the minute scan initiates retries of committed waiting attempts.
export async function makerBatchRetry(tx: Tx, runtime: MarketMakerRuntimeRow) {
  if (
    (runtime.state !== 'waiting' && runtime.state !== 'error') ||
    !runtime.lastAttemptAt ||
    (runtime.state === 'waiting' && runtime.normalDueAt) ||
    runtime.generation <= runtime.completedGeneration
  )
    return undefined;
  const [run] = await tx
    .select({ id: marketMakerRuns.id, detail: marketMakerRuns.detail })
    .from(marketMakerRuns)
    .where(
      and(
        eq(marketMakerRuns.marketId, runtime.marketId),
        // Another ordinary fill advances generation, but the first fill
        // still owns the timer. Only an urgent request clears that deadline.
        runtime.state === 'error' && runtime.normalDueAt
          ? sql`${marketMakerRuns.generation} BETWEEN ${runtime.completedGeneration} + 1::bigint
               AND ${runtime.generation}
              AND ${marketMakerRuns.detail}->>'batchDueAt' = ${String(runtime.normalDueAt.getTime())}`
          : eq(marketMakerRuns.generation, runtime.generation),
        eq(marketMakerRuns.controlGeneration, runtime.controlGeneration),
        eq(marketMakerRuns.finishedAt, runtime.lastAttemptAt),
        eq(marketMakerRuns.outcome, runtime.state),
      ),
    )
    .limit(1);
  if (!run) return undefined;
  if (runtime.state === 'waiting')
    return run.detail.normalBatch === true ? { retryRunId: run.id } : undefined;
  if (runtime.normalDueAt && runtime.normalDueAt.getTime() === run.detail.batchDueAt)
    return { dueAt: runtime.normalDueAt };
  if (!runtime.normalDueAt && typeof run.detail.retryRunId === 'string')
    return { retryRunId: run.detail.retryRunId };
  return undefined;
}

export interface MarketMakerCycleContext {
  planStamp?: string;
  marketId: string;
  generation: bigint;
  controlGeneration: bigint;
  startedAt: Date;
}
export class MarketMakerCycleError extends Error {
  readonly context: MarketMakerCycleContext;
  constructor(context: MarketMakerCycleContext, cause: unknown) {
    super('Market maker cycle failed', { cause });
    this.name = 'MarketMakerCycleError';
    this.context = context;
  }
}
export type MarketMakerCycleResult =
  | {
      outcome: 'skipped';
      marketId: string;
      reason: 'no_runtime' | 'already_completed' | 'batch_superseded';
    }
  | {
      outcome: 'skipped';
      marketId: string;
      reason: 'batch_pending';
      generation: bigint;
      dueAt: Date;
      delayMs: number;
    }
  | (MarketMakerCycleContext & {
      /** Permanent identity of this successful attempt, including normal waiting. */
      runId: string;
      outcome: 'ready' | 'waiting';
      reason: string | null;
      finishedAt: Date;
      orders: Extract<PlaceOrderResult, { kind: 'placed' }>[];
      cancelledOrderIds: string[];
      burnedQty: number;
      bookChanged: boolean;
      nextGeneration: bigint | null;
      /**
       * The members a placement's fill notified (#134, ADR-0158: a bot order filling a member's
       * resting order, `order_filled`; #146, ADR-0183: the price alerts of a placement that changed
       * the price, `market_price_moved` to the market's opted-in watchers): publish
       * `user:notification` to them after COMMIT. Ids for the publisher only — a job's stored
       * result carries counts, never ids, and its count is `fillNotified`, not this list's length.
       */
      notifiedUserIds: string[];
      /**
       * How many members its `order_filled` notices reached (#134's meaning of the worker's
       * `notifiedMembers`): the resting owners only, once each — a count with the price alerts'
       * watchers in it would tell how many turned the market's switch on, which no surface shows,
       * a job result an operator reads included (ADR-0183 결정 8; ADR-0064 결과 3, ADR-0159 — as
       * `CloseMarketAtCloseResult.expiryNotified`). Those with 거래 off are not in it (#56): nothing
       * reached them, even when a price alert did.
       */
      fillNotified: number;
    });

/** One bounded pass. Caller commits before enqueue/publish, or rolls back before error recording.
 * All potentially encountered people are prelocked once before the first cancellation or fill:
 * several placements must not acquire new shared balances after an earlier placement wrote one.
 * No runtime is created for old OPEN markets. Price follows actual holdings, never last trade.
 * Every exit through `finish()` delivers the placements' notices last (#134, ADR-0158: one
 * `createNotifications` after the run record; none filled, no SQL): their fill notices and the
 * price alerts of a placement that changed the price (#146, ADR-0183: `placeOrder` appends them to
 * its `notifications`, so `finish()` passes them unfiltered). It names everyone they reached, for
 * the signal, and counts only whom the fill notices reached, for the job's result (`fillNotified`,
 * ADR-0183 결정 8).
 *
 * One filling placement per transaction (#146's invariant, price-notifications.test.ts pins it):
 * the cycle returns right after the first placement that filled (`if (result.fills.length > 0)
 * return await finish(…)` below), so `placeOrder`'s per-intake price evaluation runs at most once
 * here. Were the cycle ever to keep placing after a fill, `finish()` would have to keep only the
 * last `market_price_moved` input per member, or a member could be told twice in one run.
 */
export async function runMarketMakerCycle(
  tx: Tx,
  {
    marketId,
    registry = RELEASE_SETTINGS,
    batchDueAt,
    retryRunId,
  }: {
    marketId: string;
    registry?: ReleaseSettingsRegistry;
    batchDueAt?: number;
    retryRunId?: string;
  },
): Promise<MarketMakerCycleResult> {
  // #422. Concurrent cycles share this lock. A global stop drains all
  // successful posts before taking the affected market locks.
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtext('buddha:bot_supply'), 1)`);
  await lockMarket(tx, marketId);
  const runtime = await readMarketMakerRuntime(tx, marketId);
  if (!runtime) return { outcome: 'skipped', marketId, reason: 'no_runtime' };
  if (runtime.generation <= runtime.completedGeneration)
    return { outcome: 'skipped', marketId, reason: 'already_completed' };
  // A timer is only for its original window. In particular a waiting run
  // does not complete the generation, but has still consumed that window.
  if (batchDueAt !== undefined && runtime.normalDueAt?.getTime() !== batchDueAt)
    return { outcome: 'skipped', marketId, reason: 'batch_superseded' };
  const retry = await makerBatchRetry(tx, runtime);
  if (retry?.retryRunId !== retryRunId || (retry?.dueAt && retry.dueAt.getTime() !== batchDueAt))
    return { outcome: 'skipped', marketId, reason: 'batch_superseded' };
  const context: MarketMakerCycleContext = {
    marketId,
    generation: runtime.generation,
    controlGeneration: runtime.controlGeneration,
    startedAt: await clockTimestamp(tx),
  };
  try {
    const placed: Extract<PlaceOrderResult, { kind: 'placed' }>[] = [];
    const cancelledOrderIds: string[] = [];
    let expired = false;
    let burnedQty = 0;
    let checkedBudget: bigint | null = null;
    let initialReservation: bigint | null = null;
    let configVersion = runtime.lastConfigVersion;
    // Every exit awaits this promise inside the try: a failed run-record INSERT must retain
    // the captured context for rollback/error recording and the worker's final-attempt stop.
    const finish = async (
      outcome: 'ready' | 'waiting',
      reason: string | null,
    ): Promise<MarketMakerCycleResult> => {
      if (initialReservation !== null) {
        // A fill, expiry or admission refusal can end a cycle before the
        // target is complete. Store only what actually remains reserved.
        const actual = await readMarketMakerRiskSnapshot(tx, marketId);
        if (actual.kind !== 'ready') throw new Error('MM assets changed before reservation');
        await storeMarketMakerReservation(tx, actual);
        // Only actual exposure at commit can trigger a new stop (#415).
        if (checkedBudget !== null) {
          const room = await lossBudgetRoom(tx, checkedBudget);
          if (reason === 'loss_budget_limit' && room === 0n) reason = 'loss_budget';
        }
      }
      const recorded = await recordMarketMakerRun(tx, {
        ...context,
        outcome,
        reason,
        ...(configVersion === null ? {} : { configVersion }),
        detail: {
          ...(context.planStamp ? { planStamp: context.planStamp } : {}),
          ...(outcome === 'waiting' && (runtime.normalDueAt || retryRunId)
            ? { normalBatch: true }
            : {}),
          placedOrders: placed.length,
          cancelledOrders: cancelledOrderIds.length,
          burnedQty,
        },
      });
      if (!recorded) throw new Error('Allocated runtime disappeared');
      // #134: the members whose resting orders the placements filled, and #146's price alerts of a
      // placement that changed the price, last in the transaction.
      const notified = await createNotifications(
        tx,
        placed.flatMap((result) => result.notifications),
      );
      // The outcomes answer in the inputs' order (`createNotifications`), so each one's type is the
      // same flattening's at its index. Picked by type rather than by position: the flattening is
      // per placement, its fill notices then its price alerts (ADR-0183 결정 8: no watchers counted).
      const types = placed.flatMap((result) => result.notifications.map((input) => input.type));
      const fillNotices = notified.filter(
        (_, index) => types[index] === ORDER_FILLED_NOTIFICATION.type,
      );
      return {
        ...context,
        runId: recorded.run.id,
        outcome,
        reason,
        finishedAt: recorded.run.finishedAt,
        orders: placed,
        cancelledOrderIds,
        burnedQty,
        bookChanged: expired || cancelledOrderIds.length > 0 || placed.some(placeOrderChangedBook),
        nextGeneration:
          recorded.runtime.generation > context.generation ? recorded.runtime.generation : null,
        notifiedUserIds: notifiedUserIds(notified),
        fillNotified: notifiedUserIds(fillNotices).length,
      };
    };
    const [locked] = await tx
      .select({ market: markets, stamp: monitoredPlanStamp })
      .from(markets)
      .where(eq(markets.id, marketId))
      .for('update');
    if (!locked) throw new Error('Allocated market disappeared');
    const { market } = locked;
    if (locked.stamp) context.planStamp = locked.stamp;
    if (market.status !== 'open' && market.status !== 'paused')
      return await finish('waiting', 'not_trading');
    if ((await ledgerHeldMarketIds(tx, [marketId])).has(marketId))
      return await finish('waiting', 'ledger_hold');
    if (market.closeAt.getTime() <= context.startedAt.getTime())
      return await finish('waiting', 'close_passed');
    if (
      runtime.desiredEnabled &&
      market.status === 'open' &&
      runtime.normalDueAt &&
      runtime.normalDueAt > context.startedAt
    ) {
      const windowMs = await normalRecalcMs(tx, marketId, registry);
      const now = await clockTimestamp(tx);
      const delayMs = runtime.normalDueAt.getTime() - now.getTime();
      if (windowMs !== null && delayMs > 0 && delayMs <= windowMs && market.closeAt > now)
        return {
          outcome: 'skipped',
          marketId,
          reason: 'batch_pending',
          generation: runtime.generation,
          dueAt: runtime.normalDueAt,
          delayMs,
        };
    }
    let book = await readLiveBook(tx, marketId);
    let snapshot = await readMarketMakerRiskSnapshot(tx, marketId, book);
    if (snapshot.kind === 'inconsistent')
      throw new Error(`MM assets inconsistent: ${snapshot.reason}`);
    if (snapshot.kind !== 'ready') return await finish('waiting', snapshot.reason);
    const ownerId = snapshot.ownerId;
    const config = await readMarketMakerConfig(tx, marketId);
    if (!config) return await finish('waiting', 'missing_config');
    configVersion = config.version;
    const m15Rules = runsM15Rules(config);
    const supplyCaps = supplyCapsOf(config);
    const { stage: stages, usePlannedRisk } = await readQuoteStagePolicy(
      tx,
      registry,
      m15Rules && supplyCaps !== null,
    );
    const accepting = await getReleaseSetting(tx, registry, ORDER_ACCEPTING_SETTING);
    await lockOrderHolders(tx, marketId, [ownerId, ...book.map((o) => o.owner.id)]);
    const at = await clockTimestamp(tx);
    if (market.closeAt.getTime() <= at.getTime()) return await finish('waiting', 'close_passed');
    initialReservation = currentReservation(snapshot);
    // A dirty generation can beat the tick. Expire before diffing, or an unchanged level would
    // keep its dead order and a changed one could be recorded as an owner cancellation instead.
    if (book.some((order) => order.expiresAt !== undefined && order.expiresAt <= at)) {
      expired = (await expireDueBotOrders(tx, marketId)) !== null;
      book = await readLiveBook(tx, marketId);
      snapshot = await readMarketMakerRiskSnapshot(tx, marketId, book);
      if (snapshot.kind !== 'ready') throw new Error('MM expiry left invalid assets');
    }
    burnedQty = await burnAvailableMarketMakerPairs(tx, marketId, `cycle:${randomUUID()}`);
    const cancel = async (ids: readonly string[]) => {
      for (const orderId of ids) {
        const result = await cancelOrder(tx, { ownerId, orderId, reason: 'by_owner' });
        if (result.kind !== 'cancelled') throw new Error(`MM quote cancel failed: ${result.kind}`);
        if (result.order.status === 'expired') expired = true;
        else cancelledOrderIds.push(orderId);
      }
    };
    if (!runtime.desiredEnabled || market.status === 'paused' || stages.kind !== 'ready') {
      await cancel(snapshot.liveOrders.map((o) => o.id));
      return await finish(
        'waiting',
        !runtime.desiredEnabled
          ? 'stopped'
          : market.status === 'paused'
            ? 'paused'
            : stages.kind === 'unavailable' && stages.reason === 'undecided'
              ? 'risk_settings_missing'
              : 'risk_settings_invalid',
      );
    }
    // The intake switch preserves resting orders by its existing policy. It forbids new posts;
    // it is not an implicit bot-stop command or a reason to pull the old book.
    if (!isOrderIntakeOpen(accepting)) return await finish('waiting', 'intake_closed');
    const botOrderTtlSeconds = runsM15Rules(config)
      ? await readBotOrderTtlSeconds(tx, registry)
      : null;
    // On first activation, replace untimed quotes even when their price and size are unchanged.
    // Never extend a deadline by turning the setting off.
    if (botOrderTtlSeconds !== null) {
      await cancel(
        book.filter((o) => o.owner.id === ownerId && o.expiresAt === undefined).map((o) => o.id),
      );
    }
    snapshot = await readMarketMakerRiskSnapshot(tx, marketId);
    if (snapshot.kind !== 'ready') throw new Error('MM assets changed under its market lock');
    // The one plan of the cycle (#410, ADR-0232): an M15 rule applies only to a market whose
    // liquidity version carries the M15 운영 규칙 표시 — the version's supply caps (#411, ADR-0235).
    const { target, reservation, constrained, lossBudget } = await admitMarketMakerPlan(
      tx,
      registry,
      snapshot,
      initialReservation,
      {
        settings: config,
        book: snapshot.book,
        liveOrders: snapshot.liveOrders,
        limits: { ...snapshot.limits, ...stages.settings },
        terms: CONTRACT_TERMS,
        m15Rules,
        ...(snapshot.trialRemainingQty !== undefined
          ? { trialRemainingQty: snapshot.trialRemainingQty }
          : {}),
        decreaseOnly: snapshot.decreaseOnly === true,
        supplyCaps,
        usePlannedRisk,
      },
    );
    checkedBudget = lossBudget;
    // Another market's increase may have kept us waiting past the close
    // or a retained quote's expiry. Never count dead quantity as supplied.
    const admittedAt = await clockTimestamp(tx);
    if (market.closeAt <= admittedAt) return await finish('waiting', 'close_passed');
    if (book.some((order) => order.expiresAt !== undefined && order.expiresAt <= admittedAt)) {
      expired = (await expireDueBotOrders(tx, marketId)) !== null || expired;
      snapshot = await readMarketMakerRiskSnapshot(tx, marketId);
      if (snapshot.kind !== 'ready') throw new Error('MM expiry left invalid assets');
    }
    const changes = reconcileBotQuotes(target, snapshot.liveOrders);
    // The pure diff can trim a partial remainder; storage only cancels whole orders. Cancel
    // each affected row completely, then recalculate what this SAME target still lacks.
    await cancel(changes.cancel.map((o) => o.id));
    book = await readLiveBook(tx, marketId);
    snapshot = await readMarketMakerRiskSnapshot(tx, marketId, book);
    if (snapshot.kind !== 'ready') throw new Error('MM cancellation left invalid assets');
    const remaining = reconcileBotQuotes(target, snapshot.liveOrders);
    if (remaining.cancel.length !== 0) throw new Error('MM target retained an incompatible quote');
    const refused = new Set<Outcome>();
    for (const order of remaining.place) {
      if (refused.has(order.outcome)) continue;
      const result = await placeOrder(
        tx,
        {
          ownerId,
          marketId,
          requestId: randomUUID(),
          outcome: order.outcome,
          side: 'buy',
          timeInForce: 'gtc',
          limitPriceCoin: order.priceCoin,
          qty: order.qty,
          budgetCoin: null,
        },
        { registry, botOrderTtlSeconds, reservation },
      );
      if (result.kind === 'bot_risk_rejected') {
        refused.add(order.outcome);
        continue;
      }
      if (result.kind === 'closed')
        return await finish(
          'waiting',
          result.why === 'intake' ? 'intake_closed' : 'price_protection',
        );
      if (result.kind !== 'placed')
        throw new Error(`New MM order was not recorded: ${result.kind}`);
      placed.push(result);
      cancelledOrderIds.push(...result.cancelledBotOrderIds);
      if (result.order.status === 'rejected') {
        refused.add(order.outcome);
        continue;
      }
      // One immediate fill changes d and can burn pairs. Never publish the old ladder's later
      // levels from the pre-fill inventory. The intake marked a newer durable generation.
      if (result.fills.length > 0) return await finish('ready', null);
    }
    if (refused.size > 0) return await finish('waiting', 'admission_refused');
    // Another market can release room without a fill on this one. Keep
    // this generation outstanding for the next regular worker scan.
    if (constrained) return await finish('waiting', constrained);
    return await finish(
      'ready',
      target.yesBids.length + target.noBids.length === 0 ? 'no_quotes' : null,
    );
  } catch (cause) {
    throw new MarketMakerCycleError(context, cause);
  }
}
