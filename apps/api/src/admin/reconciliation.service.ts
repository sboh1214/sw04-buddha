import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  createNotifications,
  deliverReconciliationNotices,
  isHumanAccountTypeSql,
  lockAdminRoles,
  lockMarket,
  lockReconciliationHold,
  notifiedUserIds,
  orderEndNotificationInputs,
  RECONCILIATION_NOTICES_FAILED_LOG,
  reconciliationHoldEventKey,
  recoverReconciliationHold,
  ReconciliationError,
  runAccountReconciliation,
  runMarketReconciliation,
  runSupplyReconciliation,
  schema,
  type Db,
  type ExpiredOrders,
  type NotificationInput,
  type RecoveredMarket,
} from '@buddha/db';
import {
  decodeKeyset,
  encodeKeyset,
  notificationEvent,
  RECONCILIATION_RECOVERY_APPROVAL_KIND,
  type ReconciliationHold,
  type ReconciliationHoldDetail,
  type ReconciliationHoldsQuery,
  type ReconciliationRecovery,
  type ReconciliationResult,
  type ReconciliationResultsQuery,
  type ReconciliationRun,
  type ReconciliationTarget,
} from '@buddha/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { ApprovalService } from '../approvals/approval.service.js';
import { AppError } from '../common/errors/app-error.js';
import { keysetPredicate } from '../common/keyset.js';
import { DB } from '../infra/db/db.provider.js';
import {
  fieldError,
  lockedMarketRow,
  type Executor,
  type Tx,
} from '../markets/market-item-rules.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { type Page } from '../wallet/wallet.service.js';

const {
  reconciliationResults: results,
  reconciliationHolds: holds,
  reconciliationRecoveries: recoveries,
  approvalRequests: requests,
  profiles,
} = schema;
type ResultRow = typeof results.$inferSelect;
type HoldRow = typeof holds.$inferSelect;

export function reconciliationResultOf(row: ResultRow): ReconciliationResult {
  return {
    id: String(row.id),
    scope: row.scope,
    targetKey: row.targetKey,
    marketId: row.marketId,
    accountId: row.accountId === null ? null : String(row.accountId),
    userId: row.userId,
    source: row.source,
    passed: row.passed,
    checkedAt: row.checkedAt.toISOString(),
    ledgerCursor: String(row.ledgerCursor),
    findings: row.findings,
    facts: row.facts,
  };
}

function holdOf(row: HoldRow): ReconciliationHold {
  return {
    id: row.id,
    scope: row.scope,
    targetKey: row.targetKey,
    marketId: row.marketId,
    userId: row.userId,
    failureResultId: row.failureResultId === null ? null : String(row.failureResultId),
    pauseId: row.pauseId,
    startedAt: row.startedAt.toISOString(),
    recoveredAt: row.recoveredAt?.toISOString() ?? null,
  };
}

/**
 * A recovery's 만료 notices (#134, ADR-0158; 52-4·52-5): one `orders_expired` per member whose
 * orders the recovery of a closed held market ended (`expireLockedOrders`), at the instant it
 * ended them — 시장 취소 for a CANCELLED market, 거래 마감 for any status past the close. None for
 * an account hold (it touches no order) or a recovery that ended nothing, keyed by the hold.
 */
function recoveryNotices(
  holdId: string,
  { expired, market }: { expired: ExpiredOrders; market: RecoveredMarket | null },
): NotificationInput[] {
  const at = expired.expired[0]?.endedAt;
  if (market === null || at == null) return [];
  return orderEndNotificationInputs(expired.expired, {
    kind: 'expired',
    cause: market.status === 'cancelled' ? 'cancelled' : 'closed',
    market: { id: market.id, title: market.title },
    eventKey: reconciliationHoldEventKey(holdId),
    occurredAt: at,
  });
}

function refusal(code: string): AppError {
  return fieldError('reconciliation', 'Reconciliation recovery is not available', code);
}

/** A recovery commits with its fresh check, its approval and its audit row. */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalService,
    private readonly publisher: MarketPublisher,
  ) {}

  async listResults(query: ReconciliationResultsQuery): Promise<Page<ReconciliationResult>> {
    const cursor = decodeKeyset(query.cursor, 'int');
    const rows = await this.db
      .select()
      .from(results)
      .where(
        and(
          query.targetKey === undefined ? undefined : eq(results.targetKey, query.targetKey),
          query.passed === undefined ? undefined : eq(results.passed, query.passed === 'true'),
          cursor ? keysetPredicate(results.checkedAt, results.id, cursor, 'bigint') : undefined,
        ),
      )
      .orderBy(desc(results.checkedAt), desc(results.id))
      .limit(query.limit + 1);
    const kept = rows.slice(0, query.limit);
    const last = kept.at(-1);
    return {
      items: kept.map(reconciliationResultOf),
      nextCursor:
        rows.length > query.limit && last
          ? encodeKeyset({ createdAt: last.checkedAt, id: String(last.id) })
          : null,
    };
  }

  async listHolds(query: ReconciliationHoldsQuery): Promise<Page<ReconciliationHoldDetail>> {
    const cursor = decodeKeyset(query.cursor, 'uuid');
    const rows = await this.db
      .select()
      .from(holds)
      .where(
        and(
          query.state === 'active' ? isNull(holds.recoveredAt) : undefined,
          query.marketId === undefined ? undefined : eq(holds.marketId, query.marketId),
          query.userId === undefined ? undefined : eq(holds.userId, query.userId),
          cursor ? keysetPredicate(holds.startedAt, holds.id, cursor, 'uuid') : undefined,
        ),
      )
      .orderBy(desc(holds.startedAt), desc(holds.id))
      .limit(query.limit + 1);
    const kept = rows.slice(0, query.limit);
    const last = kept.at(-1);
    return {
      items: await Promise.all(kept.map((row) => this.detail(this.db, row))),
      nextCursor:
        rows.length > query.limit && last
          ? encodeKeyset({ createdAt: last.startedAt, id: last.id })
          : null,
    };
  }

  async getHold(holdId: string): Promise<ReconciliationHoldDetail> {
    const [hold] = await this.db.select().from(holds).where(eq(holds.id, holdId)).limit(1);
    if (!hold) throw new AppError('NOT_FOUND', { message: 'Reconciliation hold not found' });
    return this.detail(this.db, hold);
  }

  /**
   * A manual run (`reconciliation_run`). A market run that fails on an OPEN market pauses it as the
   * system (ADR-0119); its watchers and holders are told `market_paused`, reason `ledger_failure`
   * (#54 B′, ADR-0159; 54-5), last in the transaction and inside a savepoint that a failed notice
   * rolls back alone — the pause stands and the fixed line is logged (54-6). After COMMIT
   * `market:status`, then `user:notification` to each member told. The response names nobody told
   * and counts nobody (ADR-0064).
   */
  async run(adminId: string, target: ReconciliationTarget): Promise<ReconciliationRun> {
    const { checked: done, delivered } = await this.mapped(() =>
      this.db.transaction(async (tx) => {
        const marketId = await this.targetMarketId(tx, target);
        if (marketId !== null) await this.lockMarketIdentity(tx, marketId);
        await this.assertAdmin(tx, adminId);
        const options = { source: 'manual' as const, actorId: adminId };
        const checked =
          target.scope === 'market'
            ? await runMarketReconciliation(tx, target.marketId, options)
            : target.scope === 'account'
              ? await runAccountReconciliation(
                  tx,
                  'userId' in target
                    ? { userId: target.userId }
                    : { accountId: Number(target.accountId) },
                  options,
                )
              : await runSupplyReconciliation(tx, options);
        await tx.insert(schema.adminActions).values({
          adminId,
          type: 'reconciliation_run',
          targetType: checked.result.scope,
          targetId: checked.result.targetKey,
          payload: { resultId: String(checked.result.id), passed: checked.result.passed },
          createdAt: checked.result.checkedAt,
        });
        // #54 B′ (54-5·54-6): an automatic pause's notices, the transaction's last statements.
        const delivered = await deliverReconciliationNotices(tx, checked.systemPause);
        return { checked, delivered };
      }),
    );
    // The fixed line alone: no error message, id or count (54-6, ADR-0064).
    if (delivered.failed) this.logger.warn(RECONCILIATION_NOTICES_FAILED_LOG);
    const paused = done.systemPause;
    await Promise.all([
      done.statusEvent === null
        ? undefined
        : this.publisher.publishMarket(done.statusEvent.marketId, done.statusEvent),
      ...(paused === null
        ? []
        : delivered.notified.map((id) =>
            this.publisher.publishUser(id, notificationEvent(paused.at)),
          )),
    ]);
    return {
      result: reconciliationResultOf(done.result),
      hold: done.hold === null ? null : holdOf(done.hold),
    };
  }

  /**
   * One admin's recheck and recovery, at once. A check that fails now rolls everything back
   * (`not_passed`); a hold that ended or failed anew since the screen read it is `stale`, a second
   * send of the same click included.
   */
  async recover(
    adminId: string,
    holdId: string,
    failureResultId: string | null,
    reason: string,
  ): Promise<ReconciliationHoldDetail> {
    const done = await this.mapped(() =>
      this.db.transaction(async (tx) => {
        const hold = await this.lockHold(tx, holdId, adminId);
        await this.assertRecoverable(tx, hold, failureResultId);
        const approval = await this.approvals.requestAndApprove(
          {
            kind: RECONCILIATION_RECOVERY_APPROVAL_KIND,
            targetType: 'reconciliation_hold',
            targetId: holdId,
            requestedBy: adminId,
            reason,
            payload: { holdId, failureResultId },
          },
          tx,
        );
        const recovered = await recoverReconciliationHold(tx, {
          holdId,
          failureResultId: hold.failureResultId,
          approvalId: approval.id,
          approverId: adminId,
        });
        if (recovered.hold === null || recovered.hold.recoveredAt === null)
          throw new AppError('INTERNAL', { message: 'Recovery did not return its hold' });
        await tx.insert(schema.adminActions).values({
          adminId,
          type: 'reconciliation_recovery',
          targetType: 'reconciliation_hold',
          targetId: holdId,
          payload: {
            approvalId: approval.id,
            holdId,
            failureResultId,
            reason: approval.requestReason,
          },
          createdAt: recovered.hold.recoveredAt,
        });
        const detail = await this.detail(tx, recovered.hold);
        // #134 (ADR-0158, 52-4·52-5): the 만료 notices of the closed held market's orders the
        // recovery ended, last in the transaction (ADR-0157 결정 4). An account hold ends none.
        const notices = recoveryNotices(recovered.hold.id, recovered);
        const notified = notifiedUserIds(await createNotifications(tx, notices));
        return { detail, recovered, marketId: recovered.hold.marketId, notified };
      }),
    );
    const { recovered } = done;
    const ended = recovered.expired.expired[0]?.endedAt ?? recovered.result.checkedAt;
    await Promise.all([
      recovered.expired.expired.length > 0 && done.marketId !== null
        ? this.publisher.publishBook([done.marketId], recovered.result.checkedAt)
        : undefined,
      ...done.notified.map((id) => this.publisher.publishUser(id, notificationEvent(ended))),
    ]);
    return done.detail;
  }

  /** Market identity → admin roles → account audit keys/assets → hold, never assets → roles. */
  private async lockHold(tx: Tx, holdId: string, adminId: string): Promise<HoldRow> {
    const [known] = await tx
      .select({ marketId: holds.marketId })
      .from(holds)
      .where(eq(holds.id, holdId))
      .limit(1);
    if (!known) throw new AppError('NOT_FOUND', { message: 'Reconciliation hold not found' });
    if (known.marketId !== null) await this.lockMarketIdentity(tx, known.marketId);
    await this.assertAdmin(tx, adminId);
    const hold = await lockReconciliationHold(tx, holdId);
    if (!hold) throw new AppError('NOT_FOUND', { message: 'Reconciliation hold not found' });
    return hold;
  }

  private async lockMarketIdentity(tx: Tx, marketId: string): Promise<void> {
    await lockMarket(tx, marketId);
    await lockedMarketRow(tx, marketId);
  }

  private async assertAdmin(tx: Tx, adminId: string): Promise<void> {
    await lockAdminRoles(tx, 'shared');
    const [profile] = await tx
      .select({ role: profiles.role })
      .from(profiles)
      .where(eq(profiles.userId, adminId))
      .limit(1);
    if (profile?.role !== 'admin') throw new AppError('FORBIDDEN', { message: 'Admin only' });
  }

  /** Read immutable identity only; market-scoped ledger accounts need the market lock first. */
  private async targetMarketId(tx: Tx, target: ReconciliationTarget): Promise<string | null> {
    if (target.scope === 'supply') return null;
    const rows =
      target.scope === 'market'
        ? await tx
            .select({ id: schema.markets.id })
            .from(schema.markets)
            .where(eq(schema.markets.id, target.marketId))
            .limit(1)
        : 'userId' in target
          ? await tx
              .select({ id: schema.user.id })
              .from(schema.user)
              .where(
                and(
                  eq(schema.user.id, target.userId),
                  isHumanAccountTypeSql(schema.user.accountType),
                ),
              )
              .limit(1)
          : await tx
              .select({ id: schema.ledgerAccounts.id, marketId: schema.ledgerAccounts.marketId })
              .from(schema.ledgerAccounts)
              .where(eq(schema.ledgerAccounts.id, Number(target.accountId)))
              .limit(1);
    if (rows.length === 0)
      throw new AppError('NOT_FOUND', { message: 'Reconciliation target not found' });
    if (target.scope === 'market') return target.marketId;
    const account = rows[0];
    return account && 'marketId' in account ? account.marketId : null;
  }

  private async assertRecoverable(
    tx: Tx,
    hold: HoldRow,
    failureResultId: string | null,
  ): Promise<void> {
    if (hold.recoveredAt !== null || holdOf(hold).failureResultId !== failureResultId)
      throw refusal('stale');
    if (hold.marketId !== null) {
      const [market] = await tx
        .select({ status: schema.markets.status })
        .from(schema.markets)
        .where(eq(schema.markets.id, hold.marketId));
      if (market?.status === 'paused') throw refusal('paused');
    }
  }

  /** How the hold ended: here, or with a paused market's resume or early close. */
  private async recovery(
    executor: Executor,
    hold: HoldRow,
  ): Promise<ReconciliationRecovery | null> {
    if (hold.recoveredAt === null) return null;
    const [row] = await executor
      .select({
        recovery: recoveries,
        reason: requests.decisionReason,
        nickname: profiles.nickname,
      })
      .from(recoveries)
      .innerJoin(requests, eq(requests.id, recoveries.approvalId))
      .leftJoin(profiles, eq(profiles.userId, recoveries.recoveredBy))
      .where(eq(recoveries.holdId, hold.id));
    if (!row) return null;
    return {
      resultId: String(row.recovery.resultId),
      recoveredBy: { id: row.recovery.recoveredBy, nickname: row.nickname },
      reason: row.reason ?? '',
      recoveredAt: row.recovery.recoveredAt.toISOString(),
    };
  }

  private async detail(executor: Executor, hold: HoldRow): Promise<ReconciliationHoldDetail> {
    const [latest] = await executor
      .select()
      .from(results)
      .where(eq(results.targetKey, hold.targetKey))
      .orderBy(desc(results.id))
      .limit(1);
    const [market] =
      hold.marketId === null
        ? []
        : await executor
            .select({
              id: schema.markets.id,
              title: schema.markets.title,
              status: schema.markets.status,
            })
            .from(schema.markets)
            .where(eq(schema.markets.id, hold.marketId));
    const [user] =
      hold.userId === null
        ? []
        : await executor
            .select({ id: profiles.userId, nickname: profiles.nickname })
            .from(profiles)
            .where(eq(profiles.userId, hold.userId));
    return {
      hold: holdOf(hold),
      latestResult: latest ? reconciliationResultOf(latest) : null,
      market: market ?? null,
      user: user ?? (hold.userId === null ? null : { id: hold.userId, nickname: null }),
      recovery: await this.recovery(executor, hold),
    };
  }

  private async mapped<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof ReconciliationError)) throw error;
      if (error.code === 'not_found')
        throw new AppError('NOT_FOUND', { message: 'Reconciliation target not found' });
      throw refusal(error.code);
    }
  }
}
