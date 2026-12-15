import {
  MARKET_MAKER_TRIAL_OBSERVATION_SETTINGS as settings,
  RELEASE_SETTINGS,
  makerFlowTotals,
  runsM15Rules,
  trialObservationPasses,
  type MakerFlowGroup,
} from '@buddha/shared';
import { and, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { writeProtectionBeforeClose } from './market-maker-protection-signals.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { readReleaseSettingVersions } from './release-settings.js';
import {
  type fills,
  type orders,
  marketMakerProtectionEvents as events,
  marketMakerTrialObservations as windows,
  marketMakerLossWindows,
  marketMakerRuntime,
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

export async function trialObservation(tx: Tx, marketId: string) {
  const trial = await latestTrial(tx, marketId);
  if (!trial) return undefined;
  const w = trial.window;
  const limits = w ?? (await criteria(tx));
  if (!limits) return undefined;
  return {
    status: w?.passedAt ? ('passed' as const) : w ? ('observing' as const) : ('waiting' as const),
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
    (w && (order.createdAt >= w.deadline || !made.length))
  )
    return;
  const limits = w ?? pinned;
  if (!limits) return;
  const groups: MakerFlowGroup[] = made.flatMap((f) =>
    f.incomingAccountType === 'market_maker' || f.restingAccountType === 'market_maker'
      ? [
          {
            outcome: f.outcome,
            side: f.side,
            makerIncoming: f.incomingAccountType === 'market_maker',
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
    .from(windows)
    .innerJoin(events, eq(events.id, windows.trialId))
    .innerJoin(marketMakerRuntime, eq(marketMakerRuntime.marketId, events.marketId))
    .where(
      and(
        inArray(events.marketId, ids),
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
    const w = (await latestTrial(tx, marketId))?.window;
    if (!w || w.passedAt || w.deadline > (await clockTimestamp(tx))) return null;
    const current = await readMarketMakerRuntime(tx, marketId);
    if (!current?.desiredEnabled) return null;
    const config = await readMarketMakerConfig(tx, marketId);
    if (!config || !runsM15Rules(config)) return null;
    const result = await writeProtectionBeforeClose(tx, marketId, 'event', (savepoint) =>
      enterMarketMakerProtection(savepoint, {
        marketId,
        controlGeneration: current.controlGeneration,
        liquidityVersion: config.version,
        reason: 'trial_timeout',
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
