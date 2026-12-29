import {
  nextAllowedReviewDelivery,
  processDraftReviewAlerts,
  promoteUrgentReviews,
  readDraftReview,
  schema,
} from '@buddha/db';
import { connectTestDb, createCategory, createUser, hasTestDb, type TestDb } from '@buddha/db/test';
import { ADMIN_ALERT_RECIPIENTS_MAX } from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { generatedDraftFixture } from '../test/generated-draft.js';

const {
  adminAlertDeliveries,
  adminAlerts,
  calendarEventAdmins,
  calendarEvents,
  draftReviews,
  issueDraftRuns,
  markets,
  urgentIssueRequests,
  urgentIssueResults,
} = schema;
const kst = (day: number, time: string) =>
  new Date('2027-02-' + String(day) + 'T' + time + ':00+09:00');

describe.skipIf(!hasTestDb())('urgent draft review notifications (#444)', () => {
  let t: TestDb;
  let first: string;
  let second: string;
  let categoryId: number;
  let draft: Awaited<ReturnType<typeof generatedDraftFixture>>;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  beforeEach(async () => {
    await t.reset();
    first = (await createUser(t.db, { role: 'admin' })).user.id;
    second = (await createUser(t.db, { role: 'admin' })).user.id;
    categoryId = (await createCategory(t.db)).id;
    draft = await generatedDraftFixture(t.db, first, categoryId, Date.now() + 10 * 86_400_000);
  });
  afterAll(async () => {
    await t?.close();
  });

  async function urgent() {
    const now = new Date();
    const [request] = await t.db
      .insert(urgentIssueRequests)
      .values({ kind: 'keyword', adminId: first, claimedAt: now, finishedAt: now })
      .returning();
    await t.db
      .insert(urgentIssueResults)
      .values({ requestId: request!.id, issueId: draft.issueId, generatedMarketId: draft.id });
  }
  // The fixture's article was published on 2026-09-01. Its matching
  // calendar window must also cover the simulated notification time.
  async function duty(endsAt = kst(12, '07:00')) {
    return t.db.transaction(async (tx) => {
      const [event] = await tx
        .insert(calendarEvents)
        .values({
          title: '자료 발표 일정',
          keywords: ['자료 발표'],
          categoryId,
          respondFrom: new Date('2026-08-31T14:05:00Z'),
          startsAt: new Date(endsAt.getTime() - 60_000),
          endsAt,
          updatedBy: first,
        })
        .returning();
      await tx.insert(calendarEventAdmins).values({ eventId: event!.id, adminId: first });
      return event!.id;
    });
  }
  async function tick(at: Date) {
    await Promise.all([processDraftReviewAlerts(t.db, at), processDraftReviewAlerts(t.db, at)]);
  }
  const alerts = () => t.db.select().from(adminAlerts);
  const recipients = async () =>
    (await t.db.select().from(adminAlertDeliveries)).map((row) => row.recipientId).sort();
  const delayed = (id: string, at: Date) =>
    t.db.transaction((tx) => nextAllowedReviewDelivery(tx, draft.id, id, at));

  it('keeps one durable initial fanout and one reminder, even across concurrent scans and restarts', async () => {
    await urgent();
    const at = kst(11, '08:00');
    await tick(at);
    expect(await alerts()).toMatchObject([
      {
        type: 'draft_review_ready',
        urgency: 'urgent',
        params: { marketId: draft.id, issueId: draft.issueId },
      },
    ]);
    expect(await recipients()).toEqual([first, second].sort());
    expect(await readDraftReview(t.db, draft.id)).toMatchObject({
      urgent: true,
      targetAt: kst(11, '08:15').toISOString(),
    });
    await tick(new Date(at.getTime() + 599999));
    expect(await alerts()).toHaveLength(1);
    await tick(kst(11, '08:10'));
    await tick(kst(11, '12:00'));
    expect((await alerts()).map((row) => row.type).sort()).toEqual([
      'draft_review_ready',
      'draft_review_reminder',
    ]);
    expect(await recipients()).toEqual([first, second, first, second].sort());
    expect((await t.db.select().from(markets))[0]!.status).toBe('draft');
    expect(await t.db.select().from(schema.approvalRequests)).toHaveLength(0);
  });

  it('defers both fanout and target until opening when nobody is on duty', async () => {
    await urgent();
    await tick(kst(11, '23:00'));
    await tick(kst(12, '07:59'));
    expect(await alerts()).toEqual([]);
    expect(await readDraftReview(t.db, draft.id)).toMatchObject({
      urgent: true,
      targetAt: kst(12, '08:15').toISOString(),
    });
    await tick(kst(12, '08:00'));
    expect(await recipients()).toEqual([first, second].sort());
    await tick(kst(12, '08:10'));
    expect(await alerts()).toHaveLength(2);
  });

  it('uses only current calendar duty at night and rechecks duty before delayed delivery', async () => {
    const eventId = await duty();
    await tick(kst(11, '23:11'));
    expect(await recipients()).toEqual([first]);
    expect(await delayed(first, kst(12, '01:00'))).toBeNull();
    expect(await delayed(second, kst(12, '01:00'))).toEqual(kst(12, '08:00'));
    await t.db
      .update(calendarEvents)
      .set({ cancelledAt: new Date() })
      .where(eq(calendarEvents.id, eventId));
    expect(await delayed(first, kst(12, '01:00'))).toEqual(kst(12, '08:00'));
    await tick(kst(11, '23:21'));
    expect(await recipients()).toEqual([first]);
    await tick(kst(12, '08:00'));
    expect(await recipients()).toEqual([first, first, second].sort());
  });

  it('does not page a past event’s admins at night for a historical article', async () => {
    await duty(new Date('2026-09-02T00:00:00Z'));
    await tick(kst(11, '23:11'));
    expect(await readDraftReview(t.db, draft.id)).toMatchObject({ urgent: true });
    expect(await alerts()).toEqual([]);
    expect(await delayed(first, kst(12, '01:00'))).toEqual(kst(12, '08:00'));
    await tick(kst(12, '08:00'));
    expect(await recipients()).toEqual([first, second].sort());
  });

  it('includes the start of duty and excludes the end at retry and reminder time', async () => {
    const end = kst(11, '23:21');
    await duty(end);
    await tick(kst(11, '23:11'));
    expect(await recipients()).toEqual([first]);
    expect(await delayed(first, new Date('2026-08-31T14:04:59Z'))).toEqual(
      new Date('2026-08-31T23:00:00Z'),
    );
    expect(await delayed(first, new Date('2026-08-31T14:05:00Z'))).toBeNull();
    expect(await delayed(first, new Date(end.getTime() - 1))).toBeNull();
    expect(await delayed(first, end)).toEqual(kst(12, '08:00'));
    await tick(end);
    expect(await alerts()).toHaveLength(1);
    await tick(kst(12, '08:00'));
    expect(await recipients()).toEqual([first, first, second].sort());
  });

  it('delivers one initial alert and one reminder to all 51 duty admins across batches', async () => {
    const eventId = await duty();
    const extra: string[] = [];
    for (let i = 0; i < ADMIN_ALERT_RECIPIENTS_MAX; i++) {
      extra.push((await createUser(t.db, { role: 'admin' })).user.id);
    }
    await t.db.insert(calendarEventAdmins).values(extra.map((adminId) => ({ eventId, adminId })));
    const expected = [first, ...extra].sort();
    await tick(kst(11, '23:11'));
    expect(await recipients()).toEqual(expected);
    await tick(kst(11, '23:21'));
    await tick(kst(11, '23:31'));
    const events = await alerts();
    expect(events.map((row) => row.type).sort()).toEqual([
      'draft_review_ready',
      'draft_review_reminder',
    ]);
    const deliveries = await t.db.select().from(adminAlertDeliveries);
    for (const event of events) {
      expect(
        deliveries
          .filter((row) => row.alertId === event.id)
          .map((row) => row.recipientId)
          .sort(),
      ).toEqual(expected);
    }
  });

  it('carries only the remaining operating minutes across a night', async () => {
    await urgent();
    await tick(kst(11, '22:55'));
    expect(await readDraftReview(t.db, draft.id)).toMatchObject({
      targetAt: kst(12, '08:10').toISOString(),
    });
    await tick(kst(11, '23:05'));
    expect(await alerts()).toHaveLength(1);
    await tick(kst(12, '08:00'));
    expect(await alerts()).toHaveLength(2);
  });

  it.each(['started', 'discarded'] as const)(
    'suppresses a stale reminder once %s',
    async (state) => {
      await urgent();
      await tick(kst(11, '10:00'));
      if (state === 'started')
        await t.db
          .update(draftReviews)
          .set({ reviewerId: first, startedAt: kst(11, '10:05'), revision: 1 })
          .where(eq(draftReviews.marketId, draft.id));
      else
        await t.db
          .update(issueDraftRuns)
          .set({ lifecycle: 'discarded' })
          .where(eq(issueDraftRuns.runId, draft.runId));
      await tick(kst(11, '10:10'));
      expect(await alerts()).toHaveLength(1);
      expect(await t.db.select().from(draftReviews)).toMatchObject([{ nextAlertAt: null }]);
    },
  );

  it('lists an ordinary validated draft without alerts and escalates on admin intake once', async () => {
    await tick(kst(11, '08:00'));
    expect(await alerts()).toEqual([]);
    expect(await readDraftReview(t.db, draft.id)).toMatchObject({
      urgent: false,
      targetAt: null,
    });
    await urgent();
    const promote = () =>
      t.db.transaction((tx) => promoteUrgentReviews(tx, [draft.issueId], kst(11, '08:05')));
    await Promise.all([promote(), promote()]);
    expect(await readDraftReview(t.db, draft.id)).toMatchObject({ urgent: true });
    expect(await t.db.select().from(draftReviews)).toHaveLength(1);
    expect(await alerts()).toHaveLength(1);
    expect(await recipients()).toEqual([first, second].sort());
  });

  it('rechecks ordinary drafts when a calendar match becomes available after validation', async () => {
    await tick(kst(11, '20:00'));
    expect(await readDraftReview(t.db, draft.id)).toMatchObject({ urgent: false });
    await duty();
    await tick(kst(11, '23:05'));
    expect(await readDraftReview(t.db, draft.id)).toMatchObject({
      urgent: true,
      targetAt: kst(12, '08:15').toISOString(),
    });
    expect(await recipients()).toEqual([first]);
    await tick(kst(11, '23:15'));
    expect(await recipients()).toEqual([first, first]);
  });
});
