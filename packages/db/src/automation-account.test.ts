import { randomUUID } from 'node:crypto';
import { AUTOMATION_ACCOUNT_EMAIL } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  automationAccountId,
  ensureAutomationAccount,
  isHumanAccount,
  marketMakerAccountId,
} from './account-types.js';
import { sqlStateOf } from './error-message.js';
import {
  ensureLedgerAccount,
  findHolderLedgerAccount,
  findLedgerAccount,
  holderLedgerAccount,
} from './ledger.js';
import { ownerOf } from './orders.js';
import {
  account,
  approvalRequests,
  balances,
  fills,
  ledgerAccounts,
  marketJudgements,
  marketPauses,
  marketRecommendations,
  marketRuleVersions,
  orders,
  positions,
  profiles,
  session,
  user,
  verification,
} from './schema/index.js';
import {
  createMarket,
  createMarketMakerAccount,
  createPosition,
  createProvisionalMarket,
  createStartGrant,
  createSupplementedMarket,
  createUser,
  resumeMarket,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { createOrder } from './test/orders.js';

// A guard or a CHECK must refuse the write. A malformed statement, missing foreign
// key, duplicate fixture or missing grant would not exercise the account boundary.
async function refused(write: Promise<unknown>) {
  await expect(write).rejects.toSatisfy((error) =>
    ['23000', '23514'].includes(sqlStateOf(error) ?? ''),
  );
}

describe.skipIf(!hasTestDb())('automation account (#433, ADR-0215 D39)', () => {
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

  it('seeds one draft author, separate from both people and the market maker', async () => {
    const maker = await createMarketMakerAccount(t.db);
    expect(await automationAccountId(t.db)).toBeNull();
    const [first, second] = await Promise.all([
      ensureAutomationAccount(t.db),
      ensureAutomationAccount(t.db),
    ]);
    const { id } = first;
    expect(second).toEqual({ id, created: !first.created });
    expect(await t.db.transaction((tx) => ensureAutomationAccount(tx))).toEqual({
      id,
      created: false,
    });
    expect(await automationAccountId(t.db)).toBe(id);
    expect(await marketMakerAccountId(t.db)).toBe(maker);
    expect(id).not.toBe(maker);
    expect(await isHumanAccount(t.db, id)).toBe(false);
    expect(await t.db.select().from(user).where(eq(user.accountType, 'automation'))).toMatchObject([
      { id, email: AUTOMATION_ACCOUNT_EMAIL, emailVerified: false, name: '', image: null },
    ]);
    expect(await t.db.select().from(profiles).where(eq(profiles.userId, id))).toEqual([]);
    expect(await t.db.select().from(account).where(eq(account.userId, id))).toEqual([]);
    expect(await t.db.select().from(session).where(eq(session.userId, id))).toEqual([]);
    expect(await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.ownerId, id))).toEqual(
      [],
    );
    expect(await t.db.select().from(balances).where(eq(balances.userId, id))).toEqual([]);

    // A second address must not make a second author.
    await expect(
      t.db.insert(user).values({
        id: randomUUID(),
        name: '',
        email: 'another-author@test.local',
        accountType: 'automation',
      }),
    ).rejects.toSatisfy((error) => sqlStateOf(error)?.startsWith('23') ?? false);
  });

  it('keeps the type fixed in both directions even with no competing unique key', async () => {
    const { user: member } = await createUser(t.db);
    await refused(
      t.db.update(user).set({ accountType: 'automation' }).where(eq(user.id, member.id)),
    );
    const { id } = await ensureAutomationAccount(t.db);
    for (const accountType of ['member', 'market_maker'] as const) {
      await refused(t.db.update(user).set({ accountType }).where(eq(user.id, id)));
    }
  });

  it('refuses profiles, admin roles, credentials, sessions and resets on insert and reassignment', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    for (const role of ['user', 'admin'] as const) {
      await refused(t.db.insert(profiles).values({ userId: id, role, nickname: 'draft_author' }));
    }
    await refused(t.db.update(profiles).set({ userId: id }).where(eq(profiles.userId, admin.id)));
    await refused(createStartGrant(t.db, { userId: id }));

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60_000);
    const credential = (userId: string) =>
      t.db.insert(account).values({
        id: randomUUID(),
        userId,
        accountId: userId,
        providerId: 'credential',
        password: 'test',
        updatedAt: now,
      });
    const login = (userId: string) =>
      t.db.insert(session).values({
        id: randomUUID(),
        userId,
        token: randomUUID(),
        updatedAt: now,
        expiresAt,
      });
    const reset = (value: string) =>
      t.db.insert(verification).values({
        id: randomUUID(),
        identifier: 'reset-password:' + randomUUID(),
        value,
        expiresAt,
      });
    await refused(credential(id));
    await refused(login(id));
    await refused(reset(id));
    await credential(admin.id);
    await login(admin.id);
    await reset(admin.id);
    await refused(t.db.update(account).set({ userId: id }).where(eq(account.userId, admin.id)));
    await refused(t.db.update(session).set({ userId: id }).where(eq(session.userId, admin.id)));
    await refused(
      t.db.update(verification).set({ value: id }).where(eq(verification.value, admin.id)),
    );
    // A reset can also be made by changing the purpose of an ordinary verification.
    const key = randomUUID();
    await t.db
      .insert(verification)
      .values({ id: key, identifier: 'email-verification:' + randomUUID(), value: id, expiresAt });
    await refused(
      t.db
        .update(verification)
        .set({ identifier: 'reset-password:' + randomUUID() })
        .where(eq(verification.id, key)),
    );
  });

  it('has no personal wallet and cannot inherit or draw on the market maker’s funds', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { id: marketId } = await createMarket(t.db);
    const { user: member } = await createUser(t.db);
    const maker = await createMarketMakerAccount(t.db);
    const personal = { kind: 'user', userId: id } as const;
    const funds = { kind: 'market_maker_funds', marketId } as const;
    expect(await findLedgerAccount(t.db, personal)).toBeNull();
    await expect(t.db.transaction((tx) => ensureLedgerAccount(tx, personal))).rejects.toMatchObject(
      { code: 'account_missing' },
    );
    await refused(t.db.insert(ledgerAccounts).values({ kind: 'user', ownerId: id }));
    // Try this before the real account exists so the unique key cannot cause the refusal.
    await refused(t.db.insert(ledgerAccounts).values({ ...funds, ownerId: id }));
    const wallet = await t.db.transaction((tx) =>
      ensureLedgerAccount(tx, { kind: 'user', userId: member.id }),
    );
    const mm = await t.db.transaction((tx) => ensureLedgerAccount(tx, funds));
    expect(mm.ownerId).toBe(maker);
    expect(await holderLedgerAccount(t.db, maker, marketId)).toEqual(funds);
    expect(await findHolderLedgerAccount(t.db, id, marketId)).toBeNull();
    await expect(holderLedgerAccount(t.db, id, marketId)).rejects.toThrow('no trading account');
    expect(await ownerOf(t.db, id)).toBeNull();
    expect(await ownerOf(t.db, maker)).toMatchObject({ id: maker, human: false });
    // The app lacks UPDATE. Check the underlying row guards even for the table owner.
    for (const row of [wallet, mm]) {
      await refused(
        t.asOwner('UPDATE ledger_accounts SET owner_id = $1 WHERE id = $2', [id, row.id]),
      );
    }
  });

  it('cannot request an approval or decide a human request, even via direct SQL', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { user: admin } = await createUser(t.db, { role: 'admin' });
    const { user: other } = await createUser(t.db, { role: 'admin' });
    const request = (requestedBy: string) =>
      t.db
        .insert(approvalRequests)
        .values({
          kind: 'market_review',
          requestedBy,
          requestReason: '검토 요청',
          requestedAt: new Date(),
        })
        .returning({ id: approvalRequests.id });
    await refused(request(id));
    const [pending] = await request(admin.id);
    const decide = (by: string) =>
      t.db.execute(sql`
      UPDATE approval_requests SET status = 'approved', decided_by = ${by},
        decided_at = now(), decision_reason = '검토 완료'
      WHERE id = ${pending!.id} RETURNING decided_by`);
    await refused(decide(id));
    expect((await decide(other.id)).rows).toEqual([{ decided_by: other.id }]);
  });

  // The factories first write a complete, human-authored record. Replay it with a
  // single actor changed, then try to change the original as its table owner. Only
  // the BEFORE guard counts, never a duplicate key or an ordinary immutability error.
  const actorGuard = { code: '23514', constraint: 'automation_actor_guard' };

  it('cannot author a recommendation or take over an existing one (#455)', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { id: marketId, createdBy } = await createMarket(t.db);
    const startsAt = new Date();
    const placement = {
      marketId,
      slot: 1,
      startsAt,
      expiresAt: new Date(startsAt.getTime() + 60 * 60 * 1000),
    };
    await expect(
      t.db.insert(marketRecommendations).values({ ...placement, createdBy: id }),
    ).rejects.toMatchObject({ cause: actorGuard });
    await t.db.insert(marketRecommendations).values({ ...placement, createdBy });
    await expect(
      t.asOwner('UPDATE market_recommendations SET created_by = $1 WHERE market_id = $2', [
        id,
        marketId,
      ]),
    ).rejects.toMatchObject(actorGuard);
    expect(await t.db.select().from(marketRecommendations)).toMatchObject([
      { marketId, createdBy },
    ]);
  });

  it('cannot pause a market or end a pause', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { pause } = await resumeMarket(t.db, (await createMarket(t.db)).id);
    for (const [field, column] of [
      ['pausedBy', 'paused_by'],
      ['endedBy', 'ended_by'],
    ] as const) {
      await expect(
        t.db.insert(marketPauses).values({ ...pause, [field]: id }),
      ).rejects.toMatchObject({
        cause: actorGuard,
      });
      await expect(
        t.asOwner(`UPDATE market_pauses SET ${column} = $1 WHERE id = $2`, [id, pause.id]),
      ).rejects.toMatchObject(actorGuard);
    }
  });

  it('cannot register or approve a judgement with a human approval request', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { judgement } = await createProvisionalMarket(t.db);
    for (const [field, column] of [
      ['registeredBy', 'registered_by'],
      ['approvedBy', 'approved_by'],
    ] as const) {
      await expect(
        t.db.insert(marketJudgements).values({ ...judgement, [field]: id }),
      ).rejects.toMatchObject({ cause: actorGuard });
      await expect(
        t.asOwner(`UPDATE market_judgements SET ${column} = $1 WHERE approval_id = $2`, [
          id,
          judgement.approvalId,
        ]),
      ).rejects.toMatchObject(actorGuard);
    }
  });

  it('cannot request or approve a rule supplement with a human approval request', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { supplements } = await createSupplementedMarket(t.db);
    const { version } = supplements[0]!;
    for (const [field, column] of [
      ['requestedBy', 'requested_by'],
      ['createdBy', 'created_by'],
    ] as const) {
      await expect(
        t.db.insert(marketRuleVersions).values({ ...version, [field]: id }),
      ).rejects.toMatchObject({ cause: actorGuard });
      await expect(
        t.asOwner(`UPDATE market_rule_versions SET ${column} = $1 WHERE approval_id = $2`, [
          id,
          version.approvalId,
        ]),
      ).rejects.toMatchObject(actorGuard);
    }
  });

  it('cannot place an order, hold a position or take over an existing one', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { id: marketId } = await createMarket(t.db);
    const { user: member } = await createUser(t.db);
    const position = { marketId, outcome: 'YES', qty: 1 } as const;
    await refused(createOrder(t.db, { marketId, userId: id }));
    await refused(createPosition(t.db, { ...position, userId: id }));
    const order = await createOrder(t.db, { marketId, userId: member.id });
    await createPosition(t.db, { ...position, userId: member.id });
    await refused(t.db.update(orders).set({ userId: id }).where(eq(orders.id, order.id)));
    await refused(
      t.db.update(positions).set({ userId: id }).where(eq(positions.userId, member.id)),
    );
  });

  it('cannot be named as either side of a fill between two valid member orders', async () => {
    const { id } = await ensureAutomationAccount(t.db);
    const { id: marketId } = await createMarket(t.db);
    const resting = await createOrder(t.db, { marketId, outcome: 'NO' });
    const incoming = await createOrder(t.db, {
      marketId,
      timeInForce: 'ioc',
      referencePriceCoin: 50,
      filledQty: 1,
      status: 'filled',
    });
    const fill = {
      marketId,
      kind: 'pair_mint',
      incomingOrderId: incoming.id,
      restingOrderId: resting.id,
      incomingOwnerId: incoming.userId,
      restingOwnerId: resting.userId,
      incomingAccountType: 'member',
      restingAccountType: 'member',
      outcome: 'YES',
      side: 'buy',
      qty: 1,
      priceCoin: 50,
      yesPriceCoin: 50,
      amountCoin: 50n,
    } as const;
    await refused(
      t.db
        .insert(fills)
        .values({ ...fill, incomingOwnerId: id, incomingAccountType: 'automation' }),
    );
    await refused(
      t.db.insert(fills).values({ ...fill, restingOwnerId: id, restingAccountType: 'automation' }),
    );
    await t.db.insert(fills).values(fill);
  });
});
