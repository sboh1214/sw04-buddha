import { describe, expect, it } from 'vitest';
import { pageMetaSchema } from './api/envelope.js';
import { ERROR_CODES } from './api/errors.js';
import {
  MARKET_IDS_MAX,
  MARKET_SORTS,
  PUBLIC_MARKET_STATUSES,
  marketListQuerySchema,
  marketSummarySchema,
} from './market.js';
import { findPrivateField } from './guards/private-data.js';
import {
  DEFAULT_WATCHLIST_SORT,
  PRICE_ALERT_REFUSALS,
  WATCHLIST_SORTS,
  WATCH_EVENT_ACTIONS,
  priceAlertNotAllowedDetailsSchema,
  updatePriceAlertBodySchema,
  updateWatchBodySchema,
  watchStateSchema,
  watchStatesQuerySchema,
  watchStatesSchema,
  watchlistItemSchema,
  watchlistPageMetaSchema,
  watchlistQuerySchema,
} from './watchlist.js';

describe('WATCH_EVENT_ACTIONS', () => {
  it('records a watch and its end, nothing else (#95)', () => {
    expect(WATCH_EVENT_ACTIONS).toEqual(['watch', 'unwatch']);
  });
});

describe('watchlistQuerySchema', () => {
  it('pages newest watch first with no filter by default: every public status, ended ones too', () => {
    // No status default, unlike `GET /markets` (open): an ended market stays on the list until
    // the member removes it (ADR-0061 decision 3, #89).
    expect(watchlistQuerySchema.parse({})).toEqual({ limit: 20, sort: 'watched' });
    expect(
      watchlistQuerySchema.parse({
        status: 'closed',
        category: ' weather ',
        sort: 'closing',
        limit: '5',
        cursor: 'c',
      }),
    ).toEqual({ status: 'closed', category: 'weather', sort: 'closing', limit: 5, cursor: 'c' });
    for (const status of PUBLIC_MARKET_STATUSES) {
      expect(watchlistQuerySchema.parse({ status }).status).toBe(status);
    }
  });

  it('takes a public status only and the category slug GET /markets takes', () => {
    expect(watchlistQuerySchema.safeParse({ status: 'draft' }).success).toBe(false);
    expect(watchlistQuerySchema.safeParse({ status: 'review' }).success).toBe(false);
    expect(watchlistQuerySchema.safeParse({ category: '' }).success).toBe(false);
    expect(watchlistQuerySchema.safeParse({ category: 'x'.repeat(51) }).success).toBe(false);
    expect(watchlistQuerySchema.shape.category.unwrap()).toBe(
      marketListQuerySchema.shape.category.unwrap(),
    );
  });

  it('orders by the newest watch by default, or by any public order (#63, ADR-0065)', () => {
    // ADR-0061 decision 3, the #63 row: 추천 · 신규 · 마감 임박 and 최근 관심 등록 순, which a
    // watchlist alone has and which it starts on. The public three are the same values, so the
    // home passes the select's value through unchanged.
    expect(WATCHLIST_SORTS).toEqual(['watched', ...MARKET_SORTS]);
    expect(DEFAULT_WATCHLIST_SORT).toBe('watched');
    for (const sort of WATCHLIST_SORTS) {
      expect(watchlistQuerySchema.parse({ sort }).sort).toBe(sort);
    }
    expect(watchlistQuerySchema.safeParse({ sort: 'price' }).success).toBe(false);
    // `watched` is the watchlist's own: the public list does not know it.
    expect(marketListQuerySchema.safeParse({ sort: 'watched' }).success).toBe(false);
    expect(Object.keys(watchlistQuerySchema.shape).sort()).toEqual(
      ['category', 'cursor', 'limit', 'sort', 'status'].sort(),
    );
  });
});

describe('card watch states (#454)', () => {
  const id = '638d4b54-a04d-4293-9f14-4c99b94c5ad3';
  const account = { expectedAccountId: 'account' };

  it('requires the screen account and 1..50 UUIDs, including repeats in the bound', () => {
    expect(watchStatesQuerySchema.parse({ ...account, ids: id.toUpperCase() })).toEqual({
      ...account,
      ids: [id],
    });
    const full = Array.from({ length: MARKET_IDS_MAX }, () => id);
    expect(watchStatesQuerySchema.parse({ ...account, ids: full }).ids).toEqual(full);
    for (const bad of [
      { ids: id },
      { ids: id, expectedAccountId: '' },
      account,
      { ...account, ids: [] },
      { ...account, ids: [id, 'bad'] },
      { ...account, ids: [...full, id] },
    ]) {
      expect(watchStatesQuerySchema.safeParse(bad).success).toBe(false);
    }
  });

  it('exposes just the public market ID and personal star, without counts or price alerts', () => {
    expect(watchStatesSchema.parse({ items: [] })).toEqual({ items: [] });
    const item = { marketId: id, watched: false };
    expect(
      watchStatesSchema.parse({
        items: [{ ...item, userId: 'account', priceAlert: true, watcherCount: 45 }],
      }),
    ).toEqual({ items: [item] });
    expect(watchStatesSchema.safeParse({ items: [{ marketId: id }] }).success).toBe(false);
  });
});

describe('watchStateSchema', () => {
  const rule = { thresholdPp: 5, intervalHours: 6 };

  it('is the caller’s own yes or no, its price-alert switch and the rule in force, and no count (#146)', () => {
    for (const state of [
      { watched: true, priceAlert: true, priceAlertRule: rule },
      { watched: true, priceAlert: false, priceAlertRule: null },
      { watched: false, priceAlert: false, priceAlertRule: null },
    ]) {
      expect(watchStateSchema.parse(state)).toEqual(state);
    }
    for (const bad of [
      { watched: 'yes', priceAlert: false, priceAlertRule: null },
      { watched: true, priceAlertRule: null },
      { watched: true, priceAlert: false },
      { watched: true, priceAlert: false, priceAlertRule: { thresholdPp: 0, intervalHours: 6 } },
      { watched: true, priceAlert: false, priceAlertRule: { thresholdPp: 5, intervalHours: 25 } },
    ]) {
      expect(watchStateSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(Object.keys(watchStateSchema.shape)).toEqual([
      'watched',
      'priceAlert',
      'priceAlertRule',
    ]);
  });

  it('names what PRIVATE_DATA keeps out of every public shape (#37, #146)', () => {
    // The owner-only answer may say it; a public one never may (ADR-0064, ADR-0183).
    expect(findPrivateField('watched').map((hit) => hit.item)).toEqual(['watchlist']);
    expect(findPrivateField('priceAlert').map((hit) => hit.item)).toEqual(['watchlist']);
    expect(findPrivateField('priceAlerts').map((hit) => hit.item)).toEqual(['watchlist']);
  });
});

describe('updatePriceAlertBodySchema (#146)', () => {
  const account = { expectedAccountId: 'user-1' };

  it('turns one market’s switch either way, with the account the screen shows', () => {
    for (const enabled of [true, false]) {
      expect(updatePriceAlertBodySchema.parse({ enabled, ...account })).toEqual({
        enabled,
        ...account,
      });
    }
    for (const [body, path] of [
      [account, 'enabled'],
      [{ enabled: 'true', ...account }, 'enabled'],
      [{ enabled: null, ...account }, 'enabled'],
      [{ enabled: true }, 'expectedAccountId'],
      [{ enabled: true, expectedAccountId: '' }, 'expectedAccountId'],
      [{ enabled: true, expectedAccountId: 'a'.repeat(256) }, 'expectedAccountId'],
    ] as const) {
      const parsed = updatePriceAlertBodySchema.safeParse(body);
      expect(
        parsed.error?.issues.map((issue) => issue.path),
        JSON.stringify(body),
      ).toEqual([[path]]);
    }
  });

  it('refuses turning on for two reasons only: not watched, market ended (146-8)', () => {
    expect(ERROR_CODES).toContain('PRICE_ALERT_NOT_ALLOWED');
    expect(PRICE_ALERT_REFUSALS).toEqual(['not_watched', 'market_ended']);
    for (const reason of PRICE_ALERT_REFUSALS) {
      expect(priceAlertNotAllowedDetailsSchema.parse({ reason })).toEqual({ reason });
    }
    for (const reason of ['closed', 'not_found', '', null]) {
      expect(priceAlertNotAllowedDetailsSchema.safeParse({ reason }).success).toBe(false);
    }
  });
});

describe('the watchlist page (#146)', () => {
  it('is the market card’s row with its switch, and the rule in force beside the cursor', () => {
    expect(Object.keys(watchlistItemSchema.shape).sort()).toEqual(
      [...Object.keys(marketSummarySchema.shape), 'priceAlert'].sort(),
    );
    expect(watchlistItemSchema.shape.priceAlert.safeParse(true).success).toBe(true);
    expect(watchlistItemSchema.shape.priceAlert.safeParse('on').success).toBe(false);
    expect(Object.keys(watchlistPageMetaSchema.shape)).toEqual([
      ...Object.keys(pageMetaSchema.shape),
      'priceAlertRule',
    ]);
    for (const meta of [
      { nextCursor: null, priceAlertRule: null },
      { nextCursor: 'c', priceAlertRule: { thresholdPp: 98, intervalHours: 24 } },
    ]) {
      expect(watchlistPageMetaSchema.parse(meta)).toEqual(meta);
    }
    expect(watchlistPageMetaSchema.safeParse({ nextCursor: null }).success).toBe(false);
  });
});

describe('updateWatchBodySchema', () => {
  const account = { expectedAccountId: 'user-1' };

  it('sets the state either way', () => {
    expect(updateWatchBodySchema.parse({ watched: true, ...account })).toEqual({
      watched: true,
      ...account,
    });
    expect(updateWatchBodySchema.parse({ watched: false, ...account })).toEqual({
      watched: false,
      ...account,
    });
  });

  it('requires the state, so a forgotten field is never read as either', () => {
    for (const body of [account, { watched: null, ...account }, { watched: 'true', ...account }]) {
      const parsed = updateWatchBodySchema.safeParse(body);
      expect({ body, success: parsed.success }).toEqual({ body, success: false });
      expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['watched']]);
    }
  });

  it('requires the account the screen shows, as the verification and time-zone bodies do (A-PG-24)', () => {
    for (const body of [
      { watched: true },
      { watched: true, expectedAccountId: '' },
      { watched: true, expectedAccountId: 'a'.repeat(256) },
      { watched: true, expectedAccountId: 7 },
    ]) {
      const parsed = updateWatchBodySchema.safeParse(body);
      expect({ body, success: parsed.success }).toEqual({ body, success: false });
      expect(parsed.error?.issues.map((issue) => issue.path)).toEqual([['expectedAccountId']]);
    }
  });
});
