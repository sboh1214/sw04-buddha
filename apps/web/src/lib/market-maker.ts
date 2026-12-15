import { copy } from '@/copy';
import type { AdminMarketMaker } from './api';
import { OPEN_HOLD_REASON_LABEL } from './market-open-hold';

export const MARKET_MAKER_BLOCKER_LABEL: Record<
  AdminMarketMaker['readiness']['blockers'][number],
  string
> = {
  market_not_open: copy.marketMakerMarketNotOpen,
  ledger_hold: copy.marketMakerLedgerHold,
  liquidity_missing: copy.marketMakerLiquidityMissing,
  risk_settings_missing: copy.marketMakerRiskSettingsMissing,
  risk_settings_invalid: copy.marketMakerRiskSettingsInvalid,
  intake_closed: copy.marketMakerIntakeClosed,
  not_allocated: copy.marketMakerNotAllocated,
  disabled: copy.marketMakerDisabled,
};
export const MARKET_MAKER_STATE_LABEL: Record<
  NonNullable<AdminMarketMaker['runtime']>['state'],
  string
> = {
  ready: copy.marketMakerReady,
  waiting: copy.marketMakerWaiting,
  stopped: copy.marketMakerStopped,
  error: copy.marketMakerError,
};
export const MARKET_MAKER_STAGE_LABEL: Record<AdminMarketMaker['stageSettings']['status'], string> =
  {
    ready: copy.marketMakerStageReady,
    undecided: copy.marketMakerStageUndecided,
    invalid: copy.marketMakerStageInvalid,
  };

/** Compare the server snapshots. A missing legacy timestamp gives no ordering. */
export function operationTimeDelta(left: string | undefined, right: string | undefined): number {
  if (!left || !right) return 0;
  const delta = Date.parse(left) - Date.parse(right);
  return Number.isFinite(delta) ? delta : 0;
}

/** Last-attempt reasons are historical strings, never a claim about current readiness. */
export function marketMakerReason(
  reason: string,
  fallback: string = copy.marketMakerUnknownReason,
): string {
  const labels: Record<string, string> = {
    ...MARKET_MAKER_BLOCKER_LABEL,
    not_trading: copy.marketMakerMarketNotOpen,
    close_passed: copy.marketMakerClosePassed,
    paused: copy.marketMakerPaused,
    stopped: copy.marketMakerExecutionStopped,
    operator_stopped: copy.marketMakerExecutionStopped,
    retry_exhausted: copy.marketMakerRetryExhausted,
    execution_failed: copy.marketMakerError,
    no_quotes: copy.marketMakerNoQuotes,
    loss_budget_limit: copy.marketMakerLossBudgetLimit,
    reservation_unavailable: copy.marketMakerReservationUnavailable,
    reservation_limit: copy.marketMakerReservationLimit,
    admission_refused: copy.marketMakerAdmissionRefused,
    missing_config: copy.marketMakerLiquidityMissing,
    missing_market_maker: copy.marketMakerAccountMissing,
    missing_funds: copy.marketMakerNotAllocated,
    treasury_insufficient: copy.marketMakerTreasuryInsufficient,
    insufficient_treasury: copy.marketMakerTreasuryInsufficient,
    treasury_inconsistent: copy.treasuryIssueLedgerMismatch,
    treasury_missing: copy.marketMakerTreasuryMissing,
    market_maker_approval_missing: copy.marketMakerApprovalMissing,
    market_maker_funds_inconsistent: copy.marketMakerFundsInconsistent,
    market_count_limit: OPEN_HOLD_REASON_LABEL.market_count_limit,
    allocation_limit: OPEN_HOLD_REASON_LABEL.allocation_limit,
    loss_budget: OPEN_HOLD_REASON_LABEL.loss_budget,
    // #406 (ADR-0228): the open's re-check before it — the 공개 보류 reasons it added.
    approved_version_mismatch: OPEN_HOLD_REASON_LABEL.approved_version_mismatch,
    known_result_by_date: OPEN_HOLD_REASON_LABEL.known_result_by_date,
    lead_close_short: OPEN_HOLD_REASON_LABEL.lead_close_short,
    known_result_hold: OPEN_HOLD_REASON_LABEL.known_result_hold,
    issue_review_required: OPEN_HOLD_REASON_LABEL.issue_review_required,
  };
  return Object.hasOwn(labels, reason) ? labels[reason]! : fallback;
}
