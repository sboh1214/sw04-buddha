import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calendarEventAdmins, calendarEvents, profiles } from './schema/index.js';
import { createCategory, createUser } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

describe.skipIf(!hasTestDb())('migration 0103: calendar assignments (#435, ADR-0239)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  async function fixture() {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const category = await createCategory(t.db);
    const values = {
      title: '수능',
      categoryId: category.id,
      updatedBy: admin,
      keywords: ['교육부'],
      startsAt: new Date('2027-11-17T14:30:00Z'),
      endsAt: new Date('2027-11-17T15:30:00Z'),
    };
    const create = (adminId: string) =>
      t.db.transaction(async (tx) => {
        const [event] = await tx.insert(calendarEvents).values(values).returning();
        await tx.insert(calendarEventAdmins).values({ eventId: event!.id, adminId });
        return event!.id;
      });
    return { values, admin, create };
  }

  it('requires an actual admin at write time and at least one link when the transaction commits', async () => {
    const { values, create } = await fixture();
    const member = (await createUser(t.db)).user.id;
    await expect(create(member)).rejects.toThrow();
    await expect(t.db.insert(calendarEvents).values(values)).rejects.toThrow();
    expect(await t.db.select().from(calendarEvents)).toEqual([]);
  });

  it('allows replacing duty in one transaction, rejects an empty assignment and preserves the event', async () => {
    const { values, admin, create } = await fixture();
    const id = await create(admin);
    const next = (await createUser(t.db, { role: 'admin' })).user.id;
    await t.db.transaction(async (tx) => {
      await tx.delete(calendarEventAdmins).where(eq(calendarEventAdmins.eventId, id));
      await tx.insert(calendarEventAdmins).values({ eventId: id, adminId: next });
    });
    await expect(t.db.delete(calendarEventAdmins)).rejects.toThrow();
    await expect(t.db.update(calendarEvents).set({ endsAt: values.startsAt })).rejects.toThrow();
    await expect(t.db.delete(calendarEvents)).rejects.toThrow();
    expect(await t.db.select().from(calendarEventAdmins)).toEqual([{ eventId: id, adminId: next }]);
    expect(await t.db.select().from(calendarEvents)).toMatchObject([{ ...values, id }]);
  });

  it('prevents two repeatable-read snapshots from removing the last two admins', async () => {
    const { admin, create } = await fixture();
    const eventId = await create(admin);
    const other = (await createUser(t.db, { role: 'admin' })).user.id;
    await t.db.insert(calendarEventAdmins).values({ eventId, adminId: other });
    const isolation = { isolationLevel: 'repeatable read' } as const;
    const staleRemoval = t.db.transaction(async (tx) => {
      expect(await tx.select().from(calendarEventAdmins)).toHaveLength(2);
      await t.db.transaction(async (concurrent) => {
        await concurrent.delete(calendarEventAdmins).where(eq(calendarEventAdmins.adminId, other));
      }, isolation);
      await tx.delete(calendarEventAdmins).where(eq(calendarEventAdmins.adminId, admin));
    }, isolation);
    await expect(staleRemoval).rejects.toMatchObject({ cause: { code: '40001' } });
    expect(await t.db.select().from(calendarEventAdmins)).toEqual([{ eventId, adminId: admin }]);
  });

  it('rejects a repeatable-read assignment from a snapshot taken before a revocation', async () => {
    const { admin, create } = await fixture();
    const eventId = await create(admin);
    const other = (await createUser(t.db, { role: 'admin' })).user.id;
    const staleAssignment = t.db.transaction(
      async (tx) => {
        const [snapshot] = await tx.select().from(profiles).where(eq(profiles.userId, other));
        expect(snapshot?.role).toBe('admin');
        await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, other));
        await tx.insert(calendarEventAdmins).values({ eventId, adminId: other });
      },
      { isolationLevel: 'repeatable read' },
    );
    await expect(staleAssignment).rejects.toMatchObject({ cause: { code: '40001' } });
    expect(await t.db.select().from(calendarEventAdmins)).toEqual([{ eventId, adminId: admin }]);
  });

  it('does not prevent a role revocation or grant an exemption on the next assignment', async () => {
    const { admin, create } = await fixture();
    await create(admin);
    await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, admin));
    await expect(create(admin)).rejects.toThrow();
    expect(await t.db.select().from(calendarEvents)).toHaveLength(1);
  });
});
