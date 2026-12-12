import { CONTENT_VERSION_ITEMS, type MarketStatus } from '@buddha/shared';
import { and, eq, isNull, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Db } from './client.js';
import { transitionMarket } from './market-transitions.js';
import type * as schema from './schema/index.js';
import { marketEvents, markets } from './schema/index.js';
import { clockTimestamp, lockMarket } from './tx-helpers.js';

type MarketRow = typeof markets.$inferSelect;

/** A transaction: the withdraw changes a status (`transitionMarket`). */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Anything that reads: a transaction handle or the pooled `Db`. */
type Reader = Pick<NodePgDatabase<typeof schema>, 'select'>;

/*
 * 시드 개장 예정 시장 (ADR-0210; the owner's "Seed them already approved", 2026-12-05, and "Upload
 * all", 2026-12-06): markets a seed before ADR-0227 made public as SCHEDULED with no review — the
 * display list it inserted so and its own untouched drafts it promoted (`seed_scheduled`). The seed
 * makes none since ADR-0227 (M15-D15: it inserts drafts, `SEED_DRAFT_PAYLOAD` below), so these are
 * a database's seeded before it alone — what follows keeps working for them. Neither has a
 * liquidity setting or a scheduled open, so neither can open as seeded: the database admits a
 * liquidity version on a draft alone (migration 0073), the open never selects or opens a market
 * with no scheduled open (`openScheduledMarket`), and the initial allocation asks for an approved
 * review as the status event (backstop, `allocateMarketMakerInitial`).
 *
 * Such a market is told by its status event alone — no column marks it: the seed's own event into
 * SCHEDULED (`isSeedScheduledEvent`). Any later status change moves the status event on, so a
 * market the worker took down (`seed_withdrawn`), an admin sent back (`reverted`) or cancelled is
 * no longer one, and reviewed and approved again it is an ordinary approved market. What it means
 * for the other writers: the worker takes it down to a draft at its close (here); 되돌리기 takes
 * it with no approval to name (`approvalId` null); 예정 개장 시각 변경 refuses it, since it opens
 * only after a new review (the API's MarketAdminService); the two-admin cancel takes it unchanged.
 */

/*
 * 시드 초안 (ADR-0227; M15-D15): since ADR-0227 the seed inserts every one of its markets —
 * SEED_MARKETS and the display list SEED_DISPLAY_MARKETS — as a draft and makes none 개장 예정; an
 * admin approves them, one at a time or with the bulk tool (ADR-0213, widened to the seed's
 * drafts). A seed draft is told by its status event alone, as a seed 개장 예정 market is: the
 * seed's own `created` into a draft (`isSeedDraftEvent`). Its submission, a 반려, a 되돌리기 or a
 * withdraw moves the status event on, so a market that left the draft once is no seed draft any
 * more; an edit of its content moves its 내용 버전 on (#399, ADR-0220), and an admin's move of its
 * scheduled open leaves a record (`seedDraftOpenMovedSql`) — the bulk tool reads both
 * (`isSeedDraftMarket`). An edit before migration 0089 moved no version (0089 made every market's
 * content as it stood version 1): its record (`seedDraftContentEditedSql`) and the liquidity
 * version it set (`current_liquidity_version`) tell it on a database upgraded across 0089.
 */

/** The payload of the seed's `created` event of a draft (`seedMarkets`, `seedDisplayMarkets`). */
export const SEED_DRAFT_PAYLOAD = { source: 'seed' } as const;

/** What `isSeedDraftEvent` reads of a `market_events` row (as `isSeedScheduledEvent` reads it). */
export type SeedDraftEventFields = SeedScheduledEventFields;

/**
 * Whether `event` is the seed's insert of a draft (ADR-0227): `created`, from none to `draft`,
 * payload `source` 'seed' — the admin create's payload is its body, which has no `source`, and
 * every other writer of a draft writes another type (`rejected`, `reverted`, `seed_withdrawn`,
 * `approval_released` leaves REVIEW).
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
 * The 내용 버전 items a `market_update` record's `before` and `after` snapshots hold, by the same
 * names (the API's `snapshot`): CONTENT_VERSION_ITEMS but `liquidity`, which has no snapshot key —
 * the row's liquidity version holds it (`current_liquidity_version`).
 */
const SNAPSHOT_CONTENT_ITEMS = CONTENT_VERSION_ITEMS.filter((item) => item !== 'liquidity');

/**
 * Whether an admin record changed a 내용 버전 item of the market `marketId` names (ADR-0227 I-2): a
 * `market_update` whose `before` and `after` differ in one (SNAPSHOT_CONTENT_ITEMS — the title,
 * the rule items, the close, the announcement, the judgement time and its zone). Since #399 such
 * an edit moves the 내용 버전 on too, so on a database made since it says nothing new; an edit
 * before migration 0089 moved none — 0089 made every market's content as it stood version 1
 * (ADR-0220) — and this is what still tells it on a database upgraded across 0089. An item a
 * record from before it was snapshotted does not hold (the rule items before #23, the times
 * before #22) reads as unchanged. A liquidity record has no `before`: nothing here. Over
 * `admin_actions_market_target_idx`; a column for `marketId` belongs in a WHERE, as for
 * `seedDraftOpenMovedSql`.
 */
export function seedDraftContentEditedSql(marketId: SQLWrapper | string): SQL {
  const items = sql.join(
    SNAPSHOT_CONTENT_ITEMS.map((item) => sql`${item}`),
    sql`, `,
  );
  return sql`EXISTS (SELECT 1 FROM admin_actions edited
                      CROSS JOIN unnest(ARRAY[${items}]::text[]) AS item(name)
                      WHERE edited.target_type = 'market' AND edited.target_id = ${marketId}::text
                        AND edited.type = 'market_update'
                        AND (edited.payload -> 'before' -> item.name)
                            IS DISTINCT FROM (edited.payload -> 'after' -> item.name))`;
}

/**
 * Whether `market` is a seed draft the bulk tool takes (ADR-0227): a DRAFT whose status event is
 * the seed's insert (`isSeedDraftEvent`), whose 내용 버전 is still the first — the seed's own
 * content, no admin edit of its question, rule items, close, announcement, judgement time or
 * liquidity since (#399, ADR-0220) — with no liquidity version and no admin record of a change
 * of those items (`seedDraftContentEditedSql`) either, which tell an edit made before migration
 * 0089 moved any version, and whose scheduled open no admin moved (`seedDraftOpenMovedSql`). One
 * an admin edited so is approved through the single review, where its content and its time are
 * read — the prepare's liquidity step, which writes version 1, could not take one with a liquidity
 * version anyway. Read under the market lock and the row FOR UPDATE by the prepare (the PATCH
 * takes the row lock), with the row it holds.
 */
export async function isSeedDraftMarket(
  reader: Reader,
  market: Pick<
    MarketRow,
    'id' | 'status' | 'statusEventId' | 'contentVersion' | 'currentLiquidityVersion'
  >,
): Promise<boolean> {
  if (
    market.status !== 'draft' ||
    market.statusEventId === null ||
    market.contentVersion !== 1 ||
    market.currentLiquidityVersion !== null
  ) {
    return false;
  }
  const [event] = await reader
    .select({
      type: marketEvents.type,
      fromStatus: marketEvents.fromStatus,
      toStatus: marketEvents.toStatus,
      payload: marketEvents.payload,
      openMoved: sql<boolean>`${seedDraftOpenMovedSql(market.id)}`,
      contentEdited: sql<boolean>`${seedDraftContentEditedSql(market.id)}`,
    })
    .from(marketEvents)
    .where(and(eq(marketEvents.id, market.statusEventId), eq(marketEvents.marketId, market.id)));
  return event !== undefined && isSeedDraftEvent(event) && !event.openMoved && !event.contentEdited;
}

/** The payload of both seed events into SCHEDULED: the seed's `created` and `seed_scheduled`. */
export const SEED_SCHEDULED_PAYLOAD = { source: 'seed', decision: 'ADR-0210' } as const;

/** The payload of the worker's `seed_withdrawn` at the close. */
export const SEED_WITHDRAWN_PAYLOAD = {
  source: 'job',
  reason: 'close_passed',
  decision: 'ADR-0210',
} as const;

/** What `isSeedScheduledEvent` reads of a `market_events` row. */
export interface SeedScheduledEventFields {
  type: string;
  fromStatus: MarketStatus | null;
  toStatus: MarketStatus | null;
  payload: Record<string, unknown> | null;
}

/**
 * Whether `event` is the seed's own move into SCHEDULED (ADR-0210), in either of its two shapes:
 * - the `created` event of a row a seed before ADR-0227 inserted SCHEDULED: from none to
 *   `scheduled`, payload `source` 'seed' — the admin create and the seed's drafts write `created`
 *   to `draft`, so no other writer leaves this one;
 * - the `seed_scheduled` event of a seed draft such a seed promoted: from `draft` to
 *   `scheduled`, payload `source` 'seed'.
 * Read on a market's status event, it tells a seed 개장 예정 market (`isSeedScheduledMarket`).
 */
export function isSeedScheduledEvent(event: SeedScheduledEventFields): boolean {
  if (event.toStatus !== 'scheduled' || event.payload?.['source'] !== 'seed') return false;
  return (
    (event.type === 'created' && event.fromStatus === null) ||
    (event.type === 'seed_scheduled' && event.fromStatus === 'draft')
  );
}

/** `isSeedScheduledEvent` in SQL, over `events` (`market_events` or an alias of it). */
export function seedScheduledEventSql(events: typeof marketEvents = marketEvents): SQL {
  return and(
    eq(events.toStatus, 'scheduled'),
    sql`${events.payload} ->> 'source' = 'seed'`,
    or(
      and(eq(events.type, 'created'), isNull(events.fromStatus)),
      and(eq(events.type, 'seed_scheduled'), eq(events.fromStatus, 'draft')),
    ),
  )!;
}

/**
 * Whether `market` is a seed 개장 예정 market (ADR-0210): SCHEDULED, and its status event the
 * seed's own (`isSeedScheduledEvent`). Read under the market lock by the writers that treat it
 * apart — the worker's withdraw, the API's 되돌리기 and reschedule — with the row they hold.
 */
export async function isSeedScheduledMarket(
  reader: Reader,
  market: Pick<MarketRow, 'id' | 'status' | 'statusEventId'>,
): Promise<boolean> {
  if (market.status !== 'scheduled' || market.statusEventId === null) return false;
  const [event] = await reader
    .select({
      type: marketEvents.type,
      fromStatus: marketEvents.fromStatus,
      toStatus: marketEvents.toStatus,
      payload: marketEvents.payload,
    })
    .from(marketEvents)
    .where(and(eq(marketEvents.id, market.statusEventId), eq(marketEvents.marketId, market.id)));
  return event !== undefined && isSeedScheduledEvent(event);
}

/**
 * Why `withdrawSeedScheduledMarket` left a market as it was: `not_scheduled` — no longer SCHEDULED
 * (sent back, cancelled, or withdrawn by a run before this one); `not_due` — its close is still
 * ahead; `not_seed` — its status event is not the seed's (an approved market: the close never
 * withdraws one, an admin sends it back).
 */
export type SeedWithdrawSkipReason = 'not_scheduled' | 'not_due' | 'not_seed';

export type WithdrawSeedScheduledMarketResult =
  | {
      withdrawn: true;
      /** The `seed_withdrawn` event's id, the market's `status_event_id`. */
      statusEventId: number;
      /** The withdraw's instant: the event's and the market row's. */
      at: Date;
    }
  | { withdrawn: false; reason: SeedWithdrawSkipReason };

/**
 * A seed 개장 예정 market back to a draft at its close (ADR-0210), so no '개장 예정 · 마감됨' stays
 * public: the open never opens a market whose close has passed, and the close takes OPEN and
 * PAUSED alone. In the caller's transaction: `lockMarket`, the row FOR UPDATE, the DB clock after
 * them, then SCHEDULED, the close at or before that instant and the seed's status event checked in
 * that order (`SeedWithdrawSkipReason`); then `transitionMarket` — scheduled → draft, type
 * `seed_withdrawn`, actor NULL, payload SEED_WITHDRAWN_PAYLOAD, the stored lead-close gap cleared
 * as a 되돌리기 clears it. No admin action, no notification (no notice covers it; ADR-0159's
 * STATUS_CHANGERS lists it as excluded), no job: the caller publishes `market:status` with `draft`
 * after COMMIT. Two runs at once serialise on the lock, and the second finds a draft.
 *
 * It never moves a market toward OPEN, and from then on the market is a draft like any other: it
 * opens only after its settings and a new review. Never 'not_found': an unknown id throws.
 */
export async function withdrawSeedScheduledMarket(
  tx: Tx,
  marketId: string,
): Promise<WithdrawSeedScheduledMarketResult> {
  await lockMarket(tx, marketId);
  const [current] = await tx
    .select()
    .from(markets)
    .where(eq(markets.id, marketId))
    .limit(1)
    .for('update');
  if (!current) throw new Error(`Market ${marketId} not found`);
  if (current.status !== 'scheduled') return { withdrawn: false, reason: 'not_scheduled' };
  // The database clock after the market lock (tx-helpers.ts): a 되돌리기 or a cancel that committed
  // while this queued is seen above, and the close is judged after it.
  const at = await clockTimestamp(tx);
  if (current.closeAt.getTime() > at.getTime()) return { withdrawn: false, reason: 'not_due' };
  if (!(await isSeedScheduledMarket(tx, current))) return { withdrawn: false, reason: 'not_seed' };
  const statusEventId = await transitionMarket(tx, {
    marketId,
    from: 'scheduled',
    to: 'draft',
    type: 'seed_withdrawn',
    actorId: null,
    payload: { ...SEED_WITHDRAWN_PAYLOAD },
    at,
    set: { leadCloseGapMinutes: null },
  });
  return { withdrawn: true, statusEventId, at };
}
