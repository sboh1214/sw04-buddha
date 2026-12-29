import {
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as settings,
  RELEASE_SETTINGS,
  isHumanAccountType,
  makerFlowBiasBp,
  makerFlowTotals,
  trialObservationPasses,
  type MakerFlowGroup,
  type MarketMakerProtectionSignal,
} from '@buddha/shared';
import { and, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import {
  pendingTrialSignal,
  writeProtectionBeforeClose,
} from './market-maker-protection-signals.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { getReleaseSettings, lockReleaseSettings } from './release-settings.js';
import {
  type fills,
  type orders,
  marketMakerProtectionEvents as events,
  marketMakerTrialObservations as windows,
  marketMakerLossWindows,
  marketMakerRuntime,
} from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Stabilize even an absent key before the first quote's clock read. A first
 * decision that waits behind this order only applies to a later quote. */
export async function pinTrialCriteria(tx: Tx, registry = RELEASE_SETTINGS) {
  await lockReleaseSettings(
    tx,
    Object.values(settings).map(({ key }) => key),
    'read',
  );
  return criteria(tx, registry);
}

// The admin read also uses this helper in a read-only transaction.
async function criteria(tx: Tx, registry = RELEASE_SETTINGS) {
  const [window, quantity, bias] = await getReleaseSettings(tx, registry, [
    settings.windowSeconds,
    settings.minQty,
    settings.biasBp,
  ]);
  return window.value === null || quantity.value === null || bias.value === null
    ? null
    : { windowSeconds: window.value, minQty: quantity.value, biasBp: bias.value };
}

export async function latestTrial(tx: Tx, marketId: string) {
  const [row] = await tx
    .select({ id: events.id, state: events.state, window: windows })
    .from(events)
    .leftJoin(windows, eq(windows.trialId, events.id))
    .where(eq(events.marketId, marketId))
    .orderBy(desc(events.id))
    .limit(1);
  return row?.state === 'trial' && !row.window?.expansionActionId ? row : null;
}

export async function trialObservation(tx: Tx, marketId: string, asOf: Date) {
  const trial = await latestTrial(tx, marketId);
  if (!trial) return null;
  const w = trial.window;
  const limits = w ?? (await criteria(tx));
  if (!limits) return null;
  return {
    status: !w
      ? ('waiting' as const)
      : w.passedAt
        ? ('passed' as const)
        : w.deadline <= asOf
          ? ('expired' as const)
          : ('observing' as const),
    startedAt: w?.startedAt.toISOString() ?? null,
    deadline: w?.deadline.toISOString() ?? null,
    totalQty: String(w?.totalQty ?? 0),
    netQty: String(w?.netQty ?? 0),
    minQty: limits.minQty,
    biasBp: limits.biasBp,
    windowSeconds: limits.windowSeconds,
  };
}

/** What a trial that ran out of time saw, against the limits its first quote froze. */
export function trialTimeoutSignal(
  w: typeof windows.$inferSelect,
  capQty: number,
): Extract<MarketMakerProtectionSignal, { kind: 'trial' }> {
  const magnitude = w.netQty < 0n ? -w.netQty : w.netQty;
  return {
    kind: 'trial',
    from: w.startedAt.toISOString(),
    to: w.deadline.toISOString(),
    windowSeconds: w.windowSeconds,
    totalQty: w.totalQty.toString(),
    netQty: w.netQty.toString(),
    biasBp: makerFlowBiasBp({ total: w.totalQty, magnitude }),
    minQty: w.minQty,
    limitBp: w.biasBp,
    capQty,
  };
}

/** Called once per successful intake, under the market lock. The bot's
 * first quote starts the window; later only a member's fills against its
 * quotes count. No worker tick, rejected order or replay can begin one. */
export async function observeTrialOrder(
  tx: Tx,
  marketId: string,
  order: typeof orders.$inferSelect,
  made: readonly (typeof fills.$inferSelect)[],
  pinned: Awaited<ReturnType<typeof pinTrialCriteria>>,
) {
  const trial = await latestTrial(tx, marketId);
  if (!trial) return;
  const w = trial.window;
  if (!w) {
    if (!pinned) return;
    await tx.insert(windows).values({
      trialId: trial.id,
      firstOrderId: order.id,
      startedAt: order.createdAt,
      deadline: new Date(order.createdAt.getTime() + pinned.windowSeconds * 1000),
      windowSeconds: pinned.windowSeconds,
      minQty: pinned.minQty,
      biasBp: pinned.biasBp,
      totalQty: 0n,
      netQty: 0n,
      passedAt: null,
    });
    return;
  }
  const groups: MakerFlowGroup[] = made
    .filter((f) => !isHumanAccountType(f.restingAccountType))
    .map((f) => ({ outcome: f.outcome, side: f.side, qty: BigInt(f.qty) }));
  if (
    w.passedAt ||
    !groups.length ||
    order.createdAt < w.startedAt ||
    order.createdAt >= w.deadline
  )
    return;
  // Recover each directional subtotal exactly from the previous observation: the bot
  // buys YES from a member's NO buy, and NO from a member's YES buy.
  const yes = (w.totalQty + w.netQty) / 2n;
  groups.push(
    { outcome: 'NO', side: 'buy', qty: yes },
    { outcome: 'YES', side: 'buy', qty: w.totalQty - yes },
  );
  const { total, net } = makerFlowTotals(groups);
  await tx
    .update(windows)
    .set({
      totalQty: total,
      netQty: net,
      passedAt: trialObservationPasses(groups, w.minQty, w.biasBp) ? order.createdAt : null,
    })
    .where(eq(windows.trialId, trial.id));
}

/** Read only the latest open episode. Repeated or missed ticks are safe. */
export async function marketMakerTrialCandidates(db: Db, ids: readonly string[], now: Date) {
  if (!ids.length) return [];
  const due = await db
    .select({ id: events.marketId })
    .from(events)
    .innerJoin(windows, eq(events.id, windows.trialId))
    .innerJoin(marketMakerRuntime, eq(marketMakerRuntime.marketId, events.marketId))
    .where(
      and(
        inArray(events.marketId, ids),
        eq(events.state, 'trial'),
        eq(marketMakerRuntime.desiredEnabled, true),
        isNull(windows.passedAt),
        lte(windows.deadline, now),
        sql`NOT EXISTS (SELECT 1 FROM market_maker_protection_events newer WHERE newer.market_id=${events.marketId} AND newer.id>${events.id})`,
        sql`public.market_maker_trial_incident(${events.marketId}) IS NULL`,
      ),
    )
    .orderBy(events.marketId);
  return due.map(({ id }) => id);
}

export async function checkMarketMakerTrial(db: Db, marketId: string) {
  return db.transaction(async (tx) => {
    await lockMarket(tx, marketId);
    const trial = await latestTrial(tx, marketId);
    if (!trial) return null;
    const w = trial.window;
    // No quote yet, no fill and no deadline: the trial waits for the bot's first one.
    if (!w || w.passedAt || w.deadline > (await clockTimestamp(tx))) return null;
    const current = await readMarketMakerRuntime(tx, marketId);
    if (!current?.desiredEnabled) return null;
    const config = await readMarketMakerConfig(tx, marketId);
    if (!config) return null;
    const risk = await readMarketMakerRiskSnapshot(tx, marketId);
    if (risk.kind !== 'ready' || risk.decreaseOnly) return null;
    // The separate protection tick may have skipped a busy market. Recheck
    // both signals after market and policy waits before falling back to expiry.
    await tx.execute(sql`SELECT public.market_maker_trial_lock_protection()`);
    const signal =
      (await pendingTrialSignal(tx, marketId, risk.book, await clockTimestamp(tx))) ??
      trialTimeoutSignal(w, config.trialCap);
    const result = await writeProtectionBeforeClose(tx, marketId, 'event', (savepoint) =>
      enterMarketMakerProtection(savepoint, {
        marketId,
        controlGeneration: current.controlGeneration,
        liquidityVersion: config.version,
        signal,
      }),
    );
    if (result?.outcome !== 'entered') return null;
    await tx.delete(marketMakerLossWindows).where(eq(marketMakerLossWindows.marketId, marketId));
    return {
      generation: result.generation,
      bookChanged: result.bookChanged,
      enteredAt: result.enteredAt,
    };
  });
}
