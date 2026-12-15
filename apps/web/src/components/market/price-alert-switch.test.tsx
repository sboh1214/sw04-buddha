import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import type { Market, Me, PriceAlertRule, WatchlistItem } from '@/lib/api';
import { watchStateKey } from '@/lib/market-keys';
import { byId, byTestId, renderWithQueries } from '@/test/render';
import {
  MarketPriceAlert,
  PriceAlertSwitch,
  WatchlistPriceAlert,
  watchlistPriceAlertRule,
} from './price-alert-switch';

const MARKET_ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const ACCOUNT = 'b7c9a1d2-6f34-4e58-9b0a-2d1e5f8c7a46';
const RULE: PriceAlertRule = { thresholdPp: 5, intervalHours: 6 };
const RULE_LINE = '24시간 전보다 5%p 이상 움직이면, 같은 시장은 6시간에 한 번까지';

/** A write the paint never reaches: nothing is pressed under node. */
const never = () => new Promise<never>(() => undefined);

/** A MY row of an open market far from its close, the switch as given. */
const row = (priceAlert: boolean, fields: Partial<WatchlistItem> = {}): WatchlistItem => ({
  representativeTheme: null,
  series: null,
  id: MARKET_ID,
  slug: 'rate-cut-2026',
  title: '기준금리 인하?',
  category: { slug: 'economy', nameKo: '경제' },
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: 62,
  lastFillAt: '2026-09-07T00:00:00.000Z',
  volumeCoin: '1000',
  tradeCount: 10,
  traderCount: 4,
  statsRevision: '10',
  closeAt: '2099-10-01T00:00:00.000Z',
  openAt: '2026-09-01T00:00:00.000Z',
  scheduledOpenAt: '2026-09-01T00:00:00.000Z',
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  statusEventId: '2',
  createdAt: '2026-08-30T00:00:00.000Z',
  priceAlert,
  ...fields,
});

/** The hidden input of the drawn switch: its opening tag, attributes as written. */
const inputOf = (html: string) => /<input\b[^>]*>/.exec(html)?.[0] ?? '';

/**
 * 가격 변동 알림's switch as its first paint draws it (#146, ADR-0183; 146-8, 146-9, 146-12,
 * 146-16; I-13, I-14, I-17). Presses need a browser: the press rule is `priceAlertPressAction`'s
 * (lib/watchlist.test.ts) and e2e price-alerts.spec.ts presses it.
 */
describe('PriceAlertSwitch', () => {
  it('is the switch named 가격 변동 알림, its rule line under it as its description (146-9)', () => {
    const html = renderWithQueries(
      <PriceAlertSwitch
        view={{ kind: 'switch', checked: false, press: 'on', rule: RULE }}
        write={never}
        testId="price-alert-switch"
      />,
    );
    const root = byTestId(html, 'price-alert-switch');
    expect(root?.text).toBe(copy.priceAlertToggle);
    expect(root?.attributes['data-state']).toBe('unchecked');
    const rule = byTestId(html, 'price-alert-rule');
    expect(rule?.text).toBe(RULE_LINE);
    // The input is described by the rule line and named by its own label.
    const input = inputOf(html);
    expect(input).toContain('type="checkbox"');
    const describedBy = /aria-describedby="([^"]+)"/.exec(input)?.[1] ?? '';
    expect(byId(html, describedBy)?.text).toBe(RULE_LINE);
    expect(rule?.attributes.id).toBe(describedBy);
    expect(input).toMatch(/aria-labelledby="[^"]*:label"/);
    expect(html).not.toContain('price-alert-preparing');
  });

  it('draws the flag as held, and is never disabled — a press while one is out says busy (I-14)', () => {
    const on = renderWithQueries(
      <PriceAlertSwitch
        view={{ kind: 'switch', checked: true, press: 'off', rule: RULE }}
        write={never}
        testId="price-alert-switch"
      />,
    );
    expect(byTestId(on, 'price-alert-switch')?.attributes['data-state']).toBe('checked');
    expect(inputOf(on)).not.toContain('aria-busy');
    const waiting = renderWithQueries(
      <PriceAlertSwitch
        view={{ kind: 'switch', checked: true, press: 'wait', rule: RULE }}
        write={never}
        testId="price-alert-switch"
      />,
    );
    expect(inputOf(waiting)).toContain('aria-busy="true"');
    // Read-only meanwhile (the input's click is cancelled), never disabled: the focus stays.
    expect(byTestId(waiting, 'price-alert-switch')?.attributes['data-readonly']).toBe('');
    expect(byTestId(on, 'price-alert-switch')?.attributes).not.toHaveProperty('data-readonly');
    for (const html of [on, waiting]) {
      expect(html).not.toMatch(/\sdisabled=""|data-disabled/);
    }
  });

  it('draws only the 준비 중 line, no switch, before both settings are approved (146-16)', () => {
    const html = renderWithQueries(
      <PriceAlertSwitch view={{ kind: 'preparing' }} write={never} testId="price-alert-switch" />,
    );
    expect(byTestId(html, 'price-alert-preparing')?.text).toBe('가격 변동 알림은 준비 중입니다.');
    expect(html).not.toContain('type="checkbox"');
    expect(byTestId(html, 'price-alert-switch')).toBeUndefined();
    expect(byTestId(html, 'price-alert-rule')).toBeUndefined();
  });

  it('names a MY card’s switch by its market for a screen reader (I-17)', () => {
    const html = renderWithQueries(
      <PriceAlertSwitch
        view={{ kind: 'switch', checked: false, press: 'on', rule: RULE }}
        write={never}
        nameFor="기준금리 인하?"
        testId={`price-alert-switch-${MARKET_ID}`}
      />,
    );
    const labelledBy = /aria-labelledby="([^"]+)"/.exec(inputOf(html))?.[1] ?? '';
    expect(byId(html, labelledBy)?.text).toBe('기준금리 인하? 가격 변동 알림');
    // The visible label stays the switch's own name.
    expect(byTestId(html, `price-alert-switch-${MARKET_ID}`)?.text).toBe(copy.priceAlertToggle);
  });

  it('toasts no success: only a failure says anything (I-14)', () => {
    const source = readFileSync(new URL('./price-alert-switch.tsx', import.meta.url), 'utf8');
    expect(source.match(/toaster\.create\(/g)).toHaveLength(1);
    expect(source).toContain(
      "toaster.create({ type: 'error', title: priceAlertFailureMessage(error, enabled) });",
    );
    expect(source).not.toMatch(/type: 'success'|notificationSettingSaved|notificationSettingOn/);
    // Never `disabled` (it would drop the focus); a press while one is out is dropped instead.
    expect(source).not.toMatch(/\bdisabled=/);
    expect(source).toContain('const action = priceAlertPressAction(view.press);');
    expect(source).toContain('if (action === null) return;');
  });
});

describe('the places it is drawn (146-12, I-13)', () => {
  it('draws nothing on the detail’s server HTML, for any visitor or member', () => {
    // The watch state is the member's, read in the browser: the session is pending through the
    // server render and hydration, so the HTML is the same for everybody.
    const market = row(true) as unknown as Market;
    for (const seed of [
      [],
      [
        [ME_QUERY_KEY, { id: ACCOUNT } as Me],
        [
          watchStateKey(MARKET_ID, ACCOUNT),
          { watched: true, priceAlert: true, priceAlertRule: RULE },
        ],
      ],
    ] as const) {
      expect(renderWithQueries(<MarketPriceAlert market={market} />, seed)).toBe('');
    }
  });

  it('draws a MY card’s switch from its row and the list’s rule, named by its market', () => {
    const on = renderWithQueries(
      <WatchlistPriceAlert row={row(true)} rule={RULE} accountId={ACCOUNT} />,
    );
    const root = byTestId(on, `price-alert-switch-${MARKET_ID}`);
    expect(root?.attributes['data-state']).toBe('checked');
    expect(byTestId(on, 'price-alert-rule')?.text).toBe(RULE_LINE);
    const labelledBy = /aria-labelledby="([^"]+)"/.exec(inputOf(on))?.[1] ?? '';
    expect(byId(on, labelledBy)?.text).toBe('기준금리 인하? 가격 변동 알림');
    const off = renderWithQueries(
      <WatchlistPriceAlert row={row(false)} rule={RULE} accountId={ACCOUNT} />,
    );
    expect(byTestId(off, `price-alert-switch-${MARKET_ID}`)?.attributes['data-state']).toBe(
      'unchecked',
    );
  });

  it('draws the 준비 중 line under a MY card while no rule is approved, and nothing past the close', () => {
    const preparing = renderWithQueries(
      <WatchlistPriceAlert row={row(true)} rule={null} accountId={ACCOUNT} />,
    );
    expect(byTestId(preparing, 'price-alert-preparing')?.text).toBe(copy.priceAlertPreparing);
    expect(preparing).not.toContain('type="checkbox"');
    for (const status of [
      'closed',
      'provisional',
      'resolved',
      'settling',
      'settled',
      'cancelled',
    ] as const) {
      for (const rule of [RULE, null]) {
        expect(
          renderWithQueries(
            <WatchlistPriceAlert row={row(true, { status })} rule={rule} accountId={ACCOUNT} />,
          ),
          status,
        ).toBe('');
      }
    }
    for (const status of ['scheduled', 'paused'] as const) {
      expect(
        byTestId(
          renderWithQueries(
            <WatchlistPriceAlert row={row(false, { status })} rule={RULE} accountId={ACCOUNT} />,
          ),
          `price-alert-switch-${MARKET_ID}`,
        ),
        status,
      ).toBeDefined();
    }
  });

  it('reads the rule from the list’s first page', () => {
    expect(watchlistPriceAlertRule(undefined)).toBeNull();
    expect(watchlistPriceAlertRule([])).toBeNull();
    expect(watchlistPriceAlertRule([{ priceAlertRule: RULE }, { priceAlertRule: null }])).toEqual(
      RULE,
    );
    expect(watchlistPriceAlertRule([{ priceAlertRule: null }])).toBeNull();
  });

  it('sits under the detail’s header row and under each MY card — never on the home’s view', () => {
    const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
    const detail = source('../../app/markets/[slug]/market-detail.tsx');
    const header = detail.slice(detail.indexOf('function MarketHeaderRow('));
    // After 관심 등록's row, inside the header's stack.
    expect(header.indexOf('<WatchButton marketId={market.id} />')).toBeGreaterThan(-1);
    expect(header.indexOf('<MarketPriceAlert market={market} now={now} />')).toBeGreaterThan(
      header.indexOf('<WatchButton marketId={market.id} />'),
    );
    expect(header.indexOf('</HStack>')).toBeLessThan(
      header.indexOf('<MarketPriceAlert market={market} now={now} />'),
    );
    const watchlist = source('../../app/my/watchlist/watchlist.tsx');
    expect(watchlist).toContain(
      '<WatchlistPriceAlert row={row} rule={rule} accountId={accountId} />',
    );
    // Two rows of the list's grid per market (subgrid), so the cards of a row keep one height
    // whatever sits under each (ADR-0183 I-13).
    expect(watchlist).toContain('<Grid key={row.id} gridRow="span 2" templateRows="subgrid">');
    expect(source('../../app/market-list.tsx')).not.toMatch(/PriceAlert/);
    // The detail names the account of the header's `Me` (ADR-0091), never the session's.
    const component = source('./price-alert-switch.tsx');
    expect(component).toContain('const accountId = me.data?.id;');
    expect(component).toContain('expectedAccountId: accountId');
    expect(component).not.toMatch(/session(?:\?)?\.user\.id/);
  });
});
