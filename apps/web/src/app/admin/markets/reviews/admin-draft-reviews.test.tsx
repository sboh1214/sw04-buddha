import { type DraftReview, type DraftReviews } from '@buddha/shared';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { copy } from '@/copy';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import { refreshDraftReviewMarket } from '@/hooks/use-draft-reviews';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { type AdminMarket, ApiError } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import {
  draftQueueKey,
  draftReviewerKey,
  draftReviewElapsed,
  inDraftReview,
  reviewerChange,
  reviewerFailure,
  sameReviewer,
} from '@/lib/draft-reviews';
import { byTagName, byTestId, renderWithQueries } from '@/test/render';
import { DraftReviewMarker } from './[id]/draft-review-marker';
import { AdminDraftReviews } from './admin-draft-reviews';

const me = { id: 'operator', profile: { role: 'admin' } };
const entry: DraftReview = {
  marketId: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
  origin: {
    kind: 'issue',
    id: 'e522ef75-f951-4f3b-9ff6-74b74df14a5b',
    title: '이사회 일정 논의',
  },
  urgent: true,
  title: '이사회가 연내에 일정을 발표할까?',
  status: 'draft',
  enteredAt: '2026-12-14T13:55:00.000Z',
  targetAt: '2026-12-14T23:10:00.000Z',
  startedAt: null,
  reviewer: null,
  revision: 0,
  overdue: true,
  asOf: '2026-12-14T23:11:00.000Z',
};
const other = { id: 'other', nickname: '기존 관리자', isAdmin: true };
const claimed: DraftReview = {
  ...entry,
  reviewer: other,
  revision: 1,
  overdue: false,
  startedAt: entry.asOf,
};
const general: DraftReview = {
  ...claimed,
  status: 'review',
  title: '일반 초안',
  urgent: false,
  targetAt: null,
  marketId: '7c5c8fbe-332b-426d-abe4-80829398d66e',
  origin: { kind: 'series', id: '7018e8a5-85fb-42e8-a55a-ec9e688c8b3c', title: '월간 일정' },
};
const urgentKey = draftQueueKey(me.id, 'urgent', 0);
const generalKey = draftQueueKey(me.id, 'general', 0);
const markerKey = draftReviewerKey(me.id, entry.marketId);
const marker = (review: DraftReview, role = 'admin', error?: ApiError) =>
  renderWithQueries(
    <DraftReviewMarker marketId={entry.marketId} />,
    [
      [ME_QUERY_KEY, { ...me, profile: { role } }],
      [markerKey, review],
    ],
    (client) => {
      if (error)
        client
          .getQueryCache()
          .find({ queryKey: markerKey, exact: true })
          ?.setState({ status: 'error', error });
    },
  );

describe('polled draft status (#444)', () => {
  const target = { operator: me.id, marketId: entry.marketId };
  const detailKey = adminMarketKey(entry.marketId);
  const otherKey = adminMarketKey(general.marketId);
  const held = { status: 'draft', generatedDraft: { state: 'draft' } };
  const submitted: DraftReview = { ...entry, status: 'review' };
  const gone = new ApiError(404, { code: 'NOT_FOUND', message: 'gone' });

  it.each([
    ['a status change', submitted, null, 'review', 'submitted'],
    ['a missing first read', undefined, gone, 'open', 'approved'],
    ['a removal after a successful read', entry, gone, 'draft', 'discarded'],
  ] as const)('refreshes only the active market on %s', async (_, review, error, status, state) => {
    const client = new QueryClient();
    client.setQueryData(ME_QUERY_KEY, me);
    client.setQueryData(detailKey, held);
    client.setQueryData(otherKey, held);
    if (review) client.setQueryData(markerKey, review);
    let reads = 0;
    const observer = new QueryObserver(client, {
      queryKey: detailKey,
      staleTime: Infinity,
      queryFn: () => {
        reads++;
        return { status, generatedDraft: { state } };
      },
    });
    const unsubscribe = observer.subscribe(() => undefined);
    try {
      await refreshDraftReviewMarket(client, target, review, error);
      expect(client.getQueryData(detailKey)).toMatchObject({ status, generatedDraft: { state } });
      expect(client.getQueryState(markerKey)?.isInvalidated).toBe(review ? false : undefined);
      expect(client.getQueryState(otherKey)?.isInvalidated).toBe(false);
      await refreshDraftReviewMarket(client, target, review, error);
      expect(reads).toBe(1);
    } finally {
      unsubscribe();
      client.clear();
    }
  });

  it('keeps one slow detail request alive across repeated marker polls', async () => {
    const client = new QueryClient();
    client.setQueryData(ME_QUERY_KEY, me);
    client.setQueryData(detailKey, held);
    const pending = Promise.withResolvers<typeof submitted>();
    let reads = 0;
    const observer = new QueryObserver(client, {
      queryKey: detailKey,
      staleTime: Infinity,
      queryFn: () => {
        reads++;
        return pending.promise;
      },
    });
    const stop = observer.subscribe(() => undefined);
    try {
      const first = refreshDraftReviewMarket(client, target, submitted, null);
      const next = refreshDraftReviewMarket(client, target, submitted, null);
      pending.resolve(submitted);
      await Promise.all([first, next]);
      expect(reads).toBe(1);
      expect(client.getQueryData(detailKey)).toEqual(submitted);
    } finally {
      stop();
      client.clear();
    }
  });

  it('ignores reviewer-only updates, other markets, transient failures and account switches', () => {
    const client = new QueryClient();
    client.setQueryData(ME_QUERY_KEY, me);
    client.setQueryData(detailKey, held);
    for (const review of [undefined, entry, claimed, general]) {
      expect(refreshDraftReviewMarket(client, target, review, null)).toBeUndefined();
    }
    for (const status of [401, 403, 503]) {
      expect(
        refreshDraftReviewMarket(client, target, submitted, new ApiError(status, undefined)),
      ).toBeUndefined();
    }
    // A market whose draft is no longer waiting needs no refresh.
    client.setQueryData(detailKey, { status: 'draft', generatedDraft: { state: 'discarded' } });
    expect(refreshDraftReviewMarket(client, target, undefined, gone)).toBeUndefined();
    client.setQueryData(ME_QUERY_KEY, { ...me, id: other.id });
    expect(refreshDraftReviewMarket(client, target, submitted, null)).toBeUndefined();
    expect(client.getQueryState(detailKey)?.isInvalidated).toBe(false);
    client.clear();
  });
});

describe('검토 대기함과 담당 표시 (#444)', () => {
  it('waits on an automatic draft of an issue or of a series until it is decided', () => {
    const seriesDraft = { seriesId: general.origin.id, name: general.origin.title };
    const generated = (state: string) =>
      ({ state }) as unknown as NonNullable<AdminMarket['generatedDraft']>;
    for (const status of ['draft', 'review'] as const) {
      expect(inDraftReview({ status, seriesDraft })).toBe(true);
      expect(inDraftReview({ status, generatedDraft: generated('draft') })).toBe(true);
      expect(inDraftReview({ status, generatedDraft: generated('submitted') })).toBe(true);
      expect(inDraftReview({ status, generatedDraft: generated('discarded') })).toBe(false);
      expect(inDraftReview({ status })).toBe(false);
    }
    expect(inDraftReview({ status: 'scheduled', seriesDraft })).toBe(false);
  });
  it('keeps each queue, page and operator separate and links to the same admin review screen', () => {
    expect(urgentKey).not.toEqual(generalKey);
    expect(urgentKey).not.toEqual(draftQueueKey(me.id, 'urgent', 30));
    expect(urgentKey).not.toEqual(draftQueueKey(other.id, 'urgent', 0));
    expect(markerKey).not.toEqual(draftReviewerKey(other.id, entry.marketId));
    const html = renderWithQueries(<AdminDraftReviews />, [
      [ME_QUERY_KEY, me],
      [urgentKey, { reviews: [entry], hasMore: true } satisfies DraftReviews],
      [generalKey, { reviews: [general], hasMore: false } satisfies DraftReviews],
    ]);
    const first = byTestId(html, 'draft-queue-urgent')?.text;
    const second = byTestId(html, 'draft-queue-general')?.text;
    expect(first).toContain(entry.title);
    expect(first).not.toContain(general.title);
    expect(first).toContain('이슈 · ' + entry.origin.title);
    expect(second).toContain('시리즈 · ' + general.origin.title);
    expect(first).toContain(copy.adminDraftReviewNext);
    expect(first).toContain(copy.adminDraftReviewOverdue);
    expect(second).toContain(general.title);
    expect(second).toContain(other.nickname);
    expect(second).not.toContain(copy.adminDraftReviewNext);
    expect(second).not.toContain(copy.adminDraftReviewTarget);
    expect(byTagName(html, 'a').map((row) => row.attributes.href)).toEqual(
      [entry, general].map((row) => '/admin/markets/reviews/' + row.marketId),
    );
    expect(html).toContain('15분');
    expect(html).not.toContain(copy.adminDraftReviewStartDone);
  });
  it('uses the server clock for age and the supplied KST target across the night', () => {
    expect(draftReviewElapsed(entry)).toBe('9시간 16분 경과');
    const html = marker(entry);
    expect(html).toContain(formatKst(entry.enteredAt));
    expect(html).toContain(formatKst(entry.targetAt!));
    expect(html).toContain('9시간 16분 경과');
    expect(html).toContain(copy.adminDraftReviewOverdue);
    expect(byTestId(html, 'draft-review-start')?.text).toBe(copy.adminDraftReviewStart);
    expect(draftReviewElapsed({ ...entry, asOf: 'invalid' })).toBe(copy.adminObservationNone);
    expect(draftReviewElapsed({ ...entry, asOf: '2025-12-15T00:00:00.000Z' })).toBe(
      copy.adminObservationNone,
    );
  });
  it('shows who is reviewing without changing permissions, including after the reviewer loses the role', () => {
    for (const isAdmin of [true, false]) {
      const html = marker({ ...claimed, reviewer: { ...other, isAdmin } });
      expect(html).toContain(other.nickname);
      expect(html).toContain(formatKst(claimed.startedAt!));
      expect(html.includes(copy.adminMarketAssignedAdminFormer)).toBe(!isAdmin);
      expect(byTestId(html, 'draft-review-start')).toBeUndefined();
      expect(byTestId(html, 'draft-review-transfer')?.text).toBe(copy.adminDraftReviewTransfer);
      expect(byTestId(html, 'draft-review-release')?.text).toBe(copy.adminDraftReviewRelease);
      expect(html).toContain(copy.adminDraftReviewHint);
    }
    expect(
      marker({ ...claimed, reviewer: { ...other, nickname: null, isAdmin: false } }),
    ).toContain(copy.postAuthorFormer);
    const released = marker({ ...claimed, revision: 2, reviewer: null });
    expect(released).toContain(formatKst(claimed.startedAt!));
    expect(byTestId(released, 'draft-review-start')).toBeDefined();
  });
  it('hides controls and stale reviewer data after loss of access, replacement or a failed refresh', () => {
    for (const html of [
      marker(claimed, 'user'),
      marker({ ...claimed, marketId: general.marketId }),
      marker(claimed, 'admin', new ApiError(403, undefined)),
      marker(claimed, 'admin', new ApiError(404, undefined)),
    ]) {
      expect(byTestId(html, 'draft-review-marker')).toBeUndefined();
      expect(html).not.toContain(other.nickname);
    }
    expect(
      reviewerFailure(new ApiError(409, { code: 'ISSUE_TRIAGE_CONFLICT', message: 'changed' })),
    ).toBe(copy.adminDraftReviewConflict);
    expect(reviewerFailure(new ApiError(404, undefined))).toBe(copy.adminDraftReviewGone);
  });
  it('sends only the pinned reviewer revision, actor and relevant action fields', () => {
    expect(reviewerChange(entry, me.id, 'start')).toEqual({
      action: 'start',
      expectedAccountId: me.id,
      expectedRevision: 0,
    });
    expect(reviewerChange(claimed, me.id, 'start')).toBeNull();
    const common = { expectedAccountId: me.id, expectedRevision: 1, reason: '교대 시간' };
    expect(reviewerChange(claimed, me.id, 'release', ' 교대 시간 ')).toEqual({
      ...common,
      action: 'release',
    });
    expect(reviewerChange(claimed, me.id, 'transfer', ' 교대 시간 ', me.id)).toEqual({
      ...common,
      action: 'transfer',
      reviewerId: me.id,
    });
    for (const action of ['transfer', 'release'] as const) {
      expect(reviewerChange(claimed, undefined, action, common.reason, me.id)).toBeNull();
      expect(reviewerChange(entry, me.id, action, common.reason, me.id)).toBeNull();
      for (const reason of [' ', 'a'.repeat(501), 'bad\0text'])
        expect(reviewerChange(claimed, me.id, action, reason, me.id)).toBeNull();
    }
    for (const id of ['', other.id])
      expect(reviewerChange(claimed, me.id, 'transfer', common.reason, id)).toBeNull();
    expect(sameReviewer(claimed, { ...claimed, asOf: '2026-12-15T00:00:00.000Z' })).toBe(true);
    expect(sameReviewer(claimed, { ...claimed, revision: 3 })).toBe(false);
    expect(sameReviewer(claimed, { ...claimed, reviewer: null })).toBe(false);
    expect(sameReviewer(claimed, general)).toBe(false);
  });
});
