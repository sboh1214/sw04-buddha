import {
  MARKET_NEWS_FIELDS,
  marketNewsInputSchema,
  marketNewsWriteRefusal,
  type AdminMarketNewsItem,
  type MarketNewsFields,
  type MarketNewsInput,
  type MarketNewsItem,
  type MarketNewsItemPayload,
  type MarketNewsRefusalPath,
  type MarketNewsUpdatePayload,
  type MarketStatus,
} from '@buddha/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from './schema/index.js';
import { adminActions, marketNews, markets, profiles } from './schema/index.js';
import { clockTimestamp, lockMarket, type StatementExecutor } from './tx-helpers.js';

/*
 * 관련 소식 (#82, ADR-0184; owner answers 82-1…82-10): the one reader and writer of `market_news`.
 * The API's news service calls it — the public list in its REPEATABLE READ, READ ONLY transaction
 * after the market's public check, the admin list, and each write in its own transaction after the
 * body schema and the expected account (ADR-0092) have passed. Nothing else names the table: no
 * order, tick, judgement, pause, settlement, notification or link-review code reads it (AC 6).
 *
 * A write (82-6, 82-7): `lockMarket` first — every writer of a market's status or `close_at` holds
 * it — then the market row `FOR UPDATE`, then the database clock (`clockTimestamp`, after the last
 * lock), and refuses in this order, writing nothing (`MarketNewsError`):
 *   1. `market`: no such market (the API's plain NOT_FOUND);
 *   2. `status`: not scheduled, open or paused ('not editable' — draft, review, and every status
 *      from the close on);
 *   3. `closeAt`: its close has come by the database clock ('closed' — an open or paused market
 *      past `close_at` the worker has not yet closed);
 *   4. `newsId`: no such item on this market — unknown, another market's, or deleted (NOT_FOUND);
 *      the edit and the delete only, the item read `FOR UPDATE`;
 *   5. `publishedAt`: a publish time later than that clock ('after now' — equal is accepted); the
 *      add, and an edit that changes it.
 * Then the row and its `admin_actions` record (`market_news_create`/`_update`/`_delete`, target
 * the market, the actor and the time alone — no reason, no approval, 82-6) in the caller's
 * transaction, both at that clock. An edit that changes nothing writes nothing. A delete removes
 * the row; the record keeps its values. Nothing of the market changes: no status, price,
 * statistics, `updated_at`, market event, notification or realtime event (82-4, 82-9).
 */

/** Anything that reads: a transaction handle or the pooled `Db`. */
type Reader = Pick<NodePgDatabase<typeof schema>, 'select'>;

/** The caller's transaction handle: it locks, reads, and writes the item and its record. */
type Writer = Pick<NodePgDatabase<typeof schema>, 'select' | 'insert' | 'update' | 'delete'> &
  StatementExecutor;

/** A row of `market_news`. */
export type MarketNewsRow = typeof marketNews.$inferSelect;

/**
 * Why a news write was refused (the order above): `market` an unknown market, else the detail
 * path the API names — `status`, `closeAt`, `newsId` or `publishedAt` (MARKET_NEWS_REFUSALS). The
 * title's word refusal is the body schema's and never reaches here.
 */
export type MarketNewsErrorCode = 'market' | Exclude<MarketNewsRefusalPath, 'title'>;

export class MarketNewsError extends Error {
  readonly code: MarketNewsErrorCode;
  /** The market's status at the refusal; null when there is no market. */
  readonly status: MarketStatus | null;

  constructor(code: MarketNewsErrorCode, status: MarketStatus | null = null) {
    super(`Market news write refused: ${code}`);
    this.name = 'MarketNewsError';
    this.code = code;
    this.status = status;
  }
}

/** What a write did, and the market's items as the admin sees them after it. */
export interface MarketNewsWriteResult {
  /** The item added, edited or deleted. */
  newsId: string;
  /** False only for an edit that sent the stored values: nothing written. */
  changed: boolean;
  /** The database clock read after the locks: the row's and the record's instant. */
  at: Date;
  /** `readAdminMarketNews`'s list, read in the same transaction. */
  items: AdminMarketNewsItem[];
}

export interface AddMarketNewsInput {
  marketId: string;
  /** The adding admin: the row's `created_by` and the record's actor (82-6, one admin). */
  adminId: string;
  /** The four fields as the body schema parsed them (re-checked here). */
  fields: MarketNewsInput;
}

export interface EditMarketNewsInput {
  marketId: string;
  newsId: string;
  /** The editing admin, the record's actor. */
  adminId: string;
  /** The fields the body sent; a field equal to the stored value is no change. */
  fields: Partial<MarketNewsInput>;
}

export interface DeleteMarketNewsInput {
  marketId: string;
  newsId: string;
  /** The deleting admin, the record's actor. */
  adminId: string;
}

/** The public order (82-4): newest publish time first, then the latest entry, then the id. */
const PUBLIC_ORDER = [
  desc(marketNews.publishedAt),
  desc(marketNews.createdAt),
  desc(marketNews.id),
] as const;

/**
 * A market's items as the detail lists them (`GET /markets/:id/news`): id, title, source name,
 * source address and publish time, every item, in the public order — no operator, entry or edit
 * time. The caller has checked the market is public (an unknown or non-public market answers
 * NOT_FOUND before this), in the same read-only transaction.
 */
export async function readMarketNews(reader: Reader, marketId: string): Promise<MarketNewsItem[]> {
  const rows = await reader
    .select({
      id: marketNews.id,
      title: marketNews.title,
      sourceName: marketNews.sourceName,
      sourceUrl: marketNews.sourceUrl,
      publishedAt: marketNews.publishedAt,
    })
    .from(marketNews)
    .where(eq(marketNews.marketId, marketId))
    .orderBy(...PUBLIC_ORDER);
  return rows.map((row) => ({ ...row, publishedAt: row.publishedAt.toISOString() }));
}

/**
 * A market's items for the admin (`GET /admin/markets/:id/news`), in any status of the market:
 * the public item, who added it (the current nickname, null for a closed account — read from
 * `profiles`, LEFT so a missing profile never hides an item from the one screen that deletes it)
 * and when, and its last edit. Throws `MarketNewsError('market')` for an unknown market.
 */
export async function readAdminMarketNews(
  reader: Reader,
  marketId: string,
): Promise<AdminMarketNewsItem[]> {
  const [market] = await reader
    .select({ id: markets.id })
    .from(markets)
    .where(eq(markets.id, marketId));
  if (!market) throw new MarketNewsError('market');
  return adminRows(reader, marketId);
}

async function adminRows(reader: Reader, marketId: string): Promise<AdminMarketNewsItem[]> {
  const rows = await reader
    .select({
      item: marketNews,
      nickname: profiles.nickname,
    })
    .from(marketNews)
    .leftJoin(profiles, eq(profiles.userId, marketNews.createdBy))
    .where(eq(marketNews.marketId, marketId))
    .orderBy(...PUBLIC_ORDER);
  return rows.map(({ item, nickname }) => ({
    id: item.id,
    ...fieldsOf(item),
    createdBy: { id: item.createdBy, nickname },
    createdAt: item.createdAt.toISOString(),
    editedAt: item.editedAt?.toISOString() ?? null,
  }));
}

/** A row's four fields as recorded: `publishedAt` an ISO instant. */
function fieldsOf(row: MarketNewsRow): MarketNewsFields {
  return {
    title: row.title,
    sourceName: row.sourceName,
    sourceUrl: row.sourceUrl,
    publishedAt: row.publishedAt.toISOString(),
  };
}

/**
 * 82-7's window, refusals 1–3: the market locked and read after the lock, and the database clock
 * read after it, which the write is stamped with.
 */
async function openWindow(tx: Writer, marketId: string): Promise<Date> {
  await lockMarket(tx, marketId);
  const [market] = await tx
    .select({ status: markets.status, closeAt: markets.closeAt })
    .from(markets)
    .where(eq(markets.id, marketId))
    .limit(1)
    .for('update');
  if (!market) throw new MarketNewsError('market');
  // After the market lock: a close, pause or cancel that committed while this waited is seen.
  const now = await clockTimestamp(tx);
  const refusal = marketNewsWriteRefusal(market, now.getTime());
  if (refusal !== null) throw new MarketNewsError(refusal, market.status);
  return now;
}

/** Refusal 4: the market's item, locked for the edit or the delete. */
async function lockItem(tx: Writer, marketId: string, newsId: string): Promise<MarketNewsRow> {
  const [row] = await tx
    .select()
    .from(marketNews)
    .where(and(eq(marketNews.id, newsId), eq(marketNews.marketId, marketId)))
    .limit(1)
    .for('update');
  if (!row) throw new MarketNewsError('newsId');
  return row;
}

/** Refusal 5 (82-5 "게시 시각은 미래로 적을 수 없다"): later than the clock; equal is accepted. */
function assertPublishedBy(publishedAt: Date, now: Date): void {
  if (publishedAt.getTime() > now.getTime()) throw new MarketNewsError('publishedAt');
}

type MarketNewsActionType = 'market_news_create' | 'market_news_update' | 'market_news_delete';

/** The record of a write (82-6: the actor and the time; target the market). */
async function audit(
  tx: Writer,
  adminId: string,
  type: MarketNewsActionType,
  marketId: string,
  payload: MarketNewsItemPayload | MarketNewsUpdatePayload,
  now: Date,
): Promise<void> {
  await tx.insert(adminActions).values({
    adminId,
    type,
    targetType: 'market',
    targetId: marketId,
    payload,
    createdAt: now,
  });
}

/**
 * Adds an item to a market (`POST /admin/markets/:id/news`): refusals 1–3 and 5, then the row —
 * `created_by` the admin, `created_at` the clock — and its `market_news_create` record `{newsId,
 * item}`. The fields are re-checked with the body's rules (`marketNewsInputSchema`): a value they
 * refuse is a caller's bug and throws before anything is locked.
 */
export async function addMarketNews(
  tx: Writer,
  input: AddMarketNewsInput,
): Promise<MarketNewsWriteResult> {
  const fields = marketNewsInputSchema.parse(input.fields);
  const now = await openWindow(tx, input.marketId);
  const publishedAt = new Date(fields.publishedAt);
  assertPublishedBy(publishedAt, now);
  const [row] = await tx
    .insert(marketNews)
    .values({
      marketId: input.marketId,
      title: fields.title,
      sourceName: fields.sourceName,
      sourceUrl: fields.sourceUrl,
      publishedAt,
      createdBy: input.adminId,
      createdAt: now,
    })
    .returning();
  if (!row) throw new Error('market_news insert returned no row');
  await audit(
    tx,
    input.adminId,
    'market_news_create',
    input.marketId,
    { newsId: row.id, item: fieldsOf(row) },
    now,
  );
  return { newsId: row.id, changed: true, at: now, items: await adminRows(tx, input.marketId) };
}

/**
 * Edits an item (`PATCH /admin/markets/:id/news/:newsId`): refusals 1–4, then the fields that
 * differ from the stored ones (the publish time by its instant), refusal 5 when the publish time
 * is among them, and — only when something changed — the update with `edited_at` the clock and
 * its `market_news_update` record `{newsId, previous, next}`, the changed fields only.
 */
export async function editMarketNews(
  tx: Writer,
  input: EditMarketNewsInput,
): Promise<MarketNewsWriteResult> {
  const sent = marketNewsInputSchema.partial().parse(input.fields);
  const now = await openWindow(tx, input.marketId);
  const row = await lockItem(tx, input.marketId, input.newsId);
  const stored = fieldsOf(row);
  const previous: Partial<MarketNewsFields> = {};
  const next: Partial<MarketNewsFields> = {};
  for (const field of MARKET_NEWS_FIELDS) {
    const value = sent[field];
    if (value === undefined) continue;
    const written = field === 'publishedAt' ? new Date(value).toISOString() : value;
    if (written === stored[field]) continue;
    previous[field] = stored[field];
    next[field] = written;
  }
  if (next.publishedAt !== undefined) assertPublishedBy(new Date(next.publishedAt), now);
  if (Object.keys(next).length === 0) {
    return { newsId: row.id, changed: false, at: now, items: await adminRows(tx, input.marketId) };
  }
  await tx
    .update(marketNews)
    .set({
      ...(next.title === undefined ? {} : { title: next.title }),
      ...(next.sourceName === undefined ? {} : { sourceName: next.sourceName }),
      ...(next.sourceUrl === undefined ? {} : { sourceUrl: next.sourceUrl }),
      ...(next.publishedAt === undefined ? {} : { publishedAt: new Date(next.publishedAt) }),
      editedAt: now,
    })
    .where(eq(marketNews.id, row.id));
  await audit(
    tx,
    input.adminId,
    'market_news_update',
    input.marketId,
    { newsId: row.id, previous, next },
    now,
  );
  return { newsId: row.id, changed: true, at: now, items: await adminRows(tx, input.marketId) };
}

/**
 * Deletes an item (`DELETE /admin/markets/:id/news/:newsId`): refusals 1–4, then the row — gone
 * from the detail at once (82-6) — and its `market_news_delete` record `{newsId, item}`, the
 * deleted values.
 */
export async function deleteMarketNews(
  tx: Writer,
  input: DeleteMarketNewsInput,
): Promise<MarketNewsWriteResult> {
  const now = await openWindow(tx, input.marketId);
  const row = await lockItem(tx, input.marketId, input.newsId);
  await tx.delete(marketNews).where(eq(marketNews.id, row.id));
  await audit(
    tx,
    input.adminId,
    'market_news_delete',
    input.marketId,
    { newsId: row.id, item: fieldsOf(row) },
    now,
  );
  return { newsId: row.id, changed: true, at: now, items: await adminRows(tx, input.marketId) };
}
