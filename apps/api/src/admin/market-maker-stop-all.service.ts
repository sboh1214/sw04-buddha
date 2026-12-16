import { Inject, Injectable } from '@nestjs/common';
import {
  ContractError,
  LedgerEntryError,
  MarketMakerControlError,
  stopAllMarketMakerOrders,
  TransactionBusyError,
  withTransactionRetry,
  type Db,
} from '@buddha/db';
import type { StopAllMarketMakersResult } from '@buddha/shared';
import { AppError } from '../common/errors/app-error.js';
import { DB } from '../infra/db/db.provider.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { MarketPublisher } from '../realtime/market-publisher.js';
import { ReleaseSettingsService } from '../release-settings/release-settings.service.js';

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
      if (error instanceof MarketMakerControlError) {
        if (error.code === 'approval') throw new AppError('FORBIDDEN');
        throw new AppError('MARKET_MAKER_CONTROL_NOT_ALLOWED', { details: { reason: error.code } });
      }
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
}
