import { MAX_COIN_AMOUNT, TREASURY_ISSUE_APPROVAL_KIND } from '@buddha/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { findLedgerAccount, ledgerKeys, lockLedgerAccounts, recordLedgerEntry } from './ledger.js';
import { approvalRequests, balances, profiles, treasuryIssuances } from './schema/index.js';
import { clockTimestamp, lockAdminRoles } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type TreasuryIssuanceRow = typeof treasuryIssuances.$inferSelect;
export class MintTreasuryError extends Error {
  readonly code: 'not_found' | 'approval' | 'treasury_inconsistent' | 'amount';
  constructor(code: MintTreasuryError['code']) {
    super(`Treasury mint: ${code}`);
    this.name = 'MintTreasuryError';
    this.code = code;
  }
}

/**
 * The admin's issuance made under this request id, or null. Read it under the treasury's lock: two
 * sends of one request then never both find nothing.
 */
export async function findTreasuryIssuance(
  tx: Tx,
  input: { issuedBy: string; requestId: string },
): Promise<TreasuryIssuanceRow | null> {
  const [row] = await tx
    .select()
    .from(treasuryIssuances)
    .where(
      and(
        eq(treasuryIssuances.issuedBy, input.issuedBy),
        eq(treasuryIssuances.requestId, input.requestId),
      ),
    );
  return row ?? null;
}

/** Caller approves under roles → treasury assets → approval row, in this same transaction.
 * The stored payload is the only amount. The deferred DB binding independently rejects a raw
 * unapproved/mismatched mint. No limit setting, automatic refill or direct bucket adjustment.
 */
export async function mintTreasury(tx: Tx, input: { approvalId: string; requestId: string }) {
  await lockAdminRoles(tx, 'shared');
  await lockLedgerAccounts(tx, [{ kind: 'treasury' }]);
  const [approval] = await tx
    .select()
    .from(approvalRequests)
    .where(eq(approvalRequests.id, input.approvalId))
    .for('update');
  if (!approval) throw new MintTreasuryError('not_found');
  if (
    approval.kind !== TREASURY_ISSUE_APPROVAL_KIND ||
    approval.targetType !== 'treasury' ||
    approval.targetId !== 'treasury' ||
    approval.status !== 'approved' ||
    !approval.decidedBy ||
    approval.requestedBy !== approval.decidedBy
  )
    throw new MintTreasuryError('approval');
  const [admin] = await tx
    .select({ id: profiles.userId })
    .from(profiles)
    .where(
      and(
        eq(profiles.userId, approval.decidedBy),
        eq(profiles.role, 'admin'),
        isNull(profiles.closedAt),
      ),
    );
  if (!admin) throw new MintTreasuryError('approval');
  const raw = approval.payload?.['amountCoin'];
  if (typeof raw !== 'string' || !/^[1-9]\d{0,15}$/.test(raw))
    throw new MintTreasuryError('amount');
  const amountCoin = BigInt(raw);
  if (amountCoin > MAX_COIN_AMOUNT) throw new MintTreasuryError('amount');
  const account = await findLedgerAccount(tx, { kind: 'treasury' });
  if (!account) throw new Error('Locked treasury disappeared');
  const [balance] = await tx.select().from(balances).where(eq(balances.accountId, account.id));
  if (!balance) throw new Error('Locked treasury balance disappeared');
  const { rows } = await tx.execute<{ actual: string; sum: string }>(
    sql`SELECT public.ledger_account_last_after(${account.id})::text AS actual,
      (SELECT coalesce(sum(CASE WHEN to_account_id=${account.id} THEN amount_coin ELSE -amount_coin END),0)::text
       FROM ledger_entries WHERE from_account_id=${account.id} OR to_account_id=${account.id}) AS sum`,
  );
  if (
    balance.lockedCoin !== 0n ||
    balance.availableCoin !== balance.ledgerCoin ||
    balance.ledgerCoin !== BigInt(rows[0]!.actual) ||
    balance.ledgerCoin !== BigInt(rows[0]!.sum)
  )
    throw new MintTreasuryError('treasury_inconsistent');
  const at = await clockTimestamp(tx);
  const result = await recordLedgerEntry(tx, {
    type: 'TREASURY_MINT',
    amountCoin,
    from: null,
    to: { kind: 'treasury' },
    refType: 'approval_request',
    refId: approval.id,
    idempotencyKey: ledgerKeys.approvalRequest(approval.id),
    at,
  });
  // One approval mints once.
  if (result.outcome !== 'recorded') throw new MintTreasuryError('approval');
  const [issuance] = await tx
    .insert(treasuryIssuances)
    .values({
      approvalId: approval.id,
      amountCoin,
      ledgerEntryId: result.entry.id,
      issuedBy: approval.decidedBy,
      requestId: input.requestId,
      appliedTxid: sql`pg_current_xact_id()::text`,
      createdAt: at,
    })
    .returning();
  return { issuance: issuance!, entry: result.entry, balance: result.to! };
}
