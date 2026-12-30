import {
  type AdminIssueDetail,
  type AdminIssueQueue,
  type FeedReview,
  type IssueSummary,
  type UrgentIssueRequest,
  URGENT_ISSUE_REASONS,
} from '@buddha/shared';
import { describe, expect, it, vi } from 'vitest';
import { type ConfirmDialogProps } from '@/components/ui/confirm-dialog';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import {
  type IssueAction,
  actionIsCurrent,
  classificationLabel,
  evidenceHref,
  issueFailure,
  issueDetailKey,
  issueQueueKey,
  issueRequest,
  urgentIssuesKey,
  urgentCompletionTracker,
  urgentPollDelay,
  URGENT_REASON_LABEL,
} from '@/lib/admin-issues';
import { ApiError } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { AdminIssues, IssueDecision, sendIssueRequest } from './admin-issues';

// Inspect dialog content without a browser portal or a network request.
const writes = vi.hoisted(() => ({ POST: vi.fn(), PUT: vi.fn() }));
vi.mock(import('@/lib/api'), async (original) => {
  const client = await original();
  return { ...client, api: { ...client.api, ...writes } };
});

vi.mock('@/components/ui/confirm-dialog', () => ({
  ConfirmDialog: ({ children, confirmDisabled }: ConfirmDialogProps) => (
    <div data-testid="decision" data-disabled={String(confirmDisabled)}>
      {children}
    </div>
  ),
}));

const me = { id: 'reviewer', profile: { role: 'admin' } };
const key = issueQueueKey(me.id);
const id = 'f00ab100-af88-4fa0-9bb3-efa7347aa800';
const item = {
  id: '0be07977-d10a-4c6b-a47b-3299af3b30fe',
  title: '새 학사 일정 발표',
  sourceName: '교육 기관',
  publishedAt: '2026-12-14T22:05:00.000Z',
  collectedAt: '2026-12-14T23:15:00.000Z',
  url: 'https://agency.example/news/1',
  classification: 'skipped_unapproved',
};
const issue: IssueSummary = {
  id,
  title: '학사 일정 조정',
  grade: 4,
  independent: 1,
  reports: 1,
  stageReview: {
    stage: 'unclear',
    resultKnown: false,
    confirmed: false,
    decisionId: null,
    sameQuestionMarketIds: [],
  },
  eligible: false,
  promoted: false,
  urgent: false,
  marketId: null,
  calendarEventId: null,
  latestAt: item.collectedAt,
  evidence: [item],
};
const feed: FeedReview = {
  id: 7,
  name: '기관 보도자료',
  feedUrl: 'https://agency.example/rss?section=public',
  updatedAt: '2026-12-01T10:00:00.000Z',
  approvalId: null,
};
const queue: AdminIssueQueue = { issues: [issue], feeds: [feed], hasMore: false };
const candidate = { id: 'bb9efe70-929a-48c2-a03e-ed71fcefa0b6', title: '교육부가 일정을 바꿀까?' };
const pending: UrgentIssueRequest = {
  id: '97040979-b2ab-48ee-be31-f017ba71111d',
  kind: 'keyword',
  createdAt: issue.latestAt,
  status: 'running',
  reason: null,
  results: [],
};
const complete: UrgentIssueRequest = {
  ...pending,
  status: 'finished',
  results: [{ issueId: id, title: issue.title, generatedMarketId: null, reason: 'same_question' }],
};
const detail: AdminIssueDetail = {
  issue: {
    ...issue,
    urgent: true,
    stageReview: {
      ...issue.stageReview,
      stage: 'considering',
      decisionId: item.id,
      sameQuestionMarketIds: [candidate.id],
    },
    evidence: [{ ...item, sourceName: '관리자 입력' }],
  },
  candidates: [candidate],
  requests: [complete],
  failedDraft: null,
};
const decision = (action: IssueAction, current = true) =>
  renderWithQueries(
    <IssueDecision
      action={action}
      current={current}
      pending={false}
      confirm={vi.fn()}
      close={vi.fn()}
    />,
    [[ME_QUERY_KEY, me]],
  );
const draw = (data = queue, role: string | null = 'admin', error?: ApiError) =>
  renderWithQueries(
    <AdminIssues />,
    [
      [key, data],
      [ME_QUERY_KEY, role ? { ...me, profile: { role } } : null],
    ],
    (client) => {
      if (error)
        client
          .getQueryCache()
          .find({ queryKey: key, exact: true })
          ?.setState({ status: 'error', error });
    },
  );

describe('admin issue queue (#439)', () => {
  it('links a generated market to its admin review without exposing a public draft route', () => {
    const html = draw({ ...queue, issues: [{ ...issue, generatedMarketId: item.id }] });
    expect(byTestId(html, `issue-generated-${issue.id}`)?.attributes.href).toBe(
      `/admin/markets/reviews/${item.id}`,
    );
    expect(
      byTagName(html, 'a').some((link) => link.attributes.href === `/markets/${item.id}`),
    ).toBe(false);
  });
  it('shows evidence, skip reasons and KST times without disclosing body text', () => {
    const evidence = { ...item, body: '본문 비공개', excerpt: '발췌 비공개' };
    const html = draw({ ...queue, issues: [{ ...issue, evidence: [evidence] }] });
    const card = byTestId(html, 'admin-issue-' + id)?.text;
    for (const value of [
      issue.title,
      copy.adminIssueGradeInsufficient,
      copy.adminIssueNeedsReview,
      '독립 출처 1곳',
      '보도 1건',
      item.title,
      item.sourceName,
      copy.adminIssueUnapproved,
      formatKst(item.publishedAt),
      formatKst(item.collectedAt),
    ]) {
      expect(card).toContain(value);
    }
    expect(card).not.toContain(evidence.body);
    expect(card).not.toContain(evidence.excerpt);
    expect(byTagName(html, 'a')[0]?.attributes).toMatchObject({
      href: item.url,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    expect(byTestId(html, 'issue-promote-' + id)?.text).toBe(copy.adminIssuePromote);
    expect(card).not.toContain('건만 표시합니다');
  });

  it('separates pages by offset and describes ordering within a page', () => {
    expect(issueQueueKey(me.id, 0)).toEqual(key);
    expect(issueQueueKey(me.id, 30)).not.toEqual(key);
    expect(byTestId(draw(), 'issue-next')).toBeUndefined();
    const html = draw({ ...queue, hasMore: true });
    expect(html).toContain('이슈부터 30개씩');
    expect(html).toContain('각 페이지에서는 1등급부터');
    expect(byTestId(html, 'issue-previous')?.attributes.disabled).toBe('');
    expect(byTestId(html, 'issue-next')?.attributes.disabled).toBeUndefined();
    expect(byTestId(html, 'issue-next')?.text).toBe(copy.adminIssuesNext);
  });

  it.each([20, 21])('discloses the %i displayed reports and pins the true total', (shown) => {
    const evidence = Array.from({ length: shown }, (_, i) => ({ ...item, id: String(i) }));
    const current = { ...issue, reports: 42, evidence };
    const promote = { kind: 'promote' as const, issue: current };
    const html = draw({ ...queue, issues: [current] });
    const notice = '전체 보도 42건 중 ' + String(shown) + '건만 표시합니다.';
    expect(byTestId(html, 'admin-issue-' + id)?.text).toContain(notice);
    expect(decision(promote)).toContain(notice);
    expect(issueRequest(promote, me.id, '발표 일정 직접 확인', false)?.body).toMatchObject({
      expectedReports: 42,
    });
    // An older report can be attached without changing any displayed article or the latest time.
    expect(actionIsCurrent(promote, { ...queue, issues: [{ ...current, reports: 43 }] })).toBe(
      false,
    );
  });

  it('keeps approved, actionable and unsafe feeds distinct', () => {
    const html = draw({
      ...queue,
      feeds: [
        feed,
        { ...feed, id: 8, approvalId: id, feedUrl: 'https://agency.example/other' },
        { ...feed, id: 9, feedUrl: 'http://agency.example/unverified' },
        { ...feed, id: 10, feedUrl: 'https://agency.example/?token=secret', approvalId: id },
      ],
    });
    expect(html).toContain(copy.adminIssueFeedsHint);
    expect(byTestId(html, 'issue-feed-7')?.text).toContain(feed.feedUrl);
    expect(byTestId(html, 'issue-feed-action-7')?.text).toBe(copy.adminIssueApprove);
    expect(byTestId(html, 'issue-feed-action-8')?.text).toBe(copy.adminIssueRevoke);
    expect(byTestId(html, 'issue-feed-action-9')).toBeUndefined();
    expect(byTestId(html, 'issue-feed-9')?.text).toContain(copy.adminIssueUnsafeFeed);
    expect(byTestId(html, 'issue-feed-action-10')?.text).toBe(copy.adminIssueRevoke);
    expect(html).not.toContain('token=secret');
  });

  it.each([1, 2, 3, 4] as const)('never offers another promotion to eligible grade %i', (grade) => {
    const html = draw({
      ...queue,
      issues: [
        {
          ...issue,
          grade,
          eligible: true,
          promoted: grade === 4,
          urgent: grade <= 2,
          marketId: grade === 1 ? id : null,
          calendarEventId: grade === 2 ? id : null,
        },
      ],
    });
    expect(html).toContain(copy.adminIssueEligible);
    expect(byTestId(html, 'issue-promote-' + id)).toBeUndefined();
    if (grade <= 2) expect(html).toContain(copy.adminIssueUrgent);
    if (grade === 1) expect(byTagName(html, 'a')[0]?.attributes.href).toBe('/admin/markets/' + id);
    if (grade === 2) expect(byTagName(html, 'a')[0]?.attributes.href).toBe('/admin/calendar');
    if (grade === 4) expect(html).toContain(copy.adminIssuePromoted);
  });

  it('hides cached data on account changes and denied reads', () => {
    for (const html of [
      draw(queue, null),
      draw(queue, 'user'),
      draw(queue, 'admin', new ApiError(401, undefined)),
      draw(queue, 'admin', new ApiError(403, { code: 'FORBIDDEN', message: 'denied' })),
      draw(queue, 'admin', new ApiError(409, { code: 'ONBOARDING_REQUIRED', message: 'consent' })),
    ]) {
      expect(html).not.toContain(item.title);
      expect(html).not.toContain(feed.feedUrl);
      expect(byTestId(html, 'admin-issues')).toBeUndefined();
    }
    expect(issueQueueKey('other')).not.toEqual(key);
  });

  it('keeps missing sections useful and avoids raw errors or unsafe evidence links', () => {
    const html = draw({ issues: [], feeds: [], hasMore: false });
    expect(html).toContain(copy.adminIssuesEmpty);
    expect(html).toContain(copy.adminIssueNoFeeds);
    expect(classificationLabel('raw provider error')).toBe(copy.adminIssueUnknown);
    expect(classificationLabel('skipped_budget')).toBe(copy.adminIssueBudget);
    expect(classificationLabel('skipped_no_body')).toBe(copy.adminIssueNoBody);
    for (const url of [
      'javascript:alert(1)',
      'https://user:pass@example.org',
      'https://example.org/?serviceKey=secret',
      'https://example.org/{key}/feed',
    ]) {
      expect(evidenceHref(url)).toBeUndefined();
    }
  });
});

describe('urgent requests and issue details (#443)', () => {
  const recentKey = urgentIssuesKey(me.id);
  const detailKey = issueDetailKey(me.id, id);
  const drawDetail = (data = detail) =>
    renderWithQueries(<AdminIssues id={id.toUpperCase()} />, [
      [ME_QUERY_KEY, me],
      [detailKey, data],
    ]);
  const stage: IssueAction = { kind: 'stage', issue: detail.issue };
  const dismiss: IssueAction = { kind: 'dismiss', issue: detail.issue, candidate };
  const reason = '새로 발표한 일정은 다른 시험입니다.';
  const choice = { stage: 'considering', known: 'no' };

  it('links to details and polls active requests only', () => {
    const html = renderWithQueries(<AdminIssues />, [
      [ME_QUERY_KEY, me],
      [key, queue],
      [recentKey, { requests: [pending] }],
    ]);
    expect(byTestId(html, 'issue-detail-' + id)?.attributes.href).toBe('/admin/issues/' + id);
    expect(byTestId(html, 'urgent-request-' + pending.id)?.text).toContain(copy.adminIssueRunning);
    expect(byTestId(html, 'urgent-send')?.attributes.disabled).toBe('');
    expect(html).toContain(copy.adminIssuePrivacy);
    expect(urgentPollDelay([complete, pending])).toBe(3000);
    expect(urgentPollDelay([{ ...pending, status: 'queued' }])).toBe(3000);
    expect(urgentPollDelay([complete, { ...pending, status: 'failed' }])).toBe(false);
    expect(urgentPollDelay()).toBe(false);
  });

  it('offers one more attempt only after a failed draft, and says when one is waiting', () => {
    expect(byTestId(drawDetail(), 'issue-failed-draft')).toBeUndefined();
    const failed = {
      runId: pending.id,
      failedAt: '2026-12-01T10:00:00.000Z',
      reason: 'provider_error' as const,
      retryRequestedAt: null,
    };
    const html = drawDetail({ ...detail, failedDraft: failed });
    const card = byTestId(html, 'issue-failed-draft')?.text;
    expect(card).toContain(formatKst(failed.failedAt));
    expect(card).toContain(copy.adminAlertsProviderError);
    expect(card).toContain(copy.adminIssueDraftRetryHint);
    expect(byTestId(html, 'issue-draft-retry')?.text).toBe('초안 다시 만들기');
    const retryRequestedAt = '2026-12-01T11:00:00.000Z';
    const waiting = drawDetail({
      ...detail,
      failedDraft: { ...failed, reason: 'invalid_response', retryRequestedAt },
    });
    expect(byTestId(waiting, 'issue-draft-retry')).toBeUndefined();
    expect(byTestId(waiting, 'issue-failed-draft')?.text).toContain(formatKst(retryRequestedAt));
    expect(byTestId(waiting, 'issue-failed-draft')?.text).toContain(
      copy.adminAlertsInvalidResponse,
    );
  });

  it('refreshes after a completion on the first replacement read, without waiting for a poll', () => {
    const tracker = urgentCompletionTracker();
    tracker.submitting(); // Initial history GET is still pending and will be cancelled.
    const fast = {
      ...complete,
      results: [{ ...complete.results[0]!, reason: 'not_approved' as const }],
    };
    expect(urgentPollDelay([fast])).toBe(false);
    expect(tracker.hasNewCompletion([fast])).toBe(true);
    expect(tracker.hasNewCompletion([fast])).toBe(false);
    const html = drawDetail({ ...detail, requests: [fast] });
    expect(byTestId(html, 'urgent-result-' + id)?.text).toContain(copy.adminIssueNoApprovedArticle);
  });

  it('refreshes once when a later receipt read links an archived article', () => {
    const tracker = urgentCompletionTracker();
    const archived = { ...complete, reason: 'archive_pending' as const, results: [] };
    expect(tracker.hasNewCompletion([archived])).toBe(false);
    expect(tracker.hasNewCompletion([complete])).toBe(true);
    expect(tracker.hasNewCompletion([complete])).toBe(false);
  });

  it('ignores historical completions and refreshes once after an active request completes', () => {
    const tracker = urgentCompletionTracker();
    const old = { ...complete, id: item.id };
    expect(tracker.hasNewCompletion([old])).toBe(false);
    tracker.submitting();
    expect(tracker.hasNewCompletion([pending, old])).toBe(false);
    expect(tracker.hasNewCompletion([complete, old])).toBe(true);
    expect(tracker.hasNewCompletion([complete])).toBe(false);
    expect(URGENT_REASON_LABEL.not_approved).toBe(copy.adminIssueNoApprovedArticle);
  });

  it('watches pending operator receipts even when the detail has no history and refreshes a matching issue once', () => {
    const empty = { ...detail, requests: [] };
    const reads: unknown[] = [];
    renderWithQueries(
      <AdminIssues id={id} />,
      [
        [ME_QUERY_KEY, me],
        [detailKey, empty],
      ],
      (client) => {
        client.getQueryCache().subscribe((event) => {
          if (event.type === 'added') reads.push(event.query.queryKey);
        });
      },
    );
    expect(reads).toContainEqual(recentKey);
    const watcher = urgentCompletionTracker(empty);
    const unrelated = {
      ...complete,
      id: item.id,
      results: [{ ...complete.results[0]!, issueId: candidate.id }],
    };
    expect(urgentPollDelay(empty.requests)).toBe(false);
    expect(urgentPollDelay([pending, unrelated])).toBe(3000);
    expect(watcher.hasNewCompletion([pending, unrelated])).toBe(false);
    const finished = {
      ...complete,
      results: [{ ...complete.results[0]!, generatedMarketId: candidate.id, reason: null }],
    };
    expect(watcher.hasNewCompletion([finished, unrelated])).toBe(true);
    expect(watcher.hasNewCompletion([finished])).toBe(false);
    expect(urgentPollDelay([finished])).toBe(false);
    expect(urgentCompletionTracker(empty).hasNewCompletion([finished])).toBe(true);
    expect(urgentCompletionTracker(detail).hasNewCompletion([complete])).toBe(false);
    const html = drawDetail({ ...empty, requests: [finished] });
    expect(byTestId(html, 'urgent-result-' + id)?.text).toContain(copy.adminGeneratedIssueLink);
  });

  const receiptFailure = (error: ApiError, data: AdminIssueDetail | AdminIssueQueue) =>
    renderWithQueries(
      'issue' in data ? <AdminIssues id={id} /> : <AdminIssues />,
      [
        [ME_QUERY_KEY, me],
        ['issue' in data ? detailKey : key, data],
        [recentKey, { requests: [pending] }],
      ],
      (client) =>
        client
          .getQueryCache()
          .find({ queryKey: recentKey, exact: true })
          ?.setState({ status: 'error', error }),
    );

  it('offers receipt retry after a failed poll even before the first issue result', () => {
    const failure = new ApiError(503, { code: 'INTERNAL', message: 'raw upstream failure' });
    const empty = { ...detail, requests: [] };
    for (const data of [empty, detail]) {
      const html = receiptFailure(failure, data);
      expect(byTestId(html, 'issue-receipts-retry')?.text).toBe(copy.adminIssueRequestsReload);
      expect(html).toContain(copy.errUnknown);
      expect(html).not.toContain('raw upstream failure');
      expect(html).not.toContain(copy.adminIssueRequestsEmpty);
      expect(html).toContain(item.title);
      expect(Boolean(byTestId(html, 'urgent-result-' + id))).toBe(data.requests.length > 0);
    }
    const watcher = urgentCompletionTracker(empty);
    expect(watcher.hasNewCompletion([pending])).toBe(false);
    expect(watcher.hasNewCompletion([complete])).toBe(true);
    expect(watcher.hasNewCompletion([complete])).toBe(false);
    expect(byTestId(drawDetail(), 'issue-receipts-retry')).toBeUndefined();
  });

  it('hides evidence, history and actions on a denied receipt read on either screen', () => {
    for (const error of [
      new ApiError(401, undefined),
      new ApiError(403, undefined),
      new ApiError(409, { code: 'ONBOARDING_REQUIRED', message: 'consent' }),
    ]) {
      for (const data of [detail, queue]) {
        const html = receiptFailure(error, data);
        expect(html).toContain(issueFailure(error));
        expect(html).not.toContain(item.title);
        expect(html).not.toContain(candidate.title);
        expect(byTestId(html, 'urgent-send')).toBeUndefined();
        expect(byTestId(html, 'urgent-request-' + complete.id)).toBeUndefined();
        expect(byTestId(html, 'issue-receipts-retry')).toBeUndefined();
      }
    }
  });

  it('distinguishes partial collection from total failure and keeps each result visible', () => {
    const partial: UrgentIssueRequest = {
      ...complete,
      status: 'failed',
      reason: 'collection_failed',
    };
    for (const html of [
      drawDetail({ ...detail, requests: [partial] }),
      renderWithQueries(<AdminIssues />, [
        [ME_QUERY_KEY, me],
        [key, queue],
        [recentKey, { requests: [partial] }],
      ]),
    ]) {
      const row = byTestId(html, 'urgent-request-' + partial.id)?.text;
      expect(row).toContain(copy.adminIssuePartlyFinished);
      expect(row).toContain(copy.adminIssueCollectionPartial);
      expect(row).not.toContain(copy.adminIssueRequestFailed);
      expect(row).not.toContain(copy.adminIssueCollectionFailed);
      expect(byTestId(html, 'urgent-result-' + id)?.text).toContain(copy.adminIssueSameQuestion);
    }
    const failed = renderWithQueries(<AdminIssues />, [
      [ME_QUERY_KEY, me],
      [key, queue],
      [recentKey, { requests: [{ ...partial, results: [] }] }],
    ]);
    expect(failed).toContain(copy.adminIssueRequestFailed);
    expect(failed).toContain(copy.adminIssueCollectionFailed);
    expect(failed).not.toContain(copy.adminIssueCollectionPartial);
  });

  it('shows result links, fixed reasons and no raw input on the work list', () => {
    const completed = {
      ...complete,
      input: '숨겨야 하는 검색어',
      results: [{ issueId: id, title: issue.title, generatedMarketId: item.id, reason: null }],
    };
    const html = renderWithQueries(<AdminIssues />, [
      [ME_QUERY_KEY, me],
      [key, queue],
      [
        recentKey,
        {
          requests: [
            completed,
            ...URGENT_ISSUE_REASONS.map((reason, index) => ({
              ...pending,
              id: String(index),
              status: 'failed',
              reason,
            })),
          ],
        },
      ],
    ]);
    expect(html).not.toContain(completed.input);
    for (const code of URGENT_ISSUE_REASONS) expect(html).toContain(URGENT_REASON_LABEL[code]);
    expect(byTestId(html, 'urgent-result-' + id)?.text).toContain(copy.adminGeneratedIssueLink);
    expect(
      byTagName(html, 'a').some((a) => a.attributes.href === '/admin/markets/reviews/' + item.id),
    ).toBe(true);
  });

  it('puts matching markets first with existing operation links, grade, sources and stage', () => {
    const html = drawDetail();
    expect(html.indexOf(copy.adminIssueExistingMarkets)).toBeLessThan(html.indexOf(issue.title));
    expect(byTestId(html, 'issue-pause-' + candidate.id)?.attributes.href).toBe(
      '/admin/markets/' + candidate.id + '#market-pause',
    );
    expect(byTestId(html, 'issue-judge-' + candidate.id)?.attributes.href).toBe(
      '/admin/markets/' + candidate.id + '#market-judgement',
    );
    expect(byTestId(html, 'issue-dismiss-' + candidate.id)?.text).toBe(copy.adminIssueDismiss);
    expect(byTestId(html, 'issue-evidence-' + item.id)?.text).toContain('관리자 입력');
    expect(byTestId(html, 'urgent-result-' + id)?.text).toContain(copy.adminIssueSameQuestion);
    for (const value of [
      copy.adminIssueGradeInsufficient,
      copy.adminIssueConsidering,
      copy.adminIssueStageProposed,
    ])
      expect(html).toContain(value);
    const updated = drawDetail({
      ...detail,
      candidates: [],
      issue: {
        ...detail.issue,
        stageReview: {
          ...detail.issue.stageReview,
          stage: 'announced',
          confirmed: true,
          resultKnown: true,
          sameQuestionMarketIds: [],
        },
      },
    });
    expect(byTestId(updated, 'issue-existing-markets')).toBeUndefined();
    for (const value of [
      copy.adminIssueStageConfirmed,
      copy.adminIssueAnnounced,
      copy.adminIssueKnown,
    ])
      expect(updated).toContain(value);
  });

  it('isolates detail and request caches by operator and ignores a malformed id', () => {
    expect(issueDetailKey('other', id)).not.toEqual(detailKey);
    expect(urgentIssuesKey('other')).not.toEqual(recentKey);
    const html = renderWithQueries(<AdminIssues id="bad-id" />, [
      [ME_QUERY_KEY, me],
      [detailKey, detail],
    ]);
    expect(html).toContain(copy.adminIssueNotFound);
    expect(html).not.toContain(candidate.title);
    const denied = renderWithQueries(
      <AdminIssues id={id} />,
      [
        [ME_QUERY_KEY, me],
        [detailKey, detail],
      ],
      (client) =>
        client
          .getQueryCache()
          .find({ queryKey: detailKey, exact: true })
          ?.setState({ status: 'error', error: new ApiError(403, undefined) }),
    );
    expect(denied).not.toContain(candidate.title);
    expect(denied).not.toContain(item.title);
  });

  it('requires two explicit choices and pins the reviewed version and market to each 204 write', async () => {
    for (const selected of [
      undefined,
      { stage: '', known: 'yes' },
      { stage: 'reported', known: '' },
      { stage: 'unclear', known: 'no' },
    ]) {
      expect(issueRequest(stage, me.id, reason, false, selected)).toBeNull();
    }
    for (const action of [stage, dismiss]) {
      expect(issueRequest(action, undefined, reason, false, choice)).toBeNull();
      expect(issueRequest(action, me.id, ' ', false, choice)).toBeNull();
      expect(issueRequest(action, me.id, '010-0000-1111', false, choice)).toBeNull();
      expect(byTestId(decision(action), 'decision')?.attributes['data-disabled']).toBe('true');
    }
    expect(decision(dismiss)).toContain(candidate.title);
    expect(decision(stage)).toContain(copy.adminIssueStageHint);
    const body = { expectedAccountId: me.id, expectedReports: issue.reports, reason };
    writes.PUT.mockResolvedValueOnce({ response: new Response(null, { status: 204 }) });
    writes.POST.mockResolvedValueOnce({ response: new Response(null, { status: 204 }) });
    await sendIssueRequest(issueRequest(stage, me.id, reason, false, choice)!);
    await sendIssueRequest(issueRequest(dismiss, me.id, reason, false)!);
    expect(writes.PUT).toHaveBeenCalledWith('/api/v1/admin/issues/{id}/stage', {
      params: { path: { id } },
      body: { ...body, expectedDecisionId: item.id, stage: choice.stage, resultKnown: false },
    });
    expect(writes.POST).toHaveBeenCalledWith('/api/v1/admin/issues/{id}/dismiss', {
      params: { path: { id } },
      body: { ...body, marketId: candidate.id },
    });
    const retry = { expectedAccountId: me.id, runId: pending.id };
    writes.POST.mockResolvedValueOnce({ response: new Response(null, { status: 204 }) });
    await sendIssueRequest({ kind: 'retry', id, body: retry });
    expect(writes.POST).toHaveBeenLastCalledWith('/api/v1/admin/issues/{id}/draft-retry', {
      params: { path: { id } },
      body: retry,
    });
  });

  it('requires another review after new evidence, a decision, or a changed candidate', () => {
    for (const action of [stage, dismiss]) {
      expect(actionIsCurrent(action, detail)).toBe(true);
      expect(actionIsCurrent(action, { ...detail, issue: { ...detail.issue, reports: 2 } })).toBe(
        false,
      );
      expect(
        actionIsCurrent(action, {
          ...detail,
          issue: { ...detail.issue, stageReview: { ...detail.issue.stageReview, decisionId: id } },
        }),
      ).toBe(false);
    }
    expect(actionIsCurrent(dismiss, { ...detail, candidates: [] })).toBe(false);
    expect(
      actionIsCurrent(dismiss, { ...detail, candidates: [{ ...candidate, title: '수정된 시장' }] }),
    ).toBe(false);
    expect(
      issueRequest({ ...dismiss, candidate: { ...candidate, id } }, me.id, reason, false),
    ).toBeNull();
  });
});

describe('operator decisions', () => {
  const approve: IssueAction = { kind: 'feed', feed };
  const revoke: IssueAction = { kind: 'feed', feed: { ...feed, approvalId: id } };
  const promote: IssueAction = { kind: 'promote', issue };
  const reason = '공개 자료 검토 완료';

  it('starts approval unchecked and pins the reviewed URL and revision', () => {
    const html = decision(approve);
    expect(html).toContain(feed.feedUrl);
    expect(html).toContain(copy.adminIssueVetted);
    expect(byTestId(html, 'issue-decision-vetted')?.attributes['data-state']).toBe('unchecked');
    expect(byTestId(html, 'decision')?.attributes['data-disabled']).toBe('true');
    expect(issueRequest(approve, me.id, reason, false)).toBeNull();
    expect(issueRequest(approve, me.id, ' ' + reason + ' ', true)).toEqual({
      kind: 'feed',
      sourceId: '7',
      body: {
        approved: true,
        vetted: true,
        reason,
        expectedAccountId: me.id,
        expectedUpdatedAt: feed.updatedAt,
        expectedApprovalId: null,
      },
    });
    for (const feedUrl of [
      'http://agency.example/rss',
      'https://agency.example/?token=secret',
      ' https://agency.example/rss',
    ]) {
      expect(
        issueRequest({ kind: 'feed', feed: { ...feed, feedUrl } }, me.id, reason, true),
      ).toBeNull();
    }
  });

  it('revokes only the opened approval and promotes only a pending grade 4', () => {
    expect(decision(revoke)).not.toContain(copy.adminIssueVetted);
    expect(issueRequest(revoke, me.id, reason, true)).toBeNull();
    expect(issueRequest(revoke, me.id, reason, false)).toEqual({
      kind: 'feed',
      sourceId: '7',
      body: {
        approved: false,
        vetted: false,
        reason,
        expectedAccountId: me.id,
        expectedUpdatedAt: feed.updatedAt,
        expectedApprovalId: id,
      },
    });
    expect(decision(promote)).toContain(copy.adminIssuePromoteHint);
    expect(issueRequest(promote, me.id, reason, false)).toEqual({
      kind: 'promote',
      id,
      body: { expectedAccountId: me.id, expectedReports: issue.reports, reason },
    });
    for (const changes of [{ promoted: true }, { eligible: true }, { grade: 3 as const }]) {
      expect(
        issueRequest({ kind: 'promote', issue: { ...issue, ...changes } }, me.id, reason, false),
      ).toBeNull();
    }
  });

  it('rejects missing accounts and private or empty reasons for every action', () => {
    for (const action of [approve, revoke, promote]) {
      expect(issueRequest(action, undefined, reason, true)).toBeNull();
      for (const value of [
        '  ',
        'a'.repeat(501),
        'https://example.org',
        'operator@example.org',
        'key=token',
        '010-0000-1111',
      ]) {
        expect(issueRequest(action, me.id, value, true)).toBeNull();
      }
    }
  });

  it('uses only the pinned write bodies, accepting 204 and surfacing a stale 409', async () => {
    const promotion = issueRequest(promote, me.id, reason, false)!;
    const permission = issueRequest(approve, me.id, reason, true)!;
    writes.POST.mockResolvedValueOnce({ response: new Response(null, { status: 204 }) });
    writes.PUT.mockResolvedValueOnce({
      response: new Response(null, { status: 204 }),
    }).mockResolvedValueOnce({
      response: new Response(null, { status: 409 }),
      error: { error: { code: 'ISSUE_TRIAGE_CONFLICT', message: 'changed' } },
    });
    await expect(sendIssueRequest(promotion)).resolves.toBeUndefined();
    await expect(sendIssueRequest(permission)).resolves.toBeUndefined();
    expect(writes.POST).toHaveBeenCalledWith('/api/v1/admin/issues/{id}/promote', {
      params: { path: { id } },
      body: promotion.body,
    });
    expect(writes.PUT).toHaveBeenCalledWith('/api/v1/admin/issues/feeds/{sourceId}', {
      params: { path: { sourceId: '7' } },
      body: permission.body,
    });
    await expect(sendIssueRequest(permission)).rejects.toMatchObject({
      status: 409,
      code: 'ISSUE_TRIAGE_CONFLICT',
    });
  });

  it('requires review again on approval, address, source revision and evidence changes', () => {
    expect(actionIsCurrent(approve, queue)).toBe(true);
    expect(actionIsCurrent(promote, queue)).toBe(true);
    for (const fields of [
      { approvalId: id },
      { feedUrl: 'https://agency.example/other' },
      { updatedAt: item.collectedAt },
    ]) {
      expect(actionIsCurrent(approve, { ...queue, feeds: [{ ...feed, ...fields }] })).toBe(false);
    }
    expect(
      actionIsCurrent(promote, { ...queue, issues: [{ ...issue, evidence: [{ ...item, id }] }] }),
    ).toBe(false);
    expect(actionIsCurrent(promote, { ...queue, issues: [{ ...issue, eligible: true }] })).toBe(
      false,
    );
    expect(decision(approve, false)).toContain(copy.adminIssueConflict);
    expect(
      issueFailure(new ApiError(409, { code: 'ISSUE_TRIAGE_CONFLICT', message: 'changed' })),
    ).toBe(copy.adminIssueConflict);
    expect(
      issueFailure(
        new ApiError(403, {
          code: 'FORBIDDEN',
          message: 'wrong user',
          details: [{ path: ['expectedAccountId'], message: 'other' }],
        }),
      ),
    ).toBe(copy.sessionChanged);
  });
});
