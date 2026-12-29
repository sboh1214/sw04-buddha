import { Inject, Injectable } from '@nestjs/common';
import {
  collectionStateOf,
  readCollectionCategories,
  schema,
  type CollectionTargetCategory,
  type Db,
} from '@buddha/db';
import {
  ALLOWED_SOURCE_REFUSALS,
  feedUrlOnDomain,
  type AdminActionType,
  type AdminAllowedSource,
  type AdminInterestKeyword,
  type AllowedSourceKind,
  type CreateAllowedSourceBody,
  type CreateInterestKeywordBody,
  type UpdateAllowedSourceBody,
  type WithoutExpectedAccount,
} from '@buddha/shared';
import { asc, desc, eq, sql } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { PG_UNIQUE_VIOLATION, isPgError } from '../common/errors/pg-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';

/** The handle `db.transaction` hands its callback; @buddha/db exports no alias for it. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
/** Reads that run either inside a transaction or on the pool. */
type Executor = Db | Tx;

type SourceRow = typeof schema.allowedSources.$inferSelect;
type KeywordRow = typeof schema.interestKeywords.$inferSelect;

/** The unique index on feed_url: one source per 수집 주소 (ADR-0233 I-4). */
export const ALLOWED_SOURCE_FEED_URL_UNIQUE = 'allowed_sources_feed_url_key';
/** The partial unique index on domain: per host one source with no address. */
export const ALLOWED_SOURCE_DOMAIN_NO_FEED_UNIQUE = 'allowed_sources_domain_no_feed_key';
/** The unique index on lower(keyword): one keyword per text, case ignored. */
export const INTEREST_KEYWORD_UNIQUE = 'interest_keywords_keyword_key';
/** The partial unique index on kind: one wire service on (M15-Q3, I-16). */
export const ALLOWED_SOURCE_ONE_WIRE_ON = 'allowed_sources_one_wire_on';

/** The fields of a source an edit may change and its record names: all but the domain. */
const SOURCE_FIELDS = [
  'name',
  'kind',
  'feedUrl',
  'categoryId',
  'nightCollection',
  'expectedIntervalMinutes',
] as const;
type SourceField = (typeof SOURCE_FIELDS)[number];

/**
 * 허용 출처와 관심 키워드 (#434, ADR-0233; N07 §1·§9, M15-Q3·D36) for admins, on `/admin/sources`
 * and `/admin/interest-keywords`: add, edit, turn off and on again — never delete (buddha_app has
 * no DELETE on either table). One admin and no reason, as the categories' writes
 * (ADR-0229 I-2): each write runs in one transaction that locks the row it changes (FOR NO KEY
 * UPDATE: the id never changes), reads the database clock (`clockTimestamp`) and, when something
 * changed, updates the row with the admin and that time and writes one `admin_actions` row
 * (`allowed_source_*` / `interest_keyword_*`, target `allowed_source` / `interest_keyword` and the
 * id) with the values before and after. A value it already holds writes nothing. A new source or
 * keyword starts on (ADR-0233 I-6); the seed's suggested sources start off (M15-Q3).
 *
 * A source's 수집 주소 is on its domain or a host under it (`feedUrlOnDomain`, I-8), else
 * VALIDATION_ERROR naming `feedUrl`; the body's schema has already refused one carrying a
 * credential. A host holds several sources, one per address and one with none (I-4): an address
 * another source has is VALIDATION_ERROR naming `feedUrl`, and a second source of a host with no
 * address naming `domain` on an add, `feedUrl` on an edit. A wire service added, turned on or made
 * one while another is on breaks `allowed_sources_one_wire_on` (M15-Q3 '통신사 1곳', I-16):
 * VALIDATION_ERROR naming `kind`.
 *
 * A category is any there is, hidden or turned off for the generator included — whether the
 * collector reads the row is the readers' (`collectionStateOf`), so hiding a category never has
 * to touch its sources. An unknown one is NOT_FOUND naming `categoryId`. Each answer carries that
 * state, read in the same transaction as the write.
 */
@Injectable()
export class CollectionAdminService {
  constructor(@Inject(DB) private readonly db: Db) {}

  /** `GET /admin/sources`: every source, turned-off ones too, in the order they were added. */
  async listSources(): Promise<AdminAllowedSource[]> {
    return this.sources(this.db);
  }

  /**
   * `POST /admin/sources`: a new source, turned on, with its domain (fixed from here). An address
   * another source has — turned off or a suggested one too — is VALIDATION_ERROR naming `feedUrl`;
   * none on a host that has a source with none already, naming `domain`.
   */
  async createSource(
    adminId: string,
    body: WithoutExpectedAccount<CreateAllowedSourceBody>,
  ): Promise<AdminAllowedSource> {
    assertFeedUrlOnDomain(body.feedUrl, body.domain);
    try {
      return await this.db.transaction(async (tx) => {
        await this.assertCategory(tx, body.categoryId);
        const now = await clockTimestamp(tx);
        const [row] = await tx
          .insert(schema.allowedSources)
          .values({
            ...pickSourceFields(body),
            domain: body.domain,
            enabled: true,
            suggested: false,
            createdAt: now,
            updatedBy: adminId,
            updatedAt: now,
          })
          .returning();
        const source = row!;
        await this.audit(tx, adminId, 'allowed_source_create', 'allowed_source', source.id, now, {
          after: {
            ...pickSourceFields(source),
            domain: source.domain,
            enabled: source.enabled,
          },
        });
        return this.source(tx, source.id);
      });
    } catch (error) {
      if (isPgError(error, PG_UNIQUE_VIOLATION, ALLOWED_SOURCE_DOMAIN_NO_FEED_UNIQUE)) {
        throw refusal(
          ALLOWED_SOURCE_REFUSALS.domainTaken,
          'A source of this domain with no address is already listed',
          error,
        );
      }
      throw sourceRefusal(error);
    }
  }

  /**
   * `PUT /admin/sources/:id`: every field but the domain, as the edit form holds them; recorded as
   * `allowed_source_update` with the fields that changed, before and after. An address another
   * source has, or none while another source of the host has none, is VALIDATION_ERROR naming
   * `feedUrl`.
   */
  async updateSource(
    adminId: string,
    sourceId: number,
    body: WithoutExpectedAccount<UpdateAllowedSourceBody>,
  ): Promise<AdminAllowedSource> {
    try {
      return await this.db.transaction(async (tx) => {
        const current = await this.lockSource(tx, sourceId);
        assertFeedUrlOnDomain(body.feedUrl, current.domain);
        await this.assertCategory(tx, body.categoryId);
        const now = await clockTimestamp(tx);
        const changed = SOURCE_FIELDS.filter((field) => current[field] !== body[field]);
        if (changed.length > 0) {
          const after = Object.fromEntries(changed.map((field) => [field, body[field]]));
          await tx
            .update(schema.allowedSources)
            .set({ ...after, updatedBy: adminId, updatedAt: now })
            .where(eq(schema.allowedSources.id, sourceId));
          await this.audit(tx, adminId, 'allowed_source_update', 'allowed_source', sourceId, now, {
            before: Object.fromEntries(changed.map((field) => [field, current[field]])),
            after,
          });
        }
        return this.source(tx, sourceId);
      });
    } catch (error) {
      if (isPgError(error, PG_UNIQUE_VIOLATION, ALLOWED_SOURCE_DOMAIN_NO_FEED_UNIQUE)) {
        throw refusal(
          ALLOWED_SOURCE_REFUSALS.feedUrlNeeded,
          'Another source of this domain has no address',
          error,
        );
      }
      throw sourceRefusal(error);
    }
  }

  /**
   * `PUT /admin/sources/:id/enabled`: on or off, a suggested one too. A wire service while another
   * is on is VALIDATION_ERROR naming `kind` (M15-Q3 '통신사 1곳').
   */
  async setSourceEnabled(
    adminId: string,
    sourceId: number,
    enabled: boolean,
  ): Promise<AdminAllowedSource> {
    try {
      return await this.db.transaction(async (tx) => {
        const current = await this.lockSource(tx, sourceId);
        const now = await clockTimestamp(tx);
        if (current.enabled !== enabled) {
          await tx
            .update(schema.allowedSources)
            .set({ enabled, updatedBy: adminId, updatedAt: now })
            .where(eq(schema.allowedSources.id, sourceId));
          await this.audit(
            tx,
            adminId,
            enabled ? 'allowed_source_enable' : 'allowed_source_disable',
            'allowed_source',
            sourceId,
            now,
            { before: { enabled: current.enabled }, after: { enabled } },
          );
        }
        return this.source(tx, sourceId);
      });
    } catch (error) {
      throw sourceRefusal(error);
    }
  }

  /** `GET /admin/interest-keywords`: every keyword, turned-off ones too, in the order added. */
  async listKeywords(): Promise<AdminInterestKeyword[]> {
    return this.keywords(this.db);
  }

  /**
   * `POST /admin/interest-keywords`: a new keyword, turned on, with its category or none. One a
   * keyword has already, case ignored and turned-off ones too, is VALIDATION_ERROR naming
   * `keyword`.
   */
  async createKeyword(
    adminId: string,
    body: WithoutExpectedAccount<CreateInterestKeywordBody>,
  ): Promise<AdminInterestKeyword> {
    try {
      return await this.db.transaction(async (tx) => {
        await this.assertCategory(tx, body.categoryId);
        const now = await clockTimestamp(tx);
        const [row] = await tx
          .insert(schema.interestKeywords)
          .values({
            keyword: body.keyword,
            categoryId: body.categoryId,
            enabled: true,
            createdAt: now,
            updatedBy: adminId,
            updatedAt: now,
          })
          .returning();
        const keyword = row!;
        await this.audit(
          tx,
          adminId,
          'interest_keyword_create',
          'interest_keyword',
          keyword.id,
          now,
          {
            after: {
              keyword: keyword.keyword,
              categoryId: keyword.categoryId,
              enabled: keyword.enabled,
            },
          },
        );
        return this.keyword(tx, keyword.id);
      });
    } catch (error) {
      if (isPgError(error, PG_UNIQUE_VIOLATION, INTEREST_KEYWORD_UNIQUE)) {
        throw refusal(
          ALLOWED_SOURCE_REFUSALS.keywordTaken,
          'This keyword is already listed',
          error,
        );
      }
      throw error;
    }
  }

  /** `PUT /admin/interest-keywords/:id/category`: its category, or none. */
  async setKeywordCategory(
    adminId: string,
    keywordId: number,
    categoryId: number | null,
  ): Promise<AdminInterestKeyword> {
    return this.db.transaction(async (tx) => {
      const current = await this.lockKeyword(tx, keywordId);
      await this.assertCategory(tx, categoryId);
      const now = await clockTimestamp(tx);
      if (current.categoryId !== categoryId) {
        await tx
          .update(schema.interestKeywords)
          .set({ categoryId, updatedBy: adminId, updatedAt: now })
          .where(eq(schema.interestKeywords.id, keywordId));
        await this.audit(
          tx,
          adminId,
          'interest_keyword_update',
          'interest_keyword',
          keywordId,
          now,
          { before: { categoryId: current.categoryId }, after: { categoryId } },
        );
      }
      return this.keyword(tx, keywordId);
    });
  }

  /** `PUT /admin/interest-keywords/:id/enabled`: on or off. */
  async setKeywordEnabled(
    adminId: string,
    keywordId: number,
    enabled: boolean,
  ): Promise<AdminInterestKeyword> {
    return this.db.transaction(async (tx) => {
      const current = await this.lockKeyword(tx, keywordId);
      const now = await clockTimestamp(tx);
      if (current.enabled !== enabled) {
        await tx
          .update(schema.interestKeywords)
          .set({ enabled, updatedBy: adminId, updatedAt: now })
          .where(eq(schema.interestKeywords.id, keywordId));
        await this.audit(
          tx,
          adminId,
          enabled ? 'interest_keyword_enable' : 'interest_keyword_disable',
          'interest_keyword',
          keywordId,
          now,
          { before: { enabled: current.enabled }, after: { enabled } },
        );
      }
      return this.keyword(tx, keywordId);
    });
  }

  private async lockSource(tx: Tx, sourceId: number): Promise<SourceRow> {
    const [row] = await tx
      .select()
      .from(schema.allowedSources)
      .where(eq(schema.allowedSources.id, sourceId))
      .for('no key update');
    if (!row) throw new AppError('NOT_FOUND', { message: 'Source not found' });
    return row;
  }

  private async lockKeyword(tx: Tx, keywordId: number): Promise<KeywordRow> {
    const [row] = await tx
      .select()
      .from(schema.interestKeywords)
      .where(eq(schema.interestKeywords.id, keywordId))
      .for('no key update');
    if (!row) throw new AppError('NOT_FOUND', { message: 'Keyword not found' });
    return row;
  }

  /**
   * A category the body names is there: NOT_FOUND naming `categoryId` when not. Unlocked — a
   * category is never deleted (buddha_app has no DELETE on it, ADR-0093), and the foreign key
   * holds it for the insert or update that follows.
   */
  private async assertCategory(tx: Tx, categoryId: number | null): Promise<void> {
    if (categoryId === null) return;
    const [row] = await tx
      .select({ id: schema.categories.id })
      .from(schema.categories)
      .where(eq(schema.categories.id, categoryId));
    if (!row) {
      throw new AppError('NOT_FOUND', {
        message: 'Category not found',
        details: [{ path: ['categoryId'], message: 'not found' }],
      });
    }
  }

  /** The record of a change (actor, time, before and after; ADR-0229 I-2). */
  private async audit(
    tx: Tx,
    adminId: string,
    type: Extract<AdminActionType, `allowed_source_${string}` | `interest_keyword_${string}`>,
    targetType: 'allowed_source' | 'interest_keyword',
    targetId: number,
    now: Date,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await tx.insert(schema.adminActions).values({
      adminId,
      type,
      targetType,
      targetId: String(targetId),
      payload,
      createdAt: now,
    });
  }

  private async source(executor: Executor, sourceId: number): Promise<AdminAllowedSource> {
    const [row] = await this.sources(executor, sourceId);
    if (!row) throw new AppError('NOT_FOUND', { message: 'Source not found' });
    return row;
  }

  private async keyword(executor: Executor, keywordId: number): Promise<AdminInterestKeyword> {
    const [row] = await this.keywords(executor, keywordId);
    if (!row) throw new AppError('NOT_FOUND', { message: 'Keyword not found' });
    return row;
  }

  /**
   * Sources as the admin sees them, in id order, each with its category by current name, its
   * collection state, the last time the collector read it and the admin of its last write by id and current nickname (null for a row
   * the seed put in; a nickname null for a former admin who closed the account, #140).
   */
  private async sources(executor: Executor, sourceId?: number): Promise<AdminAllowedSource[]> {
    const { allowedSources, categories, collectionRuns, profiles } = schema;
    const usable = await readCollectionCategories(executor);
    const lastRun = executor
      .select({
        at: collectionRuns.createdAt,
        status: collectionRuns.status,
        failure: collectionRuns.failure,
        itemCount: collectionRuns.itemCount,
        skippedCount: collectionRuns.skippedCount,
      })
      .from(collectionRuns)
      .where(eq(collectionRuns.sourceId, allowedSources.id))
      .orderBy(desc(collectionRuns.createdAt), desc(collectionRuns.id))
      .limit(1)
      .as('last_run');
    const rows = await executor
      .select({
        source: allowedSources,
        categoryName: categories.nameKo,
        nickname: profiles.nickname,
        run: {
          at: lastRun.at,
          status: lastRun.status,
          failure: lastRun.failure,
          itemCount: lastRun.itemCount,
          skippedCount: lastRun.skippedCount,
        },
      })
      .from(allowedSources)
      .leftJoin(categories, eq(categories.id, allowedSources.categoryId))
      .leftJoin(profiles, eq(profiles.userId, allowedSources.updatedBy))
      .leftJoinLateral(lastRun, sql`true`)
      .where(sourceId === undefined ? undefined : eq(allowedSources.id, sourceId))
      .orderBy(asc(allowedSources.id));
    return rows.map(({ source, categoryName, nickname, run }) => ({
      id: source.id,
      name: source.name,
      kind: source.kind as AllowedSourceKind,
      domain: source.domain,
      feedUrl: source.feedUrl,
      category: categoryOf(source.categoryId, categoryName),
      nightCollection: source.nightCollection,
      expectedIntervalMinutes: source.expectedIntervalMinutes,
      enabled: source.enabled,
      suggested: source.suggested,
      lastRun: run && { ...run, at: run.at.toISOString() },
      collection: collectionStateOf(source, usable),
      updatedAt: source.updatedAt.toISOString(),
      updatedBy: source.updatedBy === null ? null : { id: source.updatedBy, nickname },
    }));
  }

  private async keywords(executor: Executor, keywordId?: number): Promise<AdminInterestKeyword[]> {
    const { interestKeywords, categories, profiles } = schema;
    const usable = await readCollectionCategories(executor);
    const rows = await executor
      .select({
        keyword: interestKeywords,
        categoryName: categories.nameKo,
        nickname: profiles.nickname,
      })
      .from(interestKeywords)
      .leftJoin(categories, eq(categories.id, interestKeywords.categoryId))
      .leftJoin(profiles, eq(profiles.userId, interestKeywords.updatedBy))
      .where(keywordId === undefined ? undefined : eq(interestKeywords.id, keywordId))
      .orderBy(asc(interestKeywords.id));
    return rows.map(({ keyword, categoryName, nickname }) => ({
      id: keyword.id,
      keyword: keyword.keyword,
      category: categoryOf(keyword.categoryId, categoryName),
      enabled: keyword.enabled,
      collection: collectionStateOf(keyword, usable),
      updatedAt: keyword.updatedAt.toISOString(),
      updatedBy: keyword.updatedBy === null ? null : { id: keyword.updatedBy, nickname },
    }));
  }
}

/** The fields of a source its add and its edit both carry. */
function pickSourceFields(values: Pick<SourceRow, SourceField>): Pick<SourceRow, SourceField> {
  return Object.fromEntries(SOURCE_FIELDS.map((field) => [field, values[field]])) as Pick<
    SourceRow,
    SourceField
  >;
}

function categoryOf(
  categoryId: number | null,
  nameKo: string | null,
): Pick<CollectionTargetCategory, 'id' | 'nameKo'> | null {
  return categoryId === null ? null : { id: categoryId, nameKo: nameKo ?? '' };
}

/** A 수집 주소 on another host than the source's domain is refused, naming `feedUrl` (I-8). */
function assertFeedUrlOnDomain(feedUrl: string | null, domain: string): void {
  if (feedUrl !== null && !feedUrlOnDomain(feedUrl, domain)) {
    throw refusal(
      ALLOWED_SOURCE_REFUSALS.feedUrlOffDomain,
      "The address is not on the source's domain",
      undefined,
    );
  }
}

/**
 * An address another source has (`allowed_sources_feed_url_key`) or a second wire service on
 * (`allowed_sources_one_wire_on`) as its refusal; anything else as is.
 */
function sourceRefusal(error: unknown): unknown {
  if (isPgError(error, PG_UNIQUE_VIOLATION, ALLOWED_SOURCE_FEED_URL_UNIQUE)) {
    return refusal(ALLOWED_SOURCE_REFUSALS.feedUrlTaken, 'This address is already listed', error);
  }
  return isPgError(error, PG_UNIQUE_VIOLATION, ALLOWED_SOURCE_ONE_WIRE_ON)
    ? refusal(ALLOWED_SOURCE_REFUSALS.wireTaken, 'Another wire service is on', error)
    : error;
}

/** A VALIDATION_ERROR naming one field, with one of the ALLOWED_SOURCE_REFUSALS. */
function refusal(
  which: (typeof ALLOWED_SOURCE_REFUSALS)[keyof typeof ALLOWED_SOURCE_REFUSALS],
  message: string,
  cause: unknown,
): AppError {
  return new AppError('VALIDATION_ERROR', {
    message,
    details: [{ path: [which.field], message: which.message }],
    cause,
  });
}
