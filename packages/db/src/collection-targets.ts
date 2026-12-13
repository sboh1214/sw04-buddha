import {
  type AllowedSourceKind,
  type AllowedSourceMethod,
  type CollectionState,
  feedUrlAllowed,
  withinQ3,
} from '@buddha/shared';
import { asc, eq } from 'drizzle-orm';
import { readAutoGenerationCategories } from './category-auto-generation.js';
import type { Db } from './client.js';
import { allowedSources, interestKeywords } from './schema/index.js';

/** The category a collection target is filed under, as readAutoGenerationCategories has it. */
export interface CollectionTargetCategory {
  id: number;
  slug: string;
  nameKo: string;
}

/** One source the collector reads (#434, ADR-0233). */
export interface CollectionSource {
  id: number;
  name: string;
  kind: AllowedSourceKind;
  domain: string;
  method: AllowedSourceMethod;
  /**
   * The feed's or the API's address, on `domain` or a host under it and with no credential (a
   * source with none, or with one the API would not store, is not read). The key's place is
   * written `{key}` (FEED_URL_KEY_SLOT of @buddha/shared): the collector puts its key there.
   */
  feedUrl: string;
  /** Null for a source of every category. */
  category: CollectionTargetCategory | null;
  /** 야간 수집 (M15-D7): read outside 08:00–23:00 KST too. */
  nightCollection: boolean;
  /** 예상 갱신 간격 (M15-D36), in minutes: the stale-data monitor's (#450) yardstick. */
  expectedIntervalMinutes: number;
}

/** One keyword the collector looks for (#434, ADR-0233). */
export interface CollectionKeyword {
  id: number;
  keyword: string;
  category: CollectionTargetCategory | null;
}

/** A reader on the pool or inside a caller's transaction. */
type Reader = Pick<Db, 'select'>;

/**
 * 수집 상태 (#434 AC2 '꺼진 출처와 키워드는 수집 대상 목록에서 빠진다'; ADR-0233 I-7·I-8·I-15·I-16):
 * whether a source or keyword with these values is read, and why not. Turned off is `disabled`;
 * a source (`kind` and `method` given) outside M15-Q3 — a press outlet, or a wire service read by
 * API (`withinQ3`) — is `outside_q3` until the owner decides otherwise; a source (`feedUrl` given,
 * null or not) with no address is `no_feed_url` — there is nothing to read; one whose address the
 * API would not store for its `domain` (`feedUrlAllowed`: off the host, carrying a credential, not
 * http(s)) is `bad_feed_url` — the API refuses such an address, so only a row written around it
 * (an operator's SQL, a later writer) has one, and the closed list (M15-Q3) holds whatever wrote
 * the row; one filed under a category that is not in `usable` — the categories the generator may
 * use (readAutoGenerationCategories: 자동 생성 허용 on, shown with its parent, no shown
 * sub-category, not sports) — is `category_unused`: it feeds nothing the generator may draft,
 * until the category may be used again. Else `collected`. The admin lists answer the same, so the
 * screen says why one is not read.
 */
export function collectionStateOf(
  row: {
    enabled: boolean;
    categoryId: number | null;
    feedUrl?: string | null;
    domain?: string;
    kind?: string;
    method?: string;
  },
  usable: ReadonlyMap<number, CollectionTargetCategory>,
): CollectionState {
  if (!row.enabled) return 'disabled';
  if (
    row.kind !== undefined &&
    row.method !== undefined &&
    !withinQ3(row.kind as AllowedSourceKind, row.method as AllowedSourceMethod)
  ) {
    return 'outside_q3';
  }
  if (row.feedUrl === null) return 'no_feed_url';
  if (row.feedUrl !== undefined && !feedUrlAllowed(row.feedUrl, row.domain ?? '')) {
    return 'bad_feed_url';
  }
  if (row.categoryId !== null && !usable.has(row.categoryId)) return 'category_unused';
  return 'collected';
}

/** The categories the generator may use, by id: the `usable` of collectionStateOf. */
export async function readCollectionCategories(
  db: Reader,
): Promise<Map<number, CollectionTargetCategory>> {
  const rows = await readAutoGenerationCategories(db);
  return new Map(rows.map(({ id, slug, nameKo }) => [id, { id, slug, nameKo }]));
}

/**
 * 허용 출처 for the collector (#438) and the classifier (#441): every source whose state is
 * `collected` (collectionStateOf), in the order they were added. Turned-off sources — the seed's
 * suggested list until the owner confirms it (M15-Q3) among them —, press outlets and wire
 * services read by API (M15-Q3, I-16), sources with no address and sources whose address is off
 * their host or carries a credential (`bad_feed_url`: checked here again, not only by the API,
 * so a row written around the API is never read; I-8) are left out; at most one wire source is
 * on (`allowed_sources_one_wire_on`). Several may share a host, each with its own address (I-4).
 * The collector still checks where an address leads before it reads it (#436). Nothing calls this
 * yet; the collector is to read its sources through it and nothing else, and to treat an empty list
 * as nothing to collect (#438 '켜진 출처가 없으면 실행이 꺼짐'). A plain read of two statements, as
 * readAutoGenerationCategories is.
 */
export async function readCollectionSources(db: Reader): Promise<CollectionSource[]> {
  const usable = await readCollectionCategories(db);
  const rows = await db
    .select()
    .from(allowedSources)
    .where(eq(allowedSources.enabled, true))
    .orderBy(asc(allowedSources.id));
  return rows.flatMap((row) =>
    collectionStateOf(row, usable) === 'collected' && row.feedUrl !== null
      ? [
          {
            id: row.id,
            name: row.name,
            kind: row.kind as AllowedSourceKind,
            domain: row.domain,
            method: row.method as AllowedSourceMethod,
            feedUrl: row.feedUrl,
            category: row.categoryId === null ? null : usable.get(row.categoryId)!,
            nightCollection: row.nightCollection,
            expectedIntervalMinutes: row.expectedIntervalMinutes,
          },
        ]
      : [],
  );
}

/**
 * 관심 키워드 for the collector and the classifier: every keyword whose state is `collected`, in
 * the order they were added. Read like readCollectionSources.
 */
export async function readCollectionKeywords(db: Reader): Promise<CollectionKeyword[]> {
  const usable = await readCollectionCategories(db);
  const rows = await db
    .select()
    .from(interestKeywords)
    .where(eq(interestKeywords.enabled, true))
    .orderBy(asc(interestKeywords.id));
  return rows
    .filter((row) => collectionStateOf(row, usable) === 'collected')
    .map((row) => ({
      id: row.id,
      keyword: row.keyword,
      category: row.categoryId === null ? null : usable.get(row.categoryId)!,
    }));
}
