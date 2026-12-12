import { OPEN_HOLD_REASONS, OPEN_WARNINGS, findExcludedText } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { formatKst } from './datetime';
import { marketMakerReason } from './market-maker';
import {
  OPEN_HOLD_REASON_LABEL,
  OPEN_WARNING_LABEL,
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
        requiredCoin: null,
        availableCoin: null,
      }),
    ).toEqual([{ label: copy.adminOpenHoldCheckedAt, value: copy.adminOpenHoldNotChecked }]);
    expect(
      openHoldRows({
        reasons: ['ledger_hold'],
        checkedAt: '2026-12-13T03:00:00.000Z',
        recheckVersion: null,
        requiredCoin: null,
        availableCoin: null,
      })[1],
    ).toEqual({
      label: copy.adminOpenHoldRecheckVersion,
      value: copy.adminOpenHoldRecheckVersionLegacy,
    });
  });

  it('names the re-check’s reasons on the bot panel’s last open attempt too', () => {
    for (const reason of [
      'approved_version_mismatch',
      'known_result_by_date',
      'lead_close_short',
      'known_result_hold',
    ] as const) {
      expect(marketMakerReason(reason)).toBe(OPEN_HOLD_REASON_LABEL[reason]);
    }
  });
});
