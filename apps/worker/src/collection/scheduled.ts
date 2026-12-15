import {
  readCollectionKeywords,
  readCollectionSources,
  schema,
  type CollectionKeyword,
  type CollectionSource,
  type Db,
} from '@buddha/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { collectSource, recordDisabledCollection } from './collect.js';
import { collectionKeyReader } from './credentials.js';
import { triageArchived, triageItem, type ClassifierConfig } from './triage.js';

const MINUTE = 60_000;
const KST = 9 * 60 * MINUTE;
const FANOUT = 4;
const CLASSIFIERS = 2;
const MAX_WAITING = 128;
const MAX_WAITING_BYTES = 8 * 1024 * 1024;
type Mode = 'general' | 'archive';
type Evidence = NonNullable<Parameters<typeof triageItem>[2]>;

// General collection ends with the 23:00 tick. The same on-the-hour scheduler also
// wakes overnight to archive official sources. Never replay yesterday's delayed ticks.
function activeSlot(scheduledAt: Date, now: number): Mode | undefined {
  const time = scheduledAt.getTime();
  if (!Number.isFinite(time) || time % MINUTE || time > now) return;
  const local = new Date(time + KST);
  const hour = local.getUTCHours();
  const minute = local.getUTCMinutes();
  const age = now - time;
  if (hour < 8) return !minute && age < 60 * MINUTE ? 'archive' : undefined;
  if (hour === 23) return !minute && age < MINUTE ? 'general' : undefined;
  return minute % 15 === 0 && age < 15 * MINUTE ? 'general' : undefined;
}

function eligible(mode: Mode, source: CollectionSource) {
  return mode === 'general' || (source.kind === 'official' && source.nightCollection);
}

// Rotate the first feed on each of the 61 general slots, including across nights.
// Even a collection larger than the waiting room gets a turn at the front.
function firstFeed(scheduledAt: Date, count: number) {
  const local = scheduledAt.getTime() + KST;
  const day = 24 * 60 * MINUTE;
  const slot = ((local % day) - 8 * 60 * MINUTE) / (15 * MINUTE);
  return (Math.floor(local / day) * 61 + slot) % count;
}

/** Only the four collection responses and the two active classifications hold
 * full text outside this bounded buffer. Never hold a fetch slot waiting for
 * a classifier. Deferred items can use a fresh observation on the next scan. */
function classificationPool(db: Db, active: () => boolean) {
  const waiting: { input: Evidence; rank: number; round: number; bytes: number }[] = [];
  const running = new Map<number, Promise<unknown>>();
  let bytes = 0;
  let failed = false;

  function dispatch() {
    while (running.size < CLASSIFIERS && active()) {
      // Preserve order within a feed and serve other feeds before its next round.
      const index = waiting.findIndex(({ input }) => !running.has(input.source.id));
      if (index < 0) return;
      const job = waiting.splice(index, 1)[0]!;
      bytes -= job.bytes;
      const { input } = job;
      const task = triageItem(db, input.observed.id, input)
        .catch(() => {
          failed = true;
        })
        .finally(() => {
          running.delete(input.source.id);
          dispatch();
        });
      running.set(input.source.id, task);
    }
  }

  async function submit(batch: Map<string, Evidence>, rank: number) {
    if (!batch.size || !active()) return;
    // One read per response (at most 100 items). Already attached entries and
    // duplicates owned by another feed must not consume any waiting capacity.
    const { collectedItems, issueEvidence } = schema;
    const rows = await db
      .select({ id: collectedItems.id, sourceId: collectedItems.sourceId })
      .from(collectedItems)
      .leftJoin(issueEvidence, eq(issueEvidence.itemId, collectedItems.id))
      .where(and(inArray(collectedItems.id, [...batch.keys()]), isNull(issueEvidence.itemId)))
      .orderBy(collectedItems.collectedAt, collectedItems.id);
    if (!active()) return;
    let round = 0;
    for (const { id, sourceId } of rows) {
      const input = batch.get(id)!;
      if (input.source.id !== sourceId) continue;
      const size = Buffer.byteLength(input.body) + Buffer.byteLength(input.observed.title);
      waiting.push({ input, rank, round: round++, bytes: size });
      bytes += size;
    }
    // A late feed's first article can displace an earlier feed's hundredth.
    waiting.sort((a, b) => a.round - b.round || a.rank - b.rank);
    while (waiting.length > MAX_WAITING || bytes > MAX_WAITING_BYTES) {
      bytes -= waiting.pop()!.bytes;
    }
    dispatch();
  }

  async function finish() {
    while (running.size) await Promise.all(running.values());
    if (failed) throw new Error('evidence_consumer_failed');
  }
  return { submit, finish };
}

const fold = (value: string) =>
  value.normalize('NFKC').toLowerCase().replaceAll(/\s+/gu, ' ').trim();

function matcher(keywords: CollectionKeyword[]) {
  const terms = keywords.map(({ category, keyword }) => ({
    category: category?.id,
    term: fold(keyword),
  }));
  return (source: CollectionSource, title: string, body: string) => {
    if (!terms.length) return false;
    const headline = fold(title);
    const text = fold(body);
    return terms.some(
      ({ category, term }) =>
        (!category || !source.category || category === source.category.id) &&
        term.length > 0 &&
        (headline.includes(term) || text.includes(term)),
    );
  };
}

/** No article, address, key, keyword or raw error goes back into the queue. */
export async function runScheduledCollection(
  db: Db,
  scheduledAt: Date,
  drain?: AbortSignal,
  options: ClassifierConfig = { fake: false },
) {
  const mode = activeSlot(scheduledAt, Date.now());
  const counts = { succeeded: 0, disabled: 0, failed: 0, matchedItems: 0 };
  if (!mode || drain?.aborted) {
    const planned: Mode =
      new Date(scheduledAt.getTime() + KST).getUTCHours() < 8 ? 'archive' : 'general';
    return { mode: planned, status: 'stale' as const, ...counts };
  }

  try {
    const { targets, keywords, reviews } = await db.transaction(
      async (tx) => ({
        targets: (await readCollectionSources(tx)).filter((source) => eligible(mode, source)),
        keywords: mode === 'general' ? await readCollectionKeywords(tx) : [],
        reviews:
          mode === 'general'
            ? await tx
                .select({
                  id: schema.sourceArticleApprovals.id,
                  sourceId: schema.sourceArticleApprovals.sourceId,
                  feedUrl: schema.sourceArticleApprovals.feedUrl,
                })
                .from(schema.sourceArticleApprovals)
            : [],
      }),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    const active = () => !drain?.aborted && activeSlot(scheduledAt, Date.now()) === mode;
    if (!targets.length) {
      await recordDisabledCollection(db);
      if (mode === 'general') await triageArchived(db, [], scheduledAt, active);
      return { mode, status: 'disabled' as const, ...counts };
    }

    const matches = matcher(keywords);
    const matchingIds = new Set<string>();
    const refreshed: CollectionSource[] = [];
    const currentRunIds: string[] = [];
    const keyFor = collectionKeyReader();
    const allowed = (source: CollectionSource) =>
      activeSlot(scheduledAt, Date.now()) === mode && eligible(mode, source);
    const pool = classificationPool(db, active);
    const first = mode === 'general' ? firstFeed(scheduledAt, targets.length) : 0;
    let next = 0;
    let unavailable = false;
    // Preserve evidence even without a keyword match. A calendar or existing market
    // can take precedence over a keyword (#439). Night collection has no consumer.
    async function run() {
      while (next < targets.length) {
        if (!active()) return;
        const rank = next++;
        const target = targets[(first + rank) % targets.length]!;
        const batch = new Map<string, Evidence>();
        const review = reviews.find((row) => row.sourceId === target.id);
        try {
          const result = await collectSource(
            db,
            target.id,
            mode === 'general'
              ? (item, body, redirected) => {
                  if (matches(target, item.title, body)) matchingIds.add(item.id);
                  if (active())
                    batch.set(item.id, {
                      observed: item,
                      body,
                      source: target,
                      redirected,
                      options,
                      review,
                      active,
                    });
                  return Promise.resolve();
                }
              : undefined,
            {
              allowed: (current) =>
                allowed(current) && current.category?.id === target.category?.id,
              keyFor,
            },
          );
          counts[result.status]++;
          if (mode === 'general' && result.status === 'succeeded') {
            refreshed.push(target);
            currentRunIds.push(result.id);
            await pool.submit(batch, rank);
          }
        } catch {
          // A lookup or even writing a failure record can fail. Attempt the rest and
          // let BullMQ show the incomplete run with a fixed message and no retry.
          unavailable = true;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(FANOUT, targets.length) }, run));
    await pool.finish();
    if (unavailable) throw new Error('collection_record_failed');
    counts.matchedItems = matchingIds.size;
    if (next < targets.length) return { mode, status: 'incomplete' as const, ...counts };
    if (mode === 'general') {
      await triageArchived(db, refreshed, scheduledAt, active, currentRunIds);
    }
    const status = counts.failed ? 'failed' : counts.succeeded ? 'succeeded' : 'disabled';
    return { mode, status, ...counts };
  } catch {
    throw new Error('collection_scan_failed');
  }
}
