import { automationAccountId, schema, type Db } from '@buddha/db';
import {
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_EVENT_TYPES,
  MARKET_REVIEW_UNFINISHED_STATUSES,
  contentItemsInOrder,
  decodeKeyset,
  encodeKeyset,
  recordedContentVersionSchema,
  type AdminAccountActor,
  type AdminActionType,
  type AdminMarketContentVersion,
  type AdminMarketReview,
  type AdminMarketReviewItem,
  type ContentVersionRecord,
  type ContentVersionItem,
  type CursorQuery,
  type MarketApprovalReleasedPayload,
  type MarketApprovedPayload,
  type MarketOpenRescheduledPayload,
  type MarketRejectedPayload,
  type MarketReviewEventType,
  type MarketReviewLogEntry,
  type MarketReviewSameCondition,
  type MarketSubmittedPayload,
} from '@buddha/shared';
import { and, asc, desc, eq, inArray, min, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { AppError } from '../common/errors/app-error.js';
import { keysetPredicate } from '../common/keyset.js';
import { type Page } from '../wallet/wallet.service.js';
import { type MarketRow } from './market.service.js';

/**
 * 개설 검수 (#78, ADR-0099) as the admin screens read it: the market's `market_review` requests,
 * its editors, the unfinished markets with the same conditions, its 검수 기록 and the 검수 대기
 * queue. MarketAdminService's writes read the requests here too, under the market lock. The
 * creator, the editors and the submitter are a record (ADR-0219: any one admin decides).
 *
 * An account is named as every admin record names one (`AdminAccountActor`): its id and its
 * current nickname, read from `profiles` — null once its member closed it (#140). The joins are
 * LEFT, as the proposals' (proposal-rows.ts), so a missing profile hides no row. The automation
 * account has no profile, so the review supplies its author label here (#433, M15-D39).
 */

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Reads that run either inside a transaction or on the pool. */
type Executor = Db | Tx;

const { adminActions, approvalRequests, categories, marketEvents, markets, profiles } = schema;

/** The 검수 기록 the admin detail shows, newest first: the cap of its event log (`events`). */
export const REVIEW_LOG_LIMIT = 100;

/** The records that make their admin an editor (`marketEditors`). */
const MARKET_EDIT_ACTIONS: AdminActionType[] = ['market_update', 'market_reschedule'];

/** The submitter and the creator in the queue: two joins of `profiles`, so two names. */
const requesterProfile = alias(profiles, 'review_requester');
const creatorProfile = alias(profiles, 'review_creator');

export const AUTOMATION_AUTHOR = '자동 생성';

/** An account as the admin screen names it (see the module doc). */
const actor = (id: string, nickname: string | null): AdminAccountActor => ({ id, nickname });

/** The `market_review` requests about `marketId` (target `market`, its id as text). */
function reviewRequestsOf(marketId: string) {
  return and(
    eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
    eq(approvalRequests.targetType, 'market'),
    eq(approvalRequests.targetId, marketId),
  );
}

/**
 * How the market's `market_review` request `requestId` stands, or null when no request of this
 * market's review has that id: what a decision naming a request no longer pending is told.
 */
export async function reviewRequestStatus(
  executor: Executor,
  marketId: string,
  requestId: string,
): Promise<string | null> {
  const [row] = await executor
    .select({ status: approvalRequests.status })
    .from(approvalRequests)
    .where(and(reviewRequestsOf(marketId), eq(approvalRequests.id, requestId)))
    .limit(1);
  return row?.status ?? null;
}

/** A `market_review` request as the review's writes and the detail use it. */
export interface ReviewRequest {
  id: string;
  requestedBy: AdminAccountActor;
  requestedAt: Date;
}

/**
 * The market's pending `market_review` requests, the oldest first: exactly one while it is in
 * REVIEW (the submission opens it, and the approval, the 반려 and the 되돌리기 end it, each under the
 * market lock), none in any other status.
 */
export async function pendingReviewRequests(
  executor: Executor,
  marketId: string,
): Promise<ReviewRequest[]> {
  const rows = await executor
    .select({
      id: approvalRequests.id,
      requestedBy: approvalRequests.requestedBy,
      nickname: profiles.nickname,
      requestedAt: approvalRequests.requestedAt,
    })
    .from(approvalRequests)
    .leftJoin(profiles, eq(profiles.userId, approvalRequests.requestedBy))
    .where(and(reviewRequestsOf(marketId), eq(approvalRequests.status, 'pending')))
    .orderBy(asc(approvalRequests.requestedAt), asc(approvalRequests.id));
  return rows.map((row) => ({
    id: row.id,
    requestedBy: actor(row.requestedBy, row.nickname),
    requestedAt: row.requestedAt,
  }));
}

/**
 * The id of the request whose approval made the market SCHEDULED: its latest approved
 * `market_review` request (a market sent back and approved again has one per cycle, each after the
 * last). A SCHEDULED market with none is a broken record: INTERNAL.
 */
export async function approvedReviewRequestId(
  executor: Executor,
  marketId: string,
): Promise<string> {
  const [row] = await executor
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(and(reviewRequestsOf(marketId), eq(approvalRequests.status, 'approved')))
    .orderBy(desc(approvalRequests.requestedAt), desc(approvalRequests.id))
    .limit(1);
  if (row === undefined) {
    throw new AppError('INTERNAL', { message: `Scheduled market ${marketId} has no approval` });
  }
  return row.id;
}

/**
 * The market's editors, a record shown with the review: every admin with a `market_update` or
 * `market_reschedule` record on it (the scheduled open is content, #172 item 7), at any time — an
 * earlier review cycle's too — the first edit first. The creator is among them when they edited it.
 * Walks `admin_actions_market_target_idx`.
 */
export async function marketEditors(
  executor: Executor,
  marketId: string,
): Promise<AdminAccountActor[]> {
  const firstEdit = min(adminActions.createdAt);
  const rows = await executor
    .select({ id: adminActions.adminId, nickname: profiles.nickname })
    .from(adminActions)
    .leftJoin(profiles, eq(profiles.userId, adminActions.adminId))
    .where(
      and(
        eq(adminActions.targetType, 'market'),
        eq(adminActions.targetId, marketId),
        inArray(adminActions.type, MARKET_EDIT_ACTIONS),
      ),
    )
    .groupBy(adminActions.adminId, profiles.nickname)
    .orderBy(firstEdit, adminActions.adminId);
  return rows.map((row) => actor(row.id, row.nickname));
}

// ---- 내용 버전 (#399, ADR-0220) --------------------------------------------------------------
/**
 * The 내용 버전 an `admin_actions` row's record made (`newContentVersion.version`, ContentVersionRecord
 * of @buddha/shared), null on a row that made none.
 */
const recordedVersion = sql<
  number | null
>`(${adminActions.payload} -> 'newContentVersion' ->> 'version')::integer`;

/** The records that make a 내용 버전: the creation (version 1) and an edit or a liquidity version. */
const CONTENT_VERSION_ACTIONS: AdminActionType[] = ['market_create', 'market_update'];

/** The items the version a record made changed (`contentVersionRecords`: every record has one). */
function recordedItems(payload: Record<string, unknown> | null): ContentVersionItem[] {
  return (payload?.['newContentVersion'] as ContentVersionRecord).changedItems;
}

/** The market's records of the versions `after` < version <= `upTo`, by version. */
async function contentVersionRecords(
  executor: Executor,
  marketId: string,
  after: number,
  upTo: number,
) {
  if (upTo <= after) return [];
  // One record per version, written in version order under the market lock.
  return executor
    .select({
      adminId: adminActions.adminId,
      nickname: profiles.nickname,
      payload: adminActions.payload,
      createdAt: adminActions.createdAt,
    })
    .from(adminActions)
    .leftJoin(profiles, eq(profiles.userId, adminActions.adminId))
    .where(
      and(
        eq(adminActions.targetType, 'market'),
        eq(adminActions.targetId, marketId),
        inArray(adminActions.type, CONTENT_VERSION_ACTIONS),
        sql`${recordedVersion} > ${after}`,
        sql`${recordedVersion} <= ${upTo}`,
      ),
    )
    .orderBy(recordedVersion);
}

/**
 * What an approval of version `upTo` records of the versions it approves (MarketApprovedPayload,
 * N07 §4.3), read under the market lock before it writes its own event: the version the market's
 * latest approval approved (its `approved` event's; null when it was never approved), then the
 * items the versions after it (after version 1, the creation, on a first approval) changed, in
 * CONTENT_VERSION_ITEMS order, each once, and the admins who made them, the first first. Walks
 * `admin_actions_market_target_idx`, as `marketEditors`.
 */
export async function approvedContentChanges(
  executor: Executor,
  marketId: string,
  upTo: number,
): Promise<{
  sinceVersion: number | null;
  changedItems: ContentVersionItem[];
  editorIds: string[];
}> {
  const [last] = await executor
    .select({ payload: marketEvents.payload })
    .from(marketEvents)
    .where(and(eq(marketEvents.marketId, marketId), eq(marketEvents.type, 'approved')))
    .orderBy(desc(marketEvents.id))
    .limit(1);
  const sinceVersion =
    last === undefined ? null : recordedContentVersionSchema.parse(last.payload).version;
  const records = await contentVersionRecords(executor, marketId, sinceVersion ?? 1, upTo);
  return {
    sinceVersion,
    changedItems: contentItemsInOrder(records.flatMap((record) => recordedItems(record.payload))),
    editorIds: [...new Set(records.map((record) => record.adminId))],
  };
}

/**
 * `AdminMarket.review.contentVersion`: the market's current 내용 버전 and the write that made it.
 * Version 1 is the creation (`createdBy`, `created_at`; a seed or an automated draft has no admin
 * record of it), any later one the record that names it — its items, its admin and its instant.
 */
async function readContentVersion(
  executor: Executor,
  row: MarketRow,
  createdBy: AdminAccountActor,
): Promise<AdminMarketContentVersion> {
  const version = row.contentVersion;
  if (version === 1) {
    return { version, changedItems: [], by: createdBy, at: row.createdAt.toISOString() };
  }
  const [record] = await contentVersionRecords(executor, row.id, version - 1, version);
  if (record === undefined) {
    throw new AppError('INTERNAL', {
      message: `Market ${row.id} has no record of content version ${String(version)}`,
    });
  }
  return {
    version,
    changedItems: recordedItems(record.payload),
    by: actor(record.adminId, record.nickname),
    at: record.createdAt.toISOString(),
  };
}

/**
 * The reviewer's 중복 aid (#172 item 4): the other markets in MARKET_REVIEW_UNFINISHED_STATUSES
 * with the same YES condition and the same event deadline (the same instant), the oldest first;
 * none while either is blank. Every writer stores the rule items trimmed (the body schema), so
 * equal stored text is equal trimmed text. An aid: the reviewer still decides.
 */
async function sameConditionMarkets(
  executor: Executor,
  row: MarketRow,
): Promise<MarketReviewSameCondition[]> {
  const yesCondition = row.yesCondition.trim();
  if (yesCondition === '' || row.eventDeadline === null) return [];
  return executor
    .select({ id: markets.id, slug: markets.slug, title: markets.title, status: markets.status })
    .from(markets)
    .where(
      and(
        ne(markets.id, row.id),
        inArray(markets.status, [...MARKET_REVIEW_UNFINISHED_STATUSES]),
        eq(markets.yesCondition, yesCondition),
        eq(markets.eventDeadline, row.eventDeadline),
      ),
    )
    .orderBy(asc(markets.createdAt), asc(markets.id));
}

/** The payload each review event's type writes (`MARKET_REVIEW_EVENT_TYPES`, market-review.ts). */
interface ReviewPayloads {
  submitted: MarketSubmittedPayload;
  approved: MarketApprovedPayload;
  rejected: MarketRejectedPayload;
  approval_released: MarketApprovalReleasedPayload;
  open_rescheduled: MarketOpenRescheduledPayload;
}

/** `payload` as `type` writes it when the event is one of `type`, else null. */
function payloadOf<T extends keyof ReviewPayloads>(
  event: { type: string; payload: Record<string, unknown> | null },
  type: T,
): ReviewPayloads[T] | null {
  return event.type === type ? (event.payload as unknown as ReviewPayloads[T]) : null;
}

/**
 * One review event as the 검수 기록 shows it: each field from the payload its type writes
 * (`MarketReviewLogEntry` says which), null where the type carries none. `names` holds the
 * author's and the editors' nicknames (`readMarketReview` reads them once for the whole log).
 */
function toLogEntry(
  row: {
    type: string;
    actorId: string | null;
    actorFound: string | null;
    nickname: string | null;
    fromStatus: MarketReviewLogEntry['fromStatus'];
    toStatus: MarketReviewLogEntry['toStatus'];
    payload: Record<string, unknown> | null;
    createdAt: Date;
  },
  names: ReadonlyMap<string, string | null>,
): MarketReviewLogEntry {
  const submitted = payloadOf(row, 'submitted');
  const approved = payloadOf(row, 'approved');
  const rejected = payloadOf(row, 'rejected');
  const released = payloadOf(row, 'approval_released');
  const moved = payloadOf(row, 'open_rescheduled');
  const named = (id: string) => actor(id, names.get(id) ?? null);
  return {
    // varchar column; the query keeps MARKET_REVIEW_EVENT_TYPES only.
    type: row.type as MarketReviewEventType,
    // The actor's account is gone when no profile names it (`actor_id` has no foreign key).
    actor:
      row.actorId === null || row.actorFound === null ? null : actor(row.actorId, row.nickname),
    at: row.createdAt.toISOString(),
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    // Every type but the submission carries one.
    reason: submitted ? null : (row.payload as { reason: string }).reason,
    rejectReason: rejected?.rejectReason ?? null,
    checklist: approved?.checklist ?? null,
    scheduledOpenBefore: moved?.before ?? null,
    scheduledOpenAfter: moved?.after ?? approved?.scheduledOpenAt ?? null,
    version: (submitted ?? approved ?? released)?.version ?? null,
    author: approved ? named(approved.authorId) : null,
    sinceVersion: approved?.sinceVersion ?? released?.releasedVersion ?? null,
    changedItems: (approved ?? released)?.changedItems ?? null,
    editors: approved?.editorIds.map(named) ?? null,
    warnings: approved?.warnings ?? null,
    warningReason: approved?.warningReason ?? null,
    ...(approved?.resultUnconfirmed
      ? { resultUnconfirmed: true, resultUnconfirmedReason: approved.resultUnconfirmedReason }
      : {}),
    openTiming: approved?.openTiming ?? null,
  };
}

/** The author and editors an approval's record names, whose nicknames it shows. */
function recordedAccountIds(event: {
  type: string;
  payload: Record<string, unknown> | null;
}): string[] {
  const approved = payloadOf(event, 'approved');
  return approved ? [approved.authorId, ...approved.editorIds] : [];
}

/** Profile nicknames by account (null once closed, absent for an id no profile has). */
async function nicknamesOf(
  executor: Executor,
  ids: readonly string[],
): Promise<Map<string, string | null>> {
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ id: profiles.userId, nickname: profiles.nickname })
    .from(profiles)
    .where(inArray(profiles.userId, [...new Set(ids)]));
  return new Map(rows.map((row) => [row.id, row.nickname]));
}

/**
 * `AdminMarket.review` of `row` (#78, every status), through `executor` so a write answers with
 * what it wrote: the pending request, the current 내용 버전 (#399), the creator, the editors, the
 * same-condition markets and the 검수 기록 — the market's MARKET_REVIEW_EVENT_TYPES events, newest
 * first by id (the market's commit order, as `events`), capped at REVIEW_LOG_LIMIT like the event
 * log. The 자동 검증 of the current version is the detail's (`toAdminMarket`, #402): it reads the
 * open-items check's input, which the detail holds.
 */
export async function readMarketReview(
  executor: Executor,
  row: MarketRow,
): Promise<Omit<AdminMarketReview, 'validation'>> {
  const [pending] = await pendingReviewRequests(executor, row.id);
  const editors = await marketEditors(executor, row.id);
  const sameCondition = await sameConditionMarkets(executor, row);
  const log = await executor
    .select({
      type: marketEvents.type,
      actorId: marketEvents.actorId,
      actorFound: profiles.userId,
      nickname: profiles.nickname,
      fromStatus: marketEvents.fromStatus,
      toStatus: marketEvents.toStatus,
      payload: marketEvents.payload,
      createdAt: marketEvents.createdAt,
    })
    .from(marketEvents)
    .leftJoin(profiles, eq(profiles.userId, marketEvents.actorId))
    .where(
      and(
        eq(marketEvents.marketId, row.id),
        inArray(marketEvents.type, [...MARKET_REVIEW_EVENT_TYPES]),
      ),
    )
    .orderBy(desc(marketEvents.id))
    .limit(REVIEW_LOG_LIMIT);
  const names = await nicknamesOf(executor, [row.createdBy, ...log.flatMap(recordedAccountIds)]);
  // The creator is also the author named by approvals. A closed account retains its profile.
  const automated =
    !names.has(row.createdBy) && row.createdBy === (await automationAccountId(executor));
  if (automated) names.set(row.createdBy, AUTOMATION_AUTHOR);
  const createdBy = actor(row.createdBy, names.get(row.createdBy) ?? null);
  return {
    pending:
      pending === undefined
        ? null
        : {
            requestId: pending.id,
            requestedBy: pending.requestedBy,
            requestedAt: pending.requestedAt.toISOString(),
          },
    contentVersion: await readContentVersion(executor, row, createdBy),
    createdBy,
    editors,
    sameCondition,
    log: log.map((entry) => toLogEntry(entry, names)),
  };
}

/**
 * `GET /admin/market-reviews` (검수 대기, #78): the markets in REVIEW with their pending
 * `market_review` request, the oldest request first over `(requested_at, id)` ascending — the
 * order of `approval_requests_pending_requested_at_idx` — with the request's
 * keyset as the cursor. `categoryName` is the category's `nameKo` (the FK keeps it).
 */
export async function listMarketReviews(
  db: Db,
  query: CursorQuery,
): Promise<Page<AdminMarketReviewItem>> {
  const { cursor, limit } = query;
  const keyset = decodeKeyset(cursor, 'uuid');
  const rows = await db
    .select({
      requestId: approvalRequests.id,
      requestedBy: approvalRequests.requestedBy,
      requesterNickname: requesterProfile.nickname,
      requestedAt: approvalRequests.requestedAt,
      marketId: markets.id,
      slug: markets.slug,
      title: markets.title,
      categoryName: categories.nameKo,
      scheduledOpenAt: markets.scheduledOpenAt,
      closeAt: markets.closeAt,
      createdBy: markets.createdBy,
      creatorNickname: creatorProfile.nickname,
    })
    .from(approvalRequests)
    // `target_id` is text: the market's id is cast, never the target (another kind's target need
    // not be a uuid).
    .innerJoin(
      markets,
      and(eq(sql`${markets.id}::text`, approvalRequests.targetId), eq(markets.status, 'review')),
    )
    .innerJoin(categories, eq(categories.id, markets.categoryId))
    .leftJoin(requesterProfile, eq(requesterProfile.userId, approvalRequests.requestedBy))
    .leftJoin(creatorProfile, eq(creatorProfile.userId, markets.createdBy))
    .where(
      and(
        eq(approvalRequests.status, 'pending'),
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        keyset
          ? keysetPredicate(
              approvalRequests.requestedAt,
              approvalRequests.id,
              keyset,
              'uuid',
              'after',
            )
          : undefined,
      ),
    )
    .orderBy(asc(approvalRequests.requestedAt), asc(approvalRequests.id))
    .limit(limit + 1);

  const hasMore = rows.length > limit;
  const kept = hasMore ? rows.slice(0, limit) : rows;
  const last = kept.at(-1);
  const automationId = kept.some((row) => row.creatorNickname === null)
    ? await automationAccountId(db)
    : null;
  return {
    items: kept.map((row) => ({
      marketId: row.marketId,
      slug: row.slug,
      title: row.title,
      categoryName: row.categoryName,
      scheduledOpenAt: row.scheduledOpenAt?.toISOString() ?? null,
      closeAt: row.closeAt.toISOString(),
      requestedBy: actor(row.requestedBy, row.requesterNickname),
      requestedAt: row.requestedAt.toISOString(),
      createdBy: actor(
        row.createdBy,
        row.createdBy === automationId ? AUTOMATION_AUTHOR : row.creatorNickname,
      ),
    })),
    nextCursor:
      hasMore && last ? encodeKeyset({ createdAt: last.requestedAt, id: last.requestId }) : null,
  };
}
