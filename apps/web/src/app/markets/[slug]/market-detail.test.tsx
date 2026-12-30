import { readFileSync } from 'node:fs';
import { RECONCILIATION_SYSTEM_PAUSE_NOTE, RECONCILIATION_WATCH_PAUSE_NOTE } from '@buddha/shared';
import { HydrationBoundary, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { LiveBackgroundSection } from '@/components/market/live-background-section';
import { LiveCoreRules, LiveRulesSection } from '@/components/market/live-rules-section';
import { ProbabilityDisplay } from '@/components/market/probability-display';
import { copy } from '@/copy';
import * as instant from '@/hooks/use-instant-reached';
import { ApiError, type Market, type MarketJudgementDelay, type MarketNewsItem } from '@/lib/api';
import { formatInTimeZone, SEOUL_TIME_ZONE } from '@/lib/datetime';
import { canShareMarket, delta24h, marketRefreshNotice } from '@/lib/market-detail';
import { dehydratePublic, marketKey, relatedMarketsKey } from '@/lib/market-keys';
import { applyStatus, applyTick } from '@/lib/market-live';
import { prefetchMarketNews } from '@/lib/market-news';
import type { PayoutReading } from '@/lib/market-payout';
import { getQueryClient } from '@/lib/query-client';
import { serviceGuideHref } from '@/lib/service-guide';
import { byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { MarketDetail, MarketHeaderRow, MarketRefreshAlert, StatusNotice } from './market-detail';
import { MarketNews } from './market-news';
import { RelatedMarkets } from './related-markets';

const SCHEDULED_JUDGEMENT_AT = '2026-12-01T01:00:00.000Z';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/markets/first-snow',
  useSearchParams: () => new URLSearchParams(),
}));

/** A CLOSED market past its scheduled judgement: it reads 판정 지연 (#173 item 11, #22). */
const delayed: Market = {
  id: '1f2e3d4c-0000-4000-8000-0000000000aa',
  slug: 'first-snow',
  title: '첫눈이 올까?',
  category: { slug: 'weather', nameKo: '날씨' },
  representativeTheme: null,
  series: null,
  imageUrl: null,
  status: 'closed',
  judgementDelayed: true,
  disputeUnderReview: false,
  lastPrice: 63,
  lastFillAt: '2026-09-07T00:00:00.000Z',
  lastPrice24hAgo: null,
  volumeCoin: '123456',
  tradeCount: 789,
  traderCount: 321,
  statsRevision: '789',
  closeAt: '2026-11-29T15:00:00.000Z',
  openAt: '2026-11-01T00:00:00.000Z',
  resolvedResult: null,
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  judgementDelay: null,
  statusEventId: '3',
  createdAt: '2026-10-01T00:00:00.000Z',
  description: '배경',
  backgroundLinks: [],
  yesExplanation: '',
  noExplanation: '',
  judgementAsOf: '',
  disputeWindowMinutes: null,
  yesCondition: '관측되면 YES',
  noCondition: '',
  eventDeadline: '2026-11-30T00:00:00.000Z',
  primarySource: null,
  fallbackSources: [],
  fallbackCondition: '',
  longDelayDays: 14,
  delayHandling: '',
  scheduledOpenAt: '2026-10-01T00:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: SCHEDULED_JUDGEMENT_AT,
  judgementTimeZone: 'America/New_York',
  resolvedAt: null,
  settledAt: null,
  tags: [],
  ruleVersion: 1,
  judgingRecord: {
    versions: [],
    pauses: [],
    delays: [],
    disputes: { total: 0, byVersion: [], decisions: [] },
    cancellation: null,
    payoutDelayed: false,
    correction: null,
  },
  ruleVersions: [],
};

describe('market header links (#447)', () => {
  const representativeTheme = { id: delayed.id, name: '날씨 전망', slug: 'weather' };
  const series = {
    id: 'fd7a0d90-c367-4739-937c-2d39322ed765',
    name: '첫눈 관측',
    themeSlug: 'winter',
  };
  const draw = (market: Market) =>
    renderWithQueries(<MarketHeaderRow market={market} shareable={false} />);

  it('links to the series in its own theme after the category and before the status', () => {
    const html = draw({ ...delayed, representativeTheme, series });
    expect(byTagName(html, 'a').map(({ attributes }) => attributes.href)).toEqual([
      '/?category=weather',
      `/themes/winter#series-${series.id}`,
    ]);
    expect(byTestId(html, 'market-detail-series')).toMatchObject({
      text: series.name,
      attributes: { 'aria-label': '시리즈 첫눈 관측' },
    });
    expect(byTestId(html, 'market-detail-representative-theme')).toBeUndefined();
    expect(html.indexOf('market-detail-series')).toBeLessThan(html.indexOf('market-status-badge'));
  });

  it('falls back to the representative theme and leaves a category alone when neither is public', () => {
    const themed = draw({ ...delayed, representativeTheme });
    expect(byTestId(themed, 'market-detail-representative-theme')?.attributes.href).toBe(
      '/themes/weather',
    );
    expect(byTagName(draw(delayed), 'a').map(({ text }) => text)).toEqual(['날씨']);
  });
});

describe('RelatedMarkets (#445)', () => {
  const queryKey = relatedMarketsKey(delayed.id);
  const section = <RelatedMarkets marketId={delayed.id} />;
  const seed = (items: Market[]) =>
    [[queryKey, { pages: [{ items, nextCursor: null }], pageParams: [undefined] }]] as const;

  it('omits an empty success but keeps pending and failed reads with a retry', () => {
    expect(renderWithQueries(section, seed([]))).toBe('');
    expect(byTestId(renderWithQueries(section), 'markets-skeleton')).toBeDefined();
    const failed = renderWithQueries(section, [], (client) => {
      client.setQueryDefaults(queryKey, { retryOnMount: false });
      client
        .getQueryCache()
        .build(client, { queryKey })
        .setState({ status: 'error', error: new Error('503'), fetchStatus: 'idle' });
    });
    expect(byTestId(failed, 'markets-error')?.text).toContain(copy.retry);
  });

  it('renders the single ranked page from SSR with a heading above the cards', () => {
    const rows = ['둘째 질문', '첫째 질문', '셋째 질문'].map((title, i) => ({
      ...delayed,
      id: `other-${i}`,
      slug: `question-${i}`,
      title,
    }));
    const html = renderWithQueries(section, seed(rows));
    expect(byTagName(html, 'h2').map(({ text }) => text)).toEqual([copy.marketRelated]);
    expect(byTagName(html, 'h3').map(({ text }) => text)).toEqual(rows.map(({ title }) => title));
    expect(byTestId(html, 'markets-more')).toBeUndefined();
  });
});

const record: MarketJudgementDelay = {
  reason: '출처의 발표가 늦어지고 있습니다.\n다음 주에 다시 확인합니다.',
  nextReviewAt: '2026-12-02T01:00:00.000Z',
  nextReviewPassed: false,
};

const notice = (market: Market, now?: number) =>
  renderWithQueries(<StatusNotice market={market} now={now} />);

describe('public pause notice (#462)', () => {
  const first = {
    revision: 1,
    note: '발표 기준의 변경 여부를 확인하고 있습니다.',
    confirmedAt: '2026-11-10T04:10:00.000Z',
    nextNoticeAt: '2026-11-10T06:10:00.000Z',
  };
  const latest = {
    revision: 2,
    note: '발표 자료를 다시 확인했습니다.\n다음 발표를 기다리고 있습니다.',
    confirmedAt: '2026-11-10T06:00:00.000Z',
    nextNoticeAt: '2026-11-10T08:10:00.000Z',
    adminId: 'private-account-marker',
    internalNote: 'private-investigation-marker',
  };
  type Pause = Market['judgingRecord']['pauses'][number];
  const pause: Pause = {
    pausedAt: first.confirmedAt,
    note: first.note,
    reason: 'basis_change',
    notices: [latest, first],
    resultPublishedAt: null,
    reviewResult: null,
    endKind: null,
    endedAt: null,
  };
  const waiting = (value: Pause = pause): Market => ({
    ...delayed,
    status: 'paused',
    judgementDelayed: false,
    judgingRecord: { ...delayed.judgingRecord, pauses: [value] },
  });
  const due = Date.parse(latest.nextNoticeAt);

  it('shows only the newest public note and both times, even after an earlier notice was due', () => {
    const html = notice(waiting(), due - 1);
    expect(byTestId(html, 'market-detail-pause-reason')?.text).toBe(latest.note);
    expect(html).not.toContain(first.note);
    expect(html).not.toContain(latest.adminId);
    expect(html).not.toContain(latest.internalNote);
    for (const [id, timestamp, label] of [
      ['confirmed-at', latest.confirmedAt, '확인 시각'],
      ['next', latest.nextNoticeAt, '다음 안내 예정 시각'],
    ] as const) {
      expect(byTestId(html, 'market-detail-pause-rows')?.text).toContain(label);
      expect(byTestId(html, `market-detail-pause-${id}-viewer-zone`)?.text).toBe(
        formatInTimeZone(timestamp, SEOUL_TIME_ZONE),
      );
    }
    expect(byTestId(html, 'market-detail-pause-next-passed')).toBeUndefined();
  });

  it('uses the server instant on first paint and an anchored timer until due', () => {
    const timer = vi.spyOn(instant, 'useInstantReached');
    try {
      for (const now of [due, due + 1]) {
        const html = notice(waiting(), now);
        expect(byTestId(html, 'market-detail-pause-next-passed')?.text).toBe('갱신 대기');
        expect(byTestId(html, 'market-detail-pause-reason')?.text).toBe(latest.note);
        expect(timer).not.toHaveBeenCalledWith(latest.nextNoticeAt, now, expect.any(Function));
      }
      timer.mockImplementation((at) => at === latest.nextNoticeAt);
      const reached = notice(waiting(), due - 1);
      expect(timer).toHaveBeenCalledWith(latest.nextNoticeAt, due - 1, expect.any(Function));
      expect(byTestId(reached, 'market-detail-pause-next-passed')?.text).toBe('갱신 대기');
      const later = { ...latest, revision: 3, nextNoticeAt: '2026-11-10T10:00:00.000Z' };
      const replaced = notice(waiting({ ...pause, notices: [later, latest, first] }), due);
      expect(byTestId(replaced, 'market-detail-pause-next-passed')).toBeUndefined();
    } finally {
      timer.mockRestore();
    }
  });

  it('says the note of a pause the server made, without inventing a schedule', () => {
    for (const [note, tradeCheck] of [
      [RECONCILIATION_WATCH_PAUSE_NOTE, { tradeCheck: true }],
      [RECONCILIATION_SYSTEM_PAUSE_NOTE, {}],
    ] as const) {
      const value: Pause = { ...pause, notices: [], reason: 'ledger_failure', note, ...tradeCheck };
      const html = notice(waiting(value), due);
      expect(byTestId(html, 'market-detail-pause-reason')?.text).toBe(note);
      expect(byTestId(html, 'market-detail-pause-confirmed-at')).toBeUndefined();
      expect(byTestId(html, 'market-detail-pause-next')).toBeUndefined();
      expect(html).not.toContain('갱신 대기');
    }
  });

  it('says what the pause did to resting orders, by its reason', () => {
    const orders = (value: Pause) =>
      byTestId(notice(waiting(value), due), 'market-detail-pause-orders')?.text;
    // Every pause cancels them but a failed ledger check, which keeps them locked.
    expect(orders(pause)).toBe(copy.marketPauseOrdersCancelled);
    expect(orders({ ...pause, reason: 'ledger_failure', notices: [] })).toBe(
      copy.marketPauseOrdersHeld,
    );
  });

  it('hides historical and withdrawn details when no current public pause is confirmed', () => {
    for (const value of [
      { ...waiting(), judgingRecordStale: true },
      { ...waiting(), publicReadRejected: true },
      { ...waiting(), status: 'closed' as const },
      waiting({ ...pause, endKind: 'resumed', endedAt: latest.nextNoticeAt }),
    ]) {
      const html = notice(value, due);
      expect(byTestId(html, 'market-detail-pause-rows')).toBeUndefined();
      expect(byTestId(html, 'market-detail-pause-orders')).toBeUndefined();
      expect(html).not.toContain(latest.note);
      expect(html).not.toContain('갱신 대기');
    }
  });
});

describe('MarketRefreshAlert: stale public history (#24)', () => {
  it('keeps a withdrawn market unshareable until another public detail read succeeds', async () => {
    const client = getQueryClient();
    const key = marketKey(delayed.id);
    const scheduled: Market = { ...delayed, status: 'scheduled', judgementDelayed: false };
    client.setQueryData(key, scheduled);
    const state = () => client.getQueryState<Market>(key)!;
    const shareable = () => canShareMarket(state().data!, state().error);
    const refuse = async (error: Error) => {
      await expect(
        client.fetchQuery<Market>({
          queryKey: key,
          staleTime: 0,
          retry: false,
          queryFn: () => Promise.reject(error),
        }),
      ).rejects.toBe(error);
    };
    await refuse(new Error('offline'));
    expect(shareable()).toBe(true);
    const withdrawn = new ApiError(404, { code: 'NOT_FOUND', message: 'withdrawn' });
    await refuse(withdrawn);
    expect(state().error).toBe(withdrawn);
    expect(shareable()).toBe(false);
    for (const error of [new Error('offline'), new ApiError(503, undefined)]) {
      await refuse(error);
      expect(state().error).toBe(error);
      expect(shareable()).toBe(false);
      expect(marketRefreshNotice(error, state().data)).toBe(copy.marketNoLongerPublic);
    }
    // A status update can replace the error without confirming the public URL.
    client.setQueryData<Market>(key, (held) =>
      applyStatus(held, {
        type: 'market:status',
        marketId: scheduled.id,
        status: 'open',
        statusEventId: '4',
        ts: '2026-11-01T00:00:00Z',
      }),
    );
    expect(state().error).toBeNull();
    expect(shareable()).toBe(false);
    await client.fetchQuery<Market>({
      queryKey: key,
      staleTime: 0,
      queryFn: () => ({ ...scheduled, status: 'open', statusEventId: '4' }),
    });
    expect(shareable()).toBe(true);
    client.clear();
  });

  it('keeps retry available when a tick clears a failed refetch without refreshing history', async () => {
    const client = getQueryClient();
    const key = marketKey(delayed.id);
    // A resume event already moved the row to OPEN while its public history still awaits REST.
    client.setQueryData<Market>(key, { ...delayed, status: 'open', judgingRecordStale: true });
    await expect(
      client.fetchQuery<Market>({
        queryKey: key,
        staleTime: 0,
        retry: false,
        queryFn: () => Promise.reject(new Error('temporary failure')),
      }),
    ).rejects.toThrow('temporary failure');
    expect(client.getQueryState(key)?.status).toBe('error');
    client.setQueryData<Market>(key, (held) =>
      applyTick(held, {
        marketId: delayed.id,
        tradeCount: delayed.tradeCount + 1,
        lastPrice: 64,
        volumeCoin: '123520',
        traderCount: delayed.traderCount,
        statsRevision: String(delayed.tradeCount + 1),
        ts: '2026-11-09T06:00:00.000Z',
      }),
    );
    const state = client.getQueryState<Market>(key)!;
    expect(state.status).toBe('success');
    expect(state.error).toBeNull();
    expect(state.data?.judgingRecordStale).toBe(true);
    const html = renderWithQueries(
      <MarketRefreshAlert
        market={{
          data: state.data,
          isRefetchError: state.status === 'error',
          error: state.error,
          isFetching: state.fetchStatus === 'fetching',
          refetch: () => undefined,
        }}
      />,
    );
    expect(byTestId(html, 'market-detail-refresh-failed')?.text).toContain(copy.judgingRecordStale);
    expect(byTestId(html, 'market-detail-refresh-retry')?.attributes.disabled).toBeUndefined();
    expect(byTestId(html, 'market-detail-refresh-retry')?.text).toBe(copy.retry);
    client.clear();
  });

  it('keeps the action disabled during the read and removes it only for fresh content', () => {
    const state = {
      data: { judgingRecordStale: true },
      isRefetchError: false,
      error: null,
      isFetching: true,
      refetch: () => undefined,
    };
    const busy = renderWithQueries(<MarketRefreshAlert market={state} />);
    expect(byTestId(busy, 'market-detail-refresh-retry')?.attributes.disabled).toBeDefined();
    const fresh = renderWithQueries(
      <MarketRefreshAlert market={{ ...state, data: {}, isFetching: false }} />,
    );
    expect(byTestId(fresh, 'market-detail-refresh-failed')).toBeUndefined();
    const noData = renderWithQueries(
      <MarketRefreshAlert market={{ ...state, data: undefined, isRefetchError: true }} />,
    );
    expect(byTestId(noData, 'market-detail-refresh-retry')).toBeUndefined();
  });
});

/**
 * The detail's 상태별 안내 with a 판정 지연 기록 (#142, ADR-0106; ADR-0093 decision 3 '#142 지연
 * 사유', #173 items 11·13, owner answer 2026-11-03 (2)): the current record's reason and next
 * review time under the delay's sentence, '갱신 대기' once that time has passed, never who recorded
 * it or when. What the API sends is its own (private-data.test.ts); the e2e (delay.spec.ts) watches
 * the marker come without a reload.
 */
describe('StatusNotice: 판정 지연 기록 (#142)', () => {
  it('adds the reason and the next review time under a delayed CLOSED market’s sentence', () => {
    const html = notice({ ...delayed, judgementDelay: record });
    expect(byTestId(html, 'market-status-notice')?.text).toContain(
      copy.marketJudgementDelayedNotice,
    );
    expect(byTestId(html, 'market-detail-delay-reason')?.text).toBe(record.reason);
    const row = byTestId(html, 'market-detail-next-review');
    expect(row?.text).toContain(copy.marketNextReviewAt);
    expect(row?.attributes['data-passed']).toBe('false');
    // The viewer's zone (and, once the zone is settled, the 판정 기준 시간대: `DateTimeText`).
    expect(byTestId(html, 'market-detail-next-review-viewer-zone')?.text).toContain('2026');
    // Not passed yet: no marker, no note.
    expect(byTestId(html, 'market-detail-next-review-passed')).toBeUndefined();
    expect(byTestId(html, 'market-detail-next-review-passed-note')).toBeUndefined();
    // The result row stays away: there is none (never a NO for being late).
    expect(byTestId(html, 'market-detail-result')).toBeUndefined();
  });

  it('marks the time passed as 갱신 대기, keeping the reason, and says nothing came of it', () => {
    const html = notice({ ...delayed, judgementDelay: { ...record, nextReviewPassed: true } });
    expect(byTestId(html, 'market-detail-delay-reason')?.text).toBe(record.reason);
    expect(byTestId(html, 'market-detail-next-review')?.attributes['data-passed']).toBe('true');
    expect(byTestId(html, 'market-detail-next-review-passed')?.text).toBe(
      copy.marketNextReviewPassed,
    );
    expect(byTestId(html, 'market-detail-next-review-passed-note')?.text).toBe(
      copy.marketNextReviewPassedNote,
    );
    // The first render is the API's flag alone, whatever the anchor says (no clock in render).
    const ahead = notice({ ...delayed, judgementDelay: record }, Date.parse(record.nextReviewAt));
    expect(byTestId(ahead, 'market-detail-next-review-passed')).toBeUndefined();
  });

  it('draws no rows for a delay with no record, nor for a record on a market not delayed', () => {
    const bare = notice(delayed);
    expect(byTestId(bare, 'market-status-notice')?.text).toContain(
      copy.marketJudgementDelayedNotice,
    );
    expect(byTestId(bare, 'market-detail-delay-reason')).toBeUndefined();
    expect(byTestId(bare, 'market-detail-next-review')).toBeUndefined();
    // A row the socket moved on keeps no record (`applyStatus` resets both): none is drawn.
    const moved = notice({ ...delayed, judgementDelayed: false, judgementDelay: record });
    expect(byTestId(moved, 'market-detail-delay-reason')).toBeUndefined();
    expect(byTestId(moved, 'market-status-notice')?.text).toContain(copy.marketClosedNotice);
  });

  it('does not reuse the previous version’s deadline or submission link while awaiting a correction read (#460)', () => {
    const html = notice({
      ...delayed,
      status: 'provisional',
      judgingRecordStale: true,
      disputeDeadline: '2026-12-01T03:00:00.000Z',
      disputeOpen: true,
    });
    expect(byTestId(html, 'market-detail-dispute-deadline')).toBeUndefined();
    expect(byTestId(html, 'market-dispute-link')).toBeUndefined();
  });

  it('adds the rows under a 잠정 결과 held past its deadline, after its result and deadline', () => {
    const held: Market = {
      ...delayed,
      status: 'provisional',
      resolvedResult: 'NO',
      judgementVersion: 1,
      disputeDeadline: '2026-12-01T03:00:00.000Z',
      disputeUnderReview: true,
      judgementDelay: record,
    };
    const html = notice(held);
    expect(byTestId(html, 'market-status-notice-detail')?.text).toBe(copy.marketProvisionalDelayed);
    expect(byTestId(html, 'market-detail-result')?.text).toBe('NO');
    expect(byTestId(html, 'market-detail-dispute-deadline')).toBeDefined();
    expect(byTestId(html, 'market-detail-delay-reason')?.text).toBe(record.reason);
    expect(html.indexOf('market-detail-dispute-deadline')).toBeLessThan(
      html.indexOf('market-detail-delay-reason'),
    );
    // The two delay rows are a list of their own; the result and deadline rows keep theirs.
    const rows = byTestId(html, 'market-detail-delay-rows');
    expect(rows?.text).toContain(record.reason);
    expect(rows?.text).toContain(copy.marketNextReviewAt);
    expect(rows?.text).not.toContain(copy.marketResolvedResult);
    expect(rows?.text).not.toContain(copy.marketDisputeDeadline);
  });

  it('puts each delay row’s label above its value below md, the result rows beside as before', () => {
    // A static render holds no media query, so the layout is pinned in the source: a reason of up
    // to 500 characters gets the phone's width, not a strip beside a 120px label column.
    const source = readFileSync(new URL('./market-detail.tsx', import.meta.url), 'utf8');
    const component = source.slice(source.indexOf('export function StatusNotice('));
    const at = component.indexOf('data-testid="market-detail-delay-rows"');
    expect(component.slice(component.lastIndexOf('<DataList.Root', at), at)).toContain(
      "orientation={{ base: 'vertical', md: 'horizontal' }}",
    );
    const delayRows = component.slice(at, component.indexOf('</DataList.Root>', at));
    expect(delayRows).toContain('data-testid="market-detail-delay-reason"');
    expect(delayRows).toContain('data-testid="market-detail-next-review"');
    // Each item restates its direction, or the vertical recipe's column lasts past md (`RuleRow`).
    expect(delayRows.match(/<DataList\.Item\b[^>]*>/g)).toHaveLength(2);
    for (const item of delayRows.match(/<DataList\.Item\b[^>]*>/g) ?? []) {
      expect(item).toContain("flexDirection={{ base: 'column', md: 'row' }}");
    }
    expect(component.slice(component.indexOf('{resultRows && ('), at)).toContain(
      '<DataList.Root orientation="horizontal" size="sm">',
    );
  });

  it('names no operator and promises no result in its words (#173 item 13, N03 §4)', () => {
    for (const text of [
      copy.marketJudgementDelayReason,
      copy.marketNextReviewAt,
      copy.marketNextReviewPassed,
      copy.marketNextReviewPassedNote,
    ]) {
      expect(text).not.toMatch(/관리자|운영자|NO|환불|원금/);
    }
    const html = notice({ ...delayed, judgementDelay: { ...record, nextReviewPassed: true } });
    expect(byTestId(html, 'market-status-notice')?.text).not.toMatch(/관리자|운영자/);
  });

  it('flips the marker by a one-shot timer from the server’s now, never a clock read in render', () => {
    // No component renders under node with effects, so the wiring is pinned in the source: the
    // timer waits for the shown record's time while the API read it ahead, from the detail's `now`.
    const source = readFileSync(new URL('./market-detail.tsx', import.meta.url), 'utf8');
    const component = source.slice(source.indexOf('export function StatusNotice('));
    expect(component).toContain('const delay = shownJudgementDelay(market);');
    expect(component).toContain(
      'const reviewCame = useInstantReached(nextReviewWaitAt(delay), now, readAgain);',
    );
    expect(component).toContain(
      'const reviewPassed = delay !== null && (delay.nextReviewPassed || reviewCame);',
    );
    expect(component.slice(0, component.indexOf('\n}\n'))).not.toContain('Date.now()');
  });
});

/**
 * A judged market's 요약 (#34 수용 기준 2, ADR-0145; ADR-0135 C5): the last price stays a price —
 * no result beside it and no 24시간 badge — and the result is the status notice's own row.
 */
describe('the current result in the detail notice (#461)', () => {
  const publication: Market['judgingRecord']['versions'][number] = {
    version: 2,
    result: 'NO',
    source: { priority: 1, name: '대체 발표', url: 'https://example.com/fallback' },
    fallbackReason: '공식 발표가 늦어졌습니다.',
    voidReason: null,
    correctionReason: '발표 내용이 정정되었습니다.',
    evidence: { links: ['https://example.com/evidence'], collectedAt: '2026-12-01T01:00:00.000Z' },
    description: '관측 기록이 없습니다.',
    ruleVersion: 1,
    publishedAt: '2026-12-01T02:00:00.000Z',
    disputeDeadline: '2026-12-01T03:00:00.000Z',
  };
  const primary = { priority: 0, name: '공식 발표', url: 'https://example.com/primary' };
  const provisional: Market = {
    ...delayed,
    status: 'provisional',
    judgementDelayed: false,
    resolvedResult: publication.result,
    judgementVersion: publication.version,
    disputeDeadline: publication.disputeDeadline,
    disputeOpen: true,
    primarySource: primary,
    judgingRecord: {
      ...delayed.judgingRecord,
      versions: [{ ...publication, version: 1, source: primary }, publication],
    },
  };
  const settled: Market = { ...provisional, status: 'settled', disputeOpen: false };
  const reading: PayoutReading & { marketId: string } = {
    marketId: settled.id,
    accountId: 'a',
    status: 'settled',
    stale: false,
    view: 'recap',
    rows: [],
    recordRows: [{ payoutCoin: '1000' }, { payoutCoin: '200' }],
  };
  const paid = (changes: Partial<typeof reading> = {}, market: Market = settled) =>
    renderWithQueries(
      <StatusNotice market={market} viewer="member" reading={{ ...reading, ...changes }} />,
    );

  it('puts the published source between the provisional result and the public deadline', () => {
    const html = notice(provisional);
    const sourceId = 'market-detail-judgement-source';
    expect(byTestId(html, 'market-detail-result')?.text).toBe('NO');
    expect(byTestId(html, sourceId)?.text).toContain('대체 출처 1');
    expect(byTestId(html, sourceId)?.text).not.toContain(primary.name);
    expect(byTagName(html, 'a')[0]).toMatchObject({
      text: '대체 발표',
      attributes: { href: publication.source?.url, target: '_blank', rel: 'noopener noreferrer' },
    });
    expect(html.indexOf('market-detail-result')).toBeLessThan(html.indexOf(sourceId));
    expect(html.indexOf(sourceId)).toBeLessThan(html.indexOf('market-detail-dispute-deadline'));
    const first = notice({ ...provisional, judgementVersion: 1 });
    expect(byTestId(first, sourceId)?.text).toContain(copy.judgingPrimarySource);
    expect(byTestId(first, sourceId)?.text).toContain(primary.name);
  });

  it('withholds the old judgement source until a newer navigation seed hydrates', () => {
    const cachedAt = Date.now();
    const rendered = (seed: number) =>
      renderWithQueries(
        <MarketDetail
          marketId={provisional.id}
          marketSeedUpdatedAt={seed}
          now={Date.parse(provisional.createdAt)}
          question={<h2>{provisional.title}</h2>}
          coreRules={null}
          background={null}
          rules={null}
          themes={null}
          related={null}
        />,
        [],
        (client) => {
          // Match the live client's fresh window: no refetch during this render.
          client.setQueryDefaults(marketKey(provisional.id), { staleTime: 30_000 });
          client.setQueryData(marketKey(provisional.id), provisional, { updatedAt: cachedAt });
        },
      );
    const id = 'market-detail-judgement-source';
    expect(byTestId(rendered(cachedAt), id)?.text).toContain('대체 발표');
    const pending = rendered(cachedAt + 1);
    expect(byTestId(pending, 'market-detail-result')?.text).toBe('NO');
    expect(byTestId(pending, id)).toBeUndefined();
  });

  it('never borrows a source for VOID or from a stale, different or unavailable version', () => {
    const none = notice({
      ...provisional,
      resolvedResult: 'VOID',
      judgingRecord: {
        ...provisional.judgingRecord,
        versions: [{ ...publication, result: 'VOID', source: null }],
      },
    });
    expect(byTestId(none, 'market-detail-judgement-source')?.text).toBe(copy.judgingNoSource);
    for (const html of [
      notice({ ...provisional, judgingRecordStale: true }),
      notice({ ...provisional, publicReadRejected: true }),
      renderWithQueries(<StatusNotice market={provisional} sourcePending />),
      notice({ ...provisional, judgementVersion: 3 }),
      notice({ ...provisional, resolvedResult: 'YES' }),
      notice({ ...provisional, disputeDeadline: '2026-12-01T05:00:00.000Z' }),
      notice(settled),
    ]) {
      expect(byTestId(html, 'market-detail-judgement-source')).toBeUndefined();
    }
  });

  it('leads with the confirmed result and gross payment, including a recorded zero', () => {
    const html = paid();
    expect(byTestId(html, 'market-status-notice')?.text).toContain(copy.marketConfirmedResult);
    expect(byTestId(html, 'market-detail-payout')?.text).toBe('내 지급액 +1,200 Coin');
    expect(html.indexOf('market-detail-result')).toBeLessThan(html.indexOf('market-detail-payout'));
    expect(html.indexOf('market-detail-payout')).toBeLessThan(
      html.indexOf(copy.marketSettledNotice),
    );
    const zero = paid({ recordRows: [{ payoutCoin: '0' }] });
    expect(byTestId(zero, 'market-detail-payout')?.text).toBe('내 지급액 +0 Coin');
  });

  it('withholds amounts until both the current market and the member’s records are ready', () => {
    for (const html of [
      notice(settled),
      renderWithQueries(<StatusNotice market={settled} reading={reading} />),
      renderWithQueries(<StatusNotice market={settled} viewer="visitor" reading={reading} />),
      paid({}, provisional),
      paid({}, { ...settled, publicReadRejected: true }),
      paid({}, { ...settled, judgingRecordStale: true }),
      paid({ marketId: 'another' }),
      paid({ status: 'provisional' }),
      paid({ accountId: undefined }),
      paid({ recordRows: [] }),
      paid({ stale: true }),
      paid({ view: 'pending' }),
      paid({ view: 'recordsFailed' }),
    ]) {
      expect(byTestId(html, 'market-detail-payout')).toBeUndefined();
      expect(html).not.toContain('1,200 Coin');
    }
  });
});

describe('a settled market’s price and result (#34)', () => {
  it('keeps the result out of the price block and in the status notice', () => {
    const settled: Market = {
      ...delayed,
      status: 'settled',
      judgementDelayed: false,
      resolvedResult: 'YES',
      lastPrice24hAgo: 40,
      resolvedAt: '2026-11-15T01:00:00.000Z',
      settledAt: '2026-11-16T02:00:00.000Z',
    };
    // The positive control: the notice draws the result row.
    expect(byTestId(notice(settled), 'market-detail-result')?.text).toBe(copy.yes);
    // The block as `MarketSummary` composes it from the row.
    const source = readFileSync(new URL('./market-detail.tsx', import.meta.url), 'utf8');
    expect(source).toContain('delta24hPp={delta24h(market)}');
    // The whole block, not one prop: nothing in it reads the result or its label.
    const start = source.indexOf('function MarketSummary(');
    expect(start).toBeGreaterThan(-1);
    const summary = source.slice(start, source.indexOf('\n}\n', start));
    expect(summary).toContain('<ProbabilityDisplay');
    for (const result of ['resolvedResult', 'MARKET_RESULT_LABEL', 'marketResolvedResult']) {
      expect(summary, result).not.toContain(result);
    }
    const price = renderWithQueries(
      <ProbabilityDisplay
        lastPrice={settled.lastPrice}
        delta24hPp={delta24h(settled)}
        lastFillAt={settled.lastFillAt}
      />,
    );
    expect(byTestId(price, 'market-probability-value')).toBeDefined();
    expect(byTestId(price, 'market-probability-delta')).toBeUndefined();
    expect(byTestId(price, 'market-detail-result')).toBeUndefined();
    expect(price).not.toContain(copy.marketResolvedResult);
    expect(price).not.toContain(copy.marketDelta24h);
  });
});

/**
 * The notice under the chart (ADR-0135 결정 1의 3) and, beside it, the link to the service guide's
 * 시장가격의 뜻 (ADR-0135 '남은 것', #136, ADR-0177): one block outside the row's condition, so a
 * row still loading keeps both. The link's address and anchor are lib/service-guide.ts's.
 */
describe('the market price notice’s link to the service guide (#136)', () => {
  it('stands beside the notice, opening /guide#market-price', () => {
    const source = readFileSync(new URL('./market-detail.tsx', import.meta.url), 'utf8');
    const at = source.indexOf('data-testid="market-price-notice"');
    expect(at).toBeGreaterThan(-1);
    const block = source.slice(source.lastIndexOf('<HStack', at), source.indexOf('</HStack>', at));
    expect(block).toContain('{copy.marketPriceNotice}');
    expect(block).toContain('data-testid="market-price-guide-link"');
    expect(block).toContain(
      "<NextLink href={serviceGuideHref('market-price')}>{copy.guideLinkMarketPrice}</NextLink>",
    );
    expect(serviceGuideHref('market-price')).toBe('/guide#market-price');
    // Outside `data !== undefined`: the chart's condition closes before the block opens.
    expect(source.slice(source.lastIndexOf('{data !== undefined && (', at), at)).toContain(')}');
  });
});

describe('a settled market’s 판정 정정 (#144, 144-5)', () => {
  const settled: Market = {
    ...delayed,
    status: 'settled',
    judgementDelayed: false,
    resolvedResult: 'YES',
    resolvedAt: '2026-11-15T01:00:00.000Z',
    settledAt: '2026-11-16T02:00:00.000Z',
  };
  const corrected = (originalResult: 'YES' | 'VOID', result: 'NO' | 'YES'): Market => ({
    ...settled,
    // The market row keeps the paid result: only the record carries the correction.
    resolvedResult: originalResult,
    judgingRecord: {
      ...settled.judgingRecord,
      correction: {
        result,
        originalResult,
        judgementVersion: 1,
        confirmedAt: '2026-11-17T01:00:00.000Z',
        description: '1차 출처가 발표를 정정했습니다.',
        evidence: { links: ['https://example.com/fix'], collectedAt: '2026-11-17T00:00:00.000Z' },
        compensation: { status: 'preparing', accountCount: null, paidCount: null, totalCoin: null },
      },
    },
  });

  it('shows the corrected result in the 결과 줄 with the 판정 정정 mark leading to the record', () => {
    const html = notice(corrected('YES', 'NO'));
    expect(byTestId(html, 'market-detail-result')?.text).toBe(copy.no);
    const mark = byTestId(html, 'market-detail-result-corrected');
    expect(mark?.text).toBe(copy.marketResultCorrected);
    expect(mark?.attributes.href).toBe('#judging-record');
    // The settled line states 144-5's fact, never the winning side's payout of either result.
    const detail = byTestId(html, 'market-status-notice-detail')?.text ?? '';
    expect(detail).toBe(copy.marketSettledCorrected.replace('{paid}', copy.yes));
    expect(detail).not.toContain('정답인 계약은 100 Coin씩');
  });

  it('keeps the original payment alongside the corrected result (#461)', () => {
    const market = corrected('YES', 'NO');
    const html = renderWithQueries(
      <StatusNotice
        market={market}
        viewer="member"
        reading={{
          marketId: market.id,
          accountId: 'a',
          status: 'settled',
          stale: false,
          view: 'recap',
          rows: [],
          recordRows: [{ payoutCoin: '100' }],
        }}
      />,
    );
    expect(byTestId(html, 'market-detail-result')?.text).toBe('NO');
    expect(byTestId(html, 'market-detail-payout')?.text).toBe('내 지급액 +100 Coin');
    expect(byTestId(html, 'market-status-notice-detail')?.text).toContain('원래 결과(YES)');
  });

  it('never claims a 50 Coin payout on a VOID→YES correction', () => {
    const html = notice(corrected('VOID', 'YES'));
    expect(byTestId(html, 'market-detail-result')?.text).toBe(copy.yes);
    const detail = byTestId(html, 'market-status-notice-detail')?.text ?? '';
    expect(detail).toContain(`원래 결과(${copy.marketResultVoid})로 지급했고`);
    expect(detail).not.toContain('50 Coin씩');
    expect(detail).not.toContain('100 Coin씩');
  });

  it('keeps today’s result and sentence, with no mark, while nothing is corrected', () => {
    const html = notice(settled);
    expect(byTestId(html, 'market-detail-result')?.text).toBe(copy.yes);
    expect(byTestId(html, 'market-detail-result-corrected')).toBeUndefined();
    expect(byTestId(html, 'market-status-notice-detail')?.text).toBe(copy.marketSettledPayout);
  });
});

/**
 * 관련 소식 (#82, ADR-0184 I-17) in the detail: the page reads the list on the server
 * (`prefetchMarketNews`), dehydrates it with the public state, and the section the detail places
 * in its `news` slot draws it in the first paint — the same HTML for every visitor.
 */
describe('관련 소식 in the detail (#82)', () => {
  it('draws the list the server read and dehydrated, in the slot the detail gives it', async () => {
    const item: MarketNewsItem = {
      id: 'a1b2c3d4-0000-4000-8000-000000000001',
      title: '가상 경제신문의 소식',
      sourceName: '예시 통신',
      sourceUrl: 'https://example.com/news/1',
      publishedAt: '2026-11-21T03:00:00.000Z',
    };
    const server = new QueryClient();
    await prefetchMarketNews(server, delayed.id, () => Promise.resolve([item]));
    const html = renderWithQueries(
      <HydrationBoundary state={dehydratePublic(server)}>
        <MarketNews marketId={delayed.id} />
      </HydrationBoundary>,
    );
    expect(byTestId(html, 'market-news-notice')?.text).toBe(copy.marketNewsNotice);
    expect(byTestId(html, `market-news-title-${item.id}`)?.attributes.href).toBe(item.sourceUrl);
    expect(byTestId(html, 'market-news-loading')).toBeUndefined();
  });
});

describe('market detail information tabs (#458)', () => {
  const row: Market = {
    ...delayed,
    status: 'open',
    judgementDelayed: false,
    description: '서울 관측소 기준',
    primarySource: { name: '기상청', url: 'https://example.com/weather' },
    ruleVersions: [
      {
        version: 1,
        createdAt: delayed.createdAt,
        changedItems: [],
        reason: null,
        content: delayed,
      },
    ],
  };
  const render = (overrides: Partial<Market> = {}) =>
    renderWithQueries(
      <MarketDetail
        marketId={row.id}
        marketSeedUpdatedAt={0}
        now={Date.parse(row.createdAt)}
        question={<h2>{row.title}</h2>}
        coreRules={<LiveCoreRules fallback={row} />}
        background={<LiveBackgroundSection fallback={row} />}
        rules={<LiveRulesSection fallback={row} />}
        themes={null}
        related={<div data-testid="suggestions" />}
      />,
      [[marketKey(row.id), { ...row, ...overrides }]],
    );

  it.each(['provisional', 'settled'] as const)(
    'leads the public %s summary with the result and no account data (#461)',
    (status) => {
      const html = render({ status, resolvedResult: 'YES' });
      expect(byTestId(html, 'market-detail-result')?.text).toBe('YES');
      expect(html.indexOf('market-detail-result')).toBeLessThan(
        html.indexOf('market-detail-volume'),
      );
      expect(byTestId(html, 'market-detail-payout')).toBeUndefined();
    },
  );

  it('renders the trading area first and mounts each section once on the server', () => {
    const html = render();
    const ids = [
      'market-summary',
      'market-core-rules',
      'probability-chart',
      'market-activity-book',
      'market-order-book',
      'market-activity-history',
      'market-fills',
      'market-detail-tabs',
      'market-detail-panel-rules',
      'market-background',
      'market-rules',
      'market-rule-versions',
      'market-news',
      'market-detail-panel-payout',
      'market-payout',
      'market-detail-panel-timeline',
      'market-timeline',
      'market-judging-record',
      'market-detail-panel-discussion',
      'market-discussion',
      'market-discussion-write',
      'market-discussion-loading',
      'suggestions',
    ];
    expect(testIdsStartingWith(html, '').filter((id) => ids.includes(id))).toEqual(ids);
    const rules = byTestId(html, 'market-detail-panel-rules')!.text;
    for (const fact of [
      '서울 관측소 기준',
      row.yesCondition,
      '기상청',
      copy.ruleVersionsTitle,
      copy.marketNewsHeading,
    ]) {
      expect(rules).toContain(fact);
    }
    expect(byTestId(html, 'market-judging-record')?.attributes.id).toBe('judging-record');
    expect(byTestId(html, 'market-detail-panel-timeline')?.text).toContain(
      copy.marketJudgingRecord,
    );
    const payout = byTestId(html, 'market-detail-panel-payout')!.text;
    expect(payout).toContain(copy.marketPayoutCriteria);
    expect(payout).toContain('원금 환불이 아니');
    expect(byTestId(html, 'market-payout-table')).toBeDefined();
    expect(byTestId(html, 'market-payout-void-example')?.text).toContain('20 Coin');
    expect(byTestId(html, 'market-detail-panel-discussion')?.text).toContain(copy.communityWrite);
    for (const personal of [
      'market-payout-examples',
      'market-payout-paid',
      'market-payout-guidance',
      'market-my-trades',
      'market-my-position',
      'market-my-open-orders',
      'market-discussion-list',
    ]) {
      expect(byTestId(html, personal), personal).toBeUndefined();
    }
  });

  it('switches between the book and the fills on a phone, both mounted, the book first', () => {
    const html = render();
    const control = byTestId(html, 'market-activity-switch');
    expect(control?.attributes).toMatchObject({
      role: 'radiogroup',
      'aria-label': copy.marketActivity,
    });
    expect(control?.text).toBe(copy.marketActivityBook + copy.marketActivityFills);
    const checked = html.match(/<input[^>]*type="radio"[^>]*checked=""[^>]*>/g) ?? [];
    expect(checked.some((radio) => radio.includes('value="book"'))).toBe(true);
    expect(checked.some((radio) => radio.includes('value="fills"'))).toBe(false);
    for (const pane of ['market-activity-book', 'market-activity-history'])
      expect(byTestId(html, pane), pane).toBeDefined();
  });

  it('exposes exactly four labelled tabs and only the default rules panel to assistive technology', () => {
    const html = render();
    const list = byTagName(html, 'div').find(({ attributes }) => attributes.role === 'tablist');
    expect(list?.attributes['aria-label']).toBe('시장 상세 정보');
    expect(testIdsStartingWith(html, 'market-detail-tab-')).toHaveLength(4);
    for (const [name, label] of [
      ['rules', '규칙·근거'],
      ['payout', '지급·정산'],
      ['timeline', '진행 일정'],
      ['discussion', '토론'],
    ]) {
      const active = name === 'rules';
      const id = `market-detail-tab-${name}`;
      const panelId = `market-detail-panel-${name}`;
      expect(byTestId(html, id)).toMatchObject({
        text: label,
        attributes: {
          id,
          role: 'tab',
          'aria-selected': String(active),
          'aria-controls': panelId,
          tabindex: active ? '0' : '-1',
        },
      });
      const panel = byTestId(html, panelId)!.attributes;
      expect(panel).toMatchObject({ id: panelId, role: 'tabpanel', 'aria-labelledby': id });
      expect('hidden' in panel).toBe(!active);
    }
  });
});
