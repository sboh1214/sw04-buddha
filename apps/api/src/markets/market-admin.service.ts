import { readMarketJudgingRecord } from './market-judging-record.js';
import { readPauseNotices } from './market-pause-notices.js';
import { readAdminMarketLiquidity } from './market-liquidity.js';
import {
  SOURCE_PROBE,
  probeSources,
  probeMarket,
  reviewFindings,
  type SourceProbe,
  type UrlResults,
} from './review-evidence.js';
import { marketCreationTimestamp } from '@buddha/db';
import { assertMarketConflictAdmin } from './market-conflicts.js';
import {
  assertAssignableAdmin,
  readAssignedAdmin,
  readAssignedAdmins,
} from './market-assigned-admin.js';
import { readOpenReadiness, readOpenReadinessOf } from './market-open-readiness.js';
import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  DAY_AGO,
  changeDraftGeneration,
  draftForMarket,
  reviewGeneratedQuestion,
  inactiveDraft,
  lockAdminRoles,
  MarketLiquidityError,
  LiquidityPresetError,
  MarketTransitionError,
  isSeedDraftMarket,
  isSeedScheduledMarket,
  marketPriceAt,
  openScheduledMarket,
  readKnownResultHold,
  readGeneratedDraft,
  resolveDraftTags,
  readJudgementDelays,
  readMarketMakerConfig,
  requestSemanticReview,
  setMarketLiquidity,
  ruleContentOf,
  schema,
  transitionMarket,
  type Db,
  type MarketRowWrite,
  type MarketTransition,
  type OpenSource,
} from '@buddha/db';
import {
  ASSIGNED_ADMIN_CHANGE_WITH_REASON,
  ASSIGNED_ADMIN_UNCHANGED,
  KNOWN_RESULT_HOLD_ACTIVE,
  KNOWN_RESULT_HOLD_CHANGED,
  KNOWN_RESULT_HOLD_NOT_ACTIVE,
  KNOWN_RESULT_HOLD_RELEASE_STATUSES,
  KNOWN_RESULT_HOLD_SET_STATUSES,
  isBeforeOpen,
  categoryUnselectableReason,
  CONTENT_VERSION_ITEMS,
  changedContentItems,
  changedRuleVersionItems,
  decodeKeyset,
  DISPUTE_WINDOW_SETTING,
  encodeKeyset,
  LEAD_CLOSE_GAP_SETTING,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_CHECKLIST,
  MARKET_REVIEW_RELEASE_REASON,
  MARKET_REVIEW_REQUEST_REASON,
  OPEN_AFTER_KNOWN_RESULT,
  OPEN_TIMING_REQUIRED,
  RELEASE_REASON_REQUIRED,
  REVIEW_CHANGE_REASON_REQUIRED,
  SEED_OPENING_BATCH_REVIEW,
  SCHEDULED_OPEN_CHANGE_WITH_REASON,
  SCHEDULED_OPEN_MOVED,
  SCHEDULED_OPEN_NOT_AHEAD,
  SEMANTIC_WARNINGS,
  WARNING_REASON_REQUIRED,
  failedChecks,
  knownResultDates,
  MARKET_TAGS_MIN,
  PRICE_PROTECTION_TICKS_SETTING,
  REVIEW_VERSION_NOT_LATEST,
  SEMANTIC_REVIEW_PENDING,
  marketSlugSchema,
  missingOpenItems,
  rulesEditedPayload,
  validateMarket,
  validationResult,
  sameTimeItem,
  seedOpeningCloseLeadOk,
  serializeCoinAmount,
  supplyCapsOf,
  SETTLEMENT_STEPS,
  slugify,
  SUPPLEMENT_ONLY_WHILE_OPEN,
  tagKey,
  timeRelationMessage,
  timeRuleViolations,
  type AdminMarket,
  type AdminMarketListQuery,
  type AdminMarketSummary,
  type MarketKnownResultHoldReleasedPayload,
  type MarketKnownResultHoldSetPayload,
  type ReleaseKnownResultHoldBody,
  type SetKnownResultHoldBody,
  type AdminMarketReviewItem,
  type AdminSettlementStep,
  type ApproveMarketReviewBody,
  type CategoryUnselectableReason,
  type ChangeMarketAssignedAdminBody,
  type ChangePriceProtectionBody,
  type MarketAssignedAdminChangePayload,
  type ContentVersionItem,
  type ContentVersionRecord,
  type CreateMarketBody,
  type DraftGenerationBody,
  type CursorQuery,
  type MarketApprovalReleasedPayload,
  type MarketApprovedPayload,
  type MarketLiquiditySettingsInput,
  type MarketRejectedPayload,
  type MarketRevertedPayload,
  type MarketRuleItems,
  type renderSeriesDraft,
  type MarketStatus,
  type MarketSubmittedPayload,
  type MarketTimeItems,
  type MarketValidationCheck,
  type MarketValidationExtras,
  type MarketValidationOccasion,
  type MarketValidationRun,
  type SemanticReview,
  type MarketValidationWarningCheck,
  type OpenItem,
  type OpenItemsInput,
  type RejectMarketReviewBody,
  type RescheduleMarketOpenBody,
  type SetMarketLiquidityBody,
  type RevertMarketBody,
  type RuleVersionItem,
  type SeedOpeningSkipReason,
  type RulesEditedValues,
  type TimeRuleViolation,
  type UpdateMarketBody,
  type WithoutExpectedAccount,
  type ReleaseSettingsRegistry,
  type LiquidityPresetRef,
} from '@buddha/shared';
import { and, count, desc, eq, ilike, inArray, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  ApprovalService,
  approvalNotAllowed,
  type ApprovalRequest,
} from '../approvals/approval.service.js';
import {
  readCategorySelectability,
  type CategorySelectability,
} from '../categories/category-selectability.js';
import { AppError } from '../common/errors/app-error.js';
import { keysetPredicate } from '../common/keyset.js';
import { PG_UNIQUE_VIOLATION, isPgError } from '../common/errors/pg-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { RELEASE_SETTINGS_REGISTRY } from '../release-settings/release-settings.registry.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';
import { type Page } from '../wallet/wallet.service.js';
import {
  assertFallbackCondition,
  assertFutureCloseAt,
  assertTimeOrder,
  fieldError,
  lockedMarketRow,
  ruleItemColumns,
  sentTimeFields,
  timeColumns,
  withContent,
  withRuleItems,
  withTimes,
  wrongStatus,
} from './market-item-rules.js';
import { lockMarket } from './market-lock.js';
import {
  approvedContentChanges,
  approvedReviewRequestId,
  listMarketReviews,
  pendingReviewRequests,
  readMarketReview,
  reviewRequestStatus,
  type ReviewRequest,
} from './market-review.js';
import {
  hasPendingMarketRequest,
  pendingBatchPin,
  pendingBatchReview,
  seedOpeningMissingItems,
  seedOpeningValidation,
  type SeedOpeningMarketFacts,
} from './seed-opening.js';
import {
  readMarketSources,
  replaceMarketSources,
  sameSources,
  type MarketSources,
} from './market-sources.js';
import { readAdminMarketDisputes } from './market-dispute.js';
import { toAdminJudgementDelays } from './market-judgement-delay.js';
import { readMarketCancel } from './market-cancel.js';
import { readMarketJudgement } from './market-judgement.js';
import { readAdminMarketJudgementIncident } from './market-judgement-incident.js';
import { readMarketPause } from './market-pause.js';
import { publicMarketSeries, publicRepresentativeTheme } from './market-theme.js';
import { presetRefusal } from './liquidity-preset-error.js';
import { readAdminRuleVersions, readMarketSupplement } from './market-supplement.js';
import {
  likePattern,
  marketTagNames,
  marketWithCategory,
  ruleItemsOf,
  timesOf,
  toMarket,
  usesCurrentDisputeWindow,
  toMarketSummary,
  type MarketRow,
} from './market.service.js';

/** The handle `db.transaction` hands its callback; @buddha/db exports no alias for it. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Reads that run either inside a transaction or on the pool. */
type Executor = Db | Tx;

type MarketEventRow = typeof schema.marketEvents.$inferSelect;
/**
 * The seed opening's batch (ADR-0213 I-3), which its prepare's writes record: the `market_revert`,
 * both `market_update` and the `market_submit` records carry it, and so does the `market_review`
 * request's immutable payload, which is how the batch's approval tells its requests.
 */
interface SeedOpeningMark {
  bulkBatchId: string;
}

/** What a record's payload adds for `mark`: nothing for an admin's own single write. */
function markOf(mark: SeedOpeningMark | undefined): { bulkBatchId?: string } {
  return mark ? { bulkBatchId: mark.bulkBatchId } : {};
}

/**
 * An approval an edit released (#404, ADR-0226; `releaseApproval`): the instant the edit's writes
 * take, the request it opened and the one it released, and the instants the released approval's
 * jobs were registered under, which the caller cancels after COMMIT.
 */
interface ReleasedApproval {
  at: Date;
  approvalId: string;
  releasedApprovalId: string;
  registered: { scheduledOpenAt: Date | null; closeAt: Date };
}

/** What the edit's `market_update` record adds of the approval it released: nothing for none. */
function releaseOf(released: ReleasedApproval | null): {
  approvalReleased?: { approvalId: string; releasedApprovalId: string };
} {
  return released
    ? {
        approvalReleased: {
          approvalId: released.approvalId,
          releasedApprovalId: released.releasedApprovalId,
        },
      }
    : {};
}

/**
 * The refusal of a write a seed 개장 예정 market (ADR-0210) takes only as a draft — the reschedule
 * (#21) and, since #404, an edit or a liquidity version: nothing reviewed it, so it has no approval
 * to release. It opens after 되돌리기, its settings as a draft and a new review.
 */
function seedScheduledRefused(): AppError {
  return fieldError(
    'status',
    'A seed-scheduled market opens only after a revert and a new review',
    'seed scheduled',
  );
}

/**
 * The scheduled open an approval leaves (#404, ADR-0226; M15-D11): the decision instant `now` for
 * 즉시, the body's instant for 예약 — refused on `scheduledOpenAt` unless it is after `now`
 * (SCHEDULED_OPEN_NOT_AHEAD), before the close in whole minutes (`assertTimeOrder`) and before
 * the 사건 기한 and the announcement, neither passed (OPEN_AFTER_KNOWN_RESULT, as the reschedule
 * checks them, ADR-0224) — and the stored one with no open timing. Called after the decision, at
 * its instant: a refusal rolls the decision back with the rest.
 */
function approvedOpen(
  body: Pick<ApproveMarketReviewBody, 'openTiming' | 'scheduledOpenAt'>,
  current: MarketRow,
  now: Date,
): Date | null {
  if (body.openTiming === undefined) return current.scheduledOpenAt;
  if (body.openTiming === 'immediate') return now;
  const chosen = new Date(body.scheduledOpenAt ?? Number.NaN);
  if (!(chosen.getTime() > now.getTime())) {
    throw fieldError(
      'scheduledOpenAt',
      'The scheduled open must be after the approval',
      SCHEDULED_OPEN_NOT_AHEAD,
    );
  }
  const times: MarketTimeItems = {
    ...timesOf(current),
    closeAt: current.closeAt.toISOString(),
    scheduledOpenAt: chosen.toISOString(),
  };
  const eventDeadline = current.eventDeadline?.toISOString() ?? null;
  assertTimeOrder({ ...times, eventDeadline }, new Set(['scheduledOpenAt']));
  const known = knownResultDates(
    {
      eventDeadline,
      scheduledAnnouncementAt: times.scheduledAnnouncementAt,
      scheduledOpenAt: times.scheduledOpenAt,
    },
    now.getTime(),
  );
  if (known.length > 0) {
    throw fieldError(
      'scheduledOpenAt',
      `The dates show the result known by the open: ${known.join(', ')}`,
      OPEN_AFTER_KNOWN_RESULT,
    );
  }
  return chosen;
}

/** The statuses whose edit may move the status (#404): they take the market lock first. */
const PRE_OPEN_STATUSES: ReadonlySet<MarketStatus> = new Set(['draft', 'review', 'scheduled']);

/** What the seed opening's prepare enters into every market of its chunk (ADR-0213 결정 3). */
export interface SeedMarketPrepareInput {
  batchId: string;
  /** An ISO instant (`storableInstantSchema`); one already past opens the market at its approval. */
  scheduledOpenAt: string;
  settings: MarketLiquiditySettingsInput;
  preset?: LiquidityPresetRef;
  /** The version's 'M15 운영 규칙' 표시, the admin's choice for the chunk (#410, ADR-0232). */
  m15Rules: boolean;
  /** The liquidity version's reason, and the 되돌리기's of a seed 개장 예정 market (ADR-0227). */
  reason: string;
}

/**
 * How `prepareSeedMarket` left one market: submitted by this batch now (`prepared`) or before
 * (`already_prepared`) with its pending request, or left as it was, and why (`skipped`).
 */
export type SeedMarketPreparation =
  | { outcome: 'prepared' | 'already_prepared'; requestId: string }
  | {
      outcome: 'skipped';
      reason: SeedOpeningSkipReason;
      missingItems: OpenItem[];
      warnings?: MarketValidationCheck[];
    };

type SettlementStepRow = typeof schema.marketSettlementSteps.$inferSelect;

/** UNIQUE (slug) on markets (migration 0000). */
export const MARKET_SLUG_UNIQUE = 'markets_slug_unique';

/** Events the admin detail shows, newest first. */
const ADMIN_EVENTS_LIMIT = 100;

/**
 * What `market:status` carries of a market (`publishStatus`): an admin write's answer, or a row a
 * member's 판정 이의 write left (`publishedStatusOf`, #175).
 */
export type PublishedStatus = Pick<
  AdminMarket,
  'id' | 'status' | 'resolvedResult' | 'statusEventId' | 'updatedAt'
>;

/** `PublishedStatus` of a market row, as `toMarketSummary` and `toAdminMarket` spell them. */
export function publishedStatusOf(row: MarketRow): PublishedStatus {
  return {
    id: row.id,
    status: row.status,
    resolvedResult: row.resolvedResult,
    statusEventId: row.statusEventId === null ? null : String(row.statusEventId),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Lower-case alphanumerics: the slug alphabet without '-', so a suffix never ends a slug in '-'.
 * (The slug's random suffix, not a market's 태그 — #17's tags are `linkTags` below.)
 */
const SLUG_SUFFIX_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const SLUG_SUFFIX_LENGTH = 4;

function slugSuffix(): string {
  const bytes = randomBytes(SLUG_SUFFIX_LENGTH);
  let suffix = '';
  for (const byte of bytes) suffix += SLUG_SUFFIX_ALPHABET[byte % SLUG_SUFFIX_ALPHABET.length];
  return suffix;
}

/**
 * `<slugify(title)>-<suffix>`, or `market-<suffix>` when nothing of the title survives (design
 * 3.4). Regenerated until `marketSlugSchema` accepts it — the suffix makes a uuid shape
 * impossible in practice, but the schema is the contract, not the alphabet.
 */
export function generateSlug(title: string): string {
  const stem = slugify(title) || 'market';
  for (;;) {
    const candidate = `${stem}-${slugSuffix()}`;
    if (marketSlugSchema.safeParse(candidate).success) return candidate;
  }
}

/** The rule items a create sends none of start as these: blank, null or none (#23). */
const BLANK_RULE_ITEMS: MarketRuleItems = {
  description: null,
  backgroundLinks: [],
  yesExplanation: '',
  noExplanation: '',
  yesCondition: '',
  noCondition: '',
  eventDeadline: null,
  primarySource: null,
  fallbackSources: [],
  fallbackCondition: '',
  judgementAsOf: '',
  longDelayDays: null,
  delayHandling: '',
};

/**
 * An edit of an open or paused market (`status`, #114) that changes a version item (#80,
 * ADR-0101; ADR-0093 decision 2 #172 item 14): after the open they change by an approved
 * supplement alone — and on a market opened before rule versions (`ruleVersion` null, D4), which
 * takes no supplement, not at all until the close, which the message says instead. One issue per
 * item, in RULE_VERSION_ITEMS order, SUPPLEMENT_ONLY_WHILE_OPEN either way (the detail a client
 * maps).
 */
function supplementOnlyWhileOpen(
  items: readonly RuleVersionItem[],
  ruleVersion: number | null,
  status: MarketStatus,
): AppError {
  const named = items.join(', ');
  return new AppError('VALIDATION_ERROR', {
    message:
      ruleVersion === null
        ? `${named} cannot change until the close: the market opened before rule versions`
        : `${named} change by a supplement alone while the market is ${status}`,
    details: items.map((item) => ({ path: [item], message: SUPPLEMENT_ONLY_WHILE_OPEN })),
  });
}

/**
 * What `rules_edited` compares (RULES_EDITED_ITEMS, #23, #22): the rule items and the two time
 * items that are 판정 항목 — the announcement time and the judgement time zone.
 */
function rulesEditedValues(
  items: MarketRuleItems,
  times: Pick<MarketTimeItems, 'scheduledAnnouncementAt' | 'judgementTimeZone'>,
): RulesEditedValues {
  return {
    ...items,
    scheduledAnnouncementAt: times.scheduledAnnouncementAt,
    judgementTimeZone: times.judgementTimeZone,
  };
}

/** The top-level message of a category refusal, per reason; the detail is the reason itself. */
const CATEGORY_REFUSAL_MESSAGES: Readonly<Record<CategoryUnselectableReason, string>> = {
  inactive: 'This category is disabled',
  parent_inactive: 'This category is under a disabled category',
  subcategories: 'This category has sub-categories: file the market under one of them',
};

/**
 * The open-items check refused the review submission or the approval (#17, #78): one issue per
 * missing item in OPEN_ITEMS order, its path the item — `category`'s message is why it cannot hold
 * a new market (`categoryUnselectableReason`); `timeOrder`'s the order rules the times break and
 * `leadClose`'s 'leadClose', or 'gap undecided' while the release setting is
 * (`timeRelationMessage`, #22, from the check's own `violations`); the others' 'required'.
 */
function openItemsMissing(
  missing: OpenItem[],
  category: CategorySelectability,
  violations: readonly TimeRuleViolation[],
): AppError {
  return new AppError('OPEN_ITEMS_MISSING', {
    message: `The market misses what it needs to open: ${missing.join(', ')}`,
    details: missing.map((item) => ({
      path: [item],
      message:
        item === 'category'
          ? category.found
            ? (category.reason ?? 'required')
            : 'not found'
          : item === 'timeOrder' || item === 'leadClose'
            ? timeRelationMessage(item, violations)
            : 'required',
    })),
  });
}

/**
 * The open-items check of `row` as it is stored (#17, #23, #22): the title and every rule item, the
 * scheduled open and judgement, the judgement time zone, the times in order, the lead close at
 * `gapMinutes`, a category a new market may be filed under (`category`, read FOR SHARE by the
 * caller), 1..5 tags and a 가격 보호 폭 (`priceProtectionTicks`, #119: the market's or the one the
 * submission copies). OPEN_ITEMS_MISSING naming every missing item (`openItemsMissing`). The
 * gate of the review submission and the approval (#78, ADR-0099); the open itself does not check it
 * again — the approval was the last gate (#21, ADR-0100; `openScheduledMarket`). #400's items and
 * #401's 근거 링크 and 담당 관리자 are asked of a draft the admin's form made, not of one
 * `legacy_open_items` holds to the older list (M15-D40, ADR-0221, ADR-0222).
 */
function assertOpenItems(
  row: MarketRow,
  tags: readonly string[],
  sources: MarketSources,
  category: CategorySelectability,
  gapMinutes: number | null,
  priceProtectionTicks: number | null,
): OpenItemsInput {
  const input = openItemsInputOf(
    row,
    tags,
    sources,
    category.found && category.reason === null,
    gapMinutes,
    priceProtectionTicks,
  );
  const missing = missingOpenItems(input);
  if (missing.length > 0) {
    throw openItemsMissing(missing, category, timeRuleViolations(input, gapMinutes));
  }
  return input;
}

/**
 * What the open-items check and the 자동 검증 (#402) read of `row` as it is stored: the title and
 * every rule item, the times and the close, whether its category may hold a new market, its tag
 * count, the gap and the 가격 보호 폭 it is held to, its liquidity version and 담당 관리자, and
 * `legacy_open_items` (M15-D40).
 */
function openItemsInputOf(
  row: MarketRow,
  tags: readonly string[],
  sources: MarketSources,
  categorySelectable: boolean,
  gapMinutes: number | null,
  priceProtectionTicks: number | null,
): OpenItemsInput {
  return {
    title: row.title,
    legacyOpenItems: row.legacyOpenItems,
    ...ruleItemsOf(row, sources),
    ...timesOf(row),
    closeAt: row.closeAt.toISOString(),
    categorySelectable,
    tagCount: tags.length,
    leadCloseGapMinutes: gapMinutes,
    priceProtectionTicks,
    liquidityVersion: row.currentLiquidityVersion,
    assignedAdminId: row.assignedAdminId,
  };
}

/**
 * The 자동 검증 of the approved version found an error (#402, ADR-0224; M15-D9): one issue per failed
 * error check in MARKET_VALIDATION_CHECKS order, its path the check and its message what the check
 * named, joined by ', ' (`MarketValidationCheck.details`).
 */
function validationFailed(checks: readonly MarketValidationCheck[]): AppError {
  const errors = failedChecks(checks, 'error');
  return new AppError('MARKET_VALIDATION_FAILED', {
    message: `The automatic validation found errors: ${errors.map((c) => c.check).join(', ')}`,
    details: errors.map((check) => ({ path: [check.check], message: check.details.join(', ') })),
  });
}

// A new report can arrive without a version bump. Require its exact details
// even if the admin already supplied a reason for an earlier warning.
const liveFindings = new Set<MarketValidationCheck['check']>([
  'sourceUnreachable',
  'evidenceTimeMissing',
  'similarMarkets',
  ...SEMANTIC_WARNINGS,
]);

/**
 * A bulk reviewer may have no submission run. Keep every failed check as structured data
 * for that caller. The individual HTTP response keeps its field error and live findings,
 * since its dialog reads the text checks from the reviewed version.
 */
export class ApprovalWarningRefusal extends AppError {
  constructor(
    readonly warnings: MarketValidationCheck[],
    missing: string[] = ['warningReason'],
  ) {
    super('VALIDATION_ERROR', {
      message: `The version has warnings: ${warnings.map((c) => c.check).join(', ')}`,
      details: [
        ...missing.map((field) => ({
          path: [field],
          message: field === 'warningReason' ? WARNING_REASON_REQUIRED : 'required',
        })),
        ...warnings
          .filter(({ check }) => liveFindings.has(check) || check === 'scheduleConflict')
          .map(({ check, details }) => ({
            path: ['validation', check],
            message: details.join(', '),
          })),
      ],
    });
  }
}

/**
 * `AdminMarket.review.validation` (#402, ADR-0224): the run of the current 내용 버전 of a draft or a
 * market in REVIEW at `ranAt` — a read's own instant on the server's clock, or the instant of the
 * draft write that answers it — what the approval runs again at its decision instant; null in any
 * other status (an approved market is not validated again). A read stores nothing; a draft write
 * that made a new version stores this run (`recordDraftRun`).
 */
async function currentValidation(
  executor: Executor,
  row: MarketRow,
  input: OpenItemsInput,
  ranAt: Date,
  sources: MarketSources,
  probed?: UrlResults,
): Promise<{ validation: MarketValidationRun | null; semanticReview?: SemanticReview }> {
  if (row.status !== 'draft' && row.status !== 'review') return { validation: null };
  const { extra, semanticReview } = await reviewFindings(executor, row, sources, probed);
  // Legacy rows have no recorded probe. Do not present an unchecked link as reachable.
  const checks = validateMarket(input, ranAt.getTime(), extra).filter(
    (check) => check.check !== 'sourceUnreachable' || extra.sourceUnreachable !== undefined,
  );
  return {
    ...(semanticReview && { semanticReview }),
    validation: {
      version: row.contentVersion,
      ranAt: ranAt.toISOString(),
      result: validationResult(checks),
      checks,
    },
  };
}

/**
 * Stores a validation run of `row`'s current 내용 버전 (`market_validation_runs`, #402, ADR-0224):
 * its checks, their result and, on an approval with warnings, the 경고 무시 사유. Answers its id.
 */
async function recordValidationRun(
  tx: Tx,
  row: MarketRow,
  run: {
    occasion: MarketValidationOccasion;
    checks: MarketValidationCheck[];
    warningReason: string | null;
    resultUnconfirmedReason?: string | null;
    by: string;
    at: Date;
  },
): Promise<string> {
  const [stored] = await tx
    .insert(schema.marketValidationRuns)
    .values({
      marketId: row.id,
      contentVersion: row.contentVersion,
      occasion: run.occasion,
      result: validationResult(run.checks),
      checks: run.checks,
      warningReason: run.warningReason,
      resultUnconfirmedReason: run.resultUnconfirmedReason ?? null,
      ranBy: run.by,
      ranAt: run.at,
    })
    .returning({ id: schema.marketValidationRuns.id });
  return stored!.id;
}

/**
 * Stores the 자동 검증 run of the 내용 버전 a draft write just made (#402 '초안 버전마다 검증 실행을
 * 기록', ADR-0224; occasion 'draft'): `market` is the detail the write answers, read at `at` — the
 * write's database instant — so its `review.validation` is that version's run at it. A record: a
 * draft is saved whatever its run finds, and the approval runs the checks again. Since #404
 * (ADR-0226) an edit of a market in REVIEW — one an edit released from SCHEDULED too — makes a
 * version the same way, and its run is stored as a draft's ('draft': the version an edit wrote,
 * whatever the status; the occasion's CHECK is unchanged).
 */
async function recordDraftRun(
  tx: Tx,
  adminId: string,
  market: AdminMarket,
  at: Date,
): Promise<void> {
  const run = market.review.validation;
  if ((market.status !== 'draft' && market.status !== 'review') || run === null) return;
  await tx.insert(schema.marketValidationRuns).values({
    marketId: market.id,
    contentVersion: run.version,
    occasion: 'draft',
    result: run.result,
    checks: run.checks,
    warningReason: null,
    ranBy: adminId,
    ranAt: at,
  });
}

function generationChanged(): AppError {
  return fieldError(
    'version',
    'The generated draft changed since review',
    REVIEW_VERSION_NOT_LATEST,
  );
}

// #448. The author account cannot act as a theme operator. Apply the
// template's membership at the first human submission, under the market
// lock. Never restore a membership that an operator deliberately removed.
async function linkSeriesOnSubmission(tx: Tx, marketId: string, adminId: string) {
  const {
    seriesScheduleResults,
    seriesOccurrences,
    series,
    themeMarkets,
    marketEvents,
    adminActions,
  } = schema;
  const [automatic] = await tx
    .select({ themeId: series.themeId })
    .from(seriesScheduleResults)
    .innerJoin(seriesOccurrences, eq(seriesOccurrences.id, seriesScheduleResults.occurrenceId))
    .innerJoin(series, eq(series.id, seriesOccurrences.seriesId))
    .where(eq(seriesScheduleResults.marketId, marketId));
  if (!automatic) return;
  const { themeId } = automatic;
  const [prior] = await tx
    .select({ id: marketEvents.id })
    .from(marketEvents)
    .where(and(eq(marketEvents.marketId, marketId), eq(marketEvents.type, 'submitted')))
    .limit(1);
  if (prior) return;
  const [linked] = await tx
    .select({ themeId: themeMarkets.themeId })
    .from(themeMarkets)
    .where(and(eq(themeMarkets.marketId, marketId), eq(themeMarkets.themeId, themeId)))
    .for('update');
  if (linked) return;
  const [removed] = await tx
    .select({ id: adminActions.id })
    .from(adminActions)
    .where(
      and(
        eq(adminActions.type, 'theme_market_unlink'),
        eq(adminActions.targetId, themeId),
        sql`${adminActions.payload}->>'marketId' = ${marketId}`,
      ),
    )
    .limit(1);
  if (removed) return;
  const link = { themeId, marketId };
  const now = await clockTimestamp(tx);
  const inserted = await tx
    .insert(themeMarkets)
    .values({ ...link, createdBy: adminId, createdAt: now })
    .onConflictDoNothing()
    .returning({ id: themeMarkets.marketId });
  if (inserted.length)
    await tx.insert(adminActions).values({
      adminId,
      type: 'theme_market_link',
      targetType: 'theme',
      targetId: themeId,
      payload: link,
      createdAt: now,
    });
}

/** Under the market lock shared with discard and re-request. A rejected draft can still be fixed. */
async function editableGeneration(tx: Tx, row: MarketRow) {
  if (row.status !== 'draft' && row.status !== 'review') return;
  const draft = await draftForMarket(tx, row.id);
  if (inactiveDraft(draft)) throw generationChanged();
  return draft;
}

// A newly found live match belongs in the issue history. Return this refusal
// to the transaction caller before any other write, then throw after COMMIT.
async function stageRefusal(tx: Tx, issueId: string, row: MarketRow) {
  const blocked = await reviewGeneratedQuestion(tx, issueId, row);
  if (blocked === 'issue')
    return fieldError(
      'issueId',
      'Review the issue stage, outcome and matching markets first',
      'issue stage',
    );
  if (blocked === 'wording')
    return fieldError(
      'yesCondition',
      'Ask if an official announcement will be made by the event deadline',
      'official announcement',
    );
  return null;
}

// Suggested tags are editable without a content-version change. Approval pins
// their spelling and order, including any tag already in the catalogue.
function matchesPendingTags(pending: string[], seen: string[] | undefined): boolean {
  return seen?.length === pending.length && pending.every((name, index) => name === seen[index]);
}

/** Two tag lists are one when they name the same tags in the same order (`tagKey`). */
function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name, index) => tagKey(name) === tagKey(b[index]!));
}

/**
 * Links `names` to the market as its tags, `position` 1..n in the order given, and answers each
 * as its tag's stored spelling (#17, ADR-0093 decision 2 #172 item 2). A name no tag has makes
 * the tag; one that differs from an existing tag only in case or spaces links that tag and keeps
 * its first spelling. The market has no `market_tags` rows when this runs (a new market, or an
 * edit that deleted them first).
 *
 * `tags` takes no UPDATE (migration 0049), so the upsert is `ON CONFLICT (name_key) DO NOTHING`
 * and the ids are selected afterwards — under READ COMMITTED that statement sees a tag another
 * transaction committed while this one waited on its index entry. The rows are inserted in key
 * order, so two writers making the same new tags wait on each other's entries in one order and
 * never in a cycle.
 */
async function linkTags(tx: Tx, marketId: string, names: readonly string[]): Promise<string[]> {
  if (names.length === 0) return [];
  const keys = names.map(tagKey);
  const inKeyOrder = names
    .map((name, index) => ({ name, key: keys[index]! }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  await tx
    .insert(schema.tags)
    .values(inKeyOrder.map(({ name }) => ({ name })))
    .onConflictDoNothing({ target: schema.tags.nameKey });
  const stored = await tx
    .select({ id: schema.tags.id, name: schema.tags.name, nameKey: schema.tags.nameKey })
    .from(schema.tags)
    .where(inArray(schema.tags.nameKey, keys));
  const byKey = new Map(stored.map((tag) => [tag.nameKey, tag]));
  const ordered = keys.map((key) => {
    const tag = byKey.get(key);
    if (!tag) throw new AppError('INTERNAL', { message: 'Tag upsert failed' });
    return tag;
  });
  await tx
    .insert(schema.marketTags)
    .values(ordered.map((tag, index) => ({ marketId, tagId: tag.id, position: index + 1 })));
  return ordered.map((tag) => tag.name);
}

/**
 * Refuses a category no new market may be filed under (#17, ADR-0093 decision 2 #172 item 1), as
 * `readCategorySelectability` found it: unknown is NOT_FOUND naming `categoryId`; one that cannot
 * hold a new market — hidden, under a hidden parent, or a top level with sub-categories — is
 * VALIDATION_ERROR naming it, the reason as the detail's message. The caller read it inside its
 * transaction before its clock, and the rows stay held FOR SHARE until the transaction ends, so a
 * hide cannot slip in before the market row is written.
 */
function assertSelectableCategory(category: CategorySelectability): void {
  if (!category.found) {
    throw new AppError('NOT_FOUND', {
      message: 'Category not found',
      details: [{ path: ['categoryId'], message: 'not found' }],
    });
  }
  if (category.reason !== null) {
    throw fieldError('categoryId', CATEGORY_REFUSAL_MESSAGES[category.reason], category.reason);
  }
}

/**
 * The market's pending `market_review` request (#78), read under the market lock: exactly one
 * while it is in REVIEW, which every review write keeps (they all hold that lock), so anything
 * else is a broken invariant — INTERNAL, never an answer.
 */
async function pendingReview(tx: Tx, marketId: string): Promise<ReviewRequest> {
  const pending = await pendingReviewRequests(tx, marketId);
  if (pending.length !== 1) {
    throw new AppError('INTERNAL', {
      message: `Market ${marketId} in review has ${String(pending.length)} pending review requests`,
    });
  }
  return pending[0]!;
}

/**
 * The decision names the request its admin reviewed (`requestId`; Codex review of #78): a market
 * sent back and submitted again since holds a new request on content that admin never saw, so a
 * dialog left open on the old one decides nothing. That request ended as ApprovalService would
 * answer a decision on it — 'retracted' (its submitter's 되돌리기) or 'decided' (another admin's
 * 되돌리기, a 반려); an id that is no request of this market's review is VALIDATION_ERROR on
 * `requestId`.
 */
async function assertReviewedRequest(
  tx: Tx,
  marketId: string,
  pending: ReviewRequest,
  requestId: string,
): Promise<void> {
  if (pending.id === requestId) return;
  const status = await reviewRequestStatus(tx, marketId, requestId);
  if (status === null) {
    throw fieldError('requestId', 'Not a review request of this market', 'unknown');
  }
  throw approvalNotAllowed(status === 'retracted' ? 'retracted' : 'decided');
}

/**
 * The instant ApprovalService decided `request` at, read after its locks (MarketSupplementService's
 * decisions too).
 */
export function decisionInstant(request: ApprovalRequest): Date {
  if (request.decidedAt === null) {
    throw new AppError('INTERNAL', { message: 'Approval decision has no instant' });
  }
  return request.decidedAt;
}

/**
 * What an `admin_actions` payload records about a market (jsonb: Coin as strings, dates as ISO,
 * never bigint). `tags` are its tag names in order (`marketTagNames`; #17) and `sources` its
 * sources (`readMarketSources`; #23): the row holds neither, so the caller hands them in — a tag or
 * source edit is then a `market_update` with its before and after (ADR-0093 decision 2 #172 item
 * 14). The rule items (`ruleItemsOf`) and the times (`timesOf`, #22) are in it whole, with the
 * lead-close gap the market was last checked against, so an edit of any of them moves it, and its
 * 가격 보호 폭 (#119). A supplement's approval records the market before and after with it too (#80).
 * Its 내용 버전 too (#399) — a count of the items above, so never a 바뀐 항목 of the history
 * (MARKET_SNAPSHOT_IGNORED_FIELDS) — and its 담당 관리자 (#401), stored or null.
 */
export function snapshot(
  row: MarketRow,
  tags: readonly string[],
  sources: MarketSources,
): Record<string, unknown> {
  return {
    slug: row.slug,
    title: row.title,
    ...ruleItemsOf(row, sources),
    categoryId: row.categoryId,
    tags: [...tags],
    imageUrl: row.imageUrl,
    status: row.status,
    lastPrice: row.lastPrice,
    volumeCoin: serializeCoinAmount(row.volumeCoin),
    tradeCount: row.tradeCount,
    traderCount: row.traderCount,
    statsRevision: row.statsRevision.toString(),
    openAt: row.openAt?.toISOString() ?? null,
    ...timesOf(row),
    closeAt: row.closeAt.toISOString(),
    leadCloseGapMinutes: row.leadCloseGapMinutes,
    priceProtectionTicks: row.priceProtectionTicks,
    currentLiquidityVersion: row.currentLiquidityVersion,
    openedLiquidityVersion: row.openedLiquidityVersion,
    contentVersion: row.contentVersion,
    assignedAdminId: row.assignedAdminId,
  };
}

function toMarketEvent(row: MarketEventRow): AdminMarket['events'][number] {
  return {
    id: row.id.toString(),
    // varchar column; the DTO narrows it to MARKET_EVENT_TYPES.
    type: row.type as AdminMarket['events'][number]['type'],
    actorId: row.actorId,
    fromStatus: row.fromStatus,
    toStatus: row.toStatus,
    payload: row.payload ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * The `market_settlement_steps` rows of one market in SETTLEMENT_STEPS order (the order the
 * worker runs them in). A row whose step is not in SETTLEMENT_STEPS — one written by a later
 * release this build does not know — is left out rather than failing the whole detail.
 */
function toSettlementSteps(rows: SettlementStepRow[]): AdminSettlementStep[] {
  const byStep = new Map(rows.map((row) => [row.step, row]));
  const steps: AdminSettlementStep[] = [];
  for (const step of SETTLEMENT_STEPS) {
    const row = byStep.get(step);
    if (!row) continue;
    steps.push({
      step,
      // varchar column; the DTO narrows it to SETTLEMENT_STEP_STATUSES.
      status: row.status as AdminSettlementStep['status'],
      attempts: row.attempts,
      completedAt: row.completedAt?.toISOString() ?? null,
      lastError: row.lastError,
      updatedAt: row.updatedAt.toISOString(),
    });
  }
  return steps;
}

/**
 * Admin market CRUD and transitions (PLAN 5.2, 5.5, 7.3, 12; M3 design 3.4, M5 design 3.3,
 * ADR-0046). Every write is one transaction with its `admin_actions` row and, for a
 * transition, its `market_events` row; the review's writes take the market's advisory lock first
 * (`lockMarket`) so nothing interleaves with another writer of the same market — the worker's
 * open, close, confirmation and finalize jobs among them.
 * Realtime events are published, and the worker's jobs registered or cancelled, only after
 * COMMIT, best effort (MarketPublisher, MarketJobs).
 *
 * The interim one-admin judgement (closed → resolved, final at once — ADR-0046) went with #152
 * (ADR-0103): a CLOSED market's judgement is registered by one admin and approved by another
 * (MarketJudgementService), which publishes the provisional result (CLOSED → PROVISIONAL), and the
 * worker confirms it once its dispute deadline has passed with no 판정 이의 pending or accepted
 * holding it (PROVISIONAL → RESOLVED, with the settlement steps; #175, ADR-0104), then pays it
 * out. The interim draft → open went with #21 (ADR-0100): a
 * market opens from SCHEDULED alone, by `openScheduledMarket` (@buddha/db) — the worker's job at
 * its scheduled open, or the approval or the reschedule that finds that instant come, in its own
 * transaction. The interim one-admin open → closed went with #114 (ADR-0102): a market closes at
 * its close (the worker's job, OPEN or PAUSED), or early from PAUSED by another admin's approval
 * (MarketPauseService, which pauses and resumes it too). Every transition writes
 * the status through `transitionMarket` (@buddha/db, #174), the one writer of `markets.status`
 * both apps share: it refuses a pair the lifecycle does not list (`canTransitionMarket`), records
 * who, when, from and to on the `market_events` row, and stores that row's id in
 * `markets.status_event_id` in the same UPDATE. The id is drawn while the transaction holds the
 * row FOR UPDATE, so it is the market's commit order, and it is the key `market:status` and the
 * market DTOs are ordered by (A-M3-19, Q-M3-8 (3)) — the status rank is no total order (PAUSED →
 * OPEN goes back), and an edit still republishes an unchanged status (A-M4-36). Each action checks
 * its own `from` first, so its refusal keeps the code it always had; the table is the backstop. A
 * `rules_edited` event is not a transition and leaves the key alone.
 *
 * 개설 검수 (#78, ADR-0099; market-review.ts in @buddha/shared): the submission (draft → review),
 * the approval (review → scheduled), the 반려 (review → draft), the 되돌리기 (review or scheduled →
 * draft) and a SCHEDULED market's new scheduled open, each a `market_events` row and an
 * `admin_actions` row. The review's control is a `market_review` approval request (#171,
 * ApprovalService — one admin's since ADR-0219) that the submission opens and the approval, the 반려
 * or the 되돌리기 ends, in the same transaction as the market's change. Lock order: the market lock,
 * the market row (and the category's rows, FOR SHARE, where the open-items check runs), then
 * ApprovalService's shared admin-roles lock and the request row. Some flows go the other way, the
 * admin-roles lock shared and then market locks: a dispute's submission, and since #178 an account
 * closure and an account restriction's `apply` approval (their cancels, `lockAccountOrders`). Both
 * sides take it shared, so the two meet only behind a role grant or revoke waiting for it
 * exclusively — a soft cycle PostgreSQL rearranges after deadlock_timeout (ADR-0113 결정 4). So
 * nothing may hold the admin-roles lock exclusively while it waits for a market lock (a hard cycle
 * with this order, 40P01), and taking the markets first does not help: that is a hard cycle with
 * the flows above that take the admin-roles lock shared and then a market (ADR-0112 결과 5 #143). A
 * role grant's cancel (#143) so has no deadlock-free place inside the grant's transaction under
 * these orders; #143 resolves it — the cancel in its own transaction after the grant commits, a
 * change of this order, or the owner asked again about ADR-0107 결정 5 '권한 부여 트랜잭션 안' (ADR-0113 결과 5
 * #143). A request row of this kind is written under its market's lock alone, so it never waits.
 * The instant such a write records is the one ApprovalService reads for its step, after every lock
 * the write queued on — the request's, the decision's or the retraction's — so the market's event,
 * its record and the request say the same time (as #139's decisions do, ADR-0085); a write with
 * no request step reads the clock after the market lock.
 */
@Injectable()
export class MarketAdminService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly publisher: MarketPublisher,
    private readonly jobs: MarketJobs,
    private readonly settings: ReleaseSettingsService,
    private readonly approvals: ApprovalService,
    @Inject(RELEASE_SETTINGS_REGISTRY) private readonly registry: ReleaseSettingsRegistry,
    @Inject(SOURCE_PROBE) private readonly probe: SourceProbe,
  ) {}

  /**
   * A new market is always a draft, with no price until its first fill (`last_price` null,
   * N02 §5). The slug is the admin's or derived from the title; a taken slug is a
   * VALIDATION_ERROR naming `slug` (the unique index decides). The category must be one a new
   * market may be filed under (`assertSelectableCategory`); the tags are linked in the order
   * sent, none when absent (#17). A rule item not sent starts blank (#23), and so does a time item
   * but the close (#22): a draft may save any missing, and the open-items check names them; a
   * switch condition with no fallback source is refused naming `fallbackCondition` before anything
   * else is read. Times out of order are refused last (`assertTimeOrder`), after the past close and
   * the category; the lead close is never refused here (the open-items check's `leadClose`).
   */
  async create(
    adminId: string,
    body: WithoutExpectedAccount<CreateMarketBody>,
  ): Promise<AdminMarket> {
    const probed = await probeSources(this.probe, body);
    return this.db.transaction((tx) => this.createIn(tx, adminId, body, probed));
  }

  /**
   * `create`'s work inside the caller's transaction, for a caller whose own write must commit
   * together with the draft: a proposal's 채택 (#77) makes a draft from the proposal and records
   * the 채택 in one transaction, so neither exists without the other. The same rows as `create` —
   * the market, its `created` event and its `market_create` record — and the same refusals; a draft
   * is not public, so nothing is published or scheduled.
   */
  async createIn(
    tx: Tx,
    adminId: string,
    body: WithoutExpectedAccount<CreateMarketBody>,
    probed?: UrlResults,
  ): Promise<AdminMarket> {
    const closeAt = new Date(body.closeAt);
    const slug = body.slug ?? generateSlug(body.title);
    const items = withRuleItems(BLANK_RULE_ITEMS, body);
    assertFallbackCondition(items);
    const times = withTimes(
      {
        scheduledOpenAt: null,
        closeAt: closeAt.toISOString(),
        scheduledAnnouncementAt: null,
        scheduledJudgementAt: null,
        judgementTimeZone: null,
      },
      body,
    );
    // Every instant this service writes or compares comes from the database clock, read inside
    // the transaction AFTER the last lock it queues on (clock.ts). The category's rows are taken
    // FOR SHARE first (`readCategorySelectability`), a read that can wait behind a category write
    // (a show, a hide, a new sub-category), so the market's rows sort after a write this create
    // already saw. Its refusal is thrown after the close time's, so the error precedence is
    // unchanged: a past closeAt is named before the category.
    const category = await readCategorySelectability(tx, body.categoryId);
    const createdAt = await marketCreationTimestamp(tx);
    await assertMarketConflictAdmin(tx, adminId);
    // The 담당 관리자 the form names (#401): an admin now, under the roles' lock just taken.
    const assignedAdminId = body.assignedAdminId ?? null;
    if (assignedAdminId !== null) await assertAssignableAdmin(tx, assignedAdminId);
    const now = await clockTimestamp(tx);
    assertFutureCloseAt(closeAt, now);
    assertSelectableCategory(category);
    assertTimeOrder({ ...times, eventDeadline: items.eventDeadline }, sentTimeFields(body));
    // The 가격 보호 폭 is copied from the release setting at creation (#119, ADR-0107 결정 1 #177
    // 2항), null while it is undecided — the review submission fills it then, or refuses.
    const priceProtectionTicks = await this.priceProtectionSetting(tx);
    let inserted: MarketRow | undefined;
    try {
      [inserted] = await tx
        .insert(schema.markets)
        .values({
          slug,
          title: body.title,
          ...ruleItemColumns(items),
          categoryId: body.categoryId,
          imageUrl: body.imageUrl ?? null,
          status: 'draft',
          openAt: null,
          ...timeColumns(times),
          priceProtectionTicks,
          // A draft of the admin's form, a proposal's 채택 included: asked for every open item,
          // N07 §4.1's additions too (#400, #401, M15-D40, ADR-0221, ADR-0222).
          legacyOpenItems: false,
          assignedAdminId,
          createdBy: adminId,
          createdAt,
          updatedAt: createdAt,
        })
        .returning();
    } catch (error) {
      // The insert is the one statement the slug's unique index can refuse; the transaction is
      // rolled back by the throw either way.
      if (isPgError(error, PG_UNIQUE_VIOLATION, MARKET_SLUG_UNIQUE)) {
        throw new AppError('VALIDATION_ERROR', {
          message: 'This slug is already taken',
          details: [{ path: ['slug'], message: 'already exists' }],
          cause: error,
        });
      }
      throw error;
    }
    if (!inserted) throw new AppError('INTERNAL', { message: 'Market insert failed' });
    const tags = await linkTags(tx, inserted.id, body.tags ?? []);
    const sources: MarketSources = {
      primarySource: items.primarySource,
      fallbackSources: items.fallbackSources,
    };
    await replaceMarketSources(tx, inserted.id, sources);
    // The event references the market and the market keys on the event, so the row is
    // inserted, then the event, then the key written back: two statements, one transaction,
    // and the row that leaves it has the key every other transition writes in its UPDATE. No
    // `transitionMarket`: nothing is left, so the row names only the status it starts in.
    const [event] = await tx
      .insert(schema.marketEvents)
      .values({
        marketId: inserted.id,
        type: 'created',
        actorId: adminId,
        toStatus: 'draft',
        // The body is JSON-safe as parsed: strings, numbers, nulls, the tag names and the sources
        // as sent.
        payload: { ...body, slug },
        createdAt,
      })
      .returning({ id: schema.marketEvents.id });
    if (!event) throw new AppError('INTERNAL', { message: 'Market event insert failed' });
    const [row] = await tx
      .update(schema.markets)
      .set({ statusEventId: event.id, updatedAt: createdAt })
      .where(eq(schema.markets.id, inserted.id))
      .returning();
    if (!row) throw new AppError('INTERNAL', { message: 'Market update failed' });
    await tx.insert(schema.adminActions).values({
      adminId,
      type: 'market_create',
      targetType: 'market',
      targetId: row.id,
      // 내용 버전 1 (#399, ADR-0220): its writer and instant are this record's.
      payload: {
        after: snapshot(row, tags, sources),
        newContentVersion: {
          version: row.contentVersion,
          changedItems: [],
        } satisfies ContentVersionRecord,
      },
      createdAt,
    });
    // Read the detail inside the transaction, as every other write path does: after the
    // commit it would be a fresh snapshot on the pool and could already show somebody
    // else's write in the answer to "here is what you created". Its 자동 검증 of version 1 at
    // the creation's instant is stored (#402, ADR-0224).
    const market = await this.toAdminMarket(tx, row, tags, sources, createdAt, probed);
    await recordDraftRun(tx, adminId, market, createdAt);
    return market;
  }

  /**
   * PATCH per status: a draft accepts every field; an OPEN or PAUSED market accepts its category,
   * tags and image, and refuses `slug` naming the field; any other status refuses everything naming
   * `status`. PAUSED is after the open as OPEN is (#114, ADR-0102; ADR-0093 decision 2 #172 item
   * 14: '개장 뒤', 일시 중단 중 included), so what follows of an open market holds for a paused one
   * too. The later statuses are past trading.
   *
   * Before the open (#404, ADR-0226; N07 §4.3, M15-D10 '검토 중·개장 예정에서도 수정할 수 있고 수정마다
   * 새 버전이 되며 기존 승인은 자동 해제(다시 검토)'), ending ADR-0099's lock of the content at the
   * submission:
   * - REVIEW accepts a draft's every field but the 담당 관리자: a change of a 내용 버전 item makes the
   *   next version (the approval names the latest, REVIEW_VERSION_NOT_LATEST) and the pending
   *   request stays as it is. Its 자동 검증 run is stored as a draft's (`recordDraftRun`). A market
   *   whose pending request a seed batch's prepare opened (ADR-0213) keeps the scheduled open that
   *   prepare checked: another is refused on `scheduledOpenAt`, SEED_OPENING_BATCH_REVIEW (ADR-0226
   *   I-9). A change of a version item or of the scheduled open needs a `reason`
   *   (REVIEW_CHANGE_REASON_REQUIRED, ADR-0226 I-10: ADR-0093 decision 3 '#78 검수 제출 뒤의 변경에는
   *   사유가 필수', M15-D10 '예정 개장 시각과 담당자는 사유를 남기고'), kept in `market_update`.
   * - An approved SCHEDULED market accepts its 내용 버전 items — CONTENT_VERSION_ITEMS but the
   *   liquidity, which is `setLiquidity`'s — and its category, tags and image. A change of a
   *   version item needs a `reason` (RELEASE_REASON_REQUIRED, ADR-0226 I-10: ADR-0093 decision 3)
   *   and the body's `releaseApproval` true (else refused on it, RELEASE_REASON_REQUIRED: a form
   *   read in REVIEW sends a reason too), and first releases the approval (the method
   *   `releaseApproval`: SCHEDULED → REVIEW, a new review request, `approval_released` with the
   *   reason), then is written as REVIEW's, at the request's instant; the category, the tags and
   *   the image release nothing (no version items) and ask no reason, and keep one tag at least
   *   ('required while open': it is public as 개장 예정). Its scheduled open moves by
   *   `reschedule`, with a reason and the approval kept (M15-D10·D11): another instant is refused
   *   on `scheduledOpenAt`, SCHEDULED_OPEN_CHANGE_WITH_REASON; its slug
   *   stays, as an open market's (a public address). A seed 개장 예정 market (ADR-0210) is refused
   *   on `status`, 'seed scheduled': nothing reviewed it, so it is edited as a draft after 되돌리기.
   * - The 담당 관리자 changes past the draft with a reason (`changeAssignedAdmin`, M15-D10·D14):
   *   another one named here is refused on `assignedAdminId`, ASSIGNED_ADMIN_CHANGE_WITH_REASON.
   * After the open nothing goes back to review: the rules change by the two-admin supplement
   * (ADR-0101) and the market ends by the pause's and the cancel's paths, as before.
   *
   * After the open the version items — the title, the rule items and the times (RULE_VERSION_ITEMS,
   * #80, ADR-0101; ADR-0093 decision 2 #172 item 14) — change by an approved supplement alone
   * (MarketSupplementService), which took over the open market's checks this edit made until #80
   * (RULES_REQUIRED, the fixed times, the close later only and up to the scheduled judgement, the
   * lead close). An open market's edit that changes one is refused naming each, in
   * RULE_VERSION_ITEMS order, SUPPLEMENT_ONLY_WHILE_OPEN ('supplement only while open'); the stored
   * value again is no change (`changedRuleVersionItems`: a text by its trimmed value, an instant by
   * its moment), so a form that sends every field back is refused only for what it changed. A
   * market opened before #80 (no rule version, D4) is held the same, and takes no supplement
   * either: its refusal's message says the items cannot change until the close (the details are
   * the same).
   *
   * The times of a draft (#22, ADR-0098): a write whose result breaks the order is refused naming
   * both ends (`assertTimeOrder`); its lead close is never refused: the open-items check names it.
   *
   * Refusals come in this order: status (a seed 개장 예정 market's 'seed scheduled' first), slug
   * after the open or while SCHEDULED, the 담당 관리자 past the draft, a version item changed after
   * the open, tags, a SCHEDULED market's scheduled open, a seed batch's in REVIEW, a REVIEW
   * change without a reason, a release without a reason or `releaseApproval`, a switch
   * condition with no fallback source (`assertFallbackCondition`),
   * category, a close time not in the future, the order, and last a taken slug (the unique index,
   * at the UPDATE). Each is thrown before the release's writes but the last three, which the
   * transaction rolls back with them. A `reason` sent with any other edit is recorded with it
   * (`market_update`).
   *
   * A change of any rule item (`changedRuleItems`: 배경 included, the title not) or of the
   * announcement time or the judgement time zone (#22: 판정 항목 of #172 item 7) is also a
   * `rules_edited` market event (PLAN 12: allowed after a warning, which is the web's dialog)
   * whose payload names the items changed with each one's before and after
   * (`rulesEditedPayload`, #23, RULES_EDITED_ITEMS) — a draft's alone since #80. The scheduled
   * open, the close and the scheduled judgement are in the `market_update` record only, as the
   * title is. It changes no status: its `from_status`/`to_status` stay null.
   *
   * `primarySource` and `fallbackSources` are the market's `market_sources` rows (#23): sending
   * either writes the whole set again (`replaceMarketSources`) unless it is the stored one; the
   * other keeps its stored value.
   *
   * `tags` replace the whole ordered set (#17, ADR-0093 decision 2 #172 items 2 and 14): the
   * market's `market_tags` rows are deleted and the new ones linked — unless they name the same
   * tags in the same order, which is no change. Absent, the stored ones stay; an open or paused
   * market keeps one at least ('required while open'). A category change must name a category a
   * new market may be filed under; the market's current category is no change and is not checked,
   * so a market keeps a category hidden after it was filed (#172 item 1). Both land in the
   * `market_update` record's before and after (`snapshot`), its admin, its time and both values: an
   * open or paused market's category and tags change directly, with that record (#172 item 14).
   *
   * An edit that MOVES an open, paused or SCHEDULED market publishes `market:status` after COMMIT
   * (each is public, with viewers; a released one's with REVIEW, which a viewer's detail refetches
   * and finds gone, as after a 되돌리기). A release also cancels the released approval's jobs after
   * COMMIT — `market.open` at the scheduled open and `market.close` at the close — as a 되돌리기
   * does; either finds a market in REVIEW under the market lock and skips it. No live event can
   * carry a descriptive field: `market:tick` and `market:status` carry absolute numbers, and a
   * client takes `category`, the tags and the image from a REST answer alone (`joinMarket`,
   * market-live.ts), so without it a viewer would keep the old ones until something else made it
   * refetch (A-M4-36).
   */
  async update(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<UpdateMarketBody>,
  ): Promise<AdminMarket> {
    const probed = CONTENT_VERSION_ITEMS.some((item) => Object.hasOwn(body, item))
      ? await probeMarket(this.db, this.probe, id, body)
      : undefined;
    const { market, moved, released } = await this.db.transaction(async (tx) => {
      const edited = await this.updateIn(tx, adminId, id, body);
      const market = await this.toAdminMarket(
        tx,
        edited.row,
        edited.tags,
        edited.sources,
        edited.at,
        edited.versioned ? probed : undefined,
      );
      // A new 내용 버전 of a draft or a market in REVIEW stores its 자동 검증 run (#402, ADR-0224).
      if (edited.versioned) await recordDraftRun(tx, adminId, market, edited.at);
      return { market, moved: edited.moved, released: edited.released };
    });
    // Outside the transaction, exactly as the transitions publish: a subscriber answers
    // `market:status` with a REFETCH, and one issued before COMMIT would read the row this
    // transaction has not written yet. No other job moves: a draft and a market in REVIEW have
    // none, a SCHEDULED market's times move by a release or `reschedule`, and an open market's
    // close by a supplement alone (MarketSupplementService).
    await Promise.all([
      moved ? this.publishStatus(market) : undefined,
      released?.scheduledOpenAt ? this.jobs.cancelOpen(id, released.scheduledOpenAt) : undefined,
      released ? this.jobs.cancelClose(id, released.closeAt) : undefined,
    ]);
    return market;
  }

  /** A series revision can only patch its own changed fields on the original draft. */
  async applySeriesRuleIn(
    tx: Tx,
    adminId: string,
    id: string,
    expectedContentVersion: number,
    before: ReturnType<typeof renderSeriesDraft>,
    after: ReturnType<typeof renderSeriesDraft>,
    reason: string,
  ): Promise<void> {
    await lockMarket(tx, id);
    const current = await lockedMarketRow(tx, id);
    const conflict = () => new AppError('SERIES_CONFLICT', { message: 'The series draft changed' });
    if (current.status !== 'draft' || current.contentVersion !== expectedContentVersion) {
      throw conflict();
    }

    // A version match guards edits since the proposal. Compare against the old template as
    // well, to preserve earlier manual work and changes to tags (which have no version).
    const patch: WithoutExpectedAccount<UpdateMarketBody> = {};
    for (const field of ['title', 'yesCondition', 'noCondition'] as const) {
      if (before[field] === after[field]) continue;
      if (before[field] !== current[field]) throw conflict();
      patch[field] = after[field];
    }
    if (!isDeepStrictEqual(before.primarySource, after.primarySource)) {
      const { primarySource } = await readMarketSources(tx, id);
      if (!isDeepStrictEqual(primarySource, before.primarySource)) throw conflict();
      patch.primarySource = after.primarySource;
    }
    if (!sameTags(before.tags, after.tags)) {
      if (!sameTags(before.tags, await marketTagNames(tx, id))) throw conflict();
      patch.tags = after.tags;
    }
    if (Object.keys(patch).length === 0) return;
    const edited = await this.updateIn(tx, adminId, id, { ...patch, reason });
    if (edited.versioned) {
      // Series writes never probe. Even unchanged URLs need verification on this version.
      const market = await this.toAdminMarket(
        tx,
        edited.row,
        edited.tags,
        edited.sources,
        edited.at,
        new Map(),
      );
      await recordDraftRun(tx, adminId, market, edited.at);
    }
  }

  /**
   * `update`'s work inside the caller's transaction, answering the row as written, its tags and
   * sources, whether it MOVED an open, paused or SCHEDULED market (the publish gate, `update`) and
   * the jobs of the approval it released (#404). The seed opening's prepare (ADR-0213) sets a
   * reverted seed market's scheduled open through it, in the prepare's one transaction, `mark`
   * naming its batch in the `market_update` record.
   */
  private async updateIn(
    tx: Tx,
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<UpdateMarketBody>,
    mark?: SeedOpeningMark,
  ): Promise<{
    row: MarketRow;
    tags: string[];
    sources: MarketSources;
    moved: boolean;
    /** A 내용 버전 item changed: the write made the next version (#399, #404). */
    versioned: boolean;
    /** The approval the write released (#404), whose jobs the caller cancels; null for none. */
    released: ReleasedApproval['registered'] | null;
    /** The write's instant (the database clock, after the last lock). */
    at: Date;
  }> {
    // #404 (ADR-0226): an edit before the open may release an approval — a transition — so it takes
    // the market lock before the row, as every writer of a status does; an edit after the open
    // moves no status and keeps to the row lock, never waiting on the market's trading. No status
    // leads back from the open, so a market read open here is past it under the lock too.
    const [peek] = await tx
      .select({ status: schema.markets.status })
      .from(schema.markets)
      .where(eq(schema.markets.id, id))
      .limit(1);
    if (peek && PRE_OPEN_STATUSES.has(peek.status)) await lockMarket(tx, id);
    const current = await lockedMarketRow(tx, id);
    const generated = await editableGeneration(tx, current);
    // OPEN or PAUSED (#114): the market's edits after the open, whichever of the two it is in.
    const afterOpen = current.status === 'open' || current.status === 'paused';
    // An approved SCHEDULED market (#404): public as 개장 예정, its approval released by a change.
    const scheduled = current.status === 'scheduled';
    if (scheduled && (await isSeedScheduledMarket(tx, current))) throw seedScheduledRefused();
    if (afterOpen || scheduled) {
      if (body.slug !== undefined) {
        throw fieldError(
          'slug',
          `slug cannot change while the market is ${current.status}`,
          'immutable while open',
        );
      }
    } else if (current.status !== 'draft' && current.status !== 'review') {
      throw wrongStatus(current.status);
    }
    // The 담당 관리자 (#401, M15-D14): a draft's form names it; past the draft — REVIEW included
    // (#404) — it changes with a reason (`changeAssignedAdmin`). The stored value sent back is no
    // change.
    const assignedAdminChange =
      body.assignedAdminId !== undefined && body.assignedAdminId !== current.assignedAdminId;
    if (assignedAdminChange && current.status !== 'draft') {
      throw fieldError(
        'assignedAdminId',
        `The assigned admin of a market ${current.status} changes with a reason`,
        ASSIGNED_ADMIN_CHANGE_WITH_REASON,
      );
    }
    // Under the row lock every writer of a market's sources holds, so the set read is the set
    // replaced.
    const currentSources = await readMarketSources(tx, id);
    const before = ruleItemsOf(current, currentSources);
    const storedTimes: MarketTimeItems = {
      ...timesOf(current),
      closeAt: current.closeAt.toISOString(),
    };
    const storedContent = ruleContentOf(current, currentSources);
    if (afterOpen) {
      // #80: the rule version's items stay as the open recorded them or a supplement since made
      // them.
      const changed = changedRuleVersionItems(storedContent, withContent(storedContent, body));
      if (changed.length > 0) {
        throw supplementOnlyWhileOpen(changed, current.ruleVersion, current.status);
      }
    }
    // A public market keeps the tags its review required: open, paused or 개장 예정 (#404).
    if ((afterOpen || scheduled) && body.tags !== undefined && body.tags.length < MARKET_TAGS_MIN) {
      throw fieldError(
        'tags',
        `Tags cannot be removed while the market is ${current.status}`,
        'required while open',
      );
    }
    // An open or paused market's version items are its stored ones (refused above otherwise),
    // so what follows writes them before the open alone — and a change of a 내용 버전 item makes
    // the next version in the same UPDATE (#399, ADR-0220; the scheduled open, the category, the
    // tags, the image and the slug make none), on a draft, in REVIEW, or in SCHEDULED after the
    // release below (#404).
    const contentChanges = afterOpen
      ? []
      : changedContentItems(storedContent, withContent(storedContent, body));
    const items = afterOpen ? before : withRuleItems(before, body);
    const times = afterOpen ? storedTimes : withTimes(storedTimes, body);
    // #404 (M15-D10·D11): an approved market's scheduled open moves with a reason (`reschedule`),
    // the approval kept; the stored instant sent back is no change.
    if (
      scheduled &&
      !sameTimeItem('scheduledOpenAt', times.scheduledOpenAt, storedTimes.scheduledOpenAt)
    ) {
      throw fieldError(
        'scheduledOpenAt',
        'The scheduled open of an approved market changes with a reason',
        SCHEDULED_OPEN_CHANGE_WITH_REASON,
      );
    }
    // #404 (ADR-0226 I-9): a market in REVIEW whose pending request a seed batch's prepare opened
    // keeps the scheduled open that prepare checked (`close_soon`): the bulk approval opens it
    // there. It moves after 되돌리기, as before #404.
    if (
      current.status === 'review' &&
      !sameTimeItem('scheduledOpenAt', times.scheduledOpenAt, storedTimes.scheduledOpenAt) &&
      (await pendingBatchPin(tx, id)) !== null
    ) {
      throw fieldError(
        'scheduledOpenAt',
        'A market a seed batch prepared keeps its scheduled open in review',
        SEED_OPENING_BATCH_REVIEW,
      );
    }
    // #404 (ADR-0226 I-10; ADR-0093 decision 3 '검수 제출 뒤의 변경에는 사유가 필수', M15-D10 '예정
    // 개장 시각과 담당자는 사유를 남기고'): a change after the submission names why — in REVIEW a new
    // 내용 버전 or another scheduled open, ...
    if (
      current.status === 'review' &&
      (contentChanges.length > 0 ||
        !sameTimeItem('scheduledOpenAt', times.scheduledOpenAt, storedTimes.scheduledOpenAt)) &&
      body.reason === undefined
    ) {
      throw fieldError(
        'reason',
        'An edit after the submission needs a reason',
        REVIEW_CHANGE_REASON_REQUIRED,
      );
    }
    // ... and an edit that releases an approval, which takes the 개장 예정 market off as a 되돌리기
    // does. It says it knows of the release too: a form read in REVIEW names a reason as well, and
    // must not release an approval given since (as the liquidity setting's, `setLiquidity`).
    if (scheduled && contentChanges.length > 0) {
      if (body.reason === undefined) {
        throw fieldError(
          'reason',
          'An edit that releases the approval needs a reason',
          RELEASE_REASON_REQUIRED,
        );
      }
      if (body.releaseApproval !== true) {
        throw fieldError(
          'releaseApproval',
          'An edit that releases the approval says so',
          RELEASE_REASON_REQUIRED,
        );
      }
    }
    if (
      !afterOpen &&
      (body.fallbackSources !== undefined || body.fallbackCondition !== undefined)
    ) {
      assertFallbackCondition(items);
    }

    // A category change takes the new category's rows FOR SHARE (`readCategorySelectability`)
    // before the clock is read: that read can wait behind a category write, and this edit's rows
    // must sort after it too. The refusal is thrown below, where the check has always stood
    // (after the status checks, before the close time's), so the error precedence is unchanged.
    const categoryChange =
      body.categoryId !== undefined && body.categoryId !== current.categoryId
        ? {
            id: body.categoryId,
            selectability: await readCategorySelectability(tx, body.categoryId),
          }
        : null;
    // A new 담당 관리자 is an admin now (#401), under the roles' lock, before the clock.
    if (assignedAdminChange && body.assignedAdminId) {
      await assertAssignableAdmin(tx, body.assignedAdminId);
    }
    // #404 (ADR-0226; M15-D10): a change of an approved SCHEDULED market's 내용 버전 items releases
    // its approval first — SCHEDULED → REVIEW with a new review request — and the edit is then
    // written on the market in REVIEW, at the request's instant.
    const released =
      scheduled && contentChanges.length > 0
        ? await this.releaseApproval(tx, adminId, current, {
            title: body.title ?? current.title,
            changedItems: contentChanges,
            reason: body.reason ?? '',
          })
        : null;
    // After the row lock and the category's this transaction waited on: a transition (or
    // another PATCH, or a category write) may have committed meanwhile, and this edit's rows
    // must sort after it (clock.ts). A release read it already, after the same locks.
    const now = released?.at ?? (await clockTimestamp(tx));
    // Never a statistic (`MarketRowWrite`, #121): an edit does not move them.
    const set: MarketRowWrite = { updatedAt: now };
    if (body.imageUrl !== undefined) set.imageUrl = body.imageUrl ?? null;
    if (body.slug !== undefined) set.slug = body.slug;
    if (categoryChange) {
      assertSelectableCategory(categoryChange.selectability);
      set.categoryId = categoryChange.id;
    }
    if (!afterOpen) {
      if (body.title !== undefined) set.title = body.title;
      // The rule items the body sends, as `items` holds them; the sources are written below.
      const columns = ruleItemColumns(items);
      if (body.description !== undefined) set.description = columns.description;
      if (body.backgroundLinks !== undefined) set.backgroundLinks = columns.backgroundLinks;
      if (body.yesExplanation !== undefined) set.yesExplanation = columns.yesExplanation;
      if (body.noExplanation !== undefined) set.noExplanation = columns.noExplanation;
      if (body.yesCondition !== undefined) set.yesCondition = columns.yesCondition;
      if (body.noCondition !== undefined) set.noCondition = columns.noCondition;
      if (body.eventDeadline !== undefined) set.eventDeadline = columns.eventDeadline;
      if (body.fallbackCondition !== undefined) {
        set.fallbackCondition = columns.fallbackCondition;
      }
      if (body.judgementAsOf !== undefined) set.judgementAsOf = columns.judgementAsOf;
      if (body.longDelayDays !== undefined) set.longDelayDays = columns.longDelayDays;
      if (body.delayHandling !== undefined) set.delayHandling = columns.delayHandling;
      const timeSet = timeColumns(times);
      if (body.closeAt !== undefined) {
        assertFutureCloseAt(timeSet.closeAt, now);
        set.closeAt = timeSet.closeAt;
      }
      assertTimeOrder({ ...times, eventDeadline: items.eventDeadline }, sentTimeFields(body));
      if (body.scheduledOpenAt !== undefined) set.scheduledOpenAt = timeSet.scheduledOpenAt;
      if (body.scheduledAnnouncementAt !== undefined) {
        set.scheduledAnnouncementAt = timeSet.scheduledAnnouncementAt;
      }
      if (body.scheduledJudgementAt !== undefined) {
        set.scheduledJudgementAt = timeSet.scheduledJudgementAt;
      }
      if (body.judgementTimeZone !== undefined) {
        set.judgementTimeZone = timeSet.judgementTimeZone;
      }
      if (contentChanges.length > 0) set.contentVersion = current.contentVersion + 1;
      // No 내용 버전 item (M15-D10): it moves no version.
      if (assignedAdminChange) set.assignedAdminId = body.assignedAdminId ?? null;
    }

    let row: MarketRow | undefined;
    try {
      [row] = await tx.update(schema.markets).set(set).where(eq(schema.markets.id, id)).returning();
    } catch (error) {
      if (isPgError(error, PG_UNIQUE_VIOLATION, MARKET_SLUG_UNIQUE)) {
        throw new AppError('VALIDATION_ERROR', {
          message: 'This slug is already taken',
          details: [{ path: ['slug'], message: 'already exists' }],
          cause: error,
        });
      }
      throw error;
    }
    if (!row) throw new AppError('INTERNAL', { message: 'Market update failed' });

    // Under the row lock every writer of a market's tags holds, so the set read is the set
    // replaced.
    const currentTags = generated?.pendingTags ?? (await marketTagNames(tx, id));
    let tags = currentTags;
    if (generated?.pendingTags) {
      if (body.tags !== undefined && !matchesPendingTags(generated.pendingTags, body.tags)) {
        tags = (await resolveDraftTags(tx, body.tags)).names;
        await tx
          .update(schema.issueDraftRuns)
          .set({ pendingTags: tags })
          .where(eq(schema.issueDraftRuns.runId, generated.runId));
      }
    } else if (body.tags !== undefined && !sameTags(body.tags, currentTags)) {
      await tx.delete(schema.marketTags).where(eq(schema.marketTags.marketId, id));
      tags = await linkTags(tx, id, body.tags);
    }
    let sources = currentSources;
    const nextSources: MarketSources = {
      primarySource: items.primarySource,
      fallbackSources: items.fallbackSources,
    };
    if (!sameSources(nextSources, currentSources)) {
      await replaceMarketSources(tx, id, nextSources);
      sources = nextSources;
    }

    const edited = rulesEditedPayload(
      rulesEditedValues(before, storedTimes),
      rulesEditedValues(ruleItemsOf(row, sources), timesOf(row)),
    );
    if (edited) {
      await tx.insert(schema.marketEvents).values({
        marketId: id,
        type: 'rules_edited',
        actorId: adminId,
        payload: { ...edited },
        createdAt: now,
      });
    }
    const beforeSnapshot = snapshot(current, currentTags, currentSources);
    const afterSnapshot = snapshot(row, tags, sources);
    await tx.insert(schema.adminActions).values({
      adminId,
      type: 'market_update',
      targetType: 'market',
      targetId: current.id,
      payload: {
        before: beforeSnapshot,
        after: afterSnapshot,
        ...(contentChanges.length > 0
          ? {
              newContentVersion: {
                version: row.contentVersion,
                changedItems: contentChanges,
              } satisfies ContentVersionRecord,
            }
          : {}),
        // #404: the approval this edit released, the `approval_released` event's twin, and the
        // edit's reason, which a release requires (I-10) and any other edit may name.
        ...releaseOf(released),
        ...(body.reason === undefined ? {} : { reason: body.reason }),
        ...markOf(mark),
      },
      createdAt: now,
    });
    // Gated twice, so a no-op PATCH costs no viewer a request. Of the statuses an edit reaches,
    // OPEN, PAUSED and SCHEDULED have viewers — a draft and a market in REVIEW are on no public
    // route — and only a row that actually MOVED leaves one holding something stale (a released
    // one moved its status). The gate is the AUDIT projection rather than "the body was
    // non-empty": `snapshot` carries every column a PATCH can reach and not `updatedAt`, so
    // resaving identical text differs nowhere, and the gate stays exact when the next editable
    // column is added.
    return {
      row,
      tags,
      sources,
      moved:
        (afterOpen || scheduled) &&
        JSON.stringify(beforeSnapshot) !== JSON.stringify(afterSnapshot),
      versioned: contentChanges.length > 0,
      released: released?.registered ?? null,
      at: now,
    };
  }

  async changeDraftGeneration(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<DraftGenerationBody>,
  ): Promise<void> {
    const changed = await this.db.transaction((tx) => changeDraftGeneration(tx, adminId, id, body));
    if (!changed) throw generationChanged();
  }

  /** Only an explicit, vetted admin request can dispatch a saved version for review. */
  async requestSemanticReview(
    adminId: string,
    id: string,
    version: number,
    requestId: string | null,
    retryRunId?: string,
  ): Promise<void> {
    const runId = await this.db.transaction(async (tx) => {
      const request = await requestSemanticReview(tx, adminId, id, version, requestId, retryRunId);
      if (!request) {
        throw fieldError(
          'version',
          'This version is no longer available for review',
          REVIEW_VERSION_NOT_LATEST,
        );
      }
      if (!request.requeued) {
        await tx.insert(schema.adminActions).values({
          adminId,
          type: 'market_semantic_review',
          targetType: 'market',
          targetId: id,
          payload: { runId: request.runId, version, requestId, vetted: true },
          createdAt: await clockTimestamp(tx),
        });
      }
      return request.runId;
    });
    try {
      await this.jobs.enqueueSemanticReview(runId);
    } catch {
      // The authorization is durable. A manual retry reuses the run and job IDs.
      throw new AppError('INTERNAL', { message: 'Could not queue the semantic review' });
    }
  }

  /**
   * 검수 제출 (#78, ADR-0099; ADR-0093 decision 2 #172 item 6): draft → review, by any admin. Any
   * other status is refused naming `status`. The gate is the open-items check at the gap in force
   * (`assertOpenItems`, `leadCloseGap`; #17, #23: the title and every rule item, never without them
   * — PLAN 0.2; #22: the scheduled judgement, the judgement time zone, the times in order and the
   * lead close; a category a new market may be filed under; 1..5 tags; #119: a 가격 보호 폭, the
   * market's or the release setting's, `priceProtection`), OPEN_ITEMS_MISSING naming every missing
   * item; then a close still ahead (`closeAt`, 'must be in the future'): what the market lacks
   * comes first. The scheduled open is not asked: since #404 (ADR-0226; M15-D11) a draft may have
   * none, and the approval chooses '즉시' or '예약'. Opens the `market_review` request (#171;
   * payload `{title, version}`, the 내용 버전 submitted, #399), moves the market with a `submitted`
   * event naming the request, the version and the gap the check used — which
   * the market keeps (`lead_close_gap_minutes`), so the approval checks with the same one and the
   * open keeps it — stores the width it checked (`price_protection_ticks`, fixed from here on but
   * for the after-open change, `changePriceProtection`; migration 0062) and writes `market_submit`
   * with the market as submitted. The content is not locked by it since #404 (ADR-0226; M15-D10):
   * an edit in REVIEW makes the next 내용 버전, the request pending as it is, and the approval names
   * the latest (`update`, `setLiquidity`). A market in REVIEW is not public: nothing is published.
   */
  async submit(adminId: string, id: string): Promise<AdminMarket> {
    const probed = await probeMarket(this.db, this.probe, id);
    const result = await this.db.transaction(async (tx) => {
      const submitted = await this.submitIn(tx, adminId, id, probed);
      if (submitted instanceof AppError) return submitted;
      const { row, tags, sources } = submitted;
      return await this.toAdminMarket(tx, row, tags, sources, undefined, probed);
    });
    if (result instanceof AppError) throw result;
    return result;
  }

  /**
   * `submit`'s work inside the caller's transaction, answering the row in REVIEW, the request it
   * opened, and the tags and sources it checked. The seed opening's prepare (ADR-0213) submits
   * through it as its last step, `mark` naming its batch in the `market_submit` record and in the
   * request's payload `{title, version, bulkBatchId, liquidityVersion}` — immutable (migration
   * 0021), so the batch's approval can tell its requests (`not_in_batch`), and the version pinned
   * for the allocation, which checks an explicit pin (`allocateMarketMakerInitial`). While it
   * waits, the market takes no other liquidity version nor scheduled open (#404, ADR-0226 I-9,
   * `pendingBatchPin`).
   */
  private async submitIn(
    tx: Tx,
    adminId: string,
    id: string,
    probed: UrlResults,
    mark?: SeedOpeningMark,
    seedFindings?: MarketValidationExtras,
  ): Promise<
    { row: MarketRow; request: ApprovalRequest; tags: string[]; sources: MarketSources } | AppError
  > {
    await lockMarket(tx, id);
    const current = await lockedMarketRow(tx, id);
    if (current.status !== 'draft') throw wrongStatus(current.status);
    const generated = await editableGeneration(tx, current);
    if (generated) {
      const refusal = await stageRefusal(tx, generated.issueId, current);
      if (refusal) return refusal;
    }
    const tags = generated?.pendingTags ?? (await marketTagNames(tx, id));
    const sources = await readMarketSources(tx, id);
    const category = await readCategorySelectability(tx, current.categoryId);
    const leadCloseGapMinutes = await this.leadCloseGap(tx, current);
    const priceProtectionTicks = await this.priceProtection(tx, current);
    const input = assertOpenItems(
      current,
      tags,
      sources,
      category,
      leadCloseGapMinutes,
      priceProtectionTicks,
    );
    // A concurrent unlink may hold the membership until after close. Wait
    // first. Rejection rolls the link and its audit record back together.
    if (!mark) await linkSeriesOnSubmission(tx, id, adminId);
    const request = await this.approvals.request(
      {
        kind: MARKET_REVIEW_APPROVAL_KIND,
        targetType: 'market',
        targetId: id,
        // The 내용 버전 submitted (#399, ADR-0220), which the batch's approval names.
        payload: mark
          ? {
              title: current.title,
              version: current.contentVersion,
              bulkBatchId: mark.bulkBatchId,
              liquidityVersion: current.currentLiquidityVersion,
            }
          : { title: current.title, version: current.contentVersion },
        requestedBy: adminId,
        reason: MARKET_REVIEW_REQUEST_REASON,
      },
      tx,
    );
    // The request's instant, read after every lock this write queued on (class doc). A past
    // close refused after the INSERT rolls it back with the rest.
    const now = request.requestedAt;
    assertFutureCloseAt(current.closeAt, now);
    // Even an active draft must advance its lifecycle revision on submission.
    // A later revert can restore that same draft without a content change.
    if (generated) {
      await tx
        .update(schema.issueDraftRuns)
        .set({ lifecycle: 'active' })
        .where(eq(schema.issueDraftRuns.runId, generated.runId));
    }
    const row = await this.transition(tx, current, {
      to: 'review',
      type: 'submitted',
      actorId: adminId,
      payload: {
        approvalId: request.id,
        leadCloseGapMinutes,
        version: current.contentVersion,
      } satisfies MarketSubmittedPayload,
      at: now,
      set: { leadCloseGapMinutes, priceProtectionTicks },
    });
    await tx.insert(schema.adminActions).values({
      adminId,
      type: 'market_submit',
      targetType: 'market',
      targetId: id,
      payload: { approvalId: request.id, after: snapshot(row, tags, sources), ...markOf(mark) },
      createdAt: now,
    });
    // #402 (ADR-0224): the run of the version submitted, at the gap and 가격 보호 폭 the submission
    // stored — a record; an error refuses the approval, not the submission (the approval runs the
    // checks again on the version it approves).
    await recordValidationRun(tx, row, {
      occasion: 'submission',
      checks: validateMarket(
        input,
        now.getTime(),
        seedFindings ?? (await reviewFindings(tx, current, sources, probed)).extra,
      ),
      warningReason: null,
      by: adminId,
      at: now,
    });
    return { row, request, tags, sources };
  }

  /**
   * 승인 (#78; #172 items 4·5): review → scheduled. First the 내용 버전 the admin's screen read
   * (#399, ADR-0220; N07 §4.3 '최신 버전을 승인'): anything but the market's current one is refused
   * on `version`, REVIEW_VERSION_NOT_LATEST — whatever the status, so an admin whose screen is
   * behind another's edit is told the content changed. Then anything but REVIEW is refused naming
   * `status` — so of an approval and another write at once, the second finds what the first left.
   * Then the request the admin reviewed, which must still be the pending one
   * (`assertReviewedRequest`: a market sent back and submitted again is a new request) — and, a
   * seed batch's (ADR-0213), still pinning the market's liquidity version (#404, ADR-0226 I-9:
   * refused on `requestId`, SEED_OPENING_BATCH_REVIEW, else the open's allocation would refuse the
   * market for good) — then, sent, the stored scheduled open the screen read
   * (`expectedScheduledOpenAt`, #404, ADR-0226 I-6: an edit in REVIEW moves it without a new 내용
   * 버전; another is refused on it, SCHEDULED_OPEN_MOVED, so a 예약 default read before never puts
   * the old instant back) — then the open-items check again at the gap the submission stored — a
   * category hidden since refuses it (OPEN_ITEMS_MISSING) — and a close still ahead (`closeAt`).
   * Then the 자동 검증 of the version approved at the decision instant (#402, ADR-0224; M15-D9): an
   * error refuses the approval whatever is sent (MARKET_VALIDATION_FAILED — past the checks above,
   * a 사건 기한 passed or at or before the scheduled open: a missing source address is
   * OPEN_ITEMS_MISSING first, and a passed announcement a passed close, as the lead close puts the
   * close before it), a warning without a 경고 무시 사유 refuses it on `warningReason`
   * (WARNING_REASON_REQUIRED), and the run is stored (`market_validation_runs`) with the reason of
   * its warnings. The checklist — the three items of meaning since #402 — was complete when the
   * body parsed (VALIDATION_ERROR on `checklist` before anything is read); the `approved` event and
   * `market_approve` keep it in MARKET_REVIEW_CHECKLIST order, with the request and the reason the
   * request's decision keeps too, and the record of N07 §4.3 (MarketApprovedPayload): the approved
   * version, its author (the creator), the one the market's previous approval approved, the items
   * the versions between changed and the admins who made them (`approvedContentChanges`; null
   * where an edit from before #399 left them unrecorded), and the run with the warnings it passed
   * and their reason (#402). Any one admin approves — the creator,
   * an editor and the submitter too (ADR-0219, N07 §4.3: the review is one admin's,
   * ONE_ADMIN_APPROVAL_KINDS; they stay a record in `AdminMarket.review` and the 검수 기록);
   * ApprovalService still refuses a non-admin (FORBIDDEN) and a request decided or retracted
   * already.
   *
   * 공개 방식 (#404, ADR-0226; M15-D11 '승인할 때 즉시 또는 예약 시각을 고름'): the body's
   * `openTiming` chooses the market's scheduled open, written with the transition and recorded in
   * the `approved` event and `market_approve` (`openTiming`, `scheduledOpenAt`):
   * - `immediate` 즉시: the decision instant. The approval opens nothing itself: the `market.open`
   *   job registered at that instant runs at once after COMMIT, and the worker's per-minute scan
   *   opens it if the job is lost (ADR-0100) — the plan's '다음 개장 스캔'. Its order and dates are
   *   the 자동 검증's (a close in the decision's minute is a `timeOrder` error, a date passed a
   *   `knownResultByDate` one).
   * - `scheduled` 예약: the body's `scheduledOpenAt`, refused on `scheduledOpenAt` at or before the
   *   decision instant (SCHEDULED_OPEN_NOT_AHEAD: 즉시 is the choice for now), at or after the
   *   close in whole minutes (`assertTimeOrder`, as the reschedule) and at or after the 사건 기한 or
   *   the announcement (OPEN_AFTER_KNOWN_RESULT, `knownResultDates`, as the reschedule); the
   *   worker opens it then.
   * - Absent (the seed opening's bulk approval, ADR-0213, and an API caller from before #404): the
   *   stored scheduled open, as before — a market with none is refused on `openTiming`,
   *   OPEN_TIMING_REQUIRED, before anything is decided. Approved at or after it, the market opens
   *   in the same transaction at the decision instant (#21, ADR-0100; ADR-0093 decision 2 #172
   *   item 6 '승인하는 즉시 연다'): `openScheduledMarket` — the `opened` event after the `approved`
   *   one, its actor the approving admin and its source `approval`, `open_at` that instant. The
   *   answer is then the OPEN market; the `market_approve` record and the `opened` event say who
   *   opened it, so it has no record of its own.
   * The 자동 검증 reads the scheduled open the approval leaves. After COMMIT, `market:status` once,
   * with the status the approval left and its last key — SCHEDULED is public too (#173 item 12) —
   * and the jobs: `market.close` at the close (locked from here on; registered before the open it
   * is harmless, since the worker closes only an open market) and, unless the approval opened it,
   * `market.open` at the scheduled open (at once for one already come).
   */
  async approve(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<ApproveMarketReviewBody>,
    chunkResults?: UrlResults,
  ): Promise<AdminMarket> {
    const probed = chunkResults ?? (await probeMarket(this.db, this.probe, id));
    const result = await this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      // The content first (#399, ADR-0220): a screen that read another version is told so, the
      // status it then has notwithstanding.
      if (body.version !== current.contentVersion) {
        throw fieldError(
          'version',
          `The market is at content version ${String(current.contentVersion)}`,
          REVIEW_VERSION_NOT_LATEST,
        );
      }
      if (current.status !== 'review') throw wrongStatus(current.status);
      const request = await pendingReview(tx, id);
      await assertReviewedRequest(tx, id, request, body.requestId);
      // #404 (ADR-0226 I-9): a seed batch's request pins the liquidity version its prepare
      // recorded, which the open's allocation checks. `setLiquidity` leaves no other behind it in
      // REVIEW; one found anyway is refused before anything is decided, never approved to stay
      // 개장 예정 and unopened.
      const pin = await pendingBatchPin(tx, id);
      if (
        pin !== null &&
        pin.liquidityVersion !== null &&
        pin.liquidityVersion !== current.currentLiquidityVersion
      ) {
        throw fieldError(
          'requestId',
          'The request pins a liquidity version the market no longer has',
          SEED_OPENING_BATCH_REVIEW,
        );
      }
      // #404 (ADR-0226 I-6): the stored scheduled open the screen read, under the market lock — an
      // edit in REVIEW moves it without a new 내용 버전, which `version` would have caught.
      if (
        body.expectedScheduledOpenAt !== undefined &&
        !sameTimeItem(
          'scheduledOpenAt',
          body.expectedScheduledOpenAt,
          current.scheduledOpenAt?.toISOString() ?? null,
        )
      ) {
        throw fieldError(
          'expectedScheduledOpenAt',
          'The scheduled open moved since the screen read it',
          SCHEDULED_OPEN_MOVED,
        );
      }
      // #404 (M15-D11): with no scheduled open stored, the approval chooses one.
      if (body.openTiming === undefined && current.scheduledOpenAt === null) {
        throw fieldError(
          'openTiming',
          'A market with no scheduled open is approved with an open timing',
          OPEN_TIMING_REQUIRED,
        );
      }
      const generated = await editableGeneration(tx, current);
      if (generated) {
        const refusal = await stageRefusal(tx, generated.issueId, current);
        if (refusal) return refusal;
      }
      if (
        generated?.pendingTags &&
        !matchesPendingTags(generated.pendingTags, body.generatedTags)
      ) {
        throw generationChanged();
      }
      let tags = generated?.pendingTags ?? (await marketTagNames(tx, id));
      const sources = await readMarketSources(tx, id);
      const category = await readCategorySelectability(tx, current.categoryId);
      const input = assertOpenItems(
        current,
        tags,
        sources,
        category,
        current.leadCloseGapMinutes,
        current.priceProtectionTicks,
      );
      // Check queued authorizations while the request is still pending. This
      // market lock also serializes admission and publication of the result.
      const findings = await reviewFindings(tx, current, sources, probed);
      if (findings.semanticReview?.status === 'pending') {
        throw fieldError(
          'version',
          'The requested review is still pending',
          SEMANTIC_REVIEW_PENDING,
        );
      }
      const decided = await this.approvals.approve(adminId, request.id, body.reason, tx);
      const now = decisionInstant(decided);
      assertFutureCloseAt(current.closeAt, now);
      // #404 (ADR-0226; M15-D11): the scheduled open the approval leaves — the decision instant
      // (즉시), the one chosen (예약), or the stored one.
      const scheduledOpenAt = approvedOpen(body, current, now);
      // #402 (ADR-0224; M15-D9): the 자동 검증 of the version approved, at the decision instant and
      // the scheduled open the approval leaves. An error refuses whatever reason is sent; a
      // warning passes with a 경고 무시 사유 only.
      const checks = validateMarket(
        { ...input, scheduledOpenAt: scheduledOpenAt?.toISOString() ?? null },
        now.getTime(),
        findings.extra,
      );
      if (validationResult(checks) === 'errors') throw validationFailed(checks);
      const failedWarnings = failedChecks(checks, 'warning');
      const warningReason = failedWarnings.length === 0 ? null : (body.warningReason ?? null);
      // These findings can change without a version bump. A reason written
      // before a link broke or another draft appeared cannot cover it silently.
      const unseen = failedWarnings.some(
        ({ check, details }) =>
          liveFindings.has(check) &&
          !body.acknowledgedFindings?.some(
            (seen) => seen.check === check && details.every((item) => seen.details.includes(item)),
          ),
      );
      const known = failedWarnings.some(({ check }) => check === 'claudeResultKnown');
      const resultUnconfirmedReason = known ? (body.resultUnconfirmedReason ?? null) : null;
      const missing: string[] = [];
      if (failedWarnings.length > 0 && (warningReason === null || unseen))
        missing.push('warningReason');
      if (known && !body.resultUnconfirmed) missing.push('resultUnconfirmed');
      if (known && resultUnconfirmedReason === null) missing.push('resultUnconfirmedReason');
      if (missing.length > 0) throw new ApprovalWarningRefusal(failedWarnings, missing);
      if (generated?.pendingTags) {
        tags = await linkTags(tx, id, generated.pendingTags);
        if (!matchesPendingTags(tags, body.generatedTags)) throw generationChanged();
        await tx
          .update(schema.issueDraftRuns)
          .set({ pendingTags: null })
          .where(eq(schema.issueDraftRuns.runId, generated.runId));
      }
      const validationRunId = await recordValidationRun(tx, current, {
        occasion: 'approval',
        checks,
        warningReason,
        resultUnconfirmedReason,
        by: adminId,
        at: now,
      });
      // What changed to the approved version since the market's last approval, if any (a market
      // sent back from SCHEDULED, edited and approved again), else since version 1 — unrecorded
      // (null) where an edit from before #399 falls in between.
      const changes = await approvedContentChanges(tx, id, current.contentVersion);
      // M15-D40 '담당자는 승인한 관리자로 채운다' (#401, ADR-0222): a market with no 담당 관리자 — a
      // seed draft or one from before #401; a new-path draft without one was refused above — is
      // given the approving admin, an admin as the approval just checked.
      const namedAdmin = current.assignedAdminId === null ? adminId : null;
      const detail = {
        approvalId: request.id,
        checklist: MARKET_REVIEW_CHECKLIST.filter((item) => body.checklist.includes(item)),
        reason: body.reason,
        version: current.contentVersion,
        // The 작성자 (N07 §4.3): the creator, who wrote version 1.
        authorId: current.createdBy,
        sinceVersion: changes.sinceVersion,
        changedItems: changes.changedItems,
        editorIds: changes.editorIds,
        ...(namedAdmin === null ? {} : { assignedAdminId: namedAdmin }),
        validationRunId,
        warnings: failedWarnings.map(({ check }) => check as MarketValidationWarningCheck),
        warningReason,
        ...(resultUnconfirmedReason === null
          ? {}
          : { resultUnconfirmed: true, resultUnconfirmedReason }),
        ...(body.openTiming === undefined || scheduledOpenAt === null
          ? {}
          : { openTiming: body.openTiming, scheduledOpenAt: scheduledOpenAt.toISOString() }),
      } satisfies MarketApprovedPayload;
      const scheduled = await this.transition(tx, current, {
        to: 'scheduled',
        type: 'approved',
        actorId: adminId,
        payload: detail,
        at: now,
        set: {
          ...(namedAdmin === null ? {} : { assignedAdminId: namedAdmin }),
          ...(body.openTiming === undefined ? {} : { scheduledOpenAt }),
        },
      });
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_approve',
        targetType: 'market',
        targetId: id,
        payload: generated?.pendingTags ? { ...detail, generatedTags: tags } : detail,
        createdAt: now,
      });
      // An approval that chose its open timing (#404) opens nothing itself: the worker does, at
      // the instant it chose (at once after COMMIT for 즉시). One that kept the stored instant
      // opens the market now when that has come (#21, ADR-0100).
      const opening =
        body.openTiming === undefined
          ? await this.openIfDue(tx, scheduled, now, adminId, 'approval')
          : null;
      return {
        market: await this.toAdminMarket(tx, opening ?? scheduled, tags, sources),
        now,
        closeAt: scheduled.closeAt,
        openJobAt: opening ? null : scheduled.scheduledOpenAt,
      };
    });
    if (result instanceof AppError) throw result;
    const { market, now, closeAt, openJobAt } = result;
    await Promise.all([
      this.publishStatus(market),
      this.jobs.scheduleClose(id, closeAt, now),
      openJobAt ? this.jobs.scheduleOpen(id, openJobAt, now) : undefined,
      market.status === 'open' ? this.jobs.refreshMarketMaker(id, 1n) : undefined,
    ]);
    return market;
  }

  /**
   * 반려 (#78; #173 item 1, #172 item 4): review → draft, with one of MARKET_REJECT_REASONS and the
   * description the creator reads in the 검수 기록. Refused as the approval is: `status`, then the
   * request the admin reviewed (`assertReviewedRequest`); nothing else is asked, and any one admin
   * rejects, the submitter too (ADR-0219). Rejects the request
   * with the description as its reason and clears the stored lead-close gap: the draft is checked
   * again against the setting in force at its next submission. Not public before or after: nothing
   * is published.
   */
  async reject(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<RejectMarketReviewBody>,
  ): Promise<AdminMarket> {
    return this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      if (current.status !== 'review') throw wrongStatus(current.status);
      const request = await pendingReview(tx, id);
      await assertReviewedRequest(tx, id, request, body.requestId);
      const decided = await this.approvals.reject(adminId, request.id, body.reason, tx);
      const now = decisionInstant(decided);
      const detail = {
        approvalId: request.id,
        rejectReason: body.rejectReason,
        reason: body.reason,
      } satisfies MarketRejectedPayload;
      const row = await this.transition(tx, current, {
        to: 'draft',
        type: 'rejected',
        actorId: adminId,
        payload: detail,
        at: now,
        set: { leadCloseGapMinutes: null },
      });
      await tx
        .update(schema.issueDraftRuns)
        .set({ lifecycle: 'rejected' })
        .where(eq(schema.issueDraftRuns.marketId, id));
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_reject',
        targetType: 'market',
        targetId: id,
        payload: detail,
        createdAt: now,
      });
      const tags = await marketTagNames(tx, id);
      return await this.toAdminMarket(tx, row, tags, await readMarketSources(tx, id));
    });
  }

  /**
   * 되돌리기 (#78; #172 item 6): review or scheduled → draft, by any admin — the creator, an editor
   * and the submitter too — with a reason, so the market can be edited and reviewed again. Any
   * other status is refused naming `status`. In REVIEW the pending request ends: the submitter's
   * own 되돌리기 retracts it, anyone else's rejects it with the 되돌리기's reason, so the request
   * records who ended it and why. In SCHEDULED the approved request stays as decided. The
   * `reverted` event and `market_revert` name that request; the stored lead-close gap is cleared,
   * as a 반려 clears it. A SCHEDULED market whose close passed before it opened is sent back here
   * too: the open skips it (`close_passed`), and #172 item 6 has an admin fix its times as a draft
   * (#21, ADR-0100). After COMMIT, when it left SCHEDULED, `market:status` with `draft` — a
   * viewer's detail refetches and finds the market gone (404), and a list drops it on its next
   * read — and the approval's jobs cancelled: `market.open` at the scheduled open and
   * `market.close` at the close, which the 되돌리기 leaves as they were. Hygiene, as an early close's
   * cancel (MarketPauseService): either job finds a draft under the market lock and skips it.
   *
   * A seed 개장 예정 market (ADR-0210; `isSeedScheduledMarket`, its status event the seed's own) has
   * no approval to name: it is taken back all the same, `approvalId` null in the `reverted` event
   * and `market_revert` — the way an admin opens one, through its settings as a draft and a new
   * review. Any other SCHEDULED market with no approved review is a broken record, refused as
   * INTERNAL. The seed registered no job for it, so the cancels find none.
   */
  async revert(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<RevertMarketBody>,
  ): Promise<AdminMarket> {
    const { market, from, registered } = await this.db.transaction(async (tx) => {
      const reverted = await this.revertIn(tx, adminId, id, body);
      const tags = await marketTagNames(tx, id);
      const sources = await readMarketSources(tx, id);
      return {
        market: await this.toAdminMarket(tx, reverted.row, tags, sources),
        from: reverted.from,
        registered: reverted.registered,
      };
    });
    if (from === 'scheduled') {
      await Promise.all([
        this.publishStatus(market),
        registered.scheduledOpenAt
          ? this.jobs.cancelOpen(id, registered.scheduledOpenAt)
          : undefined,
        this.jobs.cancelClose(id, registered.closeAt),
      ]);
    }
    return market;
  }

  /**
   * `revert`'s work inside the caller's transaction, answering the draft, the status it left and
   * the instants the approval's jobs were registered under (the caller cancels them after COMMIT).
   * The seed opening's prepare (ADR-0213) takes a seed 개장 예정 market back through it as its
   * first step, `mark` naming its batch in the `market_revert` record.
   */
  private async revertIn(
    tx: Tx,
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<RevertMarketBody>,
    mark?: SeedOpeningMark,
  ): Promise<{
    row: MarketRow;
    from: MarketStatus;
    registered: { scheduledOpenAt: Date | null; closeAt: Date };
  }> {
    await lockMarket(tx, id);
    const current = await lockedMarketRow(tx, id);
    const from = current.status;
    if (from !== 'review' && from !== 'scheduled') throw wrongStatus(from);
    let approvalId: string | null;
    let now: Date;
    if (from === 'review') {
      const request = await pendingReview(tx, id);
      const ended =
        request.requestedBy.id === adminId
          ? await this.approvals.retract(adminId, request.id, tx)
          : await this.approvals.reject(adminId, request.id, body.reason, tx);
      approvalId = request.id;
      now = ended.retractedAt ?? decisionInstant(ended);
    } else {
      // ADR-0210: the seed's 개장 예정 market was never reviewed — no approval to name.
      const seed = await isSeedScheduledMarket(tx, current);
      const approved = seed ? null : await approvedReviewRequestId(tx, id);
      if (!seed && approved === null) {
        throw new AppError('INTERNAL', { message: `Scheduled market ${id} has no approval` });
      }
      approvalId = approved;
      // After the market lock (clock.ts): no request step reads the clock here.
      now = await clockTimestamp(tx);
    }
    const detail = { approvalId, reason: body.reason } satisfies MarketRevertedPayload;
    const row = await this.transition(tx, current, {
      to: 'draft',
      type: 'reverted',
      actorId: adminId,
      payload: detail,
      at: now,
      set: { leadCloseGapMinutes: null },
    });
    await tx.insert(schema.adminActions).values({
      adminId,
      type: 'market_revert',
      targetType: 'market',
      targetId: id,
      payload: { ...detail, from, ...markOf(mark) },
      createdAt: now,
    });
    return {
      row,
      from,
      // The instants the approval (or a reschedule) registered the jobs under.
      registered: { scheduledOpenAt: current.scheduledOpenAt, closeAt: current.closeAt },
    };
  }

  /**
   * 승인 해제 (#404, ADR-0226; N07 §4.3 '승인 후 변경되면 승인을 해제하고 다시 검토한다', M15-D10): an
   * approved SCHEDULED market an edit is about to change — its 내용 버전 items (`updateIn`) or its
   * liquidity (`setLiquidityIn`) — goes back to REVIEW before the edit is written, in the edit's
   * transaction, under the market lock and the row lock the caller holds: a new `market_review`
   * request requested by the editing admin (reason MARKET_REVIEW_RELEASE_REASON, payload `{title,
   * version}` naming the version the edit makes, as a submission's names the one it submits), then
   * SCHEDULED → REVIEW with an `approval_released` event (MarketApprovalReleasedPayload, with the
   * edit's reason — ADR-0226 I-10) at the request's instant, which the edit's writes take as
   * theirs. The new request pins no liquidity version, as a submission one by one does: the next
   * approval checks the version current then (#399). The released request stays approved
   * — the record of what was approved — and the lead-close gap and the 가격 보호 폭 the submission
   * stored stay, which the next approval checks with. No ledger row and no treasury change: the
   * bot's allocation is made at the open alone (`allocateMarketMakerInitial`), so a SCHEDULED
   * market holds none, as a 되돌리기 finds it. The caller refuses a seed 개장 예정 market first (it
   * has no approval); any other SCHEDULED market with no approved review is a broken record,
   * refused as INTERNAL, as the 되돌리기 refuses it. After COMMIT the caller publishes REVIEW and
   * cancels the jobs registered under `registered`, as the 되돌리기 does.
   */
  private async releaseApproval(
    tx: Tx,
    adminId: string,
    current: MarketRow,
    edit: { title: string; changedItems: ContentVersionItem[]; reason: string },
  ): Promise<ReleasedApproval> {
    const releasedApprovalId = await approvedReviewRequestId(tx, current.id);
    if (releasedApprovalId === null) {
      throw new AppError('INTERNAL', { message: `Scheduled market ${current.id} has no approval` });
    }
    // Nothing edits a SCHEDULED market in place, so its version is the one its approval approved,
    // and the edit makes the next.
    const version = current.contentVersion + 1;
    const request = await this.approvals.request(
      {
        kind: MARKET_REVIEW_APPROVAL_KIND,
        targetType: 'market',
        targetId: current.id,
        payload: { title: edit.title, version },
        requestedBy: adminId,
        reason: MARKET_REVIEW_RELEASE_REASON,
      },
      tx,
    );
    const at = request.requestedAt;
    await this.transition(tx, current, {
      to: 'review',
      type: 'approval_released',
      actorId: adminId,
      payload: {
        approvalId: request.id,
        releasedApprovalId,
        releasedVersion: current.contentVersion,
        version,
        changedItems: edit.changedItems,
        reason: edit.reason,
        leadCloseGapMinutes: current.leadCloseGapMinutes,
      } satisfies MarketApprovalReleasedPayload,
      at,
    });
    return {
      at,
      approvalId: request.id,
      releasedApprovalId,
      // The instants the approval (or a reschedule) registered the jobs under.
      registered: { scheduledOpenAt: current.scheduledOpenAt, closeAt: current.closeAt },
    };
  }

  /**
   * 예정 개장 시각 변경 (#78; #172 item 6, ADR-0093 decision 3 '#78 수정 기록의 사유' and '#21 앞당긴
   * 개장'): a SCHEDULED market's scheduled open moved without a new review, by any admin, with a
   * reason — the one change the review's lock lets through (ADR-0099 takes it from ADR-0098 결과 5's
   * #21). Any other status is refused naming `status`; a close already passed is refused as the
   * approval refuses it (`closeAt`, 'must be in the future'): #172 item 6 sends such a market back
   * to a draft to fix its times and be reviewed again. The stored instant again is VALIDATION_ERROR
   * on `scheduledOpenAt`, 'unchanged'; an instant at or after the close in whole minutes is the
   * order refusal the PATCH gives (`assertTimeOrder`: both ends, `scheduledOpenAt` first), the
   * only rule the scheduled open is an end of. Then the dates (#402, ADR-0224; M15-D9): an open
   * the 사건 기한 or the announcement comes at or before in whole minutes, or one asked for after
   * either has passed, is VALIDATION_ERROR on `scheduledOpenAt`, OPEN_AFTER_KNOWN_RESULT
   * (`knownResultDates`) — a result known by date, which no reason opens. An `open_rescheduled`
   * event (no status change, as `rules_edited`) and `market_reschedule`, each `{before, after,
   * reason}`; its admin is shown as an editor in a later review cycle (`marketEditors`, a record
   * since ADR-0219).
   *
   * An instant at or before now is allowed, and opens the market in the same transaction (#21,
   * ADR-0100): there is no early-open action — to open sooner an admin moves the scheduled open
   * earlier (decision 3 '#21 앞당긴 개장'). `openScheduledMarket` writes the `opened` event after the
   * `open_rescheduled` one, its actor the admin and its source `reschedule`, and the answer is the
   * OPEN market. After COMMIT `market:status`: the OPEN status with the `opened` event's key, or —
   * still SCHEDULED — the status and key unchanged, as an edit of an open market republishes it, so
   * a viewer refetches the time. The open job moves with the instant: the one under the old
   * scheduled open is cancelled, and one under the new instant registered unless the market opened.
   *
   * A seed 개장 예정 market (ADR-0210; `isSeedScheduledMarket`) is refused as VALIDATION_ERROR on
   * `status`, 'seed scheduled': nothing reviewed it, so a scheduled open would open it on the
   * seed's word alone (it has no liquidity setting either, which the open would refuse). It opens
   * after 되돌리기, its settings as a draft and a new review.
   */
  async reschedule(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<RescheduleMarketOpenBody>,
  ): Promise<AdminMarket> {
    const { market, now, before, openJobAt } = await this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      if (current.status !== 'scheduled') throw wrongStatus(current.status);
      if (await isSeedScheduledMarket(tx, current)) throw seedScheduledRefused();
      // After the market lock (clock.ts): the change sorts after whatever committed meanwhile.
      const now = await clockTimestamp(tx);
      assertFutureCloseAt(current.closeAt, now);
      const stored: MarketTimeItems = {
        ...timesOf(current),
        closeAt: current.closeAt.toISOString(),
      };
      const times = withTimes(stored, { scheduledOpenAt: body.scheduledOpenAt });
      if (sameTimeItem('scheduledOpenAt', times.scheduledOpenAt, stored.scheduledOpenAt)) {
        throw fieldError('scheduledOpenAt', 'The scheduled open is unchanged', 'unchanged');
      }
      assertTimeOrder(
        { ...times, eventDeadline: current.eventDeadline?.toISOString() ?? null },
        new Set(['scheduledOpenAt']),
      );
      // #402 (ADR-0224; M15-D9 '날짜로 확인되는 결과 선공개(사건 기한·발표 시각 경과)'): no open the
      // 사건 기한 or the announcement comes at or before, nor one after either has passed — the
      // approval checked the open it approved, and this is the earlier gate for a new one. Since
      // #406 the open checks the dates again before it opens and holds the market (ADR-0228 결정 1,
      // `known_result_by_date`).
      const known = knownResultDates(
        {
          eventDeadline: current.eventDeadline?.toISOString() ?? null,
          scheduledAnnouncementAt: times.scheduledAnnouncementAt,
          scheduledOpenAt: times.scheduledOpenAt,
        },
        now.getTime(),
      );
      if (known.length > 0) {
        throw fieldError(
          'scheduledOpenAt',
          `The dates show the result known by the open: ${known.join(', ')}`,
          OPEN_AFTER_KNOWN_RESULT,
        );
      }
      const [moved] = await tx
        .update(schema.markets)
        .set({ scheduledOpenAt: new Date(body.scheduledOpenAt), updatedAt: now })
        .where(eq(schema.markets.id, id))
        .returning();
      if (!moved) throw new AppError('INTERNAL', { message: 'Market update failed' });
      // `before` is null only for a SCHEDULED market written outside the review (a test factory's).
      const detail = {
        before: stored.scheduledOpenAt,
        after: times.scheduledOpenAt,
        reason: body.reason,
      };
      await tx.insert(schema.marketEvents).values({
        marketId: id,
        type: 'open_rescheduled',
        actorId: adminId,
        payload: detail,
        createdAt: now,
      });
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_reschedule',
        targetType: 'market',
        targetId: id,
        payload: detail,
        createdAt: now,
      });
      const opened = await this.openIfDue(tx, moved, now, adminId, 'reschedule');
      const tags = await marketTagNames(tx, id);
      const sources = await readMarketSources(tx, id);
      return {
        market: await this.toAdminMarket(tx, opened ?? moved, tags, sources),
        now,
        before: current.scheduledOpenAt,
        openJobAt: opened ? null : moved.scheduledOpenAt,
      };
    });
    await Promise.all([
      this.publishStatus(market),
      before ? this.jobs.cancelOpen(id, before) : undefined,
      openJobAt ? this.jobs.scheduleOpen(id, openJobAt, now) : undefined,
      market.status === 'open' ? this.jobs.refreshMarketMaker(id, 1n) : undefined,
    ]);
    return market;
  }

  /**
   * 가격 보호 폭의 개장 뒤 변경 (#119, ADR-0112; ADR-0107 결정 1 #177 2항, the #172 item 14 precedent
   * of `reschedule`): an OPEN or PAUSED market's width in ticks, by one admin with a reason. Any
   * other status is refused naming `status` (a draft keeps the width it copied at its creation,
   * one with none takes the setting's at the submission; from the review to the open it is fixed);
   * the stored value again is VALIDATION_ERROR on `priceProtectionTicks`, 'unchanged'. A market
   * with none (submitted before #119) takes one here, `before` null. A `price_protection_changed`
   * event (no status change) and `market_price_protection_change`, each `{before, after, reason}`.
   * Applies to the orders taken after it — the intake reads the width under the same market lock —
   * never to resting ones, which keep the limit they were taken at. Nothing is published: no member
   * sees the width, and the book is unchanged — a quote taken before it (#179) differs from the
   * fill, as ADR-0114 결정 3 lists.
   */
  async changePriceProtection(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<ChangePriceProtectionBody>,
  ): Promise<AdminMarket> {
    return this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      if (current.status !== 'open' && current.status !== 'paused') {
        throw wrongStatus(current.status);
      }
      if (current.priceProtectionTicks === body.priceProtectionTicks) {
        throw fieldError(
          'priceProtectionTicks',
          'The price protection width is unchanged',
          'unchanged',
        );
      }
      // After the market lock (clock.ts): the change sorts after whatever committed meanwhile.
      const now = await clockTimestamp(tx);
      const [changed] = await tx
        .update(schema.markets)
        .set({ priceProtectionTicks: body.priceProtectionTicks, updatedAt: now })
        .where(eq(schema.markets.id, id))
        .returning();
      if (!changed) throw new AppError('INTERNAL', { message: 'Market update failed' });
      const detail = {
        before: current.priceProtectionTicks,
        after: body.priceProtectionTicks,
        reason: body.reason,
      };
      await tx.insert(schema.marketEvents).values({
        marketId: id,
        type: 'price_protection_changed',
        actorId: adminId,
        payload: detail,
        createdAt: now,
      });
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_price_protection_change',
        targetType: 'market',
        targetId: id,
        payload: detail,
        createdAt: now,
      });
      const tags = await marketTagNames(tx, id);
      const sources = await readMarketSources(tx, id);
      return await this.toAdminMarket(tx, changed, tags, sources);
    });
  }

  /**
   * 담당 관리자 변경 (#401, ADR-0222; M15-D14 '승인 뒤에는 사유와 함께 재승인 없이 바꾸고'): a market
   * past its draft names another 담당 관리자, by one admin with a reason — in every status but the
   * draft, whose form names it (`update`). The new one must hold the admin role now
   * (`assertAssignableAdmin`); the one the screen shows again (`readAssignedAdmin`: the stored
   * one, or a market's last approver when it stores none) is VALIDATION_ERROR on
   * `assignedAdminId`, ASSIGNED_ADMIN_UNCHANGED. Writes the column and
   * `market_assigned_admin_change` `{before, beforeSource, after, reason}` — no market event, no 내용
   * 버전, no new review: the approval stands (M15-D10 leaves the 담당자 out of the versioned content,
   * ADR-0220 I-11). Nothing is published: no member sees it.
   */
  async changeAssignedAdmin(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<ChangeMarketAssignedAdminBody>,
  ): Promise<AdminMarket> {
    return this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      if (current.status === 'draft') throw wrongStatus(current.status);
      const shown = await readAssignedAdmin(tx, current);
      if (shown?.id === body.assignedAdminId) {
        throw fieldError(
          'assignedAdminId',
          'The assigned admin is unchanged',
          ASSIGNED_ADMIN_UNCHANGED,
        );
      }
      await assertAssignableAdmin(tx, body.assignedAdminId);
      // After the market's lock and the roles' (clock.ts): it sorts after what committed meanwhile.
      const now = await clockTimestamp(tx);
      const [changed] = await tx
        .update(schema.markets)
        .set({ assignedAdminId: body.assignedAdminId, updatedAt: now })
        .where(eq(schema.markets.id, id))
        .returning();
      if (!changed) throw new AppError('INTERNAL', { message: 'Market update failed' });
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_assigned_admin_change',
        targetType: 'market',
        targetId: id,
        payload: {
          before: shown?.id ?? null,
          beforeSource: shown?.source ?? null,
          after: body.assignedAdminId,
          reason: body.reason,
        } satisfies MarketAssignedAdminChangePayload,
        createdAt: now,
      });
      const tags = await marketTagNames(tx, id);
      const sources = await readMarketSources(tx, id);
      return await this.toAdminMarket(tx, changed, tags, sources);
    });
  }

  /**
   * '결과 선공개 의심' 보류 (#406, ADR-0228; M15-D12 '관리자 1인이 사유와 함께 거는 '결과 선공개
   * 의심' 보류'): one admin holds a market in REVIEW or SCHEDULED from opening, with a reason —
   * the market's `known_result_hold_set` event and `market_known_result_hold_set`, each `{reason,
   * source: 'admin'}`. No status, version or approval changes: the open finds it under the same
   * market lock and leaves the market SCHEDULED (`known_result_hold`), shown to admins as '공개
   * 보류: 결과 선공개 의심' (members keep seeing 개장 예정). Any other status is refused on `status`,
   * and a seed 개장 예정 market (ADR-0210, `isSeedScheduledMarket`) on `status`, 'seed scheduled',
   * as its reschedule is: it never opens as it is, and a review event would make the screens read
   * it as an approved one (`isSeedScheduled`, web); a hold already active on `knownResultHold`,
   * KNOWN_RESULT_HOLD_ACTIVE. Nothing is published.
   */
  async setKnownResultHold(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<SetKnownResultHoldBody>,
  ): Promise<AdminMarket> {
    return this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      if (!(KNOWN_RESULT_HOLD_SET_STATUSES as readonly MarketStatus[]).includes(current.status)) {
        throw wrongStatus(current.status);
      }
      if (current.status === 'scheduled' && (await isSeedScheduledMarket(tx, current))) {
        throw seedScheduledRefused();
      }
      if ((await readKnownResultHold(tx, id)) !== null) {
        throw fieldError('knownResultHold', 'A hold is active already', KNOWN_RESULT_HOLD_ACTIVE);
      }
      // After the market lock (clock.ts): the hold sorts after whatever committed meanwhile.
      const now = await clockTimestamp(tx);
      const payload = {
        reason: body.reason,
        source: 'admin',
      } satisfies MarketKnownResultHoldSetPayload;
      await tx.insert(schema.marketEvents).values({
        marketId: id,
        type: 'known_result_hold_set',
        actorId: adminId,
        payload,
        createdAt: now,
      });
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_known_result_hold_set',
        targetType: 'market',
        targetId: id,
        payload,
        createdAt: now,
      });
      const tags = await marketTagNames(tx, id);
      const sources = await readMarketSources(tx, id);
      return await this.toAdminMarket(tx, current, tags, sources, now);
    });
  }

  /**
   * Its release (M15-D12 '1인이 해제'): any one admin — the one who set it too — ends the active
   * '결과 선공개 의심' hold with a reason, in any status before the open (a 되돌리기 keeps the hold,
   * ADR-0228 I-4): `known_result_hold_released` and `market_known_result_hold_release`, each
   * `{reason, setBy, setAt}`. It releases that hold alone — a treasury or budget shortfall, the
   * dates, the 승인 버전 are released by no reason (M15-D9, N07 §9). Refused on `status` past the
   * open, on `knownResultHold` (KNOWN_RESULT_HOLD_NOT_ACTIVE) with none active, and on `holdId`
   * (KNOWN_RESULT_HOLD_CHANGED) when the active hold is not the one the screen showed — released
   * and set again meanwhile: the reason was given for that one. After COMMIT a due
   * SCHEDULED market's `market.open` is registered again (best effort, the scan the safety net),
   * so the worker checks it at once rather than at the next minute.
   */
  async releaseKnownResultHold(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<ReleaseKnownResultHoldBody>,
  ): Promise<AdminMarket> {
    const { market, now } = await this.db.transaction(async (tx) => {
      await lockMarket(tx, id);
      const current = await lockedMarketRow(tx, id);
      if (
        !(KNOWN_RESULT_HOLD_RELEASE_STATUSES as readonly MarketStatus[]).includes(current.status)
      ) {
        throw wrongStatus(current.status);
      }
      const hold = await readKnownResultHold(tx, id);
      if (hold === null) {
        throw fieldError('knownResultHold', 'No hold is active', KNOWN_RESULT_HOLD_NOT_ACTIVE);
      }
      if (String(hold.eventId) !== body.holdId) {
        throw fieldError(
          'holdId',
          'The active hold is not the one the screen read',
          KNOWN_RESULT_HOLD_CHANGED,
        );
      }
      const now = await clockTimestamp(tx);
      const payload = {
        reason: body.reason,
        setBy: hold.setBy,
        setAt: hold.setAt.toISOString(),
      } satisfies MarketKnownResultHoldReleasedPayload;
      await tx.insert(schema.marketEvents).values({
        marketId: id,
        type: 'known_result_hold_released',
        actorId: adminId,
        payload,
        createdAt: now,
      });
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_known_result_hold_release',
        targetType: 'market',
        targetId: id,
        payload,
        createdAt: now,
      });
      const tags = await marketTagNames(tx, id);
      const sources = await readMarketSources(tx, id);
      return { market: await this.toAdminMarket(tx, current, tags, sources, now), now };
    });
    const openAt = market.scheduledOpenAt === null ? null : new Date(market.scheduledOpenAt);
    if (market.status === 'scheduled' && openAt !== null && openAt.getTime() <= now.getTime()) {
      await this.jobs.scheduleOpen(id, openAt, now);
    }
    return market;
  }

  /**
   * Version a market's liquidity settings — the bot's settings and its budget — under the same
   * lock as review and opening: a draft's, a market in REVIEW's (#404, ADR-0226; M15-D10: the
   * next 내용 버전, the pending review as it is) and an approved SCHEDULED market's, whose approval
   * it releases first (`releaseApproval`, M15-D10 '해제 대상은 … 봇 설정·배정 예산', the version's
   * reason the release's) when the body says so (`releaseApproval`, else refused on it,
   * RELEASE_REASON_REQUIRED — ADR-0226 I-10). A market in REVIEW whose request a seed batch
   * opened is refused on `status`, SEED_OPENING_BATCH_REVIEW: the request pins its liquidity
   * version (ADR-0226 I-9). A seed 개장 예정 market is refused on `status`, 'seed scheduled'
   * (ADR-0210); any later status on
   * `status`, as before: after the open the bot's settings change by the approved control
   * (ADR-0128). After COMMIT a release publishes REVIEW and cancels the released approval's jobs,
   * as `update`'s.
   */
  async setLiquidity(
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<SetMarketLiquidityBody>,
  ): Promise<AdminMarket> {
    const probed = await probeMarket(this.db, this.probe, id);
    const { market, released } = await this.db.transaction(async (tx) => {
      const { at, released } = await this.setLiquidityIn(tx, adminId, id, body);
      const market = await this.toAdminMarket(
        tx,
        await lockedMarketRow(tx, id),
        await marketTagNames(tx, id),
        await readMarketSources(tx, id),
        at,
        probed,
      );
      // A liquidity version is the next 내용 버전 (#399): its 자동 검증 run (#402, ADR-0224).
      await recordDraftRun(tx, adminId, market, at);
      return { market, released };
    });
    if (released) {
      await Promise.all([
        this.publishStatus(market),
        released.scheduledOpenAt ? this.jobs.cancelOpen(id, released.scheduledOpenAt) : undefined,
        this.jobs.cancelClose(id, released.closeAt),
      ]);
    }
    return market;
  }

  /**
   * `setLiquidity`'s work inside the caller's transaction, answering the version it recorded and
   * the jobs of the approval it released (#404). The seed opening's prepare (ADR-0213) records
   * version 1 of a reverted seed market through it, `mark` naming its batch in the `market_update`
   * record.
   */
  private async setLiquidityIn(
    tx: Tx,
    adminId: string,
    id: string,
    body: WithoutExpectedAccount<SetMarketLiquidityBody>,
    mark?: SeedOpeningMark,
  ): Promise<{
    version: number;
    at: Date;
    released: ReleasedApproval['registered'] | null;
  }> {
    await lockMarket(tx, id);
    await assertMarketConflictAdmin(tx, adminId);
    const current = await lockedMarketRow(tx, id);
    await editableGeneration(tx, current);
    if (current.status === 'scheduled') {
      if (await isSeedScheduledMarket(tx, current)) throw seedScheduledRefused();
    } else if (current.status !== 'draft' && current.status !== 'review') {
      throw wrongStatus(current.status);
    }
    // #404 (ADR-0226 I-9): a seed batch's request pins the liquidity version its prepare recorded,
    // which the open's allocation checks (`allocateMarketMakerInitial`, migration 0088), and the
    // request is immutable (0021): a new version in REVIEW would leave the market approved and
    // never opened. It changes after 되돌리기, and the market is prepared or submitted again.
    if (current.status === 'review' && (await pendingBatchPin(tx, id)) !== null) {
      throw fieldError(
        'status',
        'A market a seed batch prepared takes no new liquidity version in review',
        SEED_OPENING_BATCH_REVIEW,
      );
    }
    // #404 (ADR-0226 I-10): the body always carries a reason and an approval moves no liquidity
    // version, so a release needs the screen's word that it releases one — a dialog read while the
    // market was in REVIEW never sends it, as the PATCH's review form sends no reason.
    if (current.status === 'scheduled' && body.releaseApproval !== true) {
      throw fieldError(
        'releaseApproval',
        'A save on an approved market must confirm it releases the approval',
        RELEASE_REASON_REQUIRED,
      );
    }
    if (current.currentLiquidityVersion !== body.baseVersion) {
      throw fieldError('baseVersion', 'The liquidity version has changed', 'stale');
    }
    // #404 (M15-D10): an approved market's new liquidity version releases its approval first; the
    // version is then recorded on the market in REVIEW, which the database admits (migration 0093).
    const released =
      current.status === 'scheduled'
        ? await this.releaseApproval(tx, adminId, current, {
            title: current.title,
            changedItems: ['liquidity'],
            reason: body.reason,
          })
        : null;
    const before = await readMarketMakerConfig(tx, id);
    // #410 (ADR-0232): the 'M15 운영 규칙' 표시 is the admin's choice with this version; absent, it
    // is the current version's, and unmarked (today's rules) for a first version (I-2).
    const version = await setMarketLiquidity(tx, {
      marketId: id,
      actorId: adminId,
      baseVersion: body.baseVersion,
      reason: body.reason,
      settings: body.settings,
      ...(body.preset && { preset: body.preset }),
      ...(body.m15Rules === undefined ? {} : { m15Rules: body.m15Rules }),
      // #411 (ADR-0235): a marked version records the supply caps' standard values as they stand.
      registry: this.registry,
    }).catch((error: unknown) => {
      if (error instanceof LiquidityPresetError) presetRefusal(error);
      if (!(error instanceof MarketLiquidityError)) throw error;
      switch (error.code) {
        case 'unchanged':
          throw fieldError('settings', 'The liquidity settings are unchanged', 'unchanged');
        case 'stale':
          throw fieldError('baseVersion', 'The liquidity version has changed', 'stale');
        case 'non_draft':
          throw wrongStatus(current.status);
        case 'forbidden':
          throw new AppError('FORBIDDEN');
        case 'not_found':
          throw new AppError('NOT_FOUND');
      }
    });
    await tx.insert(schema.adminActions).values({
      adminId,
      type: 'market_update',
      targetType: 'market',
      targetId: id,
      payload: {
        liquidity: {
          beforeVersion: before?.version ?? null,
          afterVersion: version.version,
          settings: {
            ...body.settings,
            budgetCoin: serializeCoinAmount(body.settings.budgetCoin),
            maxLossCoin: serializeCoinAmount(body.settings.maxLossCoin),
          },
          m15Rules: version.m15Rules,
          supplyCaps: supplyCapsOf(version),
          trialCap: version.trialCap,
        },
        reason: body.reason,
        // `setMarketLiquidity` made the next 내용 버전 in its UPDATE, under this lock (#399).
        newContentVersion: {
          version: current.contentVersion + 1,
          changedItems: ['liquidity'],
        } satisfies ContentVersionRecord,
        // #404: the approval this version released, the `approval_released` event's twin.
        ...releaseOf(released),
        ...markOf(mark),
      },
      createdAt: version.createdAt,
    });
    return {
      version: version.version,
      at: version.createdAt,
      released: released?.registered ?? null,
    };
  }

  /**
   * 일괄 준비 of one seed market (ADR-0213 결정 3·4; ADR-0227), in ONE transaction: for a seed
   * 개장 예정 market of a seed before ADR-0227 the 되돌리기 (`revertIn`) first, then — for it and
   * for a seed draft alike — the scheduled open (`updateIn`), liquidity version 1
   * (`setLiquidityIn`) and the review submission (`submitIn`): the single routes' own writes,
   * records and refusals, each record naming the batch, so the market is either submitted by this
   * batch or exactly as it was, never a hidden half-prepared draft. Any refusal of a step rolls all
   * of them back and is thrown as that step's.
   *
   * First, under the market lock and the row FOR UPDATE, it decides whether to take the market at
   * all, writing nothing when it does not (`skipped`): `not_found`; a market in REVIEW is
   * `already_prepared` when its pending request is this batch's (a rerun of the chunk), else
   * `not_seed_scheduled`, as is anything neither a seed draft whose content is still the seed's
   * (`isSeedDraftMarket`: its status event the seed's insert, 내용 버전 1, no liquidity version or
   * record of a content edit — one before migration 0089 moved no version — and no scheduled open
   * an admin moved — M15-D40's existing items alone, the seed's exemption; a draft changed since
   * goes through the single review, and the batch's scheduled open never overwrites an admin's) nor
   * the seed's 개장 예정 (`isSeedScheduledMarket`); then `touched` (an approval request of any kind
   * waits on it, `hasPendingMarketRequest`), `close_soon` (the close within
   * SEED_OPENING_MIN_CLOSE_LEAD_MS of the later of now and the scheduled open),
   * `open_items_missing` (the submission's check at that scheduled open, the liquidity counted
   * as entered), `known_result` (the 자동 검증's date error at now and that scheduled open, which
   * no reason passes) and `validation_warnings` (its warnings, which the bulk approval takes no
   * reason for — #402, ADR-0224 결정 6(a), I-7). No `no_approver` since ADR-0227: the preparer may
   * approve (ADR-0219, M15-D40). The category is read FOR SHARE before the shared admin-roles lock
   * the liquidity step takes (`assertMarketConflictAdmin`) — the class's lock order, taken here
   * first so the steps queue on nothing new — and the clock after both.
   *
   * After COMMIT, `market:status` with REVIEW for a market that was 개장 예정, which is public: a
   * viewer's detail refetches and finds it gone and a list drops it. A seed draft was never public:
   * nothing is published, as for the single submission. The seed registered no job.
   */
  async prepareSeedMarket(
    adminId: string,
    marketId: string,
    input: SeedMarketPrepareInput,
    probed: UrlResults,
  ): Promise<SeedMarketPreparation> {
    const { result, row } = await this.db.transaction(
      async (tx): Promise<{ result: SeedMarketPreparation; row: MarketRow | null }> => {
        const skip = (reason: SeedOpeningSkipReason, missingItems: OpenItem[] = []) => ({
          result: { outcome: 'skipped' as const, reason, missingItems },
          row: null,
        });
        await lockMarket(tx, marketId);
        const [current] = await tx
          .select()
          .from(schema.markets)
          .where(eq(schema.markets.id, marketId))
          .limit(1)
          .for('update');
        if (!current) return skip('not_found');
        if (current.status === 'review') {
          const requestId = await pendingBatchReview(tx, marketId, input.batchId);
          return requestId === null
            ? skip('not_seed_scheduled')
            : { result: { outcome: 'already_prepared', requestId }, row: null };
        }
        // A seed draft as the seed inserted it (ADR-0227), or the seed's 개장 예정 (ADR-0210).
        const draft = await isSeedDraftMarket(tx, current);
        if (!draft && !(await isSeedScheduledMarket(tx, current))) {
          return skip('not_seed_scheduled');
        }
        if (await hasPendingMarketRequest(tx, marketId)) return skip('touched');
        const tags = await marketTagNames(tx, marketId);
        const sources = await readMarketSources(tx, marketId);
        const category = await readCategorySelectability(tx, current.categoryId);
        await lockAdminRoles(tx, 'shared');
        const gap = await this.leadCloseGapSetting(tx);
        const ticks = await this.priceProtectionSetting(tx);
        // After every lock this check queued on (clock.ts); each step reads its own after it.
        const now = await clockTimestamp(tx);
        const scheduledOpenAt = new Date(input.scheduledOpenAt);
        if (!seedOpeningCloseLeadOk(current.closeAt, now, scheduledOpenAt)) {
          return skip('close_soon');
        }
        const facts: SeedOpeningMarketFacts = {
          row: current,
          sources,
          tagCount: tags.length,
          categorySelectable: category.found && category.reason === null,
        };
        const missing = seedOpeningMissingItems(facts, scheduledOpenAt, gap, ticks);
        if (missing.length > 0) return skip('open_items_missing', missing);
        // What the bulk approval would refuse it for (#402, ADR-0224 결정 6(a)): a public market
        // is never taken off for an approval this tool cannot make.
        // Under the same market lock preparation changes only timing and liquidity.
        // Use one snapshot of the external findings for the skip and submission.
        const { extra: findings, semanticReview } = await reviewFindings(
          tx,
          current,
          sources,
          probed,
        );
        if (semanticReview?.status === 'pending') return skip('touched');
        const validation = seedOpeningValidation(facts, scheduledOpenAt, now, gap, ticks, findings);
        if (validation.knownResult.length > 0) return skip('known_result');
        if (validation.warnings.length > 0) {
          const { result } = skip('validation_warnings');
          return { row: null, result: { ...result, warnings: validation.warnings } };
        }
        const mark: SeedOpeningMark = { bulkBatchId: input.batchId };
        if (!draft) await this.revertIn(tx, adminId, marketId, { reason: input.reason }, mark);
        await this.updateIn(
          tx,
          adminId,
          marketId,
          { scheduledOpenAt: input.scheduledOpenAt },
          mark,
        );
        await this.setLiquidityIn(
          tx,
          adminId,
          marketId,
          {
            settings: input.settings,
            ...(input.preset && { preset: input.preset }),
            m15Rules: input.m15Rules,
            baseVersion: null,
            reason: input.reason,
          },
          mark,
        );
        const submitted = await this.submitIn(tx, adminId, marketId, probed, mark, findings);
        if (submitted instanceof AppError) throw submitted;
        return {
          result: { outcome: 'prepared', requestId: submitted.request.id },
          // Published when it left the public 개장 예정 alone.
          row: draft ? null : submitted.row,
        };
      },
    );
    if (row) await this.publishStatus(publishedStatusOf(row));
    return result;
  }

  /** `GET /admin/market-reviews` (검수 대기, #78): `listMarketReviews`, the oldest request first. */
  listReviews(query: CursorQuery): Promise<Page<AdminMarketReviewItem>> {
    return listMarketReviews(this.db, query);
  }

  /**
   * Every status, DRAFT and REVIEW included; newest first over (created_at DESC, id DESC). `q`
   * narrows it to the titles holding the term, as the public list's search does (`ILIKE`,
   * wildcards literal): the 관련 시장 picker of the admin detail finds the market to link by it
   * (#65, ADR-0068).
   */
  async list(query: AdminMarketListQuery): Promise<Page<AdminMarketSummary>> {
    const { markets, categories } = schema;
    const { status, cursor, limit, q } = query;
    const keyset = decodeKeyset(cursor, 'uuid');
    const rows = await this.db
      .select(marketWithCategory)
      .from(markets)
      .innerJoin(categories, eq(categories.id, markets.categoryId))
      .where(
        and(
          status ? eq(markets.status, status) : undefined,
          q ? ilike(markets.title, likePattern(q)) : undefined,
          keyset ? keysetPredicate(markets.createdAt, markets.id, keyset, 'uuid') : undefined,
        ),
      )
      .orderBy(desc(markets.createdAt), desc(markets.id))
      .limit(limit + 1);

    const hasMore = rows.length > limit;
    const kept = hasMore ? rows.slice(0, limit) : rows;
    const last = kept.at(-1);
    // #406 (ADR-0228): the page's 공개 준비, read for the markets before their open alone, in a
    // few reads for the whole page (`readAssignedAdmins`, `readOpenReadinessOf`) — none for an
    // open or later one.
    const now = new Date();
    const before = kept.map(({ market }) => market).filter((market) => isBeforeOpen(market.status));
    const assignedAdmins = await readAssignedAdmins(this.db, before);
    const readiness = await readOpenReadinessOf(
      this.db,
      kept.map(({ market }) => ({
        row: market,
        assignedAdmin: assignedAdmins.get(market.id) ?? null,
      })),
      now,
    );
    const items: AdminMarketSummary[] = kept.map(({ market, category }, index) => ({
      ...toMarketSummary(market, category, now.getTime()),
      openReadiness: readiness[index]!,
    }));
    return {
      items,
      nextCursor:
        hasMore && last
          ? encodeKeyset({ createdAt: last.market.createdAt, id: last.market.id })
          : null,
    };
  }

  async get(id: string): Promise<AdminMarket> {
    // One read-only REPEATABLE READ snapshot (Codex review of #78): the content and the pending
    // review request it is shown with come from one moment, so a 되돌리기, an edit and a new
    // submission committing between two reads cannot pair the old content with the new request —
    // the `requestId` a 승인 names would then approve what the reviewer never saw. So do the rule
    // versions and the waiting supplement (#80): an approval between the reads would otherwise
    // show the new text beside the old history and request — and the pause and its waiting next
    // path (#114), which an approval moves with the status.
    return this.db.transaction(
      async (tx) => {
        const [row] = await tx
          .select()
          .from(schema.markets)
          .where(eq(schema.markets.id, id))
          .limit(1);
        if (!row) throw new AppError('NOT_FOUND', { message: 'Market not found' });
        const tags = await marketTagNames(tx, id);
        return this.toAdminMarket(tx, row, tags, await readMarketSources(tx, id));
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * `current` → `to` through `transitionMarket` (class doc), under the market lock the caller
   * holds, with `from` the status it read FOR UPDATE; answers the row as the transition left it.
   * The caller has refused every `from` it does not take with its own code already, so a pair
   * the lifecycle refuses here is a status the action does not take either: the same `status`
   * refusal, never a 500.
   */
  private async transition(
    tx: Tx,
    current: MarketRow,
    change: Omit<MarketTransition, 'marketId' | 'from'>,
  ): Promise<MarketRow> {
    try {
      await transitionMarket(tx, { marketId: current.id, from: current.status, ...change });
    } catch (error) {
      if (error instanceof MarketTransitionError) throw wrongStatus(current.status);
      throw error;
    }
    const [row] = await tx
      .select()
      .from(schema.markets)
      .where(eq(schema.markets.id, current.id))
      .limit(1);
    if (!row) throw new AppError('INTERNAL', { message: 'Market update failed' });
    return row;
  }

  /**
   * SCHEDULED → OPEN by an admin's write that has just left `row` SCHEDULED — the approval or the
   * reschedule — when its scheduled open has come (#21, ADR-0100; ADR-0093 decision 2 #172 item 6,
   * decision 3 '#21 앞당긴 개장'): `openScheduledMarket` under the market lock the caller holds, at
   * the caller's instant `now`, the admin as its actor. Answers the OPEN row, or null while the
   * scheduled open is still ahead or the common open is waiting for MM settings/funding/recovery.
   * Its last asset wait may also cross the close. All leave the approval intact and the market
   * SCHEDULED; a row no longer SCHEDULED under this same lock is a broken invariant.
   * A legacy market missing liquidity instead returns the actionable open-item refusal so an
   * administrator can return it to a draft and review explicit settings — whenever the attempt
   * found `liquidity_missing`, among whatever other reasons hold it and in whichever order they
   * come (#406, ADR-0228 결정 1: a '결과 선공개 의심' hold sorts before it and does not let the
   * write through).
   */
  private async openIfDue(
    tx: Tx,
    row: MarketRow,
    now: Date,
    adminId: string,
    source: Exclude<OpenSource, 'job'>,
  ): Promise<MarketRow | null> {
    const result = await openScheduledMarket(tx, {
      market: row,
      now,
      actorId: adminId,
      source,
      registry: this.registry,
    });
    if (result.opened) return result.row;
    if (result.holdReasons?.includes('liquidity_missing') === true) {
      throw new AppError('OPEN_ITEMS_MISSING', {
        message: 'The market misses what it needs to open: liquidity',
        details: [{ path: ['liquidity'], message: 'required' }],
      });
    }
    // Readiness/funding and a close reached while waiting keep the approved market scheduled.
    if (result.reason !== 'not_scheduled') return null;
    throw new AppError('INTERNAL', {
      message: `Market ${row.id} was not opened by its ${source}: ${result.reason}`,
    });
  }

  /**
   * The release setting `market.lead_close_gap` in minutes (#22, LEAD_CLOSE_GAP_SETTING): its value
   * in any status (proposal, test or approved, as the start grant's), null while undecided. Read
   * through `executor` once per write, which keeps what it read (docs/SETTINGS.md). A supplement's
   * lead-close check reads it too (MarketSupplementService, #80).
   */
  async leadCloseGapSetting(executor: Executor): Promise<number | null> {
    const reading = await this.settings.get(LEAD_CLOSE_GAP_SETTING, executor);
    return reading.status === 'undecided' ? null : reading.value;
  }

  /**
   * The release setting `market.dispute_window` in minutes (#152, DISPUTE_WINDOW_SETTING; ADR-0093
   * decision 1 #173 item 5): its value in any status (proposal, test or approved, as the lead-close
   * gap's), null while undecided — when a judgement is neither registered nor approved (ADR-0103:
   * no deadline can be fixed from no value). Read through `executor` once per write: the approval
   * fixes the market's deadline with the value it read (MarketJudgementService), and the admin
   * detail says whether it is undecided (`AdminMarket.judgement.disputeWindowUndecided`).
   */
  async disputeWindowSetting(executor: Executor): Promise<number | null> {
    const reading = await this.settings.get(DISPUTE_WINDOW_SETTING, executor);
    return reading.status === 'undecided' ? null : reading.value;
  }

  /**
   * The 선행 마감 gap `row` is held to (#22, ADR-0098; `AdminMarket.leadCloseGapMinutes`): the one
   * its lead close was last checked against (`lead_close_gap_minutes`, which the review submission
   * stores, the open keeps (#21) and a 반려 or 되돌리기 clears, ADR-0099) once it has one, else the
   * setting's current reading (`leadCloseGapSetting`).
   */
  private async leadCloseGap(executor: Executor, row: MarketRow): Promise<number | null> {
    return row.leadCloseGapMinutes ?? (await this.leadCloseGapSetting(executor));
  }

  /**
   * The release setting `order.price_protection_ticks` (#119, PRICE_PROTECTION_TICKS_SETTING;
   * ADR-0107 결정 1 #177 2항): its value in any status, null while undecided. Read through
   * `executor` once per write, as the lead-close gap's.
   */
  private async priceProtectionSetting(executor: Executor): Promise<number | null> {
    const reading = await this.settings.get(PRICE_PROTECTION_TICKS_SETTING, executor);
    return reading.status === 'undecided' ? null : reading.value;
  }

  /**
   * The 가격 보호 폭 `row` trades with (#119; `AdminMarket.priceProtectionTicks`): its own
   * (`price_protection_ticks` — copied at creation, filled at the review submission) once it has
   * one, else for a draft the setting's current reading — what the submission would store. A
   * market past the draft with none (one submitted before #119) stays null: the order intake
   * refuses its immediate orders until an admin enters one (`changePriceProtection`).
   */
  private async priceProtection(executor: Executor, row: MarketRow): Promise<number | null> {
    if (row.priceProtectionTicks !== null || row.status !== 'draft') {
      return row.priceProtectionTicks;
    }
    return this.priceProtectionSetting(executor);
  }

  /**
   * The admin detail: the public shape plus exposure figures, settlement steps, the event log,
   * what the open-items check finds missing (#17, #23, #22, every status) at the lead-close gap
   * the market is held to (`leadCloseGap`, which it reports too), the review (#78,
   * `readMarketReview`: its request, creator, editors, same-condition markets and 검수 기록), and
   * the rule versions with who asked for and made each and the supplement requests (#80,
   * `readAdminRuleVersions`, `readMarketSupplement`: one statement each), the pauses with the
   * next-path requests (#114, `readMarketPause`: one statement each), the cancel requests of a
   * SCHEDULED market (#20, `readMarketCancel`: one statement), the judgement — the current
   * one, the registrations and whether the dispute window is undecided (#152,
   * `readMarketJudgement`, `disputeWindowSetting`; its version and dispute deadline are the public
   * shape's since #175) — the current version's 판정 이의 with how many hold the confirmation
   * (#175, `readAdminMarketDisputes`: one statement), and every 판정 지연 기록 with who made it and
   * which is current (#142, `readJudgementDelays`: one statement, which the inherited public
   * `judgementDelay` reads too, at the same `nowMs` as the card's flags), and the 판정 오류 사건 —
   * its registrations, the confirmed one and whether one is registrable and confirmable now (#144,
   * `readAdminMarketJudgementIncident`: two statements). Reads through `executor`
   * so a transition returns the state it just committed; `tags` are the market's names in order
   * (`marketTagNames`) and `sources` its sources (`readMarketSources`), which every caller holds
   * already. MarketSupplementService's, MarketPauseService's, MarketCancelService's,
   * MarketJudgementService's, MarketDisputeService's and MarketJudgementDelayService's admin writes
   * answer with it too.
   *
   * The category's selectability is read in the same statement as its name and WITHOUT the
   * FOR SHARE locks of `readCategorySelectability`: the detail is also read on the pool (`get`),
   * where a lock would last one statement and guard nothing — it reports, and the writes that act
   * on the answer (create, a category change, the submission, the approval) read it locked
   * themselves.
   *
   * `validatedAt` is the instant the 자동 검증 of a draft or a review runs at (`review.validation`,
   * #402): a read's own, or the database instant of the draft write the detail answers, whose run
   * is stored (`recordDraftRun`).
   */
  async toAdminMarket(
    executor: Executor,
    row: MarketRow,
    linkedTags: string[],
    sources: MarketSources,
    validatedAt: Date = new Date(),
    probed?: UrlResults,
  ): Promise<AdminMarket> {
    const draft = await readGeneratedDraft(executor, row);
    const generatedDraft = draft?.generatedDraft;
    // This also covers replies to liquidity edits, rejections and reversions.
    // The public market reader sees only tags actually linked at approval.
    const tags = draft?.pendingTags ?? linkedTags;
    const parent = alias(schema.categories, 'parent');
    const child = alias(schema.categories, 'child');
    const activeChildren = executor
      .select({ n: count() })
      .from(child)
      .where(and(eq(child.parentId, schema.categories.id), eq(child.isActive, true)));
    const [category] = await executor
      .select({
        slug: schema.categories.slug,
        nameKo: schema.categories.nameKo,
        isActive: schema.categories.isActive,
        parentActive: parent.isActive,
        activeChildCount: sql<number>`(${activeChildren})`.mapWith(Number),
        representativeTheme: publicRepresentativeTheme(sql`${row.id}::uuid`),
        series: publicMarketSeries(sql`${row.id}::uuid`, sql`${row.status}::text`),
      })
      .from(schema.categories)
      .leftJoin(parent, eq(parent.id, schema.categories.parentId))
      .where(eq(schema.categories.id, row.categoryId))
      .limit(1);
    if (!category) throw new AppError('INTERNAL', { message: 'Category row missing' });
    const unselectable = categoryUnselectableReason({
      isActive: category.isActive,
      // The FK keeps a sub-category's parent, so a null here is a top-level category.
      parentActive: category.parentActive,
      activeChildCount: category.activeChildCount,
    });

    const interest = await executor
      .select({
        outcome: schema.positions.outcome,
        qty: sql<string>`coalesce(sum(${schema.positions.qty}), 0)`,
      })
      .from(schema.positions)
      .where(and(eq(schema.positions.marketId, row.id), eq(schema.positions.settled, false)))
      .groupBy(schema.positions.outcome);
    const openInterest = { yes: 0, no: 0 };
    for (const line of interest) {
      if (line.outcome === 'YES') openInterest.yes = Number(line.qty);
      else openInterest.no = Number(line.qty);
    }

    // ADR-0046: where the worker stands on a confirmed market, one row per step (none before the
    // result's confirmation — a PROVISIONAL market's included, #152 — or for a cancelled market).
    // Ordered here rather than in SQL: SETTLEMENT_STEPS is the order the worker runs them in, which
    // no column of the table records.
    const stepRows = await executor
      .select()
      .from(schema.marketSettlementSteps)
      .where(eq(schema.marketSettlementSteps.marketId, row.id));

    // By id, not by created_at: every market_events row is inserted while its writer holds
    // that market's row FOR UPDATE, so the bigserial is drawn in lock order and the newest
    // id is the newest event. created_at can only tie-break, never correct an inversion.
    const events = await executor
      .select()
      .from(schema.marketEvents)
      .where(eq(schema.marketEvents.marketId, row.id))
      .orderBy(desc(schema.marketEvents.id))
      .limit(ADMIN_EVENTS_LIMIT);

    const leadCloseGapMinutes = await this.leadCloseGap(executor, row);
    const priceProtectionTicks = await this.priceProtection(executor, row);
    const openItems = openItemsInputOf(
      row,
      tags,
      sources,
      unselectable === null,
      leadCloseGapMinutes,
      priceProtectionTicks,
    );
    const ruleVersions = await readAdminRuleVersions(executor, row.id);
    const liquidity = await readAdminMarketLiquidity(executor, row);
    const judgementDelays = await readJudgementDelays(executor, row.id);
    const pauseNotices = await readPauseNotices(executor, row.id);
    // The public detail's baseline, read the same way (#121): the panel shows what visitors see.
    const lastPrice24hAgo = await marketPriceAt(executor, row.id, DAY_AGO);
    const assignedAdmin = await readAssignedAdmin(executor, row);
    const currentWindow = await this.disputeWindowSetting(executor);
    // readMarketJudgement selects only the version named by row.judgementVersion as current.
    const judgement = await readMarketJudgement(executor, row, currentWindow === null);
    return {
      ...toMarket(
        { ...row, representativeTheme: category.representativeTheme, series: category.series },
        { slug: category.slug, nameKo: category.nameKo },
        tags,
        sources,
        [],
        judgementDelays,
        lastPrice24hAgo,
        await readMarketJudgingRecord(executor, row, pauseNotices),
      ),
      ...(generatedDraft && { generatedDraft }),
      // The admin's form of the history, in the public list's place (`AdminMarket.ruleVersions`).
      ruleVersions,
      liquidity,
      createdBy: row.createdBy,
      updatedAt: row.updatedAt.toISOString(),
      openInterest,
      settlementSteps: toSettlementSteps(stepRows),
      events: events.map(toMarketEvent),
      missingOpenItems: missingOpenItems(openItems),
      leadCloseGapMinutes,
      priceProtectionTicks,
      assignedAdmin,
      // #406 (ADR-0228): the '공개 보류', the '결과 선공개 의심' hold and the '공개 준비 경고'.
      openReadiness: await readOpenReadiness(executor, row, assignedAdmin, validatedAt),
      review: {
        ...(await readMarketReview(executor, row)),
        ...(await currentValidation(executor, row, openItems, validatedAt, sources, probed)),
      },
      supplement: await readMarketSupplement(executor, row.id, ruleVersions),
      pause: await readMarketPause(executor, row.id, pauseNotices),
      cancel: await readMarketCancel(executor, row.id),
      judgement,
      disputeWindowMinutes: usesCurrentDisputeWindow(row)
        ? currentWindow
        : (judgement.current?.disputeWindowMinutes ?? null),
      disputes: await readAdminMarketDisputes(executor, row),
      judgementDelays: toAdminJudgementDelays(judgementDelays, row),
      // #144 (ADR-0165): the 판정 오류 사건, in the same snapshot as the judging record above.
      judgementIncident: await readAdminMarketJudgementIncident(executor, row),
    };
  }

  /**
   * `market:status` on the market's channel, after COMMIT (best effort).
   *
   * Sent by every transition that a member can see — to or from a public status: not a review's
   * submission, 반려 or 되돌리기 from REVIEW, which no member sees; an approval or a reschedule that
   * opens the market sends one, the OPEN status with the `opened` event's key (#21); a pause, and
   * the approval of its next path — the OPEN status of a resume, which goes back in rank, or the
   * CLOSED of an early close (#114, MarketPauseService); a judgement's approval, the PROVISIONAL
   * status with its result (#152, MarketJudgementService — the worker's confirmation publishes the
   * RESOLVED one itself) — and by an edit that moves an open or
   * paused market's category, tags or image, a SCHEDULED market's open-time change that leaves it
   * SCHEDULED (#78), a supplement's approval, which moves an open or paused market's rules to a
   * new version (#80, MarketSupplementService), and every 판정 이의 write — a member's submission
   * or retraction, an admin's dismissal or acceptance (#175, MarketDisputeService), which move the
   * '이의 검토 중' and '판정 지연' labels (`disputeUnderReview`, `judgementDelayed`), and every 판정
   * 지연 기록, which gives the detail its current reason and next review time (#142,
   * MarketJudgementDelayService; `judgementDelay`) — where the status is deliberately UNCHANGED.
   * That is not a misuse of the event but the cheapest correct delivery: the web answers every
   * `market:status` by restarting `['market', id]` (realtime-provider.tsx) while `applyStatus`
   * drops an event that does not SUPERSEDE what it holds (market-live.ts) — so a repeat writes
   * nothing into a cache and still forces the REST snapshot, which is the only thing that carries
   * `closeAt` (and the dispute labels and the delay record).
   *
   * A `market:edit` event carrying the new fields was rejected, and not only for its cost across
   * shared + gateway + client: an event-applied `closeAt` could not defend itself against a REST
   * answer already in flight and the detail would flip between 마감 and open by arrival order. A
   * repeat of the KEYED event cannot lose that race — it patches nothing and asks for the truth
   * instead, and a `closed` that overtakes it still wins on its key.
   *
   * The key is `statusEventId`, the transition's `market_events.id` (A-M3-19, Q-M3-8 (3)): an
   * edit repeats the UNCHANGED key, so `statusSupersedes` drops it as not newer, while a
   * transition carries a higher one and is applied. A subscriber still pays up to two extra
   * requests per edit — the handler restarts the row AND its ticks series — bounded by editors
   * rather than traders and only for a MOUNTED observer.
   */
  async publishStatus(market: PublishedStatus): Promise<void> {
    await Promise.all([
      this.publisher.publishMarket(market.id, {
        type: 'market:status',
        marketId: market.id,
        status: market.status,
        resolvedResult: market.resolvedResult,
        statusEventId: market.statusEventId,
        ts: market.updatedAt,
      }),
      market.status === 'settled' || market.status === 'cancelled'
        ? this.jobs.recallMarketMaker(market.id)
        : Promise.resolve(),
    ]);
  }
}
