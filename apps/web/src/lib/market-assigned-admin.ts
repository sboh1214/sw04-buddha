import {
  ASSIGNED_ADMIN_NOT_ADMIN,
  ASSIGNED_ADMIN_UNCHANGED,
  type AdminMarketAssignedAdmin,
  type MarketStatus,
  formatCoin,
} from '@buddha/shared';
import { copy } from '@/copy';
import { nicknameShown } from './account-closure';
import { type AdminMarket, isApiError, validationField, validationMessage } from './api';
import { type ReviewFailure, reviewFailure, reviewReasonDraft } from './market-review';

/**
 * The pure half of the admin detail's 운영 설정 (#401, ADR-0222; N07 §4.1 '운영 설정 | 봇 설정
 * 버전·배정 예산·담당자'): the three rows' texts, which markets change the 담당 관리자 with a reason,
 * what that dialog may send and what a refusal says.
 */

/** 봇 설정 버전: the liquidity settings' current version ('v2'), or '등록 전' for none. */
export function botSettingsVersionText(liquidity: AdminMarket['liquidity']): string {
  const current = liquidity.current;
  return current === null
    ? copy.adminMarketOperationsNone
    : `${copy.contentVersionName}${String(current.version)}`;
}

/** 배정 예산: the current settings' budget A in Coin, or '등록 전' for none. */
export function assignedBudgetText(liquidity: AdminMarket['liquidity']): string {
  const current = liquidity.current;
  return current === null ? copy.adminMarketOperationsNone : formatCoin(BigInt(current.budgetCoin));
}

/** 담당 관리자 by nickname ('탈퇴한 회원' for a closed account), or '정하지 않음' for none. */
export function assignedAdminText(assigned: AdminMarketAssignedAdmin | null): string {
  return assigned === null ? copy.adminMarketAssignedAdminUnset : nicknameShown(assigned.nickname);
}

/**
 * Whether the 운영 설정 card offers 담당 관리자 변경: every market past its draft (M15-D14 '승인
 * 뒤에는 사유와 함께 재승인 없이 바꾸고'; in REVIEW too, ADR-0222 I-4). A draft names it on its form.
 */
export function canChangeAssignedAdmin(status: MarketStatus): boolean {
  return status !== 'draft';
}

/**
 * Whether a draft form's stored 담당 관리자 (`stored`, '' for none) is missing from the accounts
 * that hold the admin role now (`admins`, undefined while unread) — one that has since lost the
 * role (M15-D14). The form's select then draws it as a disabled option of its own, so it shows
 * that a pick is stored and '고르지 않음' clears it. Never while the list is unread: every stored
 * pick would look lost.
 */
export function formerAssignedAdmin(
  stored: string,
  admins: readonly { id: string }[] | undefined,
): boolean {
  return stored !== '' && admins !== undefined && !admins.some((admin) => admin.id === stored);
}

/**
 * 담당 관리자 변경: the admin picked ('' for none yet) and the reason. Not ready while none is
 * picked, the pick is the one shown (`unchanged`), or the reason is blank or too long.
 */
export function assignedAdminDraft(
  picked: string,
  reasonText: string,
  current: AdminMarketAssignedAdmin | null,
): { ready: boolean; unchanged: boolean; reason: string } {
  const { reason, error } = reviewReasonDraft(reasonText);
  const unchanged = picked !== '' && picked === current?.id;
  return { ready: picked !== '' && !unchanged && error === null, unchanged, reason };
}

/** The dialog's fields a refusal can land under. */
export type AssignedAdminField = 'assignedAdminId' | 'reason';

export type AssignedAdminFailure =
  | { kind: 'field'; field: AssignedAdminField; message: string; refresh: boolean }
  | Exclude<ReviewFailure, { kind: 'field' }>;

/**
 * Where a refused change is said: under the pick — 'unchanged' (another admin's change came first,
 * so the detail is read again) or an account that is no admin (ASSIGNED_ADMIN_NOT_ADMIN: its role
 * was revoked meanwhile, so the list is stale too) — or under the reason; anything else as the
 * review's dialogs say it (`reviewFailure`).
 */
export function assignedAdminFailure(error: unknown): AssignedAdminFailure {
  if (isApiError(error, 'VALIDATION_ERROR') && validationField(error) === 'assignedAdminId') {
    const message = validationMessage(error);
    if (message === ASSIGNED_ADMIN_UNCHANGED) {
      return {
        kind: 'field',
        field: 'assignedAdminId',
        message: copy.errMarketAssignedAdminUnchanged,
        refresh: true,
      };
    }
    return {
      kind: 'field',
      field: 'assignedAdminId',
      message: copy.errMarketAssignedAdmin,
      refresh: message === ASSIGNED_ADMIN_NOT_ADMIN,
    };
  }
  const failure = reviewFailure(error);
  if (failure.kind !== 'field') return failure;
  if (failure.field === 'reason') return { ...failure, field: 'reason' };
  return { kind: 'alert', message: failure.message, refresh: failure.refresh };
}
