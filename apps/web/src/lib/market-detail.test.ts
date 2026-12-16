import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  MARKET_STATUSES,
  CONTRACT_TERMS,
  PUBLIC_MARKET_STATUSES,
  formatCoin,
} from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { SRC } from '../test/screen-text';
import { ApiError } from './api';
import { BOTTOM_TABS_HEIGHT_PX, ORDER_ENTRY_BAR_HEIGHT_PX } from './nav';
import { LIVE_REFRESH_MS } from './ticks';
import {
  DETAIL_TOP_PADDING_MD_PX,
  INITIAL_ORDER_SHEET,
  JUDGING_RECORD_ANCHOR,
  LONG_DELAY_SEPARATOR,
  MD_UP_MEDIA_QUERY,
  ORDER_COLUMN_MAX_H,
  ORDER_COLUMN_TOP,
  ORDER_ENTRY_CONTRACTS,
  ORDER_ENTRY_SCROLL_PADDING,
  backgroundLinksShown,
  backgroundText,
  closeOrderSheet,
  complementReading,
  delta24h,
  detailTabForHash,
  detailTabPath,
  httpHrefOf,
  judgingRecordPath,
  longDelayText,
  marketRefreshNotice,
  nextReviewWaitAt,
  openOrderSheet,
  orderEntryLabel,
  orderEntryPrice,
  orderInputClosedReason,
  orderSheetBody,
  personalAreaView,
  ruleText,
  shownJudgementDelay,
  showsOrderArea,
  showsScheduledOpen,
  sourceView,
  statusNotice,
  voidPayoutText,
} from './market-detail';

describe('the market detail frame (#458, N07 §8.1·8.6)', () => {
  it('keeps the chart and book ahead of the private area and tabs in DOM order', () => {
    const source = readFileSync(path.join(SRC, 'app/markets/[slug]/market-detail.tsx'), 'utf8');
    const sections = source.slice(source.indexOf('data-testid="market-detail-sections"'));
    expect(sections).toMatch(
      /\{summary\}\s*\{chart\}\s*<MarketActivity[^]*?\/>\s*\{personal\}\s*<MarketDetailTabs[^]*?\/>\s*\{related\}/,
    );
    expect(source).not.toMatch(/\border=\{|market-activity-switch/);
    expect(source.match(/<MarketNews\b/g)).toHaveLength(1);
    expect(source.match(/<MarketDiscussion\b/g)).toHaveLength(1);
    const page = readFileSync(path.join(SRC, 'app/markets/[slug]/page.tsx'), 'utf8');
    expect(page).toContain('prefetchMarketNews(queryClient, market.id, fetchMarketNewsServer),');
  });

  it('draws 내 거래 and 내 대기 주문 as the account’s own now, no longer 준비 중 slots (#123, ADR-0141)', () => {
    // The last two 준비 중 slots: 내 대기 주문 under 내 포지션, 내 거래 under 최근 체결 for a member.
    // Each is its own card with the slot's test id (components/orders), read in the browser only.
    const source = readFileSync(path.join(SRC, 'app/markets/[slug]/market-detail.tsx'), 'utf8');
    expect(source).not.toContain('ComingSoonSection');
    expect(source).not.toContain('copy.comingSoon');
    expect(source).toContain('<MarketMyOpenOrders marketId={marketId} />');
    expect(source).toContain('{member && <MyMarketTrades marketId={marketId} />}');
    for (const [file, slot] of [
      ['components/orders/pending-orders.tsx', 'market-my-open-orders'],
      ['components/orders/my-market-trades.tsx', 'market-my-trades'],
    ] as const) {
      const card = readFileSync(path.join(SRC, file), 'utf8');
      expect(card, slot).toContain(`<Card.Root data-testid="${slot}">`);
      expect(card, slot).not.toContain('copy.comingSoon');
    }
  });

  it('draws 호가창 as the public book now, no longer a 준비 중 slot (#122, ADR-0138)', () => {
    // The book section is its own card with the slot's test id and title (order-book.tsx); the
    // detail hands it the market's id, the live row for the close's re-read and the server's `now`.
    const source = readFileSync(path.join(SRC, 'app/markets/[slug]/market-detail.tsx'), 'utf8');
    expect(source).toContain('<OrderBookSection marketId={marketId} market={market} now={now} />');
    expect(source).not.toContain('testId="market-order-book"');
    expect(source).not.toContain('title={copy.marketOrderBook}');
  });
});

describe('market detail fragments (#458, #124)', () => {
  it('opens the judging record under the timeline, without changing old settlement links', () => {
    expect(JUDGING_RECORD_ANCHOR).toBe('judging-record');
    expect(judgingRecordPath('rate-cut-2026')).toBe('/markets/rate-cut-2026#judging-record');
    expect(detailTabForHash('#judging-record')).toBe('timeline');
    expect(detailTabForHash('#market-discussion')).toBe('discussion');
  });

  it.each(['', '#', '#rules', '#other', '#discussion-1', '#%zz'])(
    'keeps the public rules selected for %s',
    (hash) => expect(detailTabForHash(hash)).toBe('rules'),
  );

  it('keeps query parameters and restores each selected tab by name', () => {
    const path = '/markets/first-snow?tag=weather';
    for (const name of ['rules', 'payout', 'timeline', 'discussion'] as const) {
      const url = detailTabPath(path, name);
      expect(url).toBe(name === 'rules' ? path : `${path}#${name}`);
      expect(detailTabForHash(url.slice(path.length))).toBe(name);
    }
  });
});

describe('personalAreaView (ADR-0061 decision 1, item 18; owner decision 2026-10-17)', () => {
  it('is a member, who gets 내 포지션, 내 거래 and 내 대기 주문, once the session names one', () => {
    expect(personalAreaView({ isPending: false, signedIn: true })).toBe('member');
  });

  it('is a visitor, who gets the one sign-in prompt in their place, once the session is nobody', () => {
    expect(personalAreaView({ isPending: false, signedIn: false })).toBe('visitor');
  });

  it('is unknown while the session is — the server render and hydration — so nothing is drawn', () => {
    // `useSession` is pending through both, so the HTML holds neither a personal area nor the
    // prompt, for anybody.
    expect(personalAreaView({ isPending: true, signedIn: true })).toBe('unknown');
    expect(personalAreaView({ isPending: true, signedIn: false })).toBe('unknown');
  });

  it("says plainly what signing in shows: this market's own position, open orders and trades", () => {
    expect(copy.marketPersonalSignedOut).toBe(
      '로그인하면 이 시장의 내 포지션·대기 주문·거래를 볼 수 있습니다.',
    );
  });
});

describe('showsOrderArea (ADR-0048), delta24h and the 5-minute re-read (ADR-0139)', () => {
  it('is an open market only: every other status explains itself with the status notice', () => {
    for (const status of MARKET_STATUSES) {
      expect(showsOrderArea(status), status).toBe(status === 'open');
      // The 24시간 badge is 거래 중's alone (ADR-0135 결정 1의 5): not paused, not ended.
      expect(delta24h({ status, lastPrice: 63, lastPrice24hAgo: 61 }), status).toBe(
        status === 'open' ? 2 : null,
      );
    }
    // The row not loaded yet: no order area to promise, no badge.
    expect(showsOrderArea(undefined)).toBe(false);
    expect(LIVE_REFRESH_MS).toBe(5 * 60_000);
    // The detail re-reads its row on a fixed timer while 거래 중 (the component is not run here):
    // pin the call site. Not a `refetchInterval` — a tick's write re-arms that (#64 review), and
    // the row observer keeps `marketQueryOptions`' own settlement poll like every other screen.
    const source = readFileSync(path.join(SRC, 'app/markets/[slug]/market-detail.tsx'), 'utf8');
    expect(source).toContain('useMarket(marketId);');
    expect(source).toContain("useMarketBaselineRefresh(marketId, market.data?.status === 'open')");
    expect(source).not.toMatch(/refetchInterval|useMarket\(marketId, /);
    // A falling market reads negative; no baseline (no fill 24 hours back), no price or no move
    // is no badge — never a move from the open's 50%.
    expect(delta24h({ status: 'open', lastPrice: 58, lastPrice24hAgo: 61 })).toBe(-3);
    expect(delta24h({ status: 'open', lastPrice: 63, lastPrice24hAgo: null })).toBeNull();
    expect(delta24h({ status: 'open', lastPrice: null, lastPrice24hAgo: null })).toBeNull();
    expect(delta24h({ status: 'open', lastPrice: 61, lastPrice24hAgo: 61 })).toBeNull();
  });
});

describe('marketRefreshNotice (#78)', () => {
  it('says the market is not public any more when its refresh answers NOT_FOUND', () => {
    // A scheduled market sent back to a draft (ADR-0099): the refetch after its `market:status`.
    expect(
      marketRefreshNotice(new ApiError(404, { code: 'NOT_FOUND', message: 'x' } as never)),
    ).toBe(copy.marketNoLongerPublic);
    expect(marketRefreshNotice(new ApiError(503, undefined))).toBe(copy.marketRefreshFailed);
    expect(marketRefreshNotice(new TypeError('fetch failed'))).toBe(copy.marketRefreshFailed);
    expect(copy.marketNoLongerPublic).not.toContain(copy.marketStatusDraft);
  });
});

describe('statusNotice (PLAN 11.3, #174)', () => {
  it('says something for every public status but 거래 중, and nothing for the admin-only two', () => {
    // An open market's state is its countdown; a draft or one in review never reaches the route.
    for (const status of MARKET_STATUSES) {
      const notice = statusNotice({
        status,
        judgementDelayed: false,
        disputeUnderReview: false,
        resolvedResult: null,
      });
      const expected =
        (PUBLIC_MARKET_STATUSES as readonly string[]).includes(status) && status !== 'open';
      expect(notice !== undefined, status).toBe(expected);
    }
    // One sentence per status: no two read alike.
    const messages = PUBLIC_MARKET_STATUSES.filter((status) => status !== 'open').map(
      (status) =>
        statusNotice({
          status,
          judgementDelayed: false,
          disputeUnderReview: false,
          resolvedResult: null,
        })?.message,
    );
    expect(new Set(messages).size).toBe(messages.length);
  });

  it('warns where trading is stopped before the end, and says where the payout went once settled', () => {
    expect(
      statusNotice({
        status: 'paused',
        judgementDelayed: false,
        disputeUnderReview: false,
        resolvedResult: null,
      }),
    ).toEqual({
      tone: 'warning',
      message: copy.marketPausedNotice,
    });
    expect(
      statusNotice({
        status: 'closed',
        judgementDelayed: false,
        disputeUnderReview: false,
        resolvedResult: null,
      })?.tone,
    ).toBe('warning');
    // The 정산 sentence the old `resolved` notice carried is the payout's, now `settling`'s.
    expect(
      statusNotice({
        status: 'settling',
        judgementDelayed: false,
        disputeUnderReview: false,
        resolvedResult: 'YES',
      })?.message,
    ).toBe(copy.marketSettlingNotice);
    expect(
      statusNotice({
        status: 'settled',
        judgementDelayed: false,
        disputeUnderReview: false,
        resolvedResult: 'YES',
      }),
    ).toEqual({
      tone: 'success',
      message: copy.marketSettledNotice,
      detail: copy.marketSettledPayout,
    });
    expect(
      statusNotice({
        status: 'settled',
        judgementDelayed: false,
        disputeUnderReview: false,
        resolvedResult: 'NO',
      })?.detail,
    ).toBe(copy.marketSettledPayout);
  });

  it('says the payout followed the original result once a 판정 정정 is confirmed (#144, 144-5)', () => {
    // The 결과 줄 above shows the corrected result: the winning-side sentence keyed on either
    // result would be false — YES→NO is not "NO contracts were paid 100", VOID→YES paid no
    // 100 Coin per YES contract, YES→VOID paid no 50 Coin per contract.
    const settled = (
      resolvedResult: 'YES' | 'NO' | 'VOID',
      correction: { originalResult: 'YES' | 'NO' | 'VOID' } | null,
    ) =>
      statusNotice({
        status: 'settled',
        judgementDelayed: false,
        disputeUnderReview: false,
        resolvedResult,
        judgingRecord: { correction },
      });
    for (const [paid, label] of [
      ['YES', copy.yes],
      ['NO', copy.no],
      ['VOID', copy.marketResultVoid],
    ] as const) {
      const notice = settled(paid, { originalResult: paid });
      expect(notice?.tone, paid).toBe('success');
      expect(notice?.message, paid).toBe(copy.marketSettledNotice);
      expect(notice?.detail, paid).toBe(copy.marketSettledCorrected.replace('{paid}', label));
      expect(notice?.detail, paid).not.toContain('{paid}');
      expect(notice?.detail, paid).not.toContain('정답인 계약은 100 Coin씩');
      expect(notice?.detail, paid).not.toContain('50 Coin씩');
      expect(notice?.detail, paid).toContain('회수하지 않습니다');
    }
    expect(settled('YES', { originalResult: 'YES' })?.detail).toBe(
      '원래 결과(YES)로 지급했고, 지급한 Coin은 회수하지 않습니다. 판정 정정은 판정 기록에서 볼 수 있습니다.',
    );
    // No correction: today's sentences.
    expect(settled('NO', null)?.detail).toBe(copy.marketSettledPayout);
    expect(settled('VOID', null)?.detail).toBe(copy.marketSettledPayoutVoid);
  });

  it('never claims 100 Coin for a 무효 result, which has no winning side', () => {
    const notice = statusNotice({
      status: 'settled',
      judgementDelayed: false,
      disputeUnderReview: false,
      resolvedResult: 'VOID',
    });
    expect(notice?.detail).toBe(copy.marketSettledPayoutVoid);
    expect(notice?.detail).not.toContain('100');
    // Only a settled market carries the second line, whatever its result.
    for (const status of MARKET_STATUSES.filter((s) => s !== 'settled')) {
      expect(
        statusNotice({
          status,
          judgementDelayed: false,
          disputeUnderReview: false,
          resolvedResult: 'VOID',
        })?.detail,
        status,
      ).toBeUndefined();
    }
  });

  it("says '판정 지연' for a closed market past its scheduled judgement, never that it means NO (#22)", () => {
    const notice = statusNotice({
      status: 'closed',
      judgementDelayed: true,
      disputeUnderReview: false,
      resolvedResult: null,
    });
    expect(notice).toEqual({ tone: 'warning', message: copy.marketJudgementDelayedNotice });
    expect(notice?.message).not.toBe(copy.marketClosedNotice);
    for (const word of ['NO', '환불', '원금']) expect(notice?.message).not.toContain(word);
    // Only a closed market: a flag read before a later status moved the row says nothing then
    // (a 잠정 결과's delay is its own line, below).
    for (const status of MARKET_STATUSES.filter((s) => s !== 'closed' && s !== 'provisional')) {
      expect(
        statusNotice({
          status,
          judgementDelayed: true,
          disputeUnderReview: false,
          resolvedResult: null,
        }),
        status,
      ).toEqual(
        statusNotice({
          status,
          judgementDelayed: false,
          disputeUnderReview: false,
          resolvedResult: null,
        }),
      );
    }
  });

  it('keeps the 잠정 결과 sentence and adds why it waits while a 판정 이의 holds it (#175)', () => {
    const base = { status: 'provisional' as const, resolvedResult: 'NO' as const };
    expect(statusNotice({ ...base, judgementDelayed: false, disputeUnderReview: false })).toEqual({
      tone: 'info',
      message: copy.marketProvisionalNotice,
    });
    // '이의 검토 중' before the deadline.
    expect(statusNotice({ ...base, judgementDelayed: false, disputeUnderReview: true })).toEqual({
      tone: 'info',
      message: copy.marketProvisionalNotice,
      detail: copy.marketProvisionalUnderReview,
    });
    // '판정 지연' past it (owner answer 2026-11-03): still the 잠정 결과, now a warning.
    const late = statusNotice({ ...base, judgementDelayed: true, disputeUnderReview: true });
    expect(late).toEqual({
      tone: 'warning',
      message: copy.marketProvisionalNotice,
      detail: copy.marketProvisionalDelayed,
    });
    // '판정 지연' past it with no dispute holding it: a correction waits for its approval (#176,
    // ADR-0105, decision 3 '#176 정정 대기') — the judgement reviewed again, no dispute named.
    expect(statusNotice({ ...base, judgementDelayed: true, disputeUnderReview: false })).toEqual({
      tone: 'warning',
      message: copy.marketProvisionalNotice,
      detail: copy.marketProvisionalDelayedCorrection,
    });
    expect(copy.marketProvisionalDelayedCorrection).not.toContain('이의를 검토');
    // Never the CLOSED market's delay sentence, nor a promise of a result, a refund or a payout —
    // nor that a correction changes the result: it may be rejected.
    expect(late?.message).not.toBe(copy.marketJudgementDelayedNotice);
    for (const text of [
      copy.marketProvisionalUnderReview,
      copy.marketProvisionalDelayed,
      copy.marketProvisionalDelayedCorrection,
    ]) {
      expect(text).not.toMatch(/NO|YES|환불|원금|지급|정정/);
    }
    // A cached flag says nothing once the market moved on: a confirmed market reads its own.
    expect(
      statusNotice({
        ...base,
        status: 'resolved',
        judgementDelayed: true,
        disputeUnderReview: true,
      }),
    ).toEqual({ tone: 'info', message: copy.marketResolvedNotice });
  });

  it('names a cancelled market as one with no result, and promises nothing about a refund', () => {
    const notice = statusNotice({
      status: 'cancelled',
      judgementDelayed: false,
      disputeUnderReview: false,
      resolvedResult: null,
    });
    expect(notice?.message).toBe(copy.marketCancelledNotice);
    expect(notice?.message).not.toContain('환불');
    expect(notice?.detail).toBeUndefined();
  });
});

describe('the 판정 지연 기록 on the detail (#142, ADR-0106)', () => {
  const delay = {
    reason: '출처의 발표가 늦어지고 있습니다.',
    nextReviewAt: '2026-12-02T01:00:00.000Z',
    nextReviewPassed: false,
  };

  it('is shown while the market reads 판정 지연, CLOSED or PROVISIONAL, and never otherwise', () => {
    const base = { judgementDelayed: true, disputeUnderReview: false, judgementDelay: delay };
    expect(shownJudgementDelay({ ...base, status: 'closed' })).toBe(delay);
    expect(shownJudgementDelay({ ...base, status: 'provisional', disputeUnderReview: true })).toBe(
      delay,
    );
    // A row the socket moved on, its flag reset (`applyStatus`): no record stands on it.
    expect(shownJudgementDelay({ ...base, status: 'closed', judgementDelayed: false })).toBeNull();
    for (const status of MARKET_STATUSES.filter((s) => s !== 'closed' && s !== 'provisional')) {
      expect(shownJudgementDelay({ ...base, status }), status).toBeNull();
    }
    expect(shownJudgementDelay({ ...base, status: 'closed', judgementDelay: null })).toBeNull();
  });

  it('waits for the next review time while the API read it ahead, and for nothing after', () => {
    expect(nextReviewWaitAt(delay)).toBe(delay.nextReviewAt);
    // 갱신 대기 already: nothing left to wait for; no record, nothing either.
    expect(nextReviewWaitAt({ ...delay, nextReviewPassed: true })).toBeNull();
    expect(nextReviewWaitAt(null)).toBeNull();
  });

  it('keeps the notice’s own sentence, with or without a record', () => {
    // The rows are the detail's (`StatusNotice`); the sentence never says a late result is NO.
    const delayed = {
      status: 'closed',
      judgementDelayed: true,
      disputeUnderReview: false,
      resolvedResult: null,
    } as const;
    expect(statusNotice(delayed)).toEqual({
      tone: 'warning',
      message: copy.marketJudgementDelayedNotice,
    });
  });
});

describe('the mobile order sheet (the #122 row in ADR-0061 decision 3)', () => {
  it("closes at Chakra's md, the width that hides the bar and draws the order column", () => {
    // The condition `hideFrom="md"` and `hideBelow="md"` compile to — 48rem, 768px — written the
    // way `matchMedia` takes it (no `@media`).
    expect(MD_UP_MEDIA_QUERY).toBe('screen and (min-width: 48rem)');
  });

  it('has two entry points, YES 매수 then NO 매수, whose words carry no price', () => {
    expect(ORDER_ENTRY_CONTRACTS).toEqual(['YES', 'NO']);
    expect(ORDER_ENTRY_CONTRACTS.map(orderEntryLabel)).toEqual(['YES 매수', 'NO 매수']);
    for (const contract of ORDER_ENTRY_CONTRACTS) {
      // The words are the server's HTML: the price is a slot of its own (`orderEntryPrice`).
      expect(orderEntryLabel(contract)).not.toMatch(/\d|%|Coin/);
    }
  });

  it("prices an entry point with the contract's best ask, or 호가 없음 (ADR-0135 D2, #66)", () => {
    // A whole-Coin price as the book writes it, never a probability or 100 − a bid.
    expect(orderEntryPrice(63)).toBe('63.00 Coin');
    expect(orderEntryPrice(1)).toBe('1.00 Coin');
    expect(orderEntryPrice(99)).toBe('99.00 Coin');
    expect(orderEntryPrice(null)).toBe(copy.marketBookEmpty);
    // The book not known yet: the slot stays blank.
    expect(orderEntryPrice(undefined)).toBeUndefined();
  });

  it('names the gap’s reason where the price stands, not 호가 없음 (ADR-0140 결정 2-23)', () => {
    // A book that answers with a reason has empty sides: they are not merely unquoted.
    expect(orderEntryPrice(null, 'closed')).toBe(copy.orderClosedShortClosed);
    expect(orderEntryPrice(null, 'paused')).toBe(copy.orderClosedShortPaused);
    expect(orderEntryPrice(null, 'not_open_yet')).toBe(copy.orderClosedShortNotOpenYet);
    // The close passed on the clock before the book said so: the reason, whatever the book holds.
    expect(orderEntryPrice(63, 'closed')).toBe(copy.orderClosedShortClosed);
    expect(orderEntryPrice(undefined, 'closed')).toBe(copy.orderClosedShortClosed);
    expect(orderEntryPrice(null, null)).toBe(copy.marketBookEmpty);
  });

  it('holds the order panel for a visitor and a member alike, and waits while the session is unknown', () => {
    // ADR-0135 D3: a visitor types and reads a quote too, and is asked to sign in at 주문 확인.
    expect(orderSheetBody('visitor')).toBe('panel');
    expect(orderSheetBody('member')).toBe('panel');
    // Nothing until the session answers, so nobody is shown one panel and then another.
    expect(orderSheetBody('unknown')).toBe('pending');
  });

  it('starts closed with no contract, and opens on whichever entry point was pressed', () => {
    expect(INITIAL_ORDER_SHEET).toEqual({ open: false, contract: null });
    expect(openOrderSheet('YES')).toEqual({ open: true, contract: 'YES' });
    expect(openOrderSheet('NO')).toEqual({ open: true, contract: 'NO' });
  });

  it('keeps the focus out of the band the bar and the tab bar cover (WCAG 2.2 SC 2.4.11)', () => {
    // 46 + 69 = the two bars, measured edge to edge by market.spec.ts, and 4 for the outside focus
    // ring (2px at a 2px offset) plus 1 for fractional scroll rounding. Add the inset in CSS.
    expect(BOTTOM_TABS_HEIGHT_PX + ORDER_ENTRY_BAR_HEIGHT_PX).toBe(115);
    expect(ORDER_ENTRY_SCROLL_PADDING).toBe('calc(120px + env(safe-area-inset-bottom))');
  });

  it('sticks the md-and-up order column where it stands and fits it in the window (결정 2-24)', () => {
    // The header (107) and the page's md top padding (40): no jump as the page starts to scroll.
    expect(ORDER_COLUMN_TOP).toBe('147px');
    // Top + height = the window less 16px, so the card's bottom edge is on the first screen.
    expect(ORDER_COLUMN_MAX_H).toBe('calc(100dvh - 163px)');
    // The padding it counts is the page's own.
    const page = readFileSync(path.join(SRC, 'app/markets/[slug]/page.tsx'), 'utf8');
    expect(DETAIL_TOP_PADDING_MD_PX).toBe(40);
    expect(page).toContain("py={{ base: '6', md: '10' }}");
    const detail = readFileSync(path.join(SRC, 'app/markets/[slug]/market-detail.tsx'), 'utf8');
    expect(detail).toContain('top={ORDER_COLUMN_TOP}');
    expect(detail).toContain('maxH={ORDER_COLUMN_MAX_H}');
  });

  it('remembers the contract through a close, and the next press replaces it', () => {
    const closed = closeOrderSheet(openOrderSheet('NO'));
    expect(closed).toEqual({ open: false, contract: 'NO' });
    expect(openOrderSheet('YES')).toEqual({ open: true, contract: 'YES' });
    // Closing a closed sheet changes nothing.
    expect(closeOrderSheet(closed)).toEqual(closed);
    expect(closeOrderSheet(INITIAL_ORDER_SHEET)).toEqual(INITIAL_ORDER_SHEET);
  });
});

/**
 * The window ADR-0135 결과 4 names between `close_at` and the worker's close, and a ledger hold
 * (ADR-0138's reason on the book): an open market keeps its order area with the input off.
 */
describe('orderInputClosedReason (#66, ADR-0140)', () => {
  const book = (marketRejectReason: 'closed' | 'paused' | 'not_open_yet' | null) => ({
    marketRejectReason,
  });

  it("takes the book's reason on an open market", () => {
    expect(orderInputClosedReason('open', book('paused'), false)).toBe('paused');
    expect(orderInputClosedReason('open', book('closed'), false)).toBe('closed');
  });

  it('says 마감 at the close instant, ahead of the book read a second later', () => {
    expect(orderInputClosedReason('open', book(null), true)).toBe('closed');
    expect(orderInputClosedReason('open', undefined, true)).toBe('closed');
  });

  it('is null on an open market before its close with a book that takes orders', () => {
    expect(orderInputClosedReason('open', book(null), false)).toBeNull();
    expect(orderInputClosedReason('open', undefined, false)).toBeNull();
  });

  it('is null where there is no order area at all: the status notice speaks there (D1)', () => {
    expect(orderInputClosedReason('paused', book('paused'), true)).toBeNull();
    expect(orderInputClosedReason('closed', book('closed'), true)).toBeNull();
    expect(orderInputClosedReason(undefined, undefined, true)).toBeNull();
  });
});

describe('backgroundText (배경)', () => {
  it('is the description as written, line breaks kept', () => {
    expect(backgroundText('첫 줄\n둘째 줄')).toBe('첫 줄\n둘째 줄');
    expect(backgroundText('  앞뒤 공백  ')).toBe('  앞뒤 공백  ');
  });

  it('is nothing for a market without one, blank and whitespace-only included', () => {
    for (const description of [null, '', ' ', '\n\t ']) {
      expect(backgroundText(description), JSON.stringify(description)).toBeNull();
    }
  });
});

describe('backgroundLinksShown (배경 근거 링크, #401)', () => {
  it('keeps the http(s) links in the order written', () => {
    const links = ['https://www.bok.or.kr/news?id=1', 'http://example.com/a#b'];
    expect(backgroundLinksShown(links)).toEqual(links);
  });

  it('leaves out any link that is not one, and is nothing for a market without links', () => {
    expect(
      backgroundLinksShown([
        'javascript:alert(1)',
        'data:text/html,hi',
        '/relative',
        'https://user:pass@example.com/',
        'https://example.com/ok',
      ]),
    ).toEqual(['https://example.com/ok']);
    expect(backgroundLinksShown([])).toEqual([]);
    expect(backgroundLinksShown(undefined)).toEqual([]);
  });
});

describe('ruleText (규칙 항목, #23)', () => {
  it('is the text as written, line breaks kept, and nothing while it is blank', () => {
    expect(ruleText('첫 줄\n둘째 줄')).toBe('첫 줄\n둘째 줄');
    for (const text of ['', ' ', '\n\t ']) {
      expect(ruleText(text), JSON.stringify(text)).toBeNull();
    }
  });
});

describe('sourceView (ADR-0093 decision 3 #23 출처 주소)', () => {
  it('links the name to an http(s) address, trimmed', () => {
    expect(sourceView({ name: '한국은행', url: 'https://www.bok.or.kr' })).toEqual({
      text: '한국은행',
      href: 'https://www.bok.or.kr',
    });
    expect(sourceView({ name: ' 통계청 ', url: ' http://kostat.go.kr/a?b=1 ' })).toEqual({
      text: '통계청',
      href: 'http://kostat.go.kr/a?b=1',
    });
    // The API's own scheme check is case-blind (`market_sources`' CHECK as well).
    expect(sourceView({ name: '기상청', url: 'HTTPS://WWW.KMA.GO.KR' })?.href).toBe(
      'HTTPS://WWW.KMA.GO.KR',
    );
  });

  it('keeps the name as text with no address, or one that is not http(s)', () => {
    for (const url of ['', '   ', 'ftp://example.com', 'javascript:alert(1)', 'www.example.com']) {
      expect(sourceView({ name: '출처', url }), url).toEqual({ text: '출처', href: null });
    }
  });

  it('shows the address as text when there is no name, and nothing for no source', () => {
    expect(sourceView({ name: '', url: 'https://example.com' })).toEqual({
      text: 'https://example.com',
      href: null,
    });
    expect(sourceView({ name: ' ', url: ' ' })).toBeNull();
    expect(sourceView(null)).toBeNull();
  });
});

describe('httpHrefOf (관련 소식의 제목 링크, #82, ADR-0184 I-16)', () => {
  it('passes an http(s) address as it is, and nothing else', () => {
    expect(httpHrefOf('https://example.com/news/1')).toBe('https://example.com/news/1');
    expect(httpHrefOf('http://example.com/a?b=1')).toBe('http://example.com/a?b=1');
    expect(httpHrefOf('HTTPS://EXAMPLE.COM')).toBe('HTTPS://EXAMPLE.COM');
    for (const url of ['', 'ftp://example.com', 'javascript:alert(1)', 'www.example.com']) {
      expect(httpHrefOf(url), url).toBeNull();
    }
  });
});

describe('longDelayText (장기 지연 기한, #172 item 10)', () => {
  it('counts the days from the scheduled judgement, and is nothing while unset', () => {
    expect(longDelayText(14)).toBe('예정 판정 시각에서 14일 뒤');
    expect(longDelayText(1)).toBe('예정 판정 시각에서 1일 뒤');
    expect(longDelayText(365)).toBe('예정 판정 시각에서 365일 뒤');
    expect(longDelayText(null)).toBeNull();
  });

  it('is followed by the instant itself, after a separator that is no sentence of its own (#22)', () => {
    // The row reads '… 14일 뒤 · <instant>' (rules-section.tsx); the separator carries no word.
    expect(LONG_DELAY_SEPARATOR.trim()).toBe('·');
  });
});

describe('showsScheduledOpen (예정 개장 시각, #22)', () => {
  it('is before the open only: a draft in the preview, one in review, a scheduled market', () => {
    for (const status of MARKET_STATUSES) {
      expect(showsScheduledOpen(status), status).toBe(
        status === 'draft' || status === 'review' || status === 'scheduled',
      );
    }
  });
});

describe('voidPayoutText (무효 지급, #173 item 9)', () => {
  it('reads the amounts from the contract terms, 50/50 today', () => {
    expect(voidPayoutText()).toBe(
      `무효로 판정되면 YES 계약은 계약마다 ${formatCoin(CONTRACT_TERMS.voidPayoutYesCoin)}, NO 계약은 계약마다 ${formatCoin(CONTRACT_TERMS.voidPayoutNoCoin)}을 지급합니다. 모든 시장에 같은 규칙입니다.`,
    );
    expect(voidPayoutText()).toContain('YES 계약은 계약마다 50 Coin, NO 계약은 계약마다 50 Coin을');
    // Other terms, other line: the amounts are never written into the copy.
    const other = voidPayoutText({ voidPayoutYesCoin: 40, voidPayoutNoCoin: 60 });
    expect(other).toContain('YES 계약은 계약마다 40 Coin, NO 계약은 계약마다 60 Coin을');
  });

  it('promises no refund (N03 §6)', () => {
    for (const word of ['환불', '원금', '돌려']) expect(voidPayoutText()).not.toContain(word);
  });
});

describe('complementReading (ADR-0061 decision 1, item 2; its own line, owner decision 2026-10-17)', () => {
  it('is NO as the complement of the same last fill, so YES and NO add up to 100', () => {
    expect(complementReading(63)).toBe(`${copy.no} 37 Coin`);
    for (const price of [1, 50, 99]) {
      const reading = complementReading(price);
      expect(reading).toBe(`${copy.no} ${String(100 - price)} Coin`);
    }
  });

  it('is nothing before the first fill, when the header says 체결 없음 once', () => {
    expect(complementReading(null)).toBeNull();
  });
});
