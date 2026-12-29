import {
  OPEN_HOLD_REASONS,
  OPEN_WARNINGS,
  RELEASE_SETTINGS,
  findExcludedText,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { formatKst } from './datetime';
import { marketMakerReason } from './market-maker';
import {
  OPEN_HOLD_REASONS_NEEDING_REVERT,
  OPEN_HOLD_REASON_LABEL,
  OPEN_WARNING_LABEL,
  knownResultHoldReleaseStale,
  openHoldNote,
  openHoldRows,
  openHoldText,
} from './market-open-hold';

describe('공개 보류 labels (#406, ADR-0228)', () => {
  it('names every reason and warning, each its own words, none of the excluded terms', () => {
    const labels = [
      ...OPEN_HOLD_REASONS.map((reason) => OPEN_HOLD_REASON_LABEL[reason]),
      ...OPEN_WARNINGS.map((warning) => OPEN_WARNING_LABEL[warning]),
    ];
    expect(labels.every((label) => label.length > 0)).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
    // Admin screens only: the bot's account keeps its admin name, as the bot panel says it
    // (copy.marketMakerAccountMissing); the member screens' '운영 유동성' is not asked here.
    for (const label of labels) {
      const hits = findExcludedText(label).filter(
        (hit) => !(hit.feature === 'replaced-term' && hit.match === '운영 마켓메이커'),
      );
      expect(hits, label).toEqual([]);
    }
  });

  it('says 공개 보류 and its reasons as one line', () => {
    expect(openHoldText({ reasons: ['approved_version_mismatch'] })).toBe(
      '공개 보류: 승인 버전 불일치',
    );
    expect(openHoldText({ reasons: ['known_result_hold', 'treasury_insufficient'] })).toBe(
      '공개 보류: 결과 선공개 의심 · 담보·예산 부족',
    );
  });

  it('says when it was checked, by which rules, and the Coin of a treasury reason', () => {
    expect(
      openHoldRows({
        reasons: ['treasury_insufficient'],
        checkedAt: '2026-12-13T03:00:00.000Z',
        recheckVersion: 1,
        settingKeys: [],
        requiredCoin: '10000',
        availableCoin: '400',
      }),
    ).toEqual([
      { label: copy.adminOpenHoldCheckedAt, value: formatKst('2026-12-13T03:00:00.000Z') },
      { label: copy.adminOpenHoldRecheckVersion, value: 'v1' },
      { label: copy.adminOpenHoldRequired, value: '10,000 Coin' },
      { label: copy.adminOpenHoldAvailable, value: '400 Coin' },
    ]);
    expect(
      openHoldRows({
        reasons: ['not_checked'],
        checkedAt: null,
        recheckVersion: null,
        settingKeys: [],
        requiredCoin: null,
        availableCoin: null,
      }),
    ).toEqual([{ label: copy.adminOpenHoldCheckedAt, value: copy.adminOpenHoldNotChecked }]);
  });

  it('names the bot settings a hold waits for', () => {
    const keys = ['market_maker.halt_at_bp', 'realtime.bot_order_ttl_seconds'];
    expect(
      openHoldRows({
        reasons: ['risk_settings_missing'],
        checkedAt: '2026-12-13T03:00:00.000Z',
        recheckVersion: 1,
        settingKeys: keys,
        requiredCoin: null,
        availableCoin: null,
      }).at(-1),
    ).toEqual({
      label: copy.adminOpenHoldSettings,
      value: keys.map((key) => RELEASE_SETTINGS.get(key)!.label).join(' · '),
    });
  });

  it('names the re-check’s reasons on the bot panel’s last open attempt too', () => {
    for (const reason of [
      'approved_version_mismatch',
      'known_result_by_date',
      'lead_close_short',
      'known_result_hold',
      'issue_review_required',
      'market_count_limit',
      'allocation_limit',
      'loss_budget',
    ] as const) {
      expect(marketMakerReason(reason)).toBe(OPEN_HOLD_REASON_LABEL[reason]);
    }
  });
});

describe('공개 보류 note (#406 review)', () => {
  const at = '2026-12-13T03:00:00.000Z';

  it('says the worker has not reached a market 확인 대기 holds', () => {
    expect(openHoldNote({ reasons: ['not_checked'], checkedAt: null })).toBe(
      copy.adminOpenHoldNotCheckedNote,
    );
  });

  it('sends a market back to a draft for a reason no scan mends, whatever else holds it', () => {
    for (const reason of OPEN_HOLD_REASONS_NEEDING_REVERT) {
      for (const checkedAt of [at, null]) {
        expect(openHoldNote({ reasons: [reason], checkedAt }), reason).toBe(
          copy.adminOpenHoldRevertNote,
        );
        expect(openHoldNote({ reasons: ['known_result_hold', reason], checkedAt })).toBe(
          copy.adminOpenHoldRevertNote,
        );
      }
    }
  });

  it('asks for an issue review even when there is a separate manual hold (#442)', () => {
    const reasons = ['known_result_hold', 'issue_review_required'] as const;
    expect(openHoldText({ reasons: [...reasons] })).toBe(
      '공개 보류: 결과 선공개 의심 · 이슈 재검토 필요',
    );
    expect(openHoldNote({ reasons: [...reasons], checkedAt: at })).toBe(
      copy.adminOpenHoldIssueReviewNote,
    );
    expect(
      openHoldNote({ reasons: [...reasons, 'market_maker_approval_missing'], checkedAt: at }),
    ).toBe(copy.adminOpenHoldRevertNote);
  });

  it('requires review and an increase even if the reserved risk falls (#415)', () => {
    const reasons = ['known_result_hold', 'loss_budget'] as const;
    expect(openHoldText({ reasons: [...reasons] })).toBe(
      '공개 보류: 결과 선공개 의심 · 누적 손실 예산에 따른 신규 배정 중단',
    );
    const note = openHoldNote({ reasons: [...reasons], checkedAt: at });
    expect(note).toBe(copy.adminOpenHoldLossBudgetNote);
    expect(note).toContain('자동으로 재개되지 않습니다');
    expect(note).toContain('관리자가 검토한 뒤');
    expect(note).toContain('예산을 늘려야 합니다');
    expect(
      openHoldNote({ reasons: ['market_maker_approval_missing', 'loss_budget'], checkedAt: at }),
    ).toBe(copy.adminOpenHoldRevertNote);
  });

  it('says the next scan opens it once the reasons pass, and a re-check only when one ran', () => {
    const passing = OPEN_HOLD_REASONS.filter(
      (reason) =>
        reason !== 'not_checked' &&
        reason !== 'issue_review_required' &&
        reason !== 'loss_budget' &&
        !OPEN_HOLD_REASONS_NEEDING_REVERT.has(reason),
    );
    expect(passing).toEqual([
      'ledger_hold',
      'known_result_hold',
      'risk_settings_missing',
      'risk_settings_invalid',
      'missing_market_maker',
      'market_maker_funds_inconsistent',
      'market_count_limit',
      'allocation_limit',
      'treasury_missing',
      'treasury_insufficient',
      'treasury_inconsistent',
      'execution_failed',
    ]);
    for (const reason of passing) {
      expect(openHoldNote({ reasons: [reason], checkedAt: at }), reason).toBe(
        copy.adminOpenHoldNote,
      );
    }
    // A 결과 선공개 의심 hold set after the market came due, read live: no attempt since.
    expect(openHoldNote({ reasons: ['known_result_hold'], checkedAt: null })).toBe(
      copy.adminOpenHoldUncheckedNote,
    );
  });

  it('keeps each note free of the excluded terms', () => {
    for (const note of [
      copy.adminOpenHoldNote,
      copy.adminOpenHoldUncheckedNote,
      copy.adminOpenHoldRevertNote,
      copy.adminOpenHoldIssueReviewNote,
      copy.adminOpenHoldLossBudgetNote,
      copy.adminOpenHoldNotCheckedNote,
      copy.adminKnownResultHoldMoved,
      copy.errKnownResultHoldChanged,
    ]) {
      expect(findExcludedText(note), note).toEqual([]);
    }
  });
});

describe('결과 선공개 의심 release dialog (#406 review)', () => {
  it('stands while the hold it showed is the active one and nothing refused it', () => {
    expect(knownResultHoldReleaseStale('42', '42', false)).toBe(false);
  });

  it('holds its confirm once refused as changed since read, before the detail is read again', () => {
    expect(knownResultHoldReleaseStale('42', '42', true)).toBe(true);
  });

  it('holds its confirm once the detail shows another hold or none', () => {
    expect(knownResultHoldReleaseStale('42', '43', true)).toBe(true);
    expect(knownResultHoldReleaseStale('42', '43', false)).toBe(true);
    expect(knownResultHoldReleaseStale('42', null, false)).toBe(true);
  });

  it('is not what holds a dialog opened on no hold (its confirm is off for that already)', () => {
    expect(knownResultHoldReleaseStale(null, '43', false)).toBe(false);
  });
});
