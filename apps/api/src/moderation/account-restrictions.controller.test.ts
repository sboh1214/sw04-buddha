/**
 * 계정 제한 (#139, ADR-0085; ADR-0069 decision 1 #57-12…#57-15, decision 3 #37-8, #37-9, decision 4
 * #139 and #140 rows) against the docker `test` profile. Pinned: one admin restricts a member's
 * account at once for 1, 3, 7 or 30 days or 무기한 — the term counted from the restriction, its time
 * read after every lock it waited on — and brings its end forward (감경), lifts it early and
 * cancels it at once where a writing restriction is; never their own account's; two admins acting
 * on one restriction are taken one after the other, the later one refused what is no longer there.
 * Under it the member's public profile items take no new value (RESTRICTED, kind `account`,
 * clearing open) and an order is refused by the trading check #119 calls (`assertCanTrade`), while
 * writing, likes, reports, the 관심 등록, the balance and every record stay as they were; a term
 * ends by itself; restricted twice, the later end governs, and with a writing restriction the later
 * of the two (the account restriction on a tie). The member reads the restriction, its reason and
 * end, never who did it nor the operators' memo, nor does an admin it is about. Nothing of it is
 * public. It cancels the member's resting orders in every market as 계정 제한 (#178, ADR-0113), but
 * those in a market held for a ledger failure, which its recovery ends; none comes back when it
 * ends. Its notices pass the member's 수신 설정 per notice (#56, ADR-0162). Skips when TEST_* are
 * unset.
 */
import { randomUUID } from 'node:crypto';
import { lockAdminRoles, lockMarket, schema, TransactionBusyError } from '@buddha/db';
import {
  balanceOf,
  checkOrderInvariants,
  completeOnboarding,
  createComment,
  createFill,
  createConfiguredOpenMarket,
  TEST_MM_TRADING_LIQUIDITY,
  createMarket,
  createMarketPause,
  createModerationAction,
  createNotice,
  createPosition,
  createPost,
  createSettlementRecord,
  createProvisionalMarket,
  createReport,
  createStartGrant,
  fundMarketMakerFunds,
  ledgerOf,
  openOrderIntake,
  placeTestOrder,
  resumeMarket,
} from '@buddha/db/test';
import {
  WRITE_LIMITS,
  adminModerationActionSchema,
  adminUserModerationSchema,
  myModerationActionSchema,
  myRestrictionSchema,
  notificationSchema,
  restrictedDetailsSchema,
  type AdminModerationAction,
  type MyModerationAction,
  type Notification,
  type RestrictedDetails,
} from '@buddha/shared';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { PhoneHasher } from '../identity/phone-hash.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { PUBLIC_ROUTES } from '../surface/registry.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { setNotificationSetting } from '../test/notification-settings.js';
import { pngOf } from '../test/png.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';
import { ModerationService } from './moderation.service.js';
import {
  accountRestrictionOf,
  assertCanTrade,
  assertNotRestricted,
  restrictionInForce,
} from './restrictions.js';

/** setup-env.ts fixes WEB_ORIGIN to this. */
const TRUSTED_ORIGIN = 'http://localhost:3000';

const DAY_MS = 24 * 60 * 60 * 1_000;

type Res = { statusCode: number; body: string; json: <T>() => T };

const doc = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

describe.skipIf(!hasTestInfra)('/api/v1 account restriction (integration)', () => {
  let t: TestApp;
  let member: TestUser;
  let other: TestUser;
  let admin: TestUser;
  let second: TestUser;
  let market: Awaited<ReturnType<typeof createMarket>>;
  let post: Awaited<ReturnType<typeof createPost>>;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
    member = await onboarded();
    other = await onboarded();
    admin = await anAdmin();
    second = await anAdmin();
    market = await createMarket(t.db, { title: '기준금리 인하' });
    post = await createPost(t.db, { marketId: market.id, authorId: member.id, text: '본문' });
  });

  async function onboarded(): Promise<TestUser> {
    const user = await signUpTestUser(t);
    await completeOnboarding(t.db, { userId: user.id });
    return user;
  }
  async function anAdmin(): Promise<TestUser> {
    const user = await onboarded();
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, user.id));
    await t.app.get(AdminGuard).invalidate(user.id);
    return user;
  }

  const call = (
    method: 'POST' | 'PUT' | 'PATCH',
    url: string,
    payload: Record<string, unknown>,
    who: TestUser,
    headers: Record<string, string> = {},
  ) =>
    t.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        origin: TRUSTED_ORIGIN,
        'content-type': 'application/json',
        cookie: who.cookie,
        ...headers,
      },
      payload: JSON.stringify({ expectedAccountId: who.id, ...payload }),
    });
  const send = (url: string, payload: Record<string, unknown>, who: TestUser) =>
    call('POST', url, payload, who);
  const read = (url: string, who?: TestUser) =>
    t.app.inject({
      method: 'GET',
      url: `/api/v1${url}`,
      headers: who ? { cookie: who.cookie } : {},
    });
  const dataOf = <T>(res: Res, status = 200): T => {
    expect(res.statusCode, res.body).toBe(status);
    return res.json<{ data: T }>().data;
  };
  const errorOf = (res: Res, status: number, code: string) => {
    expect(res.statusCode, res.body).toBe(status);
    const error = res.json<{ error: { code: string; details: unknown } }>().error;
    expect(error.code).toBe(code);
    return error.details;
  };
  const refusalOf = (res: Res) =>
    (errorOf(res, 409, 'MODERATION_NOT_ALLOWED') as { reason: string }).reason;
  const restrictedOf = (res: Res): RestrictedDetails =>
    restrictedDetailsSchema.parse(errorOf(res, 403, 'RESTRICTED'));
  const actionOf = (res: Res): AdminModerationAction =>
    adminModerationActionSchema.parse(dataOf(res));

  const NOTE = '여러 계정으로 같은 시장 거래';
  /** Each call is a request of its own, unless `key` names one (null: none is sent). */
  const restricting = (
    days: number | null,
    who: TestUser = member,
    extra: Record<string, unknown> = {},
    by: TestUser = admin,
    key: string | null = randomUUID(),
  ) =>
    call(
      'POST',
      `/admin/moderation/users/${who.id}/account-restriction`,
      { reason: 'multi_account', note: NOTE, days, ...extra },
      by,
      key === null ? {} : { 'idempotency-key': key },
    );
  /** The restriction `admin` puts in force. */
  const restrict = async (
    days: number | null,
    who: TestUser = member,
    extra: Record<string, unknown> = {},
  ): Promise<AdminModerationAction> => actionOf(await restricting(days, who, extra));
  const changing = (
    actionId: string,
    change: 'shorten' | 'lift' | 'cancel',
    extra: Record<string, unknown> = {},
    by: TestUser = admin,
  ) =>
    send(
      `/admin/moderation/actions/${actionId}/${change}`,
      { reason: `${change} 사유`, ...extra },
      by,
    );
  const change = async (
    actionId: string,
    kind: 'shorten' | 'lift' | 'cancel',
    extra: Record<string, unknown> = {},
    by: TestUser = admin,
  ): Promise<AdminModerationAction> => actionOf(await changing(actionId, kind, extra, by));
  const mine = async (who: TestUser = member) =>
    myRestrictionSchema.parse(dataOf(await read('/me/moderation/restriction', who)));
  const myActions = async (who: TestUser = member): Promise<MyModerationAction[]> =>
    dataOf<unknown[]>(await read('/me/moderation/actions', who)).map((item) =>
      myModerationActionSchema.parse(item),
    );
  const audits = (type: string) =>
    t.db.select().from(schema.adminActions).where(eq(schema.adminActions.type, type));
  const accountActions = () =>
    t.db
      .select()
      .from(schema.moderationActions)
      .where(eq(schema.moderationActions.type, 'account_restriction'));
  /** The member's inbox (#53), newest first. */
  const inboxOf = async (who: TestUser) =>
    notificationSchema.array().parse(dataOf<Notification[]>(await read('/me/notifications', who)));

  describe('one admin’s restriction', () => {
    it('is in force at once, recording who, why and when', async () => {
      const action = await restrict(7);
      expect(action).toMatchObject({
        type: 'account_restriction',
        user: { id: member.id },
        reason: { code: 'multi_account', note: NOTE },
        memo: null,
        subject: null,
        createdBy: { id: admin.id },
        cancelledAt: null,
        endChanges: [],
        aboutViewer: false,
      });
      expect(Date.parse(action.endsAt!) - Date.parse(action.createdAt)).toBe(7 * DAY_MS);
      expect(await mine()).toEqual({
        restriction: null,
        accountRestriction: { kind: 'account', endsAt: action.endsAt },
      });
      expect(await myActions()).toEqual([
        expect.objectContaining({ id: action.id, type: 'account_restriction' }),
      ]);
      expect(await audits('moderation_account_restriction')).toEqual([
        expect.objectContaining({
          adminId: admin.id,
          targetType: 'moderation_action',
          targetId: action.id,
          payload: expect.objectContaining({
            actionId: action.id,
            userId: member.id,
            reason: 'multi_account',
            note: NOTE,
            days: 7,
            endsAt: action.endsAt,
            memo: null,
            cancelledOrderIds: [],
            heldOrderIds: [],
          }) as unknown,
        }),
      ]);
      expect(await t.db.select().from(schema.approvalRequests)).toEqual([]);
    });

    it('is never an admin’s own, and no member’s to give', async () => {
      expect(refusalOf(await restricting(3, admin, {}, admin))).toBe('own');
      expect((await restricting(3, other, {}, member)).statusCode).toBe(403);
      expect((await restricting(3, { ...member, id: randomUUID() })).statusCode).toBe(404);
      expect(await accountActions()).toEqual([]);
      // Another admin's account is restricted as anyone's; that admin changes nothing of it.
      const onAdmin = await restrict(7, second);
      for (const kind of ['lift', 'cancel'] as const) {
        expect(refusalOf(await changing(onAdmin.id, kind, {}, second))).toBe('own');
      }
      expect(
        refusalOf(
          await changing(
            onAdmin.id,
            'shorten',
            { endsAt: new Date(Date.now() + DAY_MS).toISOString() },
            second,
          ),
        ),
      ).toBe('own');
      const [unchanged] = await accountActions();
      expect(unchanged).toMatchObject({ cancelledAt: null, endsAt: new Date(onAdmin.endsAt!) });
      expect(await t.db.select().from(schema.restrictionEndChanges)).toEqual([]);
    });

    it.each(['restrict', 'shorten', 'lift', 'cancel'] as const)(
      'is refused to %s once the admin’s role is revoked, though the guard passed before that',
      async (kind) => {
        const standing = kind === 'restrict' ? null : await restrict(7);
        const before = { actions: await accountActions(), inbox: await inboxOf(member) };
        const observer = await t.db.$client.connect();
        try {
          let asked: Promise<Res> | undefined;
          await t.db.transaction(async (tx) => {
            await lockAdminRoles(tx, 'exclusive');
            await tx
              .update(schema.profiles)
              .set({ role: 'user' })
              .where(eq(schema.profiles.userId, admin.id));
            asked =
              standing === null
                ? restricting(7)
                : changing(
                    standing.id,
                    kind as 'shorten',
                    kind === 'shorten'
                      ? { endsAt: new Date(Date.now() + DAY_MS).toISOString() }
                      : {},
                  );
            await waitForLockWaiter(observer, 'the write behind the revocation');
          });
          errorOf(await asked!, 403, 'FORBIDDEN');
        } finally {
          observer.release();
        }
        expect({ actions: await accountActions(), inbox: await inboxOf(member) }).toEqual(before);
      },
    );

    it('asks the role again at every attempt: revoked between two of them, nothing is restricted', async () => {
      const lock = vi
        .spyOn(t.app.get(ModerationService), 'lockProfile')
        .mockImplementationOnce(async () => {
          await t.db
            .update(schema.profiles)
            .set({ role: 'user' })
            .where(eq(schema.profiles.userId, admin.id));
          throw new TransactionBusyError();
        });
      errorOf(await restricting(7), 403, 'FORBIDDEN');
      expect(lock).toHaveBeenCalledOnce();
      lock.mockRestore();
      expect(await accountActions()).toEqual([]);
    });

    it('restricts once per request id: a repeat answers the restriction it made while that stands, a new id gives another', async () => {
      const key = randomUUID();
      const extra = { subject: { type: 'post', postId: post.id }, memo: '메모' };
      const ask = (days = 7, who = member, more = {}, by = admin) =>
        restricting(days, who, { ...extra, ...more }, by, key);
      errorOf(await restricting(7, member, {}, admin, null), 400, 'VALIDATION_ERROR');
      // The answer to a send may be lost: the same one again, and at the same time.
      const [first, twin] = (await Promise.all([ask(), ask()])).map(actionOf);
      expect(twin).toEqual(first);
      expect(actionOf(await ask())).toEqual(first);
      expect(await accountActions()).toHaveLength(1);
      expect(await audits('moderation_account_restriction')).toHaveLength(1);
      expect(await inboxOf(member)).toHaveLength(1);
      // The id is spent on those terms and that member.
      for (const res of [
        await ask(30),
        await ask(7, member, { memo: null }),
        await ask(7, member, { subject: null }),
        await ask(7, other, { subject: null }),
      ])
        errorOf(res, 409, 'DUPLICATE_REQUEST');
      // Another id, or another admin's same one, is another restriction.
      const again = await restrict(7, member, extra);
      const theirs = actionOf(await ask(7, member, {}, second));
      expect(new Set([first!.id, again.id, theirs.id]).size).toBe(3);
      expect(await accountActions()).toHaveLength(3);
    });

    it.each([
      ['was cancelled', 'cancel', {}],
      ['was lifted', 'lift', {}],
      ['was shortened', 'shorten', { endsAt: new Date(Date.now() + DAY_MS).toISOString() }],
    ] as const)(
      'refuses a request id sent again once the restriction it made %s',
      async (_name, kind, extra) => {
        const key = randomUUID();
        const { id } = actionOf(await restricting(7, member, {}, admin, key));
        await change(id, kind, extra, second);
        const before = { actions: await accountActions(), inbox: await inboxOf(member) };
        errorOf(await restricting(7, member, {}, admin, key), 409, 'DUPLICATE_REQUEST');
        expect({ actions: await accountActions(), inbox: await inboxOf(member) }).toEqual(before);
      },
    );

    it('refuses a request id sent again once the restriction it made ran out', async () => {
      // As the API recorded it two days ago, by the database clock's end alone.
      const asked = { reason: 'multi_account' as const, note: NOTE };
      const endsAt = new Date(Date.now() - DAY_MS);
      const { id, requestId } = await createModerationAction(t.db, {
        ...asked,
        userId: member.id,
        createdBy: admin.id,
        type: 'account_restriction',
        createdAt: new Date(endsAt.getTime() - DAY_MS),
        endsAt,
      });
      await t.db.insert(schema.adminActions).values({
        adminId: admin.id,
        type: 'moderation_account_restriction',
        targetType: 'moderation_action',
        targetId: id,
        payload: {
          ...asked,
          userId: member.id,
          days: 1,
          subject: null,
          memo: null,
          endsAt: endsAt.toISOString(),
        },
      });
      errorOf(await restricting(1, member, {}, admin, requestId), 409, 'DUPLICATE_REQUEST');
      expect(await accountActions()).toHaveLength(1);
    });

    it('takes one of two members restricted at once under one request id', async () => {
      const key = randomUUID();
      const answers = await Promise.all(
        [member, other].map((who) => restricting(7, who, {}, admin, key)),
      );
      const refused = answers.filter((res) => res.statusCode !== 200);
      expect(refused).toHaveLength(1);
      errorOf(refused[0]!, 409, 'DUPLICATE_REQUEST');
      expect(await accountActions()).toHaveLength(1);
    });

    it('takes the terms and the owner’s reasons with an explanation always', async () => {
      for (const days of [1, 3, 7, 30, null]) {
        expect((await restricting(days)).statusCode).toBe(200);
      }
      for (const days of [2, 0, undefined]) {
        expect((await restricting(days as number)).statusCode).toBe(400);
      }
      expect((await restricting(7, member, { reason: 'off_topic' })).statusCode).toBe(400);
      expect((await restricting(7, member, { reason: 'spam', note: undefined })).statusCode).toBe(
        400,
      );
      expect(await accountActions()).toHaveLength(5);
    });

    it('takes two admins restricting each other at once, without a deadlock', async () => {
      const [onSecond, onAdmin] = await Promise.all([
        restricting(7, second, {}, admin),
        restricting(3, admin, {}, second),
      ]);
      expect(actionOf(onSecond)).toMatchObject({ user: { id: second.id } });
      expect(actionOf(onAdmin)).toMatchObject({ user: { id: admin.id } });
      expect(await accountActions()).toHaveLength(2);
    });

    it('keeps the operators’ memo for every operator but the one it is about, and never the member’s', async () => {
      const memo = '같은 기기에서 다섯 계정 — 운영자만';
      const action = await restrict(7, member, { memo: `  ${memo}  ` });
      expect(action).toMatchObject({ memo, reason: { note: NOTE } });
      expect((await restrict(3, member, { memo: '   ' })).memo).toBeNull();
      expect((await restrict(3)).memo).toBeNull();
      expect((await restricting(3, member, { memo: '메'.repeat(501) })).statusCode).toBe(400);
      const memoFor = async (who: TestUser, userId: string, actionId: string) =>
        adminUserModerationSchema
          .parse(dataOf(await read(`/admin/moderation/users/${userId}`, who)))
          .actions.find((item) => item.id === actionId)!.memo;
      for (const who of [admin, second]) {
        expect(await memoFor(who, member.id, action.id)).toBe(memo);
      }
      for (const path of [
        '/me/moderation/actions',
        '/me/moderation/restriction',
        '/me/notifications',
      ]) {
        const res = await read(path, member);
        expect(res.statusCode, path).toBe(200);
        expect(res.body, path).not.toContain(memo);
      }
      // About an admin: withheld from that admin, shown to the others.
      const restrictedAdmin = await anAdmin();
      const aboutAdmin = await restrict(7, restrictedAdmin, { memo });
      expect(await memoFor(restrictedAdmin, restrictedAdmin.id, aboutAdmin.id)).toBeNull();
      expect(await memoFor(second, restrictedAdmin.id, aboutAdmin.id)).toBe(memo);
      expect(
        (await audits('moderation_account_restriction')).find(
          (row) => row.targetId === aboutAdmin.id,
        )?.payload,
      ).toMatchObject({ memo });
    });

    it('withholds who gave, changed and cancelled it from the admin it is about (owner decision 2026-10-21 answer 14)', async () => {
      const restrictedAdmin = await anAdmin();
      const given = await restrict(7, restrictedAdmin);
      await change(given.id, 'lift', {}, second);
      await change(given.id, 'cancel');
      const memberPage = async (who: TestUser) =>
        adminUserModerationSchema
          .parse(dataOf(await read(`/admin/moderation/users/${restrictedAdmin.id}`, who)))
          .actions.find((action) => action.id === given.id);
      const listed = async (who: TestUser) =>
        dataOf<unknown[]>(await read('/admin/moderation/actions', who))
          .map((item) => adminModerationActionSchema.parse(item))
          .find((action) => action.id === given.id);
      for (const record of [await memberPage(restrictedAdmin), await listed(restrictedAdmin)]) {
        expect(record).toMatchObject({
          aboutViewer: true,
          createdBy: null,
          cancelledBy: null,
          endChanges: [expect.objectContaining({ kind: 'lift', createdBy: null })],
        });
      }
      for (const record of [await memberPage(second), await listed(second)]) {
        expect(record).toMatchObject({
          aboutViewer: false,
          createdBy: { id: admin.id },
          cancelledBy: { id: admin.id },
          endChanges: [
            expect.objectContaining({
              createdBy: expect.objectContaining({ id: second.id }) as unknown,
            }),
          ],
        });
      }
    });

    it('comes from the report queue: the subject’s pending reports are resolved with it', async () => {
      const report = await createReport(t.db, {
        reporterId: other.id,
        reportedUserId: member.id,
        postId: post.id,
        reason: 'spam',
      });
      // A subject that is not the member's: nothing is written, the report still waits.
      const othersPost = await createPost(t.db, { marketId: market.id, authorId: other.id });
      expect(
        refusalOf(
          await restricting(7, member, { subject: { type: 'post', postId: othersPost.id } }),
        ),
      ).toBe('not_theirs');
      expect(await accountActions()).toEqual([]);
      const action = await restrict(7, member, { subject: { type: 'post', postId: post.id } });
      expect(action.subject).toEqual({ type: 'post', postId: post.id });
      expect(action.reportCount).toBe(1);
      expect(
        await t.db
          .select({ status: schema.reports.status, actionId: schema.reports.actionId })
          .from(schema.reports)
          .where(eq(schema.reports.id, report.id)),
      ).toEqual([{ status: 'actioned', actionId: action.id }]);
    });
  });

  describe('what it blocks and what it leaves open', () => {
    it('keeps public profile items from new values with its kind and end, and leaves clearing and the time zone open (#37-9, decision 7)', async () => {
      expect((await call('PUT', '/me/bio', { bio: '처음 소개' }, member)).statusCode).toBe(200);
      const action = await restrict(30);
      const expected: RestrictedDetails = { kind: 'account', endsAt: action.endsAt };
      expect(restrictedOf(await call('PATCH', '/me', { nickname: '새이름' }, member))).toEqual(
        expected,
      );
      expect(restrictedOf(await call('PUT', '/me/bio', { bio: '새 소개' }, member))).toEqual(
        expected,
      );
      expect((await call('PUT', '/me/bio', { bio: null }, member)).statusCode).toBe(200);
      const zone = await call('PUT', '/me/time-zone', { timeZone: 'Asia/Tokyo' }, member);
      expect(zone.statusCode, zone.body).toBe(200);
    });

    it('refuses a profile image as RESTRICTED before #187’s write limits ask, and counts the member’s post images under them as anyone’s (ADR-0083 7-14)', async () => {
      // The member's number has used the day's uploads already (WRITE_LIMITS' uploads_24h, a
      // post's image and a profile image together): unrestricted, the next is WRITE_LIMITED.
      const [verified] = await t.db
        .select({ phone: schema.phoneVerifications.phone })
        .from(schema.phoneVerifications)
        .where(eq(schema.phoneVerifications.userId, member.id));
      const phoneHash = t.app.get(PhoneHasher).hash(verified!.phone);
      const [day] = WRITE_LIMITS.upload;
      await t.db.insert(schema.writeLimitEvents).values(
        Array.from({ length: day!.limit }, (_, index) => ({
          phoneHash,
          action: 'upload' as const,
          createdAt: new Date(Date.now() - 60 * 60 * 1_000 - index * 60_000),
        })),
      );
      const uploads = async () =>
        (
          await t.db
            .select()
            .from(schema.writeLimitEvents)
            .where(eq(schema.writeLimitEvents.phoneHash, phoneHash))
        ).length;
      // A real image each time, so that nothing but the checks keeps it from being stored.
      const upload = (url: string, method: 'PUT' | 'POST') =>
        t.app.inject({
          method,
          url: `/api/v1${url}?expectedAccountId=${encodeURIComponent(member.id)}`,
          headers: { origin: TRUSTED_ORIGIN, 'content-type': 'image/png', cookie: member.cookie },
          payload: pngOf(8, 8),
        });
      errorOf(await upload('/me/profile-image', 'PUT'), 429, 'WRITE_LIMITED');
      const stored = t.storage.objects.size;
      // Restricted: a profile image is a public item's new value, refused at the one check point
      // (`assertPublicItemEdit` — `restrictionInForce`) before the limits' check ahead of the
      // conversion (ProfileImageService.replace), as a writing restriction is (#185): the member
      // hears the sanction, not a time to try again that would be refused anyway.
      const action = await restrict(1);
      expect(restrictedOf(await upload('/me/profile-image', 'PUT'))).toEqual({
        kind: 'account',
        endsAt: action.endsAt,
      });
      // A post's image is no public item and the account restriction no writing restriction
      // (#57-12): it goes on to the limits like anyone's, past the day's uploads WRITE_LIMITED.
      errorOf(await upload('/media/images', 'POST'), 429, 'WRITE_LIMITED');
      // Nothing stored, recorded or counted.
      expect(t.storage.objects.size).toBe(stored);
      expect(await t.db.select().from(schema.mediaObjects)).toEqual([]);
      expect(await uploads()).toBe(day!.limit);
    });

    it('leaves community writing, likes, reports and the 관심 등록 open (#57-12, #57-13)', async () => {
      await restrict(null);
      const created = await send(
        '/posts',
        { marketId: market.id, title: '새 글', body: doc('새 본문') },
        member,
      );
      expect(created.statusCode, created.body).toBe(201);
      const commented = await send(`/posts/${post.id}/comments`, { body: '새 댓글' }, member);
      expect(commented.statusCode, commented.body).toBe(201);
      const othersPost = await createPost(t.db, { marketId: market.id, authorId: other.id });
      expect(
        (await call('PUT', `/posts/${othersPost.id}/like`, { liked: true }, member)).statusCode,
      ).toBe(200);
      const reported = await send(`/posts/${othersPost.id}/reports`, { reason: 'spam' }, member);
      expect(reported.statusCode, reported.body).toBe(201);
      const watched = await call('PUT', `/me/watchlist/${market.id}`, { watched: true }, member);
      expect(watched.statusCode, watched.body).toBe(200);
    });

    it('leaves 판정 이의 and its 철회 open, under a writing restriction too (#175, #173 item 6, N02 §9)', async () => {
      // ADR-0093 decision 1 #173 item 6 «계정 제한 중에도 낼 수 있다»; #45-12 names no dispute.
      await restrict(null);
      await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'writing_restriction',
        endsAt: null,
      });
      const { market: judged } = await createProvisionalMarket(t.db);
      await createFill(t.db, { marketId: judged.id, userId: member.id, amountCoin: 50n });
      const submitted = await send(
        `/markets/${judged.id}/disputes`,
        { judgementVersion: 1, links: ['https://example.com/evidence'], reason: '결과가 다르다' },
        member,
      );
      const dispute = dataOf<{ id: string; status: string }>(submitted, 201);
      expect(dispute.status).toBe('pending');
      const retracted = await send(`/me/disputes/${dispute.id}/retract`, {}, member);
      expect(dataOf<{ status: string }>(retracted).status).toBe('retracted');
    });

    it('leaves what the member wrote where it was: the post, its comments and the profile’s 글·댓글 tabs (#45-12 «이미 쓴 글 (#139와 함께) … 그대로 둔다», ADR-0080 결과 5)', async () => {
      const comment = await createComment(t.db, {
        postId: post.id,
        authorId: member.id,
        body: '댓글',
      });
      await restrict(null);
      const [profile] = await t.db
        .select({ publicId: schema.profiles.publicId })
        .from(schema.profiles)
        .where(eq(schema.profiles.userId, member.id));
      const ids = (res: Res) => dataOf<{ id: string }[]>(res).map((item) => item.id);
      expect(ids(await read(`/profiles/${profile!.publicId}/posts`))).toContain(post.id);
      expect(ids(await read(`/profiles/${profile!.publicId}/comments`))).toContain(comment.id);
      expect(dataOf<{ state: string }>(await read(`/posts/${post.id}`)).state).toBe('published');
      // And the member's own MY '내 글' still lists them.
      expect(ids(await read('/me/posts', member))).toContain(post.id);
      expect(ids(await read('/me/comments', member))).toContain(comment.id);
    });

    it('refuses trading through the check #119 calls, and only an account restriction does (#57-12, N02 §9)', async () => {
      const trade = () => t.db.transaction((tx) => assertCanTrade(tx, member.id));
      await expect(trade()).resolves.toBeUndefined();
      // A writing restriction does not stop trading.
      await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'writing_restriction',
        endsAt: null,
      });
      await expect(trade()).resolves.toBeUndefined();
      const week = await restrict(7);
      await expect(trade()).rejects.toMatchObject({
        code: 'RESTRICTED',
        details: { kind: 'account', endsAt: week.endsAt },
      });
      const indefinite = await restrict(null);
      await expect(trade()).rejects.toMatchObject({ details: { kind: 'account', endsAt: null } });
      // Lifted, the week governs; cancelled too, none; another member trades.
      await change(indefinite.id, 'lift');
      await expect(trade()).rejects.toMatchObject({ details: { endsAt: week.endsAt } });
      await change(week.id, 'cancel');
      await expect(trade()).resolves.toBeUndefined();
      await expect(t.db.transaction((tx) => assertCanTrade(tx, other.id))).resolves.toBeUndefined();
    });

    it('waits until an order in flight commits — the order’s own check holds the member’s profile — and times what it writes after every wait (7-14)', async () => {
      await openOrderIntake(t.db, { adminId: admin.id });
      await createStartGrant(t.db, { userId: member.id, amountCoin: 1_000n });
      const observer = await t.db.$client.connect();
      let release = () => {};
      const opened = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held = () => {};
      const holding = new Promise<void>((resolve) => {
        held = resolve;
      });
      // An order in flight through #119's intake (ADR-0112): the market's lock, held here, parks
      // it after its trading check has taken the member's profile; its time is read after.
      const gate = t.db.transaction(async (tx) => {
        await lockMarket(tx, market.id);
        held();
        await opened;
      });
      let orderedAt: Date;
      let action: AdminModerationAction;
      try {
        await Promise.race([holding, gate]);
        const ordering = t.app.inject({
          method: 'POST',
          url: `/api/v1/markets/${market.id}/orders`,
          headers: {
            origin: TRUSTED_ORIGIN,
            'content-type': 'application/json',
            'idempotency-key': randomUUID(),
            cookie: member.cookie,
          },
          payload: JSON.stringify({
            outcome: 'YES',
            side: 'buy',
            timeInForce: 'gtc',
            limitPriceCoin: 40,
            qty: 1,
            expectedAccountId: member.id,
          }),
        });
        await waitForLockWaiter(observer, 'the order behind the market lock');
        const pending = restricting(7, member, { subject: { type: 'post', postId: post.id } });
        await waitForLockWaiter(observer, 'the restriction behind the order’s trading check', 2);
        // A report on the restriction's subject, filed and committed while it waits.
        const filed = await send(`/posts/${post.id}/reports`, { reason: 'spam' }, other);
        expect(filed.statusCode, filed.body).toBe(201);
        release();
        await gate;
        const placed = dataOf<{ order: { status: string; createdAt: string } }>(await ordering);
        expect(placed.order.status).toBe('open');
        orderedAt = new Date(placed.order.createdAt);
        action = actionOf(await pending);
      } finally {
        release();
        observer.release();
      }
      // In force from after what got in first: the order, and the report it resolves.
      expect(Date.parse(action.createdAt)).toBeGreaterThanOrEqual(orderedAt.getTime());
      const [report] = await t.db
        .select()
        .from(schema.reports)
        .where(eq(schema.reports.postId, post.id));
      expect(report).toMatchObject({ status: 'actioned', actionId: action.id });
      expect(report!.resolvedAt!.toISOString()).toBe(action.createdAt);
      expect(report!.resolvedAt!.getTime()).toBeGreaterThanOrEqual(report!.createdAt.getTime());
      // And an order after it reads it.
      await expect(t.db.transaction((tx) => assertCanTrade(tx, member.id))).rejects.toMatchObject({
        code: 'RESTRICTED',
      });
      // The order that got in first rested, and the restriction cancelled it 계정 제한 (#178).
      const [order] = await t.db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.userId, member.id));
      expect(order).toMatchObject({ status: 'cancelled', cancelReason: 'restricted' });
      expect(order!.endedAt!.toISOString()).toBe(action.createdAt);
      expect(await balanceOf(t.db, member.id)).toMatchObject({ lockedCoin: 0n });
    });

    it('names the later of a writing and an account restriction where both refuse, the account restriction on a tie (#77, #140 hooks)', async () => {
      const both = () => t.db.transaction((tx) => restrictionInForce(tx, member.id));
      const refuse = () => t.db.transaction((tx) => assertNotRestricted(tx, member.id));
      expect(await both()).toBeNull();
      await expect(refuse()).resolves.toBeUndefined();
      // An account restriction alone refuses with its own kind and end.
      const week = await restrict(7);
      await expect(refuse()).rejects.toMatchObject({
        code: 'RESTRICTED',
        details: { kind: 'account', endsAt: week.endsAt },
      });
      // A writing restriction ending at the same instant: the account restriction (7-6).
      await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'writing_restriction',
        endsAt: new Date(week.endsAt!),
      });
      expect(await both()).toEqual({ kind: 'account', endsAt: week.endsAt });
      // One ending later: the writing restriction.
      const writing = await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'writing_restriction',
        endsAt: new Date(Date.now() + 30 * DAY_MS),
      });
      const month = { kind: 'writing', endsAt: writing.endsAt!.toISOString() };
      expect(await both()).toEqual(month);
      await expect(refuse()).rejects.toMatchObject({ code: 'RESTRICTED', details: month });
      // The account restriction ending later (무기한): it.
      await restrict(null);
      expect(await both()).toEqual({ kind: 'account', endsAt: null });
      await expect(refuse()).rejects.toMatchObject({
        code: 'RESTRICTED',
        details: { kind: 'account', endsAt: null },
      });
      // Both 무기한: the account restriction.
      await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'writing_restriction',
        endsAt: null,
      });
      expect(await both()).toEqual({ kind: 'account', endsAt: null });
      // The public items name it too.
      expect(restrictedOf(await call('PUT', '/me/bio', { bio: '새 소개' }, member)).kind).toBe(
        'account',
      );
    });

    it('leaves the balance, the records and the holdings as they were, readable throughout (N02 §9)', async () => {
      await createFill(t.db, { marketId: market.id, amountCoin: 610n, userId: member.id, qty: 10 });
      await createPosition(t.db, {
        userId: member.id,
        marketId: market.id,
        outcome: 'YES',
        qty: 10,
        costBasisCoin: 610n,
      });
      // A settlement record of a losing contract (#124): the history a restricted account keeps
      // reading (N02 §9) — its orders, its fills and what it was paid.
      const settling = await createMarket(t.db, { status: 'settling', resolvedResult: 'YES' });
      await createSettlementRecord(t.db, {
        marketId: settling.id,
        userId: member.id,
        outcome: 'NO',
        qty: 4,
        costBasisCoin: 160n,
      });
      const trading = async () => {
        const answers = [];
        for (const url of [
          '/me',
          '/me/ledger',
          '/me/positions',
          '/me/orders',
          '/me/fills',
          '/me/settlements',
          // The wallet's filters (#69, ADR-0144): a read, so every one stays open.
          `/me/ledger?kind=BUY_FILL&period=90d&marketId=${market.id}`,
        ]) {
          const res = await read(url, member);
          expect(res.statusCode, `${url} ${res.body}`).toBe(200);
          answers.push(res.body);
        }
        const { balances, orders, positions } = schema;
        return {
          answers,
          rows: await Promise.all([
            t.db.select().from(balances).where(eq(balances.userId, member.id)),
            ledgerOf(t.db, member.id),
            t.db.select().from(orders).where(eq(orders.userId, member.id)),
            t.db.select().from(positions).where(eq(positions.userId, member.id)),
          ]),
        };
      };
      const before = await trading();
      // The fill and the settlement record are in the answers compared below.
      for (const index of [4, 5]) {
        expect(
          (JSON.parse(before.answers[index]!) as { data: unknown[] }).data,
          String(index),
        ).toHaveLength(1);
      }
      const indefinite = await restrict(null);
      expect(await trading()).toEqual(before);
      await change(indefinite.id, 'shorten', {
        endsAt: new Date(Date.now() + DAY_MS).toISOString(),
      });
      expect(await trading()).toEqual(before);
      await change(indefinite.id, 'lift');
      expect(await trading()).toEqual(before);
      const week = await restrict(7);
      await change(week.id, 'cancel');
      expect(await trading()).toEqual(before);
    });

    it('is nowhere in a public answer, whoever reads it (#37-8: an internal risk flag)', async () => {
      // Every public GET of the registry, its path naming the member's market, post, 댓글 (its
      // 대댓글 page — #48 — holding the member's 대댓글) and profile, and a pinned notice (#138):
      // the routes the restacked base added (ADR-0085 결과 5), as #185's own test names them.
      const [profile] = await t.db
        .select({ publicId: schema.profiles.publicId })
        .from(schema.profiles)
        .where(eq(schema.profiles.userId, member.id));
      const comment = await createComment(t.db, { postId: post.id, authorId: member.id });
      await createComment(t.db, {
        postId: post.id,
        authorId: member.id,
        parentId: comment.id,
        body: '대댓글',
      });
      const notice = await createNotice(t.db, { title: '점검 안내', pinSlot: 1 });
      const params: Readonly<Record<string, string>> = {
        id: market.id,
        idOrSlug: market.slug,
        postId: post.id,
        commentId: comment.id,
        publicId: profile!.publicId,
        mediaId: randomUUID(),
        noticeId: notice.id,
      };
      const urls = Object.keys(PUBLIC_ROUTES)
        .filter((key) => key.startsWith('GET '))
        .map((key) =>
          key.slice('GET '.length).replace(/:(\w+)/g, (_, name: string) => {
            const value = params[name];
            if (value === undefined) throw new Error(`no value for :${name} in ${key}`);
            return value;
          }),
        );
      expect(urls).toEqual(
        expect.arrayContaining([
          `/markets/${market.id}/book`,
          `/posts/${post.id}`,
          `/comments/${comment.id}/replies`,
          `/notices/${notice.id}`,
          `/profiles/${profile!.publicId}`,
          `/profiles/${profile!.publicId}/posts`,
          `/profiles/${profile!.publicId}/comments`,
        ]),
      );
      // What moves with the clock alone: the health's uptime and probes, a price series' window
      // and its server instant (`asOf`, #64).
      const VOLATILE = new Set(['uptimeSeconds', 'checks', 'from', 'to', 'points', 'asOf']);
      const stable = (url: string, res: Res): string => {
        // #431: validate the book's DB read window, then compare every other field verbatim.
        if (url === `/markets/${market.id}/book`) {
          expect(res.statusCode).toBe(200);
          const answer = res.json<{ data: { readStartedAt: string; asOf: string } }>();
          const { readStartedAt, asOf } = answer.data;
          expect(new Date(readStartedAt).toISOString()).toBe(readStartedAt);
          expect(new Date(asOf).toISOString()).toBe(asOf);
          expect(Date.parse(readStartedAt)).toBeLessThanOrEqual(Date.parse(asOf));
          return JSON.stringify({
            ...answer,
            data: { ...answer.data, readStartedAt: '<start>', asOf: '<end>' },
          });
        }
        const { body } = res;
        try {
          return JSON.stringify(JSON.parse(body), (key, value: unknown) =>
            VOLATILE.has(key) ? undefined : value,
          );
        } catch {
          return body;
        }
      };
      const answers = async (): Promise<string[]> => {
        const out: string[] = [];
        for (const url of urls) {
          for (const [label, who] of [
            ['anyone', undefined],
            ['another member', other],
            ['the member', member],
          ] as const) {
            const res = await read(url, who);
            out.push(`${label} ${url} ${String(res.statusCode)} ${stable(url, res)}`);
          }
        }
        return out;
      };
      const before = await answers();
      const note = `내부 표지 ${randomUUID()}`;
      const memo = `내부 메모 ${randomUUID()}`;
      const action = await restrict(30, member, { note, memo });
      const after = await answers();
      expect(after).toEqual(before);
      for (const answer of after) {
        expect(answer).not.toMatch(/restrict|sanction/i);
        for (const marker of [action.id, note, memo, action.endsAt!]) {
          expect(answer).not.toContain(marker);
        }
      }
    });
  });

  describe('its end, 감경, lifting and cancelling', () => {
    it('ends by itself at its end: the time is compared, nothing runs', async () => {
      await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'account_restriction',
        createdAt: new Date(Date.now() - 2 * DAY_MS),
        endsAt: new Date(Date.now() - 1),
      });
      expect(await mine()).toEqual({ restriction: null, accountRestriction: null });
      await expect(
        t.db.transaction((tx) => assertCanTrade(tx, member.id)),
      ).resolves.toBeUndefined();
      expect((await call('PUT', '/me/bio', { bio: '새 소개' }, member)).statusCode).toBe(200);
      // Restricted twice, the later end governs; 무기한 over any term.
      const week = await restrict(7);
      await restrict(1);
      expect(await accountRestrictionOf(t.db, member.id)).toEqual({
        kind: 'account',
        endsAt: week.endsAt,
      });
    });

    it('is brought forward (감경), lifted and cancelled at once by any one admin, each recorded; the member reads the change, never who or why', async () => {
      const indefinite = await restrict(null);
      const newEnd = new Date(Date.now() + 2 * DAY_MS).toISOString();
      const shortened = await change(indefinite.id, 'shorten', { endsAt: newEnd }, second);
      expect(shortened.endsAt).toBe(newEnd);
      expect(shortened.endChanges).toEqual([
        expect.objectContaining({
          kind: 'shorten',
          previousEndsAt: null,
          endsAt: newEnd,
          reason: 'shorten 사유',
          createdBy: expect.objectContaining({ id: second.id }) as unknown,
        }),
      ]);
      expect(await mine()).toEqual({
        restriction: null,
        accountRestriction: { kind: 'account', endsAt: newEnd },
      });
      const lifted = await change(indefinite.id, 'lift');
      expect(Date.parse(lifted.endsAt!)).toBeLessThanOrEqual(Date.now());
      expect(lifted.endChanges.map((entry) => entry.kind)).toEqual(['shorten', 'lift']);
      expect(await mine()).toEqual({ restriction: null, accountRestriction: null });
      const [read1] = await myActions();
      expect(read1).toMatchObject({
        id: indefinite.id,
        type: 'account_restriction',
        reason: { code: 'multi_account', note: NOTE },
        endsAt: lifted.endsAt,
        endChange: { kind: 'lift', originalEndsAt: null },
        cancelledAt: null,
      });
      // Cancelled: an ended one too.
      const cancelled = await change(indefinite.id, 'cancel');
      expect(cancelled.cancelledAt).not.toBeNull();
      expect(cancelled.cancelledBy?.id).toBe(admin.id);
      expect(await myActions()).toEqual([
        expect.objectContaining({ id: indefinite.id, cancelledAt: cancelled.cancelledAt }),
      ]);
      // Never who did any of it, nor why it changed.
      const body = (await read('/me/moderation/actions', member)).body;
      for (const marker of [admin.id, second.id, 'lift 사유', 'shorten 사유', 'cancel 사유']) {
        expect(body).not.toContain(marker);
      }
      expect(await audits('moderation_account_restriction')).toHaveLength(1);
      expect(await audits('moderation_restriction_shorten')).toEqual([
        expect.objectContaining({ adminId: second.id, targetId: indefinite.id }),
      ]);
      expect(await audits('moderation_restriction_lift')).toHaveLength(1);
      expect(await audits('moderation_cancel')).toHaveLength(1);
    });

    it('refuses an end that is past or not earlier, and anything of a cancelled one', async () => {
      const week = await restrict(7);
      const future = (ms: number) => new Date(Date.now() + ms).toISOString();
      expect(refusalOf(await changing(week.id, 'shorten', { endsAt: future(-60_000) }))).toBe(
        'end_passed',
      );
      expect(refusalOf(await changing(week.id, 'shorten', { endsAt: future(8 * DAY_MS) }))).toBe(
        'not_earlier',
      );
      const [unchanged] = await accountActions();
      expect(unchanged!.endsAt!.toISOString()).toBe(week.endsAt);
      await change(week.id, 'cancel');
      expect(refusalOf(await changing(week.id, 'lift'))).toBe('cancelled');
      expect(refusalOf(await changing(week.id, 'cancel'))).toBe('cancelled');
      expect((await changing(randomUUID(), 'lift')).statusCode).toBe(404);
      const warning = await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'warning',
      });
      expect(refusalOf(await changing(warning.id, 'lift'))).toBe('not_restriction');
    });

    it('refuses a 감경 or a lift of one that ended by itself, and still cancels it', async () => {
      const ended = await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'account_restriction',
        createdAt: new Date(Date.now() - 2 * DAY_MS),
        endsAt: new Date(Date.now() - 60_000),
      });
      expect(refusalOf(await changing(ended.id, 'lift'))).toBe('ended');
      expect(
        refusalOf(
          await changing(ended.id, 'shorten', {
            endsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
          }),
        ),
      ).toBe('ended');
      const [unchanged] = await t.db
        .select()
        .from(schema.moderationActions)
        .where(eq(schema.moderationActions.id, ended.id));
      expect(unchanged!.endsAt).toEqual(ended.endsAt);
      expect(
        await t.db
          .select()
          .from(schema.restrictionEndChanges)
          .where(eq(schema.restrictionEndChanges.actionId, ended.id)),
      ).toEqual([]);
      const cancelled = await change(ended.id, 'cancel');
      expect(cancelled.cancelledAt).not.toBeNull();
    });

    it('takes two admins at once one after the other: a second lift has nothing left to lift, a cancellation behind a lift comes after it (7-14)', async () => {
      /** `first` and `then` sent while the restriction's row is held, `then` behind `first`. */
      const inOrder = async (
        restriction: AdminModerationAction,
        first: () => Promise<Res>,
        then: () => Promise<Res>,
      ): Promise<[Res, Res]> => {
        const { moderationActions } = schema;
        const observer = await t.db.$client.connect();
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        let held = () => {};
        const holding = new Promise<void>((resolve) => {
          held = resolve;
        });
        const holder = t.db.transaction(async (tx) => {
          await tx
            .select({ id: moderationActions.id })
            .from(moderationActions)
            .where(eq(moderationActions.id, restriction.id))
            .for('update');
          held();
          await gate;
        });
        try {
          await holding;
          const ahead = first();
          await waitForLockWaiter(observer, 'the first change behind the restriction’s row');
          const behind = then();
          await waitForLockWaiter(observer, 'the second change behind the first', 2);
          release();
          await holder;
          return await Promise.all([ahead, behind]);
        } finally {
          release();
          observer.release();
        }
      };

      const week = await restrict(7);
      const [lifted, again] = await inOrder(
        week,
        () => changing(week.id, 'lift'),
        () => changing(week.id, 'lift', {}, second),
      );
      expect(actionOf(lifted).endChanges).toHaveLength(1);
      expect(refusalOf(again)).toBe('ended');
      const [afterLift] = await accountActions();
      expect(afterLift!.endsAt!.toISOString()).toBe(actionOf(lifted).endsAt);
      expect(await t.db.select().from(schema.restrictionEndChanges)).toHaveLength(1);

      const day = await restrict(3);
      const [, behind] = await inOrder(
        day,
        () => changing(day.id, 'lift'),
        () => changing(day.id, 'cancel', {}, second),
      );
      const cancelled = actionOf(behind);
      expect(cancelled.endChanges.map((entry) => entry.kind)).toEqual(['lift']);
      expect(Date.parse(cancelled.cancelledAt!)).toBeGreaterThanOrEqual(
        Date.parse(cancelled.endChanges[0]!.createdAt),
      );
    });
  });

  describe('the resting orders (#178, ADR-0113)', () => {
    /** A GTC order through the intake (`placeTestOrder`), as it stands after it. */
    async function place(input: Parameters<typeof placeTestOrder>[1]) {
      const result = await placeTestOrder(t.db, input);
      if (result.kind !== 'placed') throw new Error(`expected a placed order, got ${result.kind}`);
      return result.order;
    }
    async function orderOf(id: string) {
      const [row] = await t.db.select().from(schema.orders).where(eq(schema.orders.id, id));
      return row!;
    }
    const expectSound = async () => expect(await checkOrderInvariants(t.db)).toEqual([]);
    /** The market events published from here on (`market:book`, #179), as [market, type, ts]. */
    const marketEvents = () => {
      const spy = vi.spyOn(t.app.get(MarketPublisher), 'publishMarket');
      return () =>
        spy.mock.calls.map(([marketId, event]) => [
          marketId,
          event.type,
          'ts' in event ? event.ts : null,
        ]);
    };

    /** The `user:notification` signals published from here on (#134), as [account, ts]. */
    const signals = () => {
      const spy = vi.spyOn(t.app.get(MarketPublisher), 'publishUser');
      return () =>
        spy.mock.calls
          .filter(([, event]) => event.type === 'user:notification')
          .map(([userId, event]) => [userId, 'ts' in event ? event.ts : null]);
    };

    beforeEach(async () => {
      vi.restoreAllMocks();
      await openOrderIntake(t.db, { adminId: admin.id });
      for (const who of [member, other]) {
        await createStartGrant(t.db, { userId: who.id, amountCoin: 1_000n });
      }
    });

    it('cancels the member’s resting orders in every market, the filled part kept, and nobody else’s; a refusal none', async () => {
      market = await createConfiguredOpenMarket(t.db, {
        title: '기준금리 인하',
        liquiditySettings: TEST_MM_TRADING_LIQUIDITY,
      });
      const another = await createMarket(t.db);
      const marketMaker = await fundMarketMakerFunds(t.db, market.id, 1_000n);
      // The member's NO bid of 2 at 40 meets the other member's IOC YES buy of one: partly filled.
      const partly = await place({
        marketId: market.id,
        ownerId: member.id,
        outcome: 'NO',
        limitPriceCoin: 40,
        qty: 2,
      });
      await place({
        marketId: market.id,
        ownerId: other.id,
        timeInForce: 'ioc',
        limitPriceCoin: 99,
      });
      const resting = await place({ marketId: another.id, ownerId: member.id, limitPriceCoin: 30 });
      const others = [
        await place({ marketId: market.id, ownerId: other.id, limitPriceCoin: 20 }),
        await place({ marketId: market.id, ownerId: marketMaker, limitPriceCoin: 25 }),
      ];
      expect(await orderOf(partly.id)).toMatchObject({
        status: 'partially_filled',
        filledQty: 1,
      });
      const published = marketEvents();
      const signalled = signals();
      // The fill notice the partial fill left (#134: the member's resting order met another's).
      const [filled] = await inboxOf(member);
      expect(filled).toMatchObject({ type: 'order_filled', target: { orderId: partly.id } });
      // Refused — an unknown subject: nothing is cancelled, nothing published.
      expect(
        (await restricting(7, member, { subject: { type: 'post', postId: randomUUID() } }))
          .statusCode,
      ).toBe(404);
      expect((await orderOf(resting.id)).status).toBe('open');
      expect(published()).toEqual([]);
      expect(await inboxOf(member)).toEqual([filled]);

      const action = await restrict(7);
      // #134 (52-3·52-4): one 계정 제한 notice of both cancels — an account event across markets,
      // leading to the ended orders of every market — apart from the fill's; only the member's.
      // #135 (52-16, 135-6): the restriction's own notice in the same call, under the same key.
      const inbox = await inboxOf(member);
      expect(inbox).toHaveLength(3);
      expect(inbox[2]).toEqual(filled);
      expect(inbox.slice(0, 2)).toEqual(
        expect.arrayContaining([
          {
            id: expect.any(String) as unknown,
            type: 'orders_cancelled',
            category: 'trade',
            params: { reason: 'restricted', orderCount: 2, marketCount: 2, marketTitle: null },
            target: { kind: 'order_history', marketId: null },
            eventCount: 1,
            occurredAt: action.createdAt,
            readAt: null,
          },
          {
            id: expect.any(String) as unknown,
            type: 'moderation_action_taken',
            category: 'community',
            params: { action: 'account_restriction', endsAt: action.endsAt },
            target: { kind: 'moderation_action', actionId: action.id },
            eventCount: 1,
            occurredAt: action.createdAt,
            readAt: null,
          },
        ]),
      );
      expect(
        (
          await t.db
            .select()
            .from(schema.notificationKeys)
            .where(
              inArray(schema.notificationKeys.type, [
                'orders_cancelled',
                'moderation_action_taken',
              ]),
            )
        )
          .map((key) => [key.userId, key.type, key.eventKey])
          .sort(),
      ).toEqual(
        [
          [member.id, 'moderation_action_taken', `moderation_action:${action.id}`],
          [member.id, 'orders_cancelled', `moderation_action:${action.id}`],
        ].sort(),
      );
      expect(await inboxOf(other)).toEqual([]);
      // ONE signal however many types reached the member.
      expect(signalled()).toEqual([[member.id, action.createdAt]]);
      // After COMMIT, one `market:book` per market an order was cancelled in (#179).
      expect(published().sort()).toEqual(
        [
          [market.id, 'market:book', action.createdAt],
          [another.id, 'market:book', action.createdAt],
        ].sort(),
      );
      for (const id of [partly.id, resting.id]) {
        const row = await orderOf(id);
        expect(row).toMatchObject({ status: 'cancelled', cancelReason: 'restricted' });
        expect(row.endedAt!.toISOString()).toBe(action.createdAt);
      }
      expect(await orderOf(partly.id)).toMatchObject({ filledQty: 1, qty: 2 });
      for (const order of others) expect((await orderOf(order.id)).status).toBe('open');
      expect(await balanceOf(t.db, member.id)).toMatchObject({
        availableCoin: 960n,
        lockedCoin: 0n,
      });
      const [audit] = await audits('moderation_account_restriction');
      expect(audit!.payload).toMatchObject({ actionId: action.id, heldOrderIds: [] });
      expect(
        [...(audit!.payload as { cancelledOrderIds: string[] }).cancelledOrderIds].sort(),
      ).toEqual([partly.id, resting.id].sort());
      await expectSound();

      // None comes back when the restriction is brought forward, lifted or cancelled (they
      // cancel nothing, #134), but each change is the member's #135 notice (52-16).
      const before = await t.db.select().from(schema.orders);
      const notices = await t.db.select().from(schema.notifications);
      const shortened = await change(action.id, 'shorten', {
        endsAt: new Date(Date.now() + DAY_MS).toISOString(),
      });
      const lifted = await change(action.id, 'lift');
      const cancelledAction = await change(action.id, 'cancel');
      expect(await t.db.select().from(schema.orders)).toEqual(before);
      const added = (await t.db.select().from(schema.notifications))
        .filter((row) => !notices.some((kept) => kept.id === row.id))
        .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
      const [shortenChange, liftChange] = await t.db
        .select()
        .from(schema.restrictionEndChanges)
        .where(eq(schema.restrictionEndChanges.actionId, action.id))
        .orderBy(schema.restrictionEndChanges.createdAt);
      expect(added.map((row) => [row.userId, row.type, row.params, row.target])).toEqual([
        [
          member.id,
          'moderation_restriction_end_changed',
          { action: 'account_restriction', change: 'shorten', endsAt: shortened.endsAt },
          { kind: 'moderation_action', actionId: action.id },
        ],
        [
          member.id,
          'moderation_restriction_end_changed',
          { action: 'account_restriction', change: 'lift', endsAt: lifted.endsAt },
          { kind: 'moderation_action', actionId: action.id },
        ],
        [
          member.id,
          'moderation_action_cancelled',
          { action: 'account_restriction' },
          { kind: 'moderation_action', actionId: action.id },
        ],
      ]);
      expect(added.map((row) => row.occurredAt.getTime())).toEqual([
        shortenChange!.createdAt.getTime(),
        liftChange!.createdAt.getTime(),
        Date.parse(cancelledAction.cancelledAt!),
      ]);
      expect(signalled()).toEqual([
        [member.id, action.createdAt],
        [member.id, shortenChange!.createdAt.toISOString()],
        [member.id, liftChange!.createdAt.toISOString()],
        [member.id, cancelledAction.cancelledAt],
      ]);
    });

    it('filters its one call per notice by the member’s settings: 커뮤니티 off keeps the cancel’s notice alone, 거래 off the restriction’s alone (#56, ADR-0162; 52-16 not locked)', async () => {
      market = await createConfiguredOpenMarket(t.db, {
        title: '기준금리 인하',
        liquiditySettings: TEST_MM_TRADING_LIQUIDITY,
      });
      for (const [who, off] of [
        [member, 'community'],
        [other, 'trade'],
      ] as const) {
        const resting = await place({ marketId: market.id, ownerId: who.id, limitPriceCoin: 30 });
        await setNotificationSetting(t, who, off, false);
        const signalled = signals();
        const action = await restrict(7, who);
        // The order is cancelled as always; only the on category's notice was made.
        expect(await orderOf(resting.id)).toMatchObject({
          status: 'cancelled',
          cancelReason: 'restricted',
        });
        const inbox = await inboxOf(who);
        expect(inbox).toEqual([
          off === 'community'
            ? expect.objectContaining({ type: 'orders_cancelled', category: 'trade' })
            : expect.objectContaining({
                type: 'moderation_action_taken',
                category: 'community',
                target: { kind: 'moderation_action', actionId: action.id },
              }),
        ]);
        // No key for the skipped one: the gate claims none.
        const keys = await t.db
          .select({ type: schema.notificationKeys.type })
          .from(schema.notificationKeys)
          .where(eq(schema.notificationKeys.userId, who.id));
        expect(keys.map((key) => key.type)).toEqual([inbox[0]!.type]);
        expect(signalled()).toEqual([[who.id, action.createdAt]]);
        vi.restoreAllMocks();
      }
    });

    it('cancels nothing at a 감경, a lift or a cancellation, even with an order of the member resting then (결정 7)', async () => {
      // A cancellation of a restriction that ended by itself, after which the member ordered
      // again: the order the cancellation meets is live and locked.
      const ended = await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'account_restriction',
        createdAt: new Date(Date.now() - 2 * DAY_MS),
        endsAt: new Date(Date.now() - 60_000),
      });
      const resting = await place({ marketId: market.id, ownerId: member.id, limitPriceCoin: 30 });
      // A standing one the factory wrote, so an order of the member rests under it while it is
      // brought forward and lifted.
      const standing = await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'account_restriction',
        endsAt: new Date(Date.now() + 7 * DAY_MS),
      });
      const before = await orderOf(resting.id);
      const balance = await balanceOf(t.db, member.id);
      expect(balance).toMatchObject({ lockedCoin: 30n });
      const published = marketEvents();

      await change(standing.id, 'shorten', { endsAt: new Date(Date.now() + DAY_MS).toISOString() });
      await change(standing.id, 'lift');
      await change(standing.id, 'cancel');
      await change(ended.id, 'cancel');
      // #135 (52-16 '그 취소'): each change is the member's notice — the ended one's cancellation
      // too — and none of them an order's.
      expect(
        (await inboxOf(member)).map((notice) => [notice.type, notice.target]).reverse(),
      ).toEqual([
        [
          'moderation_restriction_end_changed',
          { kind: 'moderation_action', actionId: standing.id },
        ],
        [
          'moderation_restriction_end_changed',
          { kind: 'moderation_action', actionId: standing.id },
        ],
        ['moderation_action_cancelled', { kind: 'moderation_action', actionId: standing.id }],
        ['moderation_action_cancelled', { kind: 'moderation_action', actionId: ended.id }],
      ]);
      expect(await orderOf(resting.id)).toEqual(before);
      expect(await balanceOf(t.db, member.id)).toEqual(balance);
      expect(published()).toEqual([]);
      await expectSound();
    });

    it('tells nobody of a refused restriction or of a change sent again', async () => {
      const signalled = signals();
      expect(refusalOf(await restricting(7, admin))).toBe('own');
      expect(await t.db.select().from(schema.notifications)).toEqual([]);
      const action = await restrict(7);
      const cancelled = await change(action.id, 'cancel');
      const notices = await t.db.select().from(schema.notifications);
      expect(notices.map((row) => row.type).sort()).toEqual([
        'moderation_action_cancelled',
        'moderation_action_taken',
      ]);
      expect(refusalOf(await changing(action.id, 'cancel', {}, second))).toBe('cancelled');
      expect(await t.db.select().from(schema.notifications)).toEqual(notices);
      expect(signalled()).toEqual([
        [member.id, action.createdAt],
        [member.id, cancelled.cancelledAt],
      ]);
    });

    it('skips an order in a market held for a ledger failure — the restriction applies all the same — and the recovery cancels it', async () => {
      const held = await createMarket(t.db);
      const waiting = await place({ marketId: held.id, ownerId: member.id, limitPriceCoin: 40 });
      const resting = await place({ marketId: market.id, ownerId: member.id, limitPriceCoin: 30 });
      await createMarketPause(t.db, { marketId: held.id, reason: 'ledger_failure', by: admin.id });
      const before = await orderOf(waiting.id);
      const published = marketEvents();
      const action = await restrict(null);
      // The held market's book did not change: its signal is the recovery's (#179).
      expect(published()).toEqual([[market.id, 'market:book', action.createdAt]]);
      // #134: the cancel's notice counts the order it ended (N = 1: the order itself), not the
      // held one, which its market's recovery notifies when it ends it; #135: the restriction's
      // own notice beside it (무기한: no end).
      expect(await inboxOf(member)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'orders_cancelled',
            params: { reason: 'restricted', orderCount: 1, marketCount: 1, marketTitle: null },
            target: { kind: 'order', orderId: resting.id },
          }),
          expect.objectContaining({
            type: 'moderation_action_taken',
            params: { action: 'account_restriction', endsAt: null },
            target: { kind: 'moderation_action', actionId: action.id },
          }),
        ]),
      );
      expect(await inboxOf(member)).toHaveLength(2);
      expect(await mine()).toMatchObject({ accountRestriction: { kind: 'account', endsAt: null } });
      expect(await orderOf(waiting.id)).toEqual(before);
      expect(await orderOf(resting.id)).toMatchObject({
        status: 'cancelled',
        cancelReason: 'restricted',
      });
      expect(await balanceOf(t.db, member.id)).toMatchObject({ lockedCoin: 40n });
      const [audit] = await audits('moderation_account_restriction');
      expect(audit!.payload).toMatchObject({
        actionId: action.id,
        cancelledOrderIds: [resting.id],
        heldOrderIds: [waiting.id],
      });
      await expectSound();
      // The 재개 — its recovery — ends it 일시 중단, as every order there.
      await resumeMarket(t.db, held.id, { by: admin.id });
      expect(await orderOf(waiting.id)).toMatchObject({
        status: 'cancelled',
        cancelReason: 'paused',
      });
      expect(await balanceOf(t.db, member.id)).toMatchObject({
        availableCoin: 1_000n,
        lockedCoin: 0n,
      });
      await expectSound();
    });

    it('rolls everything back rather than wait on a busy market, lets a role change finish meanwhile, and applies once when sent again', async () => {
      await place({ marketId: market.id, ownerId: member.id, limitPriceCoin: 40 });
      const grantee = await onboarded();
      let proceed = () => {};
      const asking = new Promise<void>((resolve) => {
        proceed = resolve;
      });
      let held = () => {};
      const holding = new Promise<void>((resolve) => {
        held = resolve;
      });
      const action = t.db.transaction(async (tx) => {
        await lockMarket(tx, market.id);
        held();
        await asking;
        await lockAdminRoles(tx, 'shared');
      });
      try {
        await Promise.race([holding, action]);
        // All bounded attempts roll back. No waiting market acquisition keeps the member's
        // profile locked, and the client can safely repeat the complete operation.
        const busy = await restricting(7);
        expect(busy.statusCode, busy.body).toBe(409);
        expect(busy.json<{ error: { code: string } }>().error.code).toBe('TRANSACTION_BUSY');
        expect(await accountActions()).toEqual([]);
        expect(await audits('moderation_account_restriction')).toEqual([]);
        expect(await mine()).toEqual({ restriction: null, accountRestriction: null });
        // A role change finishes while the market is still held: the failed operation has
        // released every lock it took.
        await t.db.transaction(async (tx) => {
          await lockAdminRoles(tx, 'exclusive');
          await tx
            .update(schema.profiles)
            .set({ role: 'admin' })
            .where(eq(schema.profiles.userId, grantee.id));
        });
      } finally {
        proceed();
        await action;
      }
      const applied = await restrict(7);
      expect((await accountActions()).map((row) => row.id)).toEqual([applied.id]);
      expect(await audits('moderation_account_restriction')).toHaveLength(1);
      // The rolled-back attempts left no notice: one of each type from the restriction that went
      // through (#134's and #135's).
      expect((await inboxOf(member)).map((notice) => notice.type).sort()).toEqual([
        'moderation_action_taken',
        'orders_cancelled',
      ]);
      const [order] = await t.db
        .select()
        .from(schema.orders)
        .where(eq(schema.orders.userId, member.id));
      expect(order).toMatchObject({ status: 'cancelled', cancelReason: 'restricted' });
      await expectSound();
    });
  });
});
