import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '@/lib/api';
import { IdempotencyKeys } from '@/lib/idempotency';
import {
  ADMIN_ACTIONS_KEY,
  ADMIN_MODERATION_KEY,
  adminCommentModerationKey,
  adminPostModerationKey,
  adminProfileModerationKey,
  adminReportQueueKey,
  adminUserModerationKey,
} from '@/lib/moderation';
import { getQueryClient } from '@/lib/query-client';
import {
  adminActionsInfiniteQueryOptions,
  adminCommentModerationQueryOptions,
  adminPostModerationQueryOptions,
  adminProfileModerationQueryOptions,
  adminReportQueueInfiniteQueryOptions,
  adminUserModerationQueryOptions,
  moderationOptions,
  restrictAccount,
} from './use-admin-moderation';

/**
 * The operators' wiring (#50, ADR-0081), with the API client's methods stubbed: the request each
 * read and each action sends, the keys, and that an answer — or a refusal the API gave — re-reads
 * the whole moderation area. Nothing renders (vitest runs under `environment: 'node'`).
 */

const POST = 'b7c9a1d2-6f34-4e58-9b0a-2d1e5f8c7a46';
const COMMENT = '9b2e3c1d-4f5a-4b6c-8d7e-0f1a2b3c4d5e';
const ACTION = '33333333-3333-4333-8333-333333333333';
const USER = 'Qz8kL2mN4pR6sT8vX0yA2bC4dE6fG8hJ';

const answer = (data: unknown, meta?: unknown) =>
  ({
    data: meta === undefined ? { data } : { data, meta },
    response: new Response(null, { status: 200 }),
  }) as never;

const restriction = { id: ACTION, type: 'account_restriction' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the operators’ reads', () => {
  it('ask for each half of the queue, a page per cursor', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue(answer([], { nextCursor: null }));
    const pending = adminReportQueueInfiniteQueryOptions('pending');
    expect(pending.queryKey).toEqual(adminReportQueueKey('pending'));
    await pending.queryFn({ pageParam: undefined });
    expect(get).toHaveBeenLastCalledWith('/api/v1/admin/reports', {
      params: { query: { status: 'pending' } },
    });
    await adminReportQueueInfiniteQueryOptions('resolved').queryFn({ pageParam: 'c2' });
    expect(get).toHaveBeenLastCalledWith('/api/v1/admin/reports', {
      params: { query: { status: 'resolved', cursor: 'c2' } },
    });
    const actions = adminActionsInfiniteQueryOptions();
    expect(actions.queryKey).toEqual(ADMIN_ACTIONS_KEY);
    await actions.queryFn({ pageParam: undefined });
    expect(get).toHaveBeenLastCalledWith('/api/v1/admin/moderation/actions', {
      params: { query: {} },
    });
  });

  it('ask for each page by its target, uuids lower-cased', async () => {
    const get = vi.spyOn(api, 'GET').mockResolvedValue(answer({}));
    const post = adminPostModerationQueryOptions(POST.toUpperCase());
    expect(post.queryKey).toEqual(adminPostModerationKey(POST));
    await post.queryFn();
    expect(get).toHaveBeenLastCalledWith('/api/v1/admin/moderation/posts/{postId}', {
      params: { path: { postId: POST } },
    });
    const comment = adminCommentModerationQueryOptions(COMMENT);
    expect(comment.queryKey).toEqual(adminCommentModerationKey(COMMENT));
    await comment.queryFn();
    expect(get).toHaveBeenLastCalledWith('/api/v1/admin/moderation/comments/{commentId}', {
      params: { path: { commentId: COMMENT } },
    });
    const user = adminUserModerationQueryOptions(USER);
    expect(user.queryKey).toEqual(adminUserModerationKey(USER));
    await user.queryFn();
    expect(get).toHaveBeenLastCalledWith('/api/v1/admin/moderation/users/{userId}', {
      params: { path: { userId: USER } },
    });
    // A public profile's 운영 link names the public id (owner decision 2026-10-21): lower-cased.
    const profile = adminProfileModerationQueryOptions('K7M2P9QX4Z');
    expect(profile.queryKey).toEqual(adminProfileModerationKey('k7m2p9qx4z'));
    await profile.queryFn();
    expect(get).toHaveBeenLastCalledWith('/api/v1/admin/moderation/profiles/{publicId}', {
      params: { path: { publicId: 'k7m2p9qx4z' } },
    });
    for (const options of [post, comment, user, profile]) {
      expect(options.refetchOnMount).toBe('always');
    }
  });
});

describe('the operators’ actions', () => {
  const reason = { reason: 'spam' as const, note: null, expectedAccountId: 'admin-1' };

  it('go to the route of each action', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue(answer({}));
    const { mutationFn } = moderationOptions(getQueryClient(), () => undefined, { key: null });
    await mutationFn({ kind: 'hide-post', postId: POST.toUpperCase(), body: reason });
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/moderation/posts/{postId}/hide', {
      params: { path: { postId: POST } },
      body: reason,
    });
    await mutationFn({ kind: 'hide-comment', commentId: COMMENT, body: reason });
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/moderation/comments/{commentId}/hide', {
      params: { path: { commentId: COMMENT } },
      body: reason,
    });
    const warning = { ...reason, subject: { type: 'profile' as const } };
    await mutationFn({ kind: 'warn', userId: USER, body: warning });
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/moderation/users/{userId}/warn', {
      params: { path: { userId: USER } },
      body: warning,
    });
    for (const kind of ['nickname-reset', 'bio-clear', 'image-remove'] as const) {
      await mutationFn({ kind, userId: USER, body: reason });
      expect(post).toHaveBeenLastCalledWith(`/api/v1/admin/moderation/users/{userId}/${kind}`, {
        params: { path: { userId: USER } },
        body: reason,
      });
    }
    const record = { reason: '이의 받아들임', expectedAccountId: 'admin-1' };
    await mutationFn({ kind: 'cancel', actionId: ACTION, body: record });
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/moderation/actions/{actionId}/cancel', {
      params: { path: { actionId: ACTION } },
      body: record,
    });
    const dismissal = { ...record, reportIds: [ACTION] };
    await mutationFn({ kind: 'dismiss', body: dismissal });
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/reports/dismiss', { body: dismissal });
  });

  it('give a writing restriction on the member, and lift or shorten it on the action (#185)', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue(answer({}));
    const { mutationFn } = moderationOptions(getQueryClient(), () => undefined, { key: null });
    for (const days of [1, 3, 7, 30, null] as const) {
      const restriction = { ...reason, days, subject: { type: 'post' as const, postId: POST } };
      await mutationFn({ kind: 'restrict', userId: USER, body: restriction });
      expect(post).toHaveBeenLastCalledWith(
        '/api/v1/admin/moderation/users/{userId}/writing-restriction',
        { params: { path: { userId: USER } }, body: restriction },
      );
    }
    const shortening = {
      endsAt: '2026-10-25T06:00:00.000Z',
      reason: '이의 일부 인정',
      expectedAccountId: 'admin-1',
    };
    await mutationFn({ kind: 'shorten', actionId: ACTION.toUpperCase(), body: shortening });
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/moderation/actions/{actionId}/shorten', {
      params: { path: { actionId: ACTION } },
      body: shortening,
    });
    const lift = { reason: '소명 확인', expectedAccountId: 'admin-1' };
    await mutationFn({ kind: 'lift', actionId: ACTION, body: lift });
    expect(post).toHaveBeenLastCalledWith('/api/v1/admin/moderation/actions/{actionId}/lift', {
      params: { path: { actionId: ACTION } },
      body: lift,
    });
  });

  it('restrict an account in one request; its changes are any restriction’s (#139)', async () => {
    const post = vi.spyOn(api, 'POST').mockResolvedValue(answer(restriction));
    const { mutationFn } = moderationOptions(getQueryClient(), () => undefined, { key: null });
    for (const days of [1, 3, 7, 30, null] as const) {
      const body = {
        reason: 'multi_account' as const,
        note: '같은 사람의 계정 여럿',
        days,
        subject: null,
        memo: days === null ? '운영자만 읽는 메모' : null,
        expectedAccountId: 'admin-1',
      };
      await mutationFn({ kind: 'account-restrict', userId: USER, body });
      expect(post).toHaveBeenLastCalledWith(
        '/api/v1/admin/moderation/users/{userId}/account-restriction',
        {
          params: {
            path: { userId: USER },
            header: { 'Idempotency-Key': expect.any(String) as string },
          },
          body,
        },
      );
    }
  });

  describe('an account restriction’s request id', () => {
    const refusal = (status: number, code: string) =>
      ({
        error: { error: { code, message: '' } },
        response: new Response(null, { status }),
      }) as never;
    function setup() {
      const stored = new Map<string, string>();
      const storage = {
        getItem: (name: string) => stored.get(name) ?? null,
        setItem: (name: string, value: string) => void stored.set(name, value),
        removeItem: (name: string) => void stored.delete(name),
      };
      const post = vi.spyOn(api, 'POST');
      const body = (expectedAccountId: string, days: 7 | 30 = 7) => ({
        reason: 'multi_account' as const,
        note: '같은 사람의 계정 여럿',
        days,
        subject: null,
        memo: null,
        expectedAccountId,
      });
      /** One open dialog on `userId`: its handle on the tab's keys and the id it still waits on. */
      const dialog = (userId = USER) => {
        const keys = new IdempotencyKeys('admin-1', storage, 'account-restriction-key');
        const sent = { key: null };
        return (days: 7 | 30 = 7) => restrictAccount(userId, body('admin-1', days), keys, sent);
      };
      /** A new handle each time, as a dialog opened again or a reloaded page has. */
      const send = (userId = USER, days: 7 | 30 = 7) => dialog(userId)(days);
      const keys = () =>
        post.mock.calls.map(
          (call) =>
            (call[1] as { params: { header: Record<string, string> } }).params.header[
              'Idempotency-Key'
            ],
        );
      return { post, body, dialog, send, keys };
    }

    it('is kept until the server judged that request', async () => {
      const { post, send, keys } = setup();
      post.mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(send()).rejects.toThrow('fetch failed');
      // Neither says whether the first send restricted.
      for (const [status, code] of [
        [503, 'INTERNAL'],
        [409, 'TRANSACTION_BUSY'],
      ] as const) {
        post.mockResolvedValueOnce(refusal(status, code));
        await expect(send()).rejects.toMatchObject({ code });
      }
      // Another member's restriction is another request.
      post.mockResolvedValueOnce(answer(restriction));
      await send('another-member');
      // Other terms under the spent id: it had restricted, and the next one is new.
      post.mockResolvedValueOnce(refusal(409, 'DUPLICATE_REQUEST'));
      await expect(send(USER, 30)).rejects.toMatchObject({ code: 'DUPLICATE_REQUEST' });
      for (let sent = 0; sent < 2; sent += 1) {
        post.mockResolvedValueOnce(answer(restriction));
        await send(USER, 30);
      }
      const [first, second, third, other, fifth, sixth, seventh] = keys();
      expect([second, third, fifth]).toEqual([first, first, first]);
      expect(new Set([first, other, sixth, seventh]).size).toBe(4);
    });

    it.each([
      ['the restriction it made', answer(restriction)],
      ['the refusal of other terms', refusal(409, 'DUPLICATE_REQUEST')],
    ])('outlives an older send of a spent id answered late with %s', async (_name, lateAnswer) => {
      const { post, send, keys } = setup();
      let late!: () => void;
      post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            late = () => resolve(lateAnswer);
          }),
      );
      // The same id twice, from a page left while its send was out and the one opened after it.
      const older = send().catch(() => undefined);
      post.mockResolvedValueOnce(answer(restriction));
      await send();
      post.mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(send()).rejects.toThrow('fetch failed');
      late();
      await older;
      post.mockResolvedValueOnce(answer(restriction));
      await send();
      const [first, second, newer, repeated] = keys();
      expect(second).toBe(first);
      expect(newer).not.toBe(first);
      expect(repeated).toBe(newer);
    });

    it.each([
      ['before', 'the restriction it made', answer(restriction)],
      ['after', 'the refusal of a spent id', refusal(409, 'DUPLICATE_REQUEST')],
    ] as const)(
      'is repeated by an open dialog when another send of it succeeds %s its own answer is lost, until %s',
      async (order, _name, judged) => {
        const { post, dialog, keys } = setup();
        let succeed!: () => void, lose!: () => void;
        post
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                succeed = () => resolve(answer(restriction));
              }),
          )
          .mockImplementationOnce(
            () =>
              new Promise((_resolve, reject) => {
                lose = () => reject(new TypeError('fetch failed'));
              }),
          );
        // A dialog left while its send was out, and the one opened after it on the same member.
        const left = dialog()();
        const open = dialog();
        const own = expect(open()).rejects.toThrow('fetch failed');
        if (order === 'before') {
          succeed();
          await left;
          lose();
          await own;
        } else {
          lose();
          await own;
          succeed();
          await left;
        }
        // Its own send is not judged yet, so its next press repeats it.
        post.mockResolvedValueOnce(judged);
        await open().catch(() => undefined);
        post.mockResolvedValueOnce(answer(restriction));
        await open();
        const [first, second, repeated, next] = keys();
        expect([second, repeated]).toEqual([first, first]);
        expect(next).not.toBe(first);
      },
    );

    it('belongs to the dialog the mutation was made for', async () => {
      const { post, body, keys } = setup();
      const dialog = () =>
        moderationOptions(getQueryClient(), () => undefined, { key: null }).mutationFn;
      const send = (mutationFn: ReturnType<typeof dialog>) =>
        mutationFn({ kind: 'account-restrict', userId: 'twice', body: body('admin-1') });
      let succeed!: () => void;
      post.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            succeed = () => resolve(answer(restriction));
          }),
      );
      const left = send(dialog());
      const open = dialog();
      post.mockRejectedValueOnce(new TypeError('fetch failed'));
      await expect(send(open)).rejects.toThrow('fetch failed');
      succeed();
      await left;
      post.mockResolvedValueOnce(answer(restriction));
      await send(open);
      const [first, second, repeated] = keys();
      expect([second, repeated]).toEqual([first, first]);
    });

    it('outlives the press without a session storage, for its admin alone', async () => {
      // The node runner has no `window`: the ids are kept in memory, as where storage throws.
      const { post, body, keys } = setup();
      post.mockRejectedValue(new TypeError('fetch failed'));
      for (const by of ['admin-a', 'admin-b', 'admin-a'])
        await expect(restrictAccount(USER, body(by))).rejects.toThrow('fetch failed');
      const [first, other, repeated] = keys();
      expect(repeated).toBe(first);
      expect(other).not.toBe(first);
    });
  });

  it('re-read the whole area on an answer and on a refusal, never on a lost request', async () => {
    const queryClient = getQueryClient();
    const keys = [adminReportQueueKey('pending'), ADMIN_ACTIONS_KEY, adminPostModerationKey(POST)];
    const seed = () => {
      for (const key of keys) queryClient.setQueryData(key, {});
    };
    const stale = () => keys.map((key) => queryClient.getQueryState(key)?.isInvalidated);
    const options = moderationOptions(queryClient, () => undefined, { key: null });

    seed();
    await options.onSuccess();
    expect(stale()).toEqual([true, true, true]);

    queryClient.clear();
    seed();
    await options.onError(new TypeError('Failed to fetch'));
    expect(stale()).toEqual([false, false, false]);

    await options.onError(
      new ApiError(409, {
        code: 'MODERATION_NOT_ALLOWED',
        message: 'hidden',
        details: { reason: 'hidden' },
      }),
    );
    expect(stale()).toEqual([true, true, true]);
    expect(queryClient.getQueryCache().findAll({ queryKey: ADMIN_MODERATION_KEY })).toHaveLength(3);
    queryClient.clear();
  });

  it('asks for the session again when the cookie is another account’s', async () => {
    const onSessionChanged = vi.fn();
    await moderationOptions(getQueryClient(), onSessionChanged, { key: null }).onError(
      new ApiError(403, {
        code: 'FORBIDDEN',
        message: 'forbidden',
        details: [{ path: ['expectedAccountId'], message: 'not the signed-in account' }],
      }),
    );
    expect(onSessionChanged).toHaveBeenCalledTimes(1);
  });
});
