import { Inject, Injectable } from '@nestjs/common';
import {
  applyFillClassification,
  assertFillClassificationAdmin,
  lockClassifiableFill,
  lockFillClassificationDecision,
  FillClassificationError,
  FILL_CLASSIFICATION_KIND,
  schema,
  TransactionBusyError,
  withTransactionRetry,
  type Db,
} from '@buddha/db';
import {
  decodeTupleCursor,
  encodeTupleCursor,
  type AdminClassifiableFill,
  type ClassifyFillBody,
  type CursorQuery,
  type FillClassification,
} from '@buddha/shared';
import { and, desc, eq, lt, type SQL } from 'drizzle-orm';
import { ApprovalService } from '../approvals/approval.service.js';
import { AppError } from '../common/errors/app-error.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import type { Page } from '../wallet/wallet.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Db, 'select'>;
const {
  approvalRequests: requests,
  fillClassifications: classifications,
  profiles,
  fills,
  markets,
} = schema;

/** One admin's classification of a fill, applied at once with its approval and its audit row. */
@Injectable()
export class FillClassificationService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly approvals: ApprovalService,
    private readonly publisher: MarketPublisher,
  ) {}

  /** Classifications of one fill, or of every fill, latest first. */
  async list(query: CursorQuery, fillId?: string): Promise<Page<FillClassification>> {
    const cursor = decodeTupleCursor(query.cursor, ['int'], 'uuid');
    const rows = await this.read(
      this.db,
      and(
        fillId === undefined ? undefined : eq(classifications.fillId, Number(fillId)),
        cursor ? lt(classifications.revision, BigInt(cursor.values[0]!)) : undefined,
      ),
      query.limit + 1,
    );
    const items = rows.slice(0, query.limit);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > query.limit && last
          ? encodeTupleCursor([last.revision], last.approvalId)
          : null,
    };
  }
  fill(fillId: string): Promise<AdminClassifiableFill> {
    return this.db.transaction((tx) => this.readFill(tx, fillId), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    });
  }
  /** The revision the screen showed must still be the fill's: a second send of a click is stale. */
  async classify(
    adminId: string,
    fillId: string,
    body: ClassifyFillBody,
  ): Promise<AdminClassifiableFill> {
    const { stats, fill } = await this.mapped(() =>
      withTransactionRetry(this.db, async (tx) => {
        const { marketId } = await lockClassifiableFill(tx, Number(fillId));
        await this.current(tx, adminId);
        const { action, baseRevision, reason } = body;
        const payload = { fillId, marketId, action, baseRevision };
        await lockFillClassificationDecision(tx, payload);
        const approval = await this.approvals.requestAndApprove(
          {
            kind: FILL_CLASSIFICATION_KIND,
            targetType: 'fill',
            targetId: fillId,
            requestedBy: adminId,
            reason,
            payload,
          },
          tx,
        );
        const { execution, stats } = await applyFillClassification(tx, approval.id);
        await tx.insert(schema.adminActions).values({
          adminId,
          type: 'fill_classification',
          targetType: 'fill',
          targetId: fillId,
          payload: { approvalId: approval.id, action, reason: approval.requestReason },
          createdAt: execution.performedAt,
        });
        return { stats, fill: await this.readFill(tx, fillId) };
      }),
    );
    if (stats)
      await this.publisher.publishMarket(stats.marketId, { type: 'market:stats', ...stats });
    return fill;
  }
  private async current(tx: Tx, adminId: string) {
    try {
      await assertFillClassificationAdmin(tx, adminId);
    } catch (error) {
      if (error instanceof FillClassificationError) throw new AppError('FORBIDDEN');
      throw error;
    }
  }
  private async read(
    reader: Reader,
    where: SQL | undefined,
    limit: number,
  ): Promise<FillClassification[]> {
    const rows = await reader
      .select({
        execution: classifications,
        reason: requests.requestReason,
        nickname: profiles.nickname,
      })
      .from(classifications)
      .innerJoin(requests, eq(requests.id, classifications.approvalId))
      .leftJoin(profiles, eq(profiles.userId, classifications.performedBy))
      .where(where)
      .orderBy(desc(classifications.revision))
      .limit(limit);
    return rows.map(({ execution, reason, nickname }) => ({
      revision: execution.revision.toString(),
      approvalId: execution.approvalId,
      fillId: String(execution.fillId),
      marketId: execution.marketId,
      action: execution.action,
      performedBy: { id: execution.performedBy, nickname },
      reason,
      performedAt: execution.performedAt.toISOString(),
    }));
  }
  private async readFill(reader: Reader, fillId: string): Promise<AdminClassifiableFill> {
    const [row] = await reader
      .select({ fill: fills, title: markets.title })
      .from(fills)
      .innerJoin(markets, eq(markets.id, fills.marketId))
      .where(eq(fills.id, Number(fillId)));
    if (!row) throw new AppError('NOT_FOUND');
    const [classification = null] = await this.read(
      reader,
      eq(classifications.fillId, Number(fillId)),
      1,
    );
    const f = row.fill;
    return {
      id: String(f.id),
      marketId: f.marketId,
      marketTitle: row.title,
      outcome: f.outcome,
      priceCoin: f.priceCoin,
      qty: f.qty,
      amountCoin: f.amountCoin.toString(),
      createdAt: f.createdAt.toISOString(),
      classificationRevision: classification?.revision ?? '0',
      excluded: classification?.action === 'mark',
      classification,
    };
  }
  private async mapped<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof FillClassificationError)
        throw new AppError(
          error.code === 'not_found' ? 'NOT_FOUND' : 'FILL_CLASSIFICATION_NOT_ALLOWED',
          { details: { reason: error.code } },
        );
      if (error instanceof TransactionBusyError) throw new AppError('TRANSACTION_BUSY');
      throw error;
    }
  }
}
