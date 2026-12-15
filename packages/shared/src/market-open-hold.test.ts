import { describe, expect, it } from 'vitest';
import { adminMarketOpeningBudgetSchema, adminMarketOpeningsSchema } from './market.js';
import {
  OPEN_CHECK_GRACE_MS,
  OPEN_HOLD_REASONS,
  OPEN_RECHECK_VERSION,
  adminMarketOpenHoldSchema,
  isBeforeOpen,
  releaseKnownResultHoldBodySchema,
  isOpenHoldReason,
  openHoldOf,
  sortOpenHoldReasons,
  type OpenHoldInput,
} from './market-open-hold.js';

const NOW = new Date('2026-12-13T03:00:00.000Z');
const MINUTE = 60_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

it('keeps the opening budget separate from prior hold evidence and preserves exact Coin (#429)', () => {
  const budget = { requiredCoin: '1024', availableCoin: '9007199254740993', reason: null };
  const row = {
    id: '00000000-0000-4000-8000-000000000429',
    title: 'Scheduled',
    scheduledOpenAt: null,
    closeAt: at(60).toISOString(),
    openReadiness: { hold: null, knownResultHold: null, warnings: [] },
    budget,
  };
  const response = { asOf: NOW.toISOString(), markets: [row] };
  expect(adminMarketOpeningsSchema.parse(response)).toEqual(response);
  expect(adminMarketOpeningBudgetSchema.safeParse({ ...budget, requiredCoin: 1024 }).success).toBe(
    false,
  );
  expect(
    adminMarketOpeningBudgetSchema.safeParse({ ...budget, reason: 'not_checked' }).success,
  ).toBe(false);
});

/** A SCHEDULED market due a minute ago, approved an hour ago, configured, never attempted. */
const DUE: OpenHoldInput = {
  status: 'scheduled',
  scheduledOpenAt: at(-1),
  closeAt: at(7 * 24 * 60),
  liquidityConfigured: true,
  statusEventAt: at(-60),
  attempt: null,
  knownResultHoldActive: false,
};

const attempt = (
  reasons: string[] | null,
  minutes = 0,
  extra: Partial<NonNullable<OpenHoldInput['attempt']>> = {},
): NonNullable<OpenHoldInput['attempt']> => ({
  lastAttemptAt: at(minutes),
  reason: reasons?.[0] ?? 'treasury_insufficient',
  holdReasons: reasons,
  recheckVersion: reasons === null ? null : OPEN_RECHECK_VERSION,
  requiredCoin: 10_000n,
  availableCoin: 400n,
  succeededAt: null,
  ...extra,
});

describe('openHoldOf (#406, ADR-0228)', () => {
  it('shows none for a market that is not a due SCHEDULED one: members and admins see 개장 예정', () => {
    expect(openHoldOf({ ...DUE, scheduledOpenAt: at(1) }, NOW)).toBeNull();
    expect(openHoldOf({ ...DUE, scheduledOpenAt: null }, NOW)).toBeNull();
    for (const status of ['draft', 'review', 'open', 'paused', 'closed'] as const) {
      expect(openHoldOf({ ...DUE, status, attempt: attempt(['ledger_hold']) }, NOW)).toBeNull();
    }
  });

  it('shows none while a due market nothing holds waits for the open, not_checked after the grace', () => {
    // A '즉시' approval: due at its decision instant, which is its status event's too.
    expect(openHoldOf({ ...DUE, scheduledOpenAt: NOW, statusEventAt: NOW }, NOW)).toBeNull();
    expect(openHoldOf(DUE, NOW)).toBeNull();
    const late = new Date(DUE.scheduledOpenAt!.getTime() + OPEN_CHECK_GRACE_MS);
    expect(openHoldOf(DUE, new Date(late.getTime() - 1))).toBeNull();
    expect(openHoldOf(DUE, late)).toEqual({
      reasons: ['not_checked'],
      checkedAt: null,
      recheckVersion: null,
      requiredCoin: null,
      availableCoin: null,
    });
    // Due since the approval, not since the scheduled open, for one approved past it.
    expect(openHoldOf({ ...DUE, scheduledOpenAt: at(-60), statusEventAt: at(-1) }, NOW)).toBeNull();
  });

  it('shows close_passed alone once the close has come: it never opens', () => {
    expect(
      openHoldOf({ ...DUE, closeAt: NOW, attempt: attempt(['treasury_insufficient']) }, NOW)
        ?.reasons,
    ).toEqual(['close_passed']);
  });

  it('reads every reason of the attempt made since it became due, in order, with its version', () => {
    const hold = openHoldOf(
      { ...DUE, attempt: attempt(['known_result_hold', 'approved_version_mismatch'], 0) },
      NOW,
    );
    expect(hold).toEqual({
      reasons: ['approved_version_mismatch'],
      checkedAt: NOW.toISOString(),
      recheckVersion: OPEN_RECHECK_VERSION,
      requiredCoin: null,
      availableCoin: null,
    });
    // The hold is read live: active, it is a reason whatever the record says.
    expect(
      openHoldOf({ ...DUE, knownResultHoldActive: true, attempt: attempt(['ledger_hold']) }, NOW)
        ?.reasons,
    ).toEqual(['ledger_hold', 'known_result_hold']);
    expect(adminMarketOpenHoldSchema.safeParse(hold).success).toBe(true);
  });

  it('keeps a generated issue review separate from a releasable result hold in v2 (#442)', () => {
    const recorded = attempt(
      ['liquidity_missing', 'issue_review_required', 'known_result_hold'],
      0,
      {
        recheckVersion: 2,
      },
    );
    const due = { ...DUE, liquidityConfigured: false, attempt: recorded };
    const hold = openHoldOf({ ...due, knownResultHoldActive: true }, NOW);
    expect(adminMarketOpenHoldSchema.parse(hold)).toMatchObject({
      reasons: ['known_result_hold', 'issue_review_required', 'liquidity_missing'],
      recheckVersion: 2,
    });
    expect(openHoldOf(due, NOW)?.reasons).toEqual(['issue_review_required', 'liquidity_missing']);
    expect(
      openHoldOf({ ...DUE, attempt: attempt(['ledger_hold'], 0, { recheckVersion: 1 }) }, NOW),
    ).toMatchObject({ reasons: ['ledger_hold'], recheckVersion: 1 });
  });

  it.each(['market_count_limit', 'allocation_limit'])(
    'reports the v3 %s hold separately from a treasury shortfall (#413)',
    (reason) => {
      const hold = openHoldOf(
        { ...DUE, attempt: attempt([reason], 0, { recheckVersion: 3 }) },
        NOW,
      );
      expect(adminMarketOpenHoldSchema.parse(hold)).toEqual({
        reasons: [reason],
        checkedAt: NOW.toISOString(),
        recheckVersion: 3,
        requiredCoin: null,
        availableCoin: null,
      });
    },
  );

  it('reports a v4 loss-budget hold without treasury amounts or a manual release (#415)', () => {
    expect(OPEN_RECHECK_VERSION).toBe(4);
    const due = { ...DUE, attempt: attempt(['loss_budget', 'known_result_hold']) };
    const hold = openHoldOf(due, NOW);
    expect(adminMarketOpenHoldSchema.parse(hold)).toEqual({
      reasons: ['loss_budget'],
      checkedAt: NOW.toISOString(),
      recheckVersion: 4,
      requiredCoin: null,
      availableCoin: null,
    });
    expect(openHoldOf({ ...due, knownResultHoldActive: true }, NOW)?.reasons).toEqual([
      'known_result_hold',
      'loss_budget',
    ]);
    expect(openHoldOf({ ...due, status: 'open' }, NOW)).toBeNull();
  });

  it('names the Coin of a treasury reason (담보·예산 부족) and no other', () => {
    expect(openHoldOf({ ...DUE, attempt: attempt(['treasury_insufficient']) }, NOW)).toMatchObject({
      reasons: ['treasury_insufficient'],
      requiredCoin: '10000',
      availableCoin: '400',
    });
  });

  it('reads a pre-#406 attempt as its one reason with no version', () => {
    expect(
      openHoldOf({ ...DUE, attempt: attempt(null, 0, { reason: 'risk_settings_missing' }) }, NOW),
    ).toMatchObject({ reasons: ['risk_settings_missing'], recheckVersion: null });
  });

  it('ignores an attempt from before the market became due or before its approval', () => {
    const late = at(OPEN_CHECK_GRACE_MS / MINUTE + 1);
    expect(openHoldOf({ ...DUE, attempt: attempt(['ledger_hold'], -2) }, NOW)).toBeNull();
    expect(openHoldOf({ ...DUE, attempt: attempt(['ledger_hold'], -2) }, late)?.reasons).toEqual([
      'not_checked',
    ]);
    expect(
      openHoldOf({ ...DUE, statusEventAt: at(0.5), attempt: attempt(['ledger_hold'], 0) }, late)
        ?.reasons,
    ).toEqual(['not_checked']);
  });

  it('reads the liquidity and the hold live: a released hold waits for the next attempt', () => {
    expect(openHoldOf({ ...DUE, liquidityConfigured: false }, NOW)?.reasons).toEqual([
      'liquidity_missing',
    ]);
    // Released: nothing holds it, and it waits from its last attempt, not from its due instant.
    const released = { ...DUE, scheduledOpenAt: at(-60), attempt: attempt(['known_result_hold']) };
    expect(openHoldOf(released, NOW)).toBeNull();
    const late = new Date(NOW.getTime() + OPEN_CHECK_GRACE_MS);
    expect(openHoldOf(released, late)).toMatchObject({
      reasons: ['not_checked'],
      checkedAt: NOW.toISOString(),
    });
  });

  it('keeps unknown stored reasons out', () => {
    const late = new Date(NOW.getTime() + OPEN_CHECK_GRACE_MS);
    expect(openHoldOf({ ...DUE, attempt: attempt(['something_else']) }, late)?.reasons).toEqual([
      'not_checked',
    ]);
    expect(isOpenHoldReason('treasury_insufficient')).toBe(true);
    expect(isOpenHoldReason('nope')).toBe(false);
  });

  it('orders reasons as OPEN_HOLD_REASONS does, each once', () => {
    expect(
      sortOpenHoldReasons(['treasury_insufficient', 'ledger_hold', 'ledger_hold', 'close_passed']),
    ).toEqual(['close_passed', 'ledger_hold', 'treasury_insufficient']);
    expect(new Set(OPEN_HOLD_REASONS).size).toBe(OPEN_HOLD_REASONS.length);
  });

  it('takes the id of the hold the release dialog showed', () => {
    const body = { reason: '확인함', expectedAccountId: 'a' };
    expect(releaseKnownResultHoldBodySchema.safeParse({ ...body, holdId: '42' }).success).toBe(
      true,
    );
    for (const holdId of [undefined, '', '0', '042', '-1', '1.5', 42]) {
      expect(releaseKnownResultHoldBodySchema.safeParse({ ...body, holdId }).success).toBe(false);
    }
  });

  it('reads the 공개 준비 before the open only', () => {
    expect(['draft', 'review', 'scheduled'].every((s) => isBeforeOpen(s as 'draft'))).toBe(true);
    expect(isBeforeOpen('open')).toBe(false);
  });
});
