import type { SeriesPlan, SeriesPlanInput, SeriesPlans } from '@buddha/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ADMIN_CATEGORIES_KEY } from '@/hooks/use-admin-categories';
import { ADMIN_SOURCES_KEY } from '@/hooks/use-admin-collection';
import { planPollMs, readPlans, seriesPlansKey, writePlan } from '@/hooks/use-admin-series-plans';
import { ADMIN_THEMES_KEY } from '@/hooks/use-admin-themes';
import { type AdminCategory, api, ApiError } from '@/lib/api';
import { IdempotencyKeys } from '@/lib/idempotency';
import { byTestId, renderWithQueries } from '@/test/render';
import { seriesRuleBody } from '../rule';
import { AdminSeriesPlans } from './admin-series-plans';
import { planText } from './plan-copy';
import { planCategories } from './request';

const admin = { id: 'admin', profile: { role: 'admin' } };
const category: AdminCategory = {
  id: 3,
  slug: 'economy',
  parentId: null,
  isActive: true,
  nameKo: '경제',
  autoGenerationAllowed: true,
  sortOrder: 1,
  marketCount: 0,
  scopeDescription: null,
};
const theme = { id: 'bc93cb93-e5a8-45f9-92bc-0c66e3a92db0', name: '물가 동향', slug: 'inflation' };
const date = '2028-01-03T00:00:00.000Z';
const until = '2028-01-17T00:00:00.000Z';
const approval = 'f426e919-b9b5-4dfe-894a-96638e478f8c';
const approved: SeriesPlanInput = {
  kind: 'theme',
  targetId: theme.id,
  title: theme.name,
  updatedAt: date,
  startsAt: null,
  endsAt: null,
  approvalId: approval,
  lastRevokedId: null,
};
const event: SeriesPlanInput = {
  kind: 'event',
  targetId: '1c43cad2-24b6-4a08-922e-75c104542dd2',
  title: '공식 발표',
  updatedAt: date,
  startsAt: '2028-01-12T01:30:01.002Z',
  endsAt: until,
  approvalId: null,
  lastRevokedId: approval,
};
const idea = {
  id: 'b071d547-23f5-4c39-a79d-89ac19ffbbc8',
  dismissed: false,
  seriesId: null,
  suggestion: {
    name: '월간 물가',
    categoryId: category.id,
    cadence: '매달',
    question: '물가가 오를까?',
    targetStart: '2028-01-04',
    targetEnd: '2028-01-12',
  },
};
const weekly: SeriesPlan = {
  id: 'weekly',
  requestId: null,
  createdAt: date,
  scheduledAt: date,
  until,
  themeId: null,
  themeApprovalId: null,
  themeName: null,
  categoryId: null,
  status: 'succeeded',
  ideas: [idea],
  schedule: {
    calendar: [
      { id: 'event', title: '물가 발표', categoryId: category.id, start: date, end: until },
    ],
    occurrences: [
      {
        id: 'period',
        seriesId: 'series',
        name: '이번 주 지표',
        open: date,
        start: '2028-01-01',
        end: '2028-01-07',
      },
    ],
  },
};
const manual: SeriesPlan = {
  ...weekly,
  id: 'manual',
  requestId: '3432f571-a977-44db-9ac6-78af4313ee6e',
  themeId: theme.id,
  themeApprovalId: approval,
  themeName: theme.name,
  categoryId: category.id,
  status: 'queued',
  ideas: [],
  scheduledAt: null,
  schedule: null,
};
const plans: SeriesPlans = {
  accountId: admin.id,
  inputs: [approved, event],
  weekly,
  previous: [{ ...weekly, id: 'earlier', ideas: [{ ...idea, id: 'prior' }] }],
  manual: [manual],
};

function draw(
  data = plans,
  operator: unknown = admin,
  pinned = false,
  prepare?: Parameters<typeof renderWithQueries>[2],
) {
  return renderWithQueries(
    <AdminSeriesPlans themeId={pinned ? theme.id : undefined} />,
    [
      [['me'], operator],
      [seriesPlansKey(admin.id), data],
      [ADMIN_CATEGORIES_KEY, [category]],
      [ADMIN_SOURCES_KEY, []],
      [
        ADMIN_THEMES_KEY,
        { pages: [{ items: [theme], nextCursor: 'next' }], pageParams: [undefined] },
      ],
    ],
    prepare,
  );
}

afterEach(() => vi.restoreAllMocks());

describe('주간 편성안 (#449)', () => {
  it('displays the 14-day KST snapshot, unresolved history and manual queue without activating anything', () => {
    const html = draw();
    const current = byTestId(html, 'plan-weekly')?.text;
    for (const value of [
      '2028. 1. 3. 오전 9:00',
      '2028. 1. 17. 오전 9:00',
      '이번 주 지표',
      '물가 발표',
      '월간 물가',
      '매달',
      '물가가 오를까?',
    ])
      expect(current).toContain(value);
    expect(html).toContain('/admin/series/series');
    expect(byTestId(html, 'plan-earlier')).toBeDefined();
    expect(byTestId(html, 'idea-create-prior')).toBeDefined();
    expect(byTestId(html, `idea-dismiss-${idea.id}`)).toBeDefined();
    expect(byTestId(html, 'series-activate')).toBeUndefined();
    expect(byTestId(html, 'plan-retry-manual')).toBeDefined();
    expect(html).not.toContain(manual.requestId);
    expect(byTestId(html, 'plan-themeId')?.text).toContain(theme.name);
    expect(byTestId(html, 'plan-themeId')?.text).toContain(theme.id);
    expect(byTestId(html, 'plan-eventId')?.text).toContain('2028-01-12 10:30:01.002');
    expect(byTestId(html, 'plan-categoryId')?.text).toContain(category.nameKo);
    expect(byTestId(html, 'plan-request')?.attributes).toHaveProperty('disabled');
    expect(planPollMs(plans)).toBe(5_000);
    expect(planPollMs({ ...plans, manual: [] })).toBe(60_000);
  });

  it('pins a theme from its detail and offers retries only to the requester while queued', () => {
    const html = draw(
      {
        ...plans,
        weekly: null,
        manual: [
          { ...manual, requestId: null },
          { ...manual, id: 'disabled', status: 'disabled' },
        ],
      },
      admin,
      true,
    );
    expect(html).toContain(planText.empty);
    expect(html).toContain(planText.status.disabled);
    expect(byTestId(html, 'plan-pinned-theme')?.text).toContain(theme.name);
    expect(byTestId(html, 'plan-revoke-theme')).toBeDefined();
    for (const id of ['plan-retry-manual', 'plan-retry-disabled'])
      expect(byTestId(html, id)).toBeUndefined();
  });

  it('requires current approval for the exact theme, including retries', () => {
    const revoked = { ...approved, approvalId: null, lastRevokedId: approval };
    const html = draw({ ...plans, inputs: [revoked] }, admin, true);
    expect(byTestId(html, 'plan-approve-theme')).toBeDefined();
    expect(byTestId(html, 'plan-retry-manual')).toBeUndefined();
    expect(byTestId(html, 'plan-request')?.attributes).toHaveProperty('disabled');
    const next = draw({ ...plans, inputs: [{ ...revoked, approvalId: idea.id }] }, admin, true);
    expect(byTestId(next, 'plan-revoke-theme')).toBeDefined();
    expect(byTestId(next, 'plan-retry-manual')).toBeUndefined();
  });

  it('sends only the reviewed revision and operator for a single approval or revocation', async () => {
    const keys = new IdempotencyKeys(admin.id, null, 'series-plan-key');
    const post = vi
      .spyOn(api, 'POST')
      .mockResolvedValue({ data: { data: event }, response: new Response() });
    for (const input of [approved, event]) {
      await writePlan(admin.id, keys, { kind: 'input', input });
      expect(post).toHaveBeenLastCalledWith('/api/v1/admin/series-plans/inputs', {
        body: {
          ...input,
          expectedAccountId: admin.id,
          decision: input.approvalId ? 'revoke' : 'approve_public_facts',
        },
      });
    }
    const withMemo = { ...event, memo: '내부 메모' };
    await expect(writePlan(admin.id, keys, { kind: 'input', input: withMemo })).rejects.toThrow();
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('shows the resulting series or dismissal and hides all further decisions', () => {
    const html = draw({
      ...plans,
      weekly: {
        ...weekly,
        ideas: [
          { ...idea, id: 'saved', seriesId: 'new-series' },
          { ...idea, id: 'dismissed', dismissed: true },
        ],
      },
    });
    expect(byTestId(html, 'idea-series-saved')?.attributes.href).toBe('/admin/series/new-series');
    expect(byTestId(html, 'idea-dismissed')?.text).toContain(planText.dismissed);
    for (const id of ['saved', 'dismissed'])
      for (const action of ['create', 'dismiss'])
        expect(byTestId(html, `idea-${action}-${id}`)).toBeUndefined();
  });

  it('hides cached plans on account changes and access refusal, including secondary reads', async () => {
    for (const me of [null, { ...admin, id: 'new' }, { ...admin, profile: { role: 'user' } }])
      expect(draw(plans, me)).not.toContain(idea.suggestion.name);
    expect(draw({ ...plans, accountId: 'new' })).toContain(copy.sessionChanged);
    for (const queryKey of [seriesPlansKey(admin.id), ADMIN_SOURCES_KEY, ADMIN_THEMES_KEY]) {
      const html = draw(plans, admin, true, (client) =>
        client
          .getQueryCache()
          .find({ queryKey })
          ?.setState({ status: 'error', error: new ApiError(403, undefined) }),
      );
      expect(html).toContain(copy.adminOnly);
      expect(html).not.toContain(idea.suggestion.name);
    }
    vi.spyOn(api, 'GET').mockResolvedValue({
      data: { data: plans },
      response: new Response(),
    } as never);
    await expect(readPlans('new', new AbortController().signal)).rejects.toMatchObject({
      status: 403,
    });
  });

  it('offers only approved visible leaves and excludes sports regardless of the flag', () => {
    expect(
      planCategories([
        category,
        { ...category, id: 4, parentId: 3, slug: 'housing', nameKo: '주택' },
        { ...category, id: 5, slug: 'sports' },
        { ...category, id: 6, parentId: 5 },
        { ...category, id: 7, isActive: false },
        { ...category, id: 8, parentId: 7 },
        { ...category, id: 9, autoGenerationAllowed: false },
        { ...category, id: 10 },
        { ...category, id: 11, parentId: 10, autoGenerationAllowed: false },
        { ...category, id: 12, nameKo: '프로야구' },
        { ...category, id: 13, parentId: 12 },
      ]),
    ).toEqual([{ id: 4, name: '경제 · 주택' }]);
  });

  it('pins the category and manual theme and requires the human to complete the rule', () => {
    const values = {
      themeId: '40598bda-a7ec-450c-a477-59074a1689aa',
      categoryId: '9',
      sourceId: '4',
      name: '물가',
      title: '{end} 물가가 오를까?',
      description: '물가를 매달 발표합니다. 지난달에는 올랐습니다.',
      backgroundLinks: 'https://news.example/prices',
      yesExplanation: '물가가 오릅니다.',
      noExplanation: '물가가 오르지 않습니다.',
      yesCondition: '물가 상승',
      noCondition: '물가 유지 또는 하락',
      sourceName: '통계청',
      sourceUrl: 'https://stats.example/reports',
      fallbackSources: [],
      fallbackCondition: '',
      judgementAsOf: '첫 발표 시점 기준',
      longDelayDays: '14',
      delayHandling: '발표가 취소되거나 연기되면 무효로 처리합니다.',
      tags: '물가',
    };
    const selected = { ...idea, themeId: theme.id };
    expect(seriesRuleBody(admin.id, values, selected).data).toMatchObject({
      expectedAccountId: admin.id,
      ideaId: idea.id,
      categoryId: category.id,
      themeId: theme.id,
    });
    expect(seriesRuleBody(admin.id, values, { ...selected, themeId: null }).data?.themeId).toBe(
      values.themeId,
    );
    expect(
      seriesRuleBody(admin.id, { ...values, title: idea.suggestion.question }, selected).success,
    ).toBe(false);
    expect(seriesRuleBody(admin.id, values).data).not.toHaveProperty('ideaId');
  });

  it('replays an uncertain request across retries, preserves newer intents and sends only the account for dismissal', async () => {
    const keys = new IdempotencyKeys(admin.id, null, 'series-plan-key');
    const post = vi
      .spyOn(api, 'POST')
      .mockResolvedValue({ data: { data: manual }, response: new Response() })
      .mockResolvedValueOnce({ response: new Response(null, { status: 500 }) })
      .mockResolvedValueOnce({ response: new Response(null, { status: 429 }) });
    const request = {
      kind: 'request' as const,
      themeId: theme.id,
      themeApprovalId: approval,
      categoryId: category.id,
    };
    await expect(writePlan(admin.id, keys, request)).rejects.toMatchObject({ status: 500 });
    await expect(writePlan(admin.id, keys, request)).rejects.toMatchObject({ status: 429 });
    await writePlan(admin.id, keys, { ...request, requestId: manual.requestId! });
    await writePlan(admin.id, keys, request);
    await writePlan(admin.id, keys, request);
    const calls = post.mock.calls as unknown as [string, { body: unknown }][];
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0]).toEqual(calls[3]);
    expect(calls[4]).not.toEqual(calls[0]);
    expect(calls[2]).toEqual([
      '/api/v1/admin/series-plans',
      {
        body: {
          expectedAccountId: admin.id,
          requestId: manual.requestId,
          themeId: theme.id,
          themeApprovalId: approval,
          categoryId: category.id,
        },
      },
    ]);
    await writePlan(admin.id, keys, { kind: 'dismiss', id: idea.id });
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/series-plans/ideas/{id}/dismiss', {
      params: { path: { id: idea.id } },
      body: { expectedAccountId: admin.id },
    });
  });
});
