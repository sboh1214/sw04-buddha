import type { WebSocket } from '@playwright/test';
import { marketBookEventSchema, marketTradeEventSchema } from '@buddha/shared';
import { createOpenMarket, documentSurvived, placeOrder, test } from '../helpers';
import { arm, openPanel, painted, TIMEOUT_MS } from './screen';
import { elapsed, PAIRS, type Topic } from './stats';

/** Observe the actual public frame of the same page whose pixels we time.
 * No member browser hooks or timing requests enter the application. */
async function receive(socket: WebSocket, marketId: string, topic: Topic) {
  const name = `market:${topic}`;
  const prefix = '42/ws,';
  const frame = await socket.waitForEvent('framereceived', {
    predicate: ({ payload }) => String(payload).startsWith(`${prefix}["${name}",`),
    timeout: TIMEOUT_MS,
  });
  const [, event] = JSON.parse(String(frame.payload).slice(prefix.length)) as [string, unknown];
  const parsed = (topic === 'book' ? marketBookEventSchema : marketTradeEventSchema).parse(event);
  if (parsed.marketId !== marketId) throw new Error('Unexpected market');
  return parsed;
}

// The filename intentionally matches only playwright.latency.config.ts.
// Use two fresh accounts in the regression profile, and clear every bid.
test('시장 상세 호가·체결의 서버 확정부터 화면 반영까지', async ({
  admin,
  traders,
  page,
  context,
}, info) => {
  const market = await createOpenMarket(admin);
  const [maker, taker] = await traders();
  const history = await context.newPage();
  const [bookSocket, tradeSocket] = await Promise.all([
    openPanel(page, market, 'book'),
    openPanel(history, market, 'trade'),
  ]);
  const record = (type: Topic, confirmedAt: string | undefined, renderedAt: number) => {
    info.annotations.push({ type, description: String(elapsed(confirmedAt, renderedAt)) });
  };
  for (let i = 0; i < PAIRS; i++) {
    const price = 41 + i;
    const qty = 1 + (i % 4);
    await arm(page, 'add', price, qty);
    const [add, rested, shown] = await Promise.all([
      receive(bookSocket, market.id, 'book'),
      placeOrder(maker, market.id, crypto.randomUUID(), {
        side: 'buy',
        outcome: 'NO',
        timeInForce: 'gtc',
        limitPriceCoin: 100 - price,
        qty,
      }),
      painted(page),
    ]);
    const asks =
      add.type === 'market:book' && add.snapshot?.contracts.find((c) => c.outcome === 'YES')?.asks;
    if (
      rested.order.status !== 'open' ||
      !asks ||
      asks.length !== 1 ||
      asks[0]?.priceCoin !== price ||
      asks[0].qty !== qty
    ) {
      throw new Error('Expected one resting quote');
    }
    record('book', add.confirmedAt, shown.at);

    await Promise.all([arm(page, 'clear', price, qty), arm(history, 'trade', price, qty)]);
    const [clear, trade, taken, removed, printed] = await Promise.all([
      receive(bookSocket, market.id, 'book'),
      receive(tradeSocket, market.id, 'trade'),
      placeOrder(taker, market.id, crypto.randomUUID(), {
        side: 'buy',
        outcome: 'YES',
        timeInForce: 'ioc',
        limitPriceCoin: price,
        qty,
      }),
      painted(page),
      painted(history),
    ]);
    if (
      clear.type !== 'market:book' ||
      clear.snapshot?.contracts.find((c) => c.outcome === 'YES')?.asks.length !== 0
    ) {
      throw new Error('Expected an empty book');
    }
    record('book', clear.confirmedAt, removed.at);
    if (
      taken.order.status !== 'filled' ||
      trade.type !== 'market:trade' ||
      trade.qty !== qty ||
      trade.yesPriceCoin !== price ||
      printed.id !== `market-fill-${trade.fillId}`
    ) {
      throw new Error('Expected the same fill in the event and the visible list');
    }
    record('trade', trade.confirmedAt, printed.at);
  }
  if (!(await documentSurvived(page)) || !(await documentSurvived(history))) {
    throw new Error('The detail page reloaded');
  }
});
