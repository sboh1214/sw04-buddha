import {
  CONTRACT_TERMS,
  MARKET_MAKER_PROTECTION_SETTINGS as settings,
  RELEASE_SETTINGS,
  hasMakerFlowBias,
  observeMakerLoss,
  resultPnl,
  runsM15Rules,
  worstLoss,
  type BotBook,
  type MakerFlowGroup,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { isMarketMakerTypeSql } from './account-types.js';
import type { Db } from './client.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { enterMarketMakerProtection } from './market-maker-protection.js';
import { readMarketMakerRiskSnapshot } from './market-maker-risk.js';
import { readMarketMakerRuntime } from './market-maker-runtime.js';
import { readReleaseSettingVersions } from './release-settings.js';
import {
  fills,
  marketMakerLossWindows as windows,
  marketMakerProtectionEvents as events,
  marketMakerRuntime as runtime,
} from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Tx, 'select'>;
type Flow = { windowSeconds: number; minQty: number; biasBp: number };
type Loss = { threshold: bigint; holdSeconds: number; lossSettingAt: Date; holdSettingAt: Date };

async function policyOf(reader: Reader, registry: ReleaseSettingsRegistry) {
  const definitions = Object.values(settings).filter(({ key }) => registry.has(key));
  const rows = await readReleaseSettingVersions(reader, registry, definitions);
  const get = (setting: { key: string }) => rows.find(({ reading }) => reading.key === setting.key);
  const number = (setting: { key: string }) => {
    const value = get(setting)?.reading.value;
    return typeof value === 'number' ? value : null;
  };
  const windowSeconds = number(settings.windowSeconds);
  const minQty = number(settings.minQty);
  const biasBp = number(settings.biasBp);
  const threshold = number(settings.lossCoin);
  const holdSeconds = number(settings.holdSeconds);
  const lossSettingAt = get(settings.lossCoin)?.updatedAt;
  const holdSettingAt = get(settings.holdSeconds)?.updatedAt;
  return {
    flow: windowSeconds && minQty && biasBp ? { windowSeconds, minQty, biasBp } : null,
    loss:
      threshold && holdSeconds && lossSettingAt && holdSettingAt
        ? { threshold: BigInt(threshold), holdSeconds, lossSettingAt, holdSettingAt }
        : null,
  };
}

// The immutable fill, not a notification or a ledger leg, is the unit.
// Group at most eight rows per market. Match the fill writer's DB clock,
// including all matches of the same intake and excluding the left endpoint.
async function biasedMarkets(reader: Reader, ids: readonly string[], at: Date, flow: Flow) {
  const rows = await reader
    .select({
      marketId: fills.marketId,
      outcome: fills.outcome,
      side: fills.side,
      incoming: isMarketMakerTypeSql(fills.incomingAccountType),
      qty: sql<string>`sum(${fills.qty})::text`,
    })
    .from(fills)
    .where(
      and(
        inArray(fills.marketId, ids),
        gt(fills.createdAt, new Date(at.getTime() - flow.windowSeconds * 1000)),
        lte(fills.createdAt, at),
        or(
          isMarketMakerTypeSql(fills.incomingAccountType),
          isMarketMakerTypeSql(fills.restingAccountType),
        ),
      ),
    )
    .groupBy(fills.marketId, fills.outcome, fills.side, fills.incomingAccountType);
  const byMarket = new Map<string, MakerFlowGroup[]>();
  for (const { marketId, outcome, side, incoming, qty } of rows) {
    const groups = byMarket.get(marketId) ?? [];
    groups.push({ outcome, side, makerIncoming: incoming, qty: BigInt(qty) });
    byMarket.set(marketId, groups);
  }
  return [...byMarket]
    .filter(([, groups]) => hasMakerFlowBias(groups, flow.minQty, flow.biasBp))
    .map(([id]) => id);
}

const samePolicy = (loss: Loss) =>
  and(eq(windows.lossSettingAt, loss.lossSettingAt), eq(windows.holdSettingAt, loss.holdSettingAt));
const holdingLoss = (book: BotBook) => worstLoss(resultPnl(book, CONTRACT_TERMS));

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
) {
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
  return triggered;
}

type Policy = Awaited<ReturnType<typeof policyOf>>;
type Observation = {
  marketId: string;
  at: Date;
  before: BotBook;
  after: BotBook;
  liquidityVersion: number;
  controlGeneration: bigint;
};

async function evaluate(tx: Tx, input: Observation, { loss, flow }: Policy) {
  const { marketId, at, before, after, liquidityVersion, controlGeneration } = input;
  const sustained = loss && (await observe(tx, marketId, at, before, after, loss));
  if (!sustained && (!flow || !(await biasedMarkets(tx, [marketId], at, flow)).length)) return null;
  const result = await enterMarketMakerProtection(tx, {
    marketId,
    controlGeneration,
    liquidityVersion,
    reason: sustained ? 'cumulative_risk' : 'directional_flow',
  });
  if (result.outcome !== 'entered') return null;
  await tx.delete(windows).where(eq(windows.marketId, marketId));
  return result;
}

export async function observeMakerFill(tx: Tx, input: Observation, registry = RELEASE_SETTINGS) {
  if (!runsM15Rules(await readMarketMakerConfig(tx, input.marketId))) return null;
  return evaluate(tx, input, await policyOf(tx, registry));
}

/** A one-second tick may observe a maturing timer or a contrary fill
 * expiring from the rolling window. Only candidates need a write transaction. */
export async function marketMakerProtectionCandidates(db: Db, ids: readonly string[], now: Date) {
  if (!ids.length) return [];
  const { flow, loss } = await policyOf(db, RELEASE_SETTINGS);
  if (!flow && !loss) return [];
  const candidates = new Set(flow ? await biasedMarkets(db, ids, now, flow) : []);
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
    .leftJoin(events, eq(events.marketId, runtime.marketId))
    .where(
      and(
        inArray(runtime.marketId, [...candidates]),
        eq(runtime.desiredEnabled, true),
        isNull(events.id),
      ),
    )
    .orderBy(runtime.marketId);
  return eligible.map(({ id }) => id);
}

export function checkMarketMakerProtection(db: Db, marketId: string) {
  return db.transaction(async (tx) => {
    await lockMarket(tx, marketId);
    const config = await readMarketMakerConfig(tx, marketId);
    if (!runsM15Rules(config)) return null;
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
