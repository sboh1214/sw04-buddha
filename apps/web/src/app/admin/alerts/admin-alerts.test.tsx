import { SERIES_DRAFT_FAILURES } from '@buddha/shared';
import { InfiniteQueryObserver, QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_ALERTS_KEY, adminAlertsOptions } from '@/hooks/use-admin-alerts';
import { api, type AdminAlert } from '@/lib/api';
import { byTestId, renderWithQueries } from '@/test/render';
import { SERIES_DRAFT_FAILURE_TEXT } from '../series/series-copy';
import { AdminAlerts } from './admin-alerts';
import AdminAlertsPage from './page';

const marketId = 'd0733888-f322-45a3-9ca0-4d8f0e16a58d';
const watch: AdminAlert = {
  id: '00000000-0000-4000-8000-000000000001',
  type: 'reconciliation_watch',
  eventKey: 'market:test:audit:37',
  urgency: 'urgent',
  createdAt: '2026-12-16T00:00:00.000Z',
  params: {
    marketId: marketId.toUpperCase(),
    resultId: '37',
    cause: 'asset_mismatch',
    automaticPause: true,
  },
  deliveries: [],
};

function render(alert: AdminAlert) {
  return renderWithQueries(<AdminAlerts />, [
    [ADMIN_ALERTS_KEY, { pages: [{ items: [alert], nextCursor: null }], pageParams: [undefined] }],
  ]);
}

describe('reconciliation watch (#423)', () => {
  it.each([
    ['asset_mismatch', '자산·담보 불일치'],
    ['post_close_fill', '거래 마감 후 체결'],
    ['duplicate_payout', '중복 지급'],
    ['duplicate_active_strategy', '마켓메이커 전략 중복 실행'],
  ])('names %s, its result and only the affected market', (cause, label) => {
    const html = render({
      ...watch,
      params: { ...watch.params, cause, privateNote: 'hidden-source' },
    });
    expect(byTestId(html, 'admin-alert-type')?.text).toBe(label);
    expect(byTestId(html, 'admin-alert-urgency')?.text).toBe('긴급');
    const body = byTestId(html, 'admin-alert-reconciliation')?.text;
    expect(body).toContain(copy.adminAlertsAutomaticPause);
    expect(body).toContain('대사 결과 번호 37');
    expect(byTestId(html, 'admin-alert-reconciliation-market')?.attributes.href).toBe(
      '/admin/markets/' + marketId,
    );
    expect(byTestId(html, 'admin-alert-no-deliveries')?.text).toBe(copy.adminAlertsNoDeliveries);
    expect(html).not.toContain('hidden-source');
  });

  it('distinguishes no new pause from the current market state and retains delivery results', () => {
    const html = render({
      ...watch,
      params: { ...watch.params, automaticPause: false },
      deliveries: [
        {
          recipient: { id: 'admin', nickname: '관리자' },
          channel: 'sms',
          status: 'not_sent',
          reason: 'channel_off',
          attempts: 0,
          finishedAt: watch.createdAt,
        },
      ],
    });
    expect(html).toContain(copy.adminAlertsNoNewPause);
    expect(html).not.toContain(copy.adminAlertsAutomaticPause);
    expect(byTestId(html, 'admin-alert-status')?.text).toBe('보내지 않음 · 발송 꺼짐');
    expect(byTestId(html, 'admin-alert-channel')?.text).toBe('SMS');
  });

  it('does not trust malformed fields, other alert types or arbitrary URLs', () => {
    for (const id of ['../issues', 'https://example.org', null, 3]) {
      const html = render({
        ...watch,
        params: { marketId: id, cause: 'toString', automaticPause: 'false', resultId: 'invalid' },
      });
      expect(byTestId(html, 'admin-alert-type')?.text).toBe(copy.adminAlertsReconciliation);
      expect(byTestId(html, 'admin-alert-reconciliation-market')).toBeUndefined();
      expect(html).not.toContain(copy.adminAlertsAutomaticPause);
      expect(html).not.toContain(copy.adminAlertsNoNewPause);
      expect(html).not.toContain('invalid');
    }
    const other = render({ ...watch, type: 'unrelated' });
    expect(byTestId(other, 'admin-alert-reconciliation')).toBeUndefined();
    expect(byTestId(other, 'admin-alert-params')?.text).toContain('resultId: 37');
  });
});

describe('operations alerts (#450)', () => {
  function inbox(type: string, params: AdminAlert['params']) {
    const html = render({
      ...watch,
      type,
      params: { ...params, privateNote: 'private-note' },
      deliveries: [
        {
          recipient: { id: 'admin', nickname: '관리자' },
          channel: 'email',
          status: 'not_sent',
          reason: 'channel_off',
          attempts: 0,
          finishedAt: watch.createdAt,
        },
      ],
    });
    expect(html).not.toContain('private-note');
    expect(byTestId(html, 'admin-alert-draft-review')).toBeUndefined();
    expect(byTestId(html, 'admin-alert-status')?.text).toBe('보내지 않음 · 발송 꺼짐');
    return {
      title: byTestId(html, 'admin-alert-type')?.text,
      details: byTestId(html, 'admin-alert-params')?.text,
      href: byTestId(html, 'admin-alert-operation-link')?.attributes.href,
    };
  }

  it.each([
    ['draft', '질문 초안 생성', '/admin/issues'],
    ['classification', '이슈 분류', '/admin/issues'],
    ['validation', 'Claude 검토', '/admin/markets/reviews'],
    ['weekly', '시리즈 제안 생성', '/admin/series/plans'],
  ])('identifies the %s task and links to its admin area', (kind, task, href) => {
    const failed = inbox('generation_failed', { kind, urgent: true, reason: 'provider_error' });
    expect(failed.title).toBe('Claude 요청 실패');
    expect(failed.details).toContain('긴급 · ' + task);
    expect(failed.details).toContain(copy.adminAlertsProviderError);
    expect(failed.href).toBe(href);

    const refused = inbox('generation_refused', { kind, urgent: false, reason: 'refusal' });
    expect(refused.title).toBe('Claude 응답 거절');
    expect(refused.details).toBe(task);
    expect(refused.href).toBe(href);
  });

  it('links a draft alert to the exact issue only for a valid issue ID', () => {
    const issueId = '2b46aa85-aead-4ed3-84c1-757350d25e6d';
    for (const type of ['generation_failed', 'generation_refused'] as const) {
      expect(inbox(type, { kind: 'draft', issueId }).href).toBe('/admin/issues/' + issueId);
      expect(inbox(type, { kind: 'draft', issueId: '../other' }).href).toBe('/admin/issues');
      expect(inbox(type, { kind: 'classification', issueId }).href).toBe('/admin/issues');
    }
  });

  it('does not infer refusal from a malformed provider response or accept raw errors', () => {
    expect(
      inbox('generation_failed', { kind: 'draft', urgent: true, reason: 'draft_rejected' }).details,
    ).toContain(copy.adminAlertsDraftRejected);
    expect(
      inbox('generation_failed', {
        kind: 'draft',
        urgent: false,
        reason: 'invalid_response',
      }).details,
    ).toContain(copy.adminAlertsInvalidResponse);
    const cut = inbox('generation_failed', { kind: 'weekly', urgent: false, reason: 'max_tokens' });
    expect(cut.details).toContain(copy.adminAlertsMaxTokens);
    expect(cut.details).not.toContain(copy.adminAlertsInvalidResponse);
    expect(
      inbox('generation_failed', {
        kind: 'toString',
        urgent: 'true',
        reason: 'private-note',
        marketId,
      }),
    ).toEqual({ title: 'Claude 요청 실패', details: undefined, href: undefined });
  });

  it.each([
    ['auth', copy.adminAlertsClaudeAuth],
    ['billing', copy.adminAlertsClaudeBilling],
    ['request', copy.adminAlertsClaudeRequest],
    ['rate_limited', copy.adminAlertsClaudeNoAnswer],
    ['server', copy.adminAlertsClaudeNoAnswer],
    ['timeout', copy.adminAlertsClaudeNoAnswer],
    ['network', copy.adminAlertsClaudeNoAnswer],
  ])('says why Claude calls stopped (%s) and how they start again', (cause, message) => {
    const alert = inbox('claude_unavailable', { cause, fake: false });
    expect(alert.title).toBe('Claude 호출 중단');
    expect(alert.details).toContain(message);
    expect(alert.details).toContain(copy.adminAlertsClaudeResume);
    expect(alert.details).not.toContain('모의 실행');
    expect(alert.href).toBe('/admin/markets/reviews');
    expect(inbox('claude_unavailable', { cause, fake: true }).details).toContain('모의 실행');
  });

  it('says why a series round has no draft and links to its series', () => {
    const seriesId = '2b46aa85-aead-4ed3-84c1-757350d25e6d';
    for (const reason of SERIES_DRAFT_FAILURES) {
      const alert = inbox('generation_failed', { kind: 'series', reason, seriesId });
      expect(alert.title).toBe('시리즈 초안 생성 실패');
      expect(alert.details).toBe(SERIES_DRAFT_FAILURE_TEXT[reason]);
      expect(alert.href).toBe('/admin/series/' + seriesId);
    }
    expect(
      inbox('generation_failed', { kind: 'series', reason: 'private-note', seriesId: '../other' }),
    ).toEqual({ title: '시리즈 초안 생성 실패', details: undefined, href: '/admin/series' });
  });

  it('distinguishes a declined reservation from an actual daily or monthly cap hit', () => {
    const daily = inbox('claude_budget_limit', {
      period: 'daily',
      periodStart: '2026-12-16',
      limitUsd: 4.01,
      reason: 'insufficient_headroom',
      fake: true,
    });
    expect(daily.title).toBe('Claude 비용 상한');
    expect(daily.href).toBe('/admin/settings');
    expect(daily.details).toContain('모의 실행');
    expect(daily.details).toContain('하루 비용 상한 · 4.01 USD · 2026-12-16 KST');
    expect(daily.details).toContain(copy.adminAlertsClaudeHeadroom);
    expect(daily.details).not.toContain(copy.adminAlertsClaudeReached);
    const monthly = inbox('claude_budget_limit', {
      period: 'monthly',
      periodStart: '2026-12',
      limitUsd: 1000,
      reason: 'reached',
      fake: false,
    });
    expect(monthly.details).not.toContain('모의 실행');
    expect(monthly.details).toContain('월 비용 상한 · 1,000.00 USD · 2026-12 KST');
    expect(monthly.details).toContain(copy.adminAlertsClaudeReached);
  });

  it.each([
    ['market_maker_fault', 'execution_failed', copy.marketMakerFaultExecution],
    ['market_maker_fault', 'retry_exhausted', copy.marketMakerFaultRetry],
    ['market_maker_protection', 'directional_flow', copy.adminAlertsDirectionalFlow],
    ['market_maker_protection', 'cumulative_risk', copy.adminAlertsCumulativeRisk],
    ['market_maker_protection', 'trial_timeout', copy.adminAlertsTrialTimeout],
  ])('links %s for %s to the affected market', (type, reason, message) => {
    const fault = type === 'market_maker_fault';
    const alert = inbox(type, {
      reason,
      marketId: marketId.toUpperCase(),
      eventId: '19',
      runId: watch.id,
    });
    expect(alert.title).toBe(fault ? '봇 실행 장애' : '봇 보호 상태 진입');
    expect(alert.details).toContain(message);
    expect(alert.details).toContain(fault ? '실행 ID ' + watch.id : '보호 기록 번호 19');
    expect(alert.href).toBe('/admin/markets/' + marketId);
    expect(
      inbox(type, {
        marketId: '../issues',
        reason: 'private-note',
        runId: 'private-note',
        eventId: 'private-note',
      }),
    ).toEqual({
      title: alert.title,
      details: undefined,
      href: undefined,
    });
  });

  it('retains exact loss totals, zeroes, and the partial-sum warning', () => {
    const loss = inbox('market_maker_loss_budget', {
      budgetCoin: '500000',
      realizedCoin: '0',
      reservedCoin: '9007199254740993',
      partial: true,
    });
    expect(loss.title).toBe('봇 누적 손실 예산 도달');
    expect(loss.details).toContain('중단 당시 예산 500,000 Coin');
    expect(loss.details).toContain('종료 시장 실현 손실 0 Coin');
    expect(loss.details).toContain('진행 시장 예약 위험 9,007,199,254,740,993 Coin');
    expect(loss.details).toContain(copy.makerConsoleLimitPartial);
    expect(loss.href).toBe('/admin/market-makers');
    expect(
      inbox('market_maker_loss_budget', {
        budgetCoin: '0xFF',
        realizedCoin: 'NaN',
        partial: 'true',
      }).details,
    ).toBeUndefined();
  });

  it.each([
    ['stale', copy.adminAlertsCollectionStale],
    ['failures', copy.adminAlertsCollectionFailures],
  ])(
    'links the numeric source of a %s collection alert without printing its feed',
    (reason, message) => {
      const alert = inbox('collection_stale', { reason, sourceId: 28, feedUrl: 'private-note' });
      expect(alert.title).toBe('출처 수집 점검');
      expect(alert.details).toContain(message);
      expect(alert.details).toContain('출처 ID 28');
      expect(alert.href).toBe('/admin/sources');
    },
  );

  it.each(['09:00', '18:00'])(
    'uses the scheduled %s KST slot plus both counts even on a delayed run',
    (hour) => {
      const slot = '2026-12-15 ' + hour;
      const digest = inbox('operations_digest', {
        slot,
        unreviewedDrafts: 0,
        pendingReviews: 1234,
      });
      expect(digest.title).toBe('운영 요약');
      expect(digest.details).toContain(slot + ' KST');
      expect(digest.details).toContain('미검토 초안 0건');
      expect(digest.details).toContain('검수 대기 1,234건');
      expect(digest.href).toBe('/admin/markets/reviews');
      expect(
        inbox('operations_digest', {
          slot: 'private-note',
          unreviewedDrafts: -1,
          pendingReviews: '0',
        }).details,
      ).toBeUndefined();
    },
  );
});

describe('daily operations filters (#465)', () => {
  const day = '2026-12-16';
  const seed = { pages: [{ items: [watch], nextCursor: 'next' }], pageParams: [undefined] };
  it.each([
    ['generation', copy.adminDailyGeneration],
    ['protection', copy.adminDailyProtection],
    ['fault', copy.adminDailyFault],
    ['urgent', copy.adminDailyUrgent],
  ] as const)(
    'labels the KST day and %s, with a clear link and its own pages',
    async (group, label) => {
      const page = await AdminAlertsPage({ searchParams: Promise.resolve({ group, day }) });
      const html = renderWithQueries(page, [
        [ADMIN_ALERTS_KEY, seed],
        [[...ADMIN_ALERTS_KEY, group, '2026-12-15'], seed],
        [
          [...ADMIN_ALERTS_KEY, group, day],
          { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] },
        ],
      ]);
      expect(byTestId(html, 'admin-alerts-filter')?.text).toBe(`${day} (KST) · ${label}`);
      expect(byTestId(html, 'admin-alerts-clear')?.attributes.href).toBe('/admin/alerts');
      expect(byTestId(html, 'admin-alerts-empty')?.text).toBe(copy.adminAlertsFilterEmpty);
      expect(byTestId(html, 'admin-alerts-list')).toBeUndefined();
    },
  );

  it('shows the inbox only when unfiltered, with a way back from invalid links', async () => {
    const inbox = renderWithQueries(await AdminAlertsPage({ searchParams: Promise.resolve({}) }), [
      [ADMIN_ALERTS_KEY, seed],
    ]);
    expect(byTestId(inbox, 'admin-alerts-filter')).toBeUndefined();
    expect(byTestId(inbox, 'admin-alerts-more')).toBeDefined();
    for (const params of [
      { group: 'urgent' },
      { day },
      { group: 'unknown', day },
      { group: 'fault', day: '2026-02-29' },
      { group: ['fault', 'urgent'], day },
    ]) {
      const html = renderWithQueries(
        await AdminAlertsPage({ searchParams: Promise.resolve(params) }),
        [[ADMIN_ALERTS_KEY, seed]],
      );
      expect(byTestId(html, 'admin-alerts-invalid')?.text).toBe(copy.adminAlertsFilterInvalid);
      expect(byTestId(html, 'admin-alerts-clear')?.attributes.href).toBe('/admin/alerts');
      expect(byTestId(html, 'admin-alerts-list')).toBeUndefined();
    }
  });

  it('revalidates an empty daily list on returning within 30 seconds without refreshing the unfiltered inbox', async () => {
    const filter = { group: 'urgent', day } as const;
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: 30_000, retry: false } },
    });
    const empty = { pages: [{ items: [], nextCursor: null }], pageParams: [undefined] };
    const options = adminAlertsOptions(filter);
    client.setQueryData([...options.queryKey], empty);
    client.setQueryData(ADMIN_ALERTS_KEY, empty);
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [watch], meta: { nextCursor: null } },
      response: new Response(),
    } as never);
    const inbox = new InfiniteQueryObserver(client, adminAlertsOptions());
    const filtered = new InfiniteQueryObserver(client, options);
    const stopInbox = inbox.subscribe(() => undefined);
    const stopFiltered = filtered.subscribe(() => undefined);
    try {
      await vi.waitFor(() =>
        expect(filtered.getCurrentResult().data?.pages[0]?.items).toEqual([watch]),
      );
      expect(get).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledWith('/api/v1/admin/alerts', {
        params: { query: filter },
        signal: expect.any(AbortSignal) as unknown,
      });
      expect(inbox.getCurrentResult().data).toEqual(empty);
    } finally {
      stopFiltered();
      stopInbox();
      client.clear();
      get.mockRestore();
    }
  });

  it('sends both filters on every page and keeps the filtered cursor out of other groups', async () => {
    const filter = { group: 'urgent', day } as const;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: [watch], meta: { nextCursor: 'next' } },
      response: new Response(),
    } as never);
    try {
      const observer = new InfiniteQueryObserver(client, adminAlertsOptions(filter));
      await observer.refetch();
      await observer.fetchNextPage();
      expect(get).toHaveBeenNthCalledWith(1, '/api/v1/admin/alerts', {
        params: { query: filter },
        signal: expect.any(AbortSignal) as unknown,
      });
      expect(get).toHaveBeenNthCalledWith(2, '/api/v1/admin/alerts', {
        params: { query: { ...filter, cursor: 'next' } },
        signal: expect.any(AbortSignal) as unknown,
      });
      expect(
        client.getQueryData(adminAlertsOptions({ group: 'fault', day }).queryKey),
      ).toBeUndefined();
      expect(client.getQueryData(ADMIN_ALERTS_KEY)).toBeUndefined();
    } finally {
      client.clear();
      get.mockRestore();
    }
  });
});
