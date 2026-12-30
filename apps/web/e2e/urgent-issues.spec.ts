import { randomUUID } from 'node:crypto';
import type { AdminIssueDetail, AdminIssueQueue, UrgentIssueRequest } from '@buddha/shared';
import { copy } from '../src/copy';
import { accountIdOf, adminAccount, expect, expectNoSideScroll, signIn, test } from './helpers';

const path = '/api/v1/admin/issues';

test('긴급 수집 요청을 확인하고 기존 시장의 일치를 기각한 뒤 이슈 단계를 확인하고 실패한 초안을 다시 요청한다 (#443)', async ({
  admin,
  page,
}) => {
  // Exercise both sides of polling and the versioned writes without making a
  // request to any public feed, changing a live market or calling a model.
  const expectedAccountId = await accountIdOf(admin);
  const at = '2026-12-15T01:00:00.000Z';
  const candidate = { id: randomUUID(), title: '교육부가 고등학교 학사 일정을 변경할까?' };
  const detail: AdminIssueDetail = {
    issue: {
      id: randomUUID(),
      title: '초등학교 학사 일정 조정 검토',
      grade: 4,
      independent: 1,
      reports: 1,
      stageReview: {
        stage: 'unclear',
        resultKnown: false,
        confirmed: false,
        decisionId: null,
        sameQuestionMarketIds: [candidate.id],
      },
      eligible: false,
      promoted: false,
      urgent: true,
      marketId: null,
      calendarEventId: null,
      latestAt: at,
      evidence: [
        {
          id: randomUUID(),
          title: '초등학교 일정을 검토 중이라고 발표',
          sourceName: '관리자 입력',
          url: 'https://education.invalid/article',
          publishedAt: at,
          collectedAt: at,
          classification: 'skipped_unapproved',
        },
      ],
    },
    candidates: [candidate],
    requests: [],
    failedDraft: {
      runId: randomUUID(),
      failedAt: at,
      reason: 'provider_error',
      retryRequestedAt: null,
    },
  };
  const { issue } = detail;
  const request: UrgentIssueRequest = {
    id: randomUUID(),
    kind: 'link',
    createdAt: at,
    status: 'queued',
    reason: null,
    results: [],
  };
  const result = {
    ...request,
    status: 'finished' as const,
    results: [
      {
        issueId: issue.id,
        title: issue.title,
        generatedMarketId: null,
        reason: 'not_approved' as const,
      },
    ],
  };
  detail.requests = [result];
  const writes: unknown[] = [];
  let polls = 0;
  await page.route(
    (u) => u.pathname === path,
    (route) => {
      const data: AdminIssueQueue = { issues: polls > 1 ? [issue] : [], hasMore: false, feeds: [] };
      return route.fulfill({ json: { data } });
    },
  );
  await page.route('**' + path + '/urgent', (route) => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON());
      return route.fulfill({ status: 202, json: { data: request } });
    }
    const requests = writes.length === 0 ? [] : ++polls === 1 ? [request] : [result];
    return route.fulfill({ json: { data: { requests } } });
  });
  const detailPath = path + '/' + issue.id;
  await page.route('**' + detailPath, (route) => route.fulfill({ json: { data: detail } }));
  await page.route('**' + detailPath + '/dismiss', (route) => {
    writes.push(route.request().postDataJSON());
    detail.candidates = [];
    issue.stageReview.sameQuestionMarketIds = [];
    return route.fulfill({ status: 204 });
  });
  await page.route('**' + detailPath + '/stage', (route) => {
    writes.push(route.request().postDataJSON());
    issue.stageReview = {
      ...issue.stageReview,
      stage: 'considering',
      confirmed: true,
      decisionId: randomUUID(),
    };
    return route.fulfill({ status: 204 });
  });
  await page.route('**' + detailPath + '/draft-retry', (route) => {
    writes.push(route.request().postDataJSON());
    detail.failedDraft!.retryRequestedAt = at;
    return route.fulfill({ status: 204 });
  });

  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto('/admin/issues');
  const kind = page.getByTestId('urgent-kind');
  const input = page.getByTestId('urgent-input');
  const send = page.getByTestId('urgent-send');
  await expect(send).toBeDisabled();
  await kind.selectOption('keyword');
  await input.fill('교육');
  await expect(send).toBeEnabled();
  await kind.selectOption('link');
  await expect(input).toHaveValue('');
  await input.fill('https://education.invalid/article?token=example');
  await expect(send).toBeDisabled();
  const url = 'https://education.invalid/article';
  await input.fill(url);
  await expectNoSideScroll(page);
  await send.click();
  const receipt = page.getByTestId('urgent-request-' + request.id);
  await expect(receipt).toContainText(copy.adminIssueQueued);
  await expect(input).toHaveValue('');
  await expect(receipt).toContainText(copy.adminIssueNoApprovedArticle, { timeout: 15000 });
  await expect(page.getByTestId('issue-detail-' + issue.id)).toBeVisible();
  await receipt.getByRole('link', { name: issue.title }).click();

  const review = page.getByTestId('issue-existing-markets');
  await expect(review).toContainText(copy.adminIssueExistingMarkets);
  await expect(page.getByTestId('issue-pause-' + candidate.id)).toHaveAttribute(
    'href',
    '/admin/markets/' + candidate.id + '#market-pause',
  );
  await expect(page.getByTestId('issue-judge-' + candidate.id)).toHaveAttribute(
    'href',
    '/admin/markets/' + candidate.id + '#market-judgement',
  );
  await expect(page.getByTestId('admin-issue-' + issue.id)).toContainText('관리자 입력');
  await expectNoSideScroll(page);
  const confirm = page.getByTestId('issue-decision-confirm');
  const reason = page.getByTestId('issue-decision-reason');
  const dismissal = '서로 다른 학교급의 일정입니다.';
  await page.getByTestId('issue-dismiss-' + candidate.id).click();
  await expect(confirm).toBeDisabled();
  await reason.fill(dismissal);
  await confirm.click();
  await expect(review).toHaveCount(0);
  const stageReason = '공식 발표가 아직 없습니다.';
  await page.getByTestId('issue-stage-action').click();
  await reason.fill(stageReason);
  await expect(confirm).toBeDisabled();
  await page.getByTestId('issue-decision-stage').selectOption('considering');
  await expect(confirm).toBeDisabled();
  await page.getByTestId('issue-decision-known').selectOption('no');
  await confirm.click();
  await expect(page.getByTestId('issue-stage-' + issue.id)).toContainText(
    copy.adminIssueStageConfirmed,
  );
  const failed = page.getByTestId('issue-failed-draft');
  await expect(failed).toContainText(copy.adminAlertsProviderError);
  await page.getByTestId('issue-draft-retry').click();
  await expect(page.getByTestId('issue-draft-retry')).toHaveCount(0);
  await expect(failed).toContainText('다시 만들기를 요청했습니다');
  expect(writes).toEqual([
    { expectedAccountId, kind: 'link', input: url },
    { expectedAccountId, marketId: candidate.id, expectedReports: 1, reason: dismissal },
    {
      expectedAccountId,
      expectedReports: 1,
      expectedDecisionId: null,
      stage: 'considering',
      resultKnown: false,
      reason: stageReason,
    },
    { expectedAccountId, runId: detail.failedDraft!.runId },
  ]);
});
