import { randomUUID } from 'node:crypto';
import type { AdminAlert, AdminMarket, DraftReview, GeneratedDraft } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  createDraftMarket,
  dataOf,
  expect,
  expectNoSideScroll,
  signIn,
  test,
} from './helpers';

const path = '/api/v1/admin/draft-reviews';

test('긴급 초안 담당 경합과 사유가 필요한 이관·해제는 공개 담당자에 영향을 주지 않는다 (#444)', async ({
  admin,
  page,
}) => {
  // Use a normal local draft. All review assignments, alerts, users and
  // generated metadata are browser fixtures. No generation or alert dispatch.
  const expectedAccountId = await accountIdOf(admin);
  const { id } = await createDraftMarket(admin);
  const marketPath = '/api/v1/admin/markets/' + id;
  const saved = await dataOf<AdminMarket>(await admin.get(marketPath));
  const draft: GeneratedDraft = {
    runId: randomUUID(),
    issueId: randomUUID(),
    state: 'draft',
    lifecycleRevision: 0,
    tagsPending: false,
    proposedTags: [],
    themeSuggestion: null,
    evidence: [],
    draftChecks: [],
  };
  const row: DraftReview = {
    marketId: id,
    title: saved.title,
    origin: { kind: 'issue', id: draft.issueId, title: '보도된 이슈' },
    urgent: true,
    status: 'draft',
    enteredAt: '2026-12-14T13:55:00.000Z',
    startedAt: null,
    targetAt: '2026-12-14T23:10:00.000Z',
    asOf: '2026-12-14T23:09:00.000Z',
    overdue: false,
    reviewer: null,
    revision: 0,
  };
  const other = { id: 'other', nickname: '먼저 검토한 관리자', isAdmin: true };
  const next = { id: 'next', nickname: '교대 관리자', isAdmin: true };
  const mine = { id: expectedAccountId, nickname: '내 검토 계정', isAdmin: true };
  const general: DraftReview = {
    ...row,
    marketId: randomUUID(),
    origin: { kind: 'series', id: randomUUID(), title: '월간 지표' },
    title: '일반 초안',
    urgent: false,
    targetAt: null,
  };
  const writes: unknown[] = [];
  await page.route('**' + marketPath, (route) =>
    route.fulfill({
      json: {
        data: {
          ...saved,
          generatedDraft: draft,
          assignedAdmin: { ...other, nickname: '공개 담당자' },
        },
      },
    }),
  );
  await page.route('**/api/v1/admin/admins', (route) =>
    route.fulfill({ json: { data: [other, next, mine] } }),
  );
  await page.route(
    (url) => url.pathname === path,
    (route) => {
      const queue = new URL(route.request().url()).searchParams.get('queue');
      return route.fulfill({
        json: { data: { reviews: queue === 'urgent' ? [row] : [general], hasMore: false } },
      });
    },
  );
  await page.route('**' + path + '/' + row.marketId, (route) => {
    if (route.request().method() === 'PUT') {
      writes.push(route.request().postDataJSON());
      row.revision++;
      if (writes.length === 1) {
        // Another administrator claimed this exact version first.
        row.reviewer = other;
        row.startedAt = row.asOf;
        return route.fulfill({
          status: 409,
          json: { error: { code: 'ISSUE_TRIAGE_CONFLICT', message: 'changed' } },
        });
      }
      row.reviewer = writes.length === 2 ? next : writes.length === 3 ? null : mine;
    }
    return route.fulfill({ json: { data: row } });
  });
  const alert: AdminAlert = {
    id: randomUUID(),
    type: 'draft_review_ready',
    eventKey: 'draft:' + id,
    urgency: 'urgent',
    createdAt: row.enteredAt,
    deliveries: [],
    params: { marketId: id },
  };
  await page.route(
    (url) => url.pathname === '/api/v1/admin/alerts',
    (route) => route.fulfill({ json: { data: [alert], meta: { nextCursor: null } } }),
  );
  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto('/admin/markets/reviews');
  const urgent = page.getByTestId('draft-row-' + row.marketId);
  await expect(urgent).toContainText(copy.adminDraftReviewUnclaimed);
  await expect(urgent).toContainText('9시간 14분 경과');
  await expect(urgent).toContainText(row.origin.title);
  await expect(page.getByTestId('draft-queue-general')).toContainText(general.title);
  await expect(page.getByTestId('draft-queue-general')).toContainText(general.origin.title);
  await expectNoSideScroll(page);
  await urgent.getByRole('link').click();
  const marker = page.getByTestId('draft-review-marker');
  const owner = page.getByTestId('market-operations-assigned-admin-value');
  await expect(owner).toHaveText('공개 담당자');
  const start = page.getByTestId('draft-review-start');
  await expect(start).toBeEnabled();
  expect(writes).toHaveLength(0);
  await start.click();
  await expect(marker).toContainText(other.nickname);
  await expect(start).toHaveCount(0);
  await expectNoSideScroll(page);
  const reason = page.getByTestId('draft-review-reason');
  const confirm = page.getByTestId('draft-review-dialog-confirm');
  await page.getByTestId('draft-review-transfer').click();
  await expect(confirm).toBeDisabled();
  await page.getByTestId('draft-review-pick').selectOption(next.id);
  await expect(confirm).toBeDisabled();
  await reason.fill('교대 시간');
  await confirm.click();
  await expect(marker).toContainText(next.nickname);
  await page.getByTestId('draft-review-release').click();
  await expect(confirm).toBeDisabled();
  await reason.fill('담당 해제 요청');
  await confirm.click();
  await expect(start).toBeEnabled();
  await start.click();
  await expect(marker).toContainText(mine.nickname);
  await expect(owner).toHaveText('공개 담당자');
  expect(writes).toEqual([
    { action: 'start', expectedRevision: 0, expectedAccountId },
    {
      action: 'transfer',
      expectedRevision: 1,
      expectedAccountId,
      reviewerId: next.id,
      reason: '교대 시간',
    },
    { action: 'release', expectedRevision: 2, expectedAccountId, reason: '담당 해제 요청' },
    { action: 'start', expectedRevision: 3, expectedAccountId },
  ]);
  await page.goto('/admin/alerts');
  const link = page.getByTestId('admin-alert-draft-review');
  await expect(link).toHaveAttribute('href', '/admin/markets/reviews/' + id);
  await link.click();
  await expect(marker).toContainText(mine.nickname);
  expect(writes).toHaveLength(4);
});
