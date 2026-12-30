/**
 * 관리자 알림 발송함과 전달 기록 (#397, ADR-0218), against the docker `test` profile: alerts written
 * to the outbox (@buddha/db `enqueueAdminAlert`) by this process or by another connection — the
 * worker's — go out through the API's one dispatcher, urgent ones by SMS to the admin's verified
 * number and regular ones by email (M15-Q5), each admin once per event key; the delivery records
 * say what became of each — and never the number or the address — and the admins read them at
 * `GET /api/v1/admin/alerts`. While the release setting `admin_alert.outbound` is not on, every
 * delivery says '보내지 않음' (`channel_off`) and the alert is still listed.
 */
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import {
  closeDb,
  createDb,
  type Db,
  enqueueAdminAlert,
  processDraftReviewAlerts,
  schema,
} from '@buddha/db';
import {
  completeOnboarding,
  createCategory,
  createConsents,
  createPhoneVerification,
  createUser,
  randomPhone,
  setReleaseSetting,
} from '@buddha/db/test';
import {
  ADMIN_ALERT_OUTBOUND_SETTING,
  ADMIN_ALERT_TIMING,
  adminAlertSchema,
  DRAFT_REVIEW_TIMING,
  PHONE_VERIFICATION_LIMITS,
  type AdminAlert,
} from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import * as dbClock from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { lockSends } from '../phone-verification/phone-verification.service.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';
import { type SmsSender } from '../sms/sms-sender.js';
import { createTestApp, signUpTestUser, type TestApp } from '../test/app.js';
import { generatedDraftFixture } from '../test/generated-draft.js';
import { hasTestInfra } from '../test/setup-env.js';
import { waitForLockWaiter } from '../test/wait.js';
import { AdminAlertDispatcher } from './admin-alert-dispatcher.js';

const URL = '/api/v1/admin/alerts';
const deliveries = schema.adminAlertDeliveries;

/**
 * An admin account with a verified number and its consent step standing (the required items agreed
 * at their current versions), and both contacts the dispatcher would read.
 */
interface Admin {
  id: string;
  email: string;
  phone: string;
}

describe.skipIf(!hasTestInfra)(
  '관리자 알림 발송함과 전달 기록 (#397, ADR-0218; integration)',
  () => {
    let t: TestApp;
    let dispatcher: AdminAlertDispatcher;

    beforeAll(async () => {
      t = await createTestApp();
      dispatcher = t.app.get(AdminAlertDispatcher);
    });
    afterAll(async () => {
      await t?.close(); // undefined when beforeAll timed out waiting for the file lock
    });
    beforeEach(async () => {
      await t.reset();
      await setOutbound(true);
    });

    /** The admin's switch, or 미정 (`null`), recorded under an account that receives no alert. */
    async function setOutbound(value: boolean | null) {
      await setReleaseSetting(t.db, {
        adminId: (await createUser(t.db)).user.id,
        key: ADMIN_ALERT_OUTBOUND_SETTING.key,
        status: value === null ? 'undecided' : 'approved',
        value,
      });
    }

    /**
     * `consent`: `none` for an account with no consent record (a seed admin that never onboarded:
     * the role and a verified address, nothing else), `stale` for one whose agreement is to a
     * version a later revision asked again — the consent step stands for neither.
     */
    const createAdmin = async (
      options: { phone?: boolean; consent?: 'current' | 'none' | 'stale' } = {},
    ): Promise<Admin> => {
      const { user } = await createUser(t.db, { role: 'admin' });
      const phone = randomPhone();
      if (options.consent === 'stale') {
        await createConsents(t.db, {
          userId: user.id,
          versions: { terms: '2026-01-01', privacy: '2026-01-01' },
        });
      } else if (options.consent !== 'none') {
        await createConsents(t.db, { userId: user.id });
      }
      if (options.phone !== false) await createPhoneVerification(t.db, { userId: user.id, phone });
      return { id: user.id, email: user.email, phone };
    };

    const deliveriesOf = (alertId: string) =>
      t.db
        .select()
        .from(deliveries)
        .where(eq(deliveries.alertId, alertId))
        .orderBy(deliveries.recipientId);

    /** Mails and texts sent from now on. */
    const outbox = () => {
      const mails = t.mailer.messages.length;
      const texts = t.sms.alerts.length;
      return {
        mails: () => t.mailer.messages.slice(mails),
        texts: () => t.sms.alerts.slice(texts),
      };
    };

    /**
     * Another dispatcher on this app's database, mailer and configuration — another API process —
     * texting through `sms`.
     */
    const otherDispatcher = (sms: SmsSender) =>
      new AdminAlertDispatcher(
        t.app.get(DB),
        sms,
        t.mailer,
        t.app.get(ReleaseSettingsService),
        t.app.get(ConfigService),
      );

    /** Makes every pending delivery due now (a retry's wait passed). */
    const makeDue = () =>
      t.db
        .update(deliveries)
        .set({ nextAttemptAt: sql`now() - interval '1 second'` })
        .where(eq(deliveries.status, 'pending'));

    // The dispatcher compares nextAttemptAt with SQL now(), so choose an
    // opening still in the future. 23:00 UTC is 08:00 the next day in Korea.
    const opening = new Date(Date.now() + 86_400_000);
    opening.setUTCHours(23, 0, 0, 0);
    const night = new Date(opening.getTime() - 9 * 60 * 60_000);
    const before = new Date(night.getTime() - 1_000);

    /** A real review and its deliveries, queued during the day before a backlog. */
    async function queueReview(adminId: string) {
      const category = await createCategory(t.db);
      const draft = await generatedDraftFixture(
        t.db,
        adminId,
        category.id,
        Date.now() + 7 * 86_400_000,
      );
      const readyAt = new Date(before.getTime() - DRAFT_REVIEW_TIMING.reminderMinutes * 60_000);
      const [request] = await t.db
        .insert(schema.urgentIssueRequests)
        .values({
          kind: 'keyword',
          adminId,
          createdAt: readyAt,
          claimedAt: readyAt,
          finishedAt: readyAt,
        })
        .returning();
      await t.db.insert(schema.urgentIssueResults).values({
        requestId: request!.id,
        issueId: draft.issueId,
        generatedMarketId: draft.id,
      });
      const review = async (at: Date) => {
        await processDraftReviewAlerts(t.db, at);
        const [row] = await t.db
          .select()
          .from(schema.draftReviews)
          .where(eq(schema.draftReviews.marketId, draft.id));
        return row!;
      };
      const { initialAlertId } = await review(readyAt);
      if (!initialAlertId) throw new Error('missing ready alert');
      const reminder = async () => {
        const { reminderAlertId } = await review(before);
        if (!reminderAlertId) throw new Error('missing reminder');
        return reminderAlertId;
      };
      return { ...draft, categoryId: category.id, initialAlertId, reminder };
    }

    /** Observe the SQL statements, without query parameters or contact values. */
    async function recordDispatch() {
      const statements: string[] = [];
      const recording: Db = drizzle({
        client: t.db.$client,
        schema,
        casing: 'snake_case',
        logger: { logQuery: (text) => statements.push(text) },
      });
      const observed = new AdminAlertDispatcher(
        recording,
        t.sms,
        t.mailer,
        t.app.get(ReleaseSettingsService),
        t.app.get(ConfigService),
      );
      const summary = await observed.dispatchDue();
      const contacts = statements.filter(
        (text) => text.includes('"phone_verifications"') || text.includes('"email"'),
      );
      return { summary, contacts };
    }

    it('sends each admin one email for a regular alert, however often its event key is written', async () => {
      const admins = [await createAdmin(), await createAdmin(), await createAdmin()];
      const sent = outbox();
      const first = await enqueueAdminAlert(t.db, {
        type: 'market_stale',
        // One occurrence: a market stale again later is a new key (ADR-0218 결정 1).
        eventKey: 'market:1:stale:2026-12-11T09-00',
        urgency: 'regular',
        params: { marketCount: 2 },
      });
      const again = await enqueueAdminAlert(t.db, {
        type: 'market_stale',
        eventKey: 'market:1:stale:2026-12-11T09-00',
        urgency: 'regular',
      });
      expect(first.created).toBe(true);
      expect(again).toMatchObject({ alertId: first.alertId, created: false, delivered: [] });
      expect(again.duplicate).toHaveLength(3);
      // Three admins, three delivery records (인수 조건 2).
      expect(await deliveriesOf(first.alertId)).toHaveLength(3);

      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 3, notSent: 0 });
      // A second pass finds nothing left: each admin got it once (인수 조건 1).
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 0, notSent: 0 });
      const mails = sent.mails();
      expect(mails.map((mail) => mail.to).sort()).toEqual(
        admins.map((admin) => admin.email).sort(),
      );
      for (const mail of mails) {
        expect(mail.subject).toBe('[buddha] 관리자 알림이 있습니다');
        expect(mail.text).toContain('http://localhost:3000/admin/alerts');
      }
      expect(sent.texts()).toEqual([]);
      const rows = await deliveriesOf(first.alertId);
      expect(rows.map((row) => [row.channel, row.status, row.reason, row.attempts])).toEqual([
        ['email', 'sent', null, 1],
        ['email', 'sent', null, 1],
        ['email', 'sent', null, 1],
      ]);
      for (const row of rows) expect(row.finishedAt).toBeInstanceOf(Date);
    });

    it('writes one delivery for a named admin only, and none for a named member', async () => {
      const [onCall] = [await createAdmin(), await createAdmin(), await createAdmin()];
      const { user: member } = await createUser(t.db);
      const result = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:42',
        urgency: 'urgent',
        recipients: [onCall.id, member.id],
      });
      expect(result.delivered).toEqual([onCall.id]);
      expect(result.skipped).toEqual([member.id]);
      const rows = await deliveriesOf(result.alertId);
      expect(rows.map((row) => [row.recipientId, row.channel, row.status])).toEqual([
        [onCall.id, 'sms', 'pending'],
      ]);
    });

    it('texts an urgent alert to the verified number, and records no_contact for an admin without one', async () => {
      const withPhone = await createAdmin();
      const withoutPhone = await createAdmin({ phone: false });
      const sent = outbox();
      const { alertId } = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:7',
        urgency: 'urgent',
      });
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1, notSent: 1 });
      expect(sent.texts()).toEqual([{ to: withPhone.phone }]);
      expect(sent.mails()).toEqual([]);
      const byAccount = new Map((await deliveriesOf(alertId)).map((row) => [row.recipientId, row]));
      expect(byAccount.get(withPhone.id)).toMatchObject({ status: 'sent', reason: null });
      expect(byAccount.get(withoutPhone.id)).toMatchObject({
        status: 'not_sent',
        reason: 'no_contact',
        attempts: 0,
      });
    });

    it('sends an alert another connection wrote — the worker’s — through the same dispatcher', async () => {
      const admin = await createAdmin();
      const sent = outbox();
      // The worker's own pool as buddha_app, as apps/worker opens it: nothing of the API's.
      const worker = createDb(process.env.TEST_DATABASE_URL!, { max: 1 });
      try {
        await worker.transaction(async (tx) => {
          await enqueueAdminAlert(tx, {
            type: 'retention_failed',
            eventKey: 'run:2026-12-11',
            urgency: 'regular',
          });
        });
      } finally {
        await closeDb(worker);
      }
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1 });
      expect(sent.mails().map((mail) => mail.to)).toEqual([admin.email]);
    });

    it.each([null, false])(
      'records 보내지 않음 (channel_off) and sends nothing while outbound alerts are %s, and still lists the alert',
      async (outbound) => {
        await setOutbound(outbound);
        const reader = await signUpTestUser(t);
        await t.db
          .update(schema.profiles)
          .set({ role: 'admin' })
          .where(eq(schema.profiles.userId, reader.id));
        await completeOnboarding(t.db, { userId: reader.id });
        await t.app.get(AdminGuard).invalidate(reader.id);
        await createAdmin();
        const sent = outbox();
        const urgent = await enqueueAdminAlert(t.db, {
          type: 'bot_stopped',
          eventKey: 'run:1',
          urgency: 'urgent',
        });
        const regular = await enqueueAdminAlert(t.db, {
          type: 'market_stale',
          eventKey: 'market:9:stale:run-1',
          urgency: 'regular',
        });
        // #450. Counts stay in the authenticated inbox even when email is off.
        const params = { slot: '2026-12-16 09:00', unreviewedDrafts: 0, pendingReviews: 7 };
        const digest = await enqueueAdminAlert(t.db, {
          type: 'operations_digest',
          eventKey: 'digest:2026-12-16:9',
          urgency: 'regular',
          params,
        });
        expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 0, notSent: 6 });
        expect(sent.mails()).toEqual([]);
        expect(sent.texts()).toEqual([]);
        for (const alertId of [urgent.alertId, regular.alertId, digest.alertId]) {
          for (const row of await deliveriesOf(alertId)) {
            expect(row).toMatchObject({ status: 'not_sent', reason: 'channel_off', attempts: 0 });
          }
        }
        const response = await t.app.inject({
          method: 'GET',
          url: URL,
          headers: { cookie: reader.cookie },
        });
        expect(response.statusCode).toBe(200);
        const listed = response.json<{ data: AdminAlert[] }>().data;
        expect(listed.find((alert) => alert.id === digest.alertId)).toMatchObject({
          type: 'operations_digest',
          urgency: 'regular',
          params,
          deliveries: [{ channel: 'email' }, { channel: 'email' }],
        });
        expect(listed.map((alert) => alert.eventKey).sort()).toEqual([
          'digest:2026-12-16:9',
          'market:9:stale:run-1',
          'run:1',
        ]);
        for (const alert of listed) {
          expect(alert.deliveries.map((delivery) => delivery.reason)).toEqual([
            'channel_off',
            'channel_off',
          ]);
        }
        // Switched on, the next alert goes out; the ones already refused do not.
        await setOutbound(true);
        await enqueueAdminAlert(t.db, {
          type: 'market_stale',
          eventKey: 'market:9:stale:run-2',
          urgency: 'regular',
        });
        expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 2, notSent: 0 });
      },
    );

    it('reads no number and no address while outbound alerts are off (ADR-0218 결정 7)', async () => {
      await createAdmin();
      const statementsOf = async (outbound: boolean, eventKey: string) => {
        await enqueueAdminAlert(t.db, { type: 'bot_stopped', eventKey, urgency: 'urgent' });
        await enqueueAdminAlert(t.db, { type: 'market_stale', eventKey, urgency: 'regular' });
        await setOutbound(outbound);
        return recordDispatch();
      };

      const off = await statementsOf(false, 'run:quiet');
      expect(off.summary).toMatchObject({ sent: 0, notSent: 2 });
      expect(off.contacts).toEqual([]);
      // The same pass with outbound on reads them: the check above can see a read.
      const on = await statementsOf(true, 'run:loud');
      expect(on.summary).toMatchObject({ sent: 2, notSent: 0 });
      expect(on.contacts).toHaveLength(2);
    });

    it('retries a refused send after its wait, and records failed after the last attempt', async () => {
      const admin = await createAdmin();
      const sent = outbox();
      const retried = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:retry',
        urgency: 'urgent',
      });
      t.sms.failNext(1, 'refused');
      expect(await dispatcher.dispatchDue()).toMatchObject({ retried: 1 });
      const [waiting] = await deliveriesOf(retried.alertId);
      expect(waiting).toMatchObject({ status: 'pending', attempts: 1, finishedAt: null });
      // Not due before its wait.
      expect(waiting!.nextAttemptAt.getTime()).toBeGreaterThan(
        Date.now() + (ADMIN_ALERT_TIMING.retryDelaysSeconds[0] - 10) * 1000,
      );
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 0, retried: 0 });
      await makeDue();
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1 });
      expect(await deliveriesOf(retried.alertId)).toMatchObject([{ status: 'sent', attempts: 2 }]);
      expect(sent.texts()).toEqual([{ to: admin.phone }]);

      const failed = await enqueueAdminAlert(t.db, {
        type: 'market_stale',
        eventKey: 'market:fail',
        urgency: 'regular',
      });
      t.mailer.failNext(ADMIN_ALERT_TIMING.maxAttempts);
      for (let attempt = 1; attempt <= ADMIN_ALERT_TIMING.maxAttempts; attempt += 1) {
        await makeDue();
        await dispatcher.dispatchDue();
      }
      expect(await deliveriesOf(failed.alertId)).toMatchObject([
        { status: 'failed', attempts: ADMIN_ALERT_TIMING.maxAttempts },
      ]);
    });

    it('sends at night only to current duty admins for this run and rechecks cancellation (#444)', async () => {
      const duty = await createAdmin();
      const other = await createAdmin();
      const { initialAlertId, reminder, categoryId, evidence } = await queueReview(duty.id);
      const publishedAt = new Date(evidence[0]!.publishedAt);
      const eventId = randomUUID();
      await t.db.transaction(async (tx) => {
        await tx.insert(schema.calendarEvents).values({
          id: eventId,
          categoryId,
          title: evidence[0]!.title,
          respondFrom: publishedAt,
          startsAt: publishedAt,
          endsAt: opening,
          updatedBy: duty.id,
        });
        await tx.insert(schema.calendarEventAdmins).values({ eventId, adminId: duty.id });
      });
      const sent = outbox();
      const clock = vi.spyOn(dbClock, 'clockTimestamp').mockResolvedValue(night);
      try {
        expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1, deferred: 1 });
        const first = await deliveriesOf(initialAlertId);
        expect(first.find((row) => row.recipientId === duty.id)).toMatchObject({ status: 'sent' });
        expect(first.find((row) => row.recipientId === other.id)).toMatchObject({
          status: 'pending',
          attempts: 0,
        });
        await reminder();
        await t.db
          .update(schema.calendarEvents)
          .set({ cancelledAt: new Date() })
          .where(eq(schema.calendarEvents.id, eventId));
        expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 0, deferred: 2 });
        expect(sent.texts()).toEqual([{ to: duty.phone }]);
      } finally {
        clock.mockRestore();
      }
    });

    it.each(['draft_review_ready', 'draft_review_reminder'] as const)(
      'defers an off-duty %s through 08:00 without spending an attempt (#444)',
      async (type) => {
        const admin = await createAdmin();
        const { initialAlertId, reminder } = await queueReview(admin.id);
        const clock = vi.spyOn(dbClock, 'clockTimestamp').mockResolvedValue(before);
        try {
          const retry = type === 'draft_review_reminder';
          let alertId = initialAlertId;
          if (retry) {
            expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1 });
            alertId = await reminder();
          }
          const sent = outbox();
          if (retry) {
            t.sms.failNext(1, 'refused');
            expect(await dispatcher.dispatchDue()).toMatchObject({ retried: 1 });
            await makeDue();
          }
          const [previous] = await deliveriesOf(alertId);
          clock.mockResolvedValue(night);
          // For an initial send, the SMS lock wait crossed the closing time.
          if (!retry) clock.mockResolvedValueOnce(before);
          expect(await dispatcher.dispatchDue()).toMatchObject({
            deferred: 1,
            sent: 0,
            notSent: 0,
          });
          expect(await deliveriesOf(alertId)).toMatchObject([
            {
              status: 'pending',
              nextAttemptAt: opening,
              attempts: retry ? 1 : 0,
              claimedAt: previous!.claimedAt,
              finishedAt: null,
              reason: null,
            },
          ]);
          expect(await dispatcher.dispatchDue()).toMatchObject({ deferred: 0, sent: 0 });
          expect(sent.texts()).toEqual([]);
          clock.mockResolvedValue(opening);
          await makeDue();
          expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1, deferred: 0 });
          expect(await deliveriesOf(alertId)).toMatchObject([
            { status: 'sent', attempts: retry ? 2 : 1 },
          ]);
          expect(sent.texts()).toEqual([{ to: admin.phone }]);
        } finally {
          clock.mockRestore();
        }
      },
    );

    it.each(['started', 'released', 'discarded'] as const)(
      'suppresses both pending alerts without reading contacts after a review was %s overnight (#444)',
      async (state) => {
        const admin = await createAdmin();
        const sent = outbox();
        const { id: marketId, runId, initialAlertId, reminder } = await queueReview(admin.id);
        const reminderAlertId = await reminder();
        const clock = vi.spyOn(dbClock, 'clockTimestamp').mockResolvedValue(night);
        try {
          expect(await dispatcher.dispatchDue()).toMatchObject({
            deferred: 2,
            sent: 0,
            notSent: 0,
          });
          const ids = [initialAlertId, reminderAlertId];
          for (const id of ids) {
            expect(await deliveriesOf(id)).toMatchObject([
              { status: 'pending', attempts: 0, nextAttemptAt: opening },
            ]);
          }
          if (state === 'discarded') {
            await t.db
              .update(schema.issueDraftRuns)
              .set({ lifecycle: 'discarded' })
              .where(eq(schema.issueDraftRuns.runId, runId));
          } else {
            await t.db
              .update(schema.draftReviews)
              .set({ startedAt: night, reviewerId: admin.id, revision: 1 })
              .where(eq(schema.draftReviews.marketId, marketId));
            if (state === 'released') {
              await t.db
                .update(schema.draftReviews)
                .set({ reviewerId: null, revision: 2 })
                .where(eq(schema.draftReviews.marketId, marketId));
            }
          }
          clock.mockResolvedValue(opening);
          await makeDue();
          const { summary, contacts } = await recordDispatch();
          expect(summary).toMatchObject({ notSent: 2, sent: 0, deferred: 0, retried: 0 });
          expect(contacts).toEqual([]);
          for (const id of ids) {
            const [delivery] = await deliveriesOf(id);
            expect(delivery).toMatchObject({
              status: 'not_sent',
              reason: 'review_closed',
              attempts: 0,
              claimedAt: null,
            });
            expect(delivery!.finishedAt).toBeInstanceOf(Date);
          }
          expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 0, notSent: 0 });
          expect(sent.texts()).toEqual([]);
        } finally {
          clock.mockRestore();
        }
      },
    );

    it('rechecks a review that starts while its delivery waits for the SMS lock (#444)', async () => {
      const admin = await createAdmin();
      const { id: marketId, initialAlertId } = await queueReview(admin.id);
      const sent = outbox();
      const clock = vi.spyOn(dbClock, 'clockTimestamp').mockResolvedValue(before);
      let pending!: ReturnType<AdminAlertDispatcher['dispatchDue']>;
      try {
        await t.db.transaction(async (tx) => {
          await lockSends(tx);
          pending = dispatcher.dispatchDue();
          await waitForLockWaiter(t.db.$client, 'review delivery waits for SMS capacity');
          await tx
            .update(schema.draftReviews)
            .set({ startedAt: before, reviewerId: admin.id, revision: 1, nextAlertAt: null })
            .where(eq(schema.draftReviews.marketId, marketId));
        });
        expect(await pending).toMatchObject({ notSent: 1, sent: 0 });
        expect(await deliveriesOf(initialAlertId)).toMatchObject([
          { status: 'not_sent', reason: 'review_closed', attempts: 0 },
        ]);
        expect(sent.texts()).toEqual([]);
      } finally {
        clock.mockRestore();
      }
    });

    it('closes alerts for missing and malformed review references before reading contacts (#444)', async () => {
      const admin = await createAdmin();
      const sent = outbox();
      const category = await createCategory(t.db);
      // A valid generated draft alone has no urgent review to deliver.
      const draft = await generatedDraftFixture(
        t.db,
        admin.id,
        category.id,
        Date.now() + 7 * 86_400_000,
      );
      const ids: string[] = [];
      for (const marketId of [undefined, 'missing', randomUUID(), draft.id]) {
        const { alertId } = await enqueueAdminAlert(t.db, {
          type: 'draft_review_reminder',
          eventKey: 'review:invalid:' + String(ids.length),
          urgency: 'urgent',
          params: marketId ? { marketId } : {},
          recipients: [admin.id],
        });
        ids.push(alertId);
      }
      const { summary, contacts } = await recordDispatch();
      expect(summary).toMatchObject({ notSent: ids.length, sent: 0, deferred: 0 });
      expect(contacts).toEqual([]);
      for (const id of ids) {
        expect(await deliveriesOf(id)).toMatchObject([
          { status: 'not_sent', reason: 'review_closed', attempts: 0 },
        ]);
      }
      expect(sent.texts()).toEqual([]);
    });

    it('moves a full batch of off-duty deliveries aside and continues with ordinary alerts (#444)', async () => {
      const admin = await createAdmin({ phone: false });
      const sent = outbox();
      for (let index = 1; index < ADMIN_ALERT_TIMING.batchSize; index++) {
        await createAdmin({ phone: false });
      }
      await queueReview(admin.id);
      await makeDue();
      await enqueueAdminAlert(t.db, {
        type: 'market_stale',
        eventKey: 'market:batch',
        urgency: 'regular',
        recipients: [admin.id],
      });
      const clock = vi.spyOn(dbClock, 'clockTimestamp').mockResolvedValue(night);
      try {
        // A contact lookup before deferral would incorrectly terminate each
        // SMS with no_contact. Ordinary email still goes through in this pass.
        expect(await dispatcher.dispatchDue()).toMatchObject({
          deferred: ADMIN_ALERT_TIMING.batchSize,
          sent: 1,
          notSent: 0,
        });
        expect(sent.mails().map((mail) => mail.to)).toEqual([admin.email]);
        expect(sent.texts()).toEqual([]);
      } finally {
        clock.mockRestore();
      }
    });

    it('never resends an SMS whose answer was lost, nor a send cut off mid-way (unconfirmed)', async () => {
      await createAdmin();
      const lost = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:lost',
        urgency: 'urgent',
      });
      t.sms.failNext(1, 'unknown');
      expect(await dispatcher.dispatchDue()).toMatchObject({ unconfirmed: 1 });
      expect(await deliveriesOf(lost.alertId)).toMatchObject([
        { status: 'unconfirmed', attempts: 1 },
      ]);

      const cut = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:cut',
        urgency: 'urgent',
      });
      // A dispatcher that claimed it and stopped before the provider answered.
      await t.db
        .update(deliveries)
        .set({
          status: 'sending',
          attempts: 1,
          claimedAt: sql`now() - make_interval(secs => ${ADMIN_ALERT_TIMING.sendingLeaseSeconds + 1})`,
        })
        .where(eq(deliveries.alertId, cut.alertId));
      const sent = outbox();
      expect(await dispatcher.dispatchDue()).toMatchObject({ unconfirmed: 1, sent: 0 });
      expect(sent.texts()).toEqual([]);
      expect(await deliveriesOf(cut.alertId)).toMatchObject([{ status: 'unconfirmed' }]);
    });

    it('reads a text whose rejection does not say what happened as unconfirmed, and never resends it', async () => {
      await createAdmin();
      const { alertId } = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:odd',
        urgency: 'urgent',
      });
      // Not an SmsSendError: the SmsSender contract reads it as `unknown` — it may have gone.
      const odd = otherDispatcher({
        configured: true,
        sendVerificationCode: (sms) => t.sms.sendVerificationCode(sms),
        sendAdminAlert: () => Promise.reject(new TypeError('socket hang up')),
      });
      expect(await odd.dispatchDue()).toMatchObject({ unconfirmed: 1, retried: 0 });
      await makeDue();
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 0 });
      expect(await deliveriesOf(alertId)).toMatchObject([{ status: 'unconfirmed', attempts: 1 }]);
    });

    it('takes one delivery at a time: one stopped mid-pass leaves the rest pending for the next API', async () => {
      const admins = [await createAdmin(), await createAdmin(), await createAdmin()];
      const { alertId } = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:stop',
        urgency: 'urgent',
      });
      const sent = outbox();
      // An API whose SIGTERM (a deploy) comes while its first text is with the provider.
      let shutdown: Promise<void> | undefined;
      const leaving: AdminAlertDispatcher = otherDispatcher({
        configured: true,
        sendVerificationCode: (sms) => t.sms.sendVerificationCode(sms),
        async sendAdminAlert(sms) {
          shutdown = leaving.beforeApplicationShutdown();
          await t.sms.sendAdminAlert(sms);
        },
      });
      expect(await leaving.dispatchDue()).toMatchObject({ sent: 1, notSent: 0 });
      await shutdown;
      const rows = await deliveriesOf(alertId);
      expect(rows.map((row) => row.status).sort()).toEqual(['pending', 'pending', 'sent']);
      // Never handed to a sender: no attempt, no claim — nothing for the lease to read as cut off.
      for (const row of rows.filter((candidate) => candidate.status === 'pending')) {
        expect(row).toMatchObject({ attempts: 0, claimedAt: null });
      }
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 2, unconfirmed: 0 });
      expect(
        sent
          .texts()
          .map((text) => text.to)
          .sort(),
      ).toEqual(admins.map((admin) => admin.phone).sort());
    });

    it('records 보내지 않음 (channel_off) for a text when the SMS sender has no keys, and still mails', async () => {
      const admin = await createAdmin();
      t.sms.configured = false;
      try {
        const urgent = await enqueueAdminAlert(t.db, {
          type: 'bot_stopped',
          eventKey: 'run:no-keys',
          urgency: 'urgent',
        });
        const regular = await enqueueAdminAlert(t.db, {
          type: 'market_stale',
          eventKey: 'market:no-keys:stale',
          urgency: 'regular',
        });
        const sent = outbox();
        expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1, notSent: 1, retried: 0 });
        expect(await deliveriesOf(urgent.alertId)).toMatchObject([
          { status: 'not_sent', reason: 'channel_off', attempts: 0 },
        ]);
        expect(await deliveriesOf(regular.alertId)).toMatchObject([{ status: 'sent' }]);
        expect(sent.texts()).toEqual([]);
        expect(sent.mails().map((mail) => mail.to)).toEqual([admin.email]);
      } finally {
        t.sms.configured = true;
      }
    });

    it('records not_admin for an admin whose role went before the send', async () => {
      const admin = await createAdmin();
      const { alertId } = await enqueueAdminAlert(t.db, {
        type: 'market_stale',
        eventKey: 'market:role',
        urgency: 'regular',
      });
      await t.db
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(eq(schema.profiles.userId, admin.id));
      const sent = outbox();
      expect(await dispatcher.dispatchDue()).toMatchObject({ notSent: 1 });
      expect(sent.mails()).toEqual([]);
      expect(await deliveriesOf(alertId)).toMatchObject([
        { status: 'not_sent', reason: 'not_admin' },
      ]);
    });

    it('records no_consent and reads no contact for an admin whose consent step does not stand (ADR-0218 I-13)', async () => {
      const consented = await createAdmin();
      // A seed admin that never onboarded: the role and a verified address, no consent, no number.
      const never = await createAdmin({ consent: 'none', phone: false });
      // An admin whose agreement predates a revision that asked again: its number stays unread.
      const stale = await createAdmin({ consent: 'stale' });
      const sent = outbox();
      const urgent = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:consent',
        urgency: 'urgent',
      });
      const regular = await enqueueAdminAlert(t.db, {
        type: 'market_stale',
        eventKey: 'market:consent:stale:run-1',
        urgency: 'regular',
      });
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 2, notSent: 4 });
      expect(sent.texts()).toEqual([{ to: consented.phone }]);
      expect(sent.mails().map((mail) => mail.to)).toEqual([consented.email]);
      for (const alertId of [urgent.alertId, regular.alertId]) {
        const byAccount = new Map(
          (await deliveriesOf(alertId)).map((row) => [row.recipientId, row]),
        );
        expect(byAccount.get(consented.id)).toMatchObject({ status: 'sent', reason: null });
        // Decided before the contact: `never` has no number, yet it is no_consent, not no_contact.
        for (const admin of [never, stale]) {
          expect(byAccount.get(admin.id)).toMatchObject({
            status: 'not_sent',
            reason: 'no_consent',
            attempts: 0,
          });
        }
      }
      // Agreeing (the consent step at the current versions) lets the next alert through.
      await createConsents(t.db, { userId: stale.id });
      const next = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:consent-2',
        urgency: 'urgent',
        recipients: [stale.id],
      });
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1, notSent: 0 });
      expect(sent.texts()).toEqual([{ to: consented.phone }, { to: stale.phone }]);
      expect(await deliveriesOf(next.alertId)).toMatchObject([{ status: 'sent' }]);
    });

    it('counts the 본인확인 codes and the admin texts of the day against the service’s SMS limit', async () => {
      const first = await createAdmin();
      const second = await createAdmin();
      const { serviceDailySends } = PHONE_VERIFICATION_LIMITS;
      // The day's codes, one short of the limit (an account of their own: none of the admins).
      const { user: member } = await createUser(t.db);
      await t.db.insert(schema.phoneVerificationCodes).values(
        Array.from({ length: serviceDailySends - 1 }, (_, index) => ({
          id: randomUUID(),
          userId: member.id,
          phone: randomPhone(),
          realName: '홍길동',
          codeHash: index.toString(16).padStart(64, '0'),
          expiresAt: new Date(Date.now() + 180_000),
        })),
      );
      const sent = outbox();
      const { alertId } = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:limit',
        urgency: 'urgent',
      });
      expect(await dispatcher.dispatchDue()).toMatchObject({ sent: 1, notSent: 1 });
      expect(sent.texts()).toHaveLength(1);
      const statuses = (await deliveriesOf(alertId)).map((row) => [row.status, row.reason]);
      expect(statuses.sort()).toEqual([
        ['not_sent', 'sms_daily_limit'],
        ['sent', null],
      ]);
      // The day's admin text counts too: the next urgent alert finds no room.
      const next = await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:limit-2',
        urgency: 'urgent',
        recipients: [first.id, second.id],
      });
      await dispatcher.dispatchDue();
      for (const row of await deliveriesOf(next.alertId)) {
        expect(row).toMatchObject({ status: 'not_sent', reason: 'sms_daily_limit' });
      }
    });

    async function signInAlertReader() {
      const reader = await signUpTestUser(t);
      await t.db
        .update(schema.profiles)
        .set({ role: 'admin' })
        .where(eq(schema.profiles.userId, reader.id));
      await completeOnboarding(t.db, { userId: reader.id });
      await t.app.get(AdminGuard).invalidate(reader.id);
      return reader;
    }

    it('filters daily operations alerts by KST date and event type, including records without recipients', async () => {
      const { cookie } = await signInAlertReader();
      const day = '2024-02-29';
      const row = (type: string, eventKey: string, at: string, urgency = 'regular') => ({
        type,
        eventKey,
        urgency,
        createdAt: new Date(at),
      });
      await t.db
        .insert(schema.adminAlerts)
        .values([
          row('generation_failed', 'before', '2024-02-28T14:59:59.999Z'),
          row('generation_failed', 'start', '2024-02-28T15:00:00.000Z'),
          row('generation_refused', 'end', '2024-02-29T14:59:59.999Z'),
          row('generation_refused', 'after', '2024-02-29T15:00:00.000Z'),
          row('market_maker_protection', 'protection', '2024-02-29T00:00:00.000Z'),
          row('market_maker_fault', 'fault', '2024-02-29T08:00:00.000Z', 'urgent'),
          row('reconciliation_watch', 'watch', '2024-02-29T06:00:00.000Z'),
          row('other', 'other', '2024-02-29T08:00:00.000Z', 'urgent'),
        ]);
      const read = async (query: string) =>
        t.app.inject({
          method: 'GET',
          url: `${URL}?${query}`,
          headers: { cookie },
        });
      const page = async (group: string, cursor?: string, date = day) => {
        const response = await read(
          `day=${date}&group=${group}&limit=1` +
            (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''),
        );
        expect(response.statusCode).toBe(200);
        return response.json<{ data: AdminAlert[]; meta: { nextCursor: string | null } }>();
      };
      const first = await page('generation');
      expect(first.data).toMatchObject([{ eventKey: 'end', deliveries: [] }]);
      expect(first.meta.nextCursor).toBeTruthy();
      const cursor = first.meta.nextCursor!;
      const second = await page('generation', cursor);
      expect(second.data).toMatchObject([{ eventKey: 'start' }]);
      expect(second.meta.nextCursor).toBeNull();
      expect((await page('generation', cursor, '2024-03-01')).data).toMatchObject([
        { eventKey: 'after' },
      ]);
      for (const [group, eventKey] of [
        ['protection', 'protection'],
        ['fault', 'fault'],
        ['urgent', 'watch'],
      ] as const) {
        const result = await page(group, cursor);
        expect(result.data).toMatchObject([{ eventKey, deliveries: [] }]);
        expect(result.meta.nextCursor).toBeNull();
      }
      for (const invalid of [
        `day=${day}`,
        'group=fault',
        `day=${day}&group=other`,
        'day=2023-02-29&group=urgent',
        'day=0000-01-01&group=urgent',
        `day=${day}&group=fault&group=urgent`,
      ]) {
        expect((await read(invalid)).statusCode).toBe(400);
      }
    });

    it('lists the alerts with their deliveries for an admin — no number, no address — and to nobody else', async () => {
      const reader = await signInAlertReader();
      const other = await createAdmin();
      const member = await signUpTestUser(t);
      for (let index = 0; index < 3; index += 1) {
        const { alertId } = await enqueueAdminAlert(t.db, {
          type: 'market_stale',
          eventKey: `market:${String(index)}:stale:run-1`,
          urgency: 'regular',
          params: { marketCount: index },
        });
        // A minute apart, the later written the newer (buddha_app may not change an alert).
        await t.asOwner(
          `UPDATE admin_alerts SET created_at = now() - make_interval(mins => $2) WHERE id = $1`,
          [alertId, 3 - index],
        );
      }
      await dispatcher.dispatchDue();

      const first = await t.app.inject({
        method: 'GET',
        url: `${URL}?limit=2`,
        headers: { cookie: reader.cookie },
      });
      expect(first.statusCode).toBe(200);
      const page = first.json<{ data: AdminAlert[]; meta: { nextCursor: string | null } }>();
      for (const alert of page.data) adminAlertSchema.parse(alert);
      expect(page.data.map((alert) => alert.eventKey)).toEqual([
        'market:2:stale:run-1',
        'market:1:stale:run-1',
      ]);
      expect(page.data[0]).toMatchObject({
        type: 'market_stale',
        urgency: 'regular',
        params: { marketCount: 2 },
      });
      expect(page.data[0]!.deliveries).toHaveLength(2);
      expect(page.data[0]!.deliveries.map((delivery) => delivery.recipient.id).sort()).toEqual(
        [reader.id, other.id].sort(),
      );
      for (const delivery of page.data[0]!.deliveries) {
        expect(delivery).toMatchObject({ channel: 'email', status: 'sent', attempts: 1 });
        expect(delivery.recipient.nickname).not.toBeNull();
      }
      expect(first.body).not.toContain(other.email);
      expect(first.body).not.toContain(other.phone);
      expect(first.body).not.toContain(reader.email);
      const second = await t.app.inject({
        method: 'GET',
        url: `${URL}?limit=2&cursor=${encodeURIComponent(page.meta.nextCursor!)}`,
        headers: { cookie: reader.cookie },
      });
      expect(second.json<{ data: AdminAlert[] }>().data.map((alert) => alert.eventKey)).toEqual([
        'market:0:stale:run-1',
      ]);

      expect(
        (await t.app.inject({ method: 'GET', url: URL, headers: { cookie: member.cookie } }))
          .statusCode,
      ).toBe(403);
      expect((await t.app.inject({ method: 'GET', url: URL })).statusCode).toBe(401);
    });

    it('keeps no number or address in the delivery records', async () => {
      const admin = await createAdmin();
      await enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:pii',
        urgency: 'urgent',
      });
      await enqueueAdminAlert(t.db, {
        type: 'market_stale',
        eventKey: 'market:pii',
        urgency: 'regular',
      });
      await dispatcher.dispatchDue();
      const stored = JSON.stringify([
        await t.db.select().from(schema.adminAlerts),
        await t.db.select().from(deliveries),
      ]);
      expect(stored).not.toContain(admin.phone);
      expect(stored).not.toContain(admin.email);
    });
  },
);
