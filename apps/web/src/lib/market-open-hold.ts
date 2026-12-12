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
  liquidity_missing: copy.openHoldLiquidityMissing,
  risk_settings_missing: copy.openHoldRiskSettingsMissing,
  risk_settings_invalid: copy.openHoldRiskSettingsInvalid,
  market_maker_approval_missing: copy.openHoldMarketMakerApprovalMissing,
  missing_market_maker: copy.openHoldMissingMarketMaker,
  market_maker_funds_inconsistent: copy.openHoldMarketMakerFundsInconsistent,
  treasury_missing: copy.openHoldTreasuryMissing,
  treasury_insufficient: copy.openHoldTreasuryInsufficient,
  treasury_inconsistent: copy.openHoldTreasuryInconsistent,
  execution_failed: copy.openHoldExecutionFailed,
};

/** 공개 준비 경고 (M15-D14): what each warning says. */
export const OPEN_WARNING_LABEL: Record<OpenWarning, string> = {
  assigned_admin_not_admin: copy.openWarningAssignedAdminNotAdmin,
};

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
