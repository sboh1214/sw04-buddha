import { Inject, Injectable } from '@nestjs/common';
import {
  applyMarketMakerControl,
  approveMarketMakerTrial,
  assertMarketMakerControlAdmin,
  expandMarketMakerTrial,
  lockMarket,
  lockMarketMakerControl,
  MarketMakerControlError,
  prepareMarketMakerControlRequest,
  schema,
  TransactionBusyError,
  withTransactionRetry,
  type Db,
  type MarketMakerControlRow,
} from '@buddha/db';
import {
  decodeKeyset,
  encodeKeyset,
  MARKET_MAKER_OPERATION_KIND,
  type AdminMarketMaker,
  type ApproveMarketMakerTrialBody,
  type CursorQuery,
  type ExpandMarketMakerTrialBody,
  type IncreaseMarketMakerBudgetBody,
  type MarketMakerControlExecution,
  type MarketMakerControlWrite,
  type ApplyMarketMakerSettingsBody,
  type SwitchMarketMakerBody,
} from '@buddha/shared';
import { and, desc, eq } from 'drizzle-orm';
import { ApprovalService } from '../approvals/approval.service.js';
import { AppError } from '../common/errors/app-error.js';
import { keysetPredicate } from '../common/keyset.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import type { Page } from '../wallet/wallet.service.js';
import { AdminMarketMakerService } from './market-maker.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
const { marketMakerControls: controls } = schema;
function executionDto(row: MarketMakerControlRow): MarketMakerControlExecution {
  return {
    approvalId: row.approvalId,
    marketId: row.marketId,
    action: row.action,
    beforeVersion: row.beforeVersion,
    afterVersion: row.afterVersion,
    beforeControlGeneration: String(row.beforeControlGeneration),
    afterControlGeneration: String(row.afterControlGeneration),
    beforeDesiredEnabled: row.beforeDesiredEnabled,
    afterDesiredEnabled: row.afterDesiredEnabled,
    additionalCoin: row.additionalCoin?.toString() ?? null,
    ledgerEntryId: row.ledgerEntryId === null ? null : String(row.ledgerEntryId),
    performedAt: row.performedAt.toISOString(),
  };
}

/** The answer to a refused bot control: `settings` names the bot settings to decide or correct. */
export function marketMakerControlRefusal(error: MarketMakerControlError): AppError {
  if (error.code === 'forbidden') return new AppError('FORBIDDEN');
  return new AppError('MARKET_MAKER_CONTROL_NOT_ALLOWED', {
    details: { reason: error.code, ...(error.keys.length > 0 ? { keys: error.keys } : {}) },
  });
}

@Injectable()
export class MarketMakerControlService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalService,
    private readonly maker: AdminMarketMakerService,
    private readonly jobs: MarketJobs,
    private readonly publisher: MarketPublisher,
  ) {}

  async history(marketId: string, query: CursorQuery): Promise<Page<MarketMakerControlExecution>> {
    const cursor = decodeKeyset(query.cursor, 'uuid');
    const rows = await this.db
      .select()
      .from(controls)
      .where(
        and(
          eq(controls.marketId, marketId),
          cursor
            ? keysetPredicate(controls.performedAt, controls.approvalId, cursor, 'uuid')
            : undefined,
        ),
      )
      .orderBy(desc(controls.performedAt), desc(controls.approvalId))
      .limit(query.limit + 1);
    const selected = rows.slice(0, query.limit);
    const last = selected.at(-1);
    return {
      items: selected.map(executionDto),
      nextCursor:
        rows.length > query.limit && last
          ? encodeKeyset({ id: last.approvalId, createdAt: last.performedAt })
          : null,
    };
  }
  trial(
    adminId: string,
    marketId: string,
    body: ApproveMarketMakerTrialBody,
  ): Promise<AdminMarketMaker> {
    return this.trialTransition(adminId, marketId, (tx) =>
      approveMarketMakerTrial(tx, {
        adminId,
        marketId,
        baseVersion: body.baseVersion,
        baseControlGeneration: body.baseControlGeneration,
        incidentKey: body.incidentKey,
        reason: body.reason,
      }),
    );
  }
  expandTrial(
    adminId: string,
    marketId: string,
    body: ExpandMarketMakerTrialBody,
  ): Promise<AdminMarketMaker> {
    return this.trialTransition(adminId, marketId, (tx) =>
      expandMarketMakerTrial(tx, {
        adminId,
        marketId,
        baseVersion: body.baseVersion,
        baseControlGeneration: body.baseControlGeneration,
        reason: body.reason,
      }),
    );
  }
  private async trialTransition(
    adminId: string,
    marketId: string,
    transition: (tx: Tx) => ReturnType<typeof approveMarketMakerTrial>,
  ): Promise<AdminMarketMaker> {
    const { result, snapshot } = await this.mapped(() =>
      withTransactionRetry(this.db, async (tx) => {
        await lockMarket(tx, marketId);
        await assertMarketMakerControlAdmin(tx, adminId);
        const result = await transition(tx);
        return { result, snapshot: await this.maker.readIn(tx, marketId) };
      }),
    );
    await Promise.all([
      result.bookChanged ? this.publisher.publishBook([marketId], result.performedAt) : undefined,
      this.jobs.refreshMarketMaker(marketId, result.generation),
    ]);
    return snapshot;
  }
  /**
   * #130, #422, #426. A stop, a resume, a settings change or a budget increase is one action: its
   * request, its approval and its work commit together, so none ever waits. The market, the admin
   * role, the settings and the assets are locked before the approval row.
   */
  async apply(
    adminId: string,
    marketId: string,
    body: SwitchMarketMakerBody | ApplyMarketMakerSettingsBody | IncreaseMarketMakerBudgetBody,
  ): Promise<MarketMakerControlWrite> {
    const { result, marketMaker } = await this.mapped(() =>
      withTransactionRetry(this.db, async (tx) => {
        await lockMarket(tx, marketId);
        await assertMarketMakerControlAdmin(tx, adminId);
        const payload = await prepareMarketMakerControlRequest(tx, marketId, adminId, body);
        await lockMarketMakerControl(tx, marketId, payload);
        const approval = await this.approvals.requestAndApprove(
          {
            kind: MARKET_MAKER_OPERATION_KIND,
            targetType: 'market',
            targetId: marketId,
            requestedBy: adminId,
            reason: body.reason,
            payload,
          },
          tx,
        );
        const result = await applyMarketMakerControl(tx, { approvalId: approval.id });
        await tx.insert(schema.adminActions).values({
          adminId,
          type: 'market_maker_control',
          targetType: 'market',
          targetId: marketId,
          payload: {
            approvalId: approval.id,
            action: payload.change.action,
            reason: approval.requestReason,
          },
          createdAt: approval.decidedAt!,
        });
        return { result, marketMaker: await this.maker.readIn(tx, marketId) };
      }),
    );
    // The durable runtime generation repairs a missed enqueue; rollback never emits anything.
    await Promise.all([
      result.bookChanged
        ? this.publisher.publishBook([marketId], result.execution.performedAt)
        : undefined,
      result.refreshRequested
        ? this.jobs.refreshMarketMaker(marketId, result.generation)
        : undefined,
    ]);
    return { execution: executionDto(result.execution), marketMaker };
  }
  private async mapped<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof MarketMakerControlError) throw marketMakerControlRefusal(error);
      if (error instanceof TransactionBusyError) throw new AppError('TRANSACTION_BUSY');
      throw error;
    }
  }
}
