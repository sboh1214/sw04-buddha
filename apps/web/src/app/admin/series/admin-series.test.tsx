import type { SeriesDetail, SeriesOccurrence, SeriesRule, SeriesSummary } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_CALENDAR_KEY } from '@/hooks/use-admin-calendar';
import { ADMIN_SOURCES_KEY } from '@/hooks/use-admin-collection';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import {
  seriesDetailKey,
  seriesListKey,
  useSeriesMarket,
  useSeriesWrite,
} from '@/hooks/use-admin-series';
import { ADMIN_THEMES_KEY } from '@/hooks/use-admin-themes';
import { type AdminCalendarEvent, ApiError } from '@/lib/api';
import { CATEGORIES_QUERY_KEY } from '@/lib/market-keys';
import { byTestId, renderWithQueries } from '@/test/render';
import { AdminSeriesDetail } from './[id]/admin-series-detail';
import { calendarReviewBody } from './[id]/calendar-review';
import { previewChanges, renderVersion, Review } from './[id]/review';
import { calendarMatches, scheduleBody } from './[id]/schedule';
import { AdminSeries } from './admin-series';
import { labels } from './series-copy';

const account = { id: 'admin', profile: { role: 'admin' } };
const category = { id: 1, parentId: null, isActive: true, nameKo: '경제' };
const source = { id: 4, name: '통계청', domain: 'stats.example', enabled: false };
const updatedAt = '2028-01-20T00:00:00.000Z';
const event: AdminCalendarEvent = {
  id: '2df0c7eb-935f-4dbc-9633-97ab91621f71',
  title: '물가 발표',
  category,
  startsAt: '2028-03-01T01:00:00Z',
  endsAt: '2028-03-01T02:00:00Z',
  sources: [source],
  admins: [],
  memo: '당직 메모',
  keywords: [],
  updatedBy: { id: account.id, nickname: '운영자' },
  updatedAt,
};
const series: SeriesSummary = {
  id: '151ffe67-e39e-4a9b-a158-dafa83a73f63',
  name: '월간 물가',
  categoryId: 1,
  sourceId: 4,
  themeId: 'f98b630c-a4f4-40ce-89db-310cc055625d',
  revision: 7,
  ruleVersion: 1,
  state: 'draft',
  createdAt: updatedAt,
  updatedAt,
};
const rule: SeriesRule = {
  title: '{end} 물가가 오를까?',
  yesCondition: '{start}부터 상승',
  noCondition: '변화가 없거나 하락',
  primarySource: { name: source.name, url: 'https://stats.example/report' },
  tags: ['CPI'],
};
const period: SeriesOccurrence = {
  id: 'cfc87210-109a-4397-9a02-1bea6906ffb3',
  seriesId: series.id,
  ruleVersion: 1,
  calendarEventId: event.id,
  calendarUpdatedAt: updatedAt,
  calendarChange: null,
  autoCreated: false,
  targetStart: '2028-02-01',
  targetEnd: '2028-02-29',
  scheduledOpenAt: '2028-01-31T15:00:00.000Z',
  closeAt: '2028-02-29T14:00:00.000Z',
  eventDeadline: '2028-02-29T14:59:59.999Z',
  scheduledAnnouncementAt: null,
  scheduledJudgementAt: '2028-03-01T02:00:00.000Z',
  createdAt: updatedAt,
  updatedAt,
  marketId: null,
  marketStatus: null,
  pendingRuleVersion: null,
  pendingContentVersion: null,
};
const detail: SeriesDetail = {
  series,
  versions: [{ version: 1, rule, createdAt: updatedAt }],
  occurrences: [period],
};
const key = seriesDetailKey(account.id, series.id);
const marketId = '820fa973-b283-4fda-809d-a9bad8fbb8ee';

function draw(
  data = detail,
  events = [event],
  me: unknown = account,
  prepare?: Parameters<typeof renderWithQueries>[2],
) {
  return renderWithQueries(
    <AdminSeriesDetail id={series.id.toUpperCase()} />,
    [
      [['me'], me],
      [key, data],
      [ADMIN_CALENDAR_KEY, events],
      [ADMIN_SOURCES_KEY, [source]],
    ],
    prepare,
  );
}

describe('시리즈 관리 (#447)', () => {
  it('links the series and offers active leaves, disabled sources and private themes', () => {
    const html = renderWithQueries(<AdminSeries />, [
      [['me'], account],
      [seriesListKey(account.id), { series: [series] }],
      [
        ADMIN_THEMES_KEY,
        {
          pages: [
            { items: [{ id: series.themeId, name: '물가 지표', slug: 'cpi' }], nextCursor: 'next' },
          ],
          pageParams: [undefined],
        },
      ],
      [CATEGORIES_QUERY_KEY, [category, { id: 2, parentId: 1, nameKo: '소비자 물가' }]],
      [ADMIN_SOURCES_KEY, [{ ...source, category: null }]],
    ]);
    expect(byTestId(html, `series-link-${series.id}`)?.attributes.href).toBe(
      '/admin/series/' + series.id,
    );
    expect(byTestId(html, 'series-categoryId')?.text).toContain('소비자 물가');
    expect(byTestId(html, 'series-categoryId')?.text).not.toContain(category.nameKo);
    expect(byTestId(html, 'series-sourceId')?.text).toContain(source.name);
    expect(byTestId(html, 'series-themeId')?.text).toContain('물가 지표');
    expect(html).toContain(copy.loadMore);
  });

  it('hides a cached private series on operator change, expired access, or malformed address', () => {
    for (const me of [
      null,
      { ...account, id: 'other' },
      { ...account, profile: { role: 'user' } },
    ]) {
      const html = draw(detail, [event], me);
      expect(html).not.toContain(series.name);
      expect(byTestId(html, 'series-add')).toBeUndefined();
    }
    const html = draw(detail, [event], account, (client) => {
      client
        .getQueryCache()
        .find({ queryKey: key })
        ?.setState({ status: 'error', error: new ApiError(403, undefined) });
    });
    expect(html).toContain(copy.adminOnly);
    expect(html).not.toContain(series.name);
    expect(renderWithQueries(<AdminSeriesDetail id="wrong" />, [[['me'], account]])).toContain(
      labels.missing,
    );
  });

  it('matches the selected category and source, pinning KST inputs to the selected calendar and series versions', () => {
    expect(calendarMatches(series, event)).toBe(true);
    expect(calendarMatches(series, { ...event, sources: [] })).toBe(true);
    expect(calendarMatches({ ...series, sourceId: 2 }, event)).toBe(false);
    expect(calendarMatches({ ...series, categoryId: 2 }, event)).toBe(false);
    const values = {
      targetStart: period.targetStart,
      targetEnd: period.targetEnd,
      scheduledOpenAt: '2028-02-01T00:00',
      closeAt: '2028-02-29T23:00',
      eventDeadline: '2028-02-29T23:59:59.999',
      scheduledAnnouncementAt: '',
      scheduledJudgementAt: '2028-03-01T11:00',
    };
    const body = scheduleBody(values, event, series, account.id);
    expect(body.data).toMatchObject({
      expectedAccountId: account.id,
      expectedRevision: 7,
      expectedCalendarUpdatedAt: updatedAt,
      calendarEventId: event.id,
      scheduledOpenAt: period.scheduledOpenAt,
      eventDeadline: period.eventDeadline,
      scheduledAnnouncementAt: null,
    });
    for (const patch of [
      { targetEnd: '2028-01-31' },
      { closeAt: '2028-02-30T20:00' },
      { scheduledAnnouncementAt: '2028-02-30T20:00' },
    ])
      expect(scheduleBody({ ...values, ...patch }, event, series, account.id).success).toBe(false);
    expect(scheduleBody(values, undefined, series, account.id).success).toBe(false);
  });

  it('requires a confirmed, current period to activate or generate a draft and allows correction', () => {
    const empty = draw({ ...detail, occurrences: [] });
    expect(byTestId(empty, 'series-activate')?.attributes).toHaveProperty('disabled');
    const valid = draw();
    expect(byTestId(valid, 'series-activate')?.attributes).not.toHaveProperty('disabled');
    expect(valid).toContain('2028-02-29 물가가 오를까?');
    expect(valid).toContain('2028-02-29 23:59:59.999 KST');
    expect(valid).not.toContain(event.memo);
    const active = { ...detail, series: { ...series, state: 'active' as const } };
    const changed = draw(active, [{ ...event, updatedAt: event.startsAt }]);
    expect(changed).toContain(labels.staleEvent);
    expect(byTestId(changed, `series-draft-${period.id}`)?.attributes).toHaveProperty('disabled');
    expect(byTestId(changed, `series-edit-${period.id}`)?.attributes).not.toHaveProperty(
      'disabled',
    );
    expect(byTestId(draw(active), `series-draft-${period.id}`)?.attributes).not.toHaveProperty(
      'disabled',
    );
    expect(byTestId(draw(active), 'series-pause')).toBeDefined();
  });

  it('allows resume after a historical event disappears, prevents duplicate drafts and blocks ending with reviews open', () => {
    const generated: SeriesOccurrence = {
      ...period,
      marketId,
      marketStatus: 'review',
      pendingRuleVersion: 2,
      pendingContentVersion: 4,
    };
    const html = draw(
      { ...detail, series: { ...series, state: 'paused' }, occurrences: [generated] },
      [],
    );
    expect(html).not.toContain(labels.staleEvent);
    expect(byTestId(html, 'series-activate')?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(html, 'series-end')?.attributes).toHaveProperty('disabled');
    expect(byTestId(html, 'series-edit-rule')?.attributes).toHaveProperty('disabled');
    expect(byTestId(html, `series-review-${period.id}`)).toBeDefined();
    expect(byTestId(html, `series-edit-${period.id}`)).toBeUndefined();
    expect(html).toContain(`/admin/markets/reviews/${marketId}`);
    const ended = draw({ ...detail, series: { ...series, state: 'ended' } });
    for (const control of ['add', 'activate', 'pause', 'end', 'edit-rule', 'edit-' + period.id])
      expect(byTestId(ended, 'series-' + control)).toBeUndefined();
  });

  it('checks the live market version even if the pending period still says draft', () => {
    const pending: SeriesOccurrence = {
      ...period,
      marketId,
      marketStatus: 'draft',
      pendingRuleVersion: 2,
      pendingContentVersion: 4,
    };
    const changed = {
      ...detail,
      occurrences: [pending],
      versions: [
        ...detail.versions,
        { version: 2, rule: { ...rule, title: '{end} 바뀐 질문' }, createdAt: updatedAt },
      ],
    };
    function Panel() {
      const market = useSeriesMarket(marketId);
      const save = useSeriesWrite();
      return (
        <Review
          account={account.id}
          period={pending}
          market={market}
          detail={changed}
          save={save}
          cancel={() => undefined}
        />
      );
    }
    const preview = (version: number) =>
      renderWithQueries(<Panel />, [
        [['me'], account],
        [
          adminMarketKey(marketId),
          {
            ...renderVersion(detail, period),
            status: 'draft',
            review: { contentVersion: { version } },
          },
        ],
      ]);
    const current = preview(4);
    expect(current).toContain('2028-02-29 바뀐 질문');
    expect(current).not.toContain(labels.changed);
    expect(byTestId(current, 'series-apply')?.attributes).toHaveProperty('disabled');
    const stale = preview(5);
    expect(stale).toContain(labels.changed);
    expect(byTestId(stale, 'series-reason')).toBeDefined();
    expect(byTestId(stale, 'series-reject')).toBeDefined();
  });

  it('preserves unrelated manual edits and blocks overwriting text, source and tag edits', () => {
    const original = renderVersion(detail, period)!;
    const next = { ...original, title: '바뀐 질문', tags: ['물가'] };
    const current = { ...original, noCondition: '직접 바꾼 조건', tags: ['cpi'] };
    expect(previewChanges(original, next, current)).toMatchObject({
      conflict: false,
      next: { title: next.title, noCondition: current.noCondition, tags: next.tags },
    });
    expect(previewChanges(original, next, { ...current, title: '별도 수정' }).conflict).toBe(true);
    expect(previewChanges(original, next, { ...current, tags: ['수정'] }).conflict).toBe(true);
    expect(
      previewChanges(
        original,
        { ...next, primarySource: { ...original.primarySource, name: '새 출처' } },
        { ...current, primarySource: null },
      ).conflict,
    ).toBe(true);
  });
});

describe('회차 변경 검토 (#448)', () => {
  const change = {
    eventId: event.id,
    eventUpdatedAt: '2028-02-18T01:00:00.000Z',
    title: '변경된 공시 일정',
    startsAt: '2028-03-01T14:59:00.000Z',
    endsAt: '2028-03-01T15:15:00.000Z',
    cancelled: false,
    compatible: true,
  };
  const active: SeriesDetail = {
    ...detail,
    series: { ...series, state: 'active' },
    occurrences: [{ ...period, calendarChange: change }],
  };

  it('compares the updated event with the saved KST times and blocks end and generation, leaving rules editable', () => {
    // The ordinary calendar query may still hold the original event.
    const html = draw(active);
    const item = byTestId(html, `series-calendar-change-${period.id}`)?.text;
    expect(item).toContain(labels.calendarChange);
    expect(item).toContain(change.title);
    expect(item).toContain('2028-03-01 23:59 – 2028-03-02 00:15 (KST)');
    expect(item).toContain(labels.calendarEdit);
    expect(item).toContain(labels.calendarBlocked);
    expect(html).toContain(labels.occurrenceTimes);
    expect(html).toContain('2028-02-29 23:59:59.999 KST');
    expect(html).toContain('href="/admin/calendar"');
    expect(html).toContain(labels.daily);
    expect(byTestId(html, 'series-end')?.attributes).toHaveProperty('disabled');
    expect(byTestId(html, `series-draft-${period.id}`)?.attributes).toHaveProperty('disabled');
    expect(byTestId(html, `series-edit-${period.id}`)?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(html, 'series-edit-rule')?.attributes).not.toHaveProperty('disabled');
    expect(byTestId(html, `series-calendar-review-${period.id}`)).toBeDefined();
    expect(byTestId(html, `series-auto-${period.id}`)).toBeUndefined();
    expect(byTestId(draw({ ...active, series }), 'series-activate')?.attributes).toHaveProperty(
      'disabled',
    );
  });

  it('supports review of a cancelled event on an automatic draft and directs changes to the normal market editor', () => {
    const generated: SeriesOccurrence = {
      ...period,
      marketId,
      marketStatus: 'draft',
      autoCreated: true,
      calendarChange: { ...change, cancelled: true, compatible: false },
    };
    const html = draw({ ...active, occurrences: [generated] }, []);
    expect(byTestId(html, `series-auto-${period.id}`)?.text).toBe(labels.auto);
    expect(html).toContain(labels.autoHint);
    expect(html).toContain(labels.calendarCancelled);
    expect(html).toContain(labels.calendarMarket);
    expect(html).toContain(`href="/admin/markets/${marketId}"`);
    expect(byTestId(html, `series-calendar-review-${period.id}`)).toBeDefined();
    expect(byTestId(html, `series-edit-${period.id}`)).toBeUndefined();
    expect(byTestId(html, `series-draft-${period.id}`)).toBeUndefined();
  });

  it('acknowledgment of an incompatible event leaves draft creation blocked until reconfirmation', () => {
    const before = draw(
      { ...active, occurrences: [{ ...period, calendarChange: { ...change, compatible: false } }] },
      [],
    );
    expect(before).toContain(labels.calendarIncompatible);
    expect(byTestId(before, `series-calendar-review-${period.id}`)).toBeDefined();
    const after = draw({ ...active, occurrences: [period] }, []);
    expect(after).not.toContain(labels.calendarPending);
    expect(after).toContain(labels.calendarBlocked);
    expect(byTestId(after, `series-draft-${period.id}`)?.attributes).toHaveProperty('disabled');
    expect(byTestId(after, 'series-end')?.attributes).not.toHaveProperty('disabled');
  });

  it('submits only a valid reason and the pinned operator, series revision and changed calendar version', () => {
    const current = { ...period, calendarChange: change };
    const body = (reason: string, row: SeriesOccurrence = current) =>
      calendarReviewBody(account.id, series, row, change.eventUpdatedAt, reason);
    expect(body('  공시 일정을 확인했습니다.  ')).toEqual({
      expectedAccountId: account.id,
      expectedRevision: series.revision,
      expectedCalendarUpdatedAt: change.eventUpdatedAt,
      reason: '공시 일정을 확인했습니다.',
    });
    expect(body(' ')).toBeUndefined();
    expect(body('<i>일정</i>')).toBeUndefined();
    expect(body('확인', period)).toBeNull();
    expect(
      body('확인', { ...period, calendarChange: { ...change, eventUpdatedAt: event.startsAt } }),
    ).toBeNull();
    expect(
      body('확인', { ...period, calendarChange: { ...change, eventId: marketId } }),
    ).toBeNull();
  });
});
