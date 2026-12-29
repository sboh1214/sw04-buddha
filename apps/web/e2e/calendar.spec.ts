import type { AdminAllowedSource, AdminCalendarEvent } from '@buddha/shared';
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

const path = '/api/v1/admin/calendar';

test.describe('운영 캘린더 (#435, ADR-0239)', () => {
  test('수능 일정과 담당자가 자정을 지나도 이어지고, 출처를 켜지 않고 일정을 고치고 취소한다', async ({
    admin,
    page,
  }) => {
    const title = '수능 시행일 ' + freshTag();
    const adminId = await accountIdOf(admin);
    const sources = async () => {
      const response = await admin.get('/api/v1/admin/sources');
      expect(response.ok()).toBe(true);
      return ((await response.json()) as { data: AdminAllowedSource[] }).data;
    };
    const suggested = (await sources()).find(
      (s) => s.suggested && s.domain === 'bok.or.kr' && !s.enabled,
    )!;
    const events = async () => {
      const response = await admin.get(path);
      expect(response.ok()).toBe(true);
      return ((await response.json()) as { data: AdminCalendarEvent[] }).data;
    };
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/markets');
    await page
      .getByTestId('admin-nav')
      .getByRole('link', { name: copy.adminNavSchedules, exact: true })
      .click();
    await expect(page).toHaveURL(/\/admin\/calendar$/);
    const input = (field: string, id = 'new') => page.getByTestId(`calendar-form-${field}-${id}`);
    await input('title').fill(title);
    await input('startsAt').fill('2027-11-17T23:30');
    await input('endsAt').fill('2027-11-18T00:30');
    await expect(input('respondFrom')).toHaveValue('2027-11-03T23:30');
    await input('respondFrom').fill('2027-11-10T09:00');
    // It is the admin's now: a new start no longer moves it.
    await input('startsAt').fill('2027-11-17T23:20');
    await input('startsAt').fill('2027-11-17T23:30');
    await expect(input('respondFrom')).toHaveValue('2027-11-10T09:00');
    const categories = input('categoryId').locator('option:not([value=""])');
    await expect(categories.first()).toBeAttached();
    const category = await categories.first().getAttribute('value');
    await input('categoryId').selectOption(category);
    await input('memo').fill('시험 시작 전 발표 확인');
    await input('keywords').fill('교육부\n수능');
    const sourceKey = 'source-' + String(suggested.id);
    const adminKey = 'admin-' + adminId;
    await input(sourceKey).click();
    if (!(await input(adminKey).locator('input').isChecked())) await input(adminKey).click();
    await expect(input(adminKey).locator('input')).toBeChecked();
    await expectNoSideScroll(page);
    const created = page.waitForResponse(
      (r) => r.url().endsWith(path) && r.request().method() === 'POST',
    );
    await input('submit').click();
    expect((await created).status()).toBe(201);
    const saved = (await events()).find((row) => row.title === title)!;
    expect(saved).toMatchObject({
      respondFrom: '2027-11-10T00:00:00.000Z',
      startsAt: '2027-11-17T14:30:00.000Z',
      endsAt: '2027-11-17T15:30:00.000Z',
      category: { id: Number(category) },
      keywords: ['교육부', '수능'],
      admins: [{ id: adminId, active: true }],
      sources: [{ id: suggested.id, enabled: false }],
    });
    const id = saved.id;
    const row = page.getByTestId('admin-calendar-' + id);
    await expect(row).toContainText(title);
    await page.reload();
    await expect(row).toContainText(copy.adminCalendarDuty);
    await expect(row).toContainText('23:30');
    await expect(row).toContainText('00:30');
    await page.getByTestId('admin-calendar-edit-' + id).click();
    await expect(input('startsAt', id)).toHaveValue('2027-11-17T23:30');
    await expect(input(sourceKey, id).locator('input')).toBeChecked();
    await expect(input(adminKey, id).locator('input')).toBeChecked();
    await input('memo', id).fill('발표 확인 완료');
    await expectNoSideScroll(page);
    await input('submit', id).click();
    await expect(row).toContainText('발표 확인 완료');
    await expect(page.locator('[data-scope="toast"][data-part="root"]')).toHaveCount(0);
    await page.getByTestId('admin-calendar-cancel-' + id).click();
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.getByTestId('admin-calendar-cancel-confirm').click();
    await expect(row).toHaveCount(0);
    expect((await events()).some((e) => e.id === id)).toBe(false);
    expect((await sources()).find((s) => s.id === suggested.id)?.enabled).toBe(false);
  });

  test('짧은 일정과 긴 카테고리를 표시하고 다른 탭이 저장한 변경을 지킨다', async ({
    admin,
    page,
  }) => {
    const expectedAccountId = await accountIdOf(admin);
    const tag = freshTag();
    const nameKo = '가'.repeat(32 - tag.length) + tag;
    const category = await admin.post('/api/v1/admin/categories', {
      data: { slug: 'calendar-' + tag, nameKo, parentId: null, expectedAccountId },
    });
    expect(category.ok()).toBe(true);
    const categoryId = ((await category.json()) as { data: { id: number } }).data.id;
    const hidden = await admin.post('/api/v1/admin/categories/' + String(categoryId) + '/hide', {
      data: { expectedAccountId },
    });
    expect(hidden.ok()).toBe(true);
    const data = {
      expectedAccountId,
      categoryId,
      title: '발표 ' + tag,
      memo: '',
      keywords: [],
      sourceIds: [],
      respondFrom: '2026-12-23T03:04:05.006Z',
      startsAt: '2027-01-06T03:04:05.006Z',
      endsAt: '2027-01-06T03:04:05.007Z',
      adminIds: [expectedAccountId],
    };
    const created = await admin.post(path, { data });
    expect(created.status()).toBe(201);
    const { id, updatedAt } = ((await created.json()) as { data: AdminCalendarEvent }).data;
    const url = path + '/' + id;
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/calendar');
    const row = page.getByTestId('admin-calendar-' + id);
    await expect(row).toContainText(nameKo);
    await expect(row).toContainText('12:04:05.006');
    await expect(row).toContainText('12:04:05.007');
    await expectNoSideScroll(page);
    await page.getByTestId('admin-calendar-edit-' + id).click();
    const memo = page.getByTestId('calendar-form-memo-' + id);
    await memo.fill('이전 화면에서 편집');
    const updated = await admin.put(url, {
      data: { ...data, memo: '다른 탭에서 먼저 저장', expectedUpdatedAt: updatedAt },
    });
    expect(updated.status()).toBe(200);
    const conflict = page.waitForResponse(
      (r) => r.url().endsWith(url) && r.request().method() === 'PUT',
    );
    await page.getByTestId('calendar-form-submit-' + id).click();
    expect((await conflict).status()).toBe(409);
    await expect(memo).toHaveCount(0);
    await expect(row).toContainText('다른 탭에서 먼저 저장');
    const current = ((await updated.json()) as { data: AdminCalendarEvent }).data;
    expect(
      (
        await admin.delete(url, {
          params: { expectedAccountId, expectedUpdatedAt: current.updatedAt },
        })
      ).ok(),
    ).toBe(true);
  });

  test('회원은 일정 화면과 목록을 볼 수 없다', async ({ page }) => {
    await signUp(page, freshEmail());
    await page.goto('/admin/calendar');
    await expect(page).toHaveURL('/');
    await expect(page.getByTestId('calendar-form-title-new')).toHaveCount(0);
    expect((await page.request.get(path)).status()).toBe(403);
  });
});
