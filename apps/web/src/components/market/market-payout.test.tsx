import { PUBLIC_MARKET_STATUSES } from '@buddha/shared';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { positionsKey } from '@/hooks/use-portfolio';
import { mySettlementsKey } from '@/lib/market-keys';
import { historyListFilters } from '@/lib/my-history';
import { type PayoutReading, payoutExample } from '@/lib/market-payout';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { MarketPayout } from './market-payout';
import { useMarketPosition } from './my-position';

const session = vi.hoisted((): { id: string | null } => ({ id: 'a' }));
vi.mock('@/lib/use-session', () => ({
  useSession: () => ({
    data: session.id ? { user: { id: session.id } } : null,
    isPending: false,
  }),
}));

const current: PayoutReading = {
  accountId: 'a',
  status: 'open',
  stale: false,
  view: 'holding',
  rows: [{ outcome: 'YES', qty: 10 }],
  recordRows: [],
};
const draw = (overrides: Partial<PayoutReading> = {}) =>
  renderWithQueries(
    <MarketPayout testId="p" viewer="member" reading={{ ...current, ...overrides }} />,
  );

describe('지급·정산 (#459)', () => {
  it.each(PUBLIC_MARKET_STATUSES)(
    'keeps all three public outcomes and the VOID example on %s',
    (status) => {
      const html = renderWithQueries(
        <MarketPayout testId="p" viewer="visitor" reading={{ ...current, status }} />,
      );
      expect(byTagName(html, 'h2').map((h) => h.text)).toEqual(['지급·정산 기준']);
      expect(byTestId(html, 'p-table')?.attributes['aria-label']).toBe(
        copy.marketPayoutPerContract,
      );
      expect(byTagName(html, 'th').map((h) => [h.attributes.scope, h.text])).toEqual([
        ['col', '결과'],
        ['col', 'YES 1계약'],
        ['col', 'NO 1계약'],
        ['row', 'YES'],
        ['row', 'NO'],
        ['row', '무효(VOID)'],
      ]);
      expect(byTagName(html, 'td').map((c) => c.text)).toEqual([
        '100 Coin',
        '0 Coin',
        '0 Coin',
        '100 Coin',
        '50 Coin',
        '50 Coin',
      ]);
      expect(byTestId(html, 'p-void-note')?.text).toContain('원금 환불이 아니');
      expect(byTestId(html, 'p-void-example')?.text).toContain(
        '70 Coin에 샀다면 무효일 때 50 Coin을 받아 20 Coin',
      );
      expect(byTestId(html, 'p-examples')).toBeUndefined();
      expect(byTestId(html, 'p-paid')).toBeUndefined();
      expect(byTestId(html, 'p-guidance')?.text).toContain(
        status === 'cancelled' ? '취소' : '로그인',
      );
      expect(byTagName(html, 'a')).toHaveLength(0);
    },
  );

  it('quotes gross totals for both holdings equally at every pre-payout stage', () => {
    const rows = [...current.rows, { outcome: 'NO' as const, qty: 3 }];
    const html = draw({ rows });
    expect(byTestId(html, 'p-example-yes')?.text).toBe('YES면 1,000 Coin');
    expect(byTestId(html, 'p-example-no')?.text).toBe('NO면 300 Coin');
    expect(byTestId(html, 'p-example-void')?.text).toBe('무효면 650 Coin');
    expect(byTestId(html, 'p-examples')?.text).toContain('YES 10계약 · NO 3계약');
    expect(byTestId(html, 'p-examples')?.text).not.toMatch(/손익|수익|손실/);
    for (const status of ['closed', 'provisional', 'resolved', 'settling'] as const) {
      expect(draw({ status, rows })).toBe(html);
    }
    expect(payoutExample('VOID', Number.MAX_SAFE_INTEGER, 1)).toBe(450359962737049600n);
  });

  it('keeps a sold-out position distinct from a paid, losing contract and an unavailable list', () => {
    expect(byTestId(draw({ rows: [{ outcome: 'YES', qty: 0 }] }), 'p-guidance')?.text).toBe(
      copy.marketPayoutEmpty,
    );
    expect(byTestId(draw({ rows: [], view: 'empty' }), 'p-guidance')?.text).toContain('로그인');
    const paid = { status: 'settled', view: 'recap', recordRows: [{ payoutCoin: '0' }] } as const;
    expect(byTestId(draw(paid), 'p-paid')?.text).toBe('내 지급액 0 Coin');
    const both = draw({ ...paid, recordRows: [{ payoutCoin: '75' }, { payoutCoin: '900' }] });
    expect(byTestId(both, 'p-paid')?.text).toBe('내 지급액 975 Coin');
    expect(byTestId(both, 'p-examples')).toBeUndefined();
    expect(byTestId(draw({ ...paid, recordRows: [] }), 'p-guidance')?.text).toBe(
      copy.marketPayoutPaidEmpty,
    );
    for (const html of [
      draw({ stale: true }),
      draw({ view: 'failed' }),
      draw({ ...paid, view: 'recordsFailed' }),
      draw({ ...paid, stale: true }),
    ]) {
      expect(byTestId(html, 'p-guidance')?.text).toBe(copy.marketPayoutUnavailable);
      expect(byTestId(html, 'p-paid')).toBeUndefined();
      expect(byTestId(html, 'p-examples')).toBeUndefined();
    }
  });

  it('waits for fresh records on this account and excludes other markets and older account records', () => {
    const marketId = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
    const key = mySettlementsKey(historyListFilters({ market: marketId }), 'a');
    function Panel() {
      const reading = useMarketPosition(marketId, 'settled', session.id ?? undefined);
      return <MarketPayout testId="p" viewer="member" reading={reading} />;
    }
    const render = (id: string, updatedAt: number) => {
      session.id = id;
      return renderWithQueries(
        <Panel />,
        [
          [ME_QUERY_KEY, { id: 'a' }],
          [positionsKey('settled', 'a'), []],
        ],
        (client) =>
          client.setQueryData(
            key,
            {
              pageParams: [undefined],
              pages: [
                {
                  nextCursor: null,
                  items: [
                    { marketId, payoutCoin: '255' },
                    { marketId: 'other', payoutCoin: '10000' },
                  ],
                },
              ],
            },
            { updatedAt },
          ),
      );
    };
    expect(byTestId(render('a', 1), 'p-paid')).toBeUndefined();
    expect(byTestId(render('a', Date.now() + 10000), 'p-paid')?.text).toBe('내 지급액 255 Coin');
    expect(byTestId(render('b', Date.now() + 10000), 'p-paid')).toBeUndefined();
  });

  it('shares the market-filtered position read and hides it immediately on switch or logout', () => {
    const marketId = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
    function Panel() {
      const reading = useMarketPosition(marketId, 'open', session.id ?? undefined);
      return (
        <MarketPayout testId="p" viewer={session.id ? 'member' : 'visitor'} reading={reading} />
      );
    }
    const render = (id: string | null, failed = false) => {
      session.id = id;
      const key = positionsKey('open', 'a');
      return renderWithQueries(
        <Panel />,
        [
          [ME_QUERY_KEY, { id: 'a' }],
          [
            key,
            [
              { marketId: 'other', outcome: 'YES', qty: 99 },
              { marketId, outcome: 'YES', qty: 10 },
            ],
          ],
        ],
        (client) => {
          if (failed)
            client
              .getQueryCache()
              .find({ queryKey: key })
              ?.setState({ status: 'error', error: new Error('offline') });
        },
      );
    };
    expect(byTestId(render('a'), 'p-example-yes')?.text).toBe('YES면 1,000 Coin');
    for (const html of [render('a', true), render('b'), render(null)]) {
      expect(html).not.toContain('1,000 Coin');
      expect(byTestId(html, 'p-examples')).toBeUndefined();
    }
  });
});
