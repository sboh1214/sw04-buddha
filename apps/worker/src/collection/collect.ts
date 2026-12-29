import { createHash, randomUUID } from 'node:crypto';
import {
  readCollectionSources,
  schema,
  wireOrigin,
  type CollectionSource,
  type Db,
} from '@buddha/db';
import { normaliseLink } from '@buddha/shared';
import {
  assertPublicAddress,
  CollectionError,
  containsFeedKey,
  fetchKeyedDocument,
  fetchPublicDocument,
  publicUrl,
} from '@buddha/shared/public-http';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { parseEmergency, parseFeed, type Article } from './parse.js';

const {
  allowedSources,
  categories,
  collectedItems,
  collectionRuns,
  collectionObservations,
  issueEvidence,
  urgentIssueRequests,
} = schema;
type Item = typeof collectedItems.$inferSelect;
type Run = typeof collectionRuns.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Source = Pick<Run, 'origin' | 'sourceId' | 'id'>;
type Outcome = Pick<Run, 'id' | 'status' | 'failure' | 'createdAt'> & {
  itemIds: string[];
  // A discarded response is inconclusive even though monitoring ignores it.
  superseded?: true;
  // The addresses of the entries that a successful response left out, undefined for one whose
  // address is unknown. Such a response does not prove their absence. Never log or store them.
  unread?: (string | undefined)[];
};

// A later classifier may consume the body in memory. Never return it to a job or put it in a
// log. An old URL that now has different contents must not acquire a mismatched evidence body.
export type UseEvidence = (
  item: Readonly<Item>,
  body: string,
  redirected: boolean,
) => Promise<void>;

/**
 * The most articles one response of a feed can add. A longer feed gives its newest ones, but
 * first those an admin asked for, until each has an issue: they only get older.
 */
export const FEED_ARTICLES_MAX = 100;

const clean = (s: string) => s.normalize('NFC').replaceAll(/\s+/gu, ' ').trim();

function evidence(article: Article, source?: CollectionSource) {
  const location = publicUrl(article.url, source?.domain);
  const canonicalUrl = normaliseLink(location.href);
  if (!canonicalUrl) throw new CollectionError('unsafe_url');
  // Keep the original path (including a required trailing slash), without trackers or hash.
  location.search = new URL(canonicalUrl).search;
  location.hash = '';
  const title = clean(article.title);
  const body = clean(article.body);
  if (
    !title ||
    !body ||
    title.includes(body) ||
    !Number.isFinite(article.publishedAt.getTime()) ||
    !title.isWellFormed() ||
    !body.isWellFormed() ||
    title.includes('\0') ||
    body.includes('\0') ||
    source?.kind === 'press'
  )
    throw new CollectionError('invalid_content');
  // Even a short body is never stored in full. Slice by code point to preserve UTF-8.
  const start = Array.from(body.slice(0, 640));
  const row = {
    sourceId: source?.id ?? null,
    sourceName: source?.name ?? '관리자 입력',
    sourceKind: source?.kind ?? 'admin',
    url: location.href,
    canonicalUrl,
    title: Array.from(title).slice(0, 300).join(''),
    titleFingerprint: createHash('sha256').update(title).digest('hex'),
    sourceCategoryId: source?.category?.id ?? null,
    excerpt: start.slice(0, Math.min(160, Math.floor(start.length / 2))).join(''),
    fingerprint: createHash('sha256').update(body).digest('hex'),
    publishedAt: article.publishedAt,
  } satisfies typeof collectedItems.$inferInsert;
  return { row: { ...row, wire: wireOrigin({ ...row, title }, body) }, title, body, location };
}

type Evidence = ReturnType<typeof evidence>;

type SourceRequest = {
  source: CollectionSource;
  updatedAt: Date;
  key: string | undefined;
  allowed: ((source: CollectionSource) => boolean) | undefined;
  /** The canonical addresses to take however old their articles are. */
  wanted: ReadonlySet<string>;
};

async function read(input: SourceRequest | { link: string }) {
  const source = 'source' in input ? input.source : undefined;
  const document =
    'source' in input
      ? input.key
        ? await fetchKeyedDocument(input.source.feedUrl, input.source.domain, input.key)
        : await fetchPublicDocument(input.source.feedUrl, input.source.domain)
      : await fetchPublicDocument(input.link);
  const redirected = document.redirectedFrom.length > 0;
  if (!source) {
    const item = evidence(parseEmergency(document));
    return { batch: new Map([[item.row.canonicalUrl, item]]), redirected, unread: [] };
  }
  const { articles, unread } = parseFeed(document);
  const redirects = new Set(document.redirectedFrom.map(normaliseLink));
  const unique = new Map<string, Evidence>();
  // Why the feed failed, should no entry be usable.
  let reason: unknown = new CollectionError('invalid_content');
  // A response that repeats the key is not kept, not even in part.
  const key = 'key' in input ? input.key : undefined;
  const refuseKey = (...values: string[]) => {
    if (key && values.some((value) => containsFeedKey(value, key)))
      throw new CollectionError('invalid_content');
  };
  for (const article of articles) {
    // Parsing can decode XML entities that were invisible on the wire.
    refuseKey(article.url, article.title, article.body);
    let item: Evidence;
    try {
      item = evidence(article, source);
      if (redirects.has(item.row.canonicalUrl)) throw new CollectionError('invalid_content');
    } catch (error) {
      reason = error;
      unread.push(article.url);
      continue;
    }
    refuseKey(item.row.url, item.row.canonicalUrl, item.row.title, item.title, item.body);
    if (!unique.has(item.row.canonicalUrl)) unique.set(item.row.canonicalUrl, item);
  }
  const wanted = (url: string) => Number('wanted' in input && input.wanted.has(url));
  const newest = [...unique]
    .sort(
      ([urlA, a], [urlB, b]) =>
        wanted(urlB) - wanted(urlA) || b.row.publishedAt.getTime() - a.row.publishedAt.getTime(),
    )
    .slice(0, FEED_ARTICLES_MAX);
  // A public feed can still include links to private hosts. Validate without crawling pages.
  const hosts = new Map(newest.map(([, { location }]) => [location.hostname, location]));
  if (hosts.size > 8) throw new CollectionError('too_large');
  const signal = AbortSignal.timeout(5_000);
  const refused = new Set<string>();
  await Promise.all(
    [...hosts].map(async ([host, url]) => {
      try {
        await assertPublicAddress(url, signal);
      } catch (error) {
        reason = error;
        refused.add(host);
      }
    }),
  );
  const batch = new Map(newest.filter(([, item]) => !refused.has(item.location.hostname)));
  unread.push(...newest.map(([url]) => url).filter((url) => !batch.has(url)));
  if (unread.length && !batch.size) throw reason;
  return { batch, redirected, unread };
}

async function record(
  db: Db | Tx,
  source: Source,
  status: Run['status'],
  failure: Run['failure'] = null,
  itemIds: string[] = [],
  skippedCount = 0,
): Promise<Outcome> {
  try {
    const [run] = await db
      .insert(collectionRuns)
      .values({
        ...source,
        status,
        failure,
        itemCount: itemIds.length,
        skippedCount,
      })
      .returning({ createdAt: collectionRuns.createdAt });
    return { id: source.id, status, failure, itemIds, createdAt: run!.createdAt };
  } catch {
    // A DB exception can contain bound values. Do not expose it to a queue or logger.
    throw new Error('collection_record_failed');
  }
}

// Same order as CategoryAdminService. A category never moves. Writers lock the parent
// before showing or adding a child, so a leaf stays a leaf until the insert commits.
async function lockCategory(tx: Tx, id: number) {
  const [row] = await tx
    .select({ parent: categories.parentId })
    .from(categories)
    .where(eq(categories.id, id));
  if (!row) return;
  for (const key of row.parent === null ? [id] : [row.parent, id]) {
    await tx
      .select({ id: categories.id })
      .from(categories)
      .where(eq(categories.id, key))
      .for('share');
  }
}

// Pin the source through recording either outcome. A request can finish
// after the replacement feed has already collected several times. Even a
// disabled row attributed to that feed would break its failure streak.
async function sameRevision(tx: Tx, request: SourceRequest) {
  const [row] = await tx
    .select({
      updatedAt: allowedSources.updatedAt,
      feedUrl: allowedSources.feedUrl,
      enabled: allowedSources.enabled,
    })
    .from(allowedSources)
    .where(eq(allowedSources.id, request.source.id))
    .for('share');
  return (
    row?.enabled &&
    row.updatedAt.getTime() === request.updatedAt.getTime() &&
    row.feedUrl === request.source.feedUrl
  );
}

async function collect(
  db: Db,
  input: SourceRequest | { link: string; active?: () => boolean },
  use?: UseEvidence,
): Promise<Outcome> {
  const target: Source =
    'source' in input
      ? { id: randomUUID(), origin: 'source', sourceId: input.source.id }
      : { id: randomUUID(), origin: 'admin', sourceId: null };
  const superseded = async (tx: Tx): Promise<Outcome> => ({
    ...(await record(tx, { ...target, sourceId: null }, 'disabled')),
    superseded: true,
  });
  async function failed(reason: Run['failure']) {
    if (!('source' in input)) return record(db, target, 'failed', reason);
    try {
      return await db.transaction(async (tx) =>
        (await sameRevision(tx, input)) ? record(tx, target, 'failed', reason) : superseded(tx),
      );
    } catch {
      throw new Error('collection_record_failed');
    }
  }
  let batch: Map<string, Evidence>;
  let redirected: boolean;
  let unread: (string | undefined)[];
  try {
    ({ batch, redirected, unread } = await read(input));
  } catch (error) {
    const reason = error instanceof CollectionError ? error.code : 'invalid_content';
    return failed(reason);
  }

  // No connection is held over the network. Recheck after I/O, before retaining data.
  const saved = await db
    .transaction(async (tx) => {
      // Do not persist a manual observation if its request already expired.
      if ('link' in input && input.active && !input.active()) {
        return { result: await record(tx, target, 'disabled'), items: [] };
      }
      if ('source' in input) {
        const original = input.source;
        if (!(await sameRevision(tx, input))) return { result: await superseded(tx), items: [] };
        if (original.category) await lockCategory(tx, original.category.id);
        const current = (await readCollectionSources(tx)).find((s) => s.id === original.id);
        if (
          !current ||
          (input.allowed && !input.allowed(current)) ||
          current.domain !== original.domain ||
          current.feedUrl !== original.feedUrl ||
          current.kind !== original.kind ||
          current.name !== original.name ||
          current.category?.id !== original.category?.id
        ) {
          return { result: await record(tx, target, 'disabled'), items: [] };
        }
      }
      const keys = [...batch.keys()].sort();
      let items: Item[] = [];
      if (keys.length) {
        // A stable insertion order avoids lock inversion across overlapping feeds. A concurrent
        // winner is visible to the next READ COMMITTED statement, including its original times.
        await tx
          .insert(collectedItems)
          .values(keys.map((key) => batch.get(key)!.row))
          .onConflictDoNothing({ target: collectedItems.canonicalUrl });
        items = await tx
          .select()
          .from(collectedItems)
          .where(inArray(collectedItems.canonicalUrl, keys));
      }
      const result = await record(
        tx,
        target,
        'succeeded',
        null,
        items.map((item) => item.id),
        unread.length,
      );
      if (items.length) {
        await tx.insert(collectionObservations).values(
          items.map((item) => ({
            runId: result.id,
            itemId: item.id,
            fingerprint: batch.get(item.canonicalUrl)!.row.fingerprint,
          })),
        );
      }
      return { result: { ...result, unread }, items };
    })
    .catch(async () => {
      // Record a failed attempt after rollback. Reuse the id so an ambiguous commit cannot
      // produce a second (contradictory) run. Keep article fields out of all exceptions.
      return { result: await failed('persistence_error'), items: [] };
    });
  if (use) {
    for (const item of saved.items) {
      const found = batch.get(item.canonicalUrl)!;
      if (item.fingerprint !== found.row.fingerprint) continue;
      try {
        // Use this response's metadata together. Only the canonical identity is shared.
        // The storage limit on the title does not limit an in-memory keyword search.
        await use(
          { ...found.row, title: found.title, id: item.id, collectedAt: saved.result.createdAt },
          found.body,
          redirected,
        );
      } catch {
        // Collection already committed. The downstream consumer may quote the entire body.
        throw new Error('evidence_consumer_failed');
      }
    }
  }
  return saved.result;
}

/** The scheduled scan found no eligible sources at all. */
export function recordDisabledCollection(db: Db) {
  return record(db, { id: randomUUID(), origin: 'source', sourceId: null }, 'disabled');
}

/** Read only a current collection target (#434). Never accept caller-supplied feed addresses. */
export async function collectSource(
  db: Db,
  id: number,
  use?: UseEvidence,
  scan?: {
    allowed: (source: CollectionSource) => boolean;
    keyFor: (source: CollectionSource) => string | undefined;
    /** The canonical address of the article an admin is asking for now. */
    wanted?: string | undefined;
  },
): Promise<Outcome> {
  let selected: Pick<SourceRequest, 'source' | 'updatedAt' | 'wanted'> | undefined;
  try {
    // Categories and sources are separate statements. Use one snapshot and return the
    // connection before fetching, so no request can combine two incompatible revisions.
    selected = await db.transaction(
      async (tx) => {
        const source = (await readCollectionSources(tx)).find((s) => s.id === id);
        if (!source) return;
        const [row] = await tx
          .select({ updatedAt: allowedSources.updatedAt })
          .from(allowedSources)
          .where(eq(allowedSources.id, id));
        // Articles of this feed that an earlier request still waits for.
        const deferred = await tx
          .select({ url: collectedItems.canonicalUrl })
          .from(urgentIssueRequests)
          .innerJoin(collectedItems, eq(collectedItems.id, urgentIssueRequests.deferredItemId))
          .leftJoin(issueEvidence, eq(issueEvidence.itemId, collectedItems.id))
          .where(and(eq(collectedItems.sourceId, id), isNull(issueEvidence.itemId)));
        const wanted = new Set(deferred.map(({ url }) => url));
        if (scan?.wanted) wanted.add(scan.wanted);
        return { source, updatedAt: row!.updatedAt, wanted };
      },
      {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      },
    );
    if (!selected) {
      const [existing] = await db
        .select({ id: allowedSources.id })
        .from(allowedSources)
        .where(eq(allowedSources.id, id));
      return record(
        db,
        { id: randomUUID(), origin: 'source', sourceId: existing?.id ?? null },
        'disabled',
      );
    }
  } catch {
    throw new Error('collection_lookup_failed');
  }
  const { source } = selected;
  if (scan && !scan.allowed(source)) {
    return record(db, { id: randomUUID(), origin: 'source', sourceId: id }, 'disabled');
  }
  const keyed = /\{key\}|%7bkey%7d/i.test(source.feedUrl);
  const key = keyed ? scan?.keyFor(source) : undefined;
  if (keyed && !key) {
    return record(
      db,
      { id: randomUUID(), origin: 'source', sourceId: id },
      'disabled',
      'missing_key',
    );
  }
  return collect(db, { ...selected, key, allowed: scan?.allowed }, use);
}

/** Only the later authenticated emergency flow (#443) supplies a link outside the closed list. */
export async function collectEmergencyLink(
  db: Db,
  link: string,
  use?: UseEvidence,
  active?: () => boolean,
): Promise<Outcome> {
  return collect(db, { link, active }, use);
}
