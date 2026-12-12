import { describe, expect, it } from 'vitest';
import {
  OPEN_HOLD_REASONS,
  OPEN_RECHECK_VERSION,
  adminMarketOpenHoldSchema,
  isBeforeOpen,
  isOpenHoldReason,
  openHoldOf,
  sortOpenHoldReasons,
  type OpenHoldInput,
} from './market-open-hold.js';

const NOW = new Date('2026-12-13T03:00:00.000Z');
const MINUTE = 60_000;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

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

  it('says a due market not checked yet waits for the next scan', () => {
    expect(openHoldOf(DUE, NOW)).toEqual({
      reasons: ['not_checked'],
      checkedAt: null,
      recheckVersion: null,
      requiredCoin: null,
      availableCoin: null,
    });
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
    expect(openHoldOf({ ...DUE, attempt: attempt(['ledger_hold'], -2) }, NOW)?.reasons).toEqual([
      'not_checked',
    ]);
    expect(
      openHoldOf({ ...DUE, statusEventAt: at(0.5), attempt: attempt(['ledger_hold'], 0) }, NOW)
        ?.reasons,
    ).toEqual(['not_checked']);
  });

  it('reads the liquidity and the hold live: a released hold waits for the next scan', () => {
    expect(openHoldOf({ ...DUE, liquidityConfigured: false }, NOW)?.reasons).toEqual([
      'liquidity_missing',
    ]);
    expect(openHoldOf({ ...DUE, attempt: attempt(['known_result_hold']) }, NOW)?.reasons).toEqual([
      'not_checked',
    ]);
  });

  it('keeps unknown stored reasons out', () => {
    expect(openHoldOf({ ...DUE, attempt: attempt(['something_else']) }, NOW)?.reasons).toEqual([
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

  it('reads the 공개 준비 before the open only', () => {
    expect(['draft', 'review', 'scheduled'].every((s) => isBeforeOpen(s as 'draft'))).toBe(true);
    expect(isBeforeOpen('open')).toBe(false);
  });
});
