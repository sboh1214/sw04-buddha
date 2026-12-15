import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { formatKst } from '@/lib/datetime';
import {
  type DraftMarket,
  type GeneratedDraft,
  draftDecision,
  draftEvidenceTime,
  draftTarget,
  generatedAction,
  generatedDraftLocked,
  generatedTagsChanged,
  pendingGeneratedTags,
  sameDraftTarget,
} from '@/lib/generated-draft';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { GeneratedDraftCard, sendDraftDecision } from './generated-draft-card';

const post = vi.hoisted(() => vi.fn());
vi.mock(import('@/lib/api'), async (original) => {
  const client = await original();
  return { ...client, api: { ...client.api, POST: post } };
});

const article = {
  id: '1fe42989-05db-416a-a389-4de3f7e38ba3',
  title: '공식 일정 발표',
  sourceName: '관측 기관',
  url: 'https://agency.example/notice',
  publishedAt: '2026-12-14T21:05:00.000Z',
  collectedAt: '2026-12-14T22:15:00.000Z',
};
const generated: GeneratedDraft = {
  issueId: '25117aa0-f00e-44bf-b5ea-c947a6abb145',
  runId: 'b0a84b45-b521-4c1e-b2b2-e758dda52d02',
  lifecycleRevision: 0,
  state: 'draft',
  tagsPending: true,
  proposedTags: ['기상 관측'],
  themeSuggestion: '우리 동네 날씨',
  evidence: [article],
  draftChecks: [
    { check: 'exceptionCases', severity: 'warning', passed: false, details: ['postpone'] },
    { check: 'titleComparison', severity: 'warning', passed: true, details: [] },
  ],
};
const market: DraftMarket = {
  id: 'cff64b21-6b67-4d9e-9ef6-c436468c6b7f',
  title: '12월 관측 기록이 바뀔까?',
  status: 'draft',
  generatedDraft: generated,
  review: { contentVersion: { version: 3 } },
};
const readAt = Date.parse('2026-12-14T22:30:00.000Z');
const draw = (draft: GeneratedDraft, failed = false, operator: string | null = 'reviewer') =>
  renderWithQueries(
    <GeneratedDraftCard
      market={{ ...market, generatedDraft: draft }}
      readAt={readAt}
      refreshFailed={failed}
    />,
    [[ME_QUERY_KEY, operator === null ? null : { id: operator }]],
  );

describe('generated draft evidence', () => {
  it('distinguishes the two instants, their ages at read time, new tags, theme and old findings', () => {
    const html = draw(generated);
    const item = byTestId(html, `generated-evidence-${article.id}`)?.text;
    expect(item).toContain(article.title);
    expect(item).toContain(article.sourceName);
    expect(item).toContain(formatKst(article.publishedAt));
    expect(item).toContain(formatKst(article.collectedAt));
    expect(item).toContain('1시간 25분');
    expect(item).toContain('15분');
    expect(byTagName(html, 'a')[0]?.attributes).toMatchObject({
      href: article.url,
      target: '_blank',
      rel: 'noopener noreferrer',
    });
    expect(byTestId(html, 'generated-draft-tags')?.text).toContain('기상 관측');
    expect(html).toContain(copy.adminGeneratedTagsHint);
    expect(byTestId(html, 'generated-draft-theme')?.text).toContain('우리 동네 날씨');
    expect(html).toContain(copy.adminGeneratedThemeHint);
    expect(html).toContain(copy.validationCheckExceptionCases);
    expect(html).not.toContain(copy.validationCheckTitleComparison);
    expect(html).not.toContain(generated.runId);
    expect(html).not.toContain(generated.issueId);
  });
  it('does not link unsafe evidence, misstate a future time, or invent suggestions', () => {
    const url = 'https://agency.example/notice?serviceKey=secret';
    const html = draw({
      ...generated,
      evidence: [{ ...article, url }],
      proposedTags: [],
      themeSuggestion: null,
      draftChecks: [],
    });
    expect(byTagName(html, 'a')).toHaveLength(0);
    expect(html).not.toContain('secret');
    expect(html).toContain(article.title);
    for (const name of ['tags', 'theme', 'checks'])
      expect(byTestId(html, `generated-draft-${name}`)).toBeUndefined();
    expect(draftEvidenceTime(article.collectedAt, 0)).toBe(formatKst(article.collectedAt));
    expect(draftEvidenceTime('invalid', readAt)).toBe(copy.adminObservationNone);
    expect(draw({ ...generated, evidence: [] })).toContain(copy.adminMarketReviewEvidenceEmpty);
  });
});

describe('generated draft lifecycle', () => {
  it.each([
    ['draft', 'discard', false],
    ['rejected', 'request', false],
    ['discarded', 'request', true],
    ['requested', null, true],
    ['replaced', null, true],
    ['submitted', null, false],
    ['approved', null, false],
  ] as const)('offers only the decision available at %s', (state, action, locked) => {
    const draft = { ...generated, state };
    const html = draw(draft);
    const row = { ...market, generatedDraft: draft };
    expect(generatedDraftLocked(row)).toBe(locked);
    expect(generatedAction(row)).toBe(action);
    expect(generatedAction({ ...row, status: 'review' })).toBeNull();
    expect(generatedAction({ ...row, status: 'scheduled' })).toBeNull();
    for (const key of ['discard', 'request'])
      expect(!!byTestId(html, `generated-draft-${key}`)).toBe(action === key);
    if (locked) expect(html).toContain(copy.adminGeneratedLocked);
    if (state === 'requested') expect(html).toContain(copy.adminGeneratedRequestHint);
  });
  it('does not expose draft writes without a current read and operator', () => {
    for (const html of [
      draw(generated, true),
      draw(generated, false, null),
      draw({ ...generated, lifecycleRevision: -1 }),
    ]) {
      expect(byTestId(html, 'generated-draft-discard')?.attributes).toHaveProperty('disabled');
    }
    expect(generatedDraftLocked({})).toBe(false);
    expect(generatedAction({ status: 'draft' })).toBeNull();
  });
  it('uses only the reviewed market, version, state, run and operator', () => {
    const held = draftTarget(market, 'reviewer')!;
    for (const current of [
      draftTarget(market, undefined),
      draftTarget(market, 'other'),
      draftTarget({ ...market, id: 'other' }, 'reviewer'),
      draftTarget({ ...market, review: { contentVersion: { version: 4 } } }, 'reviewer'),
      draftTarget({ ...market, generatedDraft: { ...generated, runId: article.id } }, 'reviewer'),
      draftTarget({ ...market, generatedDraft: { ...generated, state: 'rejected' } }, 'reviewer'),
      draftTarget({ ...market, status: 'review' }, 'reviewer'),
    ]) {
      expect(sameDraftTarget(held, current)).toBe(false);
      expect(draftDecision(held, current, '사유')).toBeNull();
    }
    for (const reason of ['  ', 'x'.repeat(501)])
      expect(draftDecision(held, held, reason)).toBeNull();
    expect(draftDecision(held, held, '  피드 중복  ')).toEqual({
      expectedAccountId: 'reviewer',
      runId: generated.runId,
      lifecycleRevision: 0,
      version: 3,
      action: 'discard',
      reason: '피드 중복',
    });
  });
  it('requires fresh confirmation when a failed attempt returns to the same discarded draft', () => {
    const discarded = { ...generated, state: 'discarded' as const, lifecycleRevision: 1 };
    const held = draftTarget({ ...market, generatedDraft: discarded }, 'reviewer')!;
    const current = draftTarget(
      { ...market, generatedDraft: { ...discarded, lifecycleRevision: 3 } },
      'reviewer',
    )!;
    expect(sameDraftTarget(held, current)).toBe(false);
    expect(draftDecision(held, current, '이전 확인')).toBeNull();
    expect(draftDecision(current, current, '새 확인')).toMatchObject({
      lifecycleRevision: 3,
      action: 'request',
    });
  });
  it('requests regeneration once with identifiers and a reason only, accepting 204', async () => {
    const held = draftTarget(
      { ...market, generatedDraft: { ...generated, state: 'discarded', lifecycleRevision: 1 } },
      'reviewer',
    )!;
    const request = draftDecision(held, held, '새 근거 확인')!;
    post
      .mockResolvedValueOnce({ response: new Response(null, { status: 204 }) })
      .mockResolvedValueOnce({
        response: new Response(null, { status: 400 }),
        error: { error: { code: 'VALIDATION_ERROR', message: 'changed' } },
      });
    await expect(sendDraftDecision(held.id, request)).resolves.toBeUndefined();
    expect(post).toHaveBeenCalledWith('/api/v1/admin/markets/{id}/draft-generation', {
      params: { path: { id: market.id } },
      body: {
        expectedAccountId: 'reviewer',
        version: 3,
        runId: generated.runId,
        lifecycleRevision: 1,
        action: 'request',
        reason: '새 근거 확인',
      },
    });
    await expect(sendDraftDecision(held.id, request)).rejects.toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
  });
  it('pins effective tags on approval and detects unversioned changes', () => {
    const row = { tags: ['날씨', '기상 관측'], generatedDraft: generated };
    const held = pendingGeneratedTags(row);
    expect(held).toEqual(['날씨', '기상 관측']);
    expect(generatedTagsChanged(held, row)).toBe(false);
    row.tags.reverse();
    expect(generatedTagsChanged(held, row)).toBe(true);
    row.tags.reverse();
    row.tags[0] = '수정';
    expect(generatedTagsChanged(held, row)).toBe(true);
    expect(generatedTagsChanged(held, { tags: row.tags })).toBe(true);
    expect(generatedTagsChanged(undefined, row)).toBe(true);
    expect(
      pendingGeneratedTags({ ...row, generatedDraft: { ...generated, tagsPending: false } }),
    ).toBeUndefined();
    expect(pendingGeneratedTags({ tags: [] })).toBeUndefined();
  });
});
