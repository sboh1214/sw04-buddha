import {
  MARKET_STATUSES,
  type MarketStatus,
  PRICE_ALERT_MARKET_STATUSES,
  PUBLIC_MARKET_STATUSES,
  type PriceAlertRule,
  findExcludedText,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ApiError, type WatchState } from './api';
import { MY_PREVIEW_ROWS } from './my';
import {
  type PriceAlertPress,
  type PriceAlertViewInput,
  type WatchButtonInput,
  type WatchPress,
  priceAlertFailureMessage,
  priceAlertPressAction,
  priceAlertRuleText,
  priceAlertToggleLabelFor,
  priceAlertView,
  watchButtonView,
  watchFailureMessage,
  watchPressAction,
  watchlistRows,
} from './watchlist';

/** A watch state as the API answers it (#146: the switch off and no rule unless given). */
const stateOf = (
  watched: boolean,
  priceAlert = false,
  priceAlertRule: PriceAlertRule | null = null,
): WatchState => ({ watched, priceAlert, priceAlertRule });

/** A signed-in reader whose state has answered "not watched", nothing in flight. */
const settled: WatchButtonInput = {
  sessionPending: false,
  signedIn: true,
  profileFailed: false,
  state: { isFetched: true, data: stateOf(false) },
  saving: false,
};

/** The state entry as `useQuery` reports it: answered or not, and what it holds. */
const answered = (watched: boolean | undefined) => ({
  isFetched: true,
  data: watched === undefined ? undefined : stateOf(watched),
});
const unanswered = { isFetched: false, data: undefined };

describe('watchButtonView (#89, ADR-0064)', () => {
  it('draws a placeholder until the session is known, whatever else the cache holds', () => {
    // The server render and the hydrating one are always here (`useSession`), so the HTML says
    // nothing about anybody's watchlist (#37).
    for (const state of [answered(true), answered(false), answered(undefined), unanswered]) {
      expect(watchButtonView({ ...settled, sessionPending: true, state })).toEqual({
        kind: 'placeholder',
      });
    }
  });

  it('sends a signed-out visitor to the login page, unpressed, and remembers nothing', () => {
    expect(watchButtonView({ ...settled, signedIn: false, state: unanswered })).toEqual({
      kind: 'toggle',
      pressed: false,
      press: 'login',
    });
    // Even a state left in the cache by a previous account does not show through.
    expect(watchButtonView({ ...settled, signedIn: false, state: answered(true) })).toEqual({
      kind: 'toggle',
      pressed: false,
      press: 'login',
    });
  });

  it('waits for the first read of a signed-in reader’s state', () => {
    expect(watchButtonView({ ...settled, state: unanswered })).toEqual({ kind: 'placeholder' });
  });

  it('draws nothing while `GET /me` failed without answering: whose state it is is unknown (ADR-0091)', () => {
    // The state is read for the account the screen shows; with no profile there is none to read,
    // as after a failed read of the state — whatever an entry may still hold.
    for (const state of [answered(true), answered(false), answered(undefined), unanswered]) {
      expect(watchButtonView({ ...settled, profileFailed: true, state })).toEqual({
        kind: 'hidden',
      });
    }
    // A visitor's toggle never asks it.
    expect(watchButtonView({ ...settled, signedIn: false, profileFailed: true })).toEqual({
      kind: 'toggle',
      pressed: false,
      press: 'login',
    });
  });

  it('toggles: an unpressed press watches, a pressed one unwatches', () => {
    expect(watchButtonView({ ...settled, state: answered(false) })).toEqual({
      kind: 'toggle',
      pressed: false,
      press: 'watch',
    });
    expect(watchButtonView({ ...settled, state: answered(true) })).toEqual({
      kind: 'toggle',
      pressed: true,
      press: 'unwatch',
    });
  });

  it('draws nothing while no read has succeeded: an unpressed toggle would misstate a watch', () => {
    // Owner decision 2026-10-16 (ADR-0064): hidden until a read succeeds, not drawn unpressed.
    expect(watchButtonView({ ...settled, state: answered(undefined) })).toEqual({ kind: 'hidden' });
    expect(watchButtonView({ ...settled, state: answered(undefined), saving: true })).toEqual({
      kind: 'hidden',
    });
  });

  it('keeps the toggle once a read has answered, whatever the reads after it are doing', () => {
    // A read again after a success — a refocus, or the read after a press — keeps the data it
    // had even if it fails, and `isFetched` stays: the toggle, which may hold the keyboard
    // focus, is not swapped for the placeholder or taken away.
    expect(watchButtonView({ ...settled, state: answered(false), saving: true })).toEqual({
      kind: 'toggle',
      pressed: false,
      press: 'wait',
    });
  });

  it('shows where a press in flight is going and lets no second press through', () => {
    // `saving` with the optimistic state already written (`updateWatchOptions`).
    expect(watchButtonView({ ...settled, state: answered(true), saving: true })).toEqual({
      kind: 'toggle',
      pressed: true,
      press: 'wait',
    });
    expect(watchButtonView({ ...settled, state: answered(false), saving: true })).toEqual({
      kind: 'toggle',
      pressed: false,
      press: 'wait',
    });
  });
});

describe('watchPressAction', () => {
  it('sends nothing for a press while one is on the wire', () => {
    // The second click of a double-click on 관심 등록: were it read as "not watch", it would send
    // an unwatch behind the watch and leave the market unwatched.
    expect(watchPressAction('wait')).toBeNull();
  });

  it('sends the state the press asks for, and a signed-out press to the login page', () => {
    expect(watchPressAction('watch')).toEqual({ kind: 'put', watched: true });
    expect(watchPressAction('unwatch')).toEqual({ kind: 'put', watched: false });
    expect(watchPressAction('login')).toEqual({ kind: 'login' });
  });

  it('takes every press the view can draw to what it says, end to end', () => {
    const presses: [WatchButtonInput, WatchPress, ReturnType<typeof watchPressAction>][] = [
      [settled, 'watch', { kind: 'put', watched: true }],
      [{ ...settled, state: answered(true) }, 'unwatch', { kind: 'put', watched: false }],
      [{ ...settled, saving: true }, 'wait', null],
      [{ ...settled, state: answered(true), saving: true }, 'wait', null],
      [{ ...settled, signedIn: false }, 'login', { kind: 'login' }],
    ];
    for (const [input, press, action] of presses) {
      const view = watchButtonView(input);
      expect(view).toMatchObject({ kind: 'toggle', press });
      if (view.kind === 'toggle') expect(watchPressAction(view.press)).toEqual(action);
    }
  });
});

describe('watchFailureMessage', () => {
  it('names the change that did not happen', () => {
    const outage = new ApiError(503, { code: 'INTERNAL', message: 'x' } as never);
    expect(watchFailureMessage(outage, true)).toBe(copy.watchAddFailed);
    expect(watchFailureMessage(outage, false)).toBe(copy.watchRemoveFailed);
    expect(watchFailureMessage(new Error('network'), true)).toBe(copy.watchAddFailed);
  });

  it('says the account changed when the cookie is somebody else’s (A-PG-24)', () => {
    const forAnother = new ApiError(403, {
      code: 'FORBIDDEN',
      message: 'x',
      details: [{ path: ['expectedAccountId'], message: 'session belongs to another account' }],
    });
    expect(watchFailureMessage(forAnother, true)).toBe(copy.sessionChanged);
    expect(watchFailureMessage(forAnother, false)).toBe(copy.sessionChanged);
    // The CSRF refusal names no field: an ordinary failure.
    const csrf = new ApiError(403, { code: 'FORBIDDEN', message: 'x' } as never);
    expect(watchFailureMessage(csrf, false)).toBe(copy.watchRemoveFailed);
  });
});

describe('watchlistRows (MY 관심 시장)', () => {
  // Two pages as `useInfiniteQuery` holds them: newest watch first, page by page.
  const pages = [{ items: ['m5', 'm4'] }, { items: ['m3', 'm2', 'm1'] }];

  it('draws every row the tab has, and 더 보기 while there is a next page (no cap)', () => {
    expect(watchlistRows(pages, true, undefined)).toEqual({
      rows: ['m5', 'm4', 'm3', 'm2', 'm1'],
      more: true,
    });
    expect(watchlistRows(pages, false, undefined)).toEqual({
      rows: ['m5', 'm4', 'm3', 'm2', 'm1'],
      more: false,
    });
  });

  it('previews the newest three on /my with no 더 보기 — the way on is 전체 보기 (ADR-0054)', () => {
    expect(watchlistRows(pages, true, MY_PREVIEW_ROWS)).toEqual({
      rows: ['m5', 'm4', 'm3'],
      more: false,
    });
    expect(watchlistRows([{ items: ['m1'] }], false, MY_PREVIEW_ROWS)).toEqual({
      rows: ['m1'],
      more: false,
    });
  });

  it('has no rows before the first page', () => {
    expect(watchlistRows(undefined, false, undefined)).toEqual({ rows: [], more: false });
    expect(watchlistRows(undefined, false, MY_PREVIEW_ROWS)).toEqual({ rows: [], more: false });
  });
});

/** The owner's sample values (146-9): 5%p, 6시간 — any approved pair reads the same way. */
const RULE: PriceAlertRule = { thresholdPp: 5, intervalHours: 6 };

/** A signed-in watcher of an open market before its close, both settings approved, switch off. */
const watching: PriceAlertViewInput = {
  signedIn: true,
  profileFailed: false,
  watch: stateOf(true, false, RULE),
  status: 'open',
  closeReached: false,
  saving: false,
};

describe('priceAlertView (#146, ADR-0183; 146-8, 146-16, I-12)', () => {
  it('draws nothing until it is known whose watch it is and that the market is watched', () => {
    // Signed out (the session pending reads the same), the profile failed, the state not read
    // yet or its first read failed, or not watched: nothing — never a switch drawn off.
    for (const input of [
      { ...watching, signedIn: false },
      { ...watching, profileFailed: true },
      { ...watching, watch: undefined },
      { ...watching, watch: stateOf(false, false, RULE) },
      // A flag left from a watch the state no longer holds is not drawn either.
      { ...watching, watch: stateOf(false, true, RULE) },
    ]) {
      expect(priceAlertView(input)).toEqual({ kind: 'hidden' });
    }
  });

  it('draws it for scheduled, open and paused markets before their close, nothing from the close on', () => {
    expect(PRICE_ALERT_MARKET_STATUSES).toEqual(['scheduled', 'open', 'paused']);
    // Every public status: the three pre-close ones draw it, the six from 거래 마감 on do not.
    expect(PUBLIC_MARKET_STATUSES).toHaveLength(9);
    for (const status of PUBLIC_MARKET_STATUSES) {
      const kind = priceAlertView({ ...watching, status }).kind;
      expect(kind, status).toBe(
        (PRICE_ALERT_MARKET_STATUSES as readonly MarketStatus[]).includes(status)
          ? 'switch'
          : 'hidden',
      );
    }
    // DRAFT and REVIEW are no public market, and draw nothing either.
    for (const status of MARKET_STATUSES.filter(
      (each) => !(PUBLIC_MARKET_STATUSES as readonly MarketStatus[]).includes(each),
    )) {
      expect(priceAlertView({ ...watching, status }), status).toEqual({ kind: 'hidden' });
    }
  });

  it('takes it away when close_at comes on an open or a paused market, before the worker (I-12)', () => {
    for (const status of ['open', 'paused', 'scheduled'] as const) {
      expect(priceAlertView({ ...watching, status, closeReached: true }), status).toEqual({
        kind: 'hidden',
      });
    }
    // The '준비 중' line too: it is the switch's place.
    expect(
      priceAlertView({ ...watching, watch: stateOf(true, true, null), closeReached: true }),
    ).toEqual({ kind: 'hidden' });
  });

  it('draws the 준비 중 line in place of the switch until both settings are approved (146-16)', () => {
    // No rule (one or both 미정·설계 제안·시험값): the line, whatever the stored flag says.
    for (const priceAlert of [false, true]) {
      expect(priceAlertView({ ...watching, watch: stateOf(true, priceAlert, null) })).toEqual({
        kind: 'preparing',
      });
      expect(
        priceAlertView({ ...watching, watch: stateOf(true, priceAlert, null), saving: true }),
      ).toEqual({ kind: 'preparing' });
    }
    expect(copy.priceAlertPreparing).toBe('가격 변동 알림은 준비 중입니다.');
  });

  it('draws the switch as the flag says, with the rule, and a press turns it the other way', () => {
    expect(priceAlertView(watching)).toEqual({
      kind: 'switch',
      checked: false,
      press: 'on',
      rule: RULE,
    });
    expect(priceAlertView({ ...watching, watch: stateOf(true, true, RULE) })).toEqual({
      kind: 'switch',
      checked: true,
      press: 'off',
      rule: RULE,
    });
  });

  it('lets no press through while a watch or a switch write is on the wire (I-14)', () => {
    for (const priceAlert of [false, true]) {
      expect(
        priceAlertView({ ...watching, watch: stateOf(true, priceAlert, RULE), saving: true }),
      ).toEqual({ kind: 'switch', checked: priceAlert, press: 'wait', rule: RULE });
    }
  });
});

describe('priceAlertPressAction', () => {
  it('sends nothing while a write is on the wire, and the state asked for otherwise', () => {
    expect(priceAlertPressAction('wait')).toBeNull();
    expect(priceAlertPressAction('on')).toEqual({ enabled: true });
    expect(priceAlertPressAction('off')).toEqual({ enabled: false });
  });

  it('takes every press the view can draw to what it says, end to end', () => {
    const presses: [PriceAlertViewInput, PriceAlertPress, { enabled: boolean } | null][] = [
      [watching, 'on', { enabled: true }],
      [{ ...watching, watch: stateOf(true, true, RULE) }, 'off', { enabled: false }],
      [{ ...watching, saving: true }, 'wait', null],
      [{ ...watching, watch: stateOf(true, true, RULE), saving: true }, 'wait', null],
    ];
    for (const [input, press, action] of presses) {
      const view = priceAlertView(input);
      expect(view).toMatchObject({ kind: 'switch', press });
      if (view.kind === 'switch') expect(priceAlertPressAction(view.press)).toEqual(action);
    }
  });
});

describe('the rule line and the switch’s words (146-9, I-17)', () => {
  it('is the owner’s sentence with the values in force', () => {
    expect(priceAlertRuleText(RULE)).toBe(
      '24시간 전보다 5%p 이상 움직이면, 같은 시장은 6시간에 한 번까지',
    );
    expect(priceAlertRuleText({ thresholdPp: 98, intervalHours: 24 })).toBe(
      '24시간 전보다 98%p 이상 움직이면, 같은 시장은 24시간에 한 번까지',
    );
    expect(priceAlertRuleText({ thresholdPp: 1, intervalHours: 1 })).not.toMatch(/[{}]/);
  });

  it('names a MY card’s switch by its market, as written', () => {
    expect(priceAlertToggleLabelFor('첫눈이 올까')).toBe('첫눈이 올까 가격 변동 알림');
    expect(priceAlertToggleLabelFor('$& {market}')).toBe('$& {market} 가격 변동 알림');
  });

  it('words the switch with no probability, forecast or surge, and no excluded item', () => {
    const texts = Object.entries(copy).filter(([key]) => key.startsWith('priceAlert'));
    expect(texts.map(([key]) => key).sort()).toEqual(
      [
        'priceAlertToggle',
        'priceAlertToggleFor',
        'priceAlertRule',
        'priceAlertPreparing',
        'priceAlertOnFailed',
        'priceAlertOffFailed',
        'priceAlertNotWatched',
        'priceAlertMarketEnded',
      ].sort(),
    );
    for (const [key, text] of texts) {
      expect(findExcludedText(text), key).toEqual([]);
      expect(text, key).not.toMatch(/확률|예측|급등|급락|Coin/);
    }
  });
});

describe('priceAlertFailureMessage', () => {
  const refused = (reason: string) =>
    new ApiError(409, {
      code: 'PRICE_ALERT_NOT_ALLOWED',
      message: 'x',
      details: { reason },
    } as never);

  it('says the account changed first, then why by the refusal’s reason', () => {
    const forAnother = new ApiError(403, {
      code: 'FORBIDDEN',
      message: 'x',
      details: [{ path: ['expectedAccountId'], message: 'session belongs to another account' }],
    });
    for (const enabled of [true, false]) {
      expect(priceAlertFailureMessage(forAnother, enabled)).toBe(copy.sessionChanged);
    }
    expect(priceAlertFailureMessage(refused('not_watched'), true)).toBe(
      '관심 등록한 시장에서만 켤 수 있습니다.',
    );
    expect(priceAlertFailureMessage(refused('market_ended'), true)).toBe(
      '거래가 끝난 시장에서는 켤 수 없습니다.',
    );
  });

  it('names the change that did not happen otherwise — a reason it does not know included', () => {
    const outage = new ApiError(503, { code: 'INTERNAL', message: 'x' } as never);
    expect(priceAlertFailureMessage(outage, true)).toBe(
      '가격 변동 알림을 켜지 못했습니다. 잠시 후 다시 시도해 주세요.',
    );
    expect(priceAlertFailureMessage(outage, false)).toBe(
      '가격 변동 알림을 끄지 못했습니다. 잠시 후 다시 시도해 주세요.',
    );
    expect(priceAlertFailureMessage(new Error('network'), false)).toBe(copy.priceAlertOffFailed);
    expect(priceAlertFailureMessage(refused('closed'), true)).toBe(copy.priceAlertOnFailed);
    // The CSRF refusal names no field: an ordinary failure.
    const csrf = new ApiError(403, { code: 'FORBIDDEN', message: 'x' } as never);
    expect(priceAlertFailureMessage(csrf, true)).toBe(copy.priceAlertOnFailed);
  });
});
