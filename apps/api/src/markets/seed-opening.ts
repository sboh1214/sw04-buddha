import { missingOnboardingStepsOf, schema, seedScheduledEventSql, type Db } from '@buddha/db';
import {
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_UNFINISHED_STATUSES,
  categoryUnselectableReason,
  decodeKeyset,
  encodeKeyset,
  failedChecks,
  knownResultDates,
  missingOpenItems,
  seedOpeningCloseLeadOk,
  serializeCoinAmount,
  validateMarket,
  type AdminAccountActor,
  type AdminActionType,
  type AdminSeedOpeningBatch,
  type AdminSeedOpeningCandidate,
  type AdminSeedOpeningReview,
  type CursorQuery,
  type KnownResultDate,
  type MarketValidationCheckCode,
  type OpenItem,
  type OpenItemsInput,
  type SeedOpeningState,
} from '@buddha/shared';
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNull,
  max,
  min,
  ne,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { keysetPredicate } from '../common/keyset.js';
import { type Page } from '../wallet/wallet.service.js';
import { ruleItemsOf, timesOf, type MarketRow } from './market.service.js';
import { type MarketSources } from './market-sources.js';

/**
 * 시드 시장 일괄 개장 (ADR-0213) as the admin screen and the prepare read it: which seed 개장 예정
 * markets (ADR-0210, `seedScheduledEventSql`) the prepare would take and why not the others
 * (`SeedOpeningState`), the batches the prepare left — told by `bulkBatchId` in their
 * `market_review` requests' immutable payload — and a batch's pending reviews for the approving
 * admin. MarketAdminService's prepare asks the same questions of one market under its lock
 * (`hasPendingMarketRequest`, `seedOpeningApprovers`, `seedOpeningMissingItems`,
 * `seedOpeningValidation`), so what the screen counts is what the prepare refuses.
 *
 * The states are computed here in memory over the seed's markets — at most the ~550 the seed
 * inserts — from one read of each table they need, never one statement per market.
 */

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Reads that run either inside a transaction or on the pool. */
type Executor = Db | Tx;

const {
  adminActions,
  approvalRequests,
  categories,
  marketEvents,
  marketLiquidityVersions,
  marketMakerOpenAttempts,
  marketSources,
  marketTags,
  markets,
  profiles,
} = schema;

/** The records that make their admin an editor (`marketEditors` in market-review.ts). */
const MARKET_EDIT_ACTIONS: AdminActionType[] = ['market_update', 'market_reschedule'];

/** The batches the summary lists, the latest prepared first. */
export const SEED_OPENING_BATCHES_LIMIT = 20;

/** An approved market still SCHEDULED whose open job has not run since the approval. */
export const SEED_OPENING_WAIT_PENDING = 'pending';
/** An approved market still SCHEDULED whose scheduled open is ahead. */
export const SEED_OPENING_WAIT_NOT_DUE = 'not_due';

/** The batch a `market_review` request's payload names (ADR-0213 I-3); absent elsewhere. */
const batchOf = sql<string>`${approvalRequests.payload} ->> 'bulkBatchId'`;
/** The liquidity version a batch's `market_review` request pins (ADR-0213 I-3, `submitIn`). */
const pinnedLiquidityVersion = sql<number>`(${approvalRequests.payload} ->> 'liquidityVersion')::integer`;

const actor = (id: string, nickname: string | null): AdminAccountActor => ({ id, nickname });

/**
 * The markets filed under `categoryId` or one of its sub-categories (a category is a top level or
 * one of its sub-categories, and never moves, #17), or no narrowing when none is given.
 */
function underCategory(categoryId: number | undefined): SQL | undefined {
  if (categoryId === undefined) return undefined;
  return inArray(
    markets.categoryId,
    sql`(SELECT ${categories.id} FROM ${categories} WHERE ${categories.id} = ${categoryId} OR ${categories.parentId} = ${categoryId})`,
  );
}

/**
 * The batch's pending `market_review` request of the market, or null: what makes a rerun of the
 * same chunk `already_prepared` (read under the market lock by the prepare).
 */
export async function pendingBatchReview(
  executor: Executor,
  marketId: string,
  batchId: string,
): Promise<string | null> {
  const [row] = await executor
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        eq(approvalRequests.targetId, marketId),
        eq(approvalRequests.status, 'pending'),
        eq(batchOf, batchId),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * What a batch's prepare pinned on the market's pending `market_review` request (#404, ADR-0226
 * I-9): the liquidity version its payload names (`submitIn`; the open's allocation checks it), or
 * null for a request no batch opened — a submission one by one or a release. Read under the market
 * lock, as the market's writers read it.
 */
export async function pendingBatchPin(
  executor: Executor,
  marketId: string,
): Promise<{ liquidityVersion: number | null } | null> {
  const [row] = await executor
    .select({
      batchId: sql<string | null>`${batchOf}`,
      liquidityVersion: sql<number | null>`${pinnedLiquidityVersion}`,
    })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        eq(approvalRequests.targetId, marketId),
        eq(approvalRequests.status, 'pending'),
      ),
    )
    .limit(1);
  if (row === undefined || row.batchId === null) return null;
  return { liquidityVersion: row.liquidityVersion };
}

/**
 * Whether an approval request of any kind targets the market and waits (`touched`, ADR-0213 결정
 * 3): a `market_cancel` above all, which a prepare would otherwise leave to refuse later on a
 * market that left the SCHEDULED state it was asked on. News, links and conflict declarations are
 * no request and change nothing the review reads, so they do not count.
 */
export async function hasPendingMarketRequest(
  executor: Executor,
  marketId: string,
): Promise<boolean> {
  const [row] = await executor
    .select({ id: approvalRequests.id })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.targetType, 'market'),
        eq(approvalRequests.targetId, marketId),
        eq(approvalRequests.status, 'pending'),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * The admins who could approve a review now: the admin role, an account not closed (#140), and the
 * onboarding done (#58) — OnboardedGuard refuses the approval route to anyone else (ADR-0072). As
 * ApprovalService's `hasDecider` counts deciders, read through the caller's transaction under the
 * shared admin-roles lock it took first when the answer must hold until a write commits. A handful
 * of rows: the onboarding is read per admin.
 */
export async function seedOpeningApprovers(executor: Executor): Promise<string[]> {
  const admins = await executor
    .select({ id: profiles.userId })
    .from(profiles)
    .where(and(eq(profiles.role, 'admin'), isNull(profiles.closedAt)))
    .orderBy(asc(profiles.userId));
  const onboarded: string[] = [];
  for (const admin of admins) {
    if ((await missingOnboardingStepsOf(executor, admin.id)).length === 0) onboarded.push(admin.id);
  }
  return onboarded;
}

/** Whether one of `approvers` is none of `excluded` (the preparer, the creator, the editors). */
export function hasSeedOpeningApprover(
  approvers: readonly string[],
  excluded: readonly string[],
): boolean {
  return approvers.some((id) => !excluded.includes(id));
}

/** What `seedOpeningMissingItems` reads of a seed 개장 예정 market. */
export interface SeedOpeningMarketFacts {
  row: MarketRow;
  sources: MarketSources;
  tagCount: number;
  categorySelectable: boolean;
}

/**
 * The prepared market's content as the review submission will check it (`assertOpenItems` in
 * MarketAdminService): the row as stored with `scheduledOpenAt` for its scheduled open and a
 * liquidity version standing for the one the prepare records, at the lead-close gap and the 가격
 * 보호 폭 the submission would store — the market's own, else the release setting's (`gap`,
 * `ticks`).
 */
function seedOpeningOpenItemsInput(
  facts: SeedOpeningMarketFacts,
  scheduledOpenAt: Date,
  gap: number | null,
  ticks: number | null,
): OpenItemsInput {
  const { row } = facts;
  return {
    title: row.title,
    legacyOpenItems: row.legacyOpenItems,
    ...ruleItemsOf(row, facts.sources),
    ...timesOf(row),
    scheduledOpenAt: scheduledOpenAt.toISOString(),
    closeAt: row.closeAt.toISOString(),
    categorySelectable: facts.categorySelectable,
    tagCount: facts.tagCount,
    leadCloseGapMinutes: row.leadCloseGapMinutes ?? gap,
    priceProtectionTicks: row.priceProtectionTicks ?? ticks,
    liquidityVersion: 1,
    // A seed draft names none (#401): its approval names the approving admin (M15-D40).
    assignedAdminId: row.assignedAdminId,
  };
}

/**
 * The open-items check the review submission will make of the prepared market
 * (`seedOpeningOpenItemsInput`). So what is left is what the prepare cannot enter: a release
 * setting still 미정, a category hidden since, a rule item the seed left blank.
 */
export function seedOpeningMissingItems(
  facts: SeedOpeningMarketFacts,
  scheduledOpenAt: Date,
  gap: number | null,
  ticks: number | null,
): OpenItem[] {
  return missingOpenItems(seedOpeningOpenItemsInput(facts, scheduledOpenAt, gap, ticks));
}

/**
 * What the 자동 검증 (#402, ADR-0224) of the prepared market would hold against its bulk approval,
 * checked at `now` with `scheduledOpenAt` for its scheduled open: `knownResult`, the dates that
 * show its result known (`knownResultDates` — an error no reason passes, ADR-0224 I-3·I-15), and
 * `warnings`, the warning checks that fail (the bulk approval sends no 경고 무시 사유, I-7). Its
 * other errors are open items, which `seedOpeningMissingItems` names first (I-5).
 */
export function seedOpeningValidation(
  facts: SeedOpeningMarketFacts,
  scheduledOpenAt: Date,
  now: Date,
  gap: number | null,
  ticks: number | null,
): { knownResult: KnownResultDate[]; warnings: MarketValidationCheckCode[] } {
  const input = seedOpeningOpenItemsInput(facts, scheduledOpenAt, gap, ticks);
  return {
    knownResult: knownResultDates(input, now.getTime()),
    warnings: failedChecks(validateMarket(input, now.getTime()), 'warning').map(
      (check) => check.check,
    ),
  };
}

/** The first `SeedOpeningState` that holds (`SEED_OPENING_STATES` order). */
export function seedOpeningStateOf(input: {
  touched: boolean;
  hasApprover: boolean;
  closeAt: Date;
  now: Date;
  scheduledOpenAt: Date | null;
  missingItems: readonly OpenItem[];
  validation: ReturnType<typeof seedOpeningValidation>;
}): SeedOpeningState {
  if (input.touched) return 'touched';
  if (!input.hasApprover) return 'no_approver';
  if (!seedOpeningCloseLeadOk(input.closeAt, input.now, input.scheduledOpenAt)) return 'close_soon';
  if (input.missingItems.length > 0) return 'open_items_missing';
  if (input.validation.knownResult.length > 0) return 'known_result';
  if (input.validation.warnings.length > 0) return 'validation_warnings';
  return 'eligible';
}

/** A seed 개장 예정 market with its state, as the summary and the candidates read it. */
export interface SeedOpeningMarket extends AdminSeedOpeningCandidate {
  closeAtDate: Date;
}

/**
 * Every seed 개장 예정 market under the category (`underCategory`), the earliest close first, each
 * with its state for `viewerId` as the preparer: `touched`, then no approver but the viewer, the
 * creator and the editors (`approvers`, read by the caller), then the close within the margin of
 * `now` (the scheduled open the screen will enter is unknown here, so now stands for it), then the
 * open items at that scheduled open (`gap`, `ticks`), then the 자동 검증's date error and its
 * warnings there (`seedOpeningValidation`). A later scheduled open may still find a date at or
 * before it: the prepare checks again with the one it takes.
 */
export async function readSeedOpeningMarkets(
  executor: Executor,
  input: {
    viewerId: string;
    categoryId: number | undefined;
    now: Date;
    approvers: readonly string[];
    gap: number | null;
    ticks: number | null;
  },
): Promise<SeedOpeningMarket[]> {
  const parent = alias(categories, 'seed_opening_parent');
  const child = alias(categories, 'seed_opening_child');
  const activeChildren = executor
    .select({ n: count() })
    .from(child)
    .where(and(eq(child.parentId, categories.id), eq(child.isActive, true)));
  const rows = await executor
    .select({
      market: markets,
      categoryName: categories.nameKo,
      categoryActive: categories.isActive,
      parentActive: parent.isActive,
      activeChildCount: sql<number>`(${activeChildren})`.mapWith(Number),
      creatorNickname: profiles.nickname,
    })
    .from(markets)
    .innerJoin(
      marketEvents,
      and(eq(marketEvents.id, markets.statusEventId), eq(marketEvents.marketId, markets.id)),
    )
    .innerJoin(categories, eq(categories.id, markets.categoryId))
    .leftJoin(parent, eq(parent.id, categories.parentId))
    .leftJoin(profiles, eq(profiles.userId, markets.createdBy))
    .where(
      and(
        eq(markets.status, 'scheduled'),
        seedScheduledEventSql(marketEvents),
        underCategory(input.categoryId),
      ),
    )
    .orderBy(asc(markets.closeAt), asc(markets.id));
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.market.id);

  const tagCounts = new Map(
    (
      await executor
        .select({ marketId: marketTags.marketId, n: count() })
        .from(marketTags)
        .where(inArray(marketTags.marketId, ids))
        .groupBy(marketTags.marketId)
    ).map((row) => [row.marketId, row.n]),
  );
  const sources = new Map<string, MarketSources>();
  for (const row of await executor
    .select({
      marketId: marketSources.marketId,
      priority: marketSources.priority,
      name: marketSources.name,
      url: marketSources.url,
    })
    .from(marketSources)
    .where(inArray(marketSources.marketId, ids))
    .orderBy(asc(marketSources.marketId), asc(marketSources.priority))) {
    const held = sources.get(row.marketId) ?? { primarySource: null, fallbackSources: [] };
    const source = { name: row.name, url: row.url };
    if (row.priority === 0) held.primarySource = source;
    else held.fallbackSources.push(source);
    sources.set(row.marketId, held);
  }
  const editors = new Map<string, string[]>();
  for (const row of await executor
    .selectDistinct({ marketId: adminActions.targetId, adminId: adminActions.adminId })
    .from(adminActions)
    .where(
      and(
        eq(adminActions.targetType, 'market'),
        inArray(adminActions.targetId, ids),
        inArray(adminActions.type, MARKET_EDIT_ACTIONS),
      ),
    )) {
    if (row.marketId === null) continue;
    editors.set(row.marketId, [...(editors.get(row.marketId) ?? []), row.adminId]);
  }
  const touched = new Set(
    (
      await executor
        .selectDistinct({ marketId: approvalRequests.targetId })
        .from(approvalRequests)
        .where(
          and(
            eq(approvalRequests.targetType, 'market'),
            inArray(approvalRequests.targetId, ids),
            eq(approvalRequests.status, 'pending'),
          ),
        )
    ).map((row) => row.marketId),
  );

  return rows.map((row) => {
    const market = row.market;
    const facts: SeedOpeningMarketFacts = {
      row: market,
      sources: sources.get(market.id) ?? { primarySource: null, fallbackSources: [] },
      tagCount: tagCounts.get(market.id) ?? 0,
      categorySelectable:
        categoryUnselectableReason({
          isActive: row.categoryActive,
          parentActive: row.parentActive,
          activeChildCount: row.activeChildCount,
        }) === null,
    };
    const missingItems = seedOpeningMissingItems(facts, input.now, input.gap, input.ticks);
    const state = seedOpeningStateOf({
      touched: touched.has(market.id),
      hasApprover: hasSeedOpeningApprover(input.approvers, [
        input.viewerId,
        market.createdBy,
        ...(editors.get(market.id) ?? []),
      ]),
      closeAt: market.closeAt,
      now: input.now,
      scheduledOpenAt: null,
      missingItems,
      validation: seedOpeningValidation(facts, input.now, input.now, input.gap, input.ticks),
    });
    return {
      id: market.id,
      slug: market.slug,
      title: market.title,
      categoryName: row.categoryName,
      closeAt: market.closeAt.toISOString(),
      closeAtDate: market.closeAt,
      scheduledAnnouncementAt: market.scheduledAnnouncementAt?.toISOString() ?? null,
      createdBy: actor(market.createdBy, row.creatorNickname),
      state,
      missingItems: state === 'open_items_missing' ? missingItems : [],
    };
  });
}

/** One page of `markets` in `state`, keyset over `(closeAt, id)` ascending (`encodeKeyset`). */
export function pageSeedOpeningMarkets(
  all: readonly SeedOpeningMarket[],
  state: SeedOpeningState,
  query: CursorQuery,
): Page<AdminSeedOpeningCandidate> {
  const keyset = decodeKeyset(query.cursor, 'uuid');
  const after = keyset
    ? (market: SeedOpeningMarket) =>
        market.closeAtDate.getTime() > keyset.createdAt.getTime() ||
        (market.closeAtDate.getTime() === keyset.createdAt.getTime() && market.id > keyset.id)
    : () => true;
  const matching = all.filter((market) => market.state === state && after(market));
  const kept = matching.slice(0, query.limit);
  const last = kept.at(-1);
  return {
    items: kept.map(({ closeAtDate: _closeAtDate, ...candidate }) => candidate),
    nextCursor:
      matching.length > query.limit && last
        ? encodeKeyset({ createdAt: last.closeAtDate, id: last.id })
        : null,
  };
}

/**
 * The latest SEED_OPENING_BATCHES_LIMIT batches (ADR-0213 I-3), the latest prepared first: per
 * batch and preparer, the requests by status, the approved markets that opened since, and the
 * approved ones still SCHEDULED by the approval that put them there, by why (`not_due` while the
 * scheduled open is after `now`, else their last open attempt's reason when it was made since the
 * approval, else `pending`).
 */
export async function readSeedOpeningBatches(
  executor: Executor,
  now: Date,
): Promise<AdminSeedOpeningBatch[]> {
  const counted = (status: string) =>
    sql<number>`count(*) filter (where ${approvalRequests.status} = ${status})`.mapWith(Number);
  const rows = await executor
    .select({
      batchId: batchOf,
      requestedBy: approvalRequests.requestedBy,
      nickname: profiles.nickname,
      first: min(approvalRequests.requestedAt),
      last: max(approvalRequests.requestedAt),
      pending: counted('pending'),
      approved: counted('approved'),
      rejected: counted('rejected'),
      retracted: counted('retracted'),
      opened:
        sql<number>`count(*) filter (where ${approvalRequests.status} = 'approved' and ${markets.openAt} is not null)`.mapWith(
          Number,
        ),
    })
    .from(approvalRequests)
    // `target_id` is text: the market's id is cast, never the target (listMarketReviews).
    .innerJoin(markets, eq(sql`${markets.id}::text`, approvalRequests.targetId))
    .leftJoin(profiles, eq(profiles.userId, approvalRequests.requestedBy))
    .where(
      and(
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        sql`${batchOf} IS NOT NULL`,
      ),
    )
    .groupBy(batchOf, approvalRequests.requestedBy, profiles.nickname)
    .orderBy(desc(max(approvalRequests.requestedAt)), asc(batchOf))
    .limit(SEED_OPENING_BATCHES_LIMIT);
  if (rows.length === 0) return [];

  // Per approved market, then counted here: a CASE with bound values in both the select list and
  // the GROUP BY is two different expressions to Postgres (each value its own parameter).
  const approvedScheduled = await executor
    .select({
      batchId: batchOf,
      scheduledOpenAt: markets.scheduledOpenAt,
      decidedAt: approvalRequests.decidedAt,
      attemptAt: marketMakerOpenAttempts.lastAttemptAt,
      attemptReason: marketMakerOpenAttempts.reason,
    })
    .from(approvalRequests)
    .innerJoin(
      markets,
      and(eq(sql`${markets.id}::text`, approvalRequests.targetId), eq(markets.status, 'scheduled')),
    )
    // Still SCHEDULED by this very approval, not by a later review of the same market.
    .innerJoin(
      marketEvents,
      and(
        eq(marketEvents.id, markets.statusEventId),
        eq(sql`${marketEvents.payload} ->> 'approvalId'`, sql`${approvalRequests.id}::text`),
      ),
    )
    .leftJoin(marketMakerOpenAttempts, eq(marketMakerOpenAttempts.marketId, markets.id))
    .where(
      and(
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        eq(approvalRequests.status, 'approved'),
        inArray(
          batchOf,
          rows.map((row) => row.batchId),
        ),
      ),
    );
  const waiting = new Map<string, Map<string, number>>();
  for (const market of approvedScheduled) {
    const reason = waitReasonOf({ ...market, reference: now });
    const reasons = waiting.get(market.batchId) ?? new Map<string, number>();
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    waiting.set(market.batchId, reasons);
  }

  return rows.map((row) => ({
    batchId: row.batchId,
    preparedBy: actor(row.requestedBy, row.nickname),
    // min and max of a NOT NULL column over at least one row.
    firstPreparedAt: row.first!.toISOString(),
    lastPreparedAt: row.last!.toISOString(),
    pending: row.pending,
    approved: row.approved,
    rejected: row.rejected,
    retracted: row.retracted,
    opened: row.opened,
    waiting: [...(waiting.get(row.batchId) ?? new Map<string, number>()).entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([reason, n]) => ({ reason, count: n })),
  }));
}

/**
 * Who made the batch's `market_review` requests, other than `adminId`: a batch id is one admin's
 * (ADR-0213 결정 4), so a prepare naming another's is refused before anything is written.
 */
export async function otherBatchPreparer(
  executor: Executor,
  batchId: string,
  adminId: string,
): Promise<string | null> {
  const [row] = await executor
    .select({ requestedBy: approvalRequests.requestedBy })
    .from(approvalRequests)
    .where(
      and(
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        eq(batchOf, batchId),
        ne(approvalRequests.requestedBy, adminId),
      ),
    )
    .limit(1);
  return row?.requestedBy ?? null;
}

/**
 * A `market_review` request as the approve checks it against the batch and the market, with the
 * payload whose 내용 버전 the approval names (`recordedContentVersion`, #399).
 */
export interface SeedOpeningRequest {
  kind: string;
  targetType: string | null;
  targetId: string | null;
  status: string;
  batchId: string | null;
  payload: Record<string, unknown> | null;
}

/** The request `requestId` as the approve reads it, or null when there is none. */
export async function readSeedOpeningRequest(
  executor: Executor,
  requestId: string,
): Promise<SeedOpeningRequest | null> {
  const [row] = await executor
    .select({
      kind: approvalRequests.kind,
      targetType: approvalRequests.targetType,
      targetId: approvalRequests.targetId,
      status: approvalRequests.status,
      batchId: batchOf,
      payload: approvalRequests.payload,
    })
    .from(approvalRequests)
    .where(eq(approvalRequests.id, requestId))
    .limit(1);
  return row ?? null;
}

/**
 * Why an approved market is still SCHEDULED (ADR-0213 결정 5): `not_due` while its scheduled open is
 * after `reference` (the decision for the approval's answer, now for the summary); else the reason
 * of its open attempt made since the decision (the approval's own, `openScheduledMarket`'s skip, or
 * the open job's); else `pending` — the open job the approval registered has not run yet. A string,
 * as the attempts record it.
 */
function waitReasonOf(input: {
  scheduledOpenAt: Date | null;
  decidedAt: Date | null;
  attemptAt: Date | null;
  attemptReason: string | null;
  reference: Date | null;
}): string {
  const { scheduledOpenAt, decidedAt, attemptAt, attemptReason, reference } = input;
  if (reference !== null && scheduledOpenAt !== null && scheduledOpenAt > reference) {
    return SEED_OPENING_WAIT_NOT_DUE;
  }
  if (
    attemptReason !== null &&
    attemptAt !== null &&
    (decidedAt === null || attemptAt.getTime() >= decidedAt.getTime())
  ) {
    return attemptReason;
  }
  return SEED_OPENING_WAIT_PENDING;
}

/** `waitReasonOf` for one market the approval just left SCHEDULED, read after it committed. */
export async function seedOpeningWaitReason(
  executor: Executor,
  marketId: string,
  requestId: string,
  scheduledOpenAt: Date | null,
): Promise<string> {
  const [row] = await executor
    .select({
      decidedAt: approvalRequests.decidedAt,
      attemptAt: marketMakerOpenAttempts.lastAttemptAt,
      attemptReason: marketMakerOpenAttempts.reason,
    })
    .from(approvalRequests)
    .leftJoin(marketMakerOpenAttempts, eq(marketMakerOpenAttempts.marketId, marketId))
    .where(eq(approvalRequests.id, requestId))
    .limit(1);
  const decidedAt = row?.decidedAt ?? null;
  return waitReasonOf({
    scheduledOpenAt,
    decidedAt,
    attemptAt: row?.attemptAt ?? null,
    attemptReason: row?.attemptReason ?? null,
    reference: decidedAt,
  });
}

/** The submitter and the creator: two joins of `profiles`, so two names. */
const requesterProfile = alias(profiles, 'seed_opening_requester');
const creatorProfile = alias(profiles, 'seed_opening_creator');
const sameCondition = alias(markets, 'seed_opening_same_condition');

/**
 * `GET /admin/seed-opening/batches/:batchId/reviews`: the batch's pending reviews of markets in
 * REVIEW, the oldest submission first over `(requested_at, id)` ascending, as the 검수 대기 queue
 * pages (`listMarketReviews`), each with the liquidity version its request pins — the payload's
 * `liquidityVersion`, the one the approval's allocation checks; in REVIEW the market's current one,
 * as a market in REVIEW whose request a batch opened takes no new liquidity version (#404, ADR-0226
 * I-9: `pendingBatchPin`) — with the six values and the reason it was recorded with, and its 중복
 * count — the other unfinished markets with the same YES condition (trimmed) and event deadline,
 * none while either is blank (`sameConditionMarkets` in market-review.ts).
 */
export async function listSeedOpeningReviews(
  db: Db,
  batchId: string,
  query: CursorQuery,
): Promise<Page<AdminSeedOpeningReview>> {
  const { cursor, limit } = query;
  const keyset = decodeKeyset(cursor, 'uuid');
  const sameConditionCount = db
    .select({ n: count() })
    .from(sameCondition)
    .where(
      and(
        ne(sameCondition.id, markets.id),
        inArray(sameCondition.status, [...MARKET_REVIEW_UNFINISHED_STATUSES]),
        sql`btrim(${markets.yesCondition}) <> ''`,
        eq(sameCondition.yesCondition, sql`btrim(${markets.yesCondition})`),
        eq(sameCondition.eventDeadline, markets.eventDeadline),
      ),
    );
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
      closeAt: markets.closeAt,
      scheduledOpenAt: markets.scheduledOpenAt,
      scheduledAnnouncementAt: markets.scheduledAnnouncementAt,
      createdBy: markets.createdBy,
      creatorNickname: creatorProfile.nickname,
      liquidity: {
        version: marketLiquidityVersions.version,
        budgetCoin: marketLiquidityVersions.budgetCoin,
        maxLossCoin: marketLiquidityVersions.maxLossCoin,
        b: marketLiquidityVersions.b,
        levels: marketLiquidityVersions.levels,
        quantity: marketLiquidityVersions.quantity,
        safetyTicks: marketLiquidityVersions.safetyTicks,
        reason: marketLiquidityVersions.reason,
      },
      sameConditionCount: sql<number>`(${sameConditionCount})`.mapWith(Number),
    })
    .from(approvalRequests)
    .innerJoin(
      markets,
      and(eq(sql`${markets.id}::text`, approvalRequests.targetId), eq(markets.status, 'review')),
    )
    .innerJoin(categories, eq(categories.id, markets.categoryId))
    .leftJoin(requesterProfile, eq(requesterProfile.userId, approvalRequests.requestedBy))
    .leftJoin(creatorProfile, eq(creatorProfile.userId, markets.createdBy))
    .leftJoin(
      marketLiquidityVersions,
      and(
        eq(marketLiquidityVersions.marketId, markets.id),
        eq(marketLiquidityVersions.version, pinnedLiquidityVersion),
      ),
    )
    .where(
      and(
        eq(approvalRequests.status, 'pending'),
        eq(approvalRequests.kind, MARKET_REVIEW_APPROVAL_KIND),
        eq(approvalRequests.targetType, 'market'),
        eq(batchOf, batchId),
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
  return {
    items: kept.map((row) => ({
      marketId: row.marketId,
      requestId: row.requestId,
      slug: row.slug,
      title: row.title,
      categoryName: row.categoryName,
      closeAt: row.closeAt.toISOString(),
      scheduledOpenAt: row.scheduledOpenAt?.toISOString() ?? null,
      scheduledAnnouncementAt: row.scheduledAnnouncementAt?.toISOString() ?? null,
      createdBy: actor(row.createdBy, row.creatorNickname),
      requestedBy: actor(row.requestedBy, row.requesterNickname),
      requestedAt: row.requestedAt.toISOString(),
      liquidity:
        row.liquidity === null
          ? null
          : {
              ...row.liquidity,
              budgetCoin: serializeCoinAmount(row.liquidity.budgetCoin),
              maxLossCoin: serializeCoinAmount(row.liquidity.maxLossCoin),
            },
      sameConditionCount: row.sameConditionCount,
    })),
    nextCursor:
      hasMore && last ? encodeKeyset({ createdAt: last.requestedAt, id: last.requestId }) : null,
  };
}
