import {
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as settings,
  RELEASE_SETTINGS,
  isHumanAccountType,
  makerFlowTotals,
  runsM15Rules,
  trialObservationPasses,
  type MakerFlowGroup,
} from '@buddha/shared';
import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { isMarketMakerTypeSql } from './account-types.js';
import type { Db } from './client.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import {
  pendingTrialSignal,
  writeProtectionBeforeClose,
} from './market-maker-protection-signals.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readReleaseSettingVersions } from './release-settings.js';
import {
  fills,
  type orders,
  marketMakerProtectionEvents as events,
  marketMakerTrialObservations as windows,
  marketMakerLossWindows,
  marketMakerRuntime,
  marketLiquidityVersions as versions,
  releaseSettings,
} from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Stabilize even an absent key before the first quote's clock read. A first
 * decision that waits behind this order only applies to a later quote. */
export async function pinTrialCriteria(tx: Tx, registry = RELEASE_SETTINGS) {
  const definitions = Object.values(settings);
  if (!definitions.every(({ key }) => registry.has(key))) return null;
  const keys = definitions.map(({ key }) => key).sort();
  for (const key of keys)
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(hashtext(${`release_setting:${key}`}::text))`,
    );
  const locked = await tx
    .select({ key: releaseSettings.key })
    .from(releaseSettings)
    .where(inArray(releaseSettings.key, keys))
    .orderBy(releaseSettings.key)
    .for('share');
  if (locked.length !== keys.length) return null;
  return criteria(tx, registry);
}

// The admin read also uses this helper in a read-only transaction.
async function criteria(tx: Tx, registry = RELEASE_SETTINGS) {
  const definitions = Object.values(settings);
  const rows = await readReleaseSettingVersions(tx, registry, definitions);
  const get = (key: string) => rows.find(({ reading }) => reading.key === key)?.reading.value;
  const windowSeconds = get(settings.windowSeconds.key),
    minQty = get(settings.minQty.key),
    biasBp = get(settings.biasBp.key);
  return typeof windowSeconds === 'number' &&
    typeof minQty === 'number' &&
    typeof biasBp === 'number'
    ? { windowSeconds, minQty, biasBp }
    : null;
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
  if (!trial) return undefined;
  const w = trial.window;
  const limits = w ?? (await criteria(tx));
  if (!limits) return undefined;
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

/** Called once per successful intake, under the market lock. The incoming
 * maker's own immediate fills belong to its first quote. No worker tick,
 * rejected order or replay can begin the window. */
export async function observeTrialOrder(
  tx: Tx,
  marketId: string,
  order: typeof orders.$inferSelect,
  made: readonly (typeof fills.$inferSelect)[],
  makerIncoming: boolean,
  pinned: Awaited<ReturnType<typeof pinTrialCriteria>>,
) {
  const trial = await latestTrial(tx, marketId);
  if (!trial) return;
  const w = trial.window;
  if (
    w?.passedAt ||
    (!w && !makerIncoming) ||
    (w && (order.createdAt < w.startedAt || order.createdAt >= w.deadline || !made.length))
  )
    return;
  const limits = w ?? pinned;
  if (!limits) return;
  const groups: MakerFlowGroup[] = made.flatMap((f) =>
    !isHumanAccountType(f.incomingAccountType) || !isHumanAccountType(f.restingAccountType)
      ? [
          {
            outcome: f.outcome,
            side: f.side,
            makerIncoming: !isHumanAccountType(f.incomingAccountType),
            qty: BigInt(f.qty),
          },
        ]
      : [],
  );
  if (w) {
    // Recover each directional subtotal exactly from the previous observation.
    const yes = (w.totalQty + w.netQty) / 2n,
      no = w.totalQty - yes;
    if (yes) groups.push({ outcome: 'YES', side: 'buy', makerIncoming: true, qty: yes });
    if (no) groups.push({ outcome: 'NO', side: 'buy', makerIncoming: true, qty: no });
  }
  const { total, net } = makerFlowTotals(groups);
  const update = {
    totalQty: total,
    netQty: net,
    passedAt: trialObservationPasses(groups, limits.minQty, limits.biasBp) ? order.createdAt : null,
  };
  if (w) await tx.update(windows).set(update).where(eq(windows.trialId, trial.id));
  else
    await tx.insert(windows).values({
      trialId: trial.id,
      firstOrderId: order.id,
      startedAt: order.createdAt,
      deadline: new Date(order.createdAt.getTime() + limits.windowSeconds * 1000),
      windowSeconds: limits.windowSeconds,
      minQty: limits.minQty,
      biasBp: limits.biasBp,
      ...update,
    });
}

/** Read only the latest open episode. Repeated or missed ticks are safe. */
export async function marketMakerTrialCandidates(db: Db, ids: readonly string[], now: Date) {
  if (!ids.length) return [];
  const due = await db
    .select({ id: events.marketId })
    .from(events)
    .leftJoin(windows, eq(events.id, windows.trialId))
    .innerJoin(
      versions,
      and(eq(versions.marketId, events.marketId), eq(versions.version, events.liquidityVersion)),
    )
    .innerJoin(marketMakerRuntime, eq(marketMakerRuntime.marketId, events.marketId))
    .where(
      and(
        inArray(events.marketId, ids),
        eq(events.state, 'trial'),
        eq(marketMakerRuntime.desiredEnabled, true),
        isNull(windows.passedAt),
        or(
          lte(windows.deadline, now),
          // A trial can run out of both increasing and reducing orders before
          // observation is configured. At neutral, total = 2 * used + |start|.
          and(
            isNull(windows.trialId),
            sql`(SELECT count(*) FROM release_settings WHERE key IN (${sql.join(
              Object.values(settings).map(({ key }) => sql`${key}`),
              sql`, `,
            )}) AND status <> 'undecided') = 3`,
            sql`(SELECT coalesce(sum(${fills.qty}),0) FROM ${fills}
              WHERE ${fills.marketId}=${events.marketId} AND ${fills.id}>${events.trialAfterFillId}
              AND (${isMarketMakerTypeSql(fills.incomingAccountType)} OR ${isMarketMakerTypeSql(fills.restingAccountType)}))
              >= 2::bigint * ${versions.trialCap} + abs(${events.trialStartImbalance}::bigint)`,
          ),
        ),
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
    if (w && (w.passedAt || w.deadline > (await clockTimestamp(tx)))) return null;
    const current = await readMarketMakerRuntime(tx, marketId);
    if (!current?.desiredEnabled) return null;
    const config = await readMarketMakerConfig(tx, marketId);
    if (!config || !runsM15Rules(config)) return null;
    const risk = await readMarketMakerRiskSnapshot(tx, marketId);
    if (risk.kind !== 'ready' || risk.decreaseOnly) return null;
    if (
      !w &&
      (risk.trialRemainingQty !== 0 ||
        risk.book.yesQty !== risk.book.noQty ||
        !(await pinTrialCriteria(tx)))
    )
      return null;
    // The separate protection tick may have skipped a busy market. Recheck
    // both signals after market and policy waits before falling back to expiry.
    await tx.execute(sql`SELECT public.market_maker_trial_lock_protection()`);
    const signal = await pendingTrialSignal(tx, marketId, risk.book, await clockTimestamp(tx));
    const result = await writeProtectionBeforeClose(tx, marketId, 'event', (savepoint) =>
      enterMarketMakerProtection(savepoint, {
        marketId,
        controlGeneration: current.controlGeneration,
        liquidityVersion: config.version,
        reason: signal ?? (w ? 'trial_timeout' : 'trial_exhausted'),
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
