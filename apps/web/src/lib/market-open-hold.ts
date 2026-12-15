import {
  type AdminMarketOpenHold,
  type OpenHoldReason,
  type OpenWarning,
  formatCoin,
  parseCoinAmount,
} from '@buddha/shared';
import { copy } from '@/copy';
import { formatKst } from './datetime';
import { type EventRow } from './market-admin';

/**
 * 공개 보류의 사유 (#406, ADR-0228; N07 §4.4, M15-D12), in OPEN_HOLD_REASONS order: what the open's
 * re-check found, as the admin list's badge, the detail's notice and the bot panel's last open
 * attempt name it.
 */
export const OPEN_HOLD_REASON_LABEL: Record<OpenHoldReason, string> = {
  close_passed: copy.openHoldClosePassed,
  not_checked: copy.openHoldNotChecked,
  ledger_hold: copy.openHoldLedgerHold,
  approved_version_mismatch: copy.openHoldApprovedVersionMismatch,
  known_result_by_date: copy.openHoldKnownResultByDate,
  lead_close_short: copy.openHoldLeadCloseShort,
  known_result_hold: copy.openHoldKnownResultHold,
  issue_review_required: copy.openHoldIssueReviewRequired,
  liquidity_missing: copy.openHoldLiquidityMissing,
  risk_settings_missing: copy.openHoldRiskSettingsMissing,
  risk_settings_invalid: copy.openHoldRiskSettingsInvalid,
  market_maker_approval_missing: copy.openHoldMarketMakerApprovalMissing,
  missing_market_maker: copy.openHoldMissingMarketMaker,
  market_maker_funds_inconsistent: copy.openHoldMarketMakerFundsInconsistent,
  market_count_limit: copy.openHoldMarketCountLimit,
  allocation_limit: copy.openHoldAllocationLimit,
  loss_budget: copy.openHoldLossBudget,
  treasury_missing: copy.openHoldTreasuryMissing,
  treasury_insufficient: copy.openHoldTreasuryInsufficient,
  treasury_inconsistent: copy.openHoldTreasuryInconsistent,
  execution_failed: copy.openHoldExecutionFailed,
};

/** 공개 준비 경고 (M15-D14): what each warning says. */
export const OPEN_WARNING_LABEL: Record<OpenWarning, string> = {
  assigned_admin_not_admin: copy.openWarningAssignedAdminNotAdmin,
};

/**
 * The reasons that do not pass while the market stays 개장 예정 (docs/OPERATIONS.md '공개 직전
 * 재확인과 공개 보류'): its close has come; its 승인 버전, its dates or its lead close are what the
 * approval left and time does not mend them; it has no liquidity setting, so the scan never tries
 * it (ADR-0228 I-6); or the approval it stands on pins no liquidity version it can fund. Each is
 * fixed in a draft and reviewed again — or the market is not opened at all.
 */
export const OPEN_HOLD_REASONS_NEEDING_REVERT: ReadonlySet<OpenHoldReason> = new Set([
  'close_passed',
  'approved_version_mismatch',
  'known_result_by_date',
  'lead_close_short',
  'liquidity_missing',
  'market_maker_approval_missing',
]);

/**
 * The notice's note under the reasons, by what holds the market (#406 review):
 * - `not_checked`: the worker has not reached it (ADR-0228 I-12);
 * - a reason OPEN_HOLD_REASONS_NEEDING_REVERT names: no scan opens it — send it back to a draft,
 *   fix it and submit it again (or cancel it);
 * - `issue_review_required`: check current evidence, stage, outcome and duplicate questions;
 * - `loss_budget`: only review and a budget increase can resume new funding;
 * - else the reasons pass by themselves or by their own write (the treasury, the ledger hold, the
 *   risk settings, the '결과 선공개 의심' hold…) and the next scan opens it: that the open's
 *   re-check found them when an attempt since the market came due did (`checkedAt`), and no
 *   claim of a re-check when none did — a hold set after it came due, read live.
 */
export function openHoldNote(hold: Pick<AdminMarketOpenHold, 'reasons' | 'checkedAt'>): string {
  if (hold.reasons.includes('not_checked')) return copy.adminOpenHoldNotCheckedNote;
  if (hold.reasons.some((reason) => OPEN_HOLD_REASONS_NEEDING_REVERT.has(reason))) {
    return copy.adminOpenHoldRevertNote;
  }
  if (hold.reasons.includes('issue_review_required')) return copy.adminOpenHoldIssueReviewNote;
  if (hold.reasons.includes('loss_budget')) return copy.adminOpenHoldLossBudgetNote;
  return hold.checkedAt === null ? copy.adminOpenHoldUncheckedNote : copy.adminOpenHoldNote;
}

/** '공개 보류: 승인 버전 불일치 · 담보·예산 부족' — the list's badge and the notice's first line. */
export function openHoldText(hold: Pick<AdminMarketOpenHold, 'reasons'>): string {
  return `${copy.adminOpenHoldPrefix} ${hold.reasons.map((r) => OPEN_HOLD_REASON_LABEL[r]).join(' · ')}`;
}

/**
 * The notice's rows: when the open last checked it ('아직 확인 전' before the first check), the
 * version of the rules it checked by ('재확인 도입 전 기록' for an attempt from before #406), and
 * for a treasury reason the Coin it needed and found.
 */
export function openHoldRows(hold: AdminMarketOpenHold): EventRow[] {
  const rows: EventRow[] = [
    {
      label: copy.adminOpenHoldCheckedAt,
      value: hold.checkedAt === null ? copy.adminOpenHoldNotChecked : formatKst(hold.checkedAt),
    },
  ];
  if (hold.checkedAt !== null) {
    rows.push({
      label: copy.adminOpenHoldRecheckVersion,
      value:
        hold.recheckVersion === null
          ? copy.adminOpenHoldRecheckVersionLegacy
          : `${copy.adminOpenHoldRecheckVersionName}${String(hold.recheckVersion)}`,
    });
  }
  if (hold.requiredCoin !== null) {
    rows.push({
      label: copy.adminOpenHoldRequired,
      value: formatCoin(parseCoinAmount(hold.requiredCoin)),
    });
  }
  if (hold.availableCoin !== null) {
    rows.push({
      label: copy.adminOpenHoldAvailable,
      value: formatCoin(parseCoinAmount(hold.availableCoin)),
    });
  }
  return rows;
}

/**
 * Whether the '결과 선공개 의심' release dialog no longer stands on the active hold (#406 review): the
 * hold it showed when it opened (`shownId`) is not the one the detail now reads (`liveId`, null
 * once released) — another admin released it, or released it and set another — or the server
 * refused it as changed since read (`changedRefused`, KNOWN_RESULT_HOLD_CHANGED) before the detail
 * is read again. Its confirm then stays off: the reason was written for the hold it showed, and
 * the dialog is closed and opened again on the hold now active.
 */
export function knownResultHoldReleaseStale(
  shownId: string | null,
  liveId: string | null,
  changedRefused: boolean,
): boolean {
  return shownId !== null && (changedRefused || liveId !== shownId);
}
