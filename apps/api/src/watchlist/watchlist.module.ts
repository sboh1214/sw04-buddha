import { MarketRankingCursors } from '../markets/market-ranking-cursor.js';
import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { ReleaseSettingsModule } from '../release-settings/release-settings.module.js';
import { MeWatchlistController } from './watchlist.controller.js';
import { WatchlistService } from './watchlist.service.js';

/**
 * The caller's 관심 시장 (#89, ADR-0064): GET /me/watchlist and its /states batch (#454), GET and PUT
 * /me/watchlist/:marketId`, and `PUT /me/watchlist/:marketId/price-alert` (#146, ADR-0183). A
 * module of its own beside `TradesModule` rather than inside `MeModule` or `MarketsModule`: it
 * owns two tables nothing else writes (the order intake only reads the watch's 가격 변동 알림
 * switch, @buddha/db price-notifications.ts), and it borrows only the market row mappers and the category resolution
 * (markets/market.service.ts), which are plain functions — no provider of the markets module is
 * needed. ReleaseSettingsModule gives the registry token the price-alert rule is read with
 * (@buddha/db `readPriceAlertRule`, as the order intake reads it).
 */
@Module({
  imports: [DbModule, AuthModule, ReleaseSettingsModule],
  controllers: [MeWatchlistController],
  providers: [MarketRankingCursors, WatchlistService],
})
export class WatchlistModule {}
