import { type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { copy } from '@/copy';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import {
  type AdminCommentModeration,
  type AdminModerationAction,
  type AdminUserModeration,
} from '@/lib/api';
import { adminCommentModerationKey, adminUserModerationKey } from '@/lib/moderation';
import { byTestId, renderWithQueries, testIdsStartingWith } from '@/test/render';
import { CommentModeration } from './item-moderation';
import {
  ActionRows,
  type DialogSpec,
  accountRestrictDialog,
  cancelDialog,
  liftDialog,
  restrictDialog,
  shortenDialog,
} from './moderation-parts';
import { UserModeration } from './user-moderation';

vi.mock('next/navigation', () => ({ usePathname: () => '/admin/moderation/users/x' }));

/**
 * What the moderation rows and pages offer, and to whom: one operator gives, shortens, lifts and
 * cancels an account restriction; on their own post, comment or profile they hide, un-hide and
 * dismiss, and nothing else.
 */

const VIEWER = 'admin-1';
const MEMBER = {
  id: 'member-1',
  nickname: '회원하나',
  publicId: 'abcdefghjk',
  role: 'user' as const,
};
const ME = [ME_QUERY_KEY, { id: VIEWER, role: 'admin' }] as const;

const action = (overrides: Partial<AdminModerationAction> = {}): AdminModerationAction => ({
  id: '11111111-1111-4111-8111-111111111111',
  type: 'account_restriction',
  user: MEMBER,
  subject: null,
  reason: { code: 'multi_account', note: '같은 사람의 계정' },
  createdBy: { id: VIEWER, nickname: '운영자하나' },
  createdAt: '2026-12-20T03:00:00.000Z',
  endsAt: null,
  endChanges: [],
  memo: null,
  removed: null,
  reportCount: 0,
  cancelledAt: null,
  cancelledBy: null,
  cancelReason: null,
  aboutViewer: false,
  ...overrides,
});

const rows = (one: AdminModerationAction) =>
  renderWithQueries(<ActionRows actions={[one]} onOpen={() => undefined} />, [ME]);
const buttons = (html: string) =>
  ['lift', 'shorten', 'cancel'].filter(
    (name) => byTestId(html, `moderation-action-${name}`) !== undefined,
  );

describe('an action’s row', () => {
  it('offers 조기 해제, 감경 and 조치 취소 of a standing restriction of either kind', () => {
    for (const type of ['account_restriction', 'writing_restriction'] as const) {
      expect(buttons(rows(action({ type })))).toEqual(['lift', 'shorten', 'cancel']);
    }
    // One that has ended can still be cancelled, and a cancelled one takes nothing more.
    expect(buttons(rows(action({ endsAt: '2026-12-20T04:00:00.000Z' })))).toEqual(['cancel']);
    expect(
      buttons(
        rows(
          action({
            cancelledAt: '2026-12-20T05:00:00.000Z',
            cancelledBy: { id: VIEWER, nickname: '운영자하나' },
            cancelReason: '이의 인정',
          }),
        ),
      ),
    ).toEqual([]);
  });

  it('offers on the operator’s own item only the cancellation of a hiding', () => {
    const own = { ...MEMBER, id: VIEWER, role: 'admin' as const };
    const mine = { user: own, aboutViewer: true, createdBy: null };
    expect(buttons(rows(action({ ...mine, type: 'hide' })))).toEqual(['cancel']);
    for (const type of ['account_restriction', 'writing_restriction', 'warning'] as const) {
      expect(buttons(rows(action({ ...mine, type })))).toEqual([]);
    }
  });

  it('shows an account restriction’s memo, and none when there is none', () => {
    expect(byTestId(rows(action({ memo: '같은 기기' })), 'moderation-action-memo')?.text).toBe(
      `${copy.adminModerationAccountMemoLabel}같은 기기`,
    );
    expect(byTestId(rows(action()), 'moderation-action-memo')).toBeUndefined();
  });
});

describe('the dialogs of a restriction', () => {
  const confirmOf = (spec: DialogSpec) => (spec.kind === 'action' ? undefined : spec.confirm);

  it('take a last look for an account restriction’s every step, and for no writing restriction’s', () => {
    expect(confirmOf(accountRestrictDialog(MEMBER, []))).toMatchObject({
      title: copy.adminModerationAccountRestrictConfirmTitle,
      body: copy.adminModerationAccountRestrictConfirmBody,
    });
    for (const [dialog, title] of [
      [liftDialog, copy.adminModerationAccountLiftConfirmTitle],
      [shortenDialog, copy.adminModerationAccountShortenConfirmTitle],
      [cancelDialog, copy.adminModerationAccountCancelConfirmTitle],
    ] as const) {
      expect(confirmOf(dialog(action()))).toMatchObject({
        title,
        body: copy.adminModerationAccountChangeConfirmBody,
      });
      expect(confirmOf(dialog(action({ type: 'writing_restriction' })))).toBeUndefined();
    }
    expect(confirmOf(restrictDialog(MEMBER, []))).toBeUndefined();
  });

  it('send the one request of each step, naming the admin on screen', () => {
    const restrict = accountRestrictDialog(MEMBER, []);
    if (restrict.kind !== 'account') throw new Error('an account restriction’s dialog');
    expect(
      restrict.build({
        reason: 'spam',
        note: '설명',
        memo: null,
        subject: null,
        days: 7,
        expectedAccountId: VIEWER,
      }),
    ).toEqual({
      kind: 'account-restrict',
      userId: MEMBER.id,
      body: {
        reason: 'spam',
        note: '설명',
        memo: null,
        subject: null,
        days: 7,
        expectedAccountId: VIEWER,
      },
    });
    const kinds = [liftDialog, shortenDialog, cancelDialog].map((dialog) => {
      const spec = dialog(action());
      if (spec.kind !== 'record') throw new Error('a record’s dialog');
      return spec.build({
        reason: '소명 확인',
        endsAt: '2026-12-25T06:00:00.000Z',
        expectedAccountId: VIEWER,
      }).kind;
    });
    expect(kinds).toEqual(['lift', 'shorten', 'cancel']);
  });
});

describe('a comment’s page', () => {
  const COMMENT = '33333333-3333-4333-8333-333333333333';
  const page = (authorId: string, reported: boolean): string => {
    const comment: AdminCommentModeration = {
      id: COMMENT,
      state: 'published',
      parentId: null,
      body: '댓글',
      post: { id: '44444444-4444-4444-8444-444444444444', title: '글', state: 'published' },
      author: { ...MEMBER, id: authorId },
      createdAt: '2026-12-20T03:00:00.000Z',
      editedAt: null,
      deletedAt: null,
      hiddenAt: null,
      purgedAt: null,
      revisions: [],
      reports: reported
        ? [
            {
              id: '22222222-2222-4222-8222-222222222222',
              target: {
                type: 'comment',
                commentId: COMMENT,
                postId: '44444444-4444-4444-8444-444444444444',
              },
              reason: 'spam',
              description: null,
              status: 'pending',
              createdAt: '2026-12-20T03:00:00.000Z',
              reporter: null,
              resolvedAt: null,
              resolvedBy: null,
              dismissalReason: null,
              actionId: null,
              aboutViewer: authorId === VIEWER,
            },
          ]
        : [],
      reporterCount: reported ? 1 : 0,
      actions: [],
      authorActions: [],
    };
    return renderWithQueries(<CommentModeration commentId={COMMENT} />, [
      ME,
      [adminCommentModerationKey(COMMENT), comment],
    ]);
  };
  const offered = (html: string) =>
    ['hide', 'warn', 'restrict', 'account-restrict', 'dismiss'].filter(
      (name) => byTestId(html, `moderation-${name}`) !== undefined,
    );

  it('offers every action about another member’s comment', () => {
    const html = page(MEMBER.id, true);
    expect(byTestId(html, 'moderation-own')).toBeUndefined();
    expect(offered(html)).toEqual(['hide', 'warn', 'restrict', 'account-restrict', 'dismiss']);
  });

  it('offers on the operator’s own comment its hiding and the dismissal of its reports alone', () => {
    const html = page(VIEWER, true);
    expect(byTestId(html, 'moderation-own')?.text).toBe(copy.adminModerationOwnNotice);
    expect(offered(html)).toEqual(['hide', 'dismiss']);
    expect(offered(page(VIEWER, false))).toEqual(['hide']);
  });
});

describe('a member’s page', () => {
  const page = (userId: string): string => {
    const member: AdminUserModeration = {
      user: { ...MEMBER, id: userId },
      bio: '소개',
      imageUrl: null,
      reporterCount: 1,
      reports: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          target: { type: 'profile', userId },
          reason: 'spam',
          description: null,
          status: 'pending',
          createdAt: '2026-12-20T03:00:00.000Z',
          reporter: null,
          resolvedAt: null,
          resolvedBy: null,
          dismissalReason: null,
          actionId: null,
          aboutViewer: userId === VIEWER,
        },
      ],
      actions: [],
    };
    const node: ReactNode = <UserModeration userId={userId} />;
    return renderWithQueries(node, [ME, [adminUserModerationKey(userId), member]]);
  };
  const offered = (html: string) =>
    testIdsStartingWith(html, 'moderation-').filter((id) =>
      ['warn', 'restrict', 'account-restrict', 'nickname-reset', 'bio-clear', 'dismiss']
        .map((name) => `moderation-${name}`)
        .includes(id),
    );

  it('offers every action on another member, 계정 제한 among them', () => {
    const html = page(MEMBER.id);
    expect(byTestId(html, 'moderation-own')).toBeUndefined();
    expect(offered(html)).toEqual([
      'moderation-warn',
      'moderation-restrict',
      'moderation-account-restrict',
      'moderation-nickname-reset',
      'moderation-bio-clear',
      'moderation-dismiss',
    ]);
    expect(byTestId(html, 'moderation-account-restrict')?.text).toBe('계정 제한');
  });

  it('offers on the operator’s own page only the dismissal of its reports', () => {
    const html = page(VIEWER);
    expect(byTestId(html, 'moderation-own')?.text).toBe(copy.adminModerationOwnNotice);
    expect(offered(html)).toEqual(['moderation-dismiss']);
  });
});
