import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import type { Theme } from '@/lib/api';
import { themeKey } from '@/lib/themes';
import { byTestId, renderWithQueries } from '@/test/render';
import { ThemePage } from './theme-page';

const theme: Theme = {
  id: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  slug: 'ai-chips',
  name: 'AI 반도체',
  intro: '반도체 산업 주요 일정',
  startDate: null,
  endDate: null,
  status: 'ongoing',
  notices: [],
  publicMarketCount: 37,
};

describe('ThemePage (#445)', () => {
  it('shows the public total and independent pricing before the cards have loaded', () => {
    const html = renderWithQueries(
      <ThemePage themeId={theme.id} fallback={theme} fallbackReadAt={0} />,
    );
    expect(byTestId(html, 'theme-back')?.attributes.href).toBe('/themes');
    expect(byTestId(html, 'theme-market-count')?.text).toBe('관련 시장 37개');
    expect(byTestId(html, 'theme-period')).toBeUndefined();
    expect(byTestId(html, 'theme-status')?.text).toBe(copy.themeStatusOngoing);
    expect(byTestId(html, 'theme-independent-markets')?.text).toBe(
      '각 시장은 독립적인 YES/NO 질문입니다. 시장별 YES 가격의 합이 100일 필요는 없습니다.',
    );
  });

  it('uses the refreshed theme count even when the final public market has left', () => {
    const html = renderWithQueries(
      <ThemePage themeId={theme.id} fallback={theme} fallbackReadAt={0} />,
      [[themeKey(theme.id), { ...theme, publicMarketCount: 0 }]],
    );
    expect(byTestId(html, 'theme-market-count')?.text).toBe('관련 시장 0개');
  });
});
