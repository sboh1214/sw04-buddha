import { Inject, Injectable } from '@nestjs/common';
import {
  clockTimestamp,
  ContractError,
  LedgerEntryError,
  MarketMakerControlError,
  schema,
  stopAllMarketMakerOrders,
  TransactionBusyError,
  withTransactionRetry,
  type Db,
} from '@buddha/db';
import {
  MARKET_MAKER_HALT_AT_BP_SETTING,
  type ResumeAllMarketMakersResult,
  type StopAllMarketMakersResult,
} from '@buddha/shared';
import { AppError } from '../common/errors/app-error.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';
import { marketMakerControlRefusal } from './market-maker-control.service.js';

@Injectable()
export class MarketMakerStopAllService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: ReleaseSettingsService,
    private readonly jobs: MarketJobs,
    private readonly publisher: MarketPublisher,
  ) {}

  async stopAll(adminId: string, reason: string): Promise<StopAllMarketMakersResult> {
    const result = await withTransactionRetry(this.db, (tx) =>
      // Trial approval also locks the market before locking the risk stage rows.
      stopAllMarketMakerOrders(tx, adminId, reason, () =>
        this.settings.stopMarketMakerSupply(tx, adminId, reason),
      ),
    ).catch((error: unknown) => {
      if (error instanceof TransactionBusyError) throw new AppError('TRANSACTION_BUSY');
      if (
        (error instanceof LedgerEntryError || error instanceof ContractError) &&
        error.code === 'refused'
      )
        throw new AppError('MARKET_MAKER_CONTROL_NOT_ALLOWED', { details: { reason: 'assets' } });
      if (error instanceof MarketMakerControlError) throw marketMakerControlRefusal(error);
      throw error;
    });
    const {
      changedMarketIds,
      performedAt,
      refreshes,
      stoppedMarkets,
      cancelledOrders,
      heldMarkets,
    } = result;
    await Promise.all([
      changedMarketIds.length
        ? this.publisher.publishBook(changedMarketIds, performedAt)
        : undefined,
      ...refreshes.map(({ marketId, generation }) =>
        this.jobs.refreshMarketMaker(marketId, generation),
      ),
    ]);
    return { stoppedMarkets, cancelledOrders, heldMarkets };
  }

  /**
   * One admin ends the stop: the halt ratio is put back with its change record and a
   * `market_maker_resume_all` one, and each bot quotes again at its next cycle, by the states and
   * limits of its own market.
   */
  async resumeAll(
    adminId: string,
    reason: string,
    expectedUpdatedAt: string | null,
  ): Promise<ResumeAllMarketMakersResult> {
    const { key } = MARKET_MAKER_HALT_AT_BP_SETTING;
    const result = await withTransactionRetry(this.db, async (tx) => {
      const resumed = await this.settings.resumeMarketMakerSupply(
        tx,
        adminId,
        reason,
        expectedUpdatedAt,
      );
      await tx.insert(schema.adminActions).values({
        adminId,
        type: 'market_maker_resume_all',
        targetType: 'release_setting',
        targetId: key,
        payload: { reason, haltAtBp: resumed.haltAtBp, status: resumed.status },
        createdAt: await clockTimestamp(tx),
      });
      return resumed;
    }).catch((error: unknown) => {
      if (error instanceof TransactionBusyError) throw new AppError('TRANSACTION_BUSY');
      throw error;
    });
    await this.settings.refreshMakers([key]);
    return result;
  }
}
