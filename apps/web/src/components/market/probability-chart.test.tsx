import { describe, expect, it } from 'vitest';
import { TimeZoneScope } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import { ticksKey } from '@/lib/market-keys';
import { type ChartTick } from '@/lib/chart';
import { byId, byTagName, byTestId, renderWithQueries } from '@/test/render';
import { ProbabilityChart, type ProbabilityChartProps } from './probability-chart';

const marketId = '8cc58215-042e-4cdb-b9a5-1c9761ec60b9';
const from = '2026-09-07T00:00:00.000Z';
const to = '2026-09-08T00:00:00.000Z';
const points = [
  { fillId: '9007199254740993', ts: '2026-09-07T02:15:08.204Z', pYesBp: 5100, quantity: 7 },
  { fillId: '9007199254740994', ts: '2026-09-07T02:15:08.204Z', pYesBp: 8900, quantity: 1234 },
  { fillId: '9007199254740995', ts: '2026-09-07T02:15:31.000Z', pYesBp: 5700, quantity: 22 },
];

function paint(
  fills: ChartTick[],
  patch: Partial<ProbabilityChartProps> = {},
  zone = 'Asia/Seoul',
  tradeCount = fills.length,
) {
  const last = fills.at(-1);
  const range = patch.defaultRange ?? (patch.status === 'closed' ? 'all' : '1D');
  return renderWithQueries(
    <TimeZoneScope zone={zone} settled>
      <ProbabilityChart
        marketId={marketId}
        label="시장"
        currentBp={last?.pYesBp ?? null}
        currentTradeCount={tradeCount}
        lastFillAt={last?.ts ?? null}
        status="open"
        {...patch}
      />
    </TimeZoneScope>,
    [
      [
        ticksKey(marketId, range),
        { from, to, points: fills, tradeCount, asOf: to, truncated: false },
      ],
    ],
  );
}

describe('ProbabilityChart', () => {
  it('opens on YES and one day and exposes a named 4-option range', () => {
    const html = paint(points);
    expect(byTestId(html, 'chart-range')?.attributes['aria-label']).toBe(copy.chartRangeLabel);
    expect(byTestId(html, 'chart-range')?.text).toBe('1시간1일1주전체');
    expect(byTestId(html, 'chart-side')?.text).toBe('YESNO');
    expect(byTestId(html, 'chart-no-complement')).toBeUndefined();
    expect(
      byTagName(html, 'input')
        .filter((el) => el.attributes.checked !== undefined)
        .map((el) => el.attributes.value),
    ).toEqual(['YES', '1D']);
    expect(byTestId(html, 'probability-chart-svg')?.attributes['aria-label']).toContain(
      'YES · 시작 51 Coin, 최고 89 Coin, 최저 51 Coin, 현재 57 Coin',
    );
    expect(byTestId(html, 'probability-chart-dot')).toBeDefined();
    expect(byTestId(html, 'probability-chart-line')?.attributes.d).toContain('V18');
    expect(byTestId(html, 'probability-chart-shade')).toBeDefined();
    expect(byTestId(html, 'chart-no-hold-label')?.text).toBe('2026.09.07 11:15 이후 체결 없음');
    expect(byTestId(html, 'chart-readout')?.attributes.role).toBe('tooltip');
    expect(byTagName(html, 'button').map((button) => button.text)).toContain(copy.chartPrevious);
  });

  it.each([
    { bp: 100, expected: ['10 Coin', '5 Coin', '0 Coin'] },
    { bp: 9900, expected: ['100 Coin', '95 Coin', '90 Coin'] },
  ])('labels all three axis ticks in Coin at the $bp bp edge', ({ bp, expected }) => {
    const html = paint([{ fillId: '1', ts: to, pYesBp: bp, quantity: 1 }]);
    const labels = byTagName(html, 'span').filter(
      (el) => el.attributes['data-testid'] === 'probability-chart-axis-label',
    );
    expect(labels.map((label) => label.text)).toEqual(expected);
    expect(labels.every((label) => label.attributes['aria-hidden'] === 'true')).toBe(true);
    expect(byTestId(html, 'probability-chart')?.text).not.toContain('%');
  });

  it('provides a linked, chronological table with exact local times, quantity and the peak price', () => {
    const html = paint(points, {}, 'America/New_York');
    const tableId = byTestId(html, 'probability-chart-svg')?.attributes['aria-describedby'];
    const table = byId(html, tableId ?? '');
    expect(table?.text).toContain('YES 시각별 시장가격');
    expect(table?.text).toContain('수량');
    expect(
      byTagName(html, 'tr')
        .map((r) => r.text)
        .slice(1),
    ).toEqual([
      '2026.09.06 22:15:08.204 (GMT-4)51 Coin7계약',
      '2026.09.06 22:15:08.204 (GMT-4)89 Coin1,234계약',
      '2026.09.06 22:15:31 (GMT-4)57 Coin22계약',
    ]);
    expect(byTestId(html, 'chart-no-hold-label')?.text).toBe(
      '2026.09.06 (GMT-4) 22:15 이후 체결 없음',
    );
  });

  it('prints only the empty notice when there has never been a fill', () => {
    const html = paint([]);
    expect(byTestId(html, 'probability-chart-empty')?.text).toBe('체결 없음');
    for (const id of [
      'probability-chart-svg',
      'probability-chart-dot',
      'chart-side',
      'chart-no-hold-label',
    ]) {
      expect(byTestId(html, id)).toBeUndefined();
    }
    expect(byTagName(html, 'table')).toEqual([]);
    expect(byTestId(html, 'chart-readout')?.text).toBe('');
  });

  it('holds the earlier trade throughout a quiet window without a fake table entry or marker', () => {
    const html = paint(
      [],
      { defaultRange: '1H', currentBp: 6400, lastFillAt: '2026-09-06T15:03:31.000Z' },
      'Asia/Seoul',
      3,
    );
    expect(byTestId(html, 'probability-chart-dotted')?.attributes.d).toBe('M0,150 H1000');
    expect(byTestId(html, 'probability-chart-shade')?.attributes).toMatchObject({
      x: '0',
      width: '1000',
    });
    expect(byTestId(html, 'chart-no-hold-label')?.text).toBe('2026.09.07 00:03 이후 체결 없음');
    expect(byTestId(html, 'probability-chart-svg')?.attributes['aria-label']).toContain(
      '마지막 64 Coin',
    );
    for (const id of [
      'probability-chart-empty',
      'probability-chart-dot',
      'probability-chart-line',
    ]) {
      expect(byTestId(html, id)).toBeUndefined();
    }
    expect(byTagName(html, 'table')).toEqual([]);
  });

  it('shows pending status if a new price arrives before its size', () => {
    const html = paint([], {
      currentTradeCount: 1,
      currentBp: 6500,
      lastFillAt: '2026-09-07T04:05:00.000Z',
    });
    expect(byTestId(html, 'probability-chart')?.text).toContain(copy.chartCatchingUp);
    expect(byTestId(html, 'probability-chart-empty')).toBeUndefined();
    expect(byTestId(html, 'probability-chart-dot')).toBeUndefined();
    expect(byTestId(html, 'chart-no-hold-label')).toBeUndefined();
  });

  it('opens a closed market on the complete series and calls its price final', () => {
    const html = paint(points, { status: 'closed' });
    expect(byTestId(html, 'probability-chart-svg')?.attributes['aria-label']).toMatch(
      /마지막 57 Coin$/,
    );
  });
});
