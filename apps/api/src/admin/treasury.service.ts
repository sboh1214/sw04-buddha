import { Inject, Injectable } from '@nestjs/common';
import {
  findTreasuryIssuance,
  lockAdminRoles,
  lockLedgerAccounts,
  mintTreasury,
  MintTreasuryError,
  readAdminTreasurySnapshot,
  schema,
  type Db,
  type TreasuryIssuanceRow,
} from '@buddha/db';
import {
  decodeKeyset,
  encodeKeyset,
  TREASURY_ISSUE_APPROVAL_KIND,
  type AdminTreasury,
  type CursorQuery,
  type IssueTreasuryBody,
  type TreasuryIssuance,
  type TreasuryIssueWrite,
} from '@buddha/shared';
import { desc, eq, type SQL } from 'drizzle-orm';
import { ApprovalService } from '../approvals/approval.service.js';
import { AppError } from '../common/errors/app-error.js';
import { keysetPredicate } from '../common/keyset.js';
import { DB } from '../infra/db/db.provider.js';
import { fieldError, type Executor, type Tx } from '../markets/market-item-rules.js';
import type { Page } from '../wallet/wallet.service.js';

const { approvalRequests: requests, profiles, treasuryIssuances: issuances } = schema;

/** One admin's issuance, applied at once; never an automatic response to a market's shortage. */
@Injectable()
export class TreasuryService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalService,
  ) {}

  getTreasury(): Promise<AdminTreasury> {
    return this.db.transaction((tx) => readAdminTreasurySnapshot(tx), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }

  async history(query: CursorQuery): Promise<Page<TreasuryIssuance>> {
    const cursor = decodeKeyset(query.cursor, 'uuid');
    const rows = await this.readIssuances(
      this.db,
      cursor
        ? keysetPredicate(issuances.createdAt, issuances.approvalId, cursor, 'uuid')
        : undefined,
      query.limit + 1,
    );
    const items = rows.slice(0, query.limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > query.limit && last !== undefined
          ? encodeKeyset({ id: last.id, createdAt: new Date(last.issuedAt) })
          : null,
    };
  }

  /**
   * The issuance `requestId` asked for, made once: a second send of it (a double click, a retry)
   * waits for the treasury's lock and answers the stored one. The same id with another amount or
   * reason is DUPLICATE_REQUEST.
   */
  async issue(
    adminId: string,
    requestId: string,
    body: IssueTreasuryBody,
  ): Promise<TreasuryIssueWrite> {
    try {
      return await this.db.transaction(async (tx) => {
        await this.currentAdmin(tx, adminId);
        // The treasury's account may be born here; every later failure rolls that back too.
        await lockLedgerAccounts(tx, [{ kind: 'treasury' }]);
        const prior = await findTreasuryIssuance(tx, { issuedBy: adminId, requestId });
        if (prior) return this.replay(tx, prior, body);
        const approval = await this.approvals.requestAndApprove(
          {
            kind: TREASURY_ISSUE_APPROVAL_KIND,
            targetType: 'treasury',
            targetId: 'treasury',
            requestedBy: adminId,
            reason: body.reason,
            payload: { amountCoin: body.amountCoin.toString() },
          },
          tx,
        );
        const { issuance } = await mintTreasury(tx, { approvalId: approval.id, requestId });
        await tx.insert(schema.adminActions).values({
          adminId,
          type: 'treasury_issue',
          targetType: 'treasury',
          targetId: 'treasury',
          payload: {
            approvalId: approval.id,
            amountCoin: issuance.amountCoin.toString(),
            reason: approval.requestReason,
          },
          createdAt: issuance.createdAt,
        });
        return this.written(tx, approval.id);
      });
    } catch (error) {
      if (!(error instanceof MintTreasuryError)) throw error;
      throw fieldError('treasuryIssue', 'Treasury issuance is not available', error.code);
    }
  }

  private async replay(
    tx: Tx,
    prior: TreasuryIssuanceRow,
    body: IssueTreasuryBody,
  ): Promise<TreasuryIssueWrite> {
    const done = await this.written(tx, prior.approvalId);
    if (prior.amountCoin !== body.amountCoin || done.issuance.reason !== body.reason)
      throw new AppError('DUPLICATE_REQUEST', {
        message: 'The Idempotency-Key was used for another issuance',
      });
    return done;
  }

  private async currentAdmin(tx: Tx, id: string): Promise<void> {
    await lockAdminRoles(tx, 'shared');
    const [profile] = await tx
      .select({ role: profiles.role, closedAt: profiles.closedAt })
      .from(profiles)
      .where(eq(profiles.userId, id));
    if (profile?.role !== 'admin' || profile.closedAt !== null)
      throw new AppError('FORBIDDEN', { message: 'Admin only' });
  }

  private async readIssuances(
    executor: Executor,
    where: SQL | undefined,
    limit: number,
  ): Promise<TreasuryIssuance[]> {
    const rows = await executor
      .select({ issuance: issuances, reason: requests.requestReason, nickname: profiles.nickname })
      .from(issuances)
      .innerJoin(requests, eq(requests.id, issuances.approvalId))
      .leftJoin(profiles, eq(profiles.userId, issuances.issuedBy))
      .where(where)
      .orderBy(desc(issuances.createdAt), desc(issuances.approvalId))
      .limit(limit);
    return rows.map(({ issuance, reason, nickname }) => ({
      id: issuance.approvalId,
      amountCoin: issuance.amountCoin.toString(),
      ledgerEntryId: String(issuance.ledgerEntryId),
      issuedAt: issuance.createdAt.toISOString(),
      issuedBy: { id: issuance.issuedBy, nickname },
      reason,
    }));
  }

  private async written(tx: Tx, approvalId: string): Promise<TreasuryIssueWrite> {
    const [issuance] = await this.readIssuances(tx, eq(issuances.approvalId, approvalId), 1);
    if (!issuance) throw new AppError('INTERNAL', { message: 'Treasury issuance not found' });
    return { treasury: await readAdminTreasurySnapshot(tx), issuance };
  }
}
