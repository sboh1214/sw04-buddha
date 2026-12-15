import { Inject, Injectable } from '@nestjs/common';
import { schema, type Db } from '@buddha/db';
import {
  THEME_REFUSALS,
  decodeKeyset,
  encodeKeyset,
  type AdminActionType,
  type AdminFeaturedTheme,
  type AdminTheme,
  type AdminThemeMarket,
  type AdminThemeNotice,
  type AdminThemeSummary,
  type CreateThemeBody,
  type CreateThemeNoticeBody,
  type CursorQuery,
  type UpdateFeaturedThemesBody,
  type UpdateThemeBody,
  type UpdateThemeNoticeBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { and, asc, count, desc, eq, inArray, isNotNull, max, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { keysetPredicate } from '../common/keyset.js';
import { AppError } from '../common/errors/app-error.js';
import { PG_UNIQUE_VIOLATION, isPgError } from '../common/errors/pg-error.js';
import { clockTimestamp, strictlyAfter } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { isPublicMarket, marketWithCategory, toMarketSummary } from '../markets/market.service.js';
import { type Page } from '../wallet/wallet.service.js';
import { toThemeSummary, type ThemeRow } from './theme-rows.js';

/** The handle `db.transaction` hands its callback; @buddha/db exports no alias for it. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Reads that run either inside a transaction or on the pool. */
type Executor = Db | Tx;

type NoticeRow = typeof schema.themeNotices.$inferSelect;

/**
 * The theme fields an edit can change, as the audit payload writes them (dates as stored, null
 * for a theme with no period, #409).
 */
type ThemeFields = Pick<ThemeRow, 'slug' | 'name' | 'intro' | 'startDate' | 'endDate'>;
const THEME_FIELDS = ['slug', 'name', 'intro', 'startDate', 'endDate'] as const;

/** A notice's text, the fields an edit can change. */
const NOTICE_FIELDS = ['title', 'body'] as const;

/** UNIQUE (slug) on themes (migration 0045). */
export const THEME_SLUG_UNIQUE = 'themes_slug_unique';

/**
 * The lock every write of the recommended order takes first (#409): two admins' writes are one
 * after the other, so the second reads the first's order and is refused when it read another
 * (`THEME_REFUSALS.featuredOrderChanged`) rather than meeting the unique place mid-write.
 */
const FEATURED_ORDER_LOCK = sql`SELECT pg_advisory_xact_lock(hashtext('buddha:theme-featured'), 0)`;

/** A VALIDATION_ERROR naming one field, with one of the `THEME_REFUSALS`. */
function refusal(
  which: (typeof THEME_REFUSALS)[keyof typeof THEME_REFUSALS],
  message: string,
  cause?: unknown,
): AppError {
  return new AppError('VALIDATION_ERROR', {
    message,
    details: [{ path: [which.field], message: which.message }],
    ...(cause === undefined ? {} : { cause }),
  });
}

/**
 * 테마 (#81) for admins: making and editing a theme, putting markets in and taking them out,
 * publishing and unpublishing, and the page's notices. Owner decisions (ADR-0069 decision 4, the
 * #81 rows): every admin may do all of it, any time — before, during or after the period,
 * published or not — with no cap on markets and any market status; a theme is unpublished and
 * never deleted; every change records the admin and the time and nothing else. And of 2026-10-19
 * (ADR-0088): a notice is hidden and never deleted; the slug is the operator's at creation and
 * fixed once the theme has been published — through an unpublish too (second round); a theme is
 * published only with a public market in it — a draft does not count (second round), nor since
 * #174 a REVIEW one — and every market may be taken out afterwards. And of M15-D3 (#409,
 * ADR-0230), 주제 on the admin screens: the period is optional, both dates or neither (I-1, I-2);
 * a market in several themes has one representative theme, set by one admin with no reason and
 * cleared when it is taken out of that theme (I-3, I-4); and one admin sets the recommended
 * order, whose public read is `ThemesService.listFeatured` (I-5).
 *
 * Each write that changes something writes one `admin_actions` row (a `theme_*` type, target
 * `theme` / the theme's id — none for the recommended order, which is no one theme's) in the same
 * transaction, at the same clock reading as the change; taking out a representative theme's
 * market writes two, the unlink and the representative cleared. A
 * write that changes nothing — the same name again, a market already in, publishing a published
 * theme — writes none, as 관련 시장 does (ADR-0068). A write that changes a row locks it first
 * (`FOR UPDATE`), so two admins racing for one change are ordered and the second sees the first's
 * result; two links of one market wait on the primary key, as a 관련 시장 link does.
 *
 * Nothing here touches a market: no market row, event, job or setting is written, and no rule,
 * order, judgement or settlement path reads the theme tables (N05 §7).
 */
@Injectable()
export class ThemeAdminService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** `GET /admin/themes`: every theme, published or not, the newest first. */
  async list(query: CursorQuery): Promise<Page<AdminThemeSummary>> {
    const { themes } = schema;
    const now = await clockTimestamp(this.db);
    const keyset = decodeKeyset(query.cursor, 'uuid');
    const rows = await this.db
      .select()
      .from(themes)
      .where(keyset ? keysetPredicate(themes.createdAt, themes.id, keyset, 'uuid') : undefined)
      .orderBy(desc(themes.createdAt), desc(themes.id))
      .limit(query.limit + 1);
    const hasMore = rows.length > query.limit;
    const kept = hasMore ? rows.slice(0, query.limit) : rows;
    const last = kept.at(-1);
    return {
      items: kept.map((row) => toAdminThemeSummary(row, now)),
      nextCursor: hasMore && last ? encodeKeyset({ createdAt: last.createdAt, id: last.id }) : null,
    };
  }

  /** `GET /admin/themes/:id`: the theme with every notice, hidden ones too. */
  async get(themeId: string): Promise<AdminTheme> {
    return this.adminTheme(this.db, themeId, await clockTimestamp(this.db));
  }

  /**
   * `POST /admin/themes`: a new theme, unpublished, and its `theme_create` record. A slug another
   * theme has is VALIDATION_ERROR naming `slug` (the unique index decides).
   */
  async create(
    adminId: string,
    body: WithoutExpectedAccount<CreateThemeBody>,
  ): Promise<AdminTheme> {
    try {
      return await this.db.transaction(async (tx) => {
        const now = await clockTimestamp(tx);
        const [row] = await tx
          .insert(schema.themes)
          .values({
            slug: body.slug,
            name: body.name,
            intro: body.intro,
            // Both or neither (the schema's check): a theme with no period (#409).
            startDate: body.startDate ?? null,
            endDate: body.endDate ?? null,
            createdBy: adminId,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        const theme = row!;
        await this.audit(tx, adminId, 'theme_create', theme.id, auditFields(theme), now);
        return this.adminTheme(tx, theme.id, now);
      });
    } catch (error) {
      if (isPgError(error, PG_UNIQUE_VIOLATION, THEME_SLUG_UNIQUE)) throw slugTaken(error);
      throw error;
    }
  }

  /**
   * `PATCH /admin/themes/:id`: the address, the name, the introduction or the period, at any
   * time — but the slug only until the theme is first published (owner decision 2026-10-19): a
   * different slug after that is VALIDATION_ERROR naming `slug`, while the same slug again is no
   * change, so a form that sends every field still saves. The period is checked as it would be
   * stored — a half sent alone against the other half on the row — and a period that would end
   * before it starts is refused naming the half the body sent (`endDate` when it sent both).
   * Only the fields that change are written and recorded, before and after.
   */
  async update(
    adminId: string,
    themeId: string,
    body: WithoutExpectedAccount<UpdateThemeBody>,
  ): Promise<AdminTheme> {
    try {
      return await this.db.transaction(async (tx) => {
        const current = await this.lockTheme(tx, themeId);
        const next: ThemeFields = {
          slug: body.slug ?? current.slug,
          name: body.name ?? current.name,
          intro: body.intro ?? current.intro,
          // Null clears a half (#409); absent keeps the stored one.
          startDate: body.startDate === undefined ? current.startDate : body.startDate,
          endDate: body.endDate === undefined ? current.endDate : body.endDate,
        };
        if (next.slug !== current.slug && current.firstPublishedAt !== null) {
          throw refusal(THEME_REFUSALS.slugFixed, 'The slug cannot change once published');
        }
        // Both halves or neither (#409, ADR-0230 I-2), named by the half the result would lack.
        if ((next.startDate === null) !== (next.endDate === null)) {
          throw refusal(
            next.startDate === null
              ? THEME_REFUSALS.startDateWithEnd
              : THEME_REFUSALS.endDateWithStart,
            'A period is both dates or none',
          );
        }
        if (next.startDate !== null && next.endDate !== null && next.endDate < next.startDate) {
          throw refusal(
            body.endDate === undefined
              ? THEME_REFUSALS.startAfterEnd
              : THEME_REFUSALS.endBeforeStart,
            'endDate must not be before startDate',
          );
        }
        const changed = THEME_FIELDS.filter((field) => next[field] !== current[field]);
        const now = await clockTimestamp(tx);
        if (changed.length > 0) {
          await tx
            .update(schema.themes)
            .set({ ...pick(next, changed), updatedAt: now })
            .where(eq(schema.themes.id, themeId));
          await this.audit(
            tx,
            adminId,
            'theme_update',
            themeId,
            { before: auditFields(current, changed), after: auditFields(next, changed) },
            now,
          );
        }
        return this.adminTheme(tx, themeId, now);
      });
    } catch (error) {
      if (isPgError(error, PG_UNIQUE_VIOLATION, THEME_SLUG_UNIQUE)) throw slugTaken(error);
      throw error;
    }
  }

  /**
   * `POST /admin/themes/:id/publish`: public from now; a published theme stays as it is. A theme
   * with no public market in it is VALIDATION_ERROR naming `markets` (owner decisions 2026-10-19:
   * a market at least, and of the second round, one that is not a draft — a DRAFT or REVIEW market
   * is on no public page, so a theme of those alone would go public as an empty page). The first
   * publish fixes the slug (`first_published_at`).
   */
  async publish(adminId: string, themeId: string): Promise<AdminTheme> {
    return this.setPublished(adminId, themeId, true);
  }

  /**
   * `POST /admin/themes/:id/unpublish`: off every public answer, kept with its markets and
   * notices for the admin; an unpublished theme stays as it is. There is no delete.
   */
  async unpublish(adminId: string, themeId: string): Promise<AdminTheme> {
    return this.setPublished(adminId, themeId, false);
  }

  /**
   * `GET /admin/themes/:id/markets`: every market in the theme, any status (DRAFT and REVIEW
   * included — the public answers leave them out), the latest put in first, with who put it in.
   */
  async listMarkets(themeId: string): Promise<AdminThemeMarket[]> {
    await this.requireTheme(this.db, themeId);
    return this.marketRows(this.db, themeId);
  }

  /**
   * `POST /admin/themes/:id/markets`: puts a market in the theme, in any status, and answers the
   * theme's markets as they now stand. An unknown market is NOT_FOUND naming `marketId`; a market
   * already in changes nothing and writes no record.
   */
  async link(adminId: string, themeId: string, marketId: string): Promise<AdminThemeMarket[]> {
    return this.db.transaction(async (tx) => {
      await this.requireTheme(tx, themeId);
      // A new membership has no row to lock. Serialize first links without
      // taking the market's trading lock, before looking up the last unlink.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext('buddha:theme-link'), hashtext(${marketId}))`,
      );
      await this.requireMarket(tx, marketId, true);
      // The market's links first (#409): an unlink of this one in flight holds its row, so the
      // link waits for it, then reads the clock (clock.ts) and goes strictly after that unlink's
      // record — the link and unlink records of a market and theme in time order are the changes
      // in their order (ADR-0230 decision 4).
      await this.lockMarketLinks(tx, marketId);
      const unlinkedAt = await this.latestRecordAt(tx, 'theme_market_unlink', marketId, themeId);
      const now = strictlyAfter(await clockTimestamp(tx), unlinkedAt);
      const inserted = await tx
        .insert(schema.themeMarkets)
        .values({ themeId, marketId, createdBy: adminId, createdAt: now })
        .onConflictDoNothing()
        .returning({ marketId: schema.themeMarkets.marketId });
      if (inserted.length > 0) {
        await this.audit(tx, adminId, 'theme_market_link', themeId, { themeId, marketId }, now);
      }
      return this.marketRows(tx, themeId);
    });
  }

  /**
   * `DELETE /admin/themes/:id/markets/:marketId`: takes a market out of the theme. The same
   * refusals as `link`, naming the path's `marketId`; a market not in changes nothing. When this
   * theme was the market's representative (#409) the row goes and the representative with it:
   * recorded beside the unlink as `theme_market_representative`, before this theme, after none —
   * no other theme becomes it (ADR-0230 decision 4, I-4).
   */
  async unlink(adminId: string, themeId: string, marketId: string): Promise<AdminThemeMarket[]> {
    const { themeMarkets } = schema;
    return this.db.transaction(async (tx) => {
      await this.requireTheme(tx, themeId);
      await this.requireMarket(tx, marketId);
      // The DELETE may wait on the row while a representative is set on it: the version it then
      // deletes is that one, which RETURNING reads. The clock is read after it (clock.ts), and
      // the records go strictly after the link they take out and the setting they clear.
      const [row] = await tx
        .delete(themeMarkets)
        .where(and(eq(themeMarkets.themeId, themeId), eq(themeMarkets.marketId, marketId)))
        .returning({
          createdAt: themeMarkets.createdAt,
          representativeAt: themeMarkets.representativeAt,
        });
      if (row) {
        const now = strictlyAfter(
          await clockTimestamp(tx),
          latestOf(row.createdAt, row.representativeAt),
        );
        await this.audit(tx, adminId, 'theme_market_unlink', themeId, { themeId, marketId }, now);
        if (row.representativeAt !== null) {
          await this.audit(
            tx,
            adminId,
            'theme_market_representative',
            themeId,
            { marketId, before: themeId, after: null },
            now,
          );
        }
      }
      return this.marketRows(tx, themeId);
    });
  }

  /**
   * `PUT /admin/themes/:id/markets/:marketId/representative` (#409, ADR-0230; M15-D3 '대표 주제'):
   * makes this theme the market's representative one — one admin, no reason (as every theme
   * write, ADR-0069 decision 4; ADR-0230 I-3) — and answers the theme's markets. The market must
   * be in the theme: an unknown market is NOT_FOUND naming `marketId`, one not in it
   * VALIDATION_ERROR naming it (`THEME_REFUSALS.notInTheme`). Any market in the theme may have
   * it, in one theme alone too — the screen offers it for a market in several (ADR-0230 I-4) —
   * and a theme not published as well: the mark is the link's (ADR-0230 I-10).
   * The market's links are locked first, in one order, so two admins setting it are one after the
   * other; the one set before is cleared and the change recorded, before and after; this theme
   * again changes nothing.
   */
  async setRepresentative(
    adminId: string,
    themeId: string,
    marketId: string,
  ): Promise<AdminThemeMarket[]> {
    const { themeMarkets } = schema;
    return this.db.transaction(async (tx) => {
      await this.requireTheme(tx, themeId);
      await this.requireMarket(tx, marketId);
      const links = await this.lockMarketLinks(tx, marketId);
      const link = links.find((row) => row.themeId === themeId);
      if (!link) {
        throw refusal(THEME_REFUSALS.notInTheme, 'The market is not in this theme');
      }
      const set = links.find((row) => row.representativeAt !== null);
      const before = set?.themeId ?? null;
      if (before !== themeId) {
        // After the locks (clock.ts), and strictly after the link it marks and the market's latest
        // representative record — the setting it replaces, or the clearing of an unlink that took
        // the one set before out, whose row is gone — so the market's representative records in
        // time order are the changes in their order (ADR-0230 decision 3).
        const recordedAt = await this.latestRecordAt(tx, 'theme_market_representative', marketId);
        const now = strictlyAfter(
          await clockTimestamp(tx),
          latestOf(link.createdAt, set?.representativeAt, recordedAt),
        );
        // The one set before goes first: one row per market may be set (the unique index).
        if (before !== null) {
          await tx
            .update(themeMarkets)
            .set({ representativeAt: null, representativeBy: null })
            .where(and(eq(themeMarkets.themeId, before), eq(themeMarkets.marketId, marketId)));
        }
        await tx
          .update(themeMarkets)
          .set({ representativeAt: now, representativeBy: adminId })
          .where(and(eq(themeMarkets.themeId, themeId), eq(themeMarkets.marketId, marketId)));
        await this.audit(
          tx,
          adminId,
          'theme_market_representative',
          themeId,
          { marketId, before, after: themeId },
          now,
        );
      }
      return this.marketRows(tx, themeId);
    });
  }

  /**
   * `GET /admin/themes/featured` (#409): the recommended order, first to last, every theme in it.
   */
  async listFeatured(): Promise<AdminFeaturedTheme[]> {
    return this.featuredRows(this.db, await clockTimestamp(this.db));
  }

  /**
   * `PUT /admin/themes/featured` (#409, ADR-0230; M15-D3 '홈 추천 주제 순서는 관리자가 정함'): the
   * whole recommended order, first to last — any theme, published or not (the public answer
   * leaves out the ones it does not show) — numbered from 1, the themes left out of it out of
   * the order. One admin, no reason (ADR-0069 decision 4; ADR-0230 I-3); recorded before and
   * after (`theme_featured_order`, no target), the same order again writing nothing. The order
   * the screen read must be the stored one (`expectedThemeIds`), else VALIDATION_ERROR naming it;
   * a theme that is not there is NOT_FOUND naming `themeIds`. A place is no edit of the theme:
   * its `updated_at` stays.
   */
  async updateFeatured(
    adminId: string,
    body: WithoutExpectedAccount<UpdateFeaturedThemesBody>,
  ): Promise<AdminFeaturedTheme[]> {
    const { themes } = schema;
    return this.db.transaction(async (tx) => {
      await tx.execute(FEATURED_ORDER_LOCK);
      const now = await clockTimestamp(tx);
      const before = (
        await tx
          .select({ id: themes.id })
          .from(themes)
          .where(isNotNull(themes.featuredPosition))
          .orderBy(asc(themes.featuredPosition))
      ).map((row) => row.id);
      if (!sameOrder(body.expectedThemeIds, before)) {
        throw refusal(
          THEME_REFUSALS.featuredOrderChanged,
          'The recommended order changed since it was read',
        );
      }
      if (body.themeIds.length > 0) {
        const found = await tx
          .select({ id: themes.id })
          .from(themes)
          .where(inArray(themes.id, body.themeIds));
        if (found.length !== body.themeIds.length) {
          throw new AppError('NOT_FOUND', {
            message: 'Theme not found',
            details: [{ path: ['themeIds'], message: 'not found' }],
          });
        }
      }
      if (!sameOrder(body.themeIds, before)) {
        // Cleared first, then numbered: a place is unique, and the new order may move a theme
        // onto a place another still holds. `updated_at` is kept (a place is no edit).
        await tx
          .update(themes)
          .set({ featuredPosition: null, updatedAt: sql`${themes.updatedAt}` })
          .where(isNotNull(themes.featuredPosition));
        if (body.themeIds.length > 0) {
          const placed = sql.join(
            body.themeIds.map((id, index) => sql`when ${id}::uuid then ${index + 1}::integer`),
            sql` `,
          );
          await tx
            .update(themes)
            .set({
              featuredPosition: sql`case ${themes.id} ${placed} end`,
              updatedAt: sql`${themes.updatedAt}`,
            })
            .where(inArray(themes.id, body.themeIds));
        }
        await this.audit(
          tx,
          adminId,
          'theme_featured_order',
          null,
          { before, after: body.themeIds },
          now,
        );
      }
      return this.featuredRows(tx, now);
    });
  }

  /**
   * `POST /admin/themes/:id/notices`: a notice on the theme's page, shown at once (to the public
   * once the theme is published). The record keeps its text.
   */
  async createNotice(
    adminId: string,
    themeId: string,
    body: WithoutExpectedAccount<CreateThemeNoticeBody>,
  ): Promise<AdminTheme> {
    return this.db.transaction(async (tx) => {
      await this.requireTheme(tx, themeId);
      const now = await clockTimestamp(tx);
      const [row] = await tx
        .insert(schema.themeNotices)
        .values({ themeId, title: body.title, body: body.body, createdBy: adminId, createdAt: now })
        .returning({ id: schema.themeNotices.id });
      await this.audit(
        tx,
        adminId,
        'theme_notice_create',
        themeId,
        { noticeId: row!.id, title: body.title, body: body.body },
        now,
      );
      return this.adminTheme(tx, themeId, now);
    });
  }

  /**
   * `PATCH /admin/themes/:id/notices/:noticeId`: the title, the body or both. A change sets
   * `edited_at` and records the text before and after (the earlier text stays for admins only);
   * the same text again changes nothing. A notice of another theme is NOT_FOUND naming `noticeId`.
   */
  async updateNotice(
    adminId: string,
    themeId: string,
    noticeId: string,
    body: WithoutExpectedAccount<UpdateThemeNoticeBody>,
  ): Promise<AdminTheme> {
    return this.db.transaction(async (tx) => {
      const notice = await this.lockNotice(tx, themeId, noticeId);
      const next = { title: body.title ?? notice.title, body: body.body ?? notice.body };
      const changed = NOTICE_FIELDS.filter((field) => next[field] !== notice[field]);
      const now = await clockTimestamp(tx);
      if (changed.length > 0) {
        await tx
          .update(schema.themeNotices)
          .set({ ...pick(next, changed), editedAt: now })
          .where(eq(schema.themeNotices.id, noticeId));
        await this.audit(
          tx,
          adminId,
          'theme_notice_update',
          themeId,
          { noticeId, before: pick(notice, changed), after: pick(next, changed) },
          now,
        );
      }
      return this.adminTheme(tx, themeId, now);
    });
  }

  /** `POST /admin/themes/:id/notices/:noticeId/hide`: off the public page, kept; never deleted. */
  async hideNotice(adminId: string, themeId: string, noticeId: string): Promise<AdminTheme> {
    return this.setNoticeHidden(adminId, themeId, noticeId, true);
  }

  /** `POST /admin/themes/:id/notices/:noticeId/show`: a hidden notice back on the page. */
  async showNotice(adminId: string, themeId: string, noticeId: string): Promise<AdminTheme> {
    return this.setNoticeHidden(adminId, themeId, noticeId, false);
  }

  private async setPublished(
    adminId: string,
    themeId: string,
    published: boolean,
  ): Promise<AdminTheme> {
    return this.db.transaction(async (tx) => {
      const current = await this.lockTheme(tx, themeId);
      const now = await clockTimestamp(tx);
      if ((current.publishedAt !== null) !== published) {
        // Counted under the theme's row lock: a link or unlink of this theme takes no such lock,
        // so a market taken out in the same instant may leave a theme just published empty — as
        // taking every market out after publishing may, which the owner allows. So may a market
        // counted that goes back to DRAFT (SCHEDULED → DRAFT, #78): the page then shows the rest.
        if (published && (await this.publicMarketCount(tx, themeId)) === 0) {
          throw refusal(
            THEME_REFUSALS.noPublicMarket,
            'A theme is published with a public market in it',
          );
        }
        await tx
          .update(schema.themes)
          .set({
            publishedAt: published ? now : null,
            ...(published && current.firstPublishedAt === null ? { firstPublishedAt: now } : {}),
            updatedAt: now,
          })
          .where(eq(schema.themes.id, themeId));
        await this.audit(
          tx,
          adminId,
          published ? 'theme_publish' : 'theme_unpublish',
          themeId,
          null,
          now,
        );
      }
      return this.adminTheme(tx, themeId, now);
    });
  }

  private async setNoticeHidden(
    adminId: string,
    themeId: string,
    noticeId: string,
    hidden: boolean,
  ): Promise<AdminTheme> {
    return this.db.transaction(async (tx) => {
      const notice = await this.lockNotice(tx, themeId, noticeId);
      const now = await clockTimestamp(tx);
      if ((notice.hiddenAt !== null) !== hidden) {
        await tx
          .update(schema.themeNotices)
          .set({ hiddenAt: hidden ? now : null })
          .where(eq(schema.themeNotices.id, noticeId));
        await this.audit(
          tx,
          adminId,
          hidden ? 'theme_notice_hide' : 'theme_notice_show',
          themeId,
          { noticeId },
          now,
        );
      }
      return this.adminTheme(tx, themeId, now);
    });
  }

  /**
   * Every link of the market, locked for the rest of the transaction in theme order, so two
   * writes of its representative theme are one after the other, and a link waits for an unlink of
   * the same theme and market in flight (#409).
   */
  private async lockMarketLinks(
    tx: Tx,
    marketId: string,
  ): Promise<{ themeId: string; createdAt: Date; representativeAt: Date | null }[]> {
    const { themeMarkets } = schema;
    return tx
      .select({
        themeId: themeMarkets.themeId,
        createdAt: themeMarkets.createdAt,
        representativeAt: themeMarkets.representativeAt,
      })
      .from(themeMarkets)
      .where(eq(themeMarkets.marketId, marketId))
      .orderBy(asc(themeMarkets.themeId))
      .for('update');
  }

  /**
   * When the market's latest record of `type` was written — of the theme `themeId` alone when it
   * is given — or null (#409). Read after the locks, so the record of a write that held them is
   * in it: the next record goes strictly after it (`strictlyAfter`), in the same millisecond too,
   * or should the clock step back.
   */
  private async latestRecordAt(
    tx: Tx,
    type: 'theme_market_representative' | 'theme_market_unlink',
    marketId: string,
    themeId?: string,
  ): Promise<Date | null> {
    const { adminActions } = schema;
    const [row] = await tx
      .select({ at: max(adminActions.createdAt) })
      .from(adminActions)
      .where(
        and(
          eq(adminActions.type, type),
          sql`${adminActions.payload} ->> 'marketId' = ${marketId}`,
          themeId === undefined ? undefined : eq(adminActions.targetId, themeId),
        ),
      );
    return row?.at ?? null;
  }

  /** The theme row, locked for the rest of the transaction, or NOT_FOUND. */
  private async lockTheme(tx: Tx, themeId: string): Promise<ThemeRow> {
    const [row] = await tx
      .select()
      .from(schema.themes)
      .where(eq(schema.themes.id, themeId))
      .for('update');
    if (!row) throw new AppError('NOT_FOUND', { message: 'Theme not found' });
    return row;
  }

  /**
   * The notice row, locked, when it is one of the theme's: NOT_FOUND for an unknown theme first
   * (the plain one of every theme route), then NOT_FOUND naming `noticeId` for a notice that is
   * not the theme's.
   */
  private async lockNotice(tx: Tx, themeId: string, noticeId: string): Promise<NoticeRow> {
    await this.requireTheme(tx, themeId);
    const { themeNotices } = schema;
    const [row] = await tx
      .select()
      .from(themeNotices)
      .where(and(eq(themeNotices.id, noticeId), eq(themeNotices.themeId, themeId)))
      .for('update');
    if (!row) {
      throw new AppError('NOT_FOUND', {
        message: 'Notice not found',
        details: [{ path: ['noticeId'], message: 'not found' }],
      });
    }
    return row;
  }

  /**
   * How many of the theme's markets the public pages show: every public status (CANCELLED
   * included, DRAFT and REVIEW not), the set the theme's public cards are
   * (`ThemesService.listMarkets`, `isPublicMarket`).
   */
  private async publicMarketCount(executor: Executor, themeId: string): Promise<number> {
    const { themeMarkets, markets } = schema;
    const [row] = await executor
      .select({ n: count() })
      .from(themeMarkets)
      .innerJoin(markets, eq(markets.id, themeMarkets.marketId))
      .where(and(eq(themeMarkets.themeId, themeId), isPublicMarket()));
    return row?.n ?? 0;
  }

  private async requireTheme(executor: Executor, themeId: string): Promise<void> {
    const [row] = await executor
      .select({ id: schema.themes.id })
      .from(schema.themes)
      .where(eq(schema.themes.id, themeId));
    if (!row) throw new AppError('NOT_FOUND', { message: 'Theme not found' });
  }

  /** Any market, in any status; NOT_FOUND naming `marketId`, the field that carried it. */
  private async requireMarket(
    executor: Executor,
    marketId: string,
    linking = false,
  ): Promise<void> {
    const query = executor
      .select({ id: schema.markets.id })
      .from(schema.markets)
      .where(eq(schema.markets.id, marketId));
    // Take the insert's FK lock before claiming the unique membership key.
    // This orders links against submission's FOR UPDATE without taking the
    // advisory lock used by the order book.
    const [row] = await (linking ? query.for('key share') : query);
    if (!row) {
      throw new AppError('NOT_FOUND', {
        message: 'Market not found',
        details: [{ path: ['marketId'], message: 'not found' }],
      });
    }
  }

  /**
   * The record of a change (actor and time; ADR-0069 decision 4, the #81 '기록·승인' row): target
   * `theme` / its id, or none for the recommended order, which is no one theme's (#409).
   */
  private async audit(
    tx: Tx,
    adminId: string,
    type: Extract<AdminActionType, `theme_${string}`>,
    themeId: string | null,
    payload: Record<string, unknown> | null,
    now: Date,
  ): Promise<void> {
    await tx.insert(schema.adminActions).values({
      adminId,
      type,
      targetType: themeId === null ? null : 'theme',
      targetId: themeId,
      payload,
      createdAt: now,
    });
  }

  /**
   * The recommended order for the admin, first to last: each theme's list row and how many of
   * its markets are public (`isPublicMarket`, the count a publish needs), read through
   * `executor` so a write answers the order it just wrote.
   */
  private async featuredRows(executor: Executor, now: Date): Promise<AdminFeaturedTheme[]> {
    const { themes, themeMarkets, markets } = schema;
    const publicMarkets = executor
      .select({ n: count() })
      .from(themeMarkets)
      .innerJoin(markets, eq(markets.id, themeMarkets.marketId))
      .where(and(eq(themeMarkets.themeId, themes.id), isPublicMarket()));
    const rows = await executor
      .select({ theme: themes, publicMarketCount: sql<number>`(${publicMarkets})`.mapWith(Number) })
      .from(themes)
      .where(isNotNull(themes.featuredPosition))
      .orderBy(asc(themes.featuredPosition));
    return rows.map((row) => ({
      ...toAdminThemeSummary(row.theme, now),
      publicMarketCount: row.publicMarketCount,
    }));
  }

  /**
   * The theme as the admin sees it, read through `executor` so a write answers the state it just
   * wrote: who made it and every notice with its writer, by id and current nickname (as the
   * admin's 관련 시장 names who linked, ADR-0068) — null for a former admin who closed the account
   * since (#140, `AdminAccountActor`). LEFT joins on `profiles` only so that a missing profile
   * could never hide a row from the screen that manages it (every account has one).
   */
  private async adminTheme(executor: Executor, themeId: string, now: Date): Promise<AdminTheme> {
    const { themes, themeNotices, profiles } = schema;
    const [row] = await executor
      .select({ theme: themes, nickname: profiles.nickname })
      .from(themes)
      .leftJoin(profiles, eq(profiles.userId, themes.createdBy))
      .where(eq(themes.id, themeId));
    if (!row) throw new AppError('NOT_FOUND', { message: 'Theme not found' });
    const notices = await executor
      .select({ notice: themeNotices, nickname: profiles.nickname })
      .from(themeNotices)
      .leftJoin(profiles, eq(profiles.userId, themeNotices.createdBy))
      .where(eq(themeNotices.themeId, themeId))
      .orderBy(desc(themeNotices.createdAt), desc(themeNotices.id));
    return {
      ...toAdminThemeSummary(row.theme, now),
      intro: row.theme.intro,
      createdBy: { id: row.theme.createdBy, nickname: row.nickname },
      notices: notices.map(({ notice, nickname }) => toAdminNotice(notice, nickname)),
    };
  }

  /**
   * The theme's markets for the admin, the latest put in first (then the market id), each with
   * how many themes it is in and its representative theme as set (#409) — this theme or another,
   * with who set it and when.
   */
  private async marketRows(executor: Executor, themeId: string): Promise<AdminThemeMarket[]> {
    const { themeMarkets, markets, categories, profiles, themes } = schema;
    const rep = alias(themeMarkets, 'rep');
    const repTheme = alias(themes, 'rep_theme');
    const repProfile = alias(profiles, 'rep_profile');
    const allLinks = alias(themeMarkets, 'all_links');
    const themeCount = executor
      .select({ n: count() })
      .from(allLinks)
      .where(eq(allLinks.marketId, markets.id));
    const rows = await executor
      .select({
        ...marketWithCategory,
        linkedBy: themeMarkets.createdBy,
        linkedByNickname: profiles.nickname,
        linkedAt: themeMarkets.createdAt,
        themeCount: sql<number>`(${themeCount})`.mapWith(Number),
        repThemeId: rep.themeId,
        repThemeName: repTheme.name,
        repAt: rep.representativeAt,
        repBy: rep.representativeBy,
        repByNickname: repProfile.nickname,
      })
      .from(themeMarkets)
      .innerJoin(markets, eq(markets.id, themeMarkets.marketId))
      .innerJoin(categories, eq(categories.id, markets.categoryId))
      .leftJoin(profiles, eq(profiles.userId, themeMarkets.createdBy))
      // At most one set row per market (theme_markets_representative_unique).
      .leftJoin(rep, and(eq(rep.marketId, markets.id), isNotNull(rep.representativeAt)))
      .leftJoin(repTheme, eq(repTheme.id, rep.themeId))
      .leftJoin(repProfile, eq(repProfile.userId, rep.representativeBy))
      .where(eq(themeMarkets.themeId, themeId))
      .orderBy(desc(themeMarkets.createdAt), desc(markets.id));
    return rows.map((row) => ({
      ...toMarketSummary(row.market, row.category),
      linkedBy: { id: row.linkedBy, nickname: row.linkedByNickname },
      linkedAt: row.linkedAt.toISOString(),
      themeCount: row.themeCount,
      representative:
        row.repThemeId === null || row.repAt === null || row.repBy === null
          ? null
          : {
              themeId: row.repThemeId,
              themeName: row.repThemeName ?? '',
              setBy: { id: row.repBy, nickname: row.repByNickname },
              setAt: row.repAt.toISOString(),
            },
    }));
  }
}

function toAdminThemeSummary(row: ThemeRow, now: Date): AdminThemeSummary {
  return {
    ...toThemeSummary(row, now),
    publishedAt: row.publishedAt?.toISOString() ?? null,
    firstPublishedAt: row.firstPublishedAt?.toISOString() ?? null,
    featuredPosition: row.featuredPosition,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toAdminNotice(notice: NoticeRow, nickname: string | null): AdminThemeNotice {
  return {
    id: notice.id,
    title: notice.title,
    body: notice.body,
    createdAt: notice.createdAt.toISOString(),
    editedAt: notice.editedAt?.toISOString() ?? null,
    hiddenAt: notice.hiddenAt?.toISOString() ?? null,
    createdBy: { id: notice.createdBy, nickname },
  };
}

/** The named fields of `source`. */
function pick<T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, source[key]])) as Pick<T, K>;
}

/** Theme fields as a record writes them: the named ones (every one by default). */
function auditFields(
  fields: ThemeFields,
  keys: readonly (typeof THEME_FIELDS)[number][] = THEME_FIELDS,
): Record<string, string | null> {
  return Object.fromEntries(keys.map((key) => [key, fields[key]]));
}

/** The latest of the instants that are there, or null when none is (#409). */
function latestOf(...instants: (Date | null | undefined)[]): Date | null {
  const times = instants.filter((at): at is Date => at != null).map((at) => at.getTime());
  return times.length === 0 ? null : new Date(Math.max(...times));
}

/** Whether two orders of ids are the same, first to last. */
function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

/** The unique slug's violation (`THEME_SLUG_UNIQUE`) as the refusal naming `slug`. */
function slugTaken(cause: unknown): AppError {
  return refusal(THEME_REFUSALS.slugTaken, 'This slug is already taken', cause);
}
