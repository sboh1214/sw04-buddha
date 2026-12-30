import { MARKET_CANCEL_REFUSALS, MARKET_STATUSES } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { type AdminMarket, ApiError } from './api';
import { cancelChanged, cancelFailure, showsCancelPanel } from './market-cancel';

const apiError = (status: number, code: string, details?: unknown) =>
  new ApiError(status, {
    code,
    message: 'x',
    ...(details === undefined ? {} : { details }),
  } as never);
const refused = (path: string, message: string) =>
  apiError(400, 'VALIDATION_ERROR', [{ path: [path], message }]);

const cancellation: NonNullable<AdminMarket['judgingRecord']['cancellation']> = {
  reason: '출처가 사라졌습니다.',
  cancelledAt: '2026-11-05T04:00:00.000Z',
};
/** The parts of a judging record the panel reads: whether the market was cancelled. */
const recordOf = (value: typeof cancellation | null) =>
  ({ cancellation: value }) as AdminMarket['judgingRecord'];

/** 시장 취소's pure half (#20, ADR-0117): when the panel is drawn and what a refusal says. */
describe('the 시장 취소 panel’s rules', () => {
  it('is drawn on a scheduled market and on a cancelled one', () => {
    for (const status of MARKET_STATUSES) {
      expect(showsCancelPanel({ status, judgingRecord: recordOf(null) }), status).toBe(
        status === 'scheduled',
      );
    }
    expect(showsCancelPanel({ status: 'cancelled', judgingRecord: recordOf(cancellation) })).toBe(
      true,
    );
  });

  it('says why a dialog’s cancel no longer stands: the market left SCHEDULED, or came back to it', () => {
    const opened = { statusEventId: 'event-1' };
    expect(cancelChanged(opened, { status: 'scheduled', statusEventId: 'event-1' })).toBeNull();
    for (const status of MARKET_STATUSES.filter((value) => value !== 'scheduled')) {
      expect(cancelChanged(opened, { status, statusEventId: 'event-2' }), status).toBe(
        copy.errMarketCancelStatus,
      );
    }
    expect(cancelChanged(opened, { status: 'scheduled', statusEventId: 'event-3' })).toBe(
      copy.errMarketCancelStale,
    );
  });
});

describe('cancelFailure', () => {
  it('closes on another account’s cookie, and says a session, a role or the market gone', () => {
    const another = apiError(403, 'FORBIDDEN', [
      { path: ['expectedAccountId'], message: 'session belongs to another account' },
    ]);
    expect(cancelFailure(another)).toEqual({
      kind: 'toast',
      message: copy.sessionChanged,
    });
    expect(cancelFailure(apiError(401, 'UNAUTHENTICATED'))).toEqual({
      kind: 'alert',
      message: copy.errUnauthenticated,
      refresh: false,
    });
    expect(cancelFailure(apiError(403, 'FORBIDDEN'))).toMatchObject({
      message: copy.adminOnly,
    });
    expect(cancelFailure(apiError(404, 'NOT_FOUND'))).toEqual({
      kind: 'alert',
      message: copy.adminMarketNotFound,
      refresh: true,
    });
    expect(cancelFailure(new Error('offline'))).toMatchObject({
      message: copy.errNetwork,
    });
  });

  it('says the market’s state and a SCHEDULED state gone since, and reads again', () => {
    const { status, cancel } = MARKET_CANCEL_REFUSALS;
    expect(cancelFailure(refused('status', status.notScheduled))).toEqual({
      kind: 'alert',
      message: copy.errMarketCancelStatus,
      refresh: true,
    });
    expect(cancelFailure(refused('cancel', cancel.stale))).toEqual({
      kind: 'alert',
      message: copy.errMarketCancelStale,
      refresh: true,
    });
  });

  it('puts a refused reason under the field, and anything else as invalid', () => {
    expect(cancelFailure(refused('reason', 'Too small'))).toEqual({
      kind: 'field',
      message: copy.errMarketReviewReason,
    });
    expect(cancelFailure(refused('other', 'x'))).toEqual({
      kind: 'alert',
      message: copy.errMarketInvalid,
      refresh: false,
    });
  });
});
