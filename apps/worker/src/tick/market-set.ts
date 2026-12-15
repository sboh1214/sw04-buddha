import { clockTimestamp, marketMakerAccountId, schema, type Db } from '@buddha/db';
import {
  LIVE_ORDER_STATUSES,
  runsM15Rules,
  type OrderSide,
  type OrderStatus,
  type Outcome,
} from '@buddha/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';

/**
 * The statuses whose markets the 1-second tick looks at (#416, ADR-0234 결정 3): the ones a bot
 * quotes in or holds resting orders in — as the minute scan's (`scanMarketMakers`). A market
 * leaves the set at its close, whose transaction expires every live order (ADR-0115).
 */
export const TICK_MARKET_STATUSES = ['open', 'paused'] as const;

type RuntimeRow = typeof schema.marketMakerRuntime.$inferSelect;

/** One market of the tick's set: a snapshot to decide from, never to write from. */
export interface TickMarket {
  readonly id: string;
  readonly status: (typeof TICK_MARKET_STATUSES)[number];
  readonly closeAt: Date;
  /** `runsM15Rules` of its current liquidity version (#410, ADR-0232); false with none. */
  readonly m15Rules: boolean;
  readonly runtime: Pick<
    RuntimeRow,
    | 'desiredEnabled'
    | 'state'
    | 'generation'
    | 'completedGeneration'
    | 'lastAttemptAt'
    | 'lastConfigVersion'
  >;
  /**
   * The 운영 마켓메이커's live orders in it, in arrival order — loaded only when a registered check
   * asks for them (`CheckTickCheck.botOrders`), else undefined.
   */
  readonly botOrders?: readonly TickBotOrder[];
}

/** One live order of the 운영 마켓메이커 (대기·부분 체결). */
export interface TickBotOrder {
  readonly id: string;
  readonly marketId: string;
  readonly outcome: Outcome;
  readonly side: OrderSide;
  readonly status: OrderStatus;
  readonly limitPrice: number;
  readonly qty: number | null;
  readonly filledQty: number;
  readonly arrivalSeq: number;
  readonly createdAt: Date;
  /** The order's own DB deadline (#424), or null if it has no lifetime. */
  readonly expiresAt: Date | null;
}

export interface TickMarketSet {
  /** The database clock, read in the same snapshot as the rows: the time a check judges by. */
  readonly now: Date;
  readonly markets: readonly TickMarket[];
  /** How many bot orders were loaded (0 when none was asked for). */
  readonly botOrderCount: number;
}

/**
 * Loads the tick's market set with set-level reads — never a query per market (#416): the
 * database clock, every market in TICK_MARKET_STATUSES that has a market maker runtime (a bot
 * allocation, ADR-0124) with its runtime and its 'M15 운영 규칙' 표시, and, when `botOrders`, the
 * 운영 마켓메이커's account and its live orders of those markets — four statements at most. All in
 * one REPEATABLE READ READ ONLY transaction, so the reads agree with each other and Postgres
 * refuses any write in it (ADR-0234 결정 4).
 *
 * Every market with a bot is in the set, marked or not: the tick is infrastructure and each check
 * decides its own scope — a per-market M15 rule reads `m15Rules` (ADR-0215 결정 7 '적용 범위').
 * Markets without a runtime (no bot) are not.
 */
export async function loadTickMarketSet(
  db: Db,
  options: { botOrders: boolean },
): Promise<TickMarketSet> {
  const { markets, marketLiquidityVersions: versions, marketMakerRuntime: runtime } = schema;
  return db.transaction(
    async (tx) => {
      const now = await clockTimestamp(tx);
      const rows = await tx
        .select({
          id: markets.id,
          status: markets.status,
          closeAt: markets.closeAt,
          m15Rules: versions.m15Rules,
          desiredEnabled: runtime.desiredEnabled,
          state: runtime.state,
          generation: runtime.generation,
          completedGeneration: runtime.completedGeneration,
          lastAttemptAt: runtime.lastAttemptAt,
          lastConfigVersion: runtime.lastConfigVersion,
        })
        .from(runtime)
        .innerJoin(markets, eq(markets.id, runtime.marketId))
        .leftJoin(
          versions,
          and(
            eq(versions.marketId, markets.id),
            eq(versions.version, markets.currentLiquidityVersion),
          ),
        )
        .where(inArray(markets.status, [...TICK_MARKET_STATUSES]))
        .orderBy(asc(markets.id));
      const ordersByMarket = options.botOrders ? await readBotOrders(tx) : null;
      let botOrderCount = 0;
      const set: TickMarket[] = rows.map((row) => {
        const market: TickMarket = {
          id: row.id,
          status: row.status as TickMarket['status'],
          closeAt: row.closeAt,
          m15Rules: runsM15Rules(row.m15Rules === null ? null : { m15Rules: row.m15Rules }),
          runtime: {
            desiredEnabled: row.desiredEnabled,
            state: row.state,
            generation: row.generation,
            completedGeneration: row.completedGeneration,
            lastAttemptAt: row.lastAttemptAt,
            lastConfigVersion: row.lastConfigVersion,
          },
        };
        if (!ordersByMarket) return market;
        const botOrders = ordersByMarket.get(row.id) ?? [];
        botOrderCount += botOrders.length;
        return { ...market, botOrders };
      });
      return { now, markets: set, botOrderCount };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

type ReadTx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * The 운영 마켓메이커's live orders in the set's markets, by market: its account found by the one
 * reader of account types (`marketMakerAccountId`, #115 — never kept, as #116's wipe makes it
 * again under a new id; none before the seed made it, so no order), then its live orders
 * (`orders_user_live_idx`) joined to the same markets and runtimes as the set, in one read.
 */
async function readBotOrders(tx: ReadTx): Promise<Map<string, TickBotOrder[]>> {
  const byMarket = new Map<string, TickBotOrder[]>();
  const botId = await marketMakerAccountId(tx);
  if (botId === null) return byMarket;
  const { markets, marketMakerRuntime: runtime, orders } = schema;
  const rows = await tx
    .select({
      id: orders.id,
      marketId: orders.marketId,
      outcome: orders.outcome,
      side: orders.side,
      status: orders.status,
      limitPrice: orders.limitPrice,
      qty: orders.qty,
      filledQty: orders.filledQty,
      arrivalSeq: orders.arrivalSeq,
      createdAt: orders.createdAt,
      expiresAt: orders.expiresAt,
    })
    .from(orders)
    .innerJoin(runtime, eq(runtime.marketId, orders.marketId))
    .innerJoin(markets, eq(markets.id, orders.marketId))
    .where(
      and(
        eq(orders.userId, botId),
        inArray(orders.status, [...LIVE_ORDER_STATUSES]),
        inArray(markets.status, [...TICK_MARKET_STATUSES]),
      ),
    )
    .orderBy(asc(orders.marketId), asc(orders.arrivalSeq));
  for (const row of rows) {
    const list = byMarket.get(row.marketId);
    if (list) list.push(row);
    else byMarket.set(row.marketId, [row]);
  }
  return byMarket;
}
