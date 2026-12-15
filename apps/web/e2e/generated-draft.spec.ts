import { randomUUID } from 'node:crypto';
import type { APIRequestContext } from '@playwright/test';
import {
  type AdminIssueQueue,
  type AdminMarket,
  type GeneratedDraft,
  REVIEW_VERSION_NOT_LATEST,
} from '@buddha/shared';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  createDraftMarket,
  dataOf,
  expect,
  REVIEW_CHECKLIST,
  signIn,
  test,
} from './helpers';

// Start from a normal complete draft. Simulate the generated metadata and all generation
// and approval writes in the browser. No provider, feed, or real approval is needed.
async function fixture(admin: APIRequestContext) {
  const scheduledOpenAt = new Date(Math.floor(Date.now() / 60000) * 60000 + 3600000).toISOString();
  const { id } = await createDraftMarket(admin, { times: { scheduledOpenAt } });
  const path = `/api/v1/admin/markets/${id}`;
  const saved = await dataOf<AdminMarket>(await admin.get(path));
  const item = {
    id: randomUUID(),
    title: '겨울철 기상 관측 일정 발표',
    sourceName: '기상 관측 기관',
    url: 'https://weather.invalid/reports/1',
    publishedAt: new Date(Date.now() - 7200000).toISOString(),
    collectedAt: new Date(Date.now() - 3600000).toISOString(),
  };
  const generated: GeneratedDraft = {
    issueId: randomUUID(),
    runId: randomUUID(),
    lifecycleRevision: 0,
    state: 'draft',
    tagsPending: true,
    proposedTags: ['첫눈'],
    themeSuggestion: '겨울 날씨',
    evidence: [item],
    draftChecks: [],
  };
  return { saved, generated, item, url: '**' + path, expectedAccountId: await accountIdOf(admin) };
}

test.describe('자동 생성 초안 (#441)', () => {
  test('이슈에서 근거를 열고 초안 폐기와 다음 수집 시 재생성을 각각 확인한다', async ({
    admin,
    page,
  }) => {
    const { saved, generated, item, url, expectedAccountId } = await fixture(admin);
    const queue: AdminIssueQueue = {
      issues: [
        {
          id: generated.issueId,
          title: item.title,
          grade: 3,
          independent: 2,
          reports: 2,
          stageReview: {
            stage: 'reported',
            resultKnown: false,
            confirmed: false,
            decisionId: null,
            sameQuestionMarketIds: [],
          },
          eligible: true,
          promoted: false,
          urgent: false,
          marketId: null,
          generatedMarketId: saved.id,
          calendarEventId: null,
          latestAt: item.collectedAt,
          evidence: [{ ...item, classification: 'classified' }],
        },
      ],
      feeds: [],
      hasMore: false,
    };
    await page.route(
      (u) => u.pathname === '/api/v1/admin/issues',
      (route) => route.fulfill({ json: { data: queue } }),
    );
    await page.route(url, (route) =>
      route.fulfill({
        json: { data: { ...saved, tags: [...saved.tags, '첫눈'], generatedDraft: generated } },
      }),
    );
    const requests: unknown[] = [];
    await page.route(`${url}/draft-generation`, async (route) => {
      requests.push(route.request().postDataJSON());
      if (requests.length === 2) {
        // A different tab already requested a retry. It failed and is discarded again.
        generated.lifecycleRevision = 3;
        await route.fulfill({
          status: 400,
          json: {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'changed',
              details: [{ path: ['version'], message: REVIEW_VERSION_NOT_LATEST }],
            },
          },
        });
        return;
      }
      generated.state = requests.length === 1 ? 'discarded' : 'requested';
      generated.lifecycleRevision += 1;
      await route.fulfill({ status: 204 });
    });
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/issues');
    await page.getByTestId(`issue-generated-${generated.issueId}`).click();
    const card = page.getByTestId('market-review-evidence');
    await expect(card).toHaveAttribute('data-state', 'draft');
    await expect(page.getByTestId('market-review-screen-issue-link')).toHaveAttribute(
      'href',
      `/admin/issues/${generated.issueId}`,
    );
    const evidence = card.getByTestId(`generated-evidence-${item.id}`);
    await expect(evidence.getByRole('link', { name: item.title })).toHaveAttribute(
      'href',
      item.url,
    );
    await expect(evidence).toContainText(item.sourceName);
    await expect(evidence).toContainText(copy.adminIssuePublished);
    await expect(evidence).toContainText(copy.adminIssueCollected);
    await expect(card.getByTestId('generated-draft-tags')).toContainText('첫눈');
    await expect(card.getByTestId('generated-draft-theme')).toContainText('겨울 날씨');
    const discard = card.getByTestId('generated-draft-discard');
    const dialog = page.getByTestId('generated-draft-dialog');
    const confirm = dialog.getByTestId('generated-draft-dialog-confirm');
    const reason = dialog.getByTestId('generated-draft-reason');
    await discard.click();
    await expect(confirm).toBeDisabled();
    await dialog.getByTestId('generated-draft-dialog-cancel').click();
    await expect(dialog).toBeHidden();
    expect(requests).toHaveLength(0);
    const target = {
      expectedAccountId,
      runId: generated.runId,
      version: saved.review.contentVersion.version,
    };
    await discard.click();
    await reason.fill('관측 지점이 불명확합니다.');
    await confirm.click();
    await expect(card).toHaveAttribute('data-state', 'discarded');
    await expect(page.getByTestId('market-semantic-request')).toHaveCount(0);
    await expect(discard).toHaveCount(0);
    await page.getByTestId('market-review-screen-detail-link').click();
    await expect(page.getByTestId('market-edit-locked')).toHaveText(copy.adminGeneratedLocked);
    await expect(page.getByTestId('market-save')).toBeDisabled();
    await expect(page.getByTestId('market-review-submit')).toBeDisabled();
    await page.getByTestId('market-review-screen-link').click();
    await card.getByTestId('generated-draft-request').click();
    await expect(dialog).toContainText(copy.adminGeneratedRequestHint);
    await expect(reason).toHaveValue('');
    await expect(confirm).toBeDisabled();
    await reason.fill('다음 수집 시 재검토합니다.');
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText(copy.adminGeneratedStale)).toBeVisible();
    await expect(card).toHaveAttribute('data-lifecycle-revision', '3');
    await expect(card).toHaveAttribute('data-state', 'discarded');
    await card.getByTestId('generated-draft-request').click();
    await expect(reason).toHaveValue('');
    await expect(confirm).toBeDisabled();
    await reason.fill('추가 관측 자료가 들어오면 다시 검토합니다.');
    await confirm.click();
    await expect(card).toHaveAttribute('data-state', 'requested');
    await expect(card.getByTestId('generated-draft-request')).toHaveCount(0);
    expect(requests).toEqual([
      { ...target, lifecycleRevision: 0, action: 'discard', reason: '관측 지점이 불명확합니다.' },
      { ...target, lifecycleRevision: 1, action: 'request', reason: '다음 수집 시 재검토합니다.' },
      {
        ...target,
        lifecycleRevision: 3,
        action: 'request',
        reason: '추가 관측 자료가 들어오면 다시 검토합니다.',
      },
    ]);
  });

  test('같은 내용 버전이라도 승인할 태그가 달라지면 목록을 다시 확인한다', async ({
    admin,
    page,
  }) => {
    const { saved, generated, url, expectedAccountId } = await fixture(admin);
    const requestId = randomUUID();
    const initialTags = [...saved.tags, '첫눈'];
    const editedTags = [...saved.tags, '적설'];
    const current: AdminMarket = {
      ...saved,
      status: 'review',
      tags: initialTags,
      review: {
        ...saved.review,
        pending: {
          requestId,
          requestedAt: new Date().toISOString(),
          requestedBy: saved.review.createdBy,
        },
        validation: null,
      },
      generatedDraft: { ...generated, state: 'submitted' },
    };
    await page.route(url, (route) => route.fulfill({ json: { data: current } }));
    const requests: unknown[] = [];
    await page.route(`${url}/approve`, async (route) => {
      requests.push(route.request().postDataJSON());
      if (requests.length === 1) {
        current.tags = editedTags;
        current.generatedDraft = { ...generated, state: 'submitted', proposedTags: ['적설'] };
        await route.fulfill({
          status: 400,
          json: {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'changed',
              details: [{ path: ['version'], message: REVIEW_VERSION_NOT_LATEST }],
            },
          },
        });
        return;
      }
      current.status = 'scheduled';
      current.review.pending = null;
      current.generatedDraft = {
        ...generated,
        state: 'approved',
        tagsPending: false,
        proposedTags: [],
      };
      await route.fulfill({ json: { data: current } });
    });
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto(`/admin/markets/reviews/${saved.id}`);
    const dialog = page.getByTestId('market-review-approve-dialog');
    const tags = dialog.getByTestId('market-review-generated-tags');
    const confirm = dialog.getByTestId('market-review-approve-dialog-confirm');
    async function approve(expected: string[]) {
      await page.getByTestId('market-review-approve').click();
      await expect(tags).toContainText(expected.join(', '));
      for (const item of REVIEW_CHECKLIST)
        await dialog.getByTestId(`market-review-check-${item}`).click();
      await dialog.getByTestId('market-review-approve-reason').fill('조건과 태그를 확인했습니다.');
      await confirm.click();
    }
    await approve(initialTags);
    await expect(dialog.getByTestId('market-review-approve-dialog-refusal')).toHaveText(
      copy.adminGeneratedTagsChanged,
    );
    await expect(tags).toContainText(initialTags.join(', '));
    await expect(confirm).toBeDisabled();
    await dialog.getByTestId('market-review-approve-dialog-cancel').click();
    await expect(dialog).toBeHidden();
    await approve(editedTags);
    await expect(page.getByTestId('market-review-evidence')).toHaveAttribute(
      'data-state',
      'approved',
    );
    const target = { expectedAccountId, requestId, version: saved.review.contentVersion.version };
    expect(requests).toMatchObject([
      { ...target, generatedTags: initialTags },
      { ...target, generatedTags: editedTags },
    ]);
  });
});
