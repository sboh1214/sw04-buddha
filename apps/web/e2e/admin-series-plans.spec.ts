import type {
  AdminCalendarEvent,
  AdminCategory,
  AdminTheme,
  ReleaseSetting,
  SeriesPlan,
  SeriesPlanInput,
  SeriesPlans,
} from '@buddha/shared';
import {
  accountIdOf,
  adminAccount,
  dataOf,
  expect,
  expectNoSideScroll,
  freshTag,
  kstLocalOf,
  signIn,
  test,
  workerProbeDisabled,
} from './helpers';

const plans = '/api/v1/admin/series-plans';

test('주간 편성안에서 항목별로 전송을 승인하고 생성 꺼짐을 확인한 뒤 승인을 취소한다 (#449)', async ({
  admin,
  page,
}) => {
  test.skip(workerProbeDisabled(), 'The worker records the disabled generation result');
  // The global setup turned generation off. Never turn it on or submit a request against an
  // enabled installation.
  const settings = await dataOf<ReleaseSetting[]>(
    await admin.get('/api/v1/admin/release-settings'),
  );
  expect(settings.find((row) => row.key === 'claude.enabled')?.value).not.toBe(true);
  const categories = await dataOf<AdminCategory[]>(await admin.get('/api/v1/admin/categories'));
  const economy = categories.find((row) => row.slug === 'economy')!;
  expect(economy).toMatchObject({ isActive: true, autoGenerationAllowed: true });
  const expectedAccountId = await accountIdOf(admin);
  const tag = freshTag();
  const theme = await dataOf<AdminTheme>(
    await admin.post('/api/v1/admin/themes', {
      data: {
        expectedAccountId,
        slug: 'weekly-' + tag,
        name: '월별소비자물가지수와지역별품목별가격동향',
        intro: '편성 검토용 내부 설명',
        startDate: null,
        endDate: null,
      },
    }),
  );
  const now = Math.floor(Date.now() / 60000) * 60000;
  const at = (hours: number) => new Date(now + hours * 3600000).toISOString();
  const event = await dataOf<AdminCalendarEvent>(
    await admin.post('/api/v1/admin/calendar', {
      data: {
        expectedAccountId,
        categoryId: economy.id,
        title: '소비자물가 발표',
        respondFrom: at(0),
        startsAt: at(48),
        endsAt: at(49),
        sourceIds: [],
        adminIds: [expectedAccountId],
        memo: '담당자 확인용 내부 메모',
        keywords: ['소비자물가'],
      },
    }),
  );

  const field = (name: string) => page.getByTestId('plan-' + name);
  const post = async (path: string, button: string) => {
    const reply = page.waitForResponse(
      (r) => r.url().endsWith(path) && r.request().method() === 'POST',
    );
    await field(button).click();
    const response = await reply;
    expect(response.status(), await response.text()).toBe(201);
    return response;
  };
  const decide = async (kind: SeriesPlanInput['kind'], approvalId: string | null = null) => {
    const revoke = approvalId !== null;
    const item = kind === 'theme' ? theme : event;
    const title = kind === 'theme' ? theme.name : event.title;
    await field((revoke ? 'revoke-' : 'approve-') + kind).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByText(title, { exact: true })).toBeVisible();
    await expect(dialog).not.toContainText(event.memo);
    await expect(dialog).not.toContainText(theme.intro);
    if (kind === 'event') {
      const kst = (iso: string) => kstLocalOf(iso).replace('T', ' ');
      await expect(dialog).toContainText(kst(event.startsAt) + ' – ' + kst(event.endsAt) + ' KST');
    }
    if (revoke) {
      await expect(field('public-facts')).toHaveCount(0);
    } else {
      await expect(field('input-confirm')).toBeDisabled();
      await field('public-facts').click();
      await expect(field('input-confirm')).toBeEnabled();
    }
    await expectNoSideScroll(page);
    const response = await post(plans + '/inputs', 'input-confirm');
    expect(response.request().postDataJSON()).toEqual({
      expectedAccountId,
      kind,
      targetId: item.id,
      title,
      updatedAt: item.updatedAt,
      startsAt: kind === 'event' ? event.startsAt : null,
      endsAt: kind === 'event' ? event.endsAt : null,
      approvalId,
      lastRevokedId: null,
      decision: revoke ? 'revoke' : 'approve_public_facts',
    });
    const { data } = (await response.json()) as { data: SeriesPlanInput };
    expect(data.approvalId).toEqual(revoke ? null : expect.any(String));
    expect(data.lastRevokedId).toBe(approvalId);
    await expect(field((revoke ? 'approve-' : 'revoke-') + kind)).toBeEnabled();
    return data.approvalId;
  };

  await signIn(page, adminAccount.email, adminAccount.password);
  await page.goto('/admin/series');
  await page.getByTestId('series-plans').click();
  await expect(page).toHaveURL('/admin/series/plans');
  await field('themeId').selectOption(theme.id);
  await field('eventId').selectOption(event.id);
  await field('categoryId').selectOption(String(economy.id));
  await expect(field('request')).toBeDisabled();
  await expectNoSideScroll(page);
  try {
    const eventGrant = await decide('event');
    await expect(field('request')).toBeDisabled();
    const themeGrant = await decide('theme');
    const response = await post(plans, 'request');
    const { data } = (await response.json()) as { data: SeriesPlan };
    expect(response.request().postDataJSON()).toEqual({
      expectedAccountId,
      requestId: data.requestId,
      themeId: theme.id,
      themeApprovalId: themeGrant,
      categoryId: economy.id,
    });
    const row = field(data.id);
    await expect(row).toContainText(theme.name);
    await expect(row.getByRole('status')).toHaveText('생성 꺼짐', { timeout: 30_000 });
    await expect(row.locator('[data-testid^="idea-"]')).toHaveCount(0);
    await expectNoSideScroll(page);
    await decide('theme', themeGrant);
    await expect(field('request')).toBeDisabled();
    await decide('event', eventGrant);
    await expectNoSideScroll(page);
  } finally {
    // A failed browser assertion must not leave either fixture eligible for a weekly run.
    const { inputs } = await dataOf<SeriesPlans>(await admin.get(plans));
    for (const input of inputs) {
      if (input.approvalId && [theme.id, event.id].includes(input.targetId))
        await admin.post(plans + '/inputs', {
          data: { ...input, expectedAccountId, decision: 'revoke' },
        });
    }
  }
});
