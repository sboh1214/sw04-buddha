import { fork } from 'node:child_process';
import type {
  AdminAllowedSource,
  AdminCalendarEvent,
  AdminMarket,
  SeriesDetail,
} from '@buddha/shared';
import {
  accountIdOf,
  adminAccount,
  dataOf,
  expect,
  kstLocalOf,
  marketCategoryOf,
  ruleItemsFor,
  signIn,
  test,
} from './helpers';
import { correctionFixtureUrls } from './reconciliation-correction-worker.mjs';

type Evidence = {
  runs: number;
  receipts: { marketId: string; slot: string; checked: boolean }[];
  creations: { marketId: string; status: string; actor: string; requested: boolean }[];
};

function replaySlot(slot: string, seriesId: string, occurrenceId: string): Promise<Evidence> {
  const urls = correctionFixtureUrls();
  return new Promise((resolve, reject) => {
    const child = fork(
      require.resolve('./series-idempotence-worker.mjs'),
      ['series-idempotence-worker', slot, seriesId, occurrenceId],
      {
        execArgv: [],
        env: { ...process.env, DATABASE_URL: urls.appUrl, DATABASE_MIGRATE_URL: urls.migrateUrl },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        timeout: 60_000,
        killSignal: 'SIGKILL',
      },
    );
    let evidence: Evidence | undefined;
    child.once('message', (result: Evidence) => {
      evidence = result;
    });
    child.once('error', () => reject(new Error('Could not start the series fixture')));
    child.once('exit', (code) => {
      if (code === 0 && evidence) resolve(evidence);
      else reject(new Error('Could not replay the isolated series slot'));
    });
  });
}

test('시리즈의 같은 회차를 동시에 두 번 실행해도 승인 전 초안 하나만 만든다 @acM15-1', async ({
  admin,
  page,
  request,
}) => {
  test.slow();
  expect(new URL(correctionFixtureUrls().appUrl).username).toBe('buddha_app');
  const expectedAccountId = await accountIdOf(admin);
  const { leaf } = await marketCategoryOf(admin);
  // A random base-36 suffix can contain a blocked sports code such as F1.
  const tag = String(Date.now());
  const slug = 'series-retry-' + tag;
  const domain = slug + '.invalid';
  // Use a genuine 08:00 KST slot two weeks ahead. The live timer only sees seven
  // days ahead, so it cannot race the two invocations even at a date boundary.
  const today = kstLocalOf(new Date().toISOString()).slice(0, 10);
  const slot = Date.parse(today + 'T08:00:00+09:00') + 14 * 86_400_000;
  const at = (hours: number) => new Date(slot + hours * 3_600_000).toISOString();
  const theme = await dataOf<{ id: string }>(
    await admin.post('/api/v1/admin/themes', {
      data: {
        expectedAccountId,
        slug,
        name: '월간 지표 ' + tag,
        intro: '월별 물가 발표',
        startDate: null,
        endDate: null,
      },
    }),
  );
  const source = await dataOf<AdminAllowedSource>(
    await admin.post('/api/v1/admin/sources', {
      data: {
        expectedAccountId,
        domain,
        name: '월간 통계 ' + tag,
        categoryId: leaf.id,
        kind: 'official',
        feedUrl: null,
        nightCollection: false,
        expectedIntervalMinutes: 1440,
      },
    }),
  );
  const path = '/api/v1/admin/series';
  const { eventDeadline: _eventDeadline, ...items } = ruleItemsFor(tag);
  const { series } = await dataOf<SeriesDetail>(
    await admin.post(path, {
      data: {
        expectedAccountId,
        name: '월간 소비자물가 ' + tag,
        categoryId: leaf.id,
        themeId: theme.id,
        sourceId: source.id,
        rule: {
          ...items,
          title: '물가 지표 ' + tag + ' {end}까지 전월보다 올랐을까?',
          yesCondition: '{end}까지 전월보다 높으면 YES',
          noCondition: '{end}까지 전월보다 같거나 낮으면 NO',
          primarySource: { name: '월별 공시', url: 'https://' + domain + '/monthly' },
          tags: ['물가'],
        },
      },
    }),
  );
  const root = path + '/' + series.id;
  const calendar = '/api/v1/admin/calendar';
  const event = await dataOf<AdminCalendarEvent>(
    await admin.post(calendar, {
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
  try {
    const saved = await dataOf<SeriesDetail>(
      await admin.post(root + '/occurrences', {
        data: {
          expectedAccountId,
          expectedRevision: series.revision,
          calendarEventId: event.id,
          expectedCalendarUpdatedAt: event.updatedAt,
          targetStart: kstLocalOf(at(0)).slice(0, 10),
          targetEnd: kstLocalOf(at(60)).slice(0, 10),
          scheduledOpenAt: at(1),
          closeAt: at(48),
          eventDeadline: at(60),
          scheduledAnnouncementAt: null,
          scheduledJudgementAt: at(74),
        },
      }),
    );
    const active = await dataOf<SeriesDetail>(
      await admin.post(root + '/state', {
        data: {
          expectedAccountId,
          expectedRevision: saved.series.revision,
          action: 'activate',
          repeatable: true,
          sourceConfirmed: true,
          scheduleConfirmed: true,
        },
      }),
    );
    expect(active.occurrences).toMatchObject([{ marketId: null, autoCreated: false }]);
    const id = active.occurrences[0]!.id;
    const evidence = await replaySlot(at(0), series.id, id);
    expect(evidence.runs).toBe(2);
    const result = await dataOf<SeriesDetail>(await admin.get(root));
    expect(result.series.revision).toBe(active.series.revision + 1);
    expect(result.occurrences).toMatchObject([
      { id, autoCreated: true, marketStatus: 'draft', marketId: expect.any(String) },
    ]);
    const marketId = result.occurrences[0]!.marketId!;
    expect(evidence.receipts).toEqual([{ marketId, slot: at(0), checked: true }]);
    expect(evidence.creations).toEqual([
      { marketId, status: 'draft', actor: 'automation', requested: false },
    ]);
    const market = await dataOf<AdminMarket>(await admin.get('/api/v1/admin/markets/' + marketId));
    expect(market).toMatchObject({
      id: marketId,
      status: 'draft',
      openAt: null,
      review: { pending: null },
      scheduledOpenAt: at(1),
    });
    expect(market.review.log.map((entry) => entry.type)).not.toContain('approved');
    expect(market.title).toContain(tag);
    for (const key of [marketId, market.slug]) {
      expect((await request.get('/api/v1/markets/' + encodeURIComponent(key))).status()).toBe(404);
    }
    await signIn(page, adminAccount.email, adminAccount.password);
    await page.goto('/admin/series/' + series.id);
    const row = page.getByTestId('series-occurrence-' + id);
    await expect(row.getByTestId('series-auto-' + id)).toBeVisible();
    await expect(row.locator('a[href="/admin/markets/' + marketId + '"]')).toBeVisible();
    await expect(row.getByTestId('series-draft-' + id)).toHaveCount(0);
  } finally {
    // Leave no active series or upcoming event for other scenarios. No release
    // setting, public theme, enabled source or generation permission was needed.
    const latest = await dataOf<SeriesDetail>(await admin.get(root));
    if (latest.series.state === 'active') {
      await dataOf<SeriesDetail>(
        await admin.post(root + '/state', {
          data: { expectedAccountId, expectedRevision: latest.series.revision, action: 'end' },
        }),
      );
    }
    const cancelled = await admin.delete(calendar + '/' + event.id, {
      params: { expectedAccountId, expectedUpdatedAt: event.updatedAt },
    });
    expect(cancelled.ok()).toBe(true);
  }
});
