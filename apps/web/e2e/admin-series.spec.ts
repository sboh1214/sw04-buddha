import type { AdminAllowedSource, AdminCalendarEvent, SeriesDetail } from '@buddha/shared';
import { copy } from '../src/copy';
import {
  accountIdOf,
  adminAccount,
  dataOf,
  expect,
  expectNoSideScroll,
  freshTag,
  kstLocalOf,
  marketCategoryOf,
  openThroughReview,
  ruleItemsFor,
  setMarketLiquidity,
  signIn,
  test,
} from './helpers';

test.describe('시리즈 (#447)', () => {
  test('일정 확인과 규칙 검토를 거친 회차만 개별 승인 뒤 주제와 경로에 표시한다', async ({
    admin,
    page,
  }) => {
    test.slow();
    const tag = freshTag();
    const expectedAccountId = await accountIdOf(admin);
    const { leaf } = await marketCategoryOf(admin);
    const slug = 'series-' + tag;
    const theme = await dataOf<{ id: string }>(
      await admin.post('/api/v1/admin/themes', {
        data: {
          expectedAccountId,
          slug,
          name: '물가 지표 ' + tag,
          intro: '지표별 월간 발표 일정',
          startDate: null,
          endDate: null,
        },
      }),
    );
    const domain = slug + '.invalid';
    const source = await dataOf<AdminAllowedSource>(
      await admin.post('/api/v1/admin/sources', {
        data: {
          expectedAccountId,
          domain,
          name: '월별 공시 ' + tag,
          kind: 'official',
          feedUrl: null,
          categoryId: leaf.id,
          nightCollection: false,
          expectedIntervalMinutes: 1440,
        },
      }),
    );
    const now = Math.floor(Date.now() / 60000) * 60000;
    const at = (hours: number) => new Date(now + hours * 3600000).toISOString();
    const event = await dataOf<AdminCalendarEvent>(
      await admin.post('/api/v1/admin/calendar', {
        data: {
          expectedAccountId,
          categoryId: leaf.id,
          title: '월별 물가 발표 ' + tag,
          sourceIds: [source.id],
          respondFrom: at(0),
          startsAt: at(72),
          endsAt: at(73),
          adminIds: [expectedAccountId],
          memo: '',
          keywords: [],
        },
      }),
    );

    const field = (name: string) => page.getByTestId('series-' + name);
    const path = '/api/v1/admin/series';
    const write = async (suffix: string, click: string) => {
      const response = page.waitForResponse(
        (r) => r.url().endsWith(path + suffix) && ['PUT', 'POST'].includes(r.request().method()),
      );
      await field(click).click();
      const result = await response;
      expect(result.ok(), await result.text()).toBe(true);
      return ((await result.json()) as { data: SeriesDetail }).data;
    };
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/series');
    const name = '월간소비자물가지수'.repeat(9) + tag;
    await field('name').fill(name);
    await field('categoryId').selectOption(String(leaf.id));
    await field('themeId').selectOption(theme.id);
    await field('sourceId').selectOption(String(source.id));
    await field('title').fill('물가 지표 ' + tag + ' {end}까지 전월보다 올랐을까?');
    const items = ruleItemsFor(tag);
    await field('description').fill(items.description!);
    await field('backgroundLinks').fill(items.backgroundLinks.join('\n'));
    await field('yesExplanation').fill(items.yesExplanation);
    await field('noExplanation').fill(items.noExplanation);
    await field('yesCondition').fill('{end}까지 전월보다 높으면 YES');
    await field('noCondition').fill('{end}까지 전월보다 같거나 낮으면 NO');
    await field('sourceName').fill('월별 공시');
    await field('sourceUrl').fill('https://' + domain + '/monthly');
    await field('judgementAsOf').fill(items.judgementAsOf);
    await field('longDelayDays').fill(String(items.longDelayDays));
    await field('tags').fill('물가');
    // An item left blank is named, and nothing is sent.
    await field('create').click();
    await expect(
      page.getByRole('alert').filter({ hasText: copy.adminMarketDelayHandling }),
    ).toBeVisible();
    await field('delayHandling').fill(items.delayHandling);
    await expectNoSideScroll(page);
    const { series } = await write('', 'create');
    const base = '/' + series.id;
    await field('link-' + series.id).click();
    await expect(page).toHaveURL('/admin/series' + base);
    await field('add').click();
    await field('calendarEventId').selectOption(event.id);
    await field('targetStart').fill(kstLocalOf(at(0)).slice(0, 10));
    await field('targetEnd').fill(kstLocalOf(at(60)).slice(0, 10));
    await field('scheduledOpenAt').fill(kstLocalOf(at(-1)));
    await field('closeAt').fill(kstLocalOf(at(48)));
    await field('eventDeadline').fill(kstLocalOf(at(60)));
    // Like timesFor(), the fixture has no announced release time. The
    // lead-close gap is undecided on the isolated test installation.
    await field('scheduledAnnouncementAt').fill('');
    await field('scheduledJudgementAt').fill(kstLocalOf(at(74)));
    await expectNoSideScroll(page);
    const saved = await write(base + '/occurrences', 'save');
    const occurrence = saved.occurrences[0]!;
    expect(occurrence).toMatchObject({ calendarEventId: event.id, closeAt: at(48) });
    const activate = async () => {
      await field('activate').click();
      await expect(field('confirm-confirm')).toBeDisabled();
      for (const key of ['repeatable', 'sourceConfirmed', 'scheduleConfirmed'])
        await field(key).click();
      expect((await write(base + '/state', 'confirm-confirm')).series.state).toBe('active');
    };
    await activate();
    await field('pause').click();
    expect((await write(base + '/state', 'confirm-confirm')).series.state).toBe('paused');
    await activate();
    const row = base + '/occurrences/' + occurrence.id;
    await field('draft-' + occurrence.id).click();
    const draft = (await write(row + '/draft', 'confirm-confirm')).occurrences[0]!;
    const marketId = draft.marketId!;
    expect(draft.marketStatus).toBe('draft');
    expect((await admin.get('/api/v1/markets/' + marketId)).status()).toBe(404);
    await field('edit-rule').click();
    await field('yesCondition').fill('{end}까지 발표된 지수가 전월보다 높으면 YES');
    const changed = await write(base + '/rule', 'save-rule');
    expect(changed.occurrences[0]!.pendingRuleVersion).toBe(2);
    await field('review-' + occurrence.id).click();
    await field('reason').fill('월별 공시의 비교 기준을 대조했습니다.');
    await expectNoSideScroll(page);
    const reviewed = await write(row + '/review', 'apply');
    expect(reviewed.occurrences[0]).toMatchObject({
      marketId,
      ruleVersion: 2,
      marketStatus: 'draft',
    });
    await field('end').click();
    expect((await write(base + '/state', 'confirm-confirm')).series.state).toBe('ended');

    // The template carries every rule item. Only the assigned admin and the liquidity are left.
    const edit = await admin.patch('/api/v1/admin/markets/' + marketId, {
      data: { expectedAccountId, assignedAdminId: expectedAccountId },
    });
    expect(edit.ok(), await edit.text()).toBe(true);
    await setMarketLiquidity(admin, marketId);
    const opened = await openThroughReview(admin, marketId);
    const themePath = '/api/v1/admin/themes/' + theme.id;
    const published = await admin.post(themePath + '/publish', { data: { expectedAccountId } });
    expect(published.ok(), await published.text()).toBe(true);
    try {
      const target = '/themes/' + slug + '#series-' + series.id;
      await page.goto('/themes/' + slug);
      await expect(page.getByTestId('theme-series-count')).toHaveText('시리즈 1개');
      const entry = page.getByTestId('theme-series-' + series.id);
      await expect(entry).toContainText(name);
      await expect(entry).toContainText('공개 시장 1개');
      const card = page.getByTestId('market-card-' + marketId);
      await expect(card.getByTestId('market-card-series')).toHaveAttribute('href', target);
      await expectNoSideScroll(page);
      await page.goto('/markets/' + opened.slug);
      const link = page.getByTestId('market-detail-series');
      await expect(link).toHaveAttribute('href', target);
      await expect(link).toContainText(name);
      await expectNoSideScroll(page);
      await link.click();
      await expect(page).toHaveURL(target);
      await expect(entry).toBeInViewport();
    } finally {
      await admin.post(themePath + '/unpublish', { data: { expectedAccountId } });
    }
  });
});
