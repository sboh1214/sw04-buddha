import { MARKET_NEWS_TITLE_MAX, MARKET_SOURCE_MAX, MARKET_SOURCE_URL_MAX } from '@buddha/shared';
import { desc, sql } from 'drizzle-orm';
import { check, index, pgTable, text, uuid, varchar } from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { createdAt, timestampTz } from './columns.js';
import { markets } from './markets.js';

/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-1…82-10): the news items an operator enters by hand on
 * one market (82-2, 82-3) — its title, source name, source address and publish time (82-5), and
 * nothing else: no summary, no 보도/공식 flag. The market is fixed at the insert (82-3: another
 * market needs an entry of its own) and the detail lists a market's items newest publish time
 * first (82-4). News is never the market's official source (ADR-0061 #60-19): the rules' sources
 * are `market_sources`, and nothing of the link review or the judgement reads this table.
 *
 * - One admin adds, edits and deletes, with no reason and no second admin (82-6), and only while
 *   the market is scheduled, open or paused and before its close (82-7) — checked under
 *   `lockMarket` against the database clock by the one reader and writer, @buddha/db
 *   `market-news.ts`, which the API's news service calls. No order, tick, judgement, pause,
 *   settlement or notification code reads it (AC 6).
 * - A delete removes the row (82-6 "삭제하면 목록에서 없어진다"), so buddha_app keeps every
 *   privilege on it, as on `market_links`. Who added, edited or deleted an item, when, and the
 *   deleted or replaced values are the `market_news_*` rows of `admin_actions`, written in the same
 *   transaction; `created_by`, `created_at` and `edited_at` serve the admin's list.
 * - `published_at` is never later than the write that set it (82-5 "게시 시각은 미래로 적을 수
 *   없다"): the writer refuses it against the database clock first, and the CHECK holds it against
 *   `created_at` and `edited_at`, which the writer stamps from that clock (`clockTimestamp`).
 * - The text CHECKs are a last line against blank text; the API's rule is stricter — one line,
 *   visible, NFC, and for the title no D21/D22 word (82-10, @buddha/shared market-news.ts).
 *
 * Both FKs are RESTRICT like every other reference to a market or an admin (markets and accounts
 * are never deleted). No drizzle relation names this table (relations.ts): a `with: { news }` on a
 * market would be a read path the AC 6 scan cannot see.
 */
export const marketNews = pgTable(
  'market_news',
  {
    id: uuid().primaryKey().defaultRandom(),
    /** The one market (82-3), never changed after the insert. */
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    /** At most MARKET_NEWS_TITLE_MAX characters (Postgres counts code points, as the API does). */
    title: varchar({ length: MARKET_NEWS_TITLE_MAX }).notNull(),
    /** 출처 이름: the outlet or body, as long as a rule source's name. */
    sourceName: varchar({ length: MARKET_SOURCE_MAX }).notNull(),
    /** 원문 링크: http or https, stored as entered (the rule source's address rule, 82-5). */
    sourceUrl: varchar({ length: MARKET_SOURCE_URL_MAX }).notNull(),
    /** 게시 시각: the original's publish time, never later than `created_at`/`edited_at`. */
    publishedAt: timestampTz().notNull(),
    /** The admin who added it; the `market_news_create` record names the same admin. */
    createdBy: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    /** The database clock of the adding transaction, the `created_at` of its admin action. */
    createdAt: createdAt(),
    /** The last write that changed something (`market_news_update`); null while never edited. */
    editedAt: timestampTz(),
  },
  (t) => [
    /** A market's items in the public order: newest publish time first, then entry, then id. */
    index('market_news_market_id_published_at_idx').on(
      t.marketId,
      desc(t.publishedAt),
      desc(t.createdAt),
      desc(t.id),
    ),
    check('market_news_title_check', sql`btrim(${t.title}) <> ''`),
    check('market_news_source_name_check', sql`btrim(${t.sourceName}) <> ''`),
    /** As `market_sources_url_check`: http or https, whatever the case. */
    check('market_news_source_url_check', sql`${t.sourceUrl} ~* '^https?://'`),
    check(
      'market_news_published_at_check',
      sql`${t.publishedAt} <= coalesce(${t.editedAt}, ${t.createdAt})`,
    ),
  ],
);
