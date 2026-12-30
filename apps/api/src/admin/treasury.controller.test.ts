import { randomUUID } from 'node:crypto';
import { lockAdminRoles, schema } from '@buddha/db';
import { completeOnboarding, withLedgerGuardsOff } from '@buddha/db/test';
import {
  adminTreasurySchema,
  treasuryIssuanceSchema,
  treasuryIssueWriteSchema,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminGuard } from '../auth/admin.guard.js';
import { createTestApp, signUpTestUser, type TestApp, type TestUser } from '../test/app.js';
import { hasTestInfra } from '../test/setup-env.js';
import { TreasuryService } from './treasury.service.js';

const base = '/api/v1/admin/treasury';
const origin = 'http://localhost:3000';
const reason = 'TREASURY_PRIVATE_REASON';

describe.skipIf(!hasTestInfra)('operating treasury issuance (integration)', () => {
  let t: TestApp;
  let admin: TestUser;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await t.reset();
    admin = await signUpAdmin();
  });
  async function signUpAdmin() {
    const who = await signUpTestUser(t);
    await t.db
      .update(schema.profiles)
      .set({ role: 'admin' })
      .where(eq(schema.profiles.userId, who.id));
    await completeOnboarding(t.db, { userId: who.id });
    await t.app.get(AdminGuard).invalidate(who.id);
    return who;
  }
  const get = (path = '', who = admin) =>
    t.app.inject({ method: 'GET', url: `${base}${path}`, headers: { cookie: who.cookie } });
  /** `key: null` sends no Idempotency-Key at all. */
  const issue = (
    body: Record<string, unknown> = {},
    { who = admin, key = randomUUID() }: { who?: TestUser; key?: string | null } = {},
  ) =>
    t.app.inject({
      method: 'POST',
      url: `${base}/issuances`,
      headers: { origin, cookie: who.cookie, ...(key === null ? {} : { 'idempotency-key': key }) },
      payload: { expectedAccountId: who.id, amountCoin: '1000', reason, ...body },
    });
  const written = (response: Awaited<ReturnType<typeof issue>>) => {
    expect(response.statusCode, response.body).toBe(200);
    return treasuryIssueWriteSchema.parse(response.json<{ data: unknown }>().data);
  };
  const mintRows = () =>
    t.db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.type, 'TREASURY_MINT'));
  const approvals = () =>
    t.db
      .select()
      .from(schema.approvalRequests)
      .where(eq(schema.approvalRequests.kind, 'treasury_issue'));
  const audit = () =>
    t.db.select().from(schema.adminActions).where(eq(schema.adminActions.targetType, 'treasury'));

  it('reads an uninitialized treasury without creating accounts or approvals', async () => {
    const before = await t.db.select().from(schema.ledgerAccounts);
    const response = await get();
    expect(response.statusCode, response.body).toBe(200);
    expect(adminTreasurySchema.parse(response.json<{ data: unknown }>().data)).toEqual({
      accountId: null,
      status: 'uninitialized',
      availableCoin: null,
      lockedCoin: null,
      ledgerCoin: null,
      issuedCoin: '0',
    });
    expect(await t.db.select().from(schema.ledgerAccounts)).toEqual(before);
    expect(await mintRows()).toEqual([]);
  });

  it('issues at once for the only admin, with one mint, one approval, one audit row and its history', async () => {
    const done = written(await issue({ amountCoin: '1000000000000000' }));
    expect(done.treasury).toMatchObject({
      status: 'ready',
      availableCoin: '1000000000000000',
      ledgerCoin: '1000000000000000',
      lockedCoin: '0',
      issuedCoin: '1000000000000000',
    });
    expect(done.issuance).toMatchObject({
      amountCoin: '1000000000000000',
      issuedBy: { id: admin.id },
      reason,
    });
    const ledger = await mintRows();
    expect(ledger).toEqual([
      expect.objectContaining({
        amountCoin: 1_000_000_000_000_000n,
        refType: 'approval_request',
        refId: done.issuance.id,
        fromAccountId: null,
      }),
    ]);
    expect(String(ledger[0]!.id)).toBe(done.issuance.ledgerEntryId);
    expect(await approvals()).toEqual([
      expect.objectContaining({
        id: done.issuance.id,
        status: 'approved',
        requestedBy: admin.id,
        decidedBy: admin.id,
        requestReason: reason,
        decisionReason: reason,
      }),
    ]);
    expect(await audit()).toEqual([
      expect.objectContaining({
        type: 'treasury_issue',
        adminId: admin.id,
        payload: { approvalId: done.issuance.id, amountCoin: '1000000000000000', reason },
      }),
    ]);
    const history = (await get('/history')).json<{ data: unknown[] }>().data;
    expect(history.map((row) => treasuryIssuanceSchema.parse(row))).toEqual([done.issuance]);
  });

  it('answers a repeated request id with its issuance and never issues twice, however the sends race', async () => {
    const key = randomUUID();
    const both = await Promise.all([issue({}, { key }), issue({}, { key })]);
    const [one, two] = both.map(written);
    expect(two!.issuance).toEqual(one!.issuance);
    expect(written(await issue({}, { key })).issuance).toEqual(one!.issuance);
    expect(one!.treasury.issuedCoin).toBe('1000');
    expect(await mintRows()).toHaveLength(1);
    expect(await approvals()).toHaveLength(1);
    expect(await audit()).toHaveLength(1);
    // The same id for another amount or reason is a different request.
    for (const changed of [{ amountCoin: '2000' }, { reason: 'other reason' }]) {
      const refused = await issue(changed, { key });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ error: { code: 'DUPLICATE_REQUEST' } });
    }
    expect(await mintRows()).toHaveLength(1);
    // A request id belongs to its admin, and a new one is a new issuance.
    const other = await signUpAdmin();
    written(await issue({}, { who: other, key }));
    expect(written(await issue()).treasury.issuedCoin).toBe('3000');
    expect(await mintRows()).toHaveLength(3);
  });

  it('refuses a missing request id, another account’s screen and malformed Coin before mutation', async () => {
    const missing = await issue({}, { key: null });
    expect(missing.statusCode, missing.body).toBe(400);
    expect(missing.body).toContain('Idempotency-Key');
    expect((await issue({}, { key: 'short' })).statusCode).toBe(400);
    expect((await issue({ expectedAccountId: 'someone-else' })).statusCode).toBe(403);
    expect((await issue({ reason: '  ' })).statusCode).toBe(400);
    expect((await issue({ approvalId: randomUUID() })).statusCode).toBe(400);
    for (const amountCoin of ['0', '-1', '1000000000000001', '1.2', '9'.repeat(1000), 100])
      expect((await issue({ amountCoin })).statusCode).toBe(400);
    expect(await mintRows()).toEqual([]);
    expect(await approvals()).toEqual([]);
  });

  it('refuses a damaged treasury, leaves nothing behind and lets the same request id be sent again', async () => {
    written(await issue());
    const damage = (delta: number) =>
      withLedgerGuardsOff((client) =>
        client.query(
          "UPDATE balances SET available_coin=available_coin+$1 WHERE account_id IN (SELECT id FROM ledger_accounts WHERE kind='treasury')",
          [delta],
        ),
      );
    await damage(-10);
    const before = await t.db.select().from(schema.balances);
    const key = randomUUID();
    const refused = await issue({ amountCoin: '20' }, { key });
    expect(refused.statusCode, refused.body).toBe(400);
    expect(refused.json<{ error: { details: unknown } }>().error.details).toEqual([
      { path: ['treasuryIssue'], message: 'treasury_inconsistent' },
    ]);
    expect(await t.db.select().from(schema.balances)).toEqual(before);
    expect(await mintRows()).toHaveLength(1);
    expect(await approvals()).toHaveLength(1);
    await damage(10);
    expect(written(await issue({ amountCoin: '20' }, { key })).treasury.issuedCoin).toBe('1020');
  });

  it('rolls approval, mint, account creation and audit back if the authoritative response fails', async () => {
    const service = t.app.get(TreasuryService);
    vi.spyOn(
      service as unknown as { written: () => Promise<unknown> },
      'written',
    ).mockRejectedValueOnce(new Error('response fixture rollback'));
    expect((await issue()).statusCode).toBe(500);
    expect(await mintRows()).toEqual([]);
    expect(await approvals()).toEqual([]);
    expect(await audit()).toEqual([]);
    expect(await t.db.select().from(schema.treasuryIssuances)).toEqual([]);
    expect(
      await t.db
        .select()
        .from(schema.ledgerAccounts)
        .where(eq(schema.ledgerAccounts.kind, 'treasury')),
    ).toEqual([]);
  });

  it('checks the current role in the transaction even when the route cache is stale', async () => {
    await get();
    await t.db.transaction(async (tx) => {
      await lockAdminRoles(tx, 'exclusive');
      await tx
        .update(schema.profiles)
        .set({ role: 'user' })
        .where(eq(schema.profiles.userId, admin.id));
    });
    expect((await issue()).statusCode).toBe(403);
    expect(await mintRows()).toEqual([]);
  });

  it('pages the history newest first and never exposes admin records to members', async () => {
    const ids: string[] = [];
    for (const amountCoin of ['10', '20', '30'])
      ids.unshift(written(await issue({ amountCoin })).issuance.id);
    type HistoryPage = { data: { id: string }[]; meta: { nextCursor: string } };
    const first = (await get('/history?limit=2')).json<HistoryPage>();
    const rest = (
      await get(`/history?limit=2&cursor=${encodeURIComponent(first.meta.nextCursor)}`)
    ).json<HistoryPage>();
    expect([...first.data, ...rest.data].map((row) => row.id)).toEqual(ids);
    const member = await signUpTestUser(t);
    for (const path of ['', '/history']) {
      expect((await get(path, member)).statusCode).toBe(403);
      const anonymous = await t.app.inject({ method: 'GET', url: `${base}${path}` });
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.body).not.toContain(reason);
    }
    expect((await issue({}, { who: member })).statusCode).toBe(403);
  });
});
