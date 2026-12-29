import type { AdminBetaMetrics } from '@buddha/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { betaMetricsOptions } from '@/hooks/use-admin-beta-metrics';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { ApiError, api } from '@/lib/api';
import { byTestId, renderWithQueries } from '@/test/render';
import AdminObservationMetricsPage from '../observation-metrics/page';
import { AdminBetaMetricsScreen } from './admin-beta-metrics';
import { BetaReport } from './beta-report';

vi.mock('@/lib/use-session', () => ({
  useSession: () => ({ data: { user: { id: 'admin-a' } }, isPending: false }),
}));

const admin = { id: 'admin-a', profile: { role: 'admin' } };
const options = betaMetricsOptions(admin.id, { period: 'day' });
const data: AdminBetaMetrics = {
  period: 'day',
  date: '2026-12-17',
  from: '2026-12-16T15:00:00.000Z',
  to: '2026-12-16T15:10:00.000Z',
  asOf: '2026-12-16T15:10:00.000Z',
  activity: {
    botPostedQty: '3',
    botFilledQty: '2',
    memberSellQty: '16',
    memberSoldQty: '1',
    openMs: '120000',
    twoSidedMs: '90000',
    botTwoSidedMs: '60000',
    approvalCount: '2',
    approvalMs: '6122',
    assetMismatches: '1',
    collateralMismatches: '0',
    settlementMismatches: '2',
  },
  quality: {
    generation: {
      attempts: '10',
      succeeded: '7',
      duplicates: '2',
      editedDrafts: '3',
      edits: '5',
      changedItems: '11',
    },
    timedQuotes: '6',
    expiredWithoutRenewal: '2',
    botQuotes: '8',
    protectionEntries: { directional_flow: '3', cumulative_risk: '1', trial_timeout: '1' },
    trialApprovals: '3',
    expandedTrials: '1',
    failedTrials: '2',
    falseAlarms: '4',
  },
  latency: {
    trade: { count: 100, p95Ms: 8, maxMs: 60 },
    cancel: { count: 36, p95Ms: 14, maxMs: 73 },
    screen: {
      commit: '1234567890abcdef1234567890abcdef12345678',
      createdAt: '2026-12-16T15:05:00.000Z',
      passed: true,
      mobile: { count: 20, p95Ms: 123, maxMs: 234 },
      desktop: { count: 20, p95Ms: 98, maxMs: 201 },
    },
  },
  risk: {
    maxHeldLossCoin: '0',
    maxReservedLossCoin: '9007199254740993',
    slowLossMarkets: '6',
    observations: '12',
    missed: '1',
  },
};

function view(prepare?: (client: QueryClient) => void) {
  return renderWithQueries(
    <AdminBetaMetricsScreen />,
    [
      [ME_QUERY_KEY, admin],
      [options.queryKey, { data, clock: { serverAt: Date.parse(data.asOf), observedAt: 10 } }],
    ],
    (client) => {
      client.setDefaultOptions({ queries: { refetchOnMount: false, retry: false } });
      prepare?.(client);
    },
  );
}

describe('베타 운영 지표 (#466)', () => {
  it('uses an account-scoped key and asks for one aggregate per period without inventing a local day', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data },
      response: new Response(),
    } as never);
    const signal = new AbortController().signal;
    const query = { period: 'week', date: '2026-12-13' } as const;
    const week = betaMetricsOptions(admin.id, query);
    try {
      expect(options.queryKey[0]).toBe('admin');
      expect(week.queryKey).not.toEqual(options.queryKey);
      expect(week.queryKey).not.toEqual(betaMetricsOptions('admin-b', query).queryKey);
      expect(week.queryKey).not.toEqual(
        betaMetricsOptions(admin.id, { ...query, period: 'day' }).queryKey,
      );
      await options.queryFn({ signal });
      await week.queryFn({ signal });
      expect(get).toHaveBeenCalledTimes(2);
      expect(get).toHaveBeenNthCalledWith(1, '/api/v1/admin/observation-metrics/beta', {
        params: { query: { period: 'day' } },
        signal,
      });
      expect(get).toHaveBeenNthCalledWith(2, '/api/v1/admin/observation-metrics/beta', {
        params: { query },
        signal,
      });
    } finally {
      get.mockRestore();
    }
  });

  it('links both reports and presents the server day, exclusive range and Sunday week anchor in Seoul', () => {
    const html = view();
    expect(byTestId(html, 'beta-to-observation')?.attributes.href).toBe(
      '/admin/observation-metrics',
    );
    const other = renderWithQueries(<AdminObservationMetricsPage />);
    expect(byTestId(other, 'observation-to-beta')?.attributes.href).toBe('/admin/beta-metrics');
    expect(byTestId(html, 'beta-period-day')?.attributes['aria-pressed']).toBe('true');
    expect(byTestId(html, 'beta-period-week')?.attributes['aria-pressed']).toBe('false');
    expect(byTestId(html, 'beta-date')?.attributes).toMatchObject({
      type: 'date',
      value: data.date,
      max: data.date,
      min: '1900-01-01',
    });
    expect(byTestId(html, 'beta-range')?.text).toBe(
      '2026-12-17 00:00부터 2026-12-17 00:10 직전까지 (한국 시간)',
    );
    const shortlyAfterMidnight = '2026-12-16T15:00:01.002Z';
    const clipped = renderWithQueries(
      <BetaReport data={{ ...data, to: shortlyAfterMidnight, asOf: shortlyAfterMidnight }} />,
    );
    expect(byTestId(clipped, 'beta-range')?.text).toContain('2026-12-17 00:00:01.002 직전까지');
    const weekly = renderWithQueries(
      <BetaReport
        data={{
          ...data,
          period: 'week',
          date: '2026-12-13',
          from: '2026-12-06T15:00:00.000Z',
          to: '2026-12-13T15:00:00.000Z',
        }}
      />,
    );
    expect(byTestId(weekly, 'beta-range')?.text).toContain(
      '2026-12-07 00:00부터 2026-12-14 00:00 직전까지',
    );
  });

  it('distinguishes fills, asks and bot bids, approval delay, sampled peaks, and new incidents', () => {
    const html = view();
    const metric = (id: string) => byTestId(html, `beta-${id}`)?.text;
    expect(metric('bot-fill')).toContain('66.7%2계약 / 3계약');
    expect(metric('member-sell')).toContain('6.3%1계약 / 16계약');
    expect(metric('two-sided')).toContain('75.0%1분 30초 / 2분');
    expect(metric('bot-two-sided')).toContain('50.0%1분 / 2분');
    expect(metric('approval')).toContain('3.061초승인 2건 · 총 소요 시간 6.122초');
    expect(metric('risk-held')).toContain('0 Coin');
    expect(metric('risk-reserved')).toContain('9,007,199,254,740,993 Coin');
    expect(metric('risk-slow')).toContain('6개');
    expect(metric('risk-samples')).toContain('관측 12회 · 집계 누락 1회');
    expect(html).toContain(copy.adminBetaMissed);
    expect(metric('mismatch-assets')).toContain('확인 필요1건');
    expect(metric('mismatch-settlement')).toContain('확인 필요2건');
    expect(metric('mismatch-collateral')).not.toContain('확인 필요');
  });

  it('distinguishes no observations and no denominator from an observed zero', () => {
    const html = renderWithQueries(
      <BetaReport
        data={{
          ...data,
          activity: {
            ...data.activity,
            botFilledQty: '0',
            memberSoldQty: '0',
            memberSellQty: '0',
            openMs: '0',
            twoSidedMs: '0',
            botTwoSidedMs: '0',
            approvalCount: '0',
            approvalMs: '0',
          },
          risk: {
            observations: '0',
            missed: '0',
            maxHeldLossCoin: null,
            maxReservedLossCoin: null,
            slowLossMarkets: '0',
          },
        }}
      />,
    );
    expect(byTestId(html, 'beta-bot-fill')?.text).toContain('0.0%');
    for (const id of ['member-sell', 'two-sided', 'bot-two-sided', 'approval']) {
      expect(byTestId(html, `beta-${id}`)?.text).toContain(copy.adminObservationNoTarget);
    }
    for (const id of ['risk-held', 'risk-reserved']) {
      expect(byTestId(html, `beta-${id}`)?.text).toContain(copy.adminObservationNoData);
    }
    expect(html).not.toContain(copy.adminBetaMissed);
  });

  it('hides retained data after account or role changes, access refusals and read failures', () => {
    const fail = (key: QueryKey, error: Error) => (client: QueryClient) => {
      client.getQueryCache().find({ queryKey: key })?.setState({ status: 'error', error });
    };
    for (const prepare of [
      fail(ME_QUERY_KEY, new ApiError(401, undefined)),
      fail(options.queryKey, new ApiError(403, undefined)),
      fail(options.queryKey, new Error('offline')),
      (client: QueryClient) => client.setQueryData(ME_QUERY_KEY, { ...admin, id: 'other' }),
      (client: QueryClient) =>
        client.setQueryData(ME_QUERY_KEY, { ...admin, profile: { role: 'member' } }),
    ]) {
      const html = view(prepare);
      expect(byTestId(html, 'beta-error')).toBeDefined();
      expect(byTestId(html, 'beta-retry')).toBeDefined();
      expect(byTestId(html, 'beta-bot-fill')).toBeUndefined();
      expect(byTestId(html, 'beta-risk-reserved')).toBeUndefined();
    }
  });
});

describe('generation, bot quality and latency (#467)', () => {
  it('shows the original denominators and the scope of administrator edits', () => {
    const html = view();
    const metric = (id: string) => byTestId(html, `beta-${id}`)?.text;
    expect(metric('generation-success')).toContain('70.0%7건 / 10건');
    expect(metric('generation-duplicates')).toContain('20.0%2건 / 10건');
    expect(metric('generation-edits')).toContain('초안 3건 수정');
    expect(metric('generation-edits')).toContain('내용 수정 5회 · 변경 항목 누적 11개');
    expect(metric('generation-edits')).toContain('첫 승인 전');
    expect(metric('bot-expiry')).toContain('25.0%2건 / 8건');
    expect(metric('bot-expiry')).toContain('만료 시각이 있는 호가 6건');
    expect(metric('bot-protection')).toContain('5건');
    for (const [label, n] of [
      [copy.marketMakerDirectionalFlow, 3],
      [copy.marketMakerCumulativeRisk, 1],
      [copy.marketMakerTrialTimeout, 1],
    ] as const)
      expect(metric('bot-protection')).toContain(`${label} ${n}건`);
    expect(metric('bot-resume')).toContain('33.3%1건 / 3건');
    expect(metric('bot-failed-trials')).toContain('2건');
    expect(metric('bot-false-alarms')).toContain('4건');
  });

  it('keeps server and both synthetic p95s distinct and identifies the published release test', () => {
    const html = view();
    for (const [kind, summary] of [
      ['trade', 'p95 8ms표본 100건 · 최대 60ms'],
      ['cancel', 'p95 14ms표본 36건 · 최대 73ms'],
      ['mobile', 'p95 123ms표본 20건 · 최대 234ms'],
      ['desktop', 'p95 98ms표본 20건 · 최대 201ms'],
    ] as const)
      expect(byTestId(html, `beta-latency-${kind}`)?.text).toContain(summary);
    const screen = byTestId(html, 'beta-latency-screen')!.text;
    expect(screen).toContain('합성 시험');
    expect(screen).toContain('회원 브라우저에서는 수집하지 않습니다.');
    expect(screen).toContain('2026-12-17 00:05 (한국 시간) · 커밋 1234567');
    expect(screen).not.toContain(data.latency.screen!.commit);
    expect(byTestId(html, 'beta-screen-result')?.text).toBe('시험 통과');
  });

  it('keeps a failed screen report and the available desktop figures without filling gaps', () => {
    const html = renderWithQueries(
      <BetaReport
        data={{
          ...data,
          latency: {
            ...data.latency,
            trade: null,
            screen: { ...data.latency.screen!, passed: false, mobile: null },
          },
        }}
      />,
    );
    expect(byTestId(html, 'beta-screen-result')?.text).toBe('시험 실패');
    expect(byTestId(html, 'beta-latency-mobile')?.text).toContain('표본이 누락');
    expect(byTestId(html, 'beta-latency-mobile')?.text).not.toContain('p95');
    expect(byTestId(html, 'beta-latency-desktop')?.text).toContain('p95 98ms');
    expect(byTestId(html, 'beta-latency-trade')?.text).toContain('데이터 없음');
    expect(byTestId(html, 'beta-latency-cancel')?.text).toContain('p95 14ms');
  });

  it('says when no draft was made, still showing edits, and keeps a missing CI run from a zero denominator', () => {
    const html = renderWithQueries(
      <BetaReport
        data={{
          ...data,
          quality: {
            generation: {
              attempts: '0',
              succeeded: '0',
              duplicates: '0',
              editedDrafts: '2',
              edits: '3',
              changedItems: '4',
            },
            timedQuotes: '0',
            expiredWithoutRenewal: '0',
            botQuotes: '0',
            trialApprovals: '0',
            expandedTrials: '0',
            failedTrials: '0',
            falseAlarms: '0',
            protectionEntries: { directional_flow: '0', cumulative_risk: '0', trial_timeout: '0' },
          },
          latency: { trade: null, cancel: null, screen: null },
        }}
      />,
    );
    expect(byTestId(html, 'beta-generation')?.text).toContain(
      '이 기간에 완료된 초안 생성이 없습니다.',
    );
    expect(byTestId(html, 'beta-generation-success')).toBeUndefined();
    expect(byTestId(html, 'beta-generation-duplicates')).toBeUndefined();
    expect(byTestId(html, 'beta-generation-edits')?.text).toContain('초안 2건 수정');
    expect(byTestId(html, 'beta-bot-expiry')?.text).toContain('대상 없음');
    expect(byTestId(html, 'beta-bot-resume')?.text).toContain('대상 없음');
    expect(byTestId(html, 'beta-latency-screen')?.text).toContain('데이터 없음');
    expect(byTestId(html, 'beta-screen-result')).toBeUndefined();
  });

  it('shows the safety result apart from the user-experience one, with no goal where none is set', () => {
    const draw = (changes: Partial<AdminBetaMetrics>) => {
      const html = renderWithQueries(<BetaReport data={{ ...data, ...changes }} />);
      return (id: string) => byTestId(html, `beta-${id}`)?.text;
    };
    const review = draw({});
    expect(review('safety')).toContain(copy.adminBetaReview);
    expect(review('experience-screen')).toBe(copy.adminBetaPassed);
    expect(review('experience')).toContain('p95 123ms');
    for (const [label, value] of [
      [copy.adminBetaMemberSell, '6.3%'],
      [copy.adminBetaTwoSided, '75.0%'],
    ] as const)
      expect(review('experience')).toContain(`${label} ${value}${copy.adminBetaNoGoal}`);

    const clean = {
      ...data.activity,
      assetMismatches: '0',
      collateralMismatches: '0',
      settlementMismatches: '0',
    };
    const missed = draw({
      activity: clean,
      latency: { ...data.latency, screen: { ...data.latency.screen!, passed: false } },
    });
    expect(missed('safety')).toContain(copy.adminBetaPassed);
    expect(missed('experience-screen')).toBe(copy.adminBetaMissedTarget);
    const unmeasured = draw({ activity: clean, latency: { ...data.latency, screen: null } });
    expect(unmeasured('experience-screen')).toBe(copy.adminBetaUnavailable);
  });
});
