import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { type AdminMarket, ApiError } from './api';
import {
  assignedAdminDraft,
  assignedAdminFailure,
  assignedAdminText,
  assignedBudgetText,
  botSettingsVersionText,
  canChangeAssignedAdmin,
  formerAssignedAdmin,
} from './market-assigned-admin';

const apiError = (status: number, code: string, message = 'x', details?: unknown) =>
  new ApiError(status, {
    code,
    message,
    ...(details === undefined ? {} : { details }),
  } as never);

const REASON = '휴가로 운영을 넘깁니다.';
const ADMIN = { id: 'admin-1', nickname: '운영자', source: 'assigned', isAdmin: true } as const;

describe('운영 설정 (#401, ADR-0222)', () => {
  it('names the bot settings version and the budget, or says none is registered', () => {
    const none = { current: null, openedVersion: null, history: [] };
    expect(botSettingsVersionText(none)).toBe(copy.adminMarketOperationsNone);
    expect(assignedBudgetText(none)).toBe(copy.adminMarketOperationsNone);
    const liquidity = {
      ...none,
      current: { version: 2, budgetCoin: '10000' },
    } as unknown as AdminMarket['liquidity'];
    expect(botSettingsVersionText(liquidity)).toBe('v2');
    expect(assignedBudgetText(liquidity)).toBe('10,000 Coin');
  });

  it('names the 담당 관리자 by nickname, a closed account as former, and none as unset', () => {
    expect(assignedAdminText(ADMIN)).toBe('운영자');
    expect(assignedAdminText({ ...ADMIN, nickname: null })).toBe(copy.postAuthorFormer);
    expect(assignedAdminText(null)).toBe(copy.adminMarketAssignedAdminUnset);
  });

  it('marks a draft’s stored 담당 관리자 that lost the role, once the admins are read', () => {
    const admins = [{ id: 'admin-1' }, { id: 'admin-2' }];
    expect(formerAssignedAdmin('admin-3', admins)).toBe(true);
    expect(formerAssignedAdmin('admin-3', [])).toBe(true);
    expect(formerAssignedAdmin('admin-2', admins)).toBe(false);
    // None stored, or the list not read yet: nothing to mark.
    expect(formerAssignedAdmin('', admins)).toBe(false);
    expect(formerAssignedAdmin('admin-3', undefined)).toBe(false);
  });

  it('offers the change on every market past its draft', () => {
    expect(canChangeAssignedAdmin('draft')).toBe(false);
    for (const status of ['review', 'scheduled', 'open', 'paused', 'settled'] as const) {
      expect(canChangeAssignedAdmin(status), status).toBe(true);
    }
  });

  it('takes another admin and a reason', () => {
    expect(assignedAdminDraft('admin-2', REASON, ADMIN)).toEqual({
      ready: true,
      unchanged: false,
      reason: REASON,
    });
    // The first pick on a market without one, the approver's read counting as one.
    expect(assignedAdminDraft('admin-2', REASON, null).ready).toBe(true);
    expect(assignedAdminDraft('admin-1', REASON, { ...ADMIN, source: 'approver' })).toMatchObject({
      ready: false,
      unchanged: true,
    });
    expect(assignedAdminDraft('', REASON, ADMIN).ready).toBe(false);
    expect(assignedAdminDraft('admin-2', '  ', ADMIN).ready).toBe(false);
  });

  it('says a refusal under the pick, under the reason, or as the review dialogs say it', () => {
    const refusal = (message: string) =>
      assignedAdminFailure(
        apiError(400, 'VALIDATION_ERROR', 'x', [{ path: ['assignedAdminId'], message }]),
      );
    expect(refusal('unchanged')).toEqual({
      kind: 'field',
      field: 'assignedAdminId',
      message: copy.errMarketAssignedAdminUnchanged,
      refresh: true,
    });
    expect(refusal('not an admin')).toEqual({
      kind: 'field',
      field: 'assignedAdminId',
      message: copy.errMarketAssignedAdmin,
      refresh: true,
    });
    expect(
      assignedAdminFailure(
        apiError(400, 'VALIDATION_ERROR', 'x', [{ path: ['reason'], message: 'Too small' }]),
      ),
    ).toMatchObject({ kind: 'field', field: 'reason' });
    expect(assignedAdminFailure(apiError(404, 'NOT_FOUND'))).toEqual({
      kind: 'alert',
      message: copy.adminMarketNotFound,
      refresh: true,
    });
  });
});
