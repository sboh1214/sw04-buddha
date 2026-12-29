import type { APIRequestContext, APIResponse, Page } from '@playwright/test';
import type { AdminCategory, AdminMarket, Market } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  REVIEW_CHECKLIST,
  TEST_MARKET_LIQUIDITY,
  accountIdOf,
  adminAccount,
  expect,
  freshTag,
  kstLocalOf,
  meOf,
  sendBackToDraft,
  signIn,
  test,
} from './helpers';
import { seedOpeningFixture } from './seed-opening-fixture';

/**
 * 시드 시장 일괄 개장 (ADR-0213; the owner's answer of 2026-12-08, "Bulk admin tool"; ADR-0227).
 *
 * The seed's drafts are as the seed inserts them (ADR-0227): no member sees them.
 *
 * One admin (`admin`), who created them as the seed admin, prepares and approves them. The first
 * test reaches the screen from the market list, narrows it to the spec's own category, reads the
 * counts (two eligible, one closing within 48 hours left out and listed), types the liquidity and
 * the reason, and confirms 일괄 준비 with its phrase: one request for both markets, both 검수 중.
 * Then the batch's two reviews, the checklist once with a reason, and 일괄 승인: the scheduled open
 * (now, to the minute) has passed, so both open in the approval, and the 검수 기록 of each names the
 * admin.
 *
 * The second (#405 AC2, M15-D15·D40): the scheduled open a day ahead, so each becomes 개장 예정 by
 * its own approved review, with its own 검수 기록 naming the admin, who becomes its 담당 관리자.
 *
 * Scoped so no other spec sees it: the markets are made in a top-level category of this run's
 * (with one sub-category), which the admin API adds last among the top-level ones — behind every
 * position other specs read (helpers.ts `marketCategoryOf`; home.spec.ts compares the 개장 예정
 * sections of E2E_TREE and its sub-category, made before it, and only the heading on `/`) — and
 * the screen counts and prepares under it alone (`?categoryId=`). The general project runs one
 * test at a time (`workers: 1`, README), so no spec reads the public 개장 예정 lists while these
 * markets are in them. Hidden at the end, so later runs on a kept database do not see it.
 *
 * The markets come from the seed-opening fixture (seed-opening-fixture.ts): no route makes a
 * draft whose status event is the seed's insert. Every refusal, the per-market transactions, the
 * batch's records and a 429's resume are the API's integration tests and the web's unit tests
 * (admin-seed-opening.controller.test.ts, lib/seed-opening.test.ts,
 * admin-seed-opening.test.tsx). Nothing here writes a release setting: the liquidity is typed
 * (the 표준값 are 미정 on the e2e database), the treasury is global setup's.
 */

const HOUR_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * HOUR_MS;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function dataOf<T>(response: APIResponse): Promise<T> {
  const body = await response.text();
  expect(response.ok(), `${response.url()} -> ${String(response.status())} ${body}`).toBe(true);
  return (JSON.parse(body) as { data: T }).data;
}

/** A category of this run's through the admin API: a new one goes last among its siblings. */
async function addCategory(
  admin: APIRequestContext,
  slug: string,
  nameKo: string,
  parentId: number | null,
): Promise<AdminCategory> {
  return dataOf<AdminCategory>(
    await admin.post('/api/v1/admin/categories', {
      data: { slug, nameKo, parentId, expectedAccountId: await accountIdOf(admin) },
    }),
  );
}

/** Hides this run's top-level category, so it leaves later runs' headers. Never throws. */
async function hideCategory(admin: APIRequestContext, id: number): Promise<void> {
  try {
    await admin.post(`/api/v1/admin/categories/${String(id)}/hide`, {
      data: { expectedAccountId: await accountIdOf(admin) },
    });
  } catch {
    // The test's own failure is the one to report.
  }
}

/** The bulk write this page sends next (`prepare`, or a batch's `approve`). */
function nextBulkWrite(page: Page, path: string) {
  return page.waitForRequest(
    (request) =>
      request.method() === 'POST' && new URL(request.url()).pathname === `/api/v1${path}`,
  );
}

test.describe('시드 시장 일괄 개장 (ADR-0213)', () => {
  test('관리자가 카테고리의 시드 초안을 일괄 준비하고 그 묶음을 일괄 승인하면 바로 열린다', async ({
    admin,
    browser,
    page,
    request,
  }) => {
    test.slow();
    const tag = freshTag();
    const operator = await meOf(admin);
    const top = await addCategory(admin, `e2e-seed-${tag}`, `일괄 ${tag}`, null);
    const made: string[] = [];
    // Started inside the `try`, so a fixture child that never boots reaches the `finally` that
    // hides the category.
    let fixture: Awaited<ReturnType<typeof seedOpeningFixture>> | undefined;
    try {
      const seeding = await seedOpeningFixture();
      fixture = seeding;
      const leaf = await addCategory(admin, `e2e-seed-${tag}-a`, `세부 ${tag}`, top.id);
      const seed = async (key: string, closeIn: number) => {
        const market = await seeding.seedDraft({
          createdBy: operator.id,
          categoryId: leaf.id,
          closeAt: Date.now() + closeIn,
          slug: `e2e-${tag}-${key}`,
          title: `시드 일괄 개장 ${key}번 ${tag}`,
        });
        made.push(market.id);
        return market;
      };
      // Two eligible, and one whose close is within 48 hours.
      const a = await seed('1', 7 * DAY_MS);
      const b = await seed('2', 7 * DAY_MS + HOUR_MS);
      const soon = await seed('3', DAY_MS);
      expect((await request.get(`/api/v1/markets/${a.slug}`)).status()).toBe(404);

      // --- the screen from the market list.
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto('/admin/markets');
      await page.getByTestId('admin-markets-seed-opening').click();
      await expect(page).toHaveURL(/\/admin\/markets\/seed-opening$/);
      await expect(page.getByTestId('admin-seed-opening')).toContainText(
        copy.adminSeedOpeningIntro,
      );

      // Narrowed to this run's category (with its sub-category): its three markets alone.
      await page.getByTestId('seed-opening-category').selectOption(String(top.id));
      await expect(page).toHaveURL(
        new RegExp(`/admin/markets/seed-opening\\?categoryId=${String(top.id)}$`),
      );
      await expect(page.getByTestId('seed-opening-count-eligible-value')).toHaveText('2개');
      await expect(page.getByTestId('seed-opening-count-close_soon-value')).toHaveText('1개');
      await expect(page.getByTestId('seed-opening-count-touched-value')).toHaveText('0개');
      await expect(page.getByTestId(`seed-opening-excluded-close_soon-${soon.id}`)).toContainText(
        `시드 일괄 개장 3번 ${tag}`,
      );
      await expect(page.getByTestId('seed-opening-readiness')).toBeVisible();

      // --- 1단계 일괄 준비: the liquidity typed (the 표준값 are 미정 here) and a reason; the
      // confirmation waits for its phrase.
      const prepare = page.getByTestId('seed-opening-prepare');
      const submit = prepare.getByTestId('seed-opening-prepare-submit');
      await expect(submit).toHaveText('2개 일괄 준비');
      await expect(submit).toBeDisabled();
      for (const [field, value] of Object.entries(TEST_MARKET_LIQUIDITY)) {
        await prepare.getByTestId(`market-liquidity-input-${field}`).fill(String(value));
      }
      const reason = `시드 초안을 일괄 개장합니다 ${tag}`;
      await prepare.getByTestId('seed-opening-prepare-reason').fill(reason);
      // 2 × 10,000 and the 예비분 10,000 against the treasury held.
      await expect(prepare.getByTestId('seed-opening-treasury-need')).toContainText('30,000');
      await expect(submit).toBeEnabled();
      await submit.click();
      const dialog = page.getByTestId('seed-opening-prepare-dialog');
      const confirm = dialog.getByTestId('seed-opening-prepare-dialog-confirm');
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('seed-opening-prepare-confirmation').fill('일괄');
      await expect(confirm).toBeDisabled();
      await dialog.getByTestId('seed-opening-prepare-confirmation').fill('일괄 준비');
      await expect(confirm).toBeEnabled();
      const prepared = nextBulkWrite(page, '/admin/seed-opening/prepare');
      await confirm.click();
      const sent = (await prepared).postDataJSON() as {
        batchId: string;
        marketIds: string[];
        scheduledOpenAt: string;
        settings: unknown;
        reason: string;
        expectedAccountId: string;
      };
      expect(sent.batchId).toMatch(UUID);
      expect([...sent.marketIds].sort()).toEqual([a.id, b.id].sort());
      expect(sent.settings).toEqual(TEST_MARKET_LIQUIDITY);
      expect(sent.reason).toBe(reason);
      expect(sent.expectedAccountId).toBe(operator.id);
      // Now, to the minute: approved, they open at once.
      expect(sent.scheduledOpenAt).toMatch(/:00\.000Z$/);
      expect(Date.parse(sent.scheduledOpenAt)).toBeLessThanOrEqual(Date.now());
      await expect(page.getByText('2개를 검수 제출했습니다.')).toBeVisible();
      const run = prepare.getByTestId('seed-opening-prepare-run');
      await expect(run).toHaveAttribute('data-phase', 'done');
      await expect(run.getByTestId('seed-opening-prepare-run-progress')).toHaveText('2/2개 처리');
      await expect(prepare.getByTestId('seed-opening-prepare-results')).toHaveCount(0);
      // Read again: none left to prepare; the close-soon one still left out.
      await expect(page.getByTestId('seed-opening-count-eligible-value')).toHaveText('0개');
      await expect(page.getByTestId('seed-opening-count-close_soon-value')).toHaveText('1개');
      // 검수 중: still no member's.
      expect((await request.get(`/api/v1/markets/${a.slug}`)).status()).toBe(404);
      expect((await request.get(`/api/v1/markets/${b.slug}`)).status()).toBe(404);

      // --- 2단계 일괄 승인: the batch just prepared, its two reviews, the checklist once, one reason.
      const card = page.getByTestId('seed-opening-approve');
      await expect(card.getByTestId('seed-opening-batch')).toHaveValue(sent.batchId);
      await expect(card.getByTestId('seed-opening-batch-counts')).toContainText('검수 대기 2');
      await expect(card.getByTestId(`seed-opening-review-${a.id}`)).toContainText(
        `시드 일괄 개장 1번 ${tag}`,
      );
      await expect(card.getByTestId(`seed-opening-review-${b.id}`)).toBeVisible();
      await expect(card.getByTestId('seed-opening-review-own')).toHaveCount(2);
      const approveSubmit = card.getByTestId('seed-opening-approve-submit');
      await expect(approveSubmit).toHaveText('2개 일괄 승인');
      await expect(approveSubmit).toBeDisabled();
      for (const item of REVIEW_CHECKLIST) {
        const box = card.getByTestId(`market-review-check-${item}`);
        await box.click();
        await expect(box).toHaveAttribute('data-state', 'checked');
      }
      const approveReason = `체크리스트를 모두 확인했습니다 ${tag}`;
      await card.getByTestId('market-review-approve-reason').fill(approveReason);
      await expect(approveSubmit).toBeEnabled();
      await approveSubmit.click();
      const approveDialog = page.getByTestId('seed-opening-approve-dialog');
      const approved = nextBulkWrite(page, `/admin/seed-opening/batches/${sent.batchId}/approve`);
      await approveDialog.getByTestId('seed-opening-approve-dialog-confirm').click();
      const approval = (await approved).postDataJSON() as {
        items: { marketId: string; requestId: string }[];
        checklist: string[];
        reason: string;
        expectedAccountId: string;
      };
      expect(approval.items.map((item) => item.marketId).sort()).toEqual([a.id, b.id].sort());
      for (const item of approval.items) expect(item.requestId).toMatch(UUID);
      expect(approval.checklist).toEqual(REVIEW_CHECKLIST);
      expect(approval.reason).toBe(approveReason);
      expect(approval.expectedAccountId).toBe(operator.id);
      await expect(card.getByTestId('seed-opening-approve-opened')).toHaveText('2개가 열렸습니다.');
      await expect(card.getByTestId('seed-opening-approve-run')).toHaveAttribute(
        'data-phase',
        'done',
      );
      await expect(card.getByTestId('seed-opening-approve-results')).toHaveCount(0);

      // --- a visitor: both open. The seed left #400's items and #401's 근거 링크 blank, which the
      // seed's markets may be (M15-D40, ADR-0221, ADR-0222): the detail opens with no 판정 기준 시점
      // row and no list of links, the API sends them blank, and the fixed 조기 결과 공개 sentence
      // is there as on every market. Named by none, each took the admin who approved it as its
      // 담당 관리자 (M15-D40 '담당자는 승인한 관리자로 채운다').
      for (const market of [a, b]) {
        const opened = await dataOf<Market>(await request.get(`/api/v1/markets/${market.slug}`));
        expect(opened).toMatchObject({
          status: 'open',
          backgroundLinks: [],
          yesExplanation: '',
          noExplanation: '',
          judgementAsOf: '',
        });
        const held = await dataOf<AdminMarket>(
          await admin.get(`/api/v1/admin/markets/${market.id}`),
        );
        expect(held.assignedAdmin).toMatchObject({ id: operator.id });
      }
      const visitor = await browser.newContext();
      try {
        const reader = await visitor.newPage();
        await reader.goto(`/markets/${a.slug}`);
        await expect(reader.getByTestId('watch-button')).toBeVisible();
        const rules = 'market-rules';
        await expect(reader.getByTestId(`${rules}-yes`)).toBeVisible();
        const background = 'market-background';
        await expect(reader.getByTestId(`${background}-links`)).toHaveCount(0);
        await expect(reader.getByTestId(`${rules}-judgement-as-of`)).toHaveCount(0);
        await expect(
          reader.getByTestId(rules).locator('dt', { hasText: copy.rulesJudgementAsOf }),
        ).toHaveCount(0);
        await expect(reader.getByTestId(`${rules}-early-result`)).toHaveText(
          copy.rulesEarlyResultText,
        );
      } finally {
        await visitor.close();
      }

      // --- a market's 질문 검토 화면 (#403): 거래 중, its 검수 기록 the approval over the submission.
      await page.goto(`/admin/markets/reviews/${a.id}`);
      await expect(page.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusOpen,
      );
      await expect(page.getByTestId('market-review-log-0')).toHaveAttribute(
        'data-type',
        'approved',
      );
      await expect(page.getByTestId('market-review-log-0-actor')).toHaveText(
        operator.profile.nickname,
      );
      await expect(page.getByTestId('market-review-log-1')).toHaveAttribute(
        'data-type',
        'submitted',
      );
      await expect(page.getByTestId('market-review-log-1-actor')).toHaveText(
        operator.profile.nickname,
      );
      await expect(page.getByTestId('market-review-log-2')).toHaveCount(0);
    } finally {
      // A market a failed run left in review or 개장 예정 goes back to a draft, then the category
      // is hidden; an opened one stays open in it, as other specs' markets do. A fixture child
      // that already exited does not take the place of the test's own failure.
      for (const id of made) await sendBackToDraft(admin, id);
      await hideCategory(admin, top.id);
      await fixture?.close().catch(() => undefined);
    }
  });

  test('예정 개장 시각을 하루 뒤로 잡아 시드 초안을 일괄 준비하고 일괄 승인하면 모두 개장 예정이 되고 시장마다 승인 기록이 남는다 (ADR-0227)', async ({
    admin,
    page,
    request,
  }) => {
    test.slow();
    const tag = freshTag();
    const operator = await meOf(admin);
    const top = await addCategory(admin, `e2e-seedd-${tag}`, `초안 ${tag}`, null);
    const made: string[] = [];
    let fixture: Awaited<ReturnType<typeof seedOpeningFixture>> | undefined;
    try {
      const seeding = await seedOpeningFixture();
      fixture = seeding;
      const leaf = await addCategory(admin, `e2e-seedd-${tag}-a`, `초안 세부 ${tag}`, top.id);
      const draft = async (key: string) => {
        const market = await seeding.seedDraft({
          createdBy: operator.id,
          categoryId: leaf.id,
          closeAt: Date.now() + 7 * DAY_MS,
          slug: `e2e-${tag}-d${key}`,
          title: `시드 초안 일괄 ${key}번 ${tag}`,
        });
        made.push(market.id);
        return market;
      };
      const drafts = [await draft('1'), await draft('2'), await draft('3')];
      const ids = drafts.map((market) => market.id).sort();
      // A seed draft is no member's (N07 §1, M15-D15).
      for (const market of drafts) {
        expect((await request.get(`/api/v1/markets/${market.slug}`)).status()).toBe(404);
      }

      // --- the counts, the same for every admin.
      await signIn(page, adminAccount.email, adminAccount.password);
      await page.goto(`/admin/markets/seed-opening?categoryId=${String(top.id)}`);
      await expect(page.getByTestId('admin-seed-opening')).toContainText(
        copy.adminSeedOpeningRuleOneAdmin,
      );
      await expect(page.getByTestId('seed-opening-count-eligible-value')).toHaveText('3개');

      // --- 1단계: a scheduled open a day ahead, so the approval leaves them 개장 예정.
      const prepare = page.getByTestId('seed-opening-prepare');
      const openAt = new Date(Math.floor(Date.now() / 60_000) * 60_000 + DAY_MS).toISOString();
      await prepare.getByTestId('seed-opening-open-at').fill(kstLocalOf(openAt));
      for (const [field, value] of Object.entries(TEST_MARKET_LIQUIDITY)) {
        await prepare.getByTestId(`market-liquidity-input-${field}`).fill(String(value));
      }
      await expect(prepare.getByTestId('seed-opening-treasury-need')).toContainText(
        '예비분 10,000',
      );
      // #411 (ADR-0235): every version 1 takes the preset's caps when prepared.
      await expect(prepare.getByTestId('seed-opening-prepare-supply-caps-hint')).toHaveText(
        copy.marketLiquiditySupplyCapsHint,
      );
      await expect(prepare.getByTestId('seed-opening-prepare-trial-cap-hint')).toHaveText(
        copy.marketLiquidityTrialCapHint,
      );
      await prepare
        .getByTestId('seed-opening-prepare-reason')
        .fill(`시드 초안을 일괄 개장합니다 ${tag}`);
      const submit = prepare.getByTestId('seed-opening-prepare-submit');
      await expect(submit).toHaveText('3개 일괄 준비');
      await submit.click();
      const dialog = page.getByTestId('seed-opening-prepare-dialog');
      await dialog.getByTestId('seed-opening-prepare-confirmation').fill('일괄 준비');
      const prepared = nextBulkWrite(page, '/admin/seed-opening/prepare');
      await dialog.getByTestId('seed-opening-prepare-dialog-confirm').click();
      const sent = (await prepared).postDataJSON() as {
        batchId: string;
        marketIds: string[];
        scheduledOpenAt: string;
        expectedAccountId: string;
      };
      expect([...sent.marketIds].sort()).toEqual(ids);
      expect(sent.scheduledOpenAt).toBe(openAt);
      expect(sent.expectedAccountId).toBe(operator.id);
      await expect(page.getByText('3개를 검수 제출했습니다.')).toBeVisible();
      await expect(page.getByTestId('seed-opening-count-eligible-value')).toHaveText('0개');

      // --- 2단계: the same admin approves the batch it prepared, of markets it created.
      const card = page.getByTestId('seed-opening-approve');
      await expect(card.getByTestId('seed-opening-batch')).toHaveValue(sent.batchId);
      await expect(card.getByTestId('seed-opening-batch-counts')).toContainText('검수 대기 3');
      // Its own markets, marked as a record that stops nothing (ADR-0219).
      await expect(card.getByTestId('seed-opening-review-own')).toHaveCount(3);
      for (const id of ids) {
        // The caps the global setup gave the standard preset (market-maker-setup.ts).
        await expect(card.getByTestId(`seed-opening-review-${id}-supply-caps`)).toContainText(
          '위험 감소 100계약',
        );
        await expect(card.getByTestId(`seed-opening-review-${id}-trial-cap`)).toContainText(
          '5계약',
        );
      }
      const approveSubmit = card.getByTestId('seed-opening-approve-submit');
      await expect(approveSubmit).toHaveText('3개 일괄 승인');
      for (const item of REVIEW_CHECKLIST) {
        const box = card.getByTestId(`market-review-check-${item}`);
        await box.click();
        await expect(box).toHaveAttribute('data-state', 'checked');
      }
      await card
        .getByTestId('market-review-approve-reason')
        .fill(`체크리스트를 모두 확인했습니다 ${tag}`);
      await expect(approveSubmit).toBeEnabled();
      await approveSubmit.click();
      const approved = nextBulkWrite(page, `/admin/seed-opening/batches/${sent.batchId}/approve`);
      await page
        .getByTestId('seed-opening-approve-dialog')
        .getByTestId('seed-opening-approve-dialog-confirm')
        .click();
      const approval = (await approved).postDataJSON() as {
        items: { marketId: string; requestId: string }[];
        expectedAccountId: string;
      };
      expect(approval.items.map((item) => item.marketId).sort()).toEqual(ids);
      expect(approval.expectedAccountId).toBe(operator.id);
      await expect(card.getByTestId('seed-opening-approve-run')).toHaveAttribute(
        'data-phase',
        'done',
      );
      await expect(card.getByTestId('seed-opening-approve-opened')).toHaveText('0개가 열렸습니다.');
      await expect(card.getByTestId('seed-opening-approve-waiting')).toContainText(
        '3개는 개장 예정으로 기다립니다.',
      );

      // --- each 개장 예정, public as such, by its own approved review whose approver
      // is its 담당 관리자 (M15-D40); no 되돌리기 before the submission (a draft already).
      for (const market of drafts) {
        const shown = await dataOf<Market>(await request.get(`/api/v1/markets/${market.slug}`));
        expect(shown.status).toBe('scheduled');
        const held = await dataOf<AdminMarket>(
          await admin.get(`/api/v1/admin/markets/${market.id}`),
        );
        expect(held.status).toBe('scheduled');
        expect(held.assignedAdmin).toMatchObject({ id: operator.id });
        expect(held.liquidity.current).toMatchObject({ version: 1, trialCap: 5 });
        expect(
          held.review.log.map((entry) => [entry.type, entry.actor?.id ?? null, entry.toStatus]),
        ).toEqual([
          ['approved', operator.id, 'scheduled'],
          ['submitted', operator.id, 'review'],
        ]);
      }
      await page.goto(`/admin/markets/reviews/${drafts[0]!.id}`);
      await expect(page.getByTestId('market-review-screen-status')).toHaveText(
        copy.marketStatusScheduled,
      );
      await expect(page.getByTestId('market-operations-trial-cap')).toContainText('5계약');
      await expect(page.getByTestId('market-review-log-0')).toHaveAttribute(
        'data-type',
        'approved',
      );
      await expect(page.getByTestId('market-review-log-0-actor')).toHaveText(
        operator.profile.nickname,
      );
      await expect(page.getByTestId('market-review-log-1')).toHaveAttribute(
        'data-type',
        'submitted',
      );
    } finally {
      // 개장 예정 or in review back to a draft, then the category hidden: nothing of this run stays
      // public on a kept database.
      for (const id of made) await sendBackToDraft(admin, id);
      await hideCategory(admin, top.id);
      await fixture?.close().catch(() => undefined);
    }
  });
});
