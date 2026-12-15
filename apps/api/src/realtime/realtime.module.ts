import { Module } from '@nestjs/common';
import { AuthInstanceModule } from '../auth/auth.module.js';
import { DbModule } from '../infra/db/db.module.js';
import { RedisModule } from '../infra/redis/redis.module.js';
import { OrderBookService } from '../trades/order-book.service.js';
import { MarketPublisher } from './market-publisher.js';
import { MarketGateway } from './market.gateway.js';
import { RealtimeLatencyService } from './realtime-latency.service.js';

/** PLAN 8: the M3 publish path plus the M4 gateway that forwards it to the `/ws` rooms. */
@Module({
  // AuthInstanceModule, not AuthModule, is the minimal export of AUTH: the gateway resolves the
  // handshake session itself because SessionGuard and @CurrentUser are HTTP-only.
  // Register the stateless public reader directly. TradesModule already imports this module.
  imports: [RedisModule, AuthInstanceModule, DbModule],
  providers: [MarketPublisher, MarketGateway, OrderBookService, RealtimeLatencyService],
  exports: [MarketPublisher, RealtimeLatencyService],
})
export class RealtimeModule {}
