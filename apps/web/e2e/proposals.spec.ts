import {
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type Page,
} from '@playwright/test';
import type { AdminMarket, Me, Proposal } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  createOpenMarket,
  DEFAULT_JUDGEMENT_TIME_ZONE,
  E2E_PASSWORD,
  E2E_TREE,
  expect,
  fillTimeInputs,
  freshEmail,
  freshTag,
  logOut,
  marketCategoryOf,
  meOf,
  nextMeRead,
  openClosure,
  openThroughReview,
  openSetPassword,
  ruleItemsFor,
  setFirstPassword,
  signIn,
  signUp,
  swapCookieUnderScreen,
  switchAccountUnderScreen,
  switchMeBeforeSession,
  test,
  timesFor,
  setMarketLiquidity,
} from './helpers';

/**
 * 시장 제안 (#77, ADR-0089; owner decisions in ADR-0069 decision 4, the #77 rows, and decision 7):
 * a member proposes a market from the explore home's 시장 제안하기 and follows it in 내 제안 (a MY
 * sub-page linked from the summary and 설정, no tab of its own); an operator starts the review and
 * adopts it with a draft made from it — the member sees 채택 and the memo, and the market's link
 * only once the market is public. Another proposal is rejected as a 중복 with the existing market,
 * whose link the member sees with the reason and the explanation; a 접수 proposal is retracted (철회)
 * and a 검토 one cannot be; the fourth proposal in 24 hours is refused (the limit counts the
 * retracted and rejected ones). A proposal adopted with no market takes one later, once (owner
 * decision 2026-10-19): an existing draft market picked by title, whose link the member sees once
 * it opens. The search's no-results screen leads a visitor to the login and back to the form.
 *
 * Restacked onto #184's chain (ADR-0089 결과 5): a writing restriction refuses the form with its end
 * and the way to 조치·신고 내역 while the 철회 stays open (#185·#139); an account with steps of its
 * onboarding left — a new one, or one a terms revision sent back to agree again — opens 내 제안 and
 * takes a 접수 proposal back, while its 시장 제안하기 still meets the gate (owner decision
 * 2026-10-20); and a member whose 탈퇴 screen (#140) said, only once a proposal of theirs was 접수,
 * that the operators process it as it is and that they will not see it (owner decision 2026-10-24)
 * closes the account and stays on the operators' screens as '탈퇴한 사용자', the proposal reviewed
 * all the same.
 *
 * 내 제안 keeps its rows when a 더 보기 fails and says so above the button (owner decision 2026-10-20
 * 7, ADR-0075 5-14 — as every 더 보기 list, restacked onto #47), its pages shaped here.
 *
 * A tab whose account switched to another while it showed the form or 내 제안 proposes and
 * retracts nothing for either: the submit and the 철회 name the account the screen was drawn for
 * and are refused — and when that refusal is what draws the form again for the other account, the
 * form says why; a form, or a 철회 being confirmed, whose `['me']` turned to another account before
 * the session did starts again for that one; and neither the form nor 철회 is offered before
 * `GET /me` has said whose they are (ADR-0091).
 *
 * Who may propose (onboarding, restrictions), the waiting limit, the exact edges of both limits,
 * the status machine against races and who sees what are the API's integration tests
 * (proposals.controller.test.ts, admin-proposals.controller.test.ts, private-data.test.ts).
 */

/** A server error as the API's envelope says it (discussion.spec.ts's): the client retries it twice. */
const SERVER_ERROR = {
  status: 500,
  contentType: 'application/json',
  body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Internal error' } }),
};

/** 내 제안's list (`GET /me/proposals`), and the cursor a spec puts after its first page. */
const MY_PROPOSALS_API = '/api/v1/me/proposals';
const NEXT_CURSOR = 'e2e-second-page';

/** `{ data }` out of the PLAN 7 success envelope, with the body in the message on a failure. */
async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${response.url()} -> ${String(response.status())} ${body}`).toBe(true);
  return (JSON.parse(body) as { data: T }).data;
}

/** A Korean calendar date `days` after today in Korea (`YYYY-MM-DD`), as the date input takes it. */
function koreanDateIn(days: number): string {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1_000);
  kst.setUTCDate(kst.getUTCDate() + days);
  return kst.toISOString().slice(0, 10);
}

/** The member's newest proposal (`GET /me/proposals`, newest first). */
async function newestProposal(page: Page): Promise<Proposal> {
  const items = await dataOf<Proposal[]>(await page.request.get('/api/v1/me/proposals'));
  const first = items[0];
  if (first === undefined) throw new Error('no proposal');
  return first;
}

/** A proposal straight at the API with the page's own cookie, for a spec whose subject is later. */
async function proposeThroughApi(page: Page, question: string): Promise<Proposal> {
  const me = await meOf(page.request);
  return dataOf<Proposal>(
    await page.request.post('/api/v1/me/proposals', {
      data: {
        question,
        deadline: koreanDateIn(7),
        yesCondition: `${question} — 공식 발표가 있으면 YES`,
        expectedSources: '공식 보도자료',
        expectedAccountId: me.id,
      },
    }),
  );
}

/**
 * A draft market straight at the admin API (not opened), titled with `title`: with every rule item
 * (`ruleItemsFor`, #23) and its times (`timesFor`, #22), under a category a market may be filed
 * under and with a tag, so the operators can open it later (#17).
 */
async function createDraftMarket(
  admin: APIRequestContext,
  title: string,
): Promise<{ id: string; slug: string; title: string }> {
  const { leaf: category } = await marketCategoryOf(admin);
  const tag = freshTag();
  const items = ruleItemsFor(tag);
  const closeAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1_000).toISOString();
  const draft = await dataOf<{ id: string; slug: string }>(
    await admin.post('/api/v1/admin/markets', {
      data: {
        title,
        ...items,
        categoryId: category.id,
        tags: [tag],
        imageUrl: null,
        closeAt,
        ...timesFor(closeAt, items.eventDeadline),
        slug: `e2e-${tag}`,
        assignedAdminId: await accountIdOf(admin),
        expectedAccountId: await accountIdOf(admin),
      },
    }),
  );
  await setMarketLiquidity(admin, draft.id);
  return { id: draft.id, slug: draft.slug, title };
}

/** Fills the form and submits it. */
async function fillForm(page: Page, question: string, deadline: string): Promise<void> {
  await page.getByTestId('proposal-question').fill(question);
  await page.getByTestId('proposal-deadline').fill(deadline);
  await page.getByTestId('proposal-yes-condition').fill(`${question} — 공식 발표가 있으면 YES`);
  await page.getByTestId('proposal-expected-sources').fill('공식 보도자료와 통계 누리집');
}

/** A browser signed in as the first seed admin (its fixture onboarded it). */
async function adminBrowser(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, adminAccount.email, adminAccount.password);
  return { page, close: () => context.close() };
}

/** The questions of the account's proposals (`GET /me/proposals`), as the context's cookie reads them. */
async function questionsOf(context: APIRequestContext): Promise<string[]> {
  const items = await dataOf<Proposal[]>(await context.get(MY_PROPOSALS_API));
  return items.map((row) => row.question);
}

/** Records every proposal write the page sends (`POST /me/proposals…`): its path and body. */
function proposalWrites(page: Page): { path: string; body: unknown }[] {
  const writes: { path: string; body: unknown }[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.startsWith(MY_PROPOSALS_API)) {
      writes.push({ path, body: request.postDataJSON() });
    }
  });
  return writes;
}

const item = (page: Page, id: string) => page.getByTestId(`my-proposal-${id}`);
const statusOf = (page: Page, id: string) => page.getByTestId(`my-proposal-status-${id}`);

test.describe('시장 제안', () => {
  test('제안하면 내 제안에 접수로 보이고, 운영자가 검토해 초안과 함께 채택하면 채택·메모가, 시장이 공개되면 그 링크가 보인다', async ({
    admin,
    browser,
    page,
    request,
  }) => {
    await signUp(page, freshEmail());
    const proposer = await meOf(page.request);
    const adminNickname = (await meOf(admin)).profile.nickname;

    // --- the way in: 시장 제안하기 at the bottom of the explore home, in the HTML every visitor
    // gets (ADR-0069 decision 4 #77 위치).
    const home = await (await request.get('/')).text();
    expect(home).toContain('data-testid="home-propose-market"');
    await page.goto('/');
    const entry = page.getByTestId('home-propose-market');
    await expect(entry).toContainText(copy.proposeMarketEntry);
    await entry.getByRole('link', { name: copy.proposeMarket }).click();
    await expect(page).toHaveURL('/proposals/new');

    // --- the form: the notice that a 채택 opens nothing and pays nothing (N05 §6), four required
    // fields, two optional ones, and no probability (N02 §10).
    await expect(page.getByTestId('proposal-notice')).toHaveText(copy.proposalNotice);
    const form = page.getByTestId('proposal-form');
    await expect(form.locator('input, textarea, select')).toHaveCount(6);
    await expect(form.locator('input[type="range"], input[type="number"]')).toHaveCount(0);
    // Refused before sending: the required fields left blank.
    await page.getByTestId('proposal-submit').click();
    await expect(page.getByText(copy.errProposalQuestion)).toBeVisible();
    await expect(page.getByText(copy.errProposalDeadline)).toBeVisible();

    const tag = freshTag();
    const question = `E2E 제안 ${tag}: 연말까지 발표될까?`;
    await fillForm(page, question, koreanDateIn(2));
    await page.getByTestId('proposal-background').fill('배경 설명입니다.');
    // A parent that has a sub-category — the run's own (E2E_TREE; the seed's five have none since
    // ADR-0231): a wish the form takes at either level.
    const tree = (await (await request.get('/api/v1/categories')).json()) as {
      data: { id: number; slug: string }[];
    };
    const wish = tree.data.find((row) => row.slug === E2E_TREE.top.slug);
    expect(wish, 'the global setup makes E2E_TREE').toBeDefined();
    await page.getByTestId('proposal-category').selectOption({ value: String(wish!.id) });
    await page.getByTestId('proposal-submit').click();
    await expect(page.getByText(copy.proposalSubmitted)).toBeVisible();

    // --- 내 제안: 접수, with 철회 on offer; MY's tab bar with no tab current.
    await expect(page).toHaveURL('/my/proposals');
    const proposal = await newestProposal(page);
    expect(proposal.question).toBe(question);
    await expect(statusOf(page, proposal.id)).toHaveText(copy.proposalStatusSubmitted);
    await expect(item(page, proposal.id).getByRole('heading', { level: 4 })).toHaveText(question);
    await expect(page.getByTestId(`my-proposal-retract-${proposal.id}`)).toBeVisible();
    await expect(page.getByTestId('my-proposals-notice')).toHaveText(copy.proposalNotice);
    await expect(page.getByTestId('my-tabs').locator('[aria-current="page"]')).toHaveCount(0);

    // --- linked from the MY summary and from 설정.
    await page.goto('/my');
    const preview = page.getByTestId('my-preview-proposals');
    await expect(preview.getByTestId(`my-proposal-${proposal.id}`)).toContainText(question);
    await expect(preview.getByRole('link', { name: copy.myViewAll })).toHaveAttribute(
      'href',
      '/my/proposals',
    );
    await page.goto('/my/settings');
    await expect(
      page.getByTestId('settings-proposals').getByRole('link', { name: copy.myProposalsOpen }),
    ).toHaveAttribute('href', '/my/proposals');

    const operator = await adminBrowser(browser);
    try {
      const adminPage = operator.page;
      // --- the operators' list, newest first, and the detail with the proposer.
      await adminPage.goto('/admin/proposals');
      const row = adminPage.getByTestId(`admin-proposal-${proposal.id}`);
      await expect(row).toContainText(question);
      await expect(row).toContainText(proposer.profile.nickname);
      await row.getByRole('link', { name: question }).click();
      await expect(adminPage).toHaveURL(`/admin/proposals/${proposal.id}`);
      await expect(adminPage.getByTestId('admin-proposal-proposer')).toContainText(
        proposer.profile.nickname,
      );

      // --- 검토 시작: recorded with the operator; the member's 철회 is gone.
      await adminPage.getByTestId('admin-proposal-review').click();
      await expect(adminPage.getByText(copy.adminProposalReviewStarted)).toBeVisible();
      await expect(adminPage.getByTestId('admin-proposal-status')).toHaveText(
        copy.proposalStatusReviewing,
      );
      await expect(adminPage.getByTestId('admin-proposal-record-review')).toContainText(
        adminNickname,
      );
      await page.goto('/my/proposals');
      await expect(statusOf(page, proposal.id)).toHaveText(copy.proposalStatusReviewing);
      await expect(page.getByTestId(`my-proposal-retract-${proposal.id}`)).toHaveCount(0);

      // --- 채택 with a memo and a draft made from the proposal, confirmed first (it is final).
      const memo = `좋은 제안입니다 ${tag}`;
      await adminPage.getByTestId('admin-proposal-adopt-memo').fill(memo);
      await adminPage.getByTestId('admin-proposal-adopt-market-draft').click();
      await expect(adminPage.getByTestId('admin-proposal-draft-close-at')).toBeVisible();
      // The wish is a parent that has sub-categories, where no market sits (ADR-0041): it is no
      // default, and the draft waits for a leaf — refused before anything is sent.
      await expect(adminPage.getByTestId('admin-proposal-draft-category-wish')).toContainText(
        copy.adminProposalDraftCategoryPickLeaf,
      );
      // Which line, and the blank option's label, are draftCategoryView's (unit-tested there,
      // the retired wish included — e2e hides no seed category, which other workers file under).
      await expect(adminPage.getByTestId('admin-proposal-draft-category-retired')).toHaveCount(0);
      await expect(
        adminPage.getByTestId('admin-proposal-draft-category').locator('option').first(),
      ).toHaveText(copy.adminMarketCategoryPlaceholder);
      await adminPage.getByTestId('admin-proposal-adopt-submit').click();
      await expect(
        adminPage.getByText(copy.errProposalDraftCategory, { exact: true }),
      ).toBeVisible();
      await adminPage.getByTestId('admin-proposal-draft-category').selectOption({ index: 1 });
      await adminPage.getByTestId('admin-proposal-adopt-submit').click();
      await expect(adminPage.getByText(copy.adminProposalAdoptBody)).toBeVisible();
      await expect(adminPage.getByText(copy.adminProposalAdoptDraftBody)).toBeVisible();
      await adminPage.getByTestId('admin-proposal-adopt-confirm').click();
      await expect(adminPage.getByText(copy.adminProposalAdopted)).toBeVisible();
      await expect(adminPage.getByTestId('admin-proposal-status')).toHaveText(
        copy.proposalStatusAdopted,
      );
      await expect(adminPage.getByTestId('admin-proposal-record-decided')).toContainText(
        adminNickname,
      );
      // No more moves: 채택 is final.
      await expect(adminPage.getByTestId('admin-proposal-actions')).toHaveCount(0);
      // The draft, titled with the question, still a draft: a 채택 opens nothing.
      const marketCell = adminPage.getByTestId('admin-proposal-market');
      await expect(marketCell).toContainText(question);
      await expect(marketCell).toContainText(copy.marketStatusDraft);
      const href = await marketCell.getByRole('link', { name: question }).getAttribute('href');
      const marketId = href?.split('/').pop();
      if (marketId === undefined) throw new Error('no draft link');

      // --- the member: 채택 and the memo, and no link while the market is a draft.
      await page.goto('/my/proposals');
      await expect(statusOf(page, proposal.id)).toHaveText(copy.proposalStatusAdopted);
      await expect(page.getByTestId(`my-proposal-memo-${proposal.id}`)).toHaveText(memo);
      await expect(page.getByTestId(`my-proposal-market-${proposal.id}`)).toHaveCount(0);

      // --- the operators open the market through its own steps; then the member sees its link.
      // A 채택's draft takes the question as its title, the 배경 설명 as its 배경, the YES 조건 as
      // its own and the 예상 출처 as its 1차 출처's name with no address (#23, ADR-0097), and the
      // proposal's date as its close (00:00 KST that day) and as nothing else — no 사건 기한, no
      // other time and no 판정 기준 시간대 (#22, ADR-0098); the rest of the rule items (#400's and
      // #401's 근거 링크 too: a 채택 is an admin's draft, a new path — ADR-0221), that address, the
      // tags (#17), the times and the 담당 관리자 (#401, ADR-0222) are those steps, before the
      // review (#78).
      const adopted = await dataOf<AdminMarket>(
        await admin.get(`/api/v1/admin/markets/${marketId}`),
      );
      expect(adopted.description).toBe('배경 설명입니다.');
      expect(adopted.yesCondition).toBe(`${question} — 공식 발표가 있으면 YES`);
      expect(adopted.primarySource).toEqual({ name: '공식 보도자료와 통계 누리집', url: '' });
      expect(adopted.eventDeadline).toBeNull();
      expect(adopted.missingOpenItems).toEqual([
        'backgroundLinks',
        'yesExplanation',
        'noExplanation',
        'noCondition',
        'eventDeadline',
        'primarySource',
        'judgementAsOf',
        'longDelayDays',
        'delayHandling',
        // No scheduled open: a draft's choice since #404 (ADR-0226; M15-D11).
        'scheduledJudgementAt',
        'judgementTimeZone',
        'tags',
        'liquidity',
        'assignedAdmin',
      ]);
      expect(adopted).toMatchObject({
        scheduledOpenAt: null,
        scheduledAnnouncementAt: null,
        scheduledJudgementAt: null,
        judgementTimeZone: null,
      });
      await setMarketLiquidity(admin, marketId);
      const items = ruleItemsFor(tag);
      const filled = await dataOf<AdminMarket>(
        await admin.patch(`/api/v1/admin/markets/${marketId}`, {
          data: {
            backgroundLinks: items.backgroundLinks,
            yesExplanation: items.yesExplanation,
            noExplanation: items.noExplanation,
            noCondition: items.noCondition,
            eventDeadline: items.eventDeadline,
            primarySource: { name: '공식 보도자료와 통계 누리집', url: items.primarySource?.url },
            judgementAsOf: items.judgementAsOf,
            longDelayDays: items.longDelayDays,
            delayHandling: items.delayHandling,
            tags: [tag],
            // An ASCII address before it goes public: `/markets/[slug]` does not reach the slug
            // made from the Korean question yet (a defect apart from #23).
            slug: `e2e-${tag}`,
            assignedAdminId: await accountIdOf(admin),
            expectedAccountId: await accountIdOf(admin),
          },
        }),
      );
      expect(filled.tags).toEqual([tag]);
      expect(filled.missingOpenItems).toEqual(['scheduledJudgementAt', 'judgementTimeZone']);

      // --- the times, on the draft's own screen: the zone shows Asia/Seoul pre-filled (#172 item
      // 11), and the operator fills only the scheduled open and judgement — the save sends the
      // zone with them, which confirms it. 검수 제출 is on then, and the review opens it: the
      // operator who adopted it submits, the second admin approves past its scheduled open (#21).
      await adminPage.goto(`/admin/markets/${marketId}`);
      await expect(adminPage.getByTestId('market-judgement-time-zone')).toHaveValue(
        DEFAULT_JUDGEMENT_TIME_ZONE,
      );
      const times = timesFor(filled.closeAt, filled.eventDeadline);
      await fillTimeInputs(adminPage, { ...times, judgementTimeZone: null });
      const saved = adminPage.waitForRequest(
        (sent) =>
          sent.method() === 'PATCH' &&
          new URL(sent.url()).pathname === `/api/v1/admin/markets/${marketId}`,
      );
      await adminPage.getByTestId('market-save').click();
      expect((await saved).postDataJSON()).toEqual({
        scheduledOpenAt: times.scheduledOpenAt,
        scheduledJudgementAt: times.scheduledJudgementAt,
        judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
        expectedAccountId: await accountIdOf(admin),
      });
      await expect(adminPage.getByText(copy.adminMarketSaved)).toBeVisible();
      await expect(adminPage.getByTestId('market-open-items')).toHaveCount(0);
      await expect(adminPage.getByTestId('market-review-submit')).toBeEnabled();
      const opened = await openThroughReview(admin, marketId);
      await adminPage.reload();
      await expect(adminPage.getByTestId('market-detail-status')).toHaveText(copy.marketStatusOpen);
      await page.reload();
      const link = page.getByTestId(`my-proposal-market-${proposal.id}`);
      await expect(link).toHaveText(question);
      await expect(link).toHaveAttribute('href', `/markets/${opened.slug}`);
      await link.click();
      await expect(page).toHaveURL(`/markets/${opened.slug}`);
      // The market never names who proposed it (ADR-0069 decision 4 #77 공개 범위).
      const detail = await (await request.get(`/markets/${opened.slug}`)).text();
      expect(detail).toContain(question);
      expect(detail).not.toContain(proposer.profile.nickname);
    } finally {
      await operator.close();
    }
  });

  test('중복 반려는 사유·설명과 기존 시장 링크가 보이고, 접수 제안은 철회되며 검토 중인 제안은 철회할 수 없고, 24시간에 넷째 제안은 거절된다', async ({
    admin,
    browser,
    page,
  }) => {
    const group = freshTag();
    const existing = await createOpenMarket(admin, { group });
    await signUp(page, freshEmail());
    const rejected = await proposeThroughApi(page, `E2E 중복 ${group}`);
    const retracted = await proposeThroughApi(page, `E2E 철회 ${group}`);
    const reviewing = await proposeThroughApi(page, `E2E 검토 ${group}`);
    await dataOf(
      await admin.post(`/api/v1/admin/proposals/${reviewing.id}/review`, {
        data: { expectedAccountId: await accountIdOf(admin) },
      }),
    );

    // --- the operator rejects one as a 중복, naming the existing market found by its title.
    const explanation = `같은 조건의 시장이 이미 열려 있습니다 ${group}`;
    const operator = await adminBrowser(browser);
    try {
      const adminPage = operator.page;
      await adminPage.goto(`/admin/proposals/${rejected.id}`);
      await adminPage.getByTestId('admin-proposal-reject-reason').selectOption('duplicate');
      await adminPage.getByTestId('admin-proposal-reject-explanation').fill(explanation);
      // A 중복 needs its market: refused until one is picked.
      await adminPage.getByTestId('admin-proposal-reject-submit').click();
      await expect(adminPage.getByText(copy.errProposalDuplicateMarket)).toBeVisible();
      await adminPage.getByTestId('admin-proposal-reject-picker-input').fill(existing.tag);
      await adminPage.getByTestId('admin-proposal-reject-picker-submit').click();
      await adminPage.getByTestId(`admin-proposal-reject-picker-pick-${existing.id}`).click();
      await expect(adminPage.getByTestId('admin-proposal-reject-picker-picked')).toContainText(
        existing.title,
      );
      await adminPage.getByTestId('admin-proposal-reject-submit').click();
      await expect(adminPage.getByText(copy.adminProposalRejectBody)).toBeVisible();
      await adminPage.getByTestId('admin-proposal-reject-confirm').click();
      await expect(adminPage.getByText(copy.adminProposalRejected)).toBeVisible();
      await expect(adminPage.getByTestId('admin-proposal-status')).toHaveText(
        copy.proposalStatusRejected,
      );
      await expect(adminPage.getByTestId('admin-proposal-result')).toContainText(explanation);
    } finally {
      await operator.close();
    }

    // --- the member: the reason, the explanation and the existing market's link.
    await page.goto('/my/proposals');
    await expect(statusOf(page, rejected.id)).toHaveText(copy.proposalStatusRejected);
    await expect(page.getByTestId(`my-proposal-reason-${rejected.id}`)).toHaveText(
      copy.proposalReasonDuplicate,
    );
    await expect(page.getByTestId(`my-proposal-explanation-${rejected.id}`)).toHaveText(
      explanation,
    );
    await expect(page.getByTestId(`my-proposal-duplicate-${rejected.id}`)).toHaveAttribute(
      'href',
      `/markets/${existing.slug}`,
    );
    // Final: no 철회 on a 반려 nor on a proposal under review.
    await expect(page.getByTestId(`my-proposal-retract-${rejected.id}`)).toHaveCount(0);
    await expect(statusOf(page, reviewing.id)).toHaveText(copy.proposalStatusReviewing);
    await expect(page.getByTestId(`my-proposal-retract-${reviewing.id}`)).toHaveCount(0);

    // --- 철회 of the 접수 one, behind its confirmation.
    await page.getByTestId(`my-proposal-retract-${retracted.id}`).click();
    await expect(page.getByText(copy.proposalRetractBody)).toBeVisible();
    await page.getByTestId('my-proposal-retract-confirm').click();
    await expect(page.getByText(copy.proposalRetracted)).toBeVisible();
    await expect(statusOf(page, retracted.id)).toHaveText(copy.proposalStatusRetracted);
    await expect(page.getByTestId(`my-proposal-retract-${retracted.id}`)).toHaveCount(0);

    // --- three in 24 hours, the retracted and the rejected one counted: the fourth is refused.
    await page.goto('/proposals/new');
    await fillForm(page, `E2E 넷째 ${group}`, koreanDateIn(3));
    await page.getByTestId('proposal-submit').click();
    await expect(page.getByTestId('proposal-form-error')).toContainText(copy.errProposalDailyLimit);
    await expect(page).toHaveURL('/proposals/new');
    const items = await dataOf<Proposal[]>(await page.request.get('/api/v1/me/proposals'));
    expect(items).toHaveLength(3);
  });

  test('시장 없이 채택한 제안에는 나중에 한 번 시장을 연결하고, 그 시장이 공개되면 제안자가 링크를 본다', async ({
    admin,
    browser,
    page,
  }) => {
    const group = freshTag();
    await signUp(page, freshEmail());
    const proposal = await proposeThroughApi(page, `E2E 나중 연결 ${group}`);
    await dataOf(
      await admin.post(`/api/v1/admin/proposals/${proposal.id}/review`, {
        data: { expectedAccountId: await accountIdOf(admin) },
      }),
    );
    const draft = await createDraftMarket(admin, `E2E 초안 ${group}`);
    const adminNickname = (await meOf(admin)).profile.nickname;

    const operator = await adminBrowser(browser);
    try {
      const adminPage = operator.page;
      await adminPage.goto(`/admin/proposals/${proposal.id}`);
      // --- 채택 with no market (the form's first choice), confirmed.
      await adminPage.getByTestId('admin-proposal-adopt-submit').click();
      await adminPage.getByTestId('admin-proposal-adopt-confirm').click();
      await expect(adminPage.getByText(copy.adminProposalAdopted)).toBeVisible();
      await expect(adminPage.getByTestId('admin-proposal-market')).toContainText(
        copy.adminProposalNoMarket,
      );

      // --- 시장 연결, on offer for a 채택 with no market (owner decision 2026-10-19): an existing
      // market, a draft here, picked by its title — refused until one is picked.
      const form = adminPage.getByTestId('admin-proposal-link');
      await expect(form).toContainText(copy.adminProposalLinkHint);
      await adminPage.getByTestId('admin-proposal-link-submit').click();
      await expect(adminPage.getByText(copy.errProposalExistingMarket)).toBeVisible();
      await adminPage.getByTestId('admin-proposal-link-picker-input').fill(group);
      await adminPage.getByTestId('admin-proposal-link-picker-submit').click();
      await adminPage.getByTestId(`admin-proposal-link-picker-pick-${draft.id}`).click();
      await expect(adminPage.getByTestId('admin-proposal-link-picker-picked')).toContainText(
        draft.title,
      );
      await adminPage.getByTestId('admin-proposal-link-submit').click();
      await expect(adminPage.getByText(copy.adminProposalLinkBody)).toBeVisible();
      await adminPage.getByTestId('admin-proposal-link-confirm').click();
      await expect(adminPage.getByText(copy.adminProposalLinked)).toBeVisible();

      // --- still 채택, the link kept with its operator, and no second link: it is once.
      await expect(adminPage.getByTestId('admin-proposal-status')).toHaveText(
        copy.proposalStatusAdopted,
      );
      await expect(adminPage.getByTestId('admin-proposal-record-linked')).toContainText(
        adminNickname,
      );
      const marketCell = adminPage.getByTestId('admin-proposal-market');
      await expect(marketCell).toContainText(draft.title);
      await expect(marketCell).toContainText(copy.marketStatusDraft);
      await expect(adminPage.getByTestId('admin-proposal-actions')).toHaveCount(0);
    } finally {
      await operator.close();
    }

    // --- the member: 채택, and no link while the market is a draft.
    await page.goto('/my/proposals');
    await expect(statusOf(page, proposal.id)).toHaveText(copy.proposalStatusAdopted);
    await expect(page.getByTestId(`my-proposal-market-${proposal.id}`)).toHaveCount(0);

    // --- once the operators open it through the review (#21), its link.
    const opened = await openThroughReview(admin, draft.id);
    await page.reload();
    const link = page.getByTestId(`my-proposal-market-${proposal.id}`);
    await expect(link).toHaveText(draft.title);
    await expect(link).toHaveAttribute('href', `/markets/${opened.slug}`);
  });

  test('검색 결과가 없으면 시장 제안하기가 있고, 로그인하지 않은 방문자는 로그인한 뒤 양식으로 온다', async ({
    page,
  }) => {
    const email = freshEmail();
    await signUp(page, email);
    await logOut(page);

    await page.goto(`/search?q=${freshTag()}`);
    await expect(page.getByTestId('markets-empty')).toHaveText(copy.marketsSearchEmpty);
    const entry = page.getByTestId('search-propose-market');
    await expect(entry).toContainText(copy.proposeMarketEntry);
    await entry.getByRole('link', { name: copy.proposeMarket }).click();
    await expect(page).toHaveURL('/login?next=%2Fproposals%2Fnew');

    await page.getByLabel(copy.email).fill(email);
    await page.getByLabel(copy.password, { exact: true }).fill(E2E_PASSWORD);
    await page.getByRole('button', { name: copy.loginWithEmail }).click();
    await expect(page).toHaveURL('/proposals/new');
    await expect(page.getByTestId('proposal-form')).toBeVisible();

    // 내 제안 is behind MY's own gate.
    await logOut(page);
    await page.goto('/my/proposals');
    await expect(page).toHaveURL('/login?next=%2Fmy%2Fproposals');
  });
  test('작성 제한 중에는 양식이 끝나는 때와 조치·신고 내역 링크로 거절하고, 접수 제안의 철회는 그대로 된다', async ({
    admin,
    page,
  }) => {
    const group = freshTag();
    await signUp(page, freshEmail());
    const waiting = await proposeThroughApi(page, `E2E 제한 전 ${group}`);
    const me = await meOf(page.request);
    // An operator's one-day writing restriction (#185), straight at the admin API.
    const operatorId = (await meOf(admin)).id;
    await dataOf(
      await admin.post(`/api/v1/admin/moderation/users/${me.id}/writing-restriction`, {
        data: { reason: 'spam', note: null, days: 1, subject: null, expectedAccountId: operatorId },
      }),
    );

    // The form refuses a new proposal (ADR-0069 decision 4 #77 자격): which restriction, until when,
    // and the way to 조치·신고 내역 under it — no appeal sentence (owner decision 2026-10-22 evening).
    await page.goto('/proposals/new');
    await fillForm(page, `E2E 제한 중 ${group}`, koreanDateIn(5));
    await page.getByTestId('proposal-submit').click();
    const refusal = page.getByTestId('proposal-form-error');
    await expect(refusal).toContainText(copy.errRestrictedProposal);
    await expect(refusal).toContainText(copy.restrictionUntil);
    await expect(refusal.getByTestId('restricted-moderation-link')).toHaveAttribute(
      'href',
      '/my/moderation',
    );
    await expect(refusal).not.toContainText('이의');
    await expect(page).toHaveURL('/proposals/new');

    // The 접수 one is still taken back (#45-12: one's own, under a restriction too).
    await page.goto('/my/proposals');
    await page.getByTestId(`my-proposal-retract-${waiting.id}`).click();
    await page.getByTestId('my-proposal-retract-confirm').click();
    await expect(page.getByText(copy.proposalRetracted)).toBeVisible();
    await expect(statusOf(page, waiting.id)).toHaveText(copy.proposalStatusRetracted);
    const items = await dataOf<Proposal[]>(await page.request.get('/api/v1/me/proposals'));
    expect(items.map((row) => row.id)).toEqual([waiting.id]);
  });

  test('온보딩을 마치지 않은 계정도 재동의만 남은 계정도 내 제안을 열고 접수 제안을 철회하며, 시장 제안하기는 온보딩으로 보낸다', async ({
    page,
  }) => {
    // A new account with every step left (owner decision 2026-10-20): 내 제안 opens — empty, as an
    // account that never finished has proposed nothing — and 시장 제안하기 meets the gate.
    await openSetPassword(page, freshEmail());
    await setFirstPassword(page);
    await expect(page).toHaveURL('/onboarding');
    await page.goto('/my/proposals');
    await expect(page.getByTestId('my-proposals-empty')).toBeVisible();
    await expect(page).toHaveURL('/my/proposals');
    await page.getByTestId('my-proposals-new').click();
    await expect(page).toHaveURL('/onboarding?next=%2Fproposals%2Fnew');
    // Signed out by dropping the cookie: MY's 로그아웃 is behind the gate for this account.
    await page.context().clearCookies();

    // A member a revision of the terms sent back to agree again (#57-5): its 접수 proposal from
    // before. `GET /me` says the re-consent, as onboarding.spec.ts makes it — the server's own
    // onboarding stays done, and the 철회 asks it nothing anyway (owner decision 2026-10-19).
    const group = freshTag();
    await signUp(page, freshEmail());
    const waiting = await proposeThroughApi(page, `E2E 재동의 ${group}`);
    await page.route('**/api/v1/me', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const body = (await response.json()) as { data: Me };
      body.data.onboarding = {
        ...body.data.onboarding,
        consent: false,
        completed: false,
        nextStep: 'consent',
      };
      await route.fulfill({ response, json: body });
    });
    // The rest of MY is gated as before.
    await page.goto('/my');
    await expect(page).toHaveURL('/onboarding?next=%2Fmy');
    await page.goto('/my/proposals');
    await expect(statusOf(page, waiting.id)).toHaveText(copy.proposalStatusSubmitted);
    await expect(page).toHaveURL('/my/proposals');
    await page.getByTestId(`my-proposal-retract-${waiting.id}`).click();
    await page.getByTestId('my-proposal-retract-confirm').click();
    await expect(page.getByText(copy.proposalRetracted)).toBeVisible();
    await expect(statusOf(page, waiting.id)).toHaveText(copy.proposalStatusRetracted);
    await page.getByTestId('my-proposals-new').click();
    await expect(page).toHaveURL('/onboarding?next=%2Fproposals%2Fnew');
  });

  test('접수 제안이 있는 회원의 탈퇴 화면만 운영자가 그대로 처리하며 탈퇴한 뒤에는 볼 수 없다고 말하고, 탈퇴한 회원의 제안은 운영자 화면에 탈퇴한 사용자로 남고 그대로 검토된다', async ({
    browser,
    page,
  }) => {
    const group = freshTag();
    await signUp(page, freshEmail());
    // Nothing proposed: the 탈퇴 screen (#140) says nothing of proposals (owner decision
    // 2026-10-24, ADR-0089).
    await openClosure(page);
    await expect(page.getByTestId('closure-kept')).toHaveText(copy.closureKept);
    await expect(page.getByTestId('closure-proposals')).toHaveCount(0);

    // A 접수 proposal: the line, right under what stays (ADR-0089 7-34), and the start Coin's
    // line after it — the global setup gives this database a start Coin, so the account was paid
    // one at the nickname step (#116, ADR-0109) — then the privacy policy's, last (ADR-0203).
    const waiting = await proposeThroughApi(page, `E2E 탈퇴 ${group}`);
    await openClosure(page);
    await expect(page.getByTestId('closure-proposals')).toHaveText(copy.closureProposals);
    await expect(page.getByTestId('closure-start-grant')).toHaveText(copy.closureStartGrant);
    const lines = page.getByTestId('closure-deleted').locator('xpath=../*');
    expect(
      await lines.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-testid'))),
    ).toEqual([
      'closure-deleted',
      'closure-phone-records',
      'closure-kept',
      'closure-proposals',
      'closure-start-grant',
      'closure-privacy-pointer',
    ]);

    // It refuses nothing (ADR-0069 decision 4 #140): closed on the screen, home and signed out.
    await expect(page.getByTestId('closure-blocked')).toHaveCount(0);
    await page.getByTestId('closure-confirmation').fill('탈퇴');
    const answer = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/v1/me/closure',
    );
    await page.getByTestId('closure-submit').click();
    const closed = await answer;
    expect(closed.status(), await closed.text()).toBe(200);
    await expect(page).toHaveURL('/');
    expect((await page.request.get('/api/v1/me')).status()).toBe(401);

    const operator = await adminBrowser(browser);
    try {
      const adminPage = operator.page;
      await adminPage.goto('/admin/proposals');
      const row = adminPage.getByTestId(`admin-proposal-${waiting.id}`);
      await expect(row).toContainText(`${copy.adminProposalProposer} ${copy.postAuthorFormer}`);
      await row.getByRole('link', { name: waiting.question }).click();
      await expect(adminPage).toHaveURL(`/admin/proposals/${waiting.id}`);
      // The DataList item: its label, then the name.
      await expect(adminPage.getByTestId('admin-proposal-proposer')).toHaveText(
        `${copy.adminProposalProposer}${copy.postAuthorFormer}`,
      );
      // ADR-0069 decision 4 #140 «처리 중인 … 제안: 그대로 검토하고 결과를 기록한다».
      await adminPage.getByTestId('admin-proposal-review').click();
      await expect(adminPage.getByTestId('admin-proposal-status')).toHaveText(
        copy.proposalStatusReviewing,
      );
      await expect(adminPage.getByTestId('admin-proposal-record')).toContainText(
        copy.postAuthorFormer,
      );
    } finally {
      await operator.close();
    }
  });

  test('내 제안의 더 보기가 실패하면 읽은 제안은 남고 그 버튼 위에 오류를 보인다', async ({
    page,
  }) => {
    await signUp(page, freshEmail());
    const proposal = await proposeThroughApi(page, `E2E 제안 더 보기 ${freshTag()}`);
    // The first page as the API answers it, with a cursor after it — one 더 보기 to press —, and
    // the page after it refused.
    const isList = (url: URL) => url.pathname === MY_PROPOSALS_API;
    const isNextPage = (url: URL) => isList(url) && url.searchParams.get('cursor') === NEXT_CURSOR;
    await page.route(isList, async (route) => {
      if (isNextPage(new URL(route.request().url()))) return route.fulfill(SERVER_ERROR);
      const response = await route.fetch();
      const body = (await response.json()) as { meta: Record<string, unknown> };
      return route.fulfill({
        response,
        json: { ...body, meta: { ...body.meta, nextCursor: NEXT_CURSOR } },
      });
    });
    await page.goto('/my/proposals');
    await expect(item(page, proposal.id)).toBeVisible();
    const read = page
      .getByTestId('my-proposals-list')
      .locator('[data-testid^="my-proposal-status-"]');
    await expect(read).toHaveCount(1);

    // A 더 보기 that fails keeps the proposals read so far and says so right above the button, in
    // the first read's words (owner decision 2026-10-20 7, ADR-0075 5-14 — as every 더 보기 list).
    await page.getByTestId('my-proposals-more').click();
    const moreFailed = page.getByTestId('my-proposals-more-failed');
    await expect(moreFailed).toHaveText(copy.errUnknown);
    await expect(moreFailed).toHaveAttribute('role', 'alert');
    await expect(
      page.locator('[data-testid="my-proposals-more-failed"] + [data-testid="my-proposals-more"]'),
    ).toHaveCount(1);
    await expect(read).toHaveCount(1);
    await expect(item(page, proposal.id)).toBeVisible();
    await expect(page.getByTestId('my-proposals-more')).toBeEnabled();

    // 더 보기 again, answered with the last page: the notice goes, and the button with it.
    await page.unroute(isList);
    await page.route(isNextPage, (route) =>
      route.fulfill({ json: { data: [], meta: { nextCursor: null } } }),
    );
    await page.getByTestId('my-proposals-more').click();
    await expect(page.getByTestId('my-proposals-more')).toHaveCount(0);
    await expect(moreFailed).toHaveCount(0);
    await expect(read).toHaveCount(1);
  });
  test('탭의 계정이 다른 회원으로 바뀐 뒤 앞 계정의 제안 양식이 남아 있으면 제출은 그 화면의 계정을 대어 거절되고, 어느 계정에도 제안이 생기지 않는다', async ({
    browser,
    page,
  }) => {
    // ADR-0091 (ADR-0090 결과 5's remaining writes): in the render between the session naming B
    // and SessionCacheGuard's reset the form is still A's while the session already says B, and a
    // proposal naming the session's account would be taken with B's cookie — B's 접수 proposal,
    // with the text typed on A's screen. The form names the account of the `Me` it was drawn from,
    // so the server refuses it as another account's. That render is held here: B's cookie in this
    // tab and the session read again, while `GET /me` still answers as A
    // (`switchAccountUnderScreen`) — B, a member who may propose, would have been taken.
    const otherContext = await browser.newContext();
    const shownContext = await browser.newContext();
    try {
      const other = await otherContext.newPage();
      await signUp(other, freshEmail());
      const b = await meOf(other.request);
      await signUp(page, freshEmail());
      const a = await meOf(page.request);
      await page.goto('/proposals/new');
      await expect(page.getByTestId('proposal-form')).toBeVisible();
      await shownContext.addCookies(await page.context().cookies());
      await switchAccountUnderScreen(page, shownContext.request, {
        id: b.id,
        cookies: await otherContext.cookies(),
      });

      const writes = proposalWrites(page);
      // A's form, drawn again from A's `Me` after the guard's reset.
      await expect(page.getByTestId('proposal-question')).toHaveValue('');
      const question = `E2E 탭이 바뀐 뒤의 제안 ${freshTag()}`;
      await fillForm(page, question, koreanDateIn(7));
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === MY_PROPOSALS_API,
      );
      await page.getByTestId('proposal-submit').click();
      expect((await answered).status()).toBe(403);
      await expect(page.getByTestId('proposal-form-error')).toHaveText(copy.sessionChanged);
      await expect(page).toHaveURL('/proposals/new');

      expect(writes).toEqual([
        {
          path: MY_PROPOSALS_API,
          body: expect.objectContaining({ question, expectedAccountId: a.id }) as unknown,
        },
      ]);
      // No proposal, B's or A's.
      expect(await questionsOf(other.request)).not.toContain(question);
      expect(await questionsOf(shownContext.request)).not.toContain(question);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await otherContext.close();
      await shownContext.close();
    }
  });

  test('탭의 계정이 다른 회원으로 바뀐 뒤 앞 계정의 내 제안이 남아 있으면 철회는 그 화면의 계정을 대어 거절되고, 제안은 접수 그대로다', async ({
    browser,
    page,
  }) => {
    // ADR-0091: the same render on 내 제안 — the list is still A's (`GET /me/proposals`, held as A
    // here, names no owner) while the session already says B, and a 철회 naming the session's
    // account would go with B's cookie. It names MY's `Me`'s account, so the server refuses it as
    // another account's (named B it would only miss — a 철회 is the proposer's own — and be told
    // the proposal is gone).
    const otherContext = await browser.newContext();
    const shownContext = await browser.newContext();
    try {
      const other = await otherContext.newPage();
      await signUp(other, freshEmail());
      const b = await meOf(other.request);
      await signUp(page, freshEmail());
      const a = await meOf(page.request);
      const mine = await proposeThroughApi(page, `E2E 철회할 제안 ${freshTag()}`);
      await page.goto('/my/proposals');
      const retract = page.getByTestId(`my-proposal-retract-${mine.id}`);
      await expect(retract).toBeVisible();
      await shownContext.addCookies(await page.context().cookies());
      await switchAccountUnderScreen(
        page,
        shownContext.request,
        { id: b.id, cookies: await otherContext.cookies() },
        (request) =>
          request.method() === 'GET' && new URL(request.url()).pathname === MY_PROPOSALS_API,
      );

      const writes = proposalWrites(page);
      // A's list, drawn again from A's `Me` and A's proposals after the guard's reset.
      await expect(statusOf(page, mine.id)).toHaveText(copy.proposalStatusSubmitted);
      await retract.click();
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === `${MY_PROPOSALS_API}/${mine.id}/retract`,
      );
      await page.getByTestId('my-proposal-retract-confirm').click();
      expect((await answered).status()).toBe(403);
      await expect(
        page.locator('[data-scope="toast"]').getByText(copy.sessionChanged),
      ).toBeVisible();

      expect(writes).toEqual([
        { path: `${MY_PROPOSALS_API}/${mine.id}/retract`, body: { expectedAccountId: a.id } },
      ]);
      // Still 접수, on screen and for A.
      await expect(statusOf(page, mine.id)).toHaveText(copy.proposalStatusSubmitted);
      const held = await dataOf<Proposal[]>(await shownContext.request.get(MY_PROPOSALS_API));
      expect(held.find((row) => row.id === mine.id)?.status).toBe('submitted');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await otherContext.close();
      await shownContext.close();
    }
  });

  test('탭의 세션이 아직 앞 계정을 말하는데 `GET /me`가 다른 회원으로 답하면 제안 양식은 비어 다시 그려지고 내 제안의 철회 확인은 닫혀, 앞 계정에 적거나 고른 것으로 아무것도 보내지 않는다', async ({
    browser,
    page,
  }) => {
    // ADR-0091 (ADR-0090 결정 4-2's order): `['me']` turns from A to B in place, before the
    // session does, so SessionCacheGuard resets nothing — a window-focus refetch of `GET /me`
    // answered with B's cookie while better-auth's session still says A. Unkeyed, the form kept
    // what was typed for A with the submit on, and the submit named B — the `Me` now drawn — with
    // B's cookie: B's proposal, A's text; and the 철회 confirmation opened on A's proposal stayed
    // open, to name B. Keyed by account, both start again for B.
    const otherContext = await browser.newContext();
    const shownContext = await browser.newContext();
    try {
      const other = await otherContext.newPage();
      await signUp(other, freshEmail());
      const b = await meOf(other.request);
      const to = { id: b.id, cookies: await otherContext.cookies() };
      await signUp(page, freshEmail());
      const mine = await proposeThroughApi(page, `E2E 확인을 열어 둔 제안 ${freshTag()}`);
      const asA = await page.context().cookies();
      await page.clock.install();
      const writes = proposalWrites(page);

      // --- the form, typed for A.
      await page.goto('/proposals/new');
      await fillForm(page, `E2E 앞 계정에 적던 제안 ${freshTag()}`, koreanDateIn(7));
      await switchMeBeforeSession(page, shownContext, to);
      // B's form, empty: what was typed for A is gone.
      await expect(page.getByTestId('proposal-question')).toHaveValue('');
      await expect(page.getByTestId('proposal-yes-condition')).toHaveValue('');
      await expect(page.getByTestId('proposal-expected-sources')).toHaveValue('');

      // --- A again, on 내 제안 with the 철회 of A's proposal being confirmed.
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.context().clearCookies();
      await page.context().addCookies(asA);
      await page.goto('/my/proposals');
      await page.getByTestId(`my-proposal-retract-${mine.id}`).click();
      const confirm = page.getByTestId('my-proposal-retract-confirm');
      await expect(confirm).toBeVisible();
      await switchMeBeforeSession(page, shownContext, to);
      // B's list: the confirmation opened for A's proposal is gone.
      await expect(confirm).toHaveCount(0);

      expect(writes).toEqual([]);
      expect(await questionsOf(other.request)).toEqual([]);
      const held = await dataOf<Proposal[]>(await shownContext.request.get(MY_PROPOSALS_API));
      expect(held.map((row) => [row.id, row.status])).toEqual([[mine.id, 'submitted']]);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await otherContext.close();
      await shownContext.close();
    }
  });
  test('탭의 세션이 아직 앞 계정을 말하는 채 제안이 다른 회원의 쿠키로 가면 거절되고, 양식이 그 회원의 것으로 다시 그려진 뒤에도 거절의 까닭이 남는다', async ({
    browser,
    page,
  }) => {
    // ADR-0091, the order two windows side by side take (SessionCacheGuard's header: no
    // `visibilitychange`, so nothing in this tab reads the session again): B's cookie is in the tab
    // while its session and `['me']` still say A. The submit names A and is refused as another
    // account's, and the refusal's own session read is the first to say B — the guard's reset then
    // takes `['me']` back to waiting and the form is drawn again, empty, for B. The refusal is kept
    // above the keyed form, so B's form says why it started again.
    const otherContext = await browser.newContext();
    const shownContext = await browser.newContext();
    try {
      const other = await otherContext.newPage();
      await signUp(other, freshEmail());
      const b = await meOf(other.request);
      await signUp(page, freshEmail());
      const a = await meOf(page.request);
      await shownContext.addCookies(await page.context().cookies());
      await page.goto('/proposals/new');
      const question = `E2E 쿠키가 바뀐 뒤의 제안 ${freshTag()}`;
      await fillForm(page, question, koreanDateIn(7));

      const writes = proposalWrites(page);
      await swapCookieUnderScreen(page, await otherContext.cookies());
      const answered = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === MY_PROPOSALS_API,
      );
      const meRead = nextMeRead(page);
      await page.getByTestId('proposal-submit').click();
      expect((await answered).status()).toBe(403);
      // The guard's reset, and `GET /me` read again: B's form.
      const drawn = (await (await meRead).json()) as { data: Me };
      expect(drawn.data.id).toBe(b.id);
      await expect(page.getByTestId('proposal-question')).toHaveValue('');
      await expect(page.getByTestId('proposal-form-error')).toHaveText(copy.sessionChanged);
      await expect(page).toHaveURL('/proposals/new');

      expect(writes).toEqual([
        {
          path: MY_PROPOSALS_API,
          body: expect.objectContaining({ question, expectedAccountId: a.id }) as unknown,
        },
      ]);
      expect(await questionsOf(other.request)).not.toContain(question);
      expect(await questionsOf(shownContext.request)).not.toContain(question);
    } finally {
      await otherContext.close();
      await shownContext.close();
    }
  });

  test('제안 양식과 내 제안의 철회는 내 정보(`GET /me`)를 읽기 전에는 서지 않고, 읽지 못하면 양식이 까닭을 말한다', async ({
    page,
  }) => {
    // ADR-0091: the form and 철회 name the account of the `Me` the screen was drawn from, so they
    // wait for `GET /me`. 내 제안's list waits for the session alone and can come first; a 철회
    // opened then could only send nothing and would close as the list is drawn again for the
    // account (it is keyed by it), so it is off until then. A `GET /me` that fails without ever
    // answering leaves the form's place saying it could not read the profile.
    await signUp(page, freshEmail());
    const mine = await proposeThroughApi(page, `E2E 내 정보를 기다리는 제안 ${freshTag()}`);

    // `GET /me` held.
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const isMeRead = (url: URL) => url.pathname === '/api/v1/me';
    await page.route(isMeRead, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      await released;
      await route.continue().catch(() => undefined); // the tab may have dropped it meanwhile
    });
    await page.goto('/proposals/new');
    await expect(page.getByTestId('proposal-form-pending')).toBeVisible();
    await expect(page.getByTestId('proposal-form')).toHaveCount(0);
    await page.goto('/my/proposals');
    const retract = page.getByTestId(`my-proposal-retract-${mine.id}`);
    await expect(retract).toBeVisible();
    await expect(retract).toBeDisabled();
    release();
    await expect(retract).toBeEnabled();
    await page.unroute(isMeRead);

    // `GET /me` failing, every read and its retries.
    let failures = 0;
    await page.route(isMeRead, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      failures += 1;
      await route.fulfill({
        status: 503,
        json: { error: { code: 'INTERNAL', message: 'unavailable' } },
      });
    });
    await page.goto('/proposals/new');
    await expect.poll(() => failures, { timeout: 10_000 }).toBeGreaterThanOrEqual(3);
    await expect(page.getByTestId('proposal-form-failed')).toContainText(copy.errProfileLoad);
    await expect(page.getByTestId('proposal-form')).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });
});
