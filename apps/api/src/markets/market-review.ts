import { automationAccountId, schema, type Db } from '@buddha/db';
import {
  CONTENT_VERSION_ITEMS,
  MARKET_REJECT_REASONS,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_EVENT_TYPES,
  MARKET_REVIEW_RECORDED_CHECKLIST,
  MARKET_REVIEW_UNFINISHED_STATUSES,
  MARKET_VALIDATION_WARNING_CHECKS,
  OPEN_TIMINGS,
  contentItemsInOrder,
  decodeKeyset,
  encodeKeyset,
  recordedContentVersion,
  type AdminAccountActor,
  type AdminActionType,
  type AdminMarketContentVersion,
  type AdminMarketReview,
  type AdminMarketReviewItem,
  type ContentVersionItem,
  type CursorQuery,
  type MarketRejectReason,
  type MarketReviewEventType,
  type MarketReviewRecordedChecklistItem,
  type MarketReviewLogEntry,
  type MarketReviewSameCondition,
  type MarketValidationWarningCheck,
  type OpenTiming,
} from '@buddha/shared';
import { and, asc, desc, eq, gt, inArray, min, ne, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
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

const AUTOMATION_AUTHOR = '자동 생성';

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
 * last). Null for a market that never went through the review routes (a test factory's).
 */
export async function approvedReviewRequestId(
  executor: Executor,
  marketId: string,
): Promise<string | null> {
  const [row] = await executor
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(and(reviewRequestsOf(marketId), eq(approvalRequests.status, 'approved')))
    .orderBy(desc(approvalRequests.requestedAt), desc(approvalRequests.id))
    .limit(1);
  return row?.id ?? null;
}

/**
 * The market's editors (ADR-0093 decision 2 #172 item 5's `editor`; a record since ADR-0219, and
 * the seed opening's preparer check, ADR-0213): every admin with a `market_update` or
 * `market_reschedule` record on it (the scheduled open is content, #172 item 7), at any time — an
 * earlier review cycle's too — the first edit first. The creator is among them when they edited
 * it. Walks `admin_actions_market_target_idx` (migration 0052).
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
 * of @buddha/shared), null on a row that made none — every row written before #399 among them.
 */
const recordedVersion = sql<
  number | null
>`(${adminActions.payload} -> 'newContentVersion' ->> 'version')::integer`;

/** The records that make a 내용 버전: the creation (version 1) and an edit or a liquidity version. */
const CONTENT_VERSION_ACTIONS: AdminActionType[] = ['market_create', 'market_update'];

const isContentVersionItem = (value: unknown): value is ContentVersionItem =>
  (CONTENT_VERSION_ITEMS as readonly unknown[]).includes(value);

/** A record's `newContentVersion.changedItems`, the items this build knows. */
function recordedItems(payload: Record<string, unknown> | null): ContentVersionItem[] {
  const record = payload?.['newContentVersion'];
  if (typeof record !== 'object' || record === null) return [];
  const items = (record as Record<string, unknown>)['changedItems'];
  return Array.isArray(items) ? items.filter(isContentVersionItem) : [];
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
 * Whether the market has an edit record written before #399 after `since` (any, when null): a
 * `market_update` that names no 내용 버전 it made (`newContentVersion`) and whose `after` snapshot
 * has no `contentVersion` — every edit since #399 writes the snapshot with it and every liquidity
 * version since writes `newContentVersion`, so only an older record lacks both. Such an edit made
 * no version, so what it changed is not in the versions' records.
 */
async function hasUnversionedEdit(
  executor: Executor,
  marketId: string,
  since: Date | null,
): Promise<boolean> {
  const [row] = await executor
    .select({ id: adminActions.id })
    .from(adminActions)
    .where(
      and(
        eq(adminActions.targetType, 'market'),
        eq(adminActions.targetId, marketId),
        eq(adminActions.type, 'market_update'),
        sql`${adminActions.payload} -> 'newContentVersion' IS NULL`,
        sql`${adminActions.payload} -> 'after' -> 'contentVersion' IS NULL`,
        since === null ? undefined : gt(adminActions.createdAt, since),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * What an approval of version `upTo` records of the versions it approves (MarketApprovedPayload,
 * N07 §4.3), read under the market lock before it writes its own event: the version the market's
 * latest approval approved (its `approved` event's, version 1 for one from before #399 —
 * `recordedContentVersion`; null when it was never approved), then the items the versions after
 * it (after version 1, the creation, on a first approval) changed, in CONTENT_VERSION_ITEMS order,
 * each once, and the admins who made them, the first first. Both are null — unrecorded, never
 * said as none — when an edit from before #399 falls in that span (`hasUnversionedEdit`: after
 * the latest approval, or anywhere on a first approval): it changed the content without a version
 * (ADR-0220 I-7). Walks `admin_actions_market_target_idx` (migration 0052), as `marketEditors`.
 */
export async function approvedContentChanges(
  executor: Executor,
  marketId: string,
  upTo: number,
): Promise<{
  sinceVersion: number | null;
  changedItems: ContentVersionItem[] | null;
  editorIds: string[] | null;
}> {
  const [last] = await executor
    .select({ payload: marketEvents.payload, createdAt: marketEvents.createdAt })
    .from(marketEvents)
    .where(and(eq(marketEvents.marketId, marketId), eq(marketEvents.type, 'approved')))
    .orderBy(desc(marketEvents.id))
    .limit(1);
  const sinceVersion = last === undefined ? null : recordedContentVersion(last.payload);
  if (await hasUnversionedEdit(executor, marketId, last?.createdAt ?? null)) {
    return { sinceVersion, changedItems: null, editorIds: null };
  }
  const records = await contentVersionRecords(executor, marketId, sinceVersion ?? 1, upTo);
  return {
    sinceVersion,
    changedItems: contentItemsInOrder(records.flatMap((record) => recordedItems(record.payload))),
    editorIds: [...new Set(records.map((record) => record.adminId))],
  };
}

/**
 * `AdminMarket.review.contentVersion`: the market's current 내용 버전 and the record that made it —
 * its items, its admin and its instant; none for version 1 of a market from before #399, whose
 * content migration 0089 found (no record names a version).
 */
async function readContentVersion(
  executor: Executor,
  row: MarketRow,
  automatedAuthor: AdminAccountActor | null,
): Promise<AdminMarketContentVersion> {
  const version = row.contentVersion;
  // An automated draft records its creation on the market itself, with no admin action.
  if (version === 1 && automatedAuthor !== null) {
    return { version, changedItems: [], by: automatedAuthor, at: row.createdAt.toISOString() };
  }
  const [record] = await contentVersionRecords(executor, row.id, version - 1, version);
  return {
    version,
    changedItems: record ? recordedItems(record.payload) : [],
    by: record ? actor(record.adminId, record.nickname) : null,
    at: record ? record.createdAt.toISOString() : null,
  };
}

/**
 * The checklist's 중복 aid (#172 item 4): the other markets in MARKET_REVIEW_UNFINISHED_STATUSES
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

// An approval from before #402 holds the eight items the checklist had then (ADR-0224).
const isChecklistItem = (value: unknown): value is MarketReviewRecordedChecklistItem =>
  (MARKET_REVIEW_RECORDED_CHECKLIST as readonly unknown[]).includes(value);
const isWarningCheck = (value: unknown): value is MarketValidationWarningCheck =>
  (MARKET_VALIDATION_WARNING_CHECKS as readonly unknown[]).includes(value);
const isRejectReason = (value: unknown): value is MarketRejectReason =>
  (MARKET_REJECT_REASONS as readonly unknown[]).includes(value);
const isOpenTiming = (value: unknown): value is OpenTiming =>
  (OPEN_TIMINGS as readonly unknown[]).includes(value);

/** A version a payload names, or null. */
function versionOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null;
}

/**
 * One review event as the 검수 기록 shows it: each field from the payload its type writes
 * (enums.ts, MarketAdminService), null where the type carries none or the payload lacks it. A
 * submission's and an approval's 내용 버전 is 1 when its payload names none (before #399,
 * `recordedContentVersion`); an approval's author and changes are null then — unrecorded, not
 * none — and its changes are null too when it recorded them as such (`approvedContentChanges`).
 * An approval's warnings and 경고 무시 사유 are null before #402, which recorded no run; its
 * checklist is read against the eight items an approval named before #402 (ADR-0224). An
 * approval's open timing and the scheduled open it left are null before #404 and in one that chose
 * none (ADR-0226); a release (`approval_released`, #404) names the version its edit made
 * (`version`), the version the released approval approved (`sinceVersion`) and the items that
 * released it (`changedItems`).
 * `names` holds the author's and the editors' nicknames (`readMarketReview` reads them once for
 * the whole log).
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
  // varchar column; the query keeps MARKET_REVIEW_EVENT_TYPES only.
  const type = row.type as MarketReviewEventType;
  const payload = row.payload ?? {};
  const text = (key: string) => {
    const value = payload[key];
    return typeof value === 'string' ? value : null;
  };
  const rescheduled = type === 'open_rescheduled';
  const approved = type === 'approved';
  const released = type === 'approval_released';
  // An approval since #404 that chose its open timing names it and the open it left.
  const openTiming = approved && isOpenTiming(payload.openTiming) ? payload.openTiming : null;
  // An approval since #399 names its version, its author and the one before; one before #399,
  // none of them. Its changes are an array where recorded, null where not (ADR-0220 I-7).
  const versioned = approved && 'version' in payload;
  const ids = (value: unknown) =>
    Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : null;
  const editorIds = versioned ? ids(payload.editorIds) : null;
  const authorId = versioned ? text('authorId') : null;
  // An approval since #402 names its validation run and the warnings it passed (ADR-0224).
  const validated = approved && 'validationRunId' in payload;
  return {
    type,
    // The actor's account is gone when no profile names it (`actor_id` has no foreign key).
    actor:
      row.actorId === null || row.actorFound === null ? null : actor(row.actorId, row.nickname),
    at: row.createdAt.toISOString(),
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    reason: type === 'submitted' ? null : text('reason'),
    rejectReason:
      type === 'rejected' && isRejectReason(payload.rejectReason) ? payload.rejectReason : null,
    checklist:
      type === 'approved' && Array.isArray(payload.checklist)
        ? payload.checklist.filter(isChecklistItem)
        : null,
    scheduledOpenBefore: rescheduled ? text('before') : null,
    scheduledOpenAfter: rescheduled
      ? text('after')
      : openTiming === null
        ? null
        : text('scheduledOpenAt'),
    version:
      type === 'submitted' || approved
        ? recordedContentVersion(payload)
        : released
          ? versionOf(payload.version)
          : null,
    author: authorId === null ? null : actor(authorId, names.get(authorId) ?? null),
    sinceVersion: versioned
      ? versionOf(payload.sinceVersion)
      : released
        ? versionOf(payload.releasedVersion)
        : null,
    changedItems:
      (versioned || released) && Array.isArray(payload.changedItems)
        ? contentItemsInOrder(payload.changedItems.filter(isContentVersionItem))
        : null,
    editors: editorIds === null ? null : editorIds.map((id) => actor(id, names.get(id) ?? null)),
    warnings:
      validated && Array.isArray(payload.warnings) ? payload.warnings.filter(isWarningCheck) : null,
    warningReason: validated ? text('warningReason') : null,
    ...(validated && payload.resultUnconfirmed === true
      ? { resultUnconfirmed: true, resultUnconfirmedReason: text('resultUnconfirmedReason') }
      : {}),
    openTiming,
  };
}

/** The author and editors an approval's record names, whose nicknames it shows. */
function recordedAccountIds(type: string, payload: Record<string, unknown> | null): string[] {
  if (type !== 'approved' || payload === null) return [];
  const editors = Array.isArray(payload['editorIds']) ? (payload['editorIds'] as unknown[]) : [];
  return [payload['authorId'], ...editors].filter((id): id is string => typeof id === 'string');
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
  const names = await nicknamesOf(executor, [
    row.createdBy,
    ...log.flatMap((entry) => recordedAccountIds(entry.type, entry.payload)),
  ]);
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
    contentVersion: await readContentVersion(executor, row, automated ? createdBy : null),
    createdBy,
    editors,
    sameCondition,
    log: log.map((entry) => toLogEntry(entry, names)),
  };
}

/**
 * `GET /admin/market-reviews` (검수 대기, #78): the markets in REVIEW with their pending
 * `market_review` request, the oldest request first over `(requested_at, id)` ascending — the
 * order of `approval_requests_pending_requested_at_idx` (migration 0042) — with the request's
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
