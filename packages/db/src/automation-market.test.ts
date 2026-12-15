import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureAutomationAccount } from './account-types.js';
import { marketEvents, marketProposals, markets, user } from './schema/index.js';
import {
  createAdminDraftMarket,
  createMarket,
  createProposal,
  createUser,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';

describe.skipIf(!hasTestDb())('the automatic author creates drafts only (#433)', () => {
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

  async function guarded(write: Promise<unknown>, constraint = 'markets_automation') {
    await expect(write).rejects.toMatchObject({ cause: { code: '23514', constraint } });
  }

  it('refuses a proposal reviewer, decision or link attributed to the draft author', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    await createProposal(t.db, { userId: (await createUser(t.db)).user.id });
    for (const change of [{ reviewStartedBy: id }, { decidedBy: id }, { marketLinkedBy: id }]) {
      await guarded(t.db.update(marketProposals).set(change), 'automation_actor_guard');
    }
  });

  it('keeps a reserved, unverified identity', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    for (const patch of [
      { id: 'other' },
      { emailVerified: true },
      { email: 'other@example.org' },
    ]) {
      await guarded(
        t.db.update(user).set(patch).where(eq(user.id, id)),
        'user_automation_identity',
      );
    }
  });

  it('refuses a non-draft at creation, a pre-opened draft and a change of attribution', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    for (const status of ['review', 'scheduled', 'open', 'settled'] as const) {
      await guarded(createMarket(t.db, { createdBy: id, status }));
    }
    await guarded(createMarket(t.db, { createdBy: id, status: 'draft', openAt: new Date() }));
    const mine = await createAdminDraftMarket(t.db, { createdBy: id });
    await guarded(
      t.db.insert(markets).values({
        ...mine,
        id: randomUUID(),
        slug: 'premature-rule-version',
        statusEventId: null,
        ruleVersion: 1,
      }),
    );
    const other = await createAdminDraftMarket(t.db);
    expect(mine).toMatchObject({
      status: 'draft',
      createdBy: id,
    });
    expect(mine.statusEventId).toBeTypeOf('number');
    await guarded(
      t.db.update(markets).set({ createdBy: other.createdBy }).where(eq(markets.id, mine.id)),
    );
    await guarded(t.db.update(markets).set({ createdBy: id }).where(eq(markets.id, other.id)));
  });

  it('cannot act twice, act for an admin, submit, approve, open or settle any market', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const mine = await createAdminDraftMarket(t.db, { createdBy: id });
    const other = await createMarket(t.db, { status: 'draft' });
    for (const marketId of [mine.id, other.id]) {
      for (const event of [
        { type: 'created', toStatus: 'draft' },
        { type: 'rules_edited' },
        { type: 'submitted', fromStatus: 'draft', toStatus: 'review' },
        { type: 'approved', fromStatus: 'review', toStatus: 'scheduled' },
        { type: 'opened', fromStatus: 'scheduled', toStatus: 'open' },
        { type: 'finalized', fromStatus: 'settling', toStatus: 'settled' },
      ] as const) {
        await guarded(
          t.db.insert(marketEvents).values({ marketId, actorId: id, ...event }),
          'market_events_automation',
        );
      }
    }
  });

  it('preserves a draft through direct updates, borrowed events and fabricated transitions', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const draft = await createAdminDraftMarket(t.db, { createdBy: id });
    const other = await createAdminDraftMarket(t.db);
    const member = await createUser(t.db);
    const row = eq(markets.id, draft.id);
    for (const status of ['review', 'scheduled', 'open', 'settled'] as const) {
      await guarded(t.db.update(markets).set({ status }).where(row));
    }
    await guarded(t.db.update(markets).set({ statusEventId: other.statusEventId }).where(row));
    await guarded(t.db.update(markets).set({ statusEventId: null }).where(row));
    await guarded(t.db.update(markets).set({ resolvedResult: 'YES' }).where(row));
    await guarded(t.db.update(markets).set({ ruleVersion: 1 }).where(row));
    for (const actorId of [null, member.user.id, other.createdBy]) {
      for (const toStatus of ['review', 'open'] as const) {
        const [event] = await t.db
          .insert(marketEvents)
          .values({
            actorId,
            marketId: draft.id,
            fromStatus: 'draft',
            toStatus,
            type: toStatus === 'open' ? 'opened' : 'submitted',
          })
          .returning({ id: marketEvents.id });
        await guarded(
          t.db.update(markets).set({ status: toStatus, statusEventId: event!.id }).where(row),
        );
      }
    }
    expect(await t.db.select().from(markets).where(row)).toEqual([draft]);
  });
});
