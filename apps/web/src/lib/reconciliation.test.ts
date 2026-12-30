import { describe, expect, it } from 'vitest';
import { RECONCILIATION_FINDING_CODES } from '@buddha/shared';
import { copy } from '@/copy';
import { ApiError, type ReconciliationHoldDetail } from './api';
import {
  RECONCILIATION_FINDING_LABEL,
  reconciliationFailure,
  reconciliationFindingLabel,
  reconciliationHoldTarget,
  reconciliationRecoveryState,
  reconciliationTargetDraft,
} from './reconciliation';

const AT = '2026-11-09T01:00:00.000Z';
const cleanHold: ReconciliationHoldDetail = {
  hold: {
    id: '00000000-0000-4000-8000-000000000001',
    scope: 'account',
    targetKey: 'user:holder',
    marketId: null,
    userId: 'holder',
    failureResultId: '10',
    pauseId: null,
    startedAt: AT,
    recoveredAt: null,
  },
  latestResult: {
    id: '11',
    scope: 'account',
    targetKey: 'user:holder',
    marketId: null,
    accountId: '1',
    userId: 'holder',
    source: 'manual',
    passed: true,
    checkedAt: AT,
    ledgerCursor: '3',
    findings: [],
    facts: {},
  },
  recovery: null,
  market: null,
  user: { id: 'holder', nickname: '보유자' },
};

describe('reconciliation recovery state', () => {
  it('lets any known operator recover an active hold, whatever its last audit said', () => {
    expect(reconciliationRecoveryState(cleanHold, undefined)).toMatchObject({
      active: true,
      canRecover: false,
    });
    expect(reconciliationRecoveryState(cleanHold, 'admin')).toMatchObject({
      passed: true,
      canRecover: true,
    });
    for (const latestResult of [null, { ...cleanHold.latestResult!, passed: false }])
      expect(reconciliationRecoveryState({ ...cleanHold, latestResult }, 'admin')).toMatchObject({
        passed: false,
        canRecover: true,
      });
  });
  it('sends a paused market to its resume or early close; a recovered hold is not reopened', () => {
    const market = {
      id: '00000000-0000-4000-8000-000000000004',
      title: '시장',
      status: 'paused' as const,
    };
    expect(reconciliationRecoveryState({ ...cleanHold, market }, 'admin')).toMatchObject({
      paused: true,
      canRecover: false,
    });
    expect(
      reconciliationRecoveryState(
        { ...cleanHold, hold: { ...cleanHold.hold, recoveredAt: AT } },
        'admin',
      ),
    ).toMatchObject({ active: false, canRecover: false });
  });
});

describe('reconciliation input and errors', () => {
  it('validates explicit targets and never rounds an unsafe ledger account identifier', () => {
    expect(reconciliationTargetDraft('account', '9007199254740993')).toBeNull();
    expect(reconciliationTargetDraft('account', '0')).toBeNull();
    expect(reconciliationTargetDraft('market', 'not-a-market')).toBeNull();
    expect(reconciliationTargetDraft('user', '  ')).toBeNull();
    expect(reconciliationTargetDraft('supply', '')).toEqual({ scope: 'supply' });
    expect(reconciliationTargetDraft('account', ' 42 ')).toEqual({
      scope: 'account',
      accountId: '42',
    });
    expect(reconciliationHoldTarget(cleanHold)).toEqual({ scope: 'account', userId: 'holder' });
    expect(
      reconciliationHoldTarget({ ...cleanHold, hold: { ...cleanHold.hold, userId: null } }),
    ).toBeNull();
  });
  it('explains a new failure, a failed recheck, and a paused market', () => {
    for (const [reason, message] of [
      ['stale', copy.reconciliationStale],
      ['not_passed', copy.reconciliationNotPassed],
      ['paused', copy.reconciliationPausePath],
      ['something_else', copy.errUnknown],
    ]) {
      const error = new ApiError(400, {
        code: 'VALIDATION_ERROR',
        message: 'x',
        details: [{ path: ['reconciliation'], message: reason }],
      });
      expect(reconciliationFailure(error)).toEqual({ message, close: false });
    }
    expect(reconciliationFailure(new Error('offline')).message).toBe(copy.errNetwork);
    expect(
      reconciliationFailure(
        new ApiError(403, {
          code: 'FORBIDDEN',
          message: 'x',
          details: [{ path: ['expectedAccountId'], message: 'another account' }],
        }),
      ).close,
    ).toBe(true);
  });
  it('distinguishes an unmatched payout from the principal mismatch on the same market', () => {
    expect(
      reconciliationFindingLabel({ code: 'pair_ledger', detail: 'settlement:payout:27' }),
    ).toBe(copy.reconciliationFindingUnmatchedPayout);
    expect(reconciliationFindingLabel({ code: 'pair_ledger' })).toBe(
      copy.reconciliationFindingPairLedger,
    );
  });
  it('labels every finding in Korean', () => {
    expect(Object.keys(RECONCILIATION_FINDING_LABEL).sort()).toEqual(
      [...RECONCILIATION_FINDING_CODES].sort(),
    );
    for (const text of Object.values(RECONCILIATION_FINDING_LABEL)) expect(text).toMatch(/[가-힣]/);
  });
});
