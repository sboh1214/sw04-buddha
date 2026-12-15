import { ChakraProvider, Table } from '@chakra-ui/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { chartLayout } from '@/lib/chart';
import { formatPricePerContract } from '@/lib/market-admin';
import { byId, byTagName, byTestId } from '@/test/render';
import { DESIGNS } from '@/theme/designs';
import { system } from '@/theme/system';
import { OrderBookRow } from './order-book';
import { OrderReviewRows } from './order-confirm';
import { OrderNumberField } from './order-number-field';
import { ExecutionPlot } from './probability-chart';

describe('market display components (#468)', () => {
  it('can compare the same execution and partial order without queries or an order provider', () => {
    const ts = '2026-09-07T02:15:08.204Z';
    const layout = chartLayout(
      {
        from: '2026-09-07T02:00:00.000Z',
        to: '2026-09-07T03:00:00.000Z',
        tradeCount: 1,
        points: [{ fillId: '1', ts, pYesBp: 6000, quantity: 1 }],
      },
      { bp: 6000, lastFillAt: ts, tradeCount: 1 },
      false,
    );
    const html = renderToStaticMarkup(
      <ChakraProvider value={system}>
        {DESIGNS.map((design) => (
          <section key={design} data-design={design}>
            <ExecutionPlot layout={layout} label="시장" status="open" side="YES" />
            <Table.Root size="sm" tableLayout="fixed" aria-label={copy.marketBookAsks}>
              <Table.Body>
                <OrderBookRow outcome="YES" side="asks" priceCoin={60} qty={1} cumulativeQty={1} />
              </Table.Body>
            </Table.Root>
            <OrderNumberField field="qty" value="2" />
            <OrderReviewRows
              frozen={{
                terms: { side: 'buy', outcome: 'YES', timeInForce: 'ioc', qty: 2 },
                quote: {
                  protectedLimitPriceCoin: 62,
                  filledQty: 1,
                  filledAmountCoin: '60',
                  remainingQty: 1,
                  unspentCoin: null,
                  maxSpendCoin: '124',
                  feeCoin: '0',
                  status: 'cancelled',
                  stop: 'no_quote',
                  rejectReason: null,
                  cancelReason: 'ioc_remainder',
                },
              }}
            />
          </section>
        ))}
      </ChakraProvider>,
    ).replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '');
    const samples = byTagName(html, 'section');
    expect(samples.map(({ attributes }) => attributes['data-design'])).toEqual(DESIGNS);
    expect(new Set(samples.map(({ text }) => text)).size).toBe(1);
    expect(byTestId(html, 'order-review-partial')?.text).toContain(
      '요청한 2계약 중 지금은 1계약만',
    );
    const price = formatPricePerContract(6000);
    expect(byTestId(html, 'market-order-book-yes-asks-level-60')?.text).toBe(`${price}1계약1계약`);
    const rows = byTagName(html, 'button').filter(({ attributes }) =>
      attributes['aria-label']?.endsWith(copy.marketBookLimitAction),
    );
    expect(rows).toHaveLength(DESIGNS.length);
    for (const row of rows) expect(row.attributes).toMatchObject({ disabled: '', type: 'button' });
    const inputs = byTagName(html, 'input');
    expect(inputs).toHaveLength(DESIGNS.length);
    for (const { attributes } of inputs)
      expect(attributes).toMatchObject({ value: '2', readOnly: '' });
    const descriptions = byTagName(html, 'svg')
      .filter(({ attributes }) => attributes['data-testid'] === 'probability-chart-svg')
      .map(({ attributes }) => attributes['aria-describedby']!);
    expect(new Set(descriptions).size).toBe(DESIGNS.length);
    for (const id of descriptions) expect(byId(html, id)?.text).toContain('1계약');
    expect(byTestId(html, 'order-submit')).toBeUndefined();
  });

  it.each([
    ['qty', copy.orderQty],
    ['limit', copy.orderLimit],
    ['budget', copy.orderBudgetInput],
  ] as const)('keeps the live %s field editable with its own label and error', (field, label) => {
    const edit = vi.fn();
    const html = renderToStaticMarkup(
      <ChakraProvider value={system}>
        <OrderNumberField field={field} value="1a" onChange={edit} problem="digits" />
      </ChakraProvider>,
    );
    const input = byTestId(html, `order-${field}`)!.attributes;
    expect(input).toMatchObject({
      inputMode: 'numeric',
      enterKeyHint: 'done',
      value: '1a',
      'aria-invalid': 'true',
    });
    expect(input).not.toHaveProperty('readOnly');
    expect(input).not.toHaveProperty('disabled');
    expect(byTagName(html, 'label')[0]).toMatchObject({
      attributes: { for: input.id },
      text: label,
    });
    expect(html).toContain(copy.orderDigitsOnly);
    expect(html).toContain('aria-live="polite"');
    expect(edit).not.toHaveBeenCalled();
  });
});
