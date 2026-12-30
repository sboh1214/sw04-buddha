import {
  CONTRACT_TERMS,
  MARKET_MAKER_PROTECTION_SETTINGS as settings,
  RELEASE_SETTINGS,
  hasMakerFlowBias,
  makerFlowBiasBp,
  makerFlowTotals,
  observeMakerLoss,
  readReleaseSetting,
  resultPnl,
  worstLoss,
  type BotBook,
  type MakerFlowGroup,
  type MarketMakerProtectionSignal,
  type ReleaseSettingsRegistry,
  type ReleaseSettingState,
} from '@buddha/shared';
import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import { isMarketMakerTypeSql } from './account-types.js';
import type { Db } from './client.js';
import { type readMarketMakerConfig } from './market-liquidity.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { latestTrial, trialTimeoutSignal } from './market-maker-trial-observation.js';
import { readReleaseSettingVersions, storedReleaseSettingValue } from './release-settings.js';
import {
  fills,
  marketMakerLossWindows as windows,
  marketMakerRuntime as runtime,
  markets,
  releaseSettings,
} from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Tx, 'select'>;
type WindowReader = Pick<Tx, 'select' | 'selectDistinctOn'>;
/** `settings`: the version of each release setting behind the limits, by key. */
type Flow = {
  windowSeconds: number;
  minQty: number;
  biasBp: number;
  settings: Record<string, string>;
};
type Loss = {
  threshold: bigint;
  holdSeconds: number;
  lossSettingAt: Date;
  holdSettingAt: Date;
  settings: Record<string, string>;
};
type Signal<K extends MarketMakerProtectionSignal['kind']> = Extract<
  MarketMakerProtectionSignal,
  { kind: K }
>;

async function policyOf(reader: Reader, registry: ReleaseSettingsRegistry) {
  const rows = await readReleaseSettingVersions(reader, registry, Object.values(settings));
  // A pair of limits is one policy: no signal runs on half of it.
  const read = (...definitions: { key: string }[]) => {
    const found = definitions.map(({ key }) => rows.find(({ reading }) => reading.key === key)!);
    if (found.some(({ reading, updatedAt }) => reading.value === null || !updatedAt)) return null;
    return {
      values: found.map(({ reading }) => reading.value as number),
      at: found.map(({ updatedAt }) => updatedAt!),
      settings: Object.fromEntries(
        found.map(({ reading, updatedAt }) => [reading.key, updatedAt!.toISOString()]),
      ),
    };
  };
  const flow = read(settings.windowSeconds, settings.minQty, settings.biasBp);
  const loss = read(settings.lossCoin, settings.holdSeconds);
  return {
    flow: flow && {
      windowSeconds: flow.values[0]!,
      minQty: flow.values[1]!,
      biasBp: flow.values[2]!,
      settings: flow.settings,
    },
    loss: loss && {
      threshold: BigInt(loss.values[0]!),
      holdSeconds: loss.values[1]!,
      lossSettingAt: loss.at[0]!,
      holdSettingAt: loss.at[1]!,
      settings: loss.settings,
    },
  };
}

// The immutable fill, not a notification or a ledger leg, is the unit.
// Group at most four rows per market. Match the fill writer's DB clock,
// including all matches of the same intake and excluding the left endpoint.
async function flowSignals(reader: Reader, ids: readonly string[], at: Date, flow: Flow) {
  const from = new Date(at.getTime() - flow.windowSeconds * 1000);
  const rows = await reader
    .select({
      marketId: fills.marketId,
      outcome: fills.outcome,
      side: fills.side,
      qty: sql<string>`sum(${fills.qty})::text`,
    })
    .from(fills)
    .where(
      and(
        inArray(fills.marketId, ids),
        gt(fills.createdAt, from),
        lte(fills.createdAt, at),
        isMarketMakerTypeSql(fills.restingAccountType),
      ),
    )
    .groupBy(fills.marketId, fills.outcome, fills.side);
  const byMarket = Map.groupBy(rows, (row) => row.marketId);
  const signals = new Map<string, Signal<'flow'>>();
  for (const [marketId, found] of byMarket) {
    const groups: MakerFlowGroup[] = found.map(({ outcome, side, qty }) => ({
      outcome,
      side,
      qty: BigInt(qty),
    }));
    if (!hasMakerFlowBias(groups, flow.minQty, flow.biasBp)) continue;
    const totals = makerFlowTotals(groups);
    signals.set(marketId, {
      kind: 'flow',
      from: from.toISOString(),
      to: at.toISOString(),
      windowSeconds: flow.windowSeconds,
      totalQty: totals.total.toString(),
      netQty: totals.net.toString(),
      biasBp: makerFlowBiasBp(totals),
      minQty: flow.minQty,
      limitBp: flow.biasBp,
      settings: flow.settings,
    });
  }
  return signals;
}

const flowSignal = async (reader: Reader, marketId: string, at: Date, flow: Flow | null) =>
  flow ? ((await flowSignals(reader, [marketId], at, flow)).get(marketId) ?? null) : null;

const lossSignal = (held: bigint, since: Date, at: Date, loss: Loss): Signal<'loss'> => ({
  kind: 'loss',
  since: since.toISOString(),
  to: at.toISOString(),
  holdSeconds: loss.holdSeconds,
  lossCoin: held.toString(),
  limitCoin: loss.threshold.toString(),
  settings: loss.settings,
});

const samePolicy = (loss: Loss) =>
  and(eq(windows.lossSettingAt, loss.lossSettingAt), eq(windows.holdSettingAt, loss.holdSettingAt));
const holdingLoss = (book: BotBook) => worstLoss(resultPnl(book, CONTRACT_TERMS));

function lossDeadline(before: BotBook, since: Date, loss: Pick<Loss, 'threshold' | 'holdSeconds'>) {
  return holdingLoss(before) >= loss.threshold ? since.getTime() + 1000 * loss.holdSeconds : null;
}

/** #419. Detail and card readers need only windows whose two setting
 * versions are still current. Keep both values in the card batch's one
 * statement. */
export function currentMakerLossWindows(reader: WindowReader, ids: readonly string[], asOf?: Date) {
  const setting = (key: string, name: string) =>
    reader
      .select({
        updatedAt: releaseSettings.updatedAt,
        status: sql<ReleaseSettingState['status']>`${releaseSettings.status}`.as(`${name}_status`),
        value: storedReleaseSettingValue.as(`${name}_value`),
      })
      .from(releaseSettings)
      .where(eq(releaseSettings.key, key))
      .as(name);
  const loss = setting(settings.lossCoin.key, 'loss_coin');
  const hold = setting(settings.holdSeconds.key, 'hold_seconds');
  const seconds = setting(settings.windowSeconds.key, 'flow_seconds');
  const minimum = setting(settings.minQty.key, 'flow_min');
  const bias = setting(settings.biasBp.key, 'flow_bias');
  const clock = reader
    .select({
      ms: (asOf
        ? sql<string>`${asOf.getTime()}::bigint`
        : sql<string>`(extract(epoch from clock_timestamp())*1000)::bigint`
      ).as('ms'),
    })
    .from(sql`(values (1)) as anchor(n)`)
    .as('signal_clock');
  // Use the exact card clock and the same groups as the locked read. This
  // folds the active flow into the existing one-statement book projection.
  const flow = sql<{
    seconds: ReleaseSettingState;
    minQty: ReleaseSettingState;
    biasBp: ReleaseSettingState;
    groups: Array<Omit<MakerFlowGroup, 'qty'> & { qty: string }> | null;
  }>`jsonb_build_object(
      'seconds',jsonb_build_object('status',coalesce(${seconds.status},'undecided'),'value',${seconds.value}::jsonb),
      'minQty',jsonb_build_object('status',coalesce(${minimum.status},'undecided'),'value',${minimum.value}::jsonb),
      'biasBp',jsonb_build_object('status',coalesce(${bias.status},'undecided'),'value',${bias.value}::jsonb),
    'groups',CASE WHEN ${seconds.value}::jsonb BETWEEN '1'::jsonb AND '2147483647'::jsonb
      AND ${minimum.value} IS NOT NULL AND ${bias.value} IS NOT NULL THEN (SELECT jsonb_agg(g) FROM (SELECT ${fills.outcome} AS outcome, ${fills.side} AS side,
        sum(${fills.qty})::text AS qty
      FROM ${fills} WHERE ${fills.marketId}=${markets.id} AND ${fills.createdAt}<=to_timestamp(${clock.ms}/1000.0)
        AND ${fills.createdAt}>to_timestamp(${clock.ms}/1000.0)-${seconds.value}::numeric*interval '1 second'
        AND ${isMarketMakerTypeSql(fills.restingAccountType)}
      GROUP BY ${fills.outcome},${fills.side}) g) END)`.as('signal_flow');
  return reader
    .selectDistinctOn([markets.id], {
      marketId: markets.id,
      ms: clock.ms,
      flow,
      since: windows.aboveSince,
      lossStatus: loss.status,
      lossValue: loss.value,
      holdStatus: hold.status,
      holdValue: hold.value,
    })
    .from(markets)
    .crossJoin(clock)
    .leftJoin(windows, eq(windows.marketId, markets.id))
    .leftJoin(loss, eq(loss.updatedAt, windows.lossSettingAt))
    .leftJoin(hold, eq(hold.updatedAt, windows.holdSettingAt))
    .leftJoin(seconds, sql`true`)
    .leftJoin(minimum, sql`true`)
    .leftJoin(bias, sql`true`)
    .where(inArray(markets.id, ids));
}

export type CurrentMakerLossWindow = Awaited<ReturnType<typeof currentMakerLossWindows>>[number];

export function publicLossDeadline(before: BotBook, row: CurrentMakerLossWindow) {
  // Validate even an incomplete policy and even an empty window. The
  // SQL range only bounds the scan until the registry validates values.
  const seconds = readReleaseSetting(
    RELEASE_SETTINGS,
    settings.windowSeconds,
    row.flow.seconds,
  ).value;
  const minimum = readReleaseSetting(RELEASE_SETTINGS, settings.minQty, row.flow.minQty).value;
  const bias = readReleaseSetting(RELEASE_SETTINGS, settings.biasBp, row.flow.biasBp).value;
  if (
    seconds &&
    minimum &&
    bias &&
    row.flow.groups &&
    hasMakerFlowBias(
      row.flow.groups.map((g) => ({ ...g, qty: BigInt(g.qty) })),
      minimum,
      bias,
    )
  )
    return 0;
  if (!row.since || !row.lossStatus || !row.holdStatus) return null;
  const threshold = readReleaseSetting(RELEASE_SETTINGS, settings.lossCoin, {
    status: row.lossStatus,
    value: row.lossValue,
  }).value;
  const holdSeconds = readReleaseSetting(RELEASE_SETTINGS, settings.holdSeconds, {
    status: row.holdStatus,
    value: row.holdValue,
  }).value;
  return threshold && holdSeconds
    ? lossDeadline(before, row.since, { threshold: BigInt(threshold), holdSeconds })
    : null;
}

/** #419. Under the same market lock as the fills. Check the interval
 * preceding a drop as well: a delayed tick must not forget a completed
 * three seconds. An initial observation already above is not a crossing. */
async function observe(
  tx: Tx,
  marketId: string,
  at: Date,
  before: BotBook,
  after: BotBook,
  loss: Loss,
): Promise<Signal<'loss'> | null> {
  const [row] = await tx
    .select()
    .from(windows)
    .where(and(eq(windows.marketId, marketId), samePolicy(loss)));
  const { since, triggered } = observeMakerLoss({
    priorSince: row?.aboveSince ?? null,
    before: holdingLoss(before),
    after: holdingLoss(after),
    threshold: loss.threshold,
    holdSeconds: loss.holdSeconds,
    at,
  });
  if (since && since.getTime() !== row?.aboveSince.getTime()) {
    const values = {
      aboveSince: since,
      lossSettingAt: loss.lossSettingAt,
      holdSettingAt: loss.holdSettingAt,
    };
    await tx
      .insert(windows)
      .values({ marketId, ...values })
      .onConflictDoUpdate({ target: windows.marketId, set: values });
  } else if (!since && row) {
    await tx.delete(windows).where(eq(windows.marketId, marketId));
  }
  return triggered && row ? lossSignal(holdingLoss(before), row.aboveSince, at, loss) : null;
}

type Policy = Awaited<ReturnType<typeof policyOf>>;
type Observation = {
  marketId: string;
  discard?: ReadonlySet<string>;
  /** The elapsed trial and the quantity it was approved for. */
  trialCap?: number;
  /** The flow already past its limit when this intake began. */
  entrySignal?: Signal<'flow'> | null;
  at: Date;
  before: BotBook;
  after: BotBook;
  liquidityVersion: number;
  controlGeneration: bigint;
};

async function evaluate(tx: Tx, input: Observation, { loss, flow }: Policy) {
  const { marketId, at, before, after, liquidityVersion, controlGeneration } = input;
  const sustained = loss && (await observe(tx, marketId, at, before, after, loss));
  // Expiry is the fallback even when the last reducing fill itself
  // crosses the rolling flow threshold (ADR-0270 decision 3).
  const signal =
    sustained ??
    input.entrySignal ??
    (await flowSignal(tx, marketId, at, flow)) ??
    (input.trialCap === undefined ? null : await trialSignal(tx, marketId, input.trialCap));
  if (!signal) return null;
  // A valid fill can precede close by less than the time needed to
  // remove the remaining orders. Roll back just the attempted transition
  // on the last clock check of `market_maker_protection_events_guard`. All other failures abort the
  // intake.
  const result = await writeProtectionBeforeClose(tx, marketId, 'event', (savepoint) =>
    enterMarketMakerProtection(
      savepoint,
      { marketId, controlGeneration, liquidityVersion, signal },
      input.discard,
    ),
  );
  if (result?.outcome !== 'entered') return null;
  await tx.delete(windows).where(eq(windows.marketId, marketId));
  return result;
}

async function trialSignal(tx: Tx, marketId: string, capQty: number) {
  const window = (await latestTrial(tx, marketId))?.window;
  return window ? trialTimeoutSignal(window, capQty) : null;
}

/** Event and observation triggers check the database clock again after any waits.
 * Only translate that rejection, and only after confirming close outside the savepoint. */
export async function writeProtectionBeforeClose<T>(
  tx: Tx,
  marketId: string,
  kind: 'event' | 'expansion',
  write: (savepoint: Tx) => Promise<T>,
): Promise<T | null> {
  return tx.transaction(write).catch(async (error: unknown) => {
    const cause = error instanceof Error ? error.cause : null;
    const rejection =
      kind === 'event'
        ? 'protection requires an open market at the current version and control generation'
        : 'expansion requires an observed pass and fresh approval';
    if (
      cause instanceof Error &&
      'code' in cause &&
      cause.code === '23514' &&
      cause.message === rejection
    ) {
      const [market] = await tx
        .select({ closed: sql<boolean>`${markets.closeAt} <= clock_timestamp()` })
        .from(markets)
        .where(eq(markets.id, marketId));
      if (market?.closed) return null;
    }
    throw error;
  });
}

/** Pin the settings before assigning a fill time. An already running
 * interval is another deadline that can pass while locking holders. */
export async function prepareMakerProtection(
  tx: Tx,
  marketId: string,
  before: BotBook,
  config: Awaited<ReturnType<typeof readMarketMakerConfig>>,
  registry = RELEASE_SETTINGS,
  trialDeadline?: number,
) {
  if (!config) return null;
  const policy = await policyOf(tx, registry);
  if (!policy.flow && !policy.loss && trialDeadline === undefined) return null;
  let deadline: number | null = null;
  if (policy.loss && holdingLoss(before) >= policy.loss.threshold) {
    const [row] = await tx
      .select({ since: windows.aboveSince })
      .from(windows)
      .where(and(eq(windows.marketId, marketId), samePolicy(policy.loss)));
    if (row) deadline = lossDeadline(before, row.since, policy.loss);
  }
  return {
    deadline:
      trialDeadline === undefined ? deadline : Math.min(deadline ?? Infinity, trialDeadline),
    signalAt: policy.flow ? (at: Date) => flowSignal(tx, marketId, at, policy.flow) : null,
    observe: (input: Omit<Observation, 'before' | 'marketId' | 'trialCap'>) =>
      evaluate(
        tx,
        {
          ...input,
          before,
          marketId,
          ...(trialDeadline !== undefined && input.at.getTime() >= trialDeadline
            ? { trialCap: config.trialCap }
            : {}),
        },
        policy,
      ),
  };
}

/** A one-second tick may observe a maturing timer or a contrary fill
 * expiring from the rolling window. Only candidates need a write transaction. */
export async function marketMakerProtectionCandidates(db: Db, ids: readonly string[], now: Date) {
  if (!ids.length) return [];
  const { flow, loss } = await policyOf(db, RELEASE_SETTINGS);
  if (!flow && !loss) return [];
  const candidates = new Set(flow ? (await flowSignals(db, ids, now, flow)).keys() : []);
  if (loss) {
    const due = await db
      .select({ id: windows.marketId })
      .from(windows)
      .where(
        and(
          inArray(windows.marketId, ids),
          samePolicy(loss),
          lte(windows.aboveSince, new Date(now.getTime() - loss.holdSeconds * 1000)),
        ),
      );
    for (const row of due) candidates.add(row.id);
  }
  if (!candidates.size) return [];
  const eligible = await db
    .select({ id: runtime.marketId })
    .from(runtime)
    .where(
      and(
        inArray(runtime.marketId, [...candidates]),
        eq(runtime.desiredEnabled, true),
        sql`public.market_maker_trial_incident(${runtime.marketId}) IS NULL`,
      ),
    )
    .orderBy(runtime.marketId);
  return eligible.map(({ id }) => id);
}

export function checkMarketMakerProtection(db: Db, marketId: string) {
  return db.transaction(async (tx) => {
    await lockMarket(tx, marketId);
    const current = await readMarketMakerRuntime(tx, marketId);
    if (!current?.desiredEnabled) return null;
    const policy = await policyOf(tx, RELEASE_SETTINGS);
    if (!policy.flow && !policy.loss) return null;
    const snapshot = await readMarketMakerRiskSnapshot(tx, marketId);
    if (snapshot.kind !== 'ready' || snapshot.decreaseOnly) return null;
    const at = await clockTimestamp(tx);
    const result = await evaluate(
      tx,
      {
        marketId,
        at,
        before: snapshot.book,
        after: snapshot.book,
        liquidityVersion: snapshot.configVersion,
        controlGeneration: current.controlGeneration,
      },
      policy,
    );
    return result
      ? {
          generation: result.generation,
          bookChanged: result.bookChanged,
          enteredAt: result.enteredAt,
        }
      : null;
  });
}

/** #421. The expansion action's INSERT pinned the protection policy,
 * including absent keys, and assigned this same instant to the audit. */
export async function trialExpansionSignal(
  tx: Tx,
  marketId: string,
  book: BotBook,
  performedAt: Date,
) {
  return (await pendingTrialSignal(tx, marketId, book, performedAt)) !== null;
}

/** Trial decisions share the intake's priority, without consuming the
 * loss timer before protection is actually entered. The caller pins the
 * policy under the market lock before reading the database clock. */
export async function pendingTrialSignal(
  tx: Tx,
  marketId: string,
  book: BotBook,
  performedAt: Date,
): Promise<Signal<'loss' | 'flow'> | null> {
  const { flow, loss } = await policyOf(tx, RELEASE_SETTINGS);
  const [row] = loss
    ? await tx
        .select({ since: windows.aboveSince })
        .from(windows)
        .where(and(eq(windows.marketId, marketId), samePolicy(loss)))
    : [];
  const deadline = row && loss ? lossDeadline(book, row.since, loss) : null;
  if (deadline != null && performedAt.getTime() >= deadline)
    return lossSignal(holdingLoss(book), row!.since, performedAt, loss!);
  return flowSignal(tx, marketId, performedAt, flow);
}
