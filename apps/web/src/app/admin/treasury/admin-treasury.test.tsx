import { ChakraProvider } from '@chakra-ui/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { applyTreasuryWrite, treasuryBalanceKey, treasuryHistoryKey } from '@/hooks/use-treasury';
import { ApiError } from '@/lib/api';
import { byTestId, renderWithQueries } from '@/test/render';
import { treasury, treasuryIssuance, treasuryIssued } from '@/test/treasury';
import { system } from '@/theme/system';
import { AdminTreasuryScreen, TreasuryBalance } from './admin-treasury';

const page = (items: unknown[]) => ({
  pages: [{ items, nextCursor: null }],
  pageParams: [undefined],
});

describe('treasury facts and the issuance control', () => {
  it('shows a failed follow-up read while preserving the later allocation and the recorded issuance', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    try {
      client.setQueryData(['me'], { id: 'admin-a' });
      const allocated = {
        ...treasuryIssued.treasury,
        availableCoin: '700',
        ledgerCoin: '700',
      };
      await client.fetchQuery({
        queryKey: treasuryBalanceKey,
        queryFn: () => Promise.resolve(allocated),
      });
      client.setQueryData(treasuryHistoryKey, page([]));
      await applyTreasuryWrite(client, 'admin-a', treasuryIssued);
      const failure = new ApiError(503, { code: 'INTERNAL', message: 'unavailable' });
      await expect(
        client.fetchQuery({
          queryKey: treasuryBalanceKey,
          queryFn: () => Promise.reject(failure),
        }),
      ).rejects.toBe(failure);
      const html = renderToStaticMarkup(
        <ChakraProvider value={system}>
          <QueryClientProvider client={client}>
            <AdminTreasuryScreen />
          </QueryClientProvider>
        </ChakraProvider>,
      );
      expect(html).toContain(copy.errUnknown);
      expect(html).toContain(copy.refresh);
      expect(byTestId(html, 'treasury-availableCoin')?.text).toContain('700');
      expect(byTestId(html, `treasury-issuance-${treasuryIssuance.id}`)?.text).toContain('1,000');
    } finally {
      client.clear();
    }
  });
  it('does not turn missing balances into zero, and draws inconsistent observed balances with an audit link', () => {
    const empty = renderWithQueries(
      <TreasuryBalance
        treasury={{
          ...treasury,
          accountId: null,
          status: 'uninitialized',
          availableCoin: null,
          lockedCoin: null,
          ledgerCoin: null,
          issuedCoin: '0',
        }}
      />,
    );
    expect(empty).toContain(copy.treasuryUninitialized);
    expect(byTestId(empty, 'treasury-availableCoin')?.text).toContain('—');
    const broken = renderWithQueries(
      <TreasuryBalance
        treasury={{ ...treasury, status: 'inconsistent', availableCoin: '90', ledgerCoin: '100' }}
      />,
    );
    expect(broken).toContain(copy.treasuryInconsistent);
    expect(broken).toContain('/admin/audit-failures');
    expect(byTestId(broken, 'treasury-availableCoin')?.text).toContain('90');
    expect(byTestId(broken, 'treasury-ledgerCoin')?.text).toContain('100');
  });
  it('offers any known admin the issuance, and shows who issued what and why', () => {
    const draw = (id: string | undefined) =>
      renderWithQueries(<AdminTreasuryScreen />, [
        [treasuryBalanceKey, treasury],
        [treasuryHistoryKey, page([treasuryIssuance])],
        ...(id ? [[['me'], { id }] as const] : []),
      ]);
    expect(byTestId(draw(undefined), 'treasury-issue-open')?.attributes).toHaveProperty('disabled');
    for (const id of ['admin-a', 'admin-b'])
      expect(byTestId(draw(id), 'treasury-issue-open')?.attributes).not.toHaveProperty('disabled');
    const row = byTestId(draw('admin-b'), `treasury-issuance-${treasuryIssuance.id}`);
    expect(row?.text).toContain(treasuryIssuance.issuedBy.nickname);
    expect(row?.text).toContain(treasuryIssuance.reason);
  });
});
