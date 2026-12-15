import { describe, expect, it } from 'vitest';
import { type OrderBook } from './api';
import {
  cardOrderEntry,
  cardOrderHref,
  parseCardOrderIntent,
  withoutCardOrderIntent,
} from './card-order-intent';
import { parseSellIntent } from './order-panel';

const read = (query: string) => parseCardOrderIntent(new URLSearchParams(query));
const direct = 'contract=YES&side=buy&kind=gtc';

describe('card order links (#453)', () => {
  it('round trips each contract with the displayed price or an empty limit', () => {
    for (const outcome of ['YES', 'NO'] as const) {
      for (const price of [null, 1, 63, 99]) {
        const href = cardOrderHref('first-snow', outcome, price);
        const url = new URL(href, 'https://example.test');
        expect(url.pathname).toBe('/markets/first-snow');
        expect(url.search).toBe(
          `?contract=${outcome}&side=buy&kind=gtc${price === null ? '' : `&price=${String(price)}`}`,
        );
        expect(read(url.search)).toEqual({ outcome, price });
      }
    }
    expect(cardOrderHref('m', 'YES', NaN)).toBe(`/markets/m?${direct}`);
  });

  it('declines repeated, missing, noncanonical and conflicting order fields', () => {
    for (const query of [
      '',
      'contract=YES',
      'side=buy&kind=gtc',
      'contract=yes&side=buy&kind=gtc',
      'contract=YES&kind=gtc',
      'contract=NO&side=buy',
      'contract=NO&side=buy&kind=ioc',
      'contract=YES&side=sell&kind=gtc',
      `${direct}&contract=NO`,
      `${direct}&side=buy`,
      `${direct}&kind=gtc`,
      `${direct}&price=1&price=1`,
      `${direct}&order=sell`,
    ])
      expect(read(query), query).toBeNull();
    for (const price of ['', '0', '01', '1e1', '99.0', '11.5', '100', '-5', '%2B3', '7+', '7%0A']) {
      expect(read(`${direct}&price=${price}`), price).toBeNull();
    }
    expect(parseSellIntent(new URLSearchParams(`${direct}&order=sell`))).toBeNull();
    expect(read('order=sell&contract=no')).toBeNull();
    expect(parseSellIntent(new URLSearchParams('order=sell&contract=no'))).toBe('NO');
  });

  it('consumes only the matched link and preserves unrelated query fields and the anchor', () => {
    const search = `?tag=a&${direct}&tag=b&price=41&qty=100&budget=90&submit=1`;
    expect(read(search)).toEqual({ outcome: 'YES', price: 41 });
    const cleaned = withoutCardOrderIntent('/markets/m', search, '#record');
    expect(cleaned).toBe('/markets/m?tag=a&tag=b&qty=100&budget=90&submit=1#record');
    expect(read(new URL(cleaned, 'https://example.test').search)).toBeNull();
    expect(withoutCardOrderIntent('/markets/m', direct, '')).toBe('/markets/m');
  });
});

describe('card intent consumption (#453)', () => {
  const freshBook: OrderBook = {
    marketId: 'm',
    marketRejectReason: null,
    contracts: (['YES', 'NO'] as const).map((outcome) => {
      const priceCoin = outcome === 'YES' ? 63 : 40;
      return {
        outcome,
        bestAskCoin: priceCoin,
        asks: [{ priceCoin, qty: 2 }],
        bids: [],
        bestBidCoin: null,
      };
    }),
  };
  const ready: Parameters<typeof cardOrderEntry>[1] = {
    marketId: 'm',
    status: 'open',
    viewer: 'member',
    accountKnown: true,
    accountFailed: false,
    blocked: false,
    closed: false,
    untouched: true,
    bookPending: false,
    freshBook,
  };
  const intent = { outcome: 'YES', price: 63 } as const;

  it('waits for the viewer, account, market and fresh book and drops a superseded request', () => {
    expect(cardOrderEntry(intent, { ...ready, viewer: 'unknown' })).toBe('wait');
    expect(cardOrderEntry(intent, { ...ready, accountKnown: false })).toBe('wait');
    expect(cardOrderEntry(intent, { ...ready, status: undefined })).toBe('wait');
    expect(cardOrderEntry(intent, { ...ready, bookPending: true })).toBe('wait');
    expect(cardOrderEntry(intent, { ...ready, bookPending: true, untouched: false })).toBe('drop');
    expect(cardOrderEntry(intent, { ...ready, accountFailed: true, accountKnown: false })).toBe(
      'drop',
    );
    expect(cardOrderEntry(intent, { ...ready, blocked: true })).toBe('drop');
    expect(cardOrderEntry(intent, { ...ready, closed: true })).toBe('drop');
    for (const status of ['scheduled', 'paused', 'closed', 'resolved'] as const)
      expect(cardOrderEntry(intent, { ...ready, status })).toBe('drop');
    expect(
      cardOrderEntry(intent, { ...ready, freshBook: { ...freshBook, marketId: 'other' } }),
    ).toBe('drop');
    expect(
      cardOrderEntry(intent, {
        ...ready,
        freshBook: { ...freshBook, marketRejectReason: 'paused' },
      }),
    ).toBe('drop');
  });

  it('uses only an explicitly indicated current ask, including for a visitor', () => {
    expect(cardOrderEntry(intent, ready)).toEqual(intent);
    expect(cardOrderEntry(intent, { ...ready, viewer: 'visitor' })).toEqual(intent);
    const no = { outcome: 'NO', price: 40 } as const;
    expect(cardOrderEntry(no, ready)).toEqual(no);
    const empty = { outcome: 'YES', price: null } as const;
    expect(cardOrderEntry(empty, ready)).toEqual(empty);
    expect(cardOrderEntry({ ...intent, price: 40 }, ready)).toEqual(empty);
    expect(cardOrderEntry(intent, { ...ready, freshBook: undefined })).toEqual(empty);
    expect(
      cardOrderEntry(intent, { ...ready, freshBook: { ...freshBook, contracts: [] } }),
    ).toEqual(empty);
  });
});
