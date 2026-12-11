/**
 * 관리자 알림 발송함 (#397, ADR-0218): `enqueueAdminAlert`, the outbox's one write path, against the
 * docker `test` profile — one alert per (type, event key), one delivery per admin however often
 * or concurrently it is written, every admin by default or the named ones that hold the role, the
 * channel its urgency gives (M15-Q5), the alert alone for an empty list, nothing written for a
 * refused input, and what buddha_app may not do to the records (migration 0087).
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { adminAlertRecipientIds, enqueueAdminAlert } from './admin-alerts.js';
import { sqlStateOf } from './error-message.js';
import { adminAlertDeliveries, adminAlerts } from './schema/index.js';
import { createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

describe.skipIf(!hasTestDb())('관리자 알림 발송함 (#397, ADR-0218; integration)', () => {
  let t: TestDb;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
  });

  const admin = async () => (await createUser(t.db, { role: 'admin' })).user.id;
  const sorted = (ids: string[]) => [...ids].sort();

  it('lists every admin account as the default recipients, and no member', async () => {
    const admins = [await admin(), await admin(), await admin()];
    await createUser(t.db);
    expect(await adminAlertRecipientIds(t.db)).toEqual(sorted(admins));
  });

  it('writes the alert alone for an empty recipient list: on the admin list only', async () => {
    await admin();
    const result = await enqueueAdminAlert(t.db, {
      type: 'market_stale',
      eventKey: 'market:list-only:stale',
      urgency: 'urgent',
      recipients: [],
    });
    expect(result).toMatchObject({ created: true, delivered: [], duplicate: [], skipped: [] });
    expect(await t.db.select().from(adminAlerts)).toMatchObject([{ id: result.alertId }]);
    expect(await t.db.select().from(adminAlertDeliveries)).toEqual([]);
  });

  it('writes one alert and a pending delivery per admin, by the urgency’s channel', async () => {
    const admins = [await admin(), await admin(), await admin()];
    const result = await enqueueAdminAlert(t.db, {
      type: 'market_stale',
      eventKey: 'market:1:stale',
      urgency: 'regular',
      params: { marketCount: 3, note: 'x' },
    });
    expect(result).toMatchObject({
      created: true,
      urgency: 'regular',
      duplicate: [],
      skipped: [],
    });
    expect(result.delivered).toEqual(sorted(admins));
    const [alert] = await t.db.select().from(adminAlerts);
    expect(alert).toMatchObject({
      id: result.alertId,
      type: 'market_stale',
      eventKey: 'market:1:stale',
      urgency: 'regular',
      params: { marketCount: 3, note: 'x' },
    });
    const rows = await t.db.select().from(adminAlertDeliveries);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row).toMatchObject({
        alertId: result.alertId,
        channel: 'email',
        status: 'pending',
        reason: null,
        attempts: 0,
        claimedAt: null,
        finishedAt: null,
      });
    }
    const urgent = await enqueueAdminAlert(t.db, {
      type: 'bot_stopped',
      eventKey: 'run:1',
      urgency: 'urgent',
    });
    const texts = await t.db.select().from(adminAlertDeliveries);
    expect(texts.filter((row) => row.alertId === urgent.alertId).map((row) => row.channel)).toEqual(
      ['sms', 'sms', 'sms'],
    );
  });

  it('adds nothing for an event key written again, and only the admins it lacked when named', async () => {
    const [first, second, third] = [await admin(), await admin(), await admin()];
    const named = await enqueueAdminAlert(t.db, {
      type: 'bot_stopped',
      eventKey: 'run:9',
      urgency: 'urgent',
      recipients: [first],
    });
    expect(named.delivered).toEqual([first]);
    const again = await enqueueAdminAlert(t.db, {
      type: 'bot_stopped',
      eventKey: 'run:9',
      // A second writer's urgency and parameters do not change the first's alert.
      urgency: 'regular',
      params: { other: true },
    });
    expect(again).toMatchObject({ alertId: named.alertId, created: false, urgency: 'urgent' });
    expect(again.duplicate).toEqual([first]);
    expect(again.delivered).toEqual(sorted([second, third]));
    const once = await enqueueAdminAlert(t.db, {
      type: 'bot_stopped',
      eventKey: 'run:9',
      urgency: 'urgent',
    });
    expect(once.delivered).toEqual([]);
    expect(await t.db.select().from(adminAlerts)).toMatchObject([{ params: {} }]);
    const rows = await t.db.select().from(adminAlertDeliveries);
    expect(rows.map((row) => row.channel)).toEqual(['sms', 'sms', 'sms']);
    // Another type with the same key is another alert.
    const other = await enqueueAdminAlert(t.db, {
      type: 'market_stale',
      eventKey: 'run:9',
      urgency: 'regular',
    });
    expect(other.created).toBe(true);
  });

  it('keeps one alert and one delivery per admin when writers race on one key', async () => {
    const admins = [await admin(), await admin()];
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        t.db.transaction((tx) =>
          enqueueAdminAlert(tx, { type: 'bot_stopped', eventKey: 'run:race', urgency: 'urgent' }),
        ),
      ),
    );
    expect(new Set(results.map((result) => result.alertId)).size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(results.flatMap((result) => result.delivered).sort()).toEqual(sorted(admins));
    expect(await t.db.select().from(adminAlerts)).toHaveLength(1);
    expect(await t.db.select().from(adminAlertDeliveries)).toHaveLength(2);
  });

  it('skips a named account without the admin role, and writes no delivery for it', async () => {
    const onCall = await admin();
    await admin();
    const member = (await createUser(t.db)).user.id;
    const result = await enqueueAdminAlert(t.db, {
      type: 'bot_stopped',
      eventKey: 'run:2',
      urgency: 'urgent',
      recipients: [member, onCall, onCall],
    });
    expect(result).toMatchObject({ delivered: [onCall], skipped: [member] });
    expect(await t.db.select().from(adminAlertDeliveries)).toHaveLength(1);
  });

  it('refuses a malformed alert before writing anything, and rolls back with its transaction', async () => {
    await admin();
    await expect(
      enqueueAdminAlert(t.db, { type: 'Bad Type', eventKey: 'k', urgency: 'urgent' }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      enqueueAdminAlert(t.db, {
        type: 'bot_stopped',
        eventKey: 'run:3',
        urgency: 'urgent',
        params: { phone: { nested: true } as never },
      }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(
      t.db.transaction(async (tx) => {
        await enqueueAdminAlert(tx, { type: 'bot_stopped', eventKey: 'run:4', urgency: 'urgent' });
        throw new Error('the event failed');
      }),
    ).rejects.toThrow('the event failed');
    expect(await t.db.select().from(adminAlerts)).toEqual([]);
    expect(await t.db.select().from(adminAlertDeliveries)).toEqual([]);
  });

  it('lets buddha_app neither change nor remove an alert, nor remove or move a delivery (migration 0087)', async () => {
    await admin();
    const { alertId } = await enqueueAdminAlert(t.db, {
      type: 'bot_stopped',
      eventKey: 'run:5',
      urgency: 'urgent',
    });
    await expect(
      t.db.execute(sql`UPDATE admin_alerts SET urgency = 'regular' WHERE id = ${alertId}`),
    ).rejects.toSatisfy((e) => sqlStateOf(e) === '42501');
    await expect(
      t.db.execute(sql`DELETE FROM admin_alerts WHERE id = ${alertId}`),
    ).rejects.toSatisfy((e) => sqlStateOf(e) === '42501');
    await expect(
      t.db.execute(sql`DELETE FROM admin_alert_deliveries WHERE alert_id = ${alertId}`),
    ).rejects.toSatisfy((e) => sqlStateOf(e) === '42501');
    // Only the progress columns are the app's to update: never who, which alert, which channel.
    const other = await admin();
    for (const change of [
      sql`recipient_id = ${other}`,
      sql`alert_id = ${alertId}`,
      sql`channel = 'email'`,
      sql`created_at = now()`,
    ]) {
      await expect(
        t.db.execute(sql`UPDATE admin_alert_deliveries SET ${change} WHERE alert_id = ${alertId}`),
      ).rejects.toSatisfy((e) => sqlStateOf(e) === '42501');
    }
    // The dispatcher's progress is an UPDATE, which it keeps; the CHECK holds a reason to not_sent.
    await expect(
      t.db.execute(
        sql`UPDATE admin_alert_deliveries SET status = 'sent', reason = 'no_contact' WHERE alert_id = ${alertId}`,
      ),
    ).rejects.toSatisfy((e) => sqlStateOf(e) === '23514');
    await t.db.execute(
      sql`UPDATE admin_alert_deliveries SET status = 'not_sent', reason = 'no_contact' WHERE alert_id = ${alertId}`,
    );
    await t.db.execute(
      sql`UPDATE admin_alert_deliveries SET status = 'pending', reason = NULL, attempts = 1,
        next_attempt_at = now(), claimed_at = now(), finished_at = NULL
        WHERE alert_id = ${alertId}`,
    );
    // The column grant is enough for the dispatcher's row lock.
    const locked = await t.db.transaction((tx) =>
      tx.execute(
        sql`SELECT id FROM admin_alert_deliveries WHERE alert_id = ${alertId} FOR UPDATE SKIP LOCKED`,
      ),
    );
    expect(locked.rows).toHaveLength(1);
  });
});
