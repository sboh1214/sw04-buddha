import { describe, expect, it } from 'vitest';
import {
  MARKET_CHANNEL_PATTERN,
  REALTIME_EVENT_TYPES,
  REALTIME_MAX_MESSAGE_BYTES,
  REALTIME_NAMESPACE,
  REALTIME_ROOMS_MAX,
  REALTIME_SUBSCRIBE_MAX,
  REALTIME_EXCEPTION_EVENT,
  RESYNC_EVENT,
  USER_CHANNEL_PATTERN,
  marketBookEvent,
  marketBookEventSchema,
  marketChannel,
  marketRealtimeEventSchema,
  marketStatusEventSchema,
  marketTickEvent,
  marketTickEventSchema,
  marketTradeEvent,
  marketTradeEventSchema,
  notificationEvent,
  realtimeEventSchema,
  statusRank,
  statusSupersedes,
  subscribeBodySchema,
  supersedes,
  userBalanceEventSchema,
  userChannel,
  userNotificationEventSchema,
  userPositionEventSchema,
  userRealtimeEventSchema,
} from './realtime.js';

const marketId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const ts = '2026-09-05T00:00:00.000Z';

const tick = {
  type: 'market:tick',
  marketId,
  fillId: '7',
  quantity: 10,
  lastPrice: 52,
  volumeCoin: '520',
  tradeCount: 1,
  traderCount: 1,
  statsRevision: '1',
  ts,
};
const trade = {
  type: 'market:trade',
  marketId,
  fillId: '7',
  outcome: 'YES',
  priceCoin: 52,
  yesPriceCoin: 52,
  qty: 10,
  amountCoin: '520',
  ts,
};
const status = {
  type: 'market:status',
  marketId,
  status: 'resolved',
  resolvedResult: 'YES',
  statusEventId: '12',
  ts,
};
const book = { type: 'market:book', marketId, ts };
const balance = {
  type: 'user:balance',
  availableCoin: '9480',
  lockedCoin: '0',
  ledgerEntryId: '42',
  ts,
};
const position = {
  type: 'user:position',
  marketId,
  outcome: 'YES',
  qty: 10,
  costBasisCoin: '520',
  realizedPnlCoin: '0',
  settled: false,
  version: 1,
  ts,
};
const notification = { type: 'user:notification', ts };

describe('realtime events (PLAN 8)', () => {
  it('parses every event through its own schema and the union', () => {
    expect(marketTickEventSchema.parse(tick)).toEqual(tick);
    expect(marketTradeEventSchema.parse(trade)).toEqual(trade);
    expect(marketStatusEventSchema.parse(status)).toEqual(status);
    expect(marketBookEventSchema.parse(book)).toEqual(book);
    expect(userBalanceEventSchema.parse(balance)).toEqual(balance);
    expect(userPositionEventSchema.parse(position)).toEqual(position);
    expect(userNotificationEventSchema.parse(notification)).toEqual(notification);
    for (const event of [tick, trade, status, book, balance, position, notification]) {
      const parsed = realtimeEventSchema.parse(event);
      expect(parsed).toEqual(event);
      expect(REALTIME_EVENT_TYPES).toContain(parsed.type);
    }
  });

  it('discriminates on type: a payload under the wrong type is refused', () => {
    expect(realtimeEventSchema.safeParse({ ...tick, type: 'market:trade' }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ ...balance, type: 'user:position' }).success).toBe(
      false,
    );
    expect(realtimeEventSchema.safeParse({ ...tick, type: 'market:price' }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({}).success).toBe(false);
  });

  it('carries Coin amounts as strings and requires a timestamp', () => {
    expect(realtimeEventSchema.safeParse({ ...tick, volumeCoin: 520 }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ ...balance, availableCoin: 9480 }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ ...position, costBasisCoin: '1.5' }).success).toBe(
      false,
    );
    for (const event of [tick, trade, status, balance, position]) {
      expect(realtimeEventSchema.safeParse({ ...event, ts: undefined }).success).toBe(false);
      expect(realtimeEventSchema.safeParse({ ...event, ts: '2026-09-05 09:00' }).success).toBe(
        false,
      );
    }
  });

  it('bounds the numeric fields', () => {
    expect(realtimeEventSchema.safeParse({ ...tick, lastPrice: 0 }).success).toBe(false);
    for (const invalid of [
      { fillId: undefined },
      { fillId: '0' },
      { quantity: undefined },
      { quantity: 0 },
    ])
      expect(marketTickEventSchema.safeParse({ ...tick, ...invalid }).success).toBe(false);
    // A market with no fill has no price (N02 §5); the field is still required, and the AMM
    // probability it once carried is stripped (#125).
    expect(realtimeEventSchema.parse({ ...tick, lastPrice: null }).type).toBe('market:tick');
    const { lastPrice: _price, ...tickWithoutPrice } = tick;
    expect(realtimeEventSchema.safeParse(tickWithoutPrice).success).toBe(false);
    expect(marketTickEventSchema.parse({ ...tick, pYesBp: 5250 })).not.toHaveProperty('pYesBp');
    expect(realtimeEventSchema.safeParse({ ...trade, qty: 0 }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ ...trade, priceCoin: 100 }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ ...trade, yesPriceCoin: 0 }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ ...trade, amountCoin: 520 }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ ...position, qty: -1 }).success).toBe(false);
    expect(realtimeEventSchema.parse({ ...position, qty: 0 }).type).toBe('user:position');
  });

  it('lets a status event omit or null the resolution fields, but never its ordering key', () => {
    const opened = { type: 'market:status', marketId, status: 'open', statusEventId: '3', ts };
    expect(realtimeEventSchema.parse(opened)).toEqual(opened);
    expect(realtimeEventSchema.parse({ ...opened, resolvedResult: null })).toEqual({
      ...opened,
      resolvedResult: null,
    });
    expect(realtimeEventSchema.parse({ ...opened, status: 'paused' }).type).toBe('market:status');
    expect(realtimeEventSchema.safeParse({ ...opened, status: 'voided' }).success).toBe(false);
    // VOID is a result (#174), and arrives on the status event like YES and NO.
    expect(
      realtimeEventSchema.parse({ ...opened, status: 'provisional', resolvedResult: 'VOID' }),
    ).toEqual({ ...opened, status: 'provisional', resolvedResult: 'VOID' });
    // The key may be null (a row with no transition event) but a publisher must say so.
    expect(realtimeEventSchema.parse({ ...opened, statusEventId: null }).type).toBe(
      'market:status',
    );
    const { statusEventId: _key, ...withoutKey } = opened;
    expect(marketStatusEventSchema.safeParse(withoutKey).success).toBe(false);
    expect(marketStatusEventSchema.safeParse({ ...opened, statusEventId: '0' }).success).toBe(
      false,
    );
  });
});

describe('channels', () => {
  it('name the Redis channel and Socket.IO room per market and per user', () => {
    expect(marketChannel(marketId)).toBe(`market:${marketId}`);
    expect(userChannel('user-1')).toBe('user:user-1');
  });
});

describe('ordering keys', () => {
  it('requires a strictly ordered key on every event whose entity can change again', () => {
    // A millisecond ts can tie between two serialised writes (PLAN 8, ADR-0027): the key
    // is what the client orders by, so an event without one is refused.
    const { fillId: _fillId, ...tradeWithoutKey } = trade;
    expect(marketTradeEventSchema.safeParse(tradeWithoutKey).success).toBe(false);
    const { ledgerEntryId: _ledgerEntryId, ...balanceWithoutKey } = balance;
    expect(userBalanceEventSchema.safeParse(balanceWithoutKey).success).toBe(false);
    for (const bad of ['0', '', 'abc', '1.5', '-1']) {
      expect(userBalanceEventSchema.safeParse({ ...balance, ledgerEntryId: bad }).success).toBe(
        false,
      );
    }
    const { version: _version, ...positionWithoutKey } = position;
    expect(userPositionEventSchema.safeParse(positionWithoutKey).success).toBe(false);
    for (const bad of [0, 1.5, -1, '1']) {
      expect(userPositionEventSchema.safeParse({ ...position, version: bad }).success).toBe(false);
    }
    const { settled: _settled, ...positionWithoutSettled } = position;
    expect(userPositionEventSchema.safeParse(positionWithoutSettled).success).toBe(false);
  });

  it('leaves the inbox signal keyless and empty: the member re-reads the count and the list (#53)', () => {
    // ADR-0157 53-1: something in the inbox changed — no count, no notification, no key.
    expect(notificationEvent(new Date(ts))).toEqual(notification);
    expect(Object.keys(userNotificationEventSchema.shape).sort()).toEqual(['ts', 'type']);
    // Strip, not pass: a count or a notification smuggled into the signal never reaches the room.
    expect(
      userNotificationEventSchema.parse({ ...notification, unreadCount: 3, title: 'x' }),
    ).toEqual(notification);
    expect(userNotificationEventSchema.safeParse({ ...notification, ts: undefined }).success).toBe(
      false,
    );
    expect(realtimeEventSchema.parse(notification).type).toBe('user:notification');
  });

  it('still accepts signal-only book publishers, stripping unrecognized fields', () => {
    expect(marketBookEvent(marketId, new Date(ts))).toEqual(book);
    expect(Object.keys(marketBookEventSchema.shape).sort()).toEqual([
      'confirmedAt',
      'marketId',
      'snapshot',
      'ts',
      'type',
    ]);
    // Strip, not pass: a level or an order smuggled into the signal never reaches the room.
    expect(marketBookEventSchema.parse({ ...book, asks: [{ priceCoin: 60, qty: 1 }] })).toEqual(
      book,
    );
    expect(marketBookEventSchema.safeParse({ ...book, marketId: 'm' }).success).toBe(false);
    expect(marketBookEventSchema.safeParse({ ...book, ts: undefined }).success).toBe(false);
  });

  it('allows a public snapshot only for the signalled market (#431)', () => {
    const level = { priceCoin: 52, qty: 7 };
    const yes = { outcome: 'YES', asks: [], bids: [level], bestAskCoin: null, bestBidCoin: 52 };
    const no = { outcome: 'NO', asks: [], bids: [], bestAskCoin: null, bestBidCoin: null };
    const snapshot = { marketId, marketRejectReason: null, contracts: [yes, no] };
    const event = { ...book, snapshot, confirmedAt: ts };
    expect(marketRealtimeEventSchema.parse(event)).toEqual(event);
    expect(
      realtimeEventSchema.parse({
        ...event,
        snapshot: {
          ...snapshot,
          contracts: [
            { ...yes, bids: [{ ...level, accountType: 'human', orderId: marketId }] },
            no,
          ],
        },
      }),
    ).toEqual(event);
    for (const invalid of [
      { ...snapshot, marketId: '3f2504e0-4f89-41d3-9a0c-0305e82c3302' },
      { ...snapshot, contracts: [yes] },
      { ...snapshot, contracts: [{ ...yes, bids: [{ ...level, qty: 0 }] }, no] },
    ]) {
      expect(marketRealtimeEventSchema.safeParse({ ...event, snapshot: invalid }).success).toBe(
        false,
      );
    }
    for (const signal of [book, trade]) {
      const timed = { ...signal, confirmedAt: '2026-09-05T00:00:00.123Z' };
      expect(marketRealtimeEventSchema.parse(timed)).toEqual(timed);
      expect(realtimeEventSchema.safeParse({ ...signal, confirmedAt: 'soon' }).success).toBe(false);
    }
  });

  it('builds the tick and the trade of an intake that filled (#121)', () => {
    const stats = {
      lastPrice: 52,
      lastFillAt: new Date(ts),
      fillId: '7',
      quantity: 10,
      volumeCoin: 520n,
      tradeCount: 1,
      traderCount: 1,
      statsRevision: 1n,
    };
    expect(marketTickEvent(marketId, stats)).toEqual(tick);
    expect(marketTickEventSchema.parse(marketTickEvent(marketId, stats))).toEqual(tick);
    // A NO fill at 37 carries its YES value 63; the row's owners, order and type never leave,
    // and neither does the taker direction (ADR-0107 결정 6 '남은 것'의 #60 3·6·17·20항).
    const event = marketTradeEvent(marketId, {
      id: 8,
      outcome: 'NO',
      priceCoin: 37,
      yesPriceCoin: 63,
      qty: 3,
      amountCoin: 111n,
      createdAt: new Date(ts),
      side: 'buy',
      incomingOwnerId: 'member-a',
      restingOwnerId: 'mm',
      restingAccountType: 'market_maker',
      incomingOrderId: marketId,
    } as Parameters<typeof marketTradeEvent>[1]);
    expect(event).toEqual({
      type: 'market:trade',
      marketId,
      fillId: '8',
      outcome: 'NO',
      priceCoin: 37,
      yesPriceCoin: 63,
      qty: 3,
      amountCoin: '111',
      ts,
    });
    expect(marketTradeEventSchema.parse(event)).toEqual(event);
    expect(Object.keys(marketTradeEventSchema.shape).sort()).toEqual(
      [
        'amountCoin',
        'confirmedAt',
        'fillId',
        'marketId',
        'outcome',
        'priceCoin',
        'qty',
        'ts',
        'type',
        'yesPriceCoin',
      ].sort(),
    );
  });

  it('supersedes compares keys as integers, not as strings', () => {
    expect(supersedes('10', '9')).toBe(true); // '10' < '9' as strings: the reason it exists
    expect(supersedes('9', '10')).toBe(false);
    expect(supersedes('10', '10')).toBe(false); // a duplicate is dropped
    expect(supersedes(2, 1)).toBe(true);
    expect(supersedes('10', 9)).toBe(true);
    expect(supersedes('1', null)).toBe(true); // nothing held yet takes anything
    expect(supersedes(1, undefined)).toBe(true);
  });

  it('orders market:status by the transition event id, and by rank only without one', () => {
    const resolvedYes = { status: 'resolved', statusEventId: '10' } as const;
    // The same status with a newer event id is a later write (a correction's approval in
    // PROVISIONAL, its `judgement_corrected` event; #176, ADR-0105) — the case rank order could
    // not express, and the reason the key exists (A-M3-19).
    expect(statusSupersedes({ status: 'resolved', statusEventId: '11' }, resolvedYes)).toBe(true);
    const provisionalYes = { status: 'provisional', statusEventId: '7' } as const;
    expect(statusSupersedes({ status: 'provisional', statusEventId: '8' }, provisionalYes)).toBe(
      true,
    );
    expect(statusSupersedes(provisionalYes, { status: 'provisional', statusEventId: '8' })).toBe(
      false,
    );
    // The admin edit's repeat (A-M4-36) and a duplicate carry the SAME id: dropped.
    expect(statusSupersedes({ status: 'resolved', statusEventId: '10' }, resolvedYes)).toBe(false);
    // A late event with a lower id loses even when its status ranks higher: the key, not the
    // rank, is the order once both sides have one. The API publishes `resolved` and the worker
    // `settled` moments apart, so they can arrive in either order; `settled` must stay.
    expect(statusSupersedes({ status: 'settled', statusEventId: '9' }, resolvedYes)).toBe(false);
    expect(statusSupersedes({ status: 'settled', statusEventId: '12' }, resolvedYes)).toBe(true);
    expect(statusSupersedes(resolvedYes, { status: 'settled', statusEventId: '12' })).toBe(false);
    // Rank is the fallback for a row without a key (a test factory's), on either side.
    expect(
      statusSupersedes(
        { status: 'closed', statusEventId: '5' },
        { status: 'open', statusEventId: null },
      ),
    ).toBe(true);
    expect(
      statusSupersedes(
        { status: 'open', statusEventId: null },
        { status: 'closed', statusEventId: '5' },
      ),
    ).toBe(false);
    expect(
      statusSupersedes(
        { status: 'open', statusEventId: undefined },
        { status: 'open', statusEventId: null },
      ),
    ).toBe(false);
    // PAUSED → OPEN goes back: the key orders it, the rank would not.
    expect(
      statusSupersedes(
        { status: 'open', statusEventId: '8' },
        { status: 'paused', statusEventId: '7' },
      ),
    ).toBe(true);
    expect(statusRank('draft')).toBe(0);
    expect(statusRank('cancelled')).toBe(10);
  });
});

describe('subscribe payload', () => {
  const maxIds = Array.from({ length: REALTIME_SUBSCRIBE_MAX }, () => marketId);

  it('canonicalises ids so a socket joins the room the publisher writes to (A-M3-17)', () => {
    expect(subscribeBodySchema.parse({ marketIds: [marketId.toUpperCase()] })).toEqual({
      marketIds: [marketId],
    });
  });

  it('bounds the batch and refuses anything that is not a list of uuids', () => {
    expect(subscribeBodySchema.safeParse({ marketIds: maxIds }).success).toBe(true);
    expect(subscribeBodySchema.safeParse({ marketIds: [...maxIds, marketId] }).success).toBe(false);
    expect(subscribeBodySchema.safeParse({ marketIds: [] }).success).toBe(false);
    expect(subscribeBodySchema.safeParse({ marketIds: marketId }).success).toBe(false);
    expect(subscribeBodySchema.safeParse({}).success).toBe(false);
    expect(subscribeBodySchema.safeParse([marketId]).success).toBe(false);
    expect(subscribeBodySchema.safeParse(marketId).success).toBe(false);
    expect(subscribeBodySchema.safeParse(undefined).success).toBe(false);
  });

  it('names the offending element, so the ack can say which id was refused', () => {
    const result = subscribeBodySchema.safeParse({ marketIds: [marketId, 'not-a-uuid'] });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['marketIds', 1]);
    expect(result.error?.issues[0]?.message).toBe('must be a uuid');
  });
});

describe('per-family event unions', () => {
  const marketEvents = [
    tick,
    trade,
    status,
    book,
    { type: 'market:stats', marketId, traderCount: 0, statsRevision: '2' },
  ];
  const userEvents = [balance, position, notification];

  it('parses its own family and refuses the other, which is the authorization check', () => {
    for (const event of marketEvents) {
      expect(marketRealtimeEventSchema.parse(event)).toEqual(event);
      // A market:* message carrying a user event must not reach that public room.
      expect(userRealtimeEventSchema.safeParse(event).success).toBe(false);
    }
    for (const event of userEvents) {
      expect(userRealtimeEventSchema.parse(event)).toEqual(event);
      expect(marketRealtimeEventSchema.safeParse(event).success).toBe(false);
    }
  });

  it('together claim every published type exactly once, and gate as strictly as the union', () => {
    const claimed = [...marketEvents, ...userEvents].map((event) => event.type);
    expect([...REALTIME_EVENT_TYPES].sort()).toEqual([...claimed].sort());
    expect(marketRealtimeEventSchema.safeParse({ ...tick, lastPrice: 100 }).success).toBe(false);
    expect(marketRealtimeEventSchema.safeParse({ ...trade, fillId: '0' }).success).toBe(false);
    expect(userRealtimeEventSchema.safeParse({ ...balance, availableCoin: 9480 }).success).toBe(
      false,
    );
    expect(userRealtimeEventSchema.safeParse({}).success).toBe(false);
  });
});

describe('gateway protocol (M4)', () => {
  it('keeps realtime:resync out of the published union', () => {
    // A control event the gateway raises on its own after re-arming its Redis subscription:
    // it is never published to Redis, so nothing may parse it as a RealtimeEvent.
    expect(RESYNC_EVENT).toBe('realtime:resync');
    // Both sides of the socket read these two names from here, so a drift is a test failure
    // rather than a client that silently never hears a refusal.
    expect(REALTIME_EXCEPTION_EVENT).toBe('exception');
    expect(REALTIME_EVENT_TYPES).not.toContain(REALTIME_EXCEPTION_EVENT);
    expect(REALTIME_EVENT_TYPES).not.toContain(RESYNC_EVENT);
    expect(realtimeEventSchema.safeParse({ type: RESYNC_EVENT }).success).toBe(false);
    expect(realtimeEventSchema.safeParse({ type: RESYNC_EVENT, marketId, ts }).success).toBe(false);
    expect(marketRealtimeEventSchema.safeParse({ type: RESYNC_EVENT, marketId, ts }).success).toBe(
      false,
    );
  });

  it('psubscribes to patterns that cover the channels the publisher writes', () => {
    expect(REALTIME_NAMESPACE).toBe('/ws');
    expect(marketChannel(marketId).startsWith(MARKET_CHANNEL_PATTERN.slice(0, -1))).toBe(true);
    expect(userChannel('user-1').startsWith(USER_CHANNEL_PATTERN.slice(0, -1))).toBe(true);
  });

  it('sizes the caps so a full subscribe fits in one accepted frame', () => {
    // A socket fills its room budget over several messages, so one batch stays the smaller cap.
    expect(REALTIME_SUBSCRIBE_MAX).toBeLessThanOrEqual(REALTIME_ROOMS_MAX);
    const largest = JSON.stringify({
      marketIds: Array.from({ length: REALTIME_SUBSCRIBE_MAX }, () => marketId),
    });
    expect(largest.length).toBeLessThan(REALTIME_MAX_MESSAGE_BYTES);
  });
});
