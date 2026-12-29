import { describe, expect, it } from 'vitest';
import * as z from 'zod';
import {
  APPROVAL_KIND_MAX_LENGTH,
  APPROVAL_KIND_PATTERN,
  APPROVAL_REASON_MAX_LENGTH,
} from './approvals.js';
import { MARKET_EVENT_TYPES, MARKET_RESULTS } from './enums.js';
import { findExcludedIdentifier, findExcludedText } from './guards/excluded.js';
import {
  MARKET_CANCEL_APPROVAL_KIND,
  MARKET_CANCEL_REFUSALS,
  MARKET_CANCEL_SOURCES,
  MARKET_NO_FILL_CANCEL_REASON,
  cancelMarketBodySchema,
  marketCancelledPayloadSchema,
} from './market-cancel.js';
import { MARKET_LIFECYCLE_TRANSITIONS, canTransitionMarket } from './market-lifecycle.js';
import { marketRejectReason } from './orders.js';

const at = '2026-11-08T00:00:00.000Z';
const account = 'admin-1';
const requestId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const pauseId = '6c1d2e3f-4a5b-4c6d-9e7f-8091a2b3c4d5';

const paths = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join('.')) ?? [];

describe('거래 없는 시장의 취소 (#20, ADR-0107 결정 5)', () => {
  it('names its approval kind like every consumer', () => {
    expect(MARKET_CANCEL_APPROVAL_KIND).toBe('market_cancel');
    expect(APPROVAL_KIND_PATTERN.test(MARKET_CANCEL_APPROVAL_KIND)).toBe(true);
    expect(MARKET_CANCEL_APPROVAL_KIND.length).toBeLessThanOrEqual(APPROVAL_KIND_MAX_LENGTH);
  });

  it('reaches CANCELLED from SCHEDULED, OPEN and PAUSED only, never from CLOSED', () => {
    expect(
      Object.entries(MARKET_LIFECYCLE_TRANSITIONS)
        .filter(([, to]) => (to as readonly string[]).includes('cancelled'))
        .map(([from]) => from),
    ).toEqual(['scheduled', 'open', 'paused']);
    expect(canTransitionMarket('closed', 'cancelled')).toBe(false);
    expect(MARKET_LIFECYCLE_TRANSITIONS.cancelled).toEqual([]);
    // One event type for the three paths; a new order on it is refused 마감 (#177 8항's nine).
    expect(MARKET_EVENT_TYPES).toContain('cancelled');
    expect(marketRejectReason('cancelled')).toBe('closed');
    expect(MARKET_CANCEL_SOURCES).toEqual(['job', 'early_close', 'operator']);
  });

  it('stores one system sentence for both automatic cancels, with no excluded word', () => {
    expect(MARKET_NO_FILL_CANCEL_REASON.trim()).toBe(MARKET_NO_FILL_CANCEL_REASON);
    expect(MARKET_NO_FILL_CANCEL_REASON.length).toBeLessThanOrEqual(APPROVAL_REASON_MAX_LENGTH);
    expect(findExcludedText(MARKET_NO_FILL_CANCEL_REASON)).toEqual([]);
    // A public sentence never hints that accounts other than people's trade, nor names a result.
    expect(MARKET_NO_FILL_CANCEL_REASON).not.toContain('사용자');
    for (const result of MARKET_RESULTS) {
      expect(MARKET_NO_FILL_CANCEL_REASON).not.toContain(result);
    }
  });

  it('names its refusals apart under each path', () => {
    expect(MARKET_CANCEL_REFUSALS).toEqual({
      status: { notScheduled: 'not scheduled' },
      cancel: { stale: 'stale' },
    });
  });

  it('stores and answers names no excluded feature reads', () => {
    for (const name of [
      MARKET_CANCEL_APPROVAL_KIND,
      ...MARKET_CANCEL_SOURCES,
      'cancelled',
      'cancelledAt',
      'statusEventId',
    ]) {
      expect(findExcludedIdentifier(name, 'api'), name).toEqual([]);
      expect(findExcludedIdentifier(name, 'storage'), name).toEqual([]);
    }
  });
});

describe('the cancel body', () => {
  it('takes the SCHEDULED state on screen, a trimmed reason and the account', () => {
    const body = {
      statusEventId: '12',
      reason: ' 결과가 이미 정해졌다 ',
      expectedAccountId: account,
    };
    expect(cancelMarketBodySchema.parse(body)).toEqual({
      statusEventId: '12',
      reason: '결과가 이미 정해졌다',
      expectedAccountId: account,
    });
    expect(cancelMarketBodySchema.parse({ ...body, statusEventId: null }).statusEventId).toBeNull();
    for (const reason of ['', ' ', 'x'.repeat(APPROVAL_REASON_MAX_LENGTH + 1), undefined]) {
      expect(paths(cancelMarketBodySchema.safeParse({ ...body, reason }))).toEqual(['reason']);
    }
    for (const field of ['statusEventId', 'expectedAccountId']) {
      expect(paths(cancelMarketBodySchema.safeParse({ ...body, [field]: undefined }))).toEqual([
        field,
      ]);
    }
  });
});

describe('the cancel records', () => {
  it('parse the cancelled event’s payload by its source', () => {
    const job = { cancelledAt: at, source: 'job', reason: MARKET_NO_FILL_CANCEL_REASON };
    const early = {
      cancelledAt: at,
      source: 'early_close',
      reason: MARKET_NO_FILL_CANCEL_REASON,
      pauseId,
      approvalId: requestId,
      reviewResult: 'not_judgeable',
    };
    const operator = {
      cancelledAt: at,
      source: 'operator',
      reason: '사건이 개장 전에 끝났다.',
      approvalId: requestId,
    };
    for (const payload of [job, early, { ...early, reviewResult: null }, operator]) {
      expect(marketCancelledPayloadSchema.parse(payload)).toEqual(payload);
    }
    expect(marketCancelledPayloadSchema.safeParse({ ...job, source: 'close' }).success).toBe(false);
    const { pauseId: _pauseId, ...earlyWithoutPause } = early;
    expect(paths(marketCancelledPayloadSchema.safeParse(earlyWithoutPause))).toEqual(['pauseId']);
    const { approvalId: _approvalId, ...operatorWithoutApproval } = operator;
    expect(paths(marketCancelledPayloadSchema.safeParse(operatorWithoutApproval))).toEqual([
      'approvalId',
    ]);
  });
});

describe('the OpenAPI component id of the cancel', () => {
  it('is named and converts', () => {
    expect(z.globalRegistry.get(cancelMarketBodySchema)?.id).toBe('CancelMarketBody');
    expect(() => z.toJSONSchema(cancelMarketBodySchema)).not.toThrow();
  });
});
