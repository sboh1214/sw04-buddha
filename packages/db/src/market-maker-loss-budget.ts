import { randomUUID } from 'node:crypto';
import {
  MARKET_MAKER_LOSS_BUDGET_COIN_SETTING as budget,
  MARKET_MAKER_MAX_RESERVED_LOSS_COIN_SETTING as limit,
  RELEASE_SETTINGS,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { desc, sql } from 'drizzle-orm';
import { enqueueAdminAlert } from './admin-alerts.js';
import type { Db } from './client.js';
import { marketMakerLossAssessment } from './market-maker-reservation-total.js';
import { getReleaseSettings } from './release-settings.js';
import { marketMakerLossBudgetEvents as events } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

async function lockGrowth(tx: Tx) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:market-maker-reservations'))`);
}

/** Pin decisions in key order even for settings with no storage row. After
 * local asset locks, all quote growth and new allocations that can compete
 * for a decided limit use one transaction lock. Never lock another market. */
export async function lockMarketMakerLimits(
  tx: Tx,
  registry: ReleaseSettingsRegistry,
  forQuote: boolean,
) {
  const keys = (forQuote ? [budget, limit] : [budget]).filter(({ key }) => registry.has(key));
  for (const { key } of keys) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(hashtext(${`release_setting:${key}`}::text))`,
    );
  }
  const settings = await getReleaseSettings(tx, registry, keys);
  const read = (key: string) => {
    const value = settings.find((row) => row.key === key)?.value;
    return value == null ? null : BigInt(value);
  };
  const lossBudget = read(budget.key);
  const reservedLimit = read(limit.key);
  if (lossBudget !== null || reservedLimit !== null) await lockGrowth(tx);
  return { lossBudget, reservedLimit };
}

/** #415. Read the entire loss in a new statement after the growth lock.
 * Before replacing quotes count the market's original reservation, even
 * when some of its orders have since expired within this transaction.
 * Return zero for a persistent stop, null for an incomplete assessment and otherwise
 * the additional worst loss a marked market can take on. */
export async function lossBudgetRoom(
  tx: Tx,
  budgetCoin: bigint,
  replacing?: { marketId: string; before: bigint },
  increaseId?: string,
): Promise<bigint | null> {
  const [last] = await tx.select().from(events).orderBy(desc(events.id)).limit(1);
  if (last?.stopped && (!increaseId || budgetCoin <= last.budgetCoin)) return 0n;
  const assess = () => marketMakerLossAssessment(tx, replacing);
  let total = await assess();
  if (!last?.stopped && total.realized + total.reserved >= budgetCoin) {
    // 0116. Cancellations, reductions and payouts do not take the growth
    // lock. Fence their commits only when about to record a permanent stop.
    // A separate statement sees any reduction that won the race. If this
    // transaction won, its stop commits before the exposure can fall.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:market-maker-loss-stop'))`);
    total = await assess();
  }
  const realizedCoin = total.realized;
  const reservedCoin = total.reserved;
  const room = budgetCoin - realizedCoin - reservedCoin;
  const amounts = { budgetCoin, realizedCoin, reservedCoin };
  if (room <= 0n) {
    if (!last?.stopped) {
      const { alertId } = await enqueueAdminAlert(tx, {
        type: 'market_maker_loss_budget',
        eventKey: `loss:${randomUUID()}`,
        urgency: 'urgent',
        params: {
          ...(total.complete ? {} : { partial: true }),
          budgetCoin: budgetCoin.toString(),
          realizedCoin: realizedCoin.toString(),
          reservedCoin: reservedCoin.toString(),
        },
      });
      await tx.insert(events).values({ ...amounts, stopped: true, alertId });
    }
    return 0n;
  }
  if (!total.complete) return null;
  if (last?.stopped && increaseId) {
    await tx.insert(events).values({ ...amounts, stopped: false, changeId: increaseId });
  }
  return room;
}

/** Every initial allocation counts, even if the market lacks the M15 mark.
 * The treasury lock separately protects market count and capital (#413). */
export async function reassessMarketMakerLossBudget(tx: Tx, registry = RELEASE_SETTINGS) {
  const { lossBudget } = await lockMarketMakerLimits(tx, registry, false);
  if (lossBudget === null) return undefined;
  return lossBudgetRoom(tx, lossBudget);
}

export async function lossBudgetFundingHold(tx: Tx, registry = RELEASE_SETTINGS) {
  return fundingHold(await reassessMarketMakerLossBudget(tx, registry));
}

function fundingHold(room: bigint | null | undefined) {
  if (room === null) return 'funds_inconsistent' as const;
  return room === 0n ? ('loss_budget' as const) : null;
}

/** #429. Mirror lossBudgetRoom for a decided cap without taking locks, recording
 * a stop or sending an alert. Even a partial sum can establish exhaustion. */
export async function readLossBudgetFundingHold(tx: Tx, budgetCoin: bigint) {
  const [last] = await tx
    .select({ stopped: events.stopped })
    .from(events)
    .orderBy(desc(events.id))
    .limit(1);
  if (last?.stopped) return fundingHold(0n);
  const total = await marketMakerLossAssessment(tx);
  const room = budgetCoin - total.realized - total.reserved;
  return fundingHold(room <= 0n ? 0n : total.complete ? room : null);
}

/** Called in the setting writer's transaction, under the exclusive key
 * lock. An initial decision or cut can stop funding immediately. Unsetting
 * disables enforcement without erasing a stop. Merely deciding the same
 * amount again or changing its approval status cannot release one. */
export async function applyMarketMakerLossBudgetChange(
  tx: Tx,
  before: unknown,
  after: unknown,
  changeId: string,
) {
  if (typeof after !== 'number') return true;
  await lockGrowth(tx);
  const increase = typeof before === 'number' && after > before;
  const room = await lossBudgetRoom(tx, BigInt(after), undefined, increase ? changeId : undefined);
  // A cut or a first decision can still limit risk on a damaged book.
  // Do not consume an administrator's increase when release cannot be verified.
  if (!increase || room !== null) return true;
  const [last] = await tx.select().from(events).orderBy(desc(events.id)).limit(1);
  return !last?.stopped;
}
