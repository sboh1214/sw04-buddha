import { createHash, randomUUID } from 'node:crypto';
import { readCollectionSources, schema, type CollectionSource, type Db } from '@buddha/db';
import { normaliseLink } from '@buddha/shared';
import { eq, inArray } from 'drizzle-orm';
import { parseEmergency, parseFeed, type Article } from './parse.js';
import {
  assertPublicAddress,
  CollectionError,
  fetchPublicDocument,
  publicUrl,
} from './transport.js';

const { allowedSources, collectedItems, collectionRuns, collectionObservations } = schema;
type Item = typeof collectedItems.$inferSelect;
type Run = typeof collectionRuns.$inferSelect;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Source = Pick<Run, 'origin' | 'sourceId' | 'id'>;
type Outcome = Pick<Run, 'id' | 'status' | 'failure'> & { itemIds: string[] };

// A later classifier may consume the body in memory. Never return it to a job or put it in a
// log. An old URL that now has different contents must not acquire a mismatched evidence body.
export type UseEvidence = (item: Readonly<Item>, body: string) => Promise<void>;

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
    excerpt: start.slice(0, Math.min(160, Math.floor(start.length / 2))).join(''),
    fingerprint: createHash('sha256').update(body).digest('hex'),
    publishedAt: article.publishedAt,
  } satisfies typeof collectedItems.$inferInsert;
  return { row, body, location };
}

type Evidence = ReturnType<typeof evidence>;

async function read(input: { source: CollectionSource } | { link: string }) {
  const source = 'source' in input ? input.source : undefined;
  const document =
    'source' in input
      ? await fetchPublicDocument(input.source.feedUrl, input.source.domain)
      : await fetchPublicDocument(input.link);
  const articles = source ? parseFeed(document, source.method) : [parseEmergency(document)];
  const unique = new Map<string, Evidence>();
  const hosts = new Map<string, URL>();
  for (const article of articles) {
    const item = evidence(article, source);
    if (!unique.has(item.row.canonicalUrl)) unique.set(item.row.canonicalUrl, item);
    if (source) hosts.set(item.location.hostname, item.location);
  }
  // A public feed can still include links to private hosts. Validate without crawling pages.
  if (hosts.size > 8) throw new CollectionError('too_large');
  const signal = AbortSignal.timeout(5_000);
  await Promise.all([...hosts.values()].map((url) => assertPublicAddress(url, signal)));
  return unique;
}

async function record(
  db: Db | Tx,
  source: Source,
  status: Run['status'],
  failure: Run['failure'] = null,
  itemIds: string[] = [],
): Promise<Outcome> {
  try {
    await db.insert(collectionRuns).values({
      ...source,
      status,
      failure,
      itemCount: itemIds.length,
    });
    return { id: source.id, status, failure, itemIds };
  } catch {
    // A DB exception can contain bound values. Do not expose it to a queue or logger.
    throw new Error('collection_record_failed');
  }
}

async function collect(
  db: Db,
  input: { source: CollectionSource } | { link: string },
  use?: UseEvidence,
): Promise<Outcome> {
  const target: Source =
    'source' in input
      ? { id: randomUUID(), origin: 'source', sourceId: input.source.id }
      : { id: randomUUID(), origin: 'admin', sourceId: null };
  let batch: Map<string, Evidence>;
  try {
    batch = await read(input);
  } catch (error) {
    const reason = error instanceof CollectionError ? error.code : 'invalid_content';
    return record(db, target, 'failed', reason);
  }

  // No connection is held over the network. Recheck a source after I/O, before retaining data.
  const saved = await db
    .transaction(async (tx) => {
      if ('source' in input) {
        const original = input.source;
        await tx
          .select({ id: allowedSources.id })
          .from(allowedSources)
          .where(eq(allowedSources.id, original.id))
          .for('share');
        const current = (await readCollectionSources(tx)).find((s) => s.id === original.id);
        if (
          !current ||
          current.feedUrl !== original.feedUrl ||
          current.kind !== original.kind ||
          current.method !== original.method ||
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
      return { result, items };
    })
    .catch(async () => {
      // Record a failed attempt after rollback. Reuse the id so an ambiguous commit cannot
      // produce a second (contradictory) run. Keep article fields out of all exceptions.
      return { result: await record(db, target, 'failed', 'persistence_error'), items: [] };
    });
  if (use) {
    for (const item of saved.items) {
      const found = batch.get(item.canonicalUrl)!;
      if (item.fingerprint !== found.row.fingerprint) continue;
      try {
        // An emergency input stays 관리자 입력 even when a feed saw this URL first.
        await use(
          {
            ...item,
            sourceId: found.row.sourceId,
            sourceName: found.row.sourceName,
            sourceKind: found.row.sourceKind,
          },
          found.body,
        );
      } catch {
        // Collection already committed. The downstream consumer may quote the entire body.
        throw new Error('evidence_consumer_failed');
      }
    }
  }
  return saved.result;
}

/** Read only a current collection target (#434). Never accept caller-supplied feed addresses. */
export async function collectSource(db: Db, id: number, use?: UseEvidence): Promise<Outcome> {
  const source = (await readCollectionSources(db)).find((s) => s.id === id);
  if (!source) {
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
  // Credential substitution and scheduling belong to #438. Never send a literal placeholder.
  if (/\{key\}|%7bkey%7d/i.test(source.feedUrl)) {
    return record(
      db,
      { id: randomUUID(), origin: 'source', sourceId: id },
      'disabled',
      'missing_key',
    );
  }
  return collect(db, { source }, use);
}

/** Only the later authenticated emergency flow (#443) supplies a link outside the closed list. */
export async function collectEmergencyLink(
  db: Db,
  link: string,
  use?: UseEvidence,
): Promise<Outcome> {
  return collect(db, { link }, use);
}
