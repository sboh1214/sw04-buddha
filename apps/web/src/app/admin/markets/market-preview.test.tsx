import { useForm } from 'react-hook-form';
import { expect, it } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_RELEASE_SETTINGS_KEY } from '@/hooks/use-admin-release-settings';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { EMPTY_MARKET_FORM, type MarketFormValues } from '@/lib/market-form';
import { byTestId, renderWithQueries } from '@/test/render';
import { MarketFormFields } from './market-form-fields';
import { MarketPreview } from './market-preview';

function DraftForm() {
  const form = useForm<MarketFormValues>({
    defaultValues: { ...EMPTY_MARKET_FORM, title: '첫눈이 올까요?' },
  });
  return <MarketFormFields form={form} categories={[]} showAssignedAdmin={false} />;
}

it('previews only the applied dispute period in the unsaved draft (#460)', () => {
  const period = (status: string, value: unknown) => {
    const settings = [
      {
        key: 'market.dispute_window',
        status,
        value,
        pendingRequest: { value: 60, reason: '비공개사유' },
      },
    ];
    const html = renderWithQueries(<DraftForm />, [
      [[...ADMIN_RELEASE_SETTINGS_KEY, 'list'], settings],
    ]);
    expect(html).not.toContain('비공개사유');
    return byTestId(html, 'market-preview-rules-dispute-window')?.text;
  };
  expect(period('proposal', 90)).toContain('현재 설정은 1시간 30분');
  expect(period('undecided', null)).toBe(copy.rulesDisputeWindowUnknown);
  expect(period('approved', 0)).toBe(copy.rulesDisputeWindowUnknown);
});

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
