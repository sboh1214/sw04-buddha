import { randomUUID } from 'node:crypto';
import type {
  AdminAllowedSource,
  AdminIssueQueue,
  IssueSummary,
  UpdateAllowedSourceBody,
} from '@buddha/shared';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  expect,
  expectNoSideScroll,
  freshEmail,
  freshTag,
  signIn,
  signUp,
  test,
} from './helpers';

const path = '/api/v1/admin/issues';
const sources = '/api/v1/admin/sources';

test.describe('이슈 검토 (#439)', () => {
  test('주소를 변경하면 이전 승인을 거절하고 새 주소를 검토한 뒤 전송을 승인하고 철회한다', async ({
    admin,
    page,
  }) => {
    // The scheduler could run during this test. Each viewport uses its own unresolvable host.
    const expectedAccountId = await accountIdOf(admin);
    const domain = 'e2e-' + freshTag() + '.invalid';
    const fields: UpdateAllowedSourceBody = {
      expectedAccountId,
      name: '공개 자료 ' + domain,
      kind: 'official',
      method: 'rss',
      feedUrl: 'https://' + domain + '/original.xml',
      categoryId: null,
      nightCollection: false,
      expectedIntervalMinutes: 60,
    };
    const created = await admin.post(sources, { data: { ...fields, domain } });
    expect(created.status()).toBe(201);
    const { id, feedUrl } = ((await created.json()) as { data: AdminAllowedSource }).data;
    const source = sources + '/' + String(id);
    const feed = page.getByTestId('issue-feed-' + String(id));
    const action = page.getByTestId('issue-feed-action-' + String(id));
    const dialog = page.getByRole('alertdialog');
    const reason = page.getByTestId('issue-decision-reason');
    const vetted = page.getByTestId('issue-decision-vetted');
    const confirm = page.getByTestId('issue-decision-confirm');
    const submit = async (status: number, approved: boolean) => {
      const response = page.waitForResponse(
        (r) => r.url().endsWith(path + '/feeds/' + String(id)) && r.request().method() === 'PUT',
      );
      await confirm.click();
      const result = await response;
      expect(result.request().postDataJSON()).toMatchObject({ approved, vetted: approved });
      expect(result.status()).toBe(status);
      await expect(dialog).toHaveCount(0);
    };
    try {
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto('/admin/markets');
      await page
        .getByTestId('admin-nav')
        .getByRole('link', { name: copy.adminNavIssues, exact: true })
        .click();
      await expect(page).toHaveURL(/\/admin\/issues$/);
      await expect(page.getByTestId('admin-issue-feeds')).toContainText(copy.adminIssueFeedsHint);
      await expect(feed).toContainText(copy.adminIssueNotApproved);
      await expect(action).toHaveText(copy.adminIssueApprove);
      await action.click();
      await expect(dialog).toContainText(feedUrl!);
      await expect(vetted).toContainText(copy.adminIssueVetted);
      await expect(vetted.locator('input')).not.toBeChecked();
      await reason.fill('공개 자료 범위 확인');
      await expect(confirm).toBeDisabled();
      await vetted.click();
      await expect(confirm).toBeEnabled();
      await vetted.click();
      await expect(confirm).toBeDisabled();
      await vetted.click();

      // A second session edits the source while the old confirmation is open.
      const nextUrl = 'https://' + domain + '/public.xml?section=education';
      const changed = await admin.put(source, { data: { ...fields, feedUrl: nextUrl } });
      expect(changed.status()).toBe(200);
      await submit(409, true);
      await expect(feed).toContainText(nextUrl);
      await expect(feed).toContainText(copy.adminIssueNotApproved);
      await expectNoSideScroll(page);

      await action.click();
      await expect(dialog).toContainText(nextUrl);
      await expect(reason).toHaveValue('');
      await expect(vetted.locator('input')).not.toBeChecked();
      await vetted.click();
      await expect(confirm).toBeDisabled();
      await reason.fill('새 주소의 자료 공개 범위 재확인');
      await submit(204, true);
      await expect(feed).toContainText(copy.adminIssueApproved);
      await page.reload();
      await expect(action).toHaveText(copy.adminIssueRevoke);
      await action.click();
      await expect(dialog).toContainText(nextUrl);
      await expect(vetted).toHaveCount(0);
      await expect(confirm).toBeDisabled();
      await reason.fill('자료 제공 중단');
      await submit(204, false);
      await expect(feed).toContainText(copy.adminIssueNotApproved);
      const current = await admin.get(path);
      expect(current.status()).toBe(200);
      const { feeds } = ((await current.json()) as { data: AdminIssueQueue }).data;
      expect(feeds.find((row) => row.id === id)).toMatchObject({
        feedUrl: nextUrl,
        approvalId: null,
      });
    } finally {
      const off = await admin.put(source + '/enabled', {
        data: { expectedAccountId, enabled: false },
      });
      expect(off.status()).toBe(200);
    }
  });

  test('4등급 이슈의 근거와 분류 생략 사유를 확인하고 사유를 남겨 초안 대상으로 지정한다', async ({
    admin,
    page,
  }) => {
    // There is no admin endpoint for inserting issue evidence. Simulate the queue and
    // promotion only, keeping authentication, navigation and the decision form real.
    const expectedAccountId = await accountIdOf(admin);
    const item = {
      id: '702bc974-d0fb-4b22-a57b-d255faa603c8',
      title: '새 학사 일정 발표',
      sourceName: '교육 기관',
      url: 'https://education.invalid/articles/1',
      publishedAt: '2026-12-14T22:05:00.000Z',
      collectedAt: '2026-12-14T23:15:00.000Z',
      classification: 'skipped_unapproved',
    };
    const issue: IssueSummary = {
      id: 'a9db2394-8784-4405-b70b-a37655013ba0',
      title: '학사 일정 조정',
      grade: 4,
      independent: 1,
      reports: 25,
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
      evidence: [
        ...Array.from({ length: 20 }, (_, i) => ({
          ...item,
          id: randomUUID(),
          title: '학사 일정 후속 보도 ' + String(i + 1),
          url: 'https://education.invalid/reports/' + String(i + 1),
        })),
        item,
      ],
    };
    const newer = Array.from({ length: 30 }, (_, i) => ({
      ...issue,
      id: randomUUID(),
      title: '최근 이슈 ' + String(i + 1),
      reports: 1,
      evidence: [{ ...item, id: randomUUID() }],
    }));
    const promote = path + '/' + issue.id + '/promote';
    await page.route(
      (url) => url.pathname === path,
      (route) => {
        const offset = new URL(route.request().url()).searchParams.get('offset');
        const data: AdminIssueQueue = {
          issues: offset === '0' ? newer : offset === '30' ? [issue] : [],
          hasMore: offset === '0',
          feeds: [],
        };
        return route.fulfill({ json: { data } });
      },
    );
    await page.route('**' + promote, (route) => {
      // Older evidence arrived outside the visible subset while the dialog was open.
      if (issue.reports === 25) {
        issue.reports++;
        return route.fulfill({
          status: 409,
          json: { error: { code: 'ISSUE_TRIAGE_CONFLICT', message: 'changed' } },
        });
      }
      issue.eligible = true;
      issue.promoted = true;
      return route.fulfill({ status: 204 });
    });
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/issues');
    const card = page.getByTestId('admin-issue-' + issue.id);
    const next = page.getByTestId('issue-next');
    const previous = page.getByTestId('issue-previous');
    await expect(previous).toBeDisabled();
    await next.click();
    await expect(next).toBeDisabled();
    await expect(previous).toBeEnabled();
    await expect(card).toContainText('전체 보도 25건 중 21건만 표시합니다.');
    await expect(card).toContainText(copy.adminIssueGradeInsufficient);
    await expect(card).toContainText(copy.adminIssueNeedsReview);
    await card.locator('summary').click();
    const evidence = page.getByTestId('issue-evidence-' + item.id);
    const link = evidence.getByRole('link', { name: item.title });
    await expect(link).toHaveAttribute('href', item.url);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(evidence).toContainText(item.sourceName);
    await expect(evidence).toContainText(copy.adminIssueUnapproved);
    await expect(evidence).toContainText('오전 7:05');
    await expect(evidence).toContainText('오전 8:15');
    await expectNoSideScroll(page);

    const action = page.getByTestId('issue-promote-' + issue.id);
    await action.click();
    const dialog = page.getByRole('alertdialog', { name: copy.adminIssuePromote });
    await expect(dialog).toContainText(copy.adminIssuePromoteHint);
    await expect(dialog).toContainText('전체 보도 25건 중 21건만 표시합니다.');
    const reason = page.getByTestId('issue-decision-reason');
    const confirm = page.getByTestId('issue-decision-confirm');
    await expect(confirm).toBeDisabled();
    await reason.fill(item.url);
    await expect(dialog).toContainText(copy.adminIssueBadReason);
    await expect(confirm).toBeDisabled();
    const decision = '기관 발표 일정 직접 확인';
    const submit = async (expectedReports: number) => {
      await reason.fill(decision);
      const submitted = page.waitForRequest(
        (r) => r.url().endsWith(promote) && r.method() === 'POST',
      );
      await confirm.click();
      expect((await submitted).postDataJSON()).toEqual({
        expectedAccountId,
        expectedReports,
        reason: decision,
      });
      await expect(dialog).toHaveCount(0);
    };
    await submit(25);
    await expect(card).toContainText('전체 보도 26건 중 21건만 표시합니다.');
    await action.click();
    await expect(reason).toHaveValue('');
    await expect(confirm).toBeDisabled();
    await submit(26);
    await expect(card).toContainText(copy.adminIssuePromoted);
    await expect(card).toContainText(copy.adminIssueEligible);
    await expect(action).toHaveCount(0);
    await previous.click();
    await expect(previous).toBeDisabled();
    await expect(card).toHaveCount(0);
  });

  test('회원은 이슈 화면과 목록을 볼 수 없다', async ({ page }) => {
    await signUp(page, freshEmail());
    await page.goto('/admin/issues');
    await expect(page).toHaveURL('/');
    await expect(page.getByTestId('admin-issues')).toHaveCount(0);
    expect((await page.request.get(path)).status()).toBe(403);
  });
});
