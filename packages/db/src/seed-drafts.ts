import type { MarketStatus } from '@buddha/shared';
import { and, eq, isNull, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from './schema/index.js';
import { marketEvents, type markets } from './schema/index.js';

type MarketRow = typeof markets.$inferSelect;

/** Anything that reads: a transaction handle or the pooled `Db`. */
type Reader = Pick<NodePgDatabase<typeof schema>, 'select'>;

/*
 * 시드 초안 (ADR-0227; M15-D15): the seed inserts every one of its markets — SEED_MARKETS and the
 * display list SEED_DISPLAY_MARKETS — as a draft; an admin approves them, one at a time or with
 * the bulk tool (ADR-0213). No column marks a seed draft: it is told by its status event, the
 * seed's own `created` into a draft (`isSeedDraftEvent`). Its submission, a 반려 or a 되돌리기 moves
 * the status event on, so a market that left the draft once is no seed draft any more; an edit of
 * its content or its liquidity moves its 내용 버전 on (#399, ADR-0220), and an admin's move of its
 * scheduled open leaves a record (`seedDraftOpenMovedSql`) — the bulk tool reads both
 * (`isSeedDraftMarket`).
 */

/** The payload of the seed's `created` event of a draft (`seedMarkets`, `seedDisplayMarkets`). */
export const SEED_DRAFT_PAYLOAD = { source: 'seed' } as const;

/** What `isSeedDraftEvent` reads of a `market_events` row. */
export interface SeedDraftEventFields {
  type: string;
  fromStatus: MarketStatus | null;
  toStatus: MarketStatus | null;
  payload: Record<string, unknown> | null;
}

/**
 * Whether `event` is the seed's insert of a draft (ADR-0227): `created`, from none to `draft`,
 * payload `source` 'seed'. Neither the admin create body nor an automation-generated draft
 * (#441) has a `source` field. Other transitions to draft write a different event type.
 */
export function isSeedDraftEvent(event: SeedDraftEventFields): boolean {
  return (
    event.type === 'created' &&
    event.fromStatus === null &&
    event.toStatus === 'draft' &&
    event.payload?.['source'] === 'seed'
  );
}

/** `isSeedDraftEvent` in SQL, over `events` (`market_events` or an alias of it). */
export function seedDraftEventSql(events: typeof marketEvents = marketEvents): SQL {
  return and(
    eq(events.type, 'created'),
    isNull(events.fromStatus),
    eq(events.toStatus, 'draft'),
    sql`${events.payload} ->> 'source' = 'seed'`,
  )!;
}

/**
 * Whether an admin moved the scheduled open of the market `marketId` names (ADR-0227 I-2): a
 * `market_update` record of it whose `before` and `after` differ there (the PATCH's snapshots,
 * which carry the market's times). The scheduled open is no 내용 버전 item (ADR-0220), so a seed
 * draft keeps version 1 through that edit; the bulk prepare would write the batch's scheduled open
 * over the one the admin chose, so such a draft is left to the single review. A record that
 * changed anything else — the category, the tags, the image, the slug, the 담당 관리자 — keeps
 * it the tool's. Over `admin_actions_market_target_idx`. A column for `marketId` belongs in a
 * WHERE: drizzle names a single-table query's selected columns without their table, which inside
 * this subquery would be `admin_actions`'.
 */
export function seedDraftOpenMovedSql(marketId: SQLWrapper | string): SQL {
  return sql`EXISTS (SELECT 1 FROM admin_actions moved
                      WHERE moved.target_type = 'market' AND moved.target_id = ${marketId}::text
                        AND moved.type = 'market_update'
                        AND (moved.payload #> '{before,scheduledOpenAt}')
                            IS DISTINCT FROM (moved.payload #> '{after,scheduledOpenAt}'))`;
}

/**
 * Whether `market` is a seed draft the bulk tool takes (ADR-0227): a DRAFT whose status event is
 * the seed's insert (`isSeedDraftEvent`), whose 내용 버전 is still the first — the seed's own
 * content, no admin edit of its question, rule items, close, announcement, judgement time or
 * liquidity since (#399, ADR-0220) — and whose scheduled open no admin moved
 * (`seedDraftOpenMovedSql`). One an admin edited so is approved through the single review, where
 * its content and its time are read. Read under the market lock and the row FOR UPDATE by the
 * prepare (the PATCH takes the row lock), with the row it holds.
 */
export async function isSeedDraftMarket(
  reader: Reader,
  market: Pick<MarketRow, 'id' | 'status' | 'statusEventId' | 'contentVersion'>,
): Promise<boolean> {
  if (market.status !== 'draft' || market.statusEventId === null || market.contentVersion !== 1) {
    return false;
  }
  const [event] = await reader
    .select({
      type: marketEvents.type,
      fromStatus: marketEvents.fromStatus,
      toStatus: marketEvents.toStatus,
      payload: marketEvents.payload,
      openMoved: sql<boolean>`${seedDraftOpenMovedSql(market.id)}`,
    })
    .from(marketEvents)
    .where(and(eq(marketEvents.id, market.statusEventId), eq(marketEvents.marketId, market.id)));
  return event !== undefined && isSeedDraftEvent(event) && !event.openMoved;
}
