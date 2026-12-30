import { MAX_COIN_AMOUNT } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { treasury } from '@/test/treasury';
import { ApiError } from './api';
import { treasuryAvailableAfter, treasuryFailure, treasuryIssueDraft } from './treasury';

describe('treasury issuance drafts', () => {
  it('keeps integer Coin exact and requires a bounded, trimmed reason', () => {
    expect(treasuryIssueDraft(` ${MAX_COIN_AMOUNT} `, ' planned allocation ')).toEqual({
      amountCoin: String(MAX_COIN_AMOUNT),
      reason: 'planned allocation',
      validAmount: true,
      ready: true,
    });
    for (const amount of [
      '',
      '0',
      '-1',
      '1.5',
      '1e3',
      '01',
      String(MAX_COIN_AMOUNT + 1n),
      '9'.repeat(1000),
    ])
      expect(treasuryIssueDraft(amount, 'reason').ready, amount).toBe(false);
    for (const reason of ['', ' ', 'x'.repeat(501)])
      expect(treasuryIssueDraft('1', reason).ready).toBe(false);
  });
  it('names the largest amount in the refusal', () => {
    expect(MAX_COIN_AMOUNT).toBe(1_000n * 10n ** 12n);
    expect(copy.treasuryIssueAmountInvalid).toContain('1 이상 1,000조 이하');
  });
  it('adds to the available Coin, starting from nothing before the first issuance', () => {
    expect(treasuryAvailableAfter(treasury, '500')).toBe(1_500n);
    expect(
      treasuryAvailableAfter(
        { ...treasury, accountId: null, status: 'uninitialized', availableCoin: null },
        '500',
      ),
    ).toBe(500n);
    expect(treasuryAvailableAfter(undefined, '500')).toBeNull();
    expect(treasuryAvailableAfter({ ...treasury, status: 'inconsistent' }, '500')).toBeNull();
  });
  it('maps issuance refusals by code and field, and distinguishes account changes and failed reads', () => {
    const validation = (path: string, message: string) =>
      new ApiError(400, {
        code: 'VALIDATION_ERROR',
        message,
        details: [{ path: [path], message }],
      });
    expect(treasuryFailure(validation('treasuryIssue', 'treasury_inconsistent')).message).toBe(
      copy.treasuryIssueLedgerMismatch,
    );
    expect(treasuryFailure(validation('anotherField', 'treasury_inconsistent')).message).toBe(
      copy.errUnknown,
    );
    expect(
      treasuryFailure(new ApiError(503, { code: 'INTERNAL', message: 'unavailable' })).message,
    ).toBe(copy.errUnknown);
    expect(
      treasuryFailure(new ApiError(409, { code: 'DUPLICATE_REQUEST', message: 'used' })),
    ).toEqual({ message: copy.treasuryIssueDuplicate, close: true });
    expect(
      treasuryFailure(
        new ApiError(403, {
          code: 'FORBIDDEN',
          message: 'changed',
          details: [{ path: ['expectedAccountId'], message: 'mismatch' }],
        }),
      ),
    ).toEqual({ message: copy.sessionChanged, close: true });
  });
});
