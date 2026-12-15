import { Inject, Injectable } from '@nestjs/common';
import {
  activeMarketRecommendationSql,
  clockTimestamp,
  lockMarket,
  schema,
  type Db,
} from '@buddha/db';
import {
  type AdminMarketRecommendations,
  type ParsedUpdateMarketRecommendationBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { DB } from '../infra/db/db.provider.js';
import { fieldError, type Executor } from './market-item-rules.js';

const { markets, marketRecommendations: placements, adminActions } = schema;
const HOUR_MS = 3_600_000;
// Like theme order, slot allocation has a domain-wide lock. A market lock
// alone cannot serialize two administrators choosing one slot for different markets.
const PLACEMENT_LOCK = sql`SELECT pg_advisory_xact_lock(hashtext('buddha:market-recommendations'), 0)`;

/**
 * Read the requested market plus the three possible slot holders in one snapshot.
 * Stale rows can still physically hold a unique slot. Only a live join includes
 * the assignment, using the same open interval and deadlines as public cards.
 */
async function readState(
  db: Executor,
  marketId: string,
  at: Date,
): Promise<AdminMarketRecommendations> {
  const placed = db
    .select({ id: placements.marketId })
    .from(placements)
    .where(isNotNull(placements.slot));
  const rows = await db
    .select({
      marketId: markets.id,
      title: markets.title,
      placement: {
        id: placements.id,
        slot: placements.slot,
        startsAt: placements.startsAt,
        expiresAt: placements.expiresAt,
      },
    })
    .from(markets)
    .leftJoin(
      placements,
      and(eq(placements.marketId, markets.id), activeMarketRecommendationSql(at)),
    )
    .where(or(eq(markets.id, marketId), inArray(markets.id, placed)))
    .orderBy(asc(placements.slot));

  const market = rows.find((row) => row.marketId === marketId);
  if (!market) throw new AppError('NOT_FOUND', { message: 'Market not found' });
  const current = market.placement;
  return {
    marketId,
    asOf: at.toISOString(),
    selected: current && {
      id: current.id,
      slot: current.slot,
      startsAt: current.startsAt.toISOString(),
      expiresAt: current.expiresAt.toISOString(),
    },
    slots: rows.flatMap(({ placement, marketId: id, title }) =>
      placement && placement.slot !== null
        ? [
            {
              slot: placement.slot,
              marketId: id,
              title,
              expiresAt: placement.expiresAt.toISOString(),
            },
          ]
        : [],
    ),
  };
}

@Injectable()
export class MarketRecommendationsService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async get(marketId: string): Promise<AdminMarketRecommendations> {
    return readState(this.db, marketId, await clockTimestamp(this.db));
  }

  async update(
    adminId: string,
    marketId: string,
    change: WithoutExpectedAccount<ParsedUpdateMarketRecommendationBody>,
  ): Promise<AdminMarketRecommendations> {
    return this.db.transaction(async (tx) => {
      await tx.execute(PLACEMENT_LOCK);
      await lockMarket(tx, marketId);
      const [market] = await tx
        .select({
          status: markets.status,
          closeAt: markets.closeAt,
          statusEventId: sql<string | null>`${markets.statusEventId}::text`,
        })
        .from(markets)
        .where(eq(markets.id, marketId))
        .for('update');
      if (!market) throw new AppError('NOT_FOUND', { message: 'Market not found' });
      const now = await clockTimestamp(tx);
      const before = await readState(tx, marketId, now);
      if ((before.selected?.id ?? null) !== change.expectedPlacementId) {
        throw fieldError(
          'expectedPlacementId',
          'The recommendation changed since it was read',
          'stale',
        );
      }
      const next = change.recommendation;
      if (next === null && before.selected === null) return before;
      if (next !== null) {
        if (market.status !== 'open' || market.closeAt <= now) {
          throw fieldError('marketId', 'Only trading markets can be recommended', 'not open');
        }
        if (before.slots.some((row) => row.slot === next.slot && row.marketId !== marketId)) {
          throw new AppError('VALIDATION_ERROR', {
            message: 'The home slot is occupied',
            details: [{ path: ['recommendation', 'slot'], message: 'occupied' }],
          });
        }
      }

      // Under the placement lock, any other row holding this slot was
      // already inactive at the read. Reclaim it without touching its market.
      await tx
        .delete(placements)
        .where(
          or(
            eq(placements.marketId, marketId),
            next?.slot != null ? eq(placements.slot, next.slot) : undefined,
          ),
        );
      if (next !== null) {
        await tx.insert(placements).values({
          marketId,
          slot: next.slot,
          createdBy: adminId,
          statusEventId: sql`${market.statusEventId}::bigint`,
          startsAt: now,
          expiresAt: new Date(now.getTime() + next.durationHours * HOUR_MS),
        });
      }
      const after = await readState(tx, marketId, now);
      await tx.insert(adminActions).values({
        adminId,
        type: 'market_recommendation_change',
        targetType: 'market',
        targetId: marketId,
        // before/after objects are reserved for full market snapshots.
        payload: { previous: before.selected, next: after.selected },
        createdAt: now,
      });
      return after;
    });
  }
}
