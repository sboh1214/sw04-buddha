import { expect, it } from 'vitest';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { EMPTY_MARKET_FORM } from '@/lib/market-form';
import { byTestId, renderWithQueries } from '@/test/render';
import { MarketPreview } from './market-preview';

it('shows only the public payout table and example in the edit preview (#459)', () => {
  const html = renderWithQueries(
    <MarketPreview values={{ ...EMPTY_MARKET_FORM, title: '첫눈이 올까요?' }} categories={[]} />,
    [[ME_QUERY_KEY, { id: 'admin' }]],
  );
  expect(byTestId(html, 'market-preview-payout-table')?.text).toContain('무효(VOID)');
  expect(byTestId(html, 'market-preview-payout-void-example')?.text).toContain('20 Coin');
  expect(byTestId(html, 'market-preview-payout-guidance')?.text).toContain('로그인');
  expect(byTestId(html, 'market-preview-payout-examples')).toBeUndefined();
  expect(byTestId(html, 'market-payout')).toBeUndefined();
});
