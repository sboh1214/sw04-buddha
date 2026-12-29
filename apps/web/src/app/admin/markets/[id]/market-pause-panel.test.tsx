import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import * as instant from '@/hooks/use-instant-reached';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import {
  ApiError,
  type AdminMarket,
  type AdminMarketPause,
  type MarketRuleContent,
  type MarketSupplementLogEntry,
} from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { getQueryClient } from '@/lib/query-client';
import { PAUSE_REASON_HINT } from '@/lib/market-pause';
import { byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import {
  PauseDecisionFields,
  PauseFields,
  applyPausePublication,
  pausePublicationRefusal,
} from './market-pause-dialogs';
import { MarketPausePanel, PausePanelBody } from './market-pause-panel';

/** What the panel holds open: the first paint of a test has no press. */
const held = vi.hoisted(() => ({ action: null as 'pause' | null }));
vi.mock('@/hooks/use-operator', async (actual) => ({
  ...(await actual<object>()),
  useHeldForOperator: () => [held.action, () => {}],
}));
vi.mock('./market-pause-dialogs', async (actual) => ({
  ...(await actual<object>()),
  PauseDialog: ({ market }: { market: AdminMarket }) => (
    <div data-testid="market-pause-dialog">{market.status}</div>
  ),
}));

const PAUSER = { id: 'pauser', nickname: '멈춘이' };
const REQUESTER = { id: 'requester', nickname: '요청한이' };
const DECIDER = { id: 'decider', nickname: '정한이' };
const THIRD = 'third';
const PAUSE_ID = 'a1b2c3d4-0000-4000-8000-000000000001';
const OLD_PAUSE_ID = 'a1b2c3d4-0000-4000-8000-000000000002';
/** Before the close (11-29 15:00 UTC), and after it. */
const BEFORE_CLOSE = Date.parse('2026-11-10T00:00:00.000Z');
const AFTER_CLOSE = Date.parse('2026-11-30T00:00:00.000Z');

const V1: MarketRuleContent = {
  title: '첫눈이 올까?',
  description: '배경',
  backgroundLinks: [],
  yesExplanation: '',
  noExplanation: '',
  judgementAsOf: '',
  yesCondition: '관측되면 YES',
  noCondition: '아니면 NO',
  eventDeadline: '2026-11-29T14:59:00.000Z',
  primarySource: { name: '기상청', url: 'https://www.weather.go.kr' },
  fallbackSources: [],
  fallbackCondition: '',
  longDelayDays: 14,
  delayHandling: '무효',
  scheduledOpenAt: '2026-11-01T00:00:00.000Z',
  closeAt: '2026-11-29T15:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2026-12-01T01:00:00.000Z',
  judgementTimeZone: 'Asia/Seoul',
};

/** An OPEN market, never paused. */
const open: AdminMarket = {
  disputeWindowMinutes: null,
  representativeTheme: null,
  series: null,
  id: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  slug: 'first-snow',
  ...V1,
  category: { slug: 'weather', nameKo: '날씨' },
  imageUrl: null,
  status: 'open',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  lastPrice24hAgo: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  openAt: '2026-11-01T00:00:00.000Z',
  resolvedResult: null,
  resolvedAt: null,
  settledAt: null,
  createdAt: '2026-10-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  createdBy: 'creator',
  openInterest: { yes: 0, no: 0 },
  settlementSteps: [],
  statusEventId: '1',
  events: [],
  tags: ['날씨'],
  missingOpenItems: [],
  leadCloseGapMinutes: 60,
  priceProtectionTicks: 5,
  liquidity: { current: null, openedVersion: null, history: [] },
  assignedAdmin: null,
  openReadiness: { hold: null, knownResultHold: null, warnings: [] },
  review: {
    pending: null,
    contentVersion: { version: 1, changedItems: [], by: null, at: '2026-10-01T00:00:00.000Z' },
    createdBy: { id: 'creator', nickname: '만든이' },
    editors: [],
    sameCondition: [],
    log: [],
    validation: null,
  },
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
  supplement: { pending: null, log: [] },
  pause: { history: [] },
  // Not judged (#152): no judgement, none waiting, the dispute window decided.
  judgementVersion: null,
  disputeDeadline: null,
  disputeOpen: false,
  disputes: { holding: 0, items: [] },
  judgementDelay: null,
  judgementDelays: [],
  judgement: { current: null, history: [], pending: null, log: [], disputeWindowUndecided: false },
  judgementIncident: {
    registrable: false,
    confirmable: false,
    pending: null,
    confirmed: null,
    log: [],
    compensation: null,
  },
};

/** The pause lasting now: an early result, with its publication instant. */
const lasting: AdminMarketPause = {
  id: PAUSE_ID,
  reason: 'early_result',
  note: '결과가 먼저 보도되었습니다.',
  resultPublishedAt: '2026-11-05T02:40:00.000Z',
  pausedAt: '2026-11-05T03:00:00.000Z',
  pausedBy: PAUSER,
  notices: [],
  reviewResult: null,
  endKind: null,
  endedAt: null,
  endedBy: null,
  endReason: null,
};

/** An earlier pause, resumed by an admin. */
const earlier: AdminMarketPause = {
  id: OLD_PAUSE_ID,
  reason: 'ledger_failure',
  note: '원장 장애',
  resultPublishedAt: null,
  pausedAt: '2026-11-03T01:00:00.000Z',
  pausedBy: PAUSER,
  notices: [],
  reviewResult: null,
  endKind: 'resumed',
  endedAt: '2026-11-04T00:00:00.000Z',
  endedBy: DECIDER,
  endReason: '복구했습니다.',
};

const paused: AdminMarket = {
  ...open,
  status: 'paused',
  pause: { history: [lasting, earlier] },
};

const draw = (market: AdminMarket, operatorId: string | undefined, readAt = BEFORE_CLOSE) =>
  renderWithQueries(
    <PausePanelBody market={market} readAt={readAt} operatorId={operatorId} onOpen={() => {}} />,
  );

const isOff = (html: string, testId: string) => {
  const element = byTestId(html, testId);
  expect(element, testId).toBeDefined();
  return Object.hasOwn(element?.attributes ?? {}, 'disabled');
};

describe('publication from a cached market detail', () => {
  const key = adminMarketKey(paused.id);
  const published = (revision: number): AdminMarket => ({
    ...paused,
    statusEventId: '9',
    pause: {
      history: [
        {
          ...lasting,
          notices: [
            {
              revision,
              note: `안내 ${revision}`,
              confirmedAt: '2026-11-06T03:00:00.000Z',
              nextNoticeAt: '2026-11-07T03:00:00.000Z',
            },
          ],
        },
      ],
    },
  });

  it.each([
    { source: 'operator', read: ME_QUERY_KEY, status: 401, message: copy.errUnauthenticated },
    { source: 'market', read: key, status: 403, message: copy.adminOnly },
  ])(
    'blocks publication after a failed $source read until that read succeeds',
    async ({ read, status, message }) => {
      const client = getQueryClient();
      try {
        client.setQueryData(ME_QUERY_KEY, { id: THIRD });
        client.setQueryData(key, paused);
        const data = client.getQueryData(read);
        const failed = (error: Error) =>
          client.fetchQuery({
            queryKey: read,
            queryFn: () => Promise.reject(error),
            retry: false,
            staleTime: 0,
          });
        expect(pausePublicationRefusal(client, paused.id)).toBeNull();
        await expect(failed(new ApiError(status, undefined))).rejects.toMatchObject({ status });
        expect(client.getQueryData(read)).toBe(data);
        expect(pausePublicationRefusal(client, paused.id)).toBe(message);
        await expect(failed(new Error('offline'))).rejects.toThrow('offline');
        client.setQueryData(read, data);
        expect(pausePublicationRefusal(client, paused.id)).toBe(message);
        await client.fetchQuery({
          queryKey: read,
          queryFn: () => Promise.resolve(data),
          staleTime: 0,
        });
        expect(pausePublicationRefusal(client, paused.id)).toBeNull();
      } finally {
        client.clear();
      }
    },
  );

  it('refreshes just this admin detail when an unseen deadline arrives and skips a deadline covered by the read', () => {
    const timer = vi.spyOn(instant, 'useInstantReached');
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const market = published(1);
    const next = market.pause.history[0]!.notices[0]!.nextNoticeAt;
    const due = Date.parse(next);
    try {
      draw(market, THIRD, due - 1);
      expect(invalidate).not.toHaveBeenCalled();
      const onReached = timer.mock.calls.find(([at]) => at === next)?.[2];
      onReached?.();
      expect(invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: key, exact: true });
      timer.mockClear();
      const html = draw(market, THIRD, due);
      expect(byTestId(html, 'market-pause-notice-overdue')?.text).toBe('갱신 대기');
      expect(timer.mock.calls.some(([at]) => at === next)).toBe(false);
    } finally {
      timer.mockRestore();
      invalidate.mockRestore();
    }
  });

  const notice = published(2);
  const tradedAfter = { ...notice, tradeCount: 3 };
  const laterNotice = published(3);
  const resumed = { ...open, statusEventId: '10' };
  it.each([
    {
      change: 'unrelated trade count',
      held: { ...open, tradeCount: 2 },
      response: published(1),
      expected: published(1),
    },
    {
      change: 'refresh of the same pause',
      held: { ...paused, statusEventId: '9', tradeCount: 2 },
      response: notice,
      expected: notice,
    },
    { change: 'previous notice', held: published(1), response: notice, expected: notice },
    {
      change: 'same notice with a newer trade count',
      held: tradedAfter,
      response: notice,
      expected: tradedAfter,
    },
    { change: 'newer notice', held: laterNotice, response: notice, expected: laterNotice },
    { change: 'resumption', held: resumed, response: notice, expected: resumed },
  ])(
    'keeps the latest published state after a concurrent $change and failed refetch',
    async ({ held, response, expected }) => {
      const client = getQueryClient();
      client.setQueryData(key, held);
      const observer = new QueryObserver(client, {
        queryKey: key,
        queryFn: () => Promise.reject(new Error('offline')),
        retry: false,
        refetchOnMount: false,
      });
      const stop = observer.subscribe(() => undefined);
      try {
        await applyPausePublication(client, response);
        expect(observer.getCurrentResult().isRefetchError).toBe(true);
        expect(client.getQueryData(key)).toEqual(expected);
      } finally {
        stop();
        client.clear();
      }
    },
  );
});

/**
 * 거래 일시 중단 as drawn (#114, ADR-0102; ADR-0093 decision 1 #173 items 1–4, the owner's answers
 * Q1·Q2), per state and per admin on screen. What each write may send and what a refusal says are
 * lib/market-pause.ts' (market-pause.test.ts), which the API refuses again; the e2e (pause.spec.ts)
 * drives the dialogs.
 */
describe('PausePanelBody', () => {
  it('links every paused market and a ledger-held close to reconciliation without claiming the hold is already cleared', () => {
    for (const reason of ['ledger_failure', 'basis_change', 'early_result'] as const) {
      const market: AdminMarket = {
        ...paused,
        pause: { history: [{ ...lasting, reason }] },
      };
      const html = draw(market, THIRD);
      expect(byTestId(html, 'market-pause-reconciliation')?.text).toContain(
        copy.reconciliationPauseGuide,
      );
      expect(byTestId(html, 'market-pause-reconciliation-link')?.attributes.href).toBe(
        '/admin/audit-failures',
      );
    }
    const closed: AdminMarket = {
      ...paused,
      status: 'cancelled',
      pause: {
        history: [{ ...earlier, endKind: 'closed_at_close', endedBy: null, endReason: null }],
      },
    };
    expect(byTestId(draw(closed, THIRD), 'market-pause-reconciliation')?.text).toContain(
      copy.reconciliationIntro,
    );
    expect(byTestId(draw(open, THIRD), 'market-pause-reconciliation')).toBeUndefined();
  });
  it('offers 거래 일시 중단 on an open market before its close, once the admin is known', () => {
    const html = draw(open, THIRD);
    expect(byTestId(html, 'market-pause')?.attributes['data-status']).toBe('open');
    expect(byTestId(html, 'market-pause-start')?.text).toBe(copy.adminMarketPause);
    expect(isOff(html, 'market-pause-start')).toBe(false);
    expect(isOff(draw(open, undefined), 'market-pause-start')).toBe(true);
    expect(byTestId(html, 'market-pause-current')).toBeUndefined();
    expect(byTestId(html, 'market-pause-decide')).toBeUndefined();
    expect(byTestId(html, 'market-pause-history-empty')?.text).toBe(
      copy.adminMarketPauseHistoryEmpty,
    );
    // Past its close (the worker about to close it), none, and why.
    const late = draw(open, THIRD, AFTER_CLOSE);
    expect(byTestId(late, 'market-pause-start')).toBeUndefined();
    expect(byTestId(late, 'market-pause-unavailable')?.attributes['data-reason']).toBe('closed');
  });

  it('offers the pause a 의미 변경 반려 suggests in the button’s place (#172 item 15)', () => {
    const rejected: MarketSupplementLogEntry = {
      requestId: 's1',
      requestedBy: REQUESTER,
      requestedAt: '2026-11-06T00:00:00.000Z',
      baseVersion: 1,
      items: ['yesCondition'],
      changes: { yesCondition: '새 조건' },
      reason: '조건을 고칩니다.',
      settlementImpact: '없음',
      status: 'rejected',
      decidedBy: DECIDER,
      decidedAt: '2026-11-06T01:00:00.000Z',
      decisionReason: '조건의 뜻이 바뀝니다.',
      rejectReason: 'meaning_change',
      retractedAt: null,
      version: null,
    };
    const market = { ...open, supplement: { pending: null, log: [rejected] } };
    const html = draw(market, THIRD);
    expect(byTestId(html, 'market-pause-offer')?.text).toContain(copy.adminMarketPauseOffer);
    expect(isOff(html, 'market-pause-offer-pause')).toBe(false);
    expect(isOff(draw(market, undefined), 'market-pause-offer-pause')).toBe(true);
    expect(byTestId(html, 'market-pause-start')).toBeUndefined();
  });

  it('marks a system pause without a notice', () => {
    const system: AdminMarket = {
      ...paused,
      pause: { history: [{ ...lasting, pausedBy: null, reason: 'ledger_failure' }] },
    };
    const html = draw(system, THIRD);
    expect(byTestId(html, 'market-pause-notice-missing')?.text).toBe('다음 안내 시각 필요');
    expect(byTestId(html, 'market-pause-notice-next')).toBeUndefined();
    expect(byTestId(html, 'market-pause-current-by')?.text).toBe(copy.eventSystem);
    expect(isOff(html, 'market-pause-notice-open')).toBe(false);
    expect(isOff(html, 'market-pause-decide')).toBe(false);
    expect(isOff(draw(system, THIRD, AFTER_CLOSE), 'market-pause-notice-open')).toBe(false);
    expect(isOff(draw(system, undefined), 'market-pause-notice-open')).toBe(true);
  });

  it('shows the latest public sentence and times, keeping all notices in order after resumption', () => {
    const first = {
      revision: 1,
      note: '첫 안내',
      confirmedAt: '2026-11-05T03:00:00.000Z',
      nextNoticeAt: '2026-11-05T04:00:00.000Z',
    };
    const last = {
      revision: 2,
      note: '새 소식을 확인하고 있습니다.',
      confirmedAt: '2026-11-05T04:00:00.000Z',
      nextNoticeAt: '2026-11-10T00:00:00.000Z',
    };
    const latest = { ...lasting, notices: [last, first] };
    const market = { ...paused, pause: { history: [latest] } };
    const html = draw(market, THIRD);
    expect(byTestId(html, 'market-pause-notice-confirmed-at')?.text).toBe(
      formatKst(last.confirmedAt),
    );
    expect(byTestId(html, 'market-pause-notice-next')?.text).toBe(formatKst(last.nextNoticeAt));
    expect(byTestId(html, 'market-pause-notice-note')?.text).toBe(last.note);
    expect(byTestId(html, 'market-pause-notice-overdue')?.text).toBe('갱신 대기');
    expect(byTestId(html, 'market-pause-notice-missing')).toBeUndefined();
    expect(
      byTestId(draw(market, THIRD, BEFORE_CLOSE - 1), 'market-pause-notice-overdue'),
    ).toBeUndefined();
    const resumed = draw(
      { ...open, pause: { history: [{ ...earlier, notices: latest.notices }] } },
      THIRD,
    );
    expect(byTestId(resumed, 'market-pause-notice-open')).toBeUndefined();
    expect(byTestId(resumed, 'market-pause-history-0-notice-1-note')?.text).toBe(first.note);
    expect(byTestId(resumed, 'market-pause-history-0-notice-2-note')?.text).toBe(last.note);
    expect(resumed.indexOf('market-pause-history-0-notice-2')).toBeLessThan(
      resumed.indexOf('market-pause-history-0-notice-1'),
    );
  });

  it('shows the current pause whole and offers 재개·조기 마감 on a paused market', () => {
    const html = draw(paused, THIRD);
    expect(byTestId(html, 'market-pause')?.attributes['data-status']).toBe('paused');
    expect(byTestId(html, 'market-pause-start')).toBeUndefined();
    expect(byTestId(html, 'market-pause-current-reason')?.text).toBe('사건 선공개(조기 결과)');
    expect(byTestId(html, 'market-pause-current-note')?.text).toBe(lasting.note);
    expect(byTestId(html, 'market-pause-current-by')?.text).toBe('멈춘이');
    expect(byTestId(html, 'market-pause-current-at')?.text).toBe(formatKst(lasting.pausedAt));
    expect(byTestId(html, 'market-pause-current-published-at')?.text).toBe(
      formatKst('2026-11-05T02:40:00.000Z'),
    );
    expect(byTestId(html, 'market-pause-decide')?.text).toBe(copy.adminMarketPauseDecide);
    expect(isOff(html, 'market-pause-decide')).toBe(false);
    expect(isOff(draw(paused, undefined), 'market-pause-decide')).toBe(true);
    // The admin who paused decides like any other.
    expect(isOff(draw(paused, PAUSER.id), 'market-pause-decide')).toBe(false);
    // Not an early result: no publication instant.
    const ledger = draw({ ...paused, pause: { history: [earlier] } }, THIRD);
    expect(byTestId(ledger, 'market-pause-current')).toBeUndefined();
    const other = draw(
      {
        ...paused,
        pause: {
          history: [{ ...lasting, reason: 'ledger_failure', resultPublishedAt: null }],
        },
      },
      THIRD,
    );
    expect(byTestId(other, 'market-pause-current-published-at')).toBeUndefined();
    // Past its close: no button, and why — the worker closes it on schedule (#173 item 3).
    const late = draw(paused, THIRD, AFTER_CLOSE);
    expect(byTestId(late, 'market-pause-decide')).toBeUndefined();
    expect(byTestId(late, 'market-pause-decide-unavailable')?.attributes['data-reason']).toBe(
      'closed',
    );
    expect(byTestId(late, 'market-pause-decide-unavailable')?.text).toBe(
      copy.adminMarketPauseDecideUnavailableClosed,
    );
  });

  it('keeps the history of a market closed at its close, with nothing left to decide', () => {
    const closed: AdminMarket = {
      ...paused,
      status: 'closed',
      pause: {
        history: [
          { ...lasting, endKind: 'closed_at_close', endedAt: '2026-11-29T15:00:00.000Z' },
          earlier,
        ],
      },
    };
    const html = draw(closed, THIRD);
    expect(byTestId(html, 'market-pause-current')).toBeUndefined();
    expect(byTestId(html, 'market-pause-start')).toBeUndefined();
    expect(byTestId(html, 'market-pause-decide')).toBeUndefined();
    expect(byTestId(html, 'market-pause-decide-unavailable')).toBeUndefined();
    expect(byTestId(html, 'market-pause-history-0')?.attributes['data-end']).toBe(
      'closed_at_close',
    );
    expect(byTestId(html, 'market-pause-history-0-end')?.text).toBe('예정 마감');
  });

  it('lists every pause newest first with how it ended, who ended it and why', () => {
    const html = draw(paused, THIRD);
    expect(
      testIdsStartingWith(html, 'market-pause-history-').filter((id) => /-history-\d+$/.test(id)),
    ).toEqual(['market-pause-history-0', 'market-pause-history-1']);
    expect(byTestId(html, 'market-pause-history-0')?.attributes['data-end']).toBe('ongoing');
    expect(byTestId(html, 'market-pause-history-0-end')?.text).toBe(copy.pauseOngoing);
    expect(byTestId(html, 'market-pause-history-1-end')?.text).toBe('재개');
    expect(byTestId(html, 'market-pause-history-1-rows')?.text).toContain('정한이');
    expect(byTestId(html, 'market-pause-history-1-rows')?.text).toContain('복구했습니다.');
    // No account id is printed (ADR-0101 9-11's way): nicknames only.
    for (const id of [PAUSER.id, DECIDER.id]) {
      expect(byTestId(html, 'market-pause-history')?.text).not.toContain(id);
    }
  });

  it('draws the headings focus comes back to out of the tab order (WCAG 2.4.3)', () => {
    const targets = {
      title: createRef<HTMLParagraphElement>(),
      current: createRef<HTMLParagraphElement>(),
    };
    const html = renderWithQueries(
      <PausePanelBody
        market={paused}
        readAt={BEFORE_CLOSE}
        operatorId={THIRD}
        onOpen={() => {}}
        targets={targets}
      />,
    );
    for (const id of ['market-pause-title', 'market-pause-current-title']) {
      expect(byTestId(html, id)?.attributes.tabindex, id).toBe('-1');
    }
  });
});

describe('MarketPausePanel', () => {
  it('draws nothing before the open, and a closed market’s history after it', () => {
    for (const status of ['draft', 'review', 'scheduled', 'closed', 'resolved'] as const) {
      expect(
        renderWithQueries(<MarketPausePanel market={{ ...open, status }} readAt={BEFORE_CLOSE} />),
        status,
      ).toBe('');
    }
    const closed = renderWithQueries(
      <MarketPausePanel
        market={{ ...paused, status: 'closed', pause: { history: [earlier] } }}
        readAt={BEFORE_CLOSE}
      />,
    );
    expect(byTestId(closed, 'market-pause-history-0')).toBeDefined();
  });

  // The dialog itself says the market is not OPEN any more.
  it('keeps the dialog open when a market never paused closes under it', () => {
    held.action = 'pause';
    try {
      for (const status of ['open', 'closed'] as const) {
        const html = renderWithQueries(
          <MarketPausePanel market={{ ...open, status }} readAt={BEFORE_CLOSE} />,
        );
        expect(byTestId(html, 'market-pause-dialog')?.text, status).toBe(status);
        expect(byTestId(html, 'market-pause') !== undefined, status).toBe(status === 'open');
      }
    } finally {
      held.action = null;
    }
  });
});

describe('PauseFields', () => {
  const fields = (value: string) =>
    renderWithQueries(
      <PauseFields
        value={value}
        onValue={() => {}}
        reasonError={null}
        note=""
        onNote={() => {}}
        noteError={null}
        publicNoticeConfirmed={false}
        onPublicNoteConfirmed={() => {}}
        publicNoteError={null}
        nextNoticeLocal=""
        onNextNoticeLocal={() => {}}
        nextNoticeError={null}
        publishedLocal=""
        onPublishedLocal={() => {}}
        publishedAtError={null}
        disabled={false}
      />,
    );

  it('lists the three reasons with their lines, the note, and the instant for an early result alone', () => {
    const html = fields('');
    for (const reason of ['early_result', 'ledger_failure', 'basis_change'] as const) {
      expect(byTestId(html, `market-pause-reason-${reason}`)?.text).toContain(
        PAUSE_REASON_HINT[reason],
      );
    }
    expect(byTestId(html, 'market-pause-note')).toBeDefined();
    expect(html).toContain(copy.adminMarketPauseNoteHint);
    expect(html).toContain(copy.adminMarketPauseNoticeNextHint);
    expect(byTestId(html, 'market-pause-next-notice-at')?.attributes).toMatchObject({
      type: 'datetime-local',
      required: '',
      value: '',
    });
    expect(byTestId(html, 'market-pause-public-note-confirmed')?.text).toContain(
      copy.adminMarketPausePublicNoteConfirm,
    );
    expect(byTestId(html, 'market-pause-public-note-confirmed')?.attributes['data-state']).toBe(
      'unchecked',
    );
    expect(byTestId(html, 'market-pause-published-at')).toBeUndefined();
    expect(byTestId(fields('ledger_failure'), 'market-pause-published-at')).toBeUndefined();
    const early = fields('early_result');
    expect(byTestId(early, 'market-pause-published-at')?.attributes.type).toBe('datetime-local');
    expect(early).toContain(copy.adminMarketPauseResultPublishedAtHint);
  });
});

describe('PauseDecisionFields', () => {
  const fields = (
    pauseReason: 'early_result' | 'basis_change' | 'ledger_failure',
    resumeOff: 'early_result' | 'not_judgeable' | null = null,
  ) =>
    renderWithQueries(
      <PauseDecisionFields
        pauseReason={pauseReason}
        path=""
        onPath={() => {}}
        pathError={null}
        review={resumeOff === 'not_judgeable' ? 'not_judgeable' : ''}
        onReview={() => {}}
        resumeOff={resumeOff}
        reason=""
        onReason={() => {}}
        reasonError={null}
        disabled={false}
      />,
    );

  it('asks the review result of a 실질 기준 변경 pause alone (Q1)', () => {
    const basis = fields('basis_change');
    expect(byTestId(basis, 'market-pause-decide-review-judgeable')).toBeDefined();
    expect(byTestId(basis, 'market-pause-decide-review-not_judgeable')).toBeDefined();
    expect(byTestId(basis, 'market-pause-decide-pause-reason')?.text).toContain('실질 기준 변경');
    const early = fields('early_result');
    expect(byTestId(early, 'market-pause-decide-review-judgeable')).toBeUndefined();
    expect(byTestId(early, 'market-pause-decide-path-resume')).toBeDefined();
    expect(byTestId(early, 'market-pause-decide-path-early_close')).toBeDefined();
    expect(byTestId(early, 'market-pause-decide-reason')).toBeDefined();
  });

  it('turns 재개 off under 판정 불가 and says the judgement applies the VOID rule (#173 item 4)', () => {
    const html = fields('basis_change', 'not_judgeable');
    expect(byTestId(html, 'market-pause-decide-path-resume')?.attributes).toHaveProperty(
      'data-disabled',
    );
    expect(byTestId(html, 'market-pause-decide-path-early_close')?.attributes).not.toHaveProperty(
      'data-disabled',
    );
    expect(byTestId(html, 'market-pause-decide-early-close-only')?.text).toBe(
      copy.pauseReviewNotJudgeableHint,
    );
    expect(byTestId(html, 'market-pause-decide-early-close-only')?.attributes['data-reason']).toBe(
      'not_judgeable',
    );
    expect(
      byTestId(fields('basis_change'), 'market-pause-decide-early-close-only'),
    ).toBeUndefined();
    // Each choice is a radio of its group.
    expect(
      byTagName(html, 'input').filter((input) => input.attributes.type === 'radio').length,
    ).toBe(4);
  });

  it('turns 재개 off for an early result and says why in one sentence (ADR-0223)', () => {
    const html = fields('early_result', 'early_result');
    expect(byTestId(html, 'market-pause-decide-path-resume')?.attributes).toHaveProperty(
      'data-disabled',
    );
    expect(byTestId(html, 'market-pause-decide-path-early_close')?.attributes).not.toHaveProperty(
      'data-disabled',
    );
    const line = byTestId(html, 'market-pause-decide-early-close-only');
    expect(line?.text).toBe(copy.pauseEarlyResultEarlyCloseOnly);
    expect(line?.attributes['data-reason']).toBe('early_result');
    expect(html).not.toContain(copy.pauseReviewNotJudgeableHint);
    // No review result is asked of it: two radios, the paths.
    expect(
      byTagName(html, 'input').filter((input) => input.attributes.type === 'radio').length,
    ).toBe(2);
    // A ledger failure's 재개 stays a choice, with no line.
    const ledger = fields('ledger_failure');
    expect(byTestId(ledger, 'market-pause-decide-path-resume')?.attributes).not.toHaveProperty(
      'data-disabled',
    );
    expect(byTestId(ledger, 'market-pause-decide-early-close-only')).toBeUndefined();
  });
});
