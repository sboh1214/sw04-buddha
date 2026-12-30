import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { positionsKey } from '@/hooks/use-portfolio';
import { ApiError, type Me, type Position } from '@/lib/api';
import { byTestId, renderWithQueries } from '@/test/render';
import { HoldingsValueCard } from './holdings-value-card';

const ACCOUNT = vi.hoisted(() => 'b7c9a1d2-6f34-4e58-9b0a-2d1e5f8c7a46');
vi.mock('@/lib/use-session', () => ({
  useSession: () => ({ data: { user: { id: ACCOUNT } }, isPending: false }),
}));

const me = { id: ACCOUNT, balance: { availableCoin: '900000', lockedCoin: '0' } } as Me;

/** An open holding of `qty` contracts, its market last filled at `lastPrice`. */
const row = (outcome: 'YES' | 'NO', qty: number, lastPrice: number | null) =>
  ({
    marketId: `market-${outcome}`,
    marketStatus: 'open',
    outcome,
    qty,
    costBasisCoin: '0',
    realizedPnlCoin: '0',
    marketLastPrice: lastPrice,
    settled: false,
  }) as Position;

const drawn = (open?: Position[], prepare?: Parameters<typeof renderWithQueries>[2]) =>
  renderWithQueries(
    <HoldingsValueCard />,
    [
      [ME_QUERY_KEY, me],
      ...(open === undefined ? [] : [[positionsKey('open', ACCOUNT), open] as const]),
    ],
    prepare,
  );

describe('HoldingsValueCard', () => {
  it('shows 총 참고 평가 apart from the balance, with the way to the contracts', () => {
    const html = drawn([row('YES', 2, 45), row('NO', 1, 45)]);
    expect(byTestId(html, 'wallet-holdings-value')?.text).toBe('145 Coin');
    const card = byTestId(html, 'wallet-holdings');
    expect(card?.text).toContain(copy.portfolioValue);
    expect(card?.text).toContain(copy.walletHoldingsNotice);
    // The balance is not in it, alone or in a sum.
    expect(card?.text).not.toContain('900');
    expect(byTestId(html, 'wallet-holdings-link')).toMatchObject({
      text: copy.walletHoldingsOpen,
      attributes: { href: '/my/positions' },
    });
  });

  it('reads the open holdings alone, never the settled list of the account', () => {
    const asked: unknown[] = [];
    drawn(undefined, (queryClient) => {
      queryClient.getQueryCache().subscribe(({ type, query }) => {
        if (type === 'added') asked.push(query.queryKey);
      });
    });
    expect(asked).toContainEqual(positionsKey('open', ACCOUNT));
    expect(asked).not.toContainEqual(positionsKey('settled', ACCOUNT));
  });

  it('never writes a 0 for a list that did not answer: a skeleton, then a dash with 다시 시도', () => {
    expect(byTestId(drawn(), 'wallet-holdings-value')?.text).toBe('');
    const failed = drawn(undefined, (queryClient) => {
      // The failure as it settled, not the read a mount starts again.
      queryClient.setDefaultOptions({ queries: { retryOnMount: false } });
      queryClient
        .getQueryCache()
        .build(queryClient, { queryKey: positionsKey('open', ACCOUNT) })
        .setState({ status: 'error', error: new ApiError(502, undefined), fetchStatus: 'idle' });
    });
    expect(byTestId(failed, 'wallet-holdings-value')?.text).toBe(`—${copy.retry}`);
    expect(byTestId(failed, 'wallet-holdings-value-retry')).toBeDefined();
  });

  it('keeps the figure and says so when the list could not be read again', () => {
    const html = drawn([row('YES', 2, 45)], (queryClient) => {
      queryClient
        .getQueryCache()
        .find({ queryKey: positionsKey('open', ACCOUNT) })
        ?.setState({ status: 'error', error: new ApiError(502, undefined), fetchStatus: 'idle' });
    });
    expect(byTestId(html, 'wallet-holdings-value')?.text).toBe('90 Coin');
    expect(byTestId(html, 'portfolio-positions-stale')?.text).toContain(copy.marketRefreshFailed);
  });
});
