import { Inject, Injectable } from '@nestjs/common';
import {
  MarketNewsError,
  addMarketNews,
  deleteMarketNews,
  editMarketNews,
  readAdminMarketNews,
  readMarketNews,
  type Db,
  type MarketNewsWriteResult,
} from '@buddha/db';
import {
  MARKET_NEWS_REFUSALS,
  type AdminMarketNewsItem,
  type MarketNewsInput,
  type MarketNewsItem,
} from '@buddha/shared';
import { AppError } from '../common/errors/app-error.js';
import { DB } from '../infra/db/db.provider.js';
import { fieldError } from './market-item-rules.js';
import { MarketService } from './market.service.js';

/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-1…82-10): the API's one caller of packages/db's news
 * reads and writes (`readMarketNews`, `readAdminMarketNews`, `addMarketNews`, `editMarketNews`,
 * `deleteMarketNews`), which hold every rule of the table — the market lock, 82-7's window on the
 * database clock, the item lock, the publish time against that clock, and the `admin_actions`
 * record in the same transaction (82-6). This service opens the transactions and turns the
 * writers' typed refusals into the API's errors. It names no table: the AC 6 scan
 * (market-news.controller.test.ts) holds the table to packages/db's module, those five functions
 * to this file (no other app file, nor another module inside packages/db, imports them), and this
 * service to its two controllers and the module (no other service injects it).
 *
 * Nothing here touches the market row, its events, fills, ticks, judgements, notifications, the
 * realtime gateway, the conflict checks or the link review (82-4, 82-9; ADR-0061 #60-19 — news is
 * never the official source).
 */
@Injectable()
export class MarketNewsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly markets: MarketService,
  ) {}

  /**
   * `GET /markets/:id/news`: every item of a public market, newest publish time first (82-4), in
   * every public status — ended, cancelled and VOID-result markets too (82-7 '표시는 늘 한다'). One
   * REPEATABLE READ, READ ONLY snapshot holds the market's public check and the list together, so
   * a market reverted to draft (#78) between the two never answers its items. NOT_FOUND for a
   * draft, an in-review or an unknown market, as every public sub-resource answers. Unpaged
   * (ADR-0184 I-1): the items are entered by hand, one market's.
   */
  async listPublic(marketId: string): Promise<MarketNewsItem[]> {
    return this.db.transaction(
      async (tx) => {
        await this.markets.requirePublicAt(marketId, tx);
        return readMarketNews(tx, marketId);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * `GET /admin/markets/:id/news`: the market's items in any status of the market, with who added
   * each and when, and its last edit. NOT_FOUND for an unknown market.
   */
  async listAdmin(marketId: string): Promise<AdminMarketNewsItem[]> {
    try {
      return await readAdminMarketNews(this.db, marketId);
    } catch (error) {
      throw refusalOf(error);
    }
  }

  /** Adds an item (82-2, 82-3, 82-5): answers the market's items as they now stand. */
  async create(
    adminId: string,
    marketId: string,
    fields: MarketNewsInput,
  ): Promise<AdminMarketNewsItem[]> {
    return this.write((tx) => addMarketNews(tx, { marketId, adminId, fields }));
  }

  /**
   * Edits an item: the sent fields that differ from the stored ones (an edit that changes nothing
   * writes nothing and still answers the list).
   */
  async update(
    adminId: string,
    marketId: string,
    newsId: string,
    fields: Partial<MarketNewsInput>,
  ): Promise<AdminMarketNewsItem[]> {
    return this.write((tx) => editMarketNews(tx, { marketId, newsId, adminId, fields }));
  }

  /** Deletes an item (82-6: gone from the detail at once; its record keeps its values). */
  async remove(adminId: string, marketId: string, newsId: string): Promise<AdminMarketNewsItem[]> {
    return this.write((tx) => deleteMarketNews(tx, { marketId, newsId, adminId }));
  }

  /** One write in its own transaction: a refusal rolls it back and answers as `refusalOf`. */
  private async write(
    work: (tx: Parameters<Parameters<Db['transaction']>[0]>[0]) => Promise<MarketNewsWriteResult>,
  ): Promise<AdminMarketNewsItem[]> {
    try {
      return (await this.db.transaction(work)).items;
    } catch (error) {
      throw refusalOf(error);
    }
  }
}

/**
 * A news writer's refusal as the API answers it, in the order the writers check (ADR-0184 결정 4;
 * the body's shape, the title's words and the expected account are refused before any of these):
 * the plain NOT_FOUND of every admin market route for an unknown market; VALIDATION_ERROR naming
 * `status` ('not editable' — not scheduled, open or paused) or `closeAt` ('closed' — its close has
 * come by the database clock, 82-7); NOT_FOUND naming `newsId` for an item that is not this
 * market's (unknown, another market's or deleted); VALIDATION_ERROR naming `publishedAt` ('after
 * now', 82-5). Anything else is not a refusal and goes on as it was thrown.
 */
function refusalOf(error: unknown): unknown {
  if (!(error instanceof MarketNewsError)) return error;
  switch (error.code) {
    case 'market':
      return new AppError('NOT_FOUND', { message: 'Market not found' });
    case 'status':
      return fieldError(
        'status',
        `Market is ${error.status ?? 'unknown'}`,
        MARKET_NEWS_REFUSALS.status.notEditable,
      );
    case 'closeAt':
      return fieldError('closeAt', 'Market is closed', MARKET_NEWS_REFUSALS.closeAt.closed);
    case 'newsId':
      return new AppError('NOT_FOUND', {
        message: 'News item not found',
        details: [{ path: ['newsId'], message: MARKET_NEWS_REFUSALS.newsId.notFound }],
      });
    case 'publishedAt':
      return fieldError(
        'publishedAt',
        'The publish time is later than now',
        MARKET_NEWS_REFUSALS.publishedAt.afterNow,
      );
  }
}
