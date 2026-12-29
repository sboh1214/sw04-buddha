import { eq } from 'drizzle-orm';
import {
  OPEN_RECHECK_VERSION,
  RELEASE_SETTINGS,
  knownResultDates,
  recordedContentVersionSchema,
  timeRuleViolations,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import type { Db } from './client.js';
import { allocateMarketMakerInitial } from './market-maker-allocation.js';
import { lockMarketMakerSettings } from './market-maker-settings.js';
import { recordMarketMakerOpenAttempt } from './market-maker-runtime.js';
import { issueBlocksOpening } from './issue-review.js';
import { ledgerHeldMarketIds } from './ledger-held-markets.js';
import { readKnownResultHold } from './market-known-result-hold.js';
import { readMarketMakerConfig } from './market-liquidity.js';
import { insertRuleVersion } from './market-rules-content.js';
import { transitionMarket } from './market-transitions.js';
import { marketEvents, markets } from './schema/index.js';

type MarketRow = typeof markets.$inferSelect;

/** A transaction handle of either app, as `transitionMarket` takes it, that also reads back. */
type Executor = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Why `openScheduledMarket` left a market as it was:
 * - `not_scheduled`: it is not SCHEDULED — not approved yet, opened already, or past the open;
 * - `not_due`: its scheduled open is still ahead;
 * - `close_passed`: its close has come. It stays SCHEDULED, public as 개장 예정, until an admin
 *   sends it back to a draft to fix its times (ADR-0093 decision 2 #172 item 6).
 * - `ledger_hold`: reconciliation recovery is still awaiting approval. A passing retest alone
 *   does not open it; after recovery the normal open scan may open it while its close is ahead.
 * - `approved_version_mismatch`: the event it stands on is no approval that names its 내용 버전
 *   (#406, ADR-0228; ADR-0220). Defensive: `markets_keep_content_version` lets the version move in
 *   a draft or in REVIEW only, and an edit of a SCHEDULED market releases its approval first
 *   (ADR-0226).
 * - `known_result_by_date`: the 사건 기한 or the 발표 예정 시각 has passed (M15-D9·D12,
 *   `knownResultDates` — ADR-0224 I-15's re-check at the open).
 * - `lead_close_short`: the close is not the 선행 마감 gap before the announcement at the gap the
 *   submission stored (M15-D12 '선행 마감 부족'; #22, ADR-0098).
 * - `known_result_hold`: an admin's '결과 선공개 의심' hold is active (M15-D12).
 * - `issue_review_required`: the generated draft's current evidence, stage or matching
 *   markets no longer permit opening (#442).
 * - `risk_settings_missing`, `risk_settings_invalid`: a required bot setting
 *   (`MARKET_MAKER_REQUIRED_SETTINGS`) is undecided, or two of them contradict each other.
 * - `market_count_limit`, `allocation_limit`: the initial allocation would exceed the market
 *   maker's market count or total allocation limit (#413).
 * - `loss_budget`: new funding is suspended by the cumulative loss budget (#415).
 */
export type OpenSkipReason =
  | 'not_scheduled'
  | 'not_due'
  | 'close_passed'
  | 'ledger_hold'
  | 'approved_version_mismatch'
  | 'known_result_by_date'
  | 'lead_close_short'
  | 'known_result_hold'
  | 'issue_review_required'
  | 'risk_settings_missing'
  | 'risk_settings_invalid'
  | 'market_count_limit'
  | 'allocation_limit'
  | 'loss_budget'
  | 'treasury_missing'
  | 'treasury_insufficient'
  | 'treasury_inconsistent'
  | 'market_maker_approval_missing'
  | 'market_maker_funds_inconsistent'
  | 'missing_market_maker';

/**
 * Who opened it, the `opened` event's payload `source` (#21, ADR-0100): the worker's `market.open`
 * job or scan at the scheduled open (`job`, actor NULL — ADR-0095: NULL is the worker), or the
 * admin whose approval (`approval`) or reschedule (`reschedule`) found the scheduled open already
 * come (that admin the actor).
 */
export type OpenSource = 'job' | 'approval' | 'reschedule';

export interface OpenScheduledMarketInput {
  /** The market row the caller read `FOR UPDATE` after `lockMarket`, in the same transaction. */
  market: Pick<
    MarketRow,
    | 'id'
    | 'status'
    | 'scheduledOpenAt'
    | 'closeAt'
    | 'statusEventId'
    | 'contentVersion'
    | 'eventDeadline'
    | 'scheduledAnnouncementAt'
    | 'leadCloseGapMinutes'
  >;
  /** The DB clock read after the lock (`clockTimestamp`): what is judged, the open's instant. */
  now: Date;
  /** The approving or rescheduling admin, or null for the worker (`source: 'job'`). */
  actorId: string | null;
  source: OpenSource;
  registry?: ReleaseSettingsRegistry;
}

export type OpenScheduledMarketResult =
  | {
      opened: true;
      statusEventId: number;
      row: MarketRow;
      /** The rule version the open recorded: 1, the market's `rule_version` (#80). */
      ruleVersion: number;
    }
  | {
      opened: false;
      /** Why: the one reason a check before the attempt found, or the attempt's first. */
      reason: OpenSkipReason;
      /**
       * Every reason the attempt recorded (`hold_reasons`, `reason` its first), when the market was
       * due and an attempt was recorded; absent for `not_scheduled`, `not_due` and `close_passed`.
       * A caller that refuses on one reason reads it here, whatever order puts it in (ADR-0228).
       */
      holdReasons?: readonly [OpenSkipReason, ...OpenSkipReason[]];
    };

/**
 * SCHEDULED → OPEN (#21, ADR-0100; ADR-0093 decision 1 #173 item 1, decision 2 #172 item 6), the
 * one way a market opens, for all three of its callers, so the rule lives in one place:
 * - the worker's `market.open` job at `scheduled_open_at` and its per-minute scan (`job`);
 * - the approval that finds the scheduled open already come ('승인하는 즉시 연다', `approval`);
 * - the reschedule to an instant already come (decision 3 '#21 앞당긴 개장': there is no early
 *   open — an admin moves the scheduled open earlier instead, `reschedule`).
 * Rule v1 (#80) is recorded here, and #72's liquidity config freeze, also taken at the open, hooks
 * in here too.
 *
 * Call it under `lockMarket`, with `market` read `FOR UPDATE` after the lock and `now` the DB
 * clock read after that, in the caller's transaction. It opens a market that is SCHEDULED, whose
 * scheduled open is set and at or before `now`, and whose close is after `now`, checked in that
 * order; otherwise it says why. A due attempt records its observed hold or MM readiness blocker.
 * A close that has come is never opened (ADR-0099 결과 5 left that to #21): trading would end as
 * it began.
 *
 * 공개 직전 재확인 (#406, ADR-0228; N07 §4.4, M15-D12): a due market is checked again before it
 * opens — no ledger hold, the 승인 버전 still the 내용 버전, the 사건 기한 and the 발표 예정 시각 not
 * passed, the lead close at the stored gap, no '결과 선공개 의심' hold and every
 * required bot setting — and every check is made, so the attempt records every reason it finds
 * (`hold_reasons`, the first also as `reason`) with the rules' version (OPEN_RECHECK_VERSION):
 * the '공개 보류' the admin screens show. Only when all pass is the treasury asked: the existing
 * approved review authorizes one allocation of A from treasury, atomically with OPEN, the runtime
 * row and the pinned configuration. A limit (#413), a shortfall or an inconsistency is then the
 * attempt's one reason. The allocation reads the clock again after its treasury lock — the
 * open's instant — and checks the close and the dates (`known_result_by_date`) again, since the wait may
 * cross them. A market held stays SCHEDULED; no reason an admin gives releases a check (M15-D9 '담보·
 * 예산 부족은 … 공개 보류'), and the next attempt — the scan's, each minute — opens it once all
 * pass. No implicit mint is allowed. Other opening content is not checked
 * again, since the approval was the last gate: not the open items — a category hidden since keeps
 * its markets (ADR-0093 #172 item 1 '기존 시장은 그 분류를 그대로 가진다'). The lead close is checked
 * again (ADR-0228) at the gap the submission stored, and `lead_close_gap_minutes` stays as the
 * submission stored it.
 *
 * The open is `transitionMarket`'s: the `opened` event — from `scheduled`, to `open`, the actor,
 * payload `{openAt, closeAt, source}` with the instants as ISO — and the row with `open_at`,
 * `updated_at` and the event's instant all `now`, `status_event_id` that event's id and
 * `rule_version` 1 and `opened_liquidity_version` equal to the current configuration. The
 * configuration stays in the admin-only version table, never in the public event payload.
 * Then, in the opened branch only, rule v1 (#80, ADR-0101; ADR-0093 decision 2
 * #172 item 6 '개장할 때 잠긴 내용을 규칙 v1로 기록한다'): `insertRuleVersion` records the content
 * locked at the review — read back from the row and its sources after the write (nothing is
 * checked again) — at `now`, made by the actor (null for the job). The
 * `opened` event is v1's record: it writes no event of its own, and its payload is unchanged. A
 * skip writes no version, and a second run is a skip (`not_scheduled`), so a market never has two.
 * From then on its rules change by an approved supplement alone (`markets_keep_rule_version`).
 *
 * Returns the event's id, the row read back after the writes and the version; the caller publishes
 * `market:status` after COMMIT. An actor that does not match the source (an admin for the job,
 * none for an admin's action) is a caller's bug and throws before anything is judged.
 */
export async function openScheduledMarket(
  tx: Executor,
  { market, now, actorId, source, registry = RELEASE_SETTINGS }: OpenScheduledMarketInput,
): Promise<OpenScheduledMarketResult> {
  if ((source === 'job') !== (actorId === null)) {
    throw new Error(
      `An open by ${source} is recorded with ${source === 'job' ? 'no actor' : 'its admin'}`,
    );
  }
  if (market.status !== 'scheduled') return { opened: false, reason: 'not_scheduled' };
  // `markets_approved_terms_check`: a SCHEDULED market has a scheduled open.
  if (market.scheduledOpenAt!.getTime() > now.getTime()) {
    return { opened: false, reason: 'not_due' };
  }
  if (market.closeAt.getTime() <= now.getTime()) return { opened: false, reason: 'close_passed' };
  const liquidity = await readMarketMakerConfig(tx, market.id);
  if (!liquidity) throw new Error(`Market ${market.id} has no liquidity version`);
  const skip = async (
    reasons: readonly [OpenSkipReason, ...OpenSkipReason[]],
    requiredCoin: bigint | null = liquidity.budgetCoin,
    availableCoin: bigint | null = null,
  ): Promise<OpenScheduledMarketResult> => {
    await recordMarketMakerOpenAttempt(tx, {
      marketId: market.id,
      reason: reasons[0],
      holdReasons: reasons,
      recheckVersion: OPEN_RECHECK_VERSION,
      requiredCoin,
      availableCoin,
      liquidityVersion: liquidity.version,
    });
    return { opened: false, reason: reasons[0], holdReasons: reasons };
  };
  const held = await recheckBeforeOpen(tx, market, now);
  // Scheduled markets have no orders to drain. Hold the settings through
  // allocation so the global stop cannot withdraw halt_at_bp mid-opening.
  const settings = await lockMarketMakerSettings(tx, registry);
  if (settings.kind !== 'ready')
    held.push(settings.reason === 'undecided' ? 'risk_settings_missing' : 'risk_settings_invalid');
  const [first, ...rest] = held;
  if (first !== undefined) return skip([first, ...rest]);
  const allocation = await allocateMarketMakerInitial(tx, {
    marketId: market.id,
    liquidityVersion: liquidity.version,
    registry,
  });
  if (allocation.outcome === 'unavailable') {
    const reason: OpenSkipReason =
      allocation.reason === 'approval_missing'
        ? 'market_maker_approval_missing'
        : allocation.reason === 'funds_inconsistent'
          ? 'market_maker_funds_inconsistent'
          : allocation.reason;
    return skip([reason], allocation.requiredCoin, allocation.availableCoin);
  }
  // Allocation has acquired the final asset locks and rechecked the close and the dates
  // (`known_result_by_date`, #406). Its instant is the actual open, including when this
  // transaction waited for another market's treasury use.
  now = allocation.at;
  await recordMarketMakerOpenAttempt(tx, {
    marketId: market.id,
    reason: null,
    holdReasons: [],
    recheckVersion: OPEN_RECHECK_VERSION,
    requiredCoin: allocation.requiredCoin,
    availableCoin: allocation.availableCoin,
    liquidityVersion: liquidity.version,
    at: now,
  });

  const statusEventId = await transitionMarket(tx, {
    marketId: market.id,
    from: 'scheduled',
    to: 'open',
    type: 'opened',
    actorId,
    payload: { openAt: now.toISOString(), closeAt: market.closeAt.toISOString(), source },
    at: now,
    set: { openAt: now, ruleVersion: 1, openedLiquidityVersion: liquidity.version },
  });
  await insertRuleVersion(tx, {
    marketId: market.id,
    version: 1,
    createdAt: now,
    createdBy: actorId,
    supplement: null,
  });
  const [row] = await tx.select().from(markets).where(eq(markets.id, market.id));
  if (!row) throw new Error(`Market ${market.id} was opened but could not be read back`);
  return { opened: true, statusEventId, row, ruleVersion: 1 };
}

/** The 내용 버전 the approval behind a status event approved; null when it is no such approval. */
async function approvedVersion(tx: Executor, statusEventId: number | null): Promise<number | null> {
  if (statusEventId === null) return null;
  const [event] = await tx
    .select({ type: marketEvents.type, payload: marketEvents.payload })
    .from(marketEvents)
    .where(eq(marketEvents.id, statusEventId));
  if (event?.type !== 'approved') return null;
  return recordedContentVersionSchema.safeParse(event.payload).data?.version ?? null;
}

/**
 * The checks #406 adds before the open (ADR-0228; N07 §4.4 '공개 직전에 규칙 버전, 일정, 봇 설정,
 * 예산, 결과 선공개 여부를 다시 확인한다', M15-D12), with the ledger hold the open checked first
 * before it: the reasons `market` is held for, in OPEN_HOLD_REASONS order, every one of them —
 * - `ledger_hold`: a reconciliation recovery awaits approval (ADR-0124);
 * - `approved_version_mismatch`: the status event the market stands on is not an `approved` event
 *   that names the market's own 내용 버전 (`recordedContentVersionSchema`): an approval without a
 *   version approves nothing;
 * - `known_result_by_date`: `knownResultDates` at `now` (ADR-0224, not duplicated here);
 * - `lead_close_short`: `timeRuleViolations`' leadClose at the stored gap, with an announcement
 *   alone (a submission with one is refused while the gap is undecided, so it stores one);
 * - `known_result_hold`: the '결과 선공개 의심' hold is active (`readKnownResultHold`).
 * The order of the times is not read again: the table's CHECKs hold it for every writer
 * (`markets_open_before_close_check`, `markets_close_by_judgement_check`,
 * `markets_deadline_by_judgement_check`), and an edit of a SCHEDULED market's times releases its
 * approval first, so times other than the approved ones are an `approved_version_mismatch`.
 */
async function recheckBeforeOpen(
  tx: Executor,
  market: OpenScheduledMarketInput['market'],
  now: Date,
): Promise<OpenSkipReason[]> {
  const held: OpenSkipReason[] = [];
  if ((await ledgerHeldMarketIds(tx, [market.id])).has(market.id)) held.push('ledger_hold');
  if ((await approvedVersion(tx, market.statusEventId)) !== market.contentVersion) {
    held.push('approved_version_mismatch');
  }
  const times = {
    scheduledOpenAt: market.scheduledOpenAt?.toISOString() ?? null,
    scheduledAnnouncementAt: market.scheduledAnnouncementAt?.toISOString() ?? null,
    eventDeadline: market.eventDeadline?.toISOString() ?? null,
  };
  if (knownResultDates(times, now.getTime()).length > 0) held.push('known_result_by_date');
  const violations = timeRuleViolations(
    {
      ...times,
      closeAt: market.closeAt.toISOString(),
      scheduledJudgementAt: null,
      judgementTimeZone: null,
    },
    market.leadCloseGapMinutes,
  );
  if (violations.some((violation) => violation.rule === 'leadClose')) held.push('lead_close_short');
  if ((await readKnownResultHold(tx, market.id)) !== null) held.push('known_result_hold');
  if (await issueBlocksOpening(tx, market.id)) held.push('issue_review_required');
  return held;
}
