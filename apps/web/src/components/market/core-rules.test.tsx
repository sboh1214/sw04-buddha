import { CONTRACT_TERMS, formatCoin } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { TimeZoneScope } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import { formatInTimeZone, formatKst } from '@/lib/datetime';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { CoreRules, SummaryFacts } from './core-rules';

const times = {
  status: 'open' as const,
  judgingRecord: { pauses: [] },
  closeAt: '2027-03-16T13:00:00Z',
  scheduledJudgementAt: '2027-03-17T02:00:00Z',
  judgementTimeZone: 'Asia/Seoul',
  yesExplanation: '',
  noExplanation: '',
};

describe('detail summary and core rules (#457)', () => {
  it('omits a blank explanation and shows each supplied meaning', () => {
    const none = renderWithQueries(<SummaryFacts market={times} />);
    expect(none).not.toContain('market-explanation-');
    const one = renderWithQueries(
      <SummaryFacts
        market={{ ...times, yesExplanation: '   ', noExplanation: '발표되지 않습니다.' }}
      />,
    );
    expect(byTestId(one, 'market-explanation-yes')).toBeUndefined();
    expect(byTestId(one, 'market-explanation-no')?.text).toContain('발표되지 않습니다.');
    const both = renderWithQueries(
      <SummaryFacts
        market={{ ...times, yesExplanation: '발표합니다.', noExplanation: '발표하지 않습니다.' }}
      />,
    );
    expect(byTestId(both, 'market-explanation-yes')?.text).toContain('발표합니다.');
    expect(byTestId(both, 'market-explanation-no')?.text).toContain('발표하지 않습니다.');
  });

  it('names the absolute close and scheduled judgement separately without promising payment', () => {
    const html = renderWithQueries(<SummaryFacts market={times} />);
    expect(byTestId(html, 'market-summary-close')?.text).toContain(formatKst(times.closeAt));
    const actual = '2027-03-12T10:15:00Z';
    for (const status of ['closed', 'cancelled'] as const) {
      const early = renderWithQueries(
        <SummaryFacts
          market={{
            ...times,
            status,
            judgingRecord: {
              pauses: [
                {
                  notices: [],
                  reason: 'early_result',
                  note: '결과가 먼저 공개되었습니다.',
                  resultPublishedAt: '2027-03-12T09:00:00Z',
                  pausedAt: '2027-03-12T09:05:00Z',
                  reviewResult: null,
                  endKind: 'early_closed',
                  endedAt: actual,
                },
              ],
            },
          }}
        />,
      );
      const closed = byTestId(early, 'market-summary-close')!.text;
      expect(closed).toContain(copy.judgingEarlyClosedAt);
      expect(closed).toContain(formatKst(actual));
      expect(closed).not.toContain(formatKst(times.closeAt));
      if (status === 'cancelled')
        expect(byTestId(early, 'market-summary-judgement')).toBeUndefined();
    }
    const judgement = byTestId(html, 'market-summary-judgement')!.text;
    expect(judgement).toContain('판정 예정');
    expect(judgement).toContain(formatKst(times.scheduledJudgementAt));
    expect(judgement).not.toContain('지급');
    const zone = 'America/New_York';
    const local = renderWithQueries(
      <TimeZoneScope zone={zone} settled>
        <SummaryFacts market={times} />
      </TimeZoneScope>,
    );
    expect(byTestId(local, 'market-summary-close-viewer-zone')?.text).toBe(
      formatInTimeZone(times.closeAt, zone),
    );
    expect(byTestId(local, 'market-summary-judgement-judgement-zone')?.text).toContain(
      formatKst(times.scheduledJudgementAt),
    );
  });

  it('leaves the original schedule in the rules after cancellation, keeping the meanings', () => {
    const cancelled = { ...times, status: 'cancelled' as const, yesExplanation: '발표합니다.' };
    const summary = renderWithQueries(<SummaryFacts market={cancelled} />);
    expect(byTestId(summary, 'market-explanation-yes')?.text).toContain('발표합니다.');
    expect(byTestId(summary, 'market-summary-close')).toBeUndefined();
    expect(byTestId(summary, 'market-summary-judgement')).toBeUndefined();
    expect(summary).not.toContain(copy.marketJudgementAt);
    const rules = renderWithQueries(
      <CoreRules market={{ ...cancelled, yesCondition: '발표하면 YES', primarySource: null }} />,
    );
    expect(byTestId(rules, 'market-core-rules-close')?.text).toContain(formatKst(times.closeAt));
  });

  it('withholds the actual close until the history for the new status arrives', () => {
    const stale = { ...times, judgingRecordStale: true };
    for (const status of ['closed', 'provisional', 'settled'] as const) {
      const html = renderWithQueries(<SummaryFacts market={{ ...stale, status }} />);
      expect(byTestId(html, 'market-summary-close')?.text).toContain('—');
      expect(html).not.toContain(formatKst(times.closeAt));
      expect(byTestId(html, 'market-summary-judgement')?.text).toContain(
        formatKst(times.scheduledJudgementAt),
      );
    }
    const paused = renderWithQueries(<SummaryFacts market={{ ...stale, status: 'paused' }} />);
    expect(byTestId(paused, 'market-summary-close')?.text).toContain(formatKst(times.closeAt));
    const fresh = renderWithQueries(<SummaryFacts market={{ ...times, status: 'closed' }} />);
    expect(byTestId(fresh, 'market-summary-close')?.text).toContain(formatKst(times.closeAt));
  });

  it('renders the full condition, safe source link and all amounts without disclosure controls', () => {
    const yesCondition = '발표 기준\n' + '가'.repeat(1024) + '입니다.';
    const source = { name: '공식 발표', url: 'https://example.org/notice' };
    const html = renderWithQueries(
      <CoreRules market={{ ...times, yesCondition, primarySource: source }} />,
    );
    expect(byTestId(html, 'market-core-rules-yes')?.text).toBe(yesCondition);
    expect(byTestId(html, 'market-core-rules-close')?.text).toContain(formatKst(times.closeAt));
    expect(byTestId(html, 'market-core-rules-source')?.text).toBe(source.name);
    expect(html).toContain(`href="${source.url}"`);
    expect(byTagName(html, 'h2').map((h) => h.text)).toEqual([copy.marketCoreRules]);
    expect(byTagName(html, 'h3').map((h) => h.text)).toEqual(['지급·정산 기준']);
    const payout = byTestId(html, 'market-core-rules-payout')!.text;
    expect(CONTRACT_TERMS.voidPayoutYesCoin).toEqual(CONTRACT_TERMS.voidPayoutNoCoin);
    for (const [outcome, label, amount] of [
      ['correct', copy.marketCorrectContract, 100],
      ['incorrect', copy.marketIncorrectContract, 0],
      ['void', copy.marketVoidContract, 50],
    ] as const) {
      expect(byTestId(html, `market-core-rules-payout-${outcome}`)?.text).toBe(
        label + formatCoin(amount),
      );
    }
    expect(payout).toContain('VOID');
    expect(html).not.toMatch(/<details|<button|aria-expanded/);
    expect(byTestId(html, 'market-core-rules-link-rules')).toBeUndefined();
  });

  it('leads from the detail to the full rules and the VOID payout in the tabs below', () => {
    const html = renderWithQueries(
      <CoreRules market={{ ...times, yesCondition: '발표하면 YES', primarySource: null }} links />,
    );
    for (const [name, label] of [
      ['rules', copy.marketAllRules],
      ['payout', copy.marketVoidRules],
    ]) {
      const link = byTestId(html, `market-core-rules-link-${name}`);
      expect(link?.text).toBe(label);
      expect(link?.attributes.href).toBe(`#${name}`);
    }
  });
});
