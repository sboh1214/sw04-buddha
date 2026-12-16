import { ChakraProvider } from '@chakra-ui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { copy } from '@/copy';
import { formatKst } from '@/lib/datetime';
import { byTagName, byTestId } from '@/test/render';
import { system } from '@/theme/system';
import {
  MarketApprovalActions,
  MarketApprovalButton,
  MarketApprovalCard,
} from './market-approval-card';

it('renders a read-only approval example with no account, queries or dialog handlers (#468)', () => {
  const at = '2027-03-10T03:15:00Z';
  const html = renderToStaticMarkup(
    <ChakraProvider value={system}>
      <MarketApprovalCard
        status="review"
        versionLine="내용 버전 v2"
        pending={{ by: '가상 검토자', at }}
        actions={
          <MarketApprovalActions>
            <MarketApprovalButton action="approve" />
            <MarketApprovalButton action="reject" />
            <MarketApprovalButton action="revert" />
          </MarketApprovalActions>
        }
      />
    </ChakraProvider>,
  ).replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '');
  expect(byTestId(html, 'market-review-content-version')?.text).toBe('내용 버전 v2');
  expect(byTestId(html, 'market-review-pending-by')?.text).toBe('가상 검토자');
  expect(byTestId(html, 'market-review-pending-at')?.text).toBe(formatKst(at));
  const buttons = byTagName(html, 'button');
  expect(buttons.map((button) => button.text)).toEqual([
    copy.adminMarketReviewApprove,
    copy.adminMarketReviewReject,
    copy.adminMarketReviewRevert,
  ]);
  for (const button of buttons) expect(button.attributes).toHaveProperty('disabled');
  expect(byTagName(html, 'a')).toHaveLength(0);
  expect(byTestId(html, 'market-review-log')).toBeUndefined();
});
