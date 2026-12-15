import {
  MARKET_VALIDATION_CHECKS,
  type MarketValidationRun,
  formatCoin,
  validationSeverity,
} from '@buddha/shared';
import { type Query, type QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { type AdminMarket, ApiError } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { VALIDATION_CHECK_LABEL } from '@/lib/market-admin';
import { byTagName, byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { MarketReviewScreen, ReviewScreenBody } from './market-review-screen';
import { SubmitReviewButton } from '../../[id]/market-review-panel';
import { LiquidityPanelBody } from '../../[id]/market-liquidity-panel';
import {
  SemanticPreview,
  pollSemanticReview,
  sameSemanticTarget,
  semanticRequestBody,
  semanticTarget,
} from './market-semantic-review';

const ID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';
const SUBMITTER = { id: 'submitter', nickname: '낸이' };
const THIRD = 'third';
const SUBMITTED_AT = '2026-11-01T01:00:00.000Z';

/**
 * The liquidity settings a market in review holds (a required open item, ADR-0122): version 2 is
 * the current one, its budget A other than version 1's, so 운영 설정 shows the current version's.
 */
const LIQUIDITY_V1 = {
  marketId: ID,
  version: 1,
  budgetCoin: '8000',
  maxLossCoin: '5000',
  b: 100,
  levels: 3,
  quantity: 10,
  safetyTicks: 1,
  m15Rules: false,
  supplyCaps: null,
  trialCap: null,
  reason: '첫 예산 근거',
  createdAt: '2026-10-30T00:00:00.000Z',
  createdBy: SUBMITTER,
};
const LIQUIDITY_V2 = {
  ...LIQUIDITY_V1,
  version: 2,
  budgetCoin: '10000',
  maxLossCoin: '4000',
  reason: '예산을 늘리고 한도를 낮춥니다.',
  createdAt: '2026-10-31T00:00:00.000Z',
};

/** A market in review, submitted by SUBMITTER, its 내용 버전 3 not yet checked (no run). */
const inReview: AdminMarket = {
  representativeTheme: null,
  series: null,
  id: ID,
  slug: 'first-snow',
  title: '서울에 12월 첫눈이 올까?',
  description: '기상청은 서울의 첫눈을 관측소에서 발표합니다. 작년에는 11월에 왔습니다.',
  backgroundLinks: ['https://www.weather.go.kr/w/index.do'],
  yesCondition: '기상청이 12월 31일까지 서울의 첫눈을 발표하면 YES',
  noCondition: '발표가 없으면 NO',
  judgementAsOf: '기상청 발표 시각 기준',
  eventDeadline: '2026-12-31T14:59:00.000Z',
  primarySource: { name: '기상청', url: 'https://www.weather.go.kr' },
  fallbackSources: [],
  fallbackCondition: '',
  longDelayDays: 14,
  delayHandling: '취소·연기·미발표면 무효',
  scheduledOpenAt: '2026-11-20T00:00:00.000Z',
  closeAt: '2026-12-31T14:00:00.000Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2027-01-01T01:00:00.000Z',
  judgementTimeZone: 'Asia/Seoul',
  category: { slug: 'weather', nameKo: '날씨' },
  imageUrl: null,
  status: 'review',
  judgementDelayed: false,
  disputeUnderReview: false,
  lastPrice: null,
  lastFillAt: null,
  lastPrice24hAgo: null,
  volumeCoin: '0',
  tradeCount: 0,
  traderCount: 0,
  statsRevision: '0',
  openAt: null,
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
  tags: ['날씨', '첫눈'],
  missingOpenItems: [],
  leadCloseGapMinutes: 60,
  priceProtectionTicks: 5,
  liquidity: { current: LIQUIDITY_V2, openedVersion: null, history: [LIQUIDITY_V2, LIQUIDITY_V1] },
  assignedAdmin: {
    id: SUBMITTER.id,
    nickname: SUBMITTER.nickname,
    source: 'assigned',
    isAdmin: true,
  },
  openReadiness: { hold: null, knownResultHold: null, warnings: [] },
  review: {
    pending: { requestId: 'r1', requestedBy: SUBMITTER, requestedAt: SUBMITTED_AT },
    contentVersion: { version: 3, changedItems: ['title'], by: SUBMITTER, at: SUBMITTED_AT },
    createdBy: SUBMITTER,
    editors: [],
    sameCondition: [],
    log: [],
    validation: null,
  },
  ruleVersion: null,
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
  pause: { history: [], pending: null, log: [] },
  cancel: { pending: null, log: [] },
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

/** A run of version 3 whose `failing` checks failed, each naming `details` (#402). */
const runOf = (failing: Partial<Record<string, string[]>>): MarketValidationRun => {
  const checks = MARKET_VALIDATION_CHECKS.map((check) => ({
    check,
    severity: validationSeverity(check),
    passed: failing[check] === undefined,
    details: failing[check] ?? [],
  }));
  const failed = checks.filter((check) => !check.passed);
  return {
    version: 3,
    ranAt: SUBMITTED_AT,
    result: failed.some((check) => check.severity === 'error')
      ? 'errors'
      : failed.length > 0
        ? 'warnings'
        : 'passed',
    checks,
  };
};

const withRun = (run: MarketValidationRun | null, market: AdminMarket = inReview): AdminMarket => ({
  ...market,
  review: { ...market.review, validation: run },
});

/** The screen for `market` as the admin THIRD sees it, read before any close. */
const draw = (market: AdminMarket, refreshFailed = false) =>
  renderWithQueries(<ReviewScreenBody market={market} readAt={0} refreshFailed={refreshFailed} />, [
    [ME_QUERY_KEY, { id: THIRD }],
  ]);

const isOff = (html: string, testId: string) => {
  const element = byTestId(html, testId);
  expect(element, testId).toBeDefined();
  return Object.hasOwn(element?.attributes ?? {}, 'disabled');
};

/** Where each of `testIds` is first drawn, in document order. */
const order = (html: string, testIds: readonly string[]) => {
  const drawn = testIdsStartingWith(html, '');
  return testIds.map((testId) => drawn.indexOf(testId));
};

/**
 * 질문 검토 화면 (#403, ADR-0225; N07 §9). The panel's own states per status and admin are
 * market-review-panel.test.tsx's, the rows' words lib/market-review.test.ts's; the e2e drives the
 * screen at both widths (market-review.spec.ts).
 */
describe('optional Claude review (#440)', () => {
  const draft: AdminMarket = {
    ...inReview,
    status: 'draft',
    review: { ...inReview.review, pending: null },
  };
  it('previews just the eight saved fields and freezes the operator, version, request and input', () => {
    const held = semanticTarget(inReview, THIRD)!;
    expect(semanticRequestBody(held)).toEqual({
      expectedAccountId: THIRD,
      version: 3,
      requestId: 'r1',
      vetted: true,
    });
    expect(held).toMatchObject({ id: ID, expectedAccountId: THIRD, version: 3, requestId: 'r1' });
    const names = [
      'title',
      'yesCondition',
      'noCondition',
      'closeAt',
      'eventDeadline',
      'scheduledAnnouncementAt',
      'scheduledJudgementAt',
      'judgementTimeZone',
    ] as const;
    expect(Object.keys(held.fields)).toEqual(names);
    const html = renderWithQueries(<SemanticPreview fields={held.fields} />);
    for (const name of names)
      expect(byTestId(html, `market-semantic-field-${name}`)?.text).toContain(
        inReview[name] ?? copy.adminSemanticMissing,
      );
    expect(html).not.toContain(inReview.description);
    expect(html).not.toContain(inReview.scheduledOpenAt!);
    expect(html).not.toContain('weather.go.kr');
    expect(
      sameSemanticTarget(held, semanticTarget({ ...inReview, scheduledOpenAt: null }, THIRD)),
    ).toBe(true);
    expect(semanticTarget(draft, THIRD)?.requestId).toBeNull();
    const review = inReview.review;
    for (const current of [
      semanticTarget(draft, THIRD),
      semanticTarget(inReview, 'another'),
      semanticTarget(inReview, undefined),
      semanticTarget({ ...inReview, title: '새 제목' }, THIRD),
      semanticTarget(
        { ...inReview, review: { ...review, pending: { ...review.pending!, requestId: 'r2' } } },
        THIRD,
      ),
      semanticTarget(
        {
          ...inReview,
          review: { ...review, contentVersion: { ...review.contentVersion, version: 4 } },
        },
        THIRD,
      ),
    ])
      expect(sameSemanticTarget(held, current)).toBe(false);
    for (const market of [
      { ...draft, status: 'review' as const },
      { ...draft, status: 'scheduled' as const },
      { ...draft, yesCondition: ' ' },
      { ...draft, noCondition: '' },
    ])
      expect(semanticTarget(market, THIRD)).toBeNull();
  });

  it('does not imply an absent or failed review passed, and never invites resubmission of a reviewed version', () => {
    const shown = (semanticReview: AdminMarket['review']['semanticReview'], failed = false) =>
      draw({ ...inReview, review: { ...inReview.review, semanticReview } }, failed);
    const reviewed: NonNullable<AdminMarket['review']['semanticReview']> = {
      status: 'reviewed',
      runId: ID,
      warnings: [],
    };
    for (const html of [draw(draft), shown(null), shown({ ...reviewed, status: 'unavailable' })]) {
      expect(byTestId(html, 'market-semantic-status')?.text).toBe('Claude 검토 없음');
      expect(isOff(html, 'market-semantic-request')).toBe(false);
    }
    expect(byTestId(shown(reviewed, true), 'market-semantic-status')?.text).toBe(
      copy.adminSemanticNone,
    );
    expect(byTestId(shown(reviewed, true), 'market-semantic-request')).toBeUndefined();
    const pending = { ...reviewed, status: 'pending' as const };
    const admitted = shown(pending);
    expect(byTestId(admitted, 'market-semantic-status')?.text).toBe(copy.adminSemanticPending);
    expect(byTestId(admitted, 'market-semantic-request')).toBeUndefined();
    expect(byTestId(admitted, 'market-semantic-refresh')?.text).toBe(copy.adminSemanticRefresh);
    const waiting = { ...pending, requeueable: true as const };
    expect(byTestId(shown(waiting), 'market-semantic-request')?.text).toBe(copy.adminSemanticRetry);
    const queued = semanticTarget(
      { ...inReview, review: { ...inReview.review, semanticReview: waiting } },
      THIRD,
    )!;
    expect(queued.retryRunId).toBe(ID);
    expect(semanticRequestBody(queued)).toEqual({
      expectedAccountId: THIRD,
      version: 3,
      requestId: 'r1',
      vetted: true,
      retryRunId: ID,
    });
    const active = semanticTarget(
      { ...inReview, review: { ...inReview.review, semanticReview: pending } },
      THIRD,
    );
    expect(active).toBeNull();
    expect(sameSemanticTarget(queued, active)).toBe(false);
    expect(sameSemanticTarget(queued, semanticTarget(inReview, THIRD))).toBe(false);
    expect(byTestId(shown(reviewed), 'market-semantic-status')?.text).toBe(copy.adminSemanticClear);
    expect(byTestId(shown(reviewed), 'market-semantic-request')).toBeUndefined();
    const warned = draw(
      withRun(runOf({ claudeResultKnown: [ID] }), {
        ...inReview,
        review: {
          ...inReview.review,
          semanticReview: { ...reviewed, warnings: ['claudeResultKnown'] },
        },
      }),
    );
    expect(byTestId(warned, 'market-semantic-status')?.text).toBe(copy.adminSemanticWarned);
    expect(warned).toContain(copy.validationCheckClaudeResultKnown);
    expect(warned).toContain(`${copy.validationClaudeRun} ${ID}`);
  });

  it('omits the current-review card after approval even if an earlier receipt remains cached', () => {
    for (const status of ['scheduled', 'open'] as const) {
      const html = draw({
        ...inReview,
        status,
        review: {
          ...inReview.review,
          pending: null,
          semanticReview: { runId: ID, status: 'reviewed', warnings: ['claudeResultKnown'] },
        },
      });
      expect(byTestId(html, 'market-semantic-review')).toBeUndefined();
      expect(html).not.toContain(copy.adminSemanticNone);
    }
  });

  it('stops the pending read timer after a minute or as soon as the screen leaves the pending run', () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn();
      const stop = pollSemanticReview(read);
      vi.advanceTimersByTime(5000);
      stop();
      vi.advanceTimersByTime(120_000);
      expect(read).toHaveBeenCalledTimes(1);
      pollSemanticReview(read);
      vi.advanceTimersByTime(120_000);
      expect(read).toHaveBeenCalledTimes(13);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ReviewScreenBody', () => {
  it('shows the draft evidence in place of the placeholder and leaves discarded drafts locked', () => {
    const generatedDraft = {
      issueId: ID,
      runId: ID,
      lifecycleRevision: 1,
      state: 'discarded' as const,
      tagsPending: true,
      themeSuggestion: '겨울',
      proposedTags: ['눈'],
      evidence: [
        {
          id: ID,
          title: '첫눈 예보',
          sourceName: '기상청',
          url: 'https://www.weather.go.kr/',
          publishedAt: SUBMITTED_AT,
          collectedAt: SUBMITTED_AT,
        },
      ],
      draftChecks: [],
    };
    const market: AdminMarket = {
      ...inReview,
      status: 'draft',
      review: { ...inReview.review, pending: null },
      generatedDraft,
    };
    const html = draw(market);
    expect(byTestId(html, 'market-review-evidence-empty')).toBeUndefined();
    expect(byTestId(html, `generated-evidence-${ID}`)?.text).toContain('첫눈 예보');
    expect(byTestId(html, 'generated-draft-request')).toBeDefined();
    expect(byTestId(html, 'market-semantic-request')).toBeUndefined();
    expect(semanticTarget(market, THIRD)).toBeNull();
    const settings = renderWithQueries(
      <>
        <SubmitReviewButton market={market} />
        <LiquidityPanelBody market={market} operatorId={THIRD} onEdit={() => {}} />
      </>,
      [[ME_QUERY_KEY, { id: THIRD }]],
    );
    expect(isOff(settings, 'market-review-submit')).toBe(true);
    expect(byTestId(settings, 'market-liquidity-edit')).toBeUndefined();
    expect(byTestId(settings, 'market-liquidity-locked')?.text).toBe(copy.adminGeneratedLocked);
  });
  it('draws the 사용자 노출 미리보기 first, then 근거, 자동 검증, 운영 설정 and 승인 (AC 1)', () => {
    const html = draw(withRun(runOf({})));
    expect(byTestId(html, 'market-review-screen')?.attributes['data-status']).toBe('review');
    // One column below `lg` stacks them in this order: what the member sees, then the decision.
    const places = order(html, [
      'market-review-preview',
      'market-review-side',
      'market-review-evidence',
      'market-review-validation-card',
      'market-operations',
      'market-review',
    ]);
    expect(places.every((place) => place >= 0)).toBe(true);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
  });

  it('heads the screen with the question, its status and the ways out', () => {
    const html = draw(inReview);
    expect(byTestId(html, 'market-review-screen-title')?.text).toBe(inReview.title);
    expect(byTestId(html, 'market-review-screen-status')?.text).toBe('검수 중');
    expect(byTestId(html, 'market-review-screen-detail-link')?.attributes.href).toBe(
      `/admin/markets/${ID}`,
    );
    expect(byTestId(html, 'market-review-screen-back')?.attributes.href).toBe(
      '/admin/markets/reviews',
    );
    expect(byTestId(html, 'market-review-screen-refresh-failed')).toBeUndefined();
    expect(byTestId(draw(inReview, true), 'market-review-screen-refresh-failed')?.text).toBe(
      copy.adminMarketRefreshFailed,
    );
  });

  it('previews the member’s card, 배경 and 규칙 with the version it shows', () => {
    const html = draw(inReview);
    expect(byTestId(html, 'market-review-preview-version')?.text).toBe('v3');
    const card = byTestId(html, 'market-review-preview-card');
    expect(card?.text).toContain(inReview.title);
    expect(card?.text).toContain('날씨');
    // Never the admin's 검수 중 on the member's card: the card it is being made into, unfilled.
    expect(card?.text).not.toContain('검수 중');
    expect(byTestId(html, 'market-card-no-fills')).toBeDefined();
    // No link out of the preview: a market in review has no page.
    expect(byTagName(html, 'a').map((a) => a.attributes.href)).not.toContain(
      `/markets/${inReview.slug}`,
    );
    expect(byTestId(html, 'market-review-preview-background-text')?.text).toBe(
      inReview.description,
    );
    expect(byTestId(html, 'market-review-preview-background-links')?.text).toBe(
      'https://www.weather.go.kr/w/index.do',
    );
    expect(byTestId(html, 'market-review-preview-core-yes')?.text).toBe(inReview.yesCondition);
    expect(byTestId(html, 'market-review-preview-core-payout')?.text).toContain(
      copy.marketPayoutCriteria,
    );
    expect(byTestId(html, 'market-review-preview-payout-table')?.text).toContain('무효(VOID)');
    expect(byTestId(html, 'market-review-preview-payout-void-note')?.text).toContain(
      '원금 환불이 아니',
    );
    expect(byTestId(html, 'market-review-preview-payout-guidance')?.text).toContain('로그인');
    expect(byTestId(html, 'market-review-preview-payout-examples')).toBeUndefined();
    const rules = byTestId(html, 'market-review-preview-rules');
    expect(rules?.text).toContain(inReview.yesCondition);
    expect(rules?.text).toContain(inReview.noCondition);
    expect(rules?.text).toContain(inReview.delayHandling);
    // The public detail's ids stay the public detail's.
    expect(byTestId(html, 'market-rules')).toBeUndefined();
  });

  it('previews the applicable dispute period from the market snapshot (#460)', () => {
    const period = (market: AdminMarket) =>
      byTestId(draw(market), 'market-review-preview-rules-dispute-window')?.text;
    expect(period({ ...inReview, disputeWindowMinutes: 75 })).toContain('현재 설정은 1시간 15분');
    const corrected: AdminMarket = {
      ...inReview,
      status: 'provisional',
      resolvedResult: 'YES',
      judgementVersion: 2,
      disputeWindowMinutes: 30,
    };
    expect(period(corrected)).toBe('잠정 결과 공개 시점부터 30분');
    expect(period({ ...corrected, disputeWindowMinutes: null })).toBe(
      copy.rulesDisputeWindowUnknown,
    );
  });

  it('previews each member-facing explanation and omits missing or blank legacy rows', () => {
    const yesExplanation = '첫눈이 옵니다.';
    const noExplanation = '첫눈이 오지 않습니다.';
    const both = draw({ ...inReview, yesExplanation, noExplanation });
    expect(byTestId(both, 'market-review-preview-explanation-yes')?.text).toContain(yesExplanation);
    expect(byTestId(both, 'market-review-preview-explanation-no')?.text).toContain(noExplanation);
    expect(draw(inReview)).not.toContain('market-review-preview-explanation-');
    const old = draw({ ...inReview, yesExplanation: '   ', noExplanation });
    expect(byTestId(old, 'market-review-preview-explanation-yes')).toBeUndefined();
    expect(byTestId(old, 'market-review-preview-explanation-no')?.text).toContain(noExplanation);
  });

  it('ranks the preview’s cards under its heading, so the panels after it stay the screen’s', () => {
    // Under the admin layout's h2: the screen's h3s, and the member's card, 배경 and 규칙 as h4s
    // under the preview's h3 (the member's detail draws 배경 and 규칙 as h2s, rules-section.tsx).
    const html = draw(inReview);
    const outline = [...html.matchAll(/<(h[1-6])\b[^>]*>([\s\S]*?)<\/\1>/g)].map(
      ([, tag = '', inner = '']) => `${tag} ${inner.replace(/<[^>]*>/g, '')}`,
    );
    expect(outline).toEqual([
      `h3 ${inReview.title}`,
      `h3 ${copy.adminMarketReviewPreview}`,
      `h4 ${inReview.title}`,
      `h4 ${copy.marketCoreRules}`,
      `h5 ${copy.marketPayoutCriteria}`,
      `h4 ${copy.marketBackground}`,
      `h4 ${copy.rulesSectionTitle}`,
      `h4 ${copy.marketPayoutCriteria}`,
      `h3 ${copy.adminMarketReviewEvidence}`,
      `h3 ${copy.adminMarketValidation}`,
      `h3 ${copy.adminSemanticReview}`,
      `h3 ${copy.adminMarketOperationsTitle}`,
      `h3 ${copy.adminMarketReview}`,
    ]);
  });

  it('draws no 배경 for a market with neither a description nor a link, as the member’s', () => {
    const html = draw({ ...inReview, description: null, backgroundLinks: [] });
    expect(byTestId(html, 'market-review-preview-background')).toBeUndefined();
    expect(byTestId(html, 'market-review-evidence-hint')).toBeUndefined();
  });

  it('keeps 근거 a place with nothing collected, pointing at 배경’s links when there are some', () => {
    const html = draw(inReview);
    expect(byTestId(html, 'market-review-evidence-empty')?.text).toBe(
      copy.adminMarketReviewEvidenceEmpty,
    );
    expect(byTestId(html, 'market-review-evidence-hint')?.text).toBe(
      copy.adminMarketReviewEvidenceHint,
    );
  });

  it('says every check of the 자동 검증 with its mark and what it found', () => {
    const run = runOf({
      sourceUrl: ['primarySource'],
      titleComparison: ['title:atLeast', 'yesCondition:over'],
    });
    const html = draw(withRun(run));
    expect(byTestId(html, 'market-review-validation-card')?.attributes['data-result']).toBe(
      'errors',
    );
    expect(byTestId(html, 'market-review-validation')?.text).toBe(
      `${copy.adminMarketValidation}: ${copy.adminMarketValidationErrors} — ${copy.validationCheckSourceUrl}` +
        ` / ${copy.adminMarketValidationAlsoWarnings} — ${copy.validationCheckTitleComparison}`,
    );
    expect(byTestId(html, 'market-review-validation-run')?.text).toBe(
      `${copy.adminMarketValidationRun} v3 · ${formatKst(SUBMITTED_AT)}`,
    );
    const rows = testIdsStartingWith(html, 'market-review-validation-check-').filter((testId) =>
      /^market-review-validation-check-[A-Za-z]+$/.test(testId),
    );
    expect(rows).toEqual(
      MARKET_VALIDATION_CHECKS.map((code) => `market-review-validation-check-${code}`),
    );
    const mark = (code: string) =>
      byTestId(html, `market-review-validation-check-${code}-mark`)?.text;
    expect(mark('sourceUrl')).toBe(copy.validationSeverityError);
    expect(mark('titleComparison')).toBe(copy.validationSeverityWarning);
    expect(mark('timeOrder')).toBe(copy.adminMarketValidationPassed);
    expect(byTestId(html, 'market-review-validation-check-sourceUrl')?.text).toContain(
      VALIDATION_CHECK_LABEL.sourceUrl,
    );
    expect(byTestId(html, 'market-review-validation-check-sourceUrl-details')?.text).toBe(
      copy.openItemPrimarySource,
    );
    expect(byTestId(html, 'market-review-validation-check-titleComparison-details')?.text).toBe(
      `${copy.openItemTitle}: ${copy.validationComparisonAtLeast} / ${copy.openItemYesCondition}: ${copy.validationComparisonOver}`,
    );
    expect(byTestId(html, 'market-review-validation-check-timeOrder-details')).toBeUndefined();
  });

  it('links each similar market only to its admin detail and labels new warnings (#437)', () => {
    const ids = [
      '7ba1b7bd-451a-444d-bc64-719a2054ff5a',
      'b98bec44-e0b6-4a58-8486-e5e550090a63',
    ] as const;
    const html = draw(
      withRun(
        runOf({
          sourceUnreachable: ['primarySource', 'backgroundLinks.0'],
          evidenceTimeMissing: ['0'],
          similarMarkets: [ids[0], '../private', ids[1], ids[0].toUpperCase()],
          scheduleConflict: ['closeAfterDeadline'],
        }),
      ),
    );
    const links = byTagName(html, 'a').filter((link) =>
      link.text.includes(copy.validationSimilarCandidate),
    );
    expect(links.map((link) => [link.text, link.attributes.href])).toEqual(
      ids.map((id, index) => [
        `${copy.validationSimilarCandidate} ${index + 1}`,
        `/admin/markets/${id}`,
      ]),
    );
    for (const id of ids) expect(html).not.toContain(`href="/markets/${id}`);
    expect(html).not.toContain('../private');
    expect(html).toContain(copy.validationSourcePreviouslyChecked);
    expect(byTestId(html, 'market-review-validation-check-sourceUnreachable-details')?.text).toBe(
      `${copy.openItemPrimarySource} · ${copy.openItemBackgroundLinks} 1`,
    );
    expect(byTestId(html, 'market-review-validation-check-evidenceTimeMissing-details')?.text).toBe(
      `${copy.openItemBackgroundLinks} 1`,
    );
    expect(byTestId(html, 'market-review-validation-check-scheduleConflict-details')?.text).toBe(
      copy.validationCloseAfterDeadline,
    );
    expect(isOff(html, 'market-review-approve')).toBe(false);
  });

  it('says a market past the review has no run', () => {
    const html = draw({ ...inReview, status: 'scheduled' });
    expect(byTestId(html, 'market-review-validation-card')?.attributes['data-result']).toBe('none');
    expect(byTestId(html, 'market-review-validation-none')?.text).toBe(
      copy.adminMarketValidationNone,
    );
    expect(byTestId(html, 'market-review-validation')).toBeUndefined();
  });

  it('turns 승인 off on an error, and leaves it on for a warning, whose reason the dialog asks (AC 2)', () => {
    // The 사건 기한 passed before the run (SUBMITTED_AT): no 공개 방식 clears it (ADR-0226 I-11).
    const passed = { ...inReview, eventDeadline: '2026-10-31T00:00:00.000Z' };
    const errors = draw(withRun(runOf({ knownResultByDate: ['eventDeadline'] }), passed));
    expect(byTestId(errors, 'market-review-validation')?.attributes['data-result']).toBe('errors');
    expect(byTestId(errors, 'market-review-validation')?.text).toBe(
      `${copy.adminMarketValidation}: ${copy.adminMarketValidationErrors} — ` +
        copy.validationCheckKnownResultByDate,
    );
    expect(isOff(errors, 'market-review-approve')).toBe(true);
    expect(isOff(errors, 'market-review-reject')).toBe(false);
    expect(isOff(errors, 'market-review-revert')).toBe(false);
    const warnings = draw(withRun(runOf({ exceptionCases: ['postpone'] })));
    expect(byTestId(warnings, 'market-review-validation')?.attributes['data-result']).toBe(
      'warnings',
    );
    expect(isOff(warnings, 'market-review-approve')).toBe(false);
    expect(isOff(draw(withRun(runOf({}))), 'market-review-approve')).toBe(false);
  });

  it('leaves 승인 on for a 결과 선공개 found against the stored scheduled open alone, its dates ahead, and says the 공개 방식 clears it (#404, ADR-0226 I-11)', () => {
    // The 사건 기한 (2026-12-31) is after the run: 즉시 or an earlier 예약 opens before it.
    const clearable = draw(withRun(runOf({ knownResultByDate: ['eventDeadline'] })));
    expect(byTestId(clearable, 'market-review-validation')?.attributes['data-result']).toBe(
      'errors',
    );
    expect(byTestId(clearable, 'market-review-validation')?.text).toBe(
      `${copy.adminMarketValidation}: ${copy.adminMarketValidationErrorsOpen} — ` +
        copy.validationCheckKnownResultByDate,
    );
    expect(isOff(clearable, 'market-review-approve')).toBe(false);
    // Another error beside it: off, as before.
    const beside = draw(
      withRun(runOf({ knownResultByDate: ['eventDeadline'], sourceUrl: ['primarySource'] })),
    );
    expect(isOff(beside, 'market-review-approve')).toBe(true);
  });

  it('shows the deviation reason and preset version on the question review screen', () => {
    const preset = { id: ID, version: 4, name: '지역 시장', deviated: true };
    const html = draw({
      ...inReview,
      liquidity: { ...inReview.liquidity, current: { ...LIQUIDITY_V2, preset } },
    });
    const cell = byTestId(html, 'market-operations-preset');
    expect(cell?.text).toContain(preset.name);
    expect(cell?.text).toContain(`${copy.marketLiquidityVersion} 4`);
    expect(cell?.text).toContain(LIQUIDITY_V2.reason);
    expect(byTestId(html, 'market-operations-preset-warning')?.text).toBe(
      copy.liquidityPresetWarning,
    );
  });

  it('shows 운영 설정 with the 예정 개장 시각, the category and the tags', () => {
    const html = draw(inReview);
    const value = (testId: string) => byTestId(html, testId)?.text;
    // 담당자·배정 예산 (#403): the current liquidity version and its budget A, as stored (ADR-0222).
    expect(value('market-operations-bot-version')).toContain(`${copy.contentVersionName}2`);
    expect(value('market-operations-budget')).toContain(formatCoin(10_000n));
    expect(value('market-operations-budget')).not.toContain(formatCoin(8_000n));
    // #410 (ADR-0232): the current version's 'M15 운영 규칙' 표시, read-only.
    expect(value('market-operations-m15-rules')).toContain(copy.marketLiquidityM15RulesOff);
    expect(value('market-operations-trial-cap')).toBeUndefined();
    const marked = draw({
      ...inReview,
      liquidity: {
        ...inReview.liquidity,
        current: { ...LIQUIDITY_V2, m15Rules: true, trialCap: 5 },
      },
    });
    expect(byTestId(marked, 'market-operations-m15-rules')?.text).toContain(
      copy.marketLiquidityM15RulesOn,
    );
    expect(byTestId(marked, 'market-operations-trial-cap')?.text).toContain('승인 1회당 5계약');
    expect(value('market-operations-assigned-admin-value')).toBe(SUBMITTER.nickname);
    expect(value('market-operations-scheduled-open-at')).toContain(
      formatKst(inReview.scheduledOpenAt ?? ''),
    );
    expect(value('market-operations-category')).toContain('날씨');
    expect(value('market-operations-tags')).toContain('날씨, 첫눈');
    // A draft may have no liquidity settings yet: both rows say so rather than guess a value.
    const bare = draw({
      ...inReview,
      status: 'draft',
      scheduledOpenAt: null,
      tags: [],
      liquidity: { current: null, openedVersion: null, history: [] },
    });
    expect(byTestId(bare, 'market-operations-scheduled-open-at')?.text).toContain('—');
    expect(byTestId(bare, 'market-operations-tags')?.text).toContain('—');
    expect(byTestId(bare, 'market-operations-bot-version')?.text).toContain(
      copy.adminMarketOperationsNone,
    );
    expect(byTestId(bare, 'market-operations-budget')?.text).toContain(
      copy.adminMarketOperationsNone,
    );
    expect(byTestId(bare, 'market-operations-m15-rules')?.text).toContain(
      copy.adminMarketOperationsNone,
    );
  });
});

/** A first read of the market that failed with `error` after its retries, nothing held. */
const failedFirstRead = (error: ApiError) => (queryClient: QueryClient) => {
  queryClient.setQueryDefaults(adminMarketKey(ID), { retryOnMount: false });
  queryClient
    .getQueryCache()
    .build(queryClient, { queryKey: adminMarketKey(ID) })
    .setState({ status: 'error', error, fetchStatus: 'idle' });
};

/**
 * The route's wrapper (`/admin/markets/reviews/[id]`, ADR-0225 결정 1): the detail's read
 * (`useAdminMarket`) and what it draws before and around `ReviewScreenBody`.
 */
describe('MarketReviewScreen', () => {
  const back = (html: string) => byTestId(html, 'market-review-screen-back')?.attributes.href;

  it('says 찾을 수 없습니다 for a segment that names no market, and asks nothing for it', () => {
    // Every query the paint built, as the cache held them before the render's `clear()`.
    let built: Query[] = [];
    const html = renderWithQueries(<MarketReviewScreen id="not-a-uuid" />, [], (queryClient) => {
      const cache = queryClient.getQueryCache();
      cache.subscribe((event) => {
        if (event.type === 'added') built = cache.getAll();
      });
    });
    expect(byTestId(html, 'market-review-screen-not-found')?.text).toBe(copy.adminMarketNotFound);
    expect(byTestId(html, 'market-review-screen-not-found')?.attributes.role).toBe('alert');
    expect(back(html)).toBe('/admin/markets/reviews');
    expect(byTestId(html, 'market-review-screen')).toBeUndefined();
    // The read is keyed by no id and never runs (`enabled: false`, use-admin-markets.test.ts):
    // the API would answer 400, a "try again" for what is a wrong address.
    expect(built.map((query) => query.queryKey)).toEqual([adminMarketKey('')]);
    expect(built.every((query) => query.state.fetchStatus === 'idle')).toBe(true);
  });

  it('says 찾을 수 없습니다 for a market the API does not know', () => {
    const html = renderWithQueries(
      <MarketReviewScreen id={ID} />,
      [],
      failedFirstRead(new ApiError(404, { code: 'NOT_FOUND', message: 'Market not found' })),
    );
    expect(byTestId(html, 'market-review-screen-not-found')?.text).toBe(copy.adminMarketNotFound);
    expect(byTestId(html, 'market-review-screen-error')).toBeUndefined();
    expect(back(html)).toBe('/admin/markets/reviews');
    expect(byTestId(html, 'market-review-screen')).toBeUndefined();
  });

  it('says a first read that failed, with the way back, instead of a skeleton that never ends', () => {
    const html = renderWithQueries(
      <MarketReviewScreen id={ID} />,
      [],
      failedFirstRead(new ApiError(500, { code: 'INTERNAL', message: 'boom' })),
    );
    expect(byTestId(html, 'market-review-screen-error')?.text).toBe(copy.errUnknown);
    expect(byTestId(html, 'market-review-screen-error')?.attributes.role).toBe('alert');
    expect(byTestId(html, 'market-review-screen-not-found')).toBeUndefined();
    expect(back(html)).toBe('/admin/markets/reviews');
    expect(byTestId(html, 'market-review-screen')).toBeUndefined();
  });

  it('draws the market the detail’s read holds, and keeps it with a notice when a read again fails', () => {
    const held = renderWithQueries(<MarketReviewScreen id={ID} />, [
      [adminMarketKey(ID), inReview],
      [ME_QUERY_KEY, { id: THIRD }],
    ]);
    expect(byTestId(held, 'market-review-screen')?.attributes['data-status']).toBe('review');
    expect(byTestId(held, 'market-review-screen-title')?.text).toBe(inReview.title);
    expect(byTestId(held, 'market-review-screen-refresh-failed')).toBeUndefined();
    const failed = renderWithQueries(
      <MarketReviewScreen id={ID} />,
      [
        [adminMarketKey(ID), inReview],
        [ME_QUERY_KEY, { id: THIRD }],
      ],
      (queryClient) => {
        queryClient
          .getQueryCache()
          .find({ queryKey: adminMarketKey(ID), exact: true })
          ?.setState({
            status: 'error',
            error: new ApiError(500, { code: 'INTERNAL', message: '' }),
          });
      },
    );
    expect(byTestId(failed, 'market-review-screen-refresh-failed')?.text).toBe(
      copy.adminMarketRefreshFailed,
    );
    expect(byTestId(failed, 'market-review-screen-title')?.text).toBe(inReview.title);
    expect(byTestId(failed, 'market-review-screen-not-found')).toBeUndefined();
  });
});
