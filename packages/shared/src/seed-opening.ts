import * as z from 'zod';
import { adminAccountActorSchema } from './admin-accounts.js';
import { coinAmountSchema } from './api/coin-amount.js';
import { errorCodeSchema } from './api/errors.js';
import { cursorQuerySchema } from './api/pagination.js';
import { uuidSchema } from './api/uuid.js';
import { approvalReasonSchema } from './approvals.js';
import { INT4_MAX } from './constants.js';
import { expectedAccountIdSchema } from './expected-account.js';
import {
  liquidityPresetPinSchema,
  liquidityPresetRefSchema,
  marketLiquiditySettingsInputSchema,
  marketSupplyCapsSchema,
  marketTrialCapSchema,
} from './market-liquidity.js';
import { openItemSchema } from './market-open-items.js';
import {
  isCompleteReviewChecklist,
  marketReviewChecklistItemSchema,
  REVIEW_CHECKLIST_INCOMPLETE,
} from './market-review.js';
import { storableInstantSchema } from './market-rules.js';
import { marketValidationCheckSchema } from './market-validation.js';

/**
 * 시드 시장 일괄 개장 (ADR-0213; the owner's "Make feasible markets be opened", "Open them without
 * following #149", "Open as many as possible" and the answer "Bulk admin tool", 2026-12-08;
 * ADR-0227): the seed's markets opened through the ordinary review, many at once and still one
 * market at a time — the seed's drafts as it inserted them (ADR-0227, M15-D15: the seed inserts
 * drafts, `isSeedDraftMarket` — its status event the seed's insert, 내용 버전 1, no liquidity
 * version or record of a content edit (one before migration 0089 moved no version) and no
 * scheduled open an admin moved, so the content is still the seed's and the batch's scheduled open
 * overwrites no admin's) and the 개장 예정 markets a seed before ADR-0227 made where a database still
 * holds them (ADR-0210, `isSeedScheduledMarket` — SCHEDULED by the seed, never reviewed, no
 * liquidity):
 *
 * - 일괄 준비 (`POST /admin/seed-opening/prepare`): one admin, one reason, one scheduled open and one
 *   liquidity setting for a chunk of at most SEED_OPENING_CHUNK_MAX markets. Each market, in ONE
 *   transaction of its own, goes back to a draft (되돌리기, a 개장 예정 market's alone), takes the
 *   scheduled open (the PATCH's `market_update`), records liquidity version 1 (`market_update`)
 *   and is submitted for review (`market_submit`, its `market_review` request carrying the batch).
 *   All or nothing per market: a failure leaves it as it was, never a hidden half-prepared draft.
 *   A market that is not one to take is skipped and left as it is (`SeedOpeningSkipReason`).
 * - 일괄 승인 (`POST /admin/seed-opening/batches/:batchId/approve`): any admin, the preparer too
 *   (ADR-0219, M15-D40), the review checklist confirmed once for the chunk, one reason; each market
 *   through the unchanged single-market approval, which names the approving admin the 담당 관리자
 *   of a market storing none (#401, ADR-0222) and opens a market whose scheduled open has come.
 *   Every market keeps its own request, decision and 검수 기록. That approval refuses only on the
 *   status, the request (decided, retracted, not the pending one), the checklist, the open items,
 *   a passed close and the 자동 검증 (#402: an error, or a warning, as this route sends no 경고 무시
 *   사유, ADR-0224 I-7) — not the creator, the editors (the preparer is one) or the submitter.
 *
 * A seed draft goes through the existing open items alone (`legacyOpenItems`, M15-D40: the seed's
 * exemption from N07 §4.1's additions); one changed since the seed (a new 내용 버전, or a scheduled
 * open an admin moved) is no longer the tool's and goes through the single review. The tool's own
 * two-admin turn of ADR-0213 (`no_approver`, the preparer's disabled approve button) is gone
 * (ADR-0227; ADR-0219 I-5).
 */

/** The most markets one prepare or approve request takes (ADR-0213 I-1). */
export const SEED_OPENING_CHUNK_MAX = 25;

/**
 * The least trading a prepared market keeps (ADR-0213 I-2): its close at least 48 hours after the
 * later of now and its scheduled open. At least the seed's own one-day display rule, so the tool
 * never takes a market the worker is about to withdraw, and a day of trading remains even when the
 * approval comes a day after the prepare.
 */
export const SEED_OPENING_MIN_CLOSE_LEAD_MS = 48 * 60 * 60 * 1000;

/**
 * Where a seed market the tool takes (a seed draft, a seed 개장 예정 market) stands for it, the
 * first that holds in this order:
 * - `touched`: an approval request of any kind targets it and waits (a `market_cancel`, say);
 * - `no_approver`: never computed since ADR-0227 — it was the tool's own two-admin turn (no other
 *   active, onboarded admin but the preparer, the creator and the editors). The value stays in the
 *   contract, as ADR-0219 I-2 kept its refusals: removing it would narrow the contract;
 * - `close_soon`: its close is less than SEED_OPENING_MIN_CLOSE_LEAD_MS after the later of now and
 *   the scheduled open (`seedOpeningCloseLeadOk`);
 * - `open_items_missing`: the open-items check misses something other than the scheduled open and
 *   the liquidity the prepare enters (a release setting still 미정, a category hidden since);
 * - `known_result`: the 자동 검증's 날짜로 확인되는 결과 선공개 (#402, ADR-0224 — its 사건 기한 or
 *   발표 예정 시각 passed by now or at or before the scheduled open, `knownResultDates`), an error
 *   no reason passes, so no approval could take the prepared market;
 * - `validation_warnings`: the 자동 검증 warns on its content (`MARKET_VALIDATION_WARNING_CHECKS`),
 *   and the bulk approval takes no 경고 무시 사유 (ADR-0224 I-7) — left as it is for the single
 *   review (or a seed whose texts pass, ADR-0227), rather than taken off the public 개장 예정
 *   list or put in review for an approval this tool cannot make;
 * - `eligible`: none of these — the prepare takes it.
 */
export const SEED_OPENING_STATES = [
  'touched',
  'no_approver',
  'close_soon',
  'open_items_missing',
  'known_result',
  'validation_warnings',
  'eligible',
] as const;
export type SeedOpeningState = (typeof SEED_OPENING_STATES)[number];
export const seedOpeningStateSchema = z.enum(SEED_OPENING_STATES).meta({ id: 'SeedOpeningState' });

/** Whether `closeAt` leads the later of `now` and `scheduledOpenAt` by the minimum (I-2). */
export function seedOpeningCloseLeadOk(
  closeAt: Date,
  now: Date,
  scheduledOpenAt: Date | null,
): boolean {
  const from = Math.max(now.getTime(), scheduledOpenAt?.getTime() ?? -Infinity);
  return closeAt.getTime() - from >= SEED_OPENING_MIN_CLOSE_LEAD_MS;
}

/** How one market of a prepare chunk ended. */
export const SEED_OPENING_PREPARE_OUTCOMES = [
  'prepared',
  'already_prepared',
  'skipped',
  'failed',
] as const;
export type SeedOpeningPrepareOutcome = (typeof SEED_OPENING_PREPARE_OUTCOMES)[number];

/**
 * Why the prepare left a market as it was: `not_found`, `not_seed_scheduled` (neither a seed draft
 * whose content is still the seed's nor the seed's 개장 예정 — changed since, submitted, sent back,
 * cancelled, withdrawn or prepared by another batch; the name is ADR-0213's, kept for the
 * contract), or the state that keeps it out (`SEED_OPENING_STATES` but `eligible`; `no_approver`
 * never since ADR-0227).
 */
export const SEED_OPENING_SKIP_REASONS = [
  'not_found',
  'not_seed_scheduled',
  'touched',
  'no_approver',
  'close_soon',
  'open_items_missing',
  'known_result',
  'validation_warnings',
] as const;
export type SeedOpeningSkipReason = (typeof SEED_OPENING_SKIP_REASONS)[number];

/** How one market of an approve chunk ended. */
export const SEED_OPENING_APPROVE_OUTCOMES = [
  'opened',
  'scheduled',
  'already_approved',
  'refused',
] as const;
export type SeedOpeningApproveOutcome = (typeof SEED_OPENING_APPROVE_OUTCOMES)[number];

/**
 * The refusal of an approve item whose request is no `market_review` of this market made by this
 * batch (`error.reason`, VALIDATION_ERROR on `requestId`): a market submitted one by one, or by
 * another batch, is approved on its own screen.
 */
export const SEED_OPENING_NOT_IN_BATCH = 'not_in_batch';

/** The refusal of a batch id another admin's prepare used already (VALIDATION_ERROR, `batchId`). */
export const SEED_OPENING_OTHER_ADMIN_BATCH = 'other admin';

/**
 * The refusal (VALIDATION_ERROR) of a write to a market in REVIEW whose pending request a batch's
 * prepare opened (#404, ADR-0226 I-9): its request pins the liquidity version the prepare recorded
 * (`liquidityVersion`, which the open's allocation checks) and the bulk approval keeps the
 * scheduled open the prepare checked (`close_soon`), so a new liquidity version (on `status`) and
 * another scheduled open (on `scheduledOpenAt`) are refused: the market is changed after 되돌리기,
 * then prepared or submitted again. Its other items change as any market's in review does.
 */
export const SEED_OPENING_BATCH_REVIEW = 'seed batch review';

/**
 * A write's refusal for one market, as the single-market route would have answered it: the code,
 * and its first detail — the field (`details[0].path[0]`) and the message (`details[0].message`,
 * the reason a screen picks its copy by: APPROVAL_NOT_ALLOWED's `creator`, `editor`, …). An
 * OPEN_ITEMS_MISSING names every missing item as a detail of its own, so `missingItems` carries
 * them all in the refusal's order (the first is also `field`), and a screen names each as the
 * single review does; empty for any other code.
 */
export const seedOpeningErrorSchema = z
  .object({
    code: errorCodeSchema,
    field: z.string().nullable(),
    reason: z.string().nullable(),
    missingItems: z.array(openItemSchema),
  })
  .meta({ id: 'SeedOpeningError' });
export type SeedOpeningError = z.infer<typeof seedOpeningErrorSchema>;

// ---- queries --------------------------------------------------------------------------
const categoryIdQuerySchema = z.coerce.number().int().positive().max(INT4_MAX);

/**
 * `GET /admin/seed-opening` (no `.meta`: query DTO). `categoryId` narrows every count to the
 * markets filed under that category or one of its sub-categories — a wave, or an e2e's own.
 */
export const seedOpeningQuerySchema = z.object({ categoryId: categoryIdQuerySchema.optional() });
export type SeedOpeningQuery = z.infer<typeof seedOpeningQuerySchema>;

/**
 * `GET /admin/seed-opening/candidates` (no `.meta`: query DTO): the seed markets the tool takes in
 * one state, the earliest close first, under the category as above.
 */
export const seedOpeningCandidatesQuerySchema = cursorQuerySchema.extend({
  state: seedOpeningStateSchema,
  categoryId: categoryIdQuerySchema.optional(),
});
export type SeedOpeningCandidatesQuery = z.infer<typeof seedOpeningCandidatesQuerySchema>;

// ---- bodies ---------------------------------------------------------------------------
const uniqueIds = (ids: readonly string[]) => new Set(ids).size === ids.length;

/**
 * `POST /admin/seed-opening/prepare`: the batch (a uuid the screen makes once per run and sends
 * with every chunk, so a rerun finds its own markets `already_prepared`), at most
 * SEED_OPENING_CHUNK_MAX distinct markets, the scheduled open every one takes (a past one opens the
 * market at its approval), the liquidity version 1 every one records (#72's input, as
 * `setMarketLiquidityBodySchema` takes it), the reason of the liquidity and of a 개장 예정 market's
 * 되돌리기, and the admin on screen (ADR-0092).
 */
export const prepareSeedOpeningBodySchema = z
  .object({
    batchId: uuidSchema,
    marketIds: z
      .array(uuidSchema)
      .min(1)
      .max(SEED_OPENING_CHUNK_MAX)
      .refine(uniqueIds, 'must be unique'),
    scheduledOpenAt: storableInstantSchema,
    settings: marketLiquiditySettingsInputSchema,
    preset: liquidityPresetRefSchema.optional(),
    /**
     * The 'M15 운영 규칙' 표시 every version 1 of the chunk records (#410, ADR-0232; ADR-0215 I-13
     * 2): the admin's choice on screen, false when absent (today's rules).
     */
    m15Rules: z.boolean().optional(),
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .strict()
  .meta({ id: 'PrepareSeedOpeningBody' });
export type PrepareSeedOpeningBody = z.infer<typeof prepareSeedOpeningBodySchema>;

/**
 * `POST /admin/seed-opening/batches/:batchId/approve`: at most SEED_OPENING_CHUNK_MAX markets, each
 * with the pending request the approving admin loaded (`requestId`, as the single approval names
 * it), the review checklist confirmed once for them all (`isCompleteReviewChecklist`), the reason
 * every decision keeps, and the admin on screen.
 */
export const approveSeedOpeningBodySchema = z
  .object({
    items: z
      .array(z.object({ marketId: uuidSchema, requestId: uuidSchema }).strict())
      .min(1)
      .max(SEED_OPENING_CHUNK_MAX)
      .refine((items) => uniqueIds(items.map((item) => item.marketId)), 'must be unique'),
    checklist: z
      .array(marketReviewChecklistItemSchema)
      .refine(isCompleteReviewChecklist, REVIEW_CHECKLIST_INCOMPLETE),
    reason: approvalReasonSchema,
    expectedAccountId: expectedAccountIdSchema,
  })
  .strict()
  .meta({ id: 'ApproveSeedOpeningBody' });
export type ApproveSeedOpeningBody = z.infer<typeof approveSeedOpeningBodySchema>;

// ---- answers --------------------------------------------------------------------------
/**
 * One prepare batch, as its `market_review` requests say (ADR-0213 I-3): who prepared it, when its
 * first and last market were submitted, its requests by status, how many of the approved markets
 * opened, and the approved ones still SCHEDULED by why (`waiting`: `not_due` while the scheduled
 * open is ahead, else the last open attempt's reason, else `pending` — the open job has not run).
 */
export const adminSeedOpeningBatchSchema = z
  .object({
    batchId: z.uuid(),
    preparedBy: adminAccountActorSchema,
    firstPreparedAt: z.iso.datetime(),
    lastPreparedAt: z.iso.datetime(),
    pending: z.number().int().nonnegative(),
    approved: z.number().int().nonnegative(),
    rejected: z.number().int().nonnegative(),
    retracted: z.number().int().nonnegative(),
    opened: z.number().int().nonnegative(),
    waiting: z.array(z.object({ reason: z.string(), count: z.number().int().positive() }).strict()),
  })
  .meta({ id: 'AdminSeedOpeningBatch' });
export type AdminSeedOpeningBatch = z.infer<typeof adminSeedOpeningBatchSchema>;

/**
 * `GET /admin/seed-opening`: the seed markets the tool takes by state (the same for every admin
 * since ADR-0227; `noApprover` always 0), what the `open_items_missing` ones miss, who created the
 * eligible ones (a record: the creator may prepare and approve them, ADR-0219), and the latest
 * batches.
 */
export const adminSeedOpeningSchema = z
  .object({
    minCloseLeadHours: z.number().int().positive(),
    chunkMax: z.number().int().positive(),
    counts: z
      .object({
        eligible: z.number().int().nonnegative(),
        touched: z.number().int().nonnegative(),
        noApprover: z.number().int().nonnegative(),
        closeSoon: z.number().int().nonnegative(),
        openItemsMissing: z.number().int().nonnegative(),
        knownResult: z.number().int().nonnegative(),
        validationWarnings: z.number().int().nonnegative(),
      })
      .strict(),
    missingItems: z.array(
      z.object({ item: openItemSchema, count: z.number().int().positive() }).strict(),
    ),
    creators: z.array(
      z.object({ actor: adminAccountActorSchema, count: z.number().int().positive() }).strict(),
    ),
    batches: z.array(adminSeedOpeningBatchSchema),
  })
  .meta({ id: 'AdminSeedOpening' });
export type AdminSeedOpening = z.infer<typeof adminSeedOpeningSchema>;

/** One row of `GET /admin/seed-opening/candidates`: a seed market the tool takes and its state. */
export const adminSeedOpeningCandidateSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    title: z.string(),
    categoryName: z.string(),
    closeAt: z.iso.datetime(),
    scheduledAnnouncementAt: z.iso.datetime().nullable(),
    createdBy: adminAccountActorSchema,
    state: seedOpeningStateSchema,
    /** What the open-items check misses beyond the scheduled open and the liquidity; empty else. */
    missingItems: z.array(openItemSchema),
    /** Failed checks on a validation_warnings exclusion. Preview never requests a URL. */
    warnings: z.array(marketValidationCheckSchema).optional(),
  })
  .meta({ id: 'AdminSeedOpeningCandidate' });
export type AdminSeedOpeningCandidate = z.infer<typeof adminSeedOpeningCandidateSchema>;

/**
 * One market of a prepare chunk, in the order sent: `requestId` its batch's pending review
 * (`prepared`, `already_prepared`), `reason` why it was skipped, `missingItems` what it misses when
 * that is `open_items_missing`, `error` the refusal that rolled its transaction back (`failed`).
 */
export const seedOpeningPrepareResultSchema = z
  .object({
    marketId: z.uuid(),
    outcome: z.enum(SEED_OPENING_PREPARE_OUTCOMES),
    requestId: z.uuid().nullable(),
    reason: z.enum(SEED_OPENING_SKIP_REASONS).nullable(),
    missingItems: z.array(openItemSchema),
    /** A skipped prepare stores no run. Give the operator the failed checks, never the URLs. */
    warnings: z.array(marketValidationCheckSchema).optional(),
    error: seedOpeningErrorSchema.nullable(),
  })
  .meta({ id: 'SeedOpeningPrepareResult' });
export type SeedOpeningPrepareResult = z.infer<typeof seedOpeningPrepareResultSchema>;

export const seedOpeningPrepareAnswerSchema = z
  .object({ batchId: z.uuid(), results: z.array(seedOpeningPrepareResultSchema) })
  .meta({ id: 'SeedOpeningPrepareAnswer' });
export type SeedOpeningPrepareAnswer = z.infer<typeof seedOpeningPrepareAnswerSchema>;

/**
 * One pending review of a batch, the oldest submission first: what the approving admin reads for
 * the checklist — the times, the liquidity version the request pins (its six values and the
 * reason it was recorded with: the checklist's '봇 예산·유동성 설정' item until #402, a reading aid
 * since, ADR-0224), who created and who submitted it (a record: either may approve it, ADR-0219),
 * and how many other
 * unfinished markets have its YES condition and event deadline (the 중복 aid, as the single review
 * shows them).
 */
export const adminSeedOpeningReviewSchema = z
  .object({
    marketId: z.uuid(),
    requestId: z.uuid(),
    slug: z.string(),
    title: z.string(),
    categoryName: z.string(),
    closeAt: z.iso.datetime(),
    scheduledOpenAt: z.iso.datetime().nullable(),
    scheduledAnnouncementAt: z.iso.datetime().nullable(),
    createdBy: adminAccountActorSchema,
    requestedBy: adminAccountActorSchema,
    requestedAt: z.iso.datetime(),
    liquidity: z
      .object({
        version: z.number().int().positive(),
        preset: liquidityPresetPinSchema.optional(),
        budgetCoin: coinAmountSchema,
        maxLossCoin: coinAmountSchema,
        b: z.number(),
        levels: z.number().int(),
        quantity: z.number().int(),
        safetyTicks: z.number().int(),
        /** Its 'M15 운영 규칙' 표시 (#410, ADR-0232). */
        m15Rules: z.boolean(),
        /** Its 공급 상한 (#411, ADR-0235). */
        supplyCaps: marketSupplyCapsSchema,
        trialCap: marketTrialCapSchema,
        reason: z.string(),
      })
      .nullable(),
    sameConditionCount: z.number().int().nonnegative(),
  })
  .meta({ id: 'AdminSeedOpeningReview' });
export type AdminSeedOpeningReview = z.infer<typeof adminSeedOpeningReviewSchema>;

/**
 * One market of an approve chunk, in the order sent: `opened` (the approval opened it at once),
 * `scheduled` (approved, still SCHEDULED: `waitReason` says why — `not_due`, an open attempt's
 * reason such as `treasury_insufficient`, `market_count_limit`, `allocation_limit` or `loss_budget`,
 * or `pending` while the open job has not run; a string, as the open attempts record it), `already_approved`,
 * or `refused` with the refusal.
 */
export const seedOpeningApproveResultSchema = z
  .object({
    marketId: z.uuid(),
    outcome: z.enum(SEED_OPENING_APPROVE_OUTCOMES),
    waitReason: z.string().nullable(),
    /** Findings at refusal time. The last stored run may predate a broken link. */
    warnings: z.array(marketValidationCheckSchema).optional(),
    error: seedOpeningErrorSchema.nullable(),
  })
  .meta({ id: 'SeedOpeningApproveResult' });
export type SeedOpeningApproveResult = z.infer<typeof seedOpeningApproveResultSchema>;

export const seedOpeningApproveAnswerSchema = z
  .object({ batchId: z.uuid(), results: z.array(seedOpeningApproveResultSchema) })
  .meta({ id: 'SeedOpeningApproveAnswer' });
export type SeedOpeningApproveAnswer = z.infer<typeof seedOpeningApproveAnswerSchema>;
