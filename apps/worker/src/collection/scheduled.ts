import { randomUUID } from 'node:crypto';
import {
  expireUrgentRequests,
  readDraftQueue,
  recoverAbandonedDrafts,
  getReleaseSetting,
  readCollectionKeywords,
  readCollectionSources,
  schema,
  type CollectionKeyword,
  type CollectionSource,
  type Db,
} from '@buddha/db';
import { CLAUDE_DAILY_DRAFT_LIMIT, RELEASE_SETTINGS } from '@buddha/shared';
import { runIssueDraft } from '../jobs/claude-generation.js';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { collectSource, recordDisabledCollection } from './collect.js';
import { collectionKeyReader } from './credentials.js';
import { triageArchived, triageItem, type ClassifierConfig } from './triage.js';

const MINUTE = 60_000;
const KST = 9 * 60 * MINUTE;
export const FANOUT = 4;
const CLASSIFIERS = 2;
const MAX_WAITING = 128;
export const MAX_WAITING_BYTES = 8 * 1024 * 1024;
type Mode = 'general' | 'archive';
type Evidence = NonNullable<Parameters<typeof triageItem>[2]>;

// Keep a bounded, short-lived set of approved observations until classification
// and all other feeds have finished. In particular the second independent
// source, a promotion or a new KST day may make an older item eligible.
export function draftingPool(
  db: Db,
  enabled: boolean,
  active: () => boolean,
  slot: number,
  feedCount: number,
) {
  // Interleave the feeds' first items, then their second items, and so on.
  // Each slot starts where the last 128 positions ended, even across nights
  // or process restarts. A short/empty feed gives its spare turns to others.
  const cursor = slot * MAX_WAITING;
  const waiting: { input: Evidence; rank: number; round: number }[] = [];
  function collect(batch: Map<string, Evidence>, feedIndex: number) {
    if (!enabled || !active()) return;
    const eligible: Evidence[] = [];
    for (const input of batch.values()) {
      const { review, source, observed, body } = input;
      if (
        !review ||
        review.sourceId !== source.id ||
        review.feedUrl !== source.feedUrl ||
        !/^https:\/\//i.test(source.feedUrl) ||
        input.redirected ||
        observed.sourceId !== source.id ||
        source.kind !== observed.sourceKind ||
        observed.sourceName !== source.name ||
        !body.trim()
      )
        continue;
      // The entire provider message must fit in 64 KiB. Discard impossible
      // inputs up front so even a full 128-position window fits in 8 MiB.
      if (
        Buffer.byteLength(body) + Buffer.byteLength(observed.title) <=
        MAX_WAITING_BYTES / MAX_WAITING
      )
        eligible.push(input);
    }
    if (!eligible.length) return;
    // Collection's SQL read has no ordering guarantee. Keep positions stable
    // for unchanged articles, independent of the order the feeds complete.
    eligible.sort((a, b) => a.observed.canonicalUrl.localeCompare(b.observed.canonicalUrl));
    const rank = (feedIndex + feedCount - (cursor % feedCount)) % feedCount;
    const start = Math.floor((cursor + rank) / feedCount) % eligible.length;
    for (let round = 0; round < eligible.length; round++) {
      waiting.push({ input: eligible[(start + round) % eligible.length]!, rank, round });
    }
    waiting.sort((a, b) => a.round - b.round || a.rank - b.rank);
    waiting.splice(MAX_WAITING);
  }
  async function finish(
    report?: (issueId: string, result: Awaited<ReturnType<typeof runIssueDraft>>) => void,
  ) {
    if (!waiting.length || !active()) return;
    const { collectedItems: items, issueEvidence: links } = schema;
    const rows = await db
      .select({ item: items, issueId: links.issueId })
      .from(links)
      .innerJoin(items, eq(links.itemId, items.id))
      .where(
        inArray(
          items.id,
          waiting.map((job) => job.input.observed.id),
        ),
      );
    const itemsById = new Map(rows.map((row) => [row.item.id, row]));
    const candidates = new Map<string, Evidence[]>();
    for (const { input } of waiting) {
      const { observed } = input;
      const row = itemsById.get(observed.id);
      if (
        !row ||
        row.item.sourceId !== input.source.id ||
        observed.url !== row.item.url ||
        observed.sourceName !== row.item.sourceName ||
        observed.sourceKind !== row.item.sourceKind ||
        observed.publishedAt.getTime() !== row.item.publishedAt.getTime() ||
        observed.canonicalUrl !== row.item.canonicalUrl ||
        row.item.fingerprint !== observed.fingerprint ||
        (row.item.titleFingerprint === null
          ? row.item.title !== observed.title
          : row.item.titleFingerprint !== observed.titleFingerprint)
      )
        continue;
      const group = candidates.get(row.issueId) ?? [];
      group.push(input);
      candidates.set(row.issueId, group);
    }
    const issues = await readDraftQueue(db, [...candidates.keys()]);
    for (const issue of issues) {
      const entries = candidates.get(issue.id)!;
      entries.sort((a, b) => b.observed.publishedAt.getTime() - a.observed.publishedAt.getTime());
      for (const input of entries) {
        if (!active()) return;
        const { observed, review, body } = input;
        const result = await runIssueDraft(
          db,
          randomUUID(),
          input.options,
          {
            issueId: issue.id,
            itemId: observed.id,
            approvalId: review!.id,
            feedUrl: review!.feedUrl,
            title: observed.title,
            body,
            observedAt: observed.collectedAt,
          },
          active,
          input.urgentRequest,
        );
        report?.(issue.id, result);
        if (result.status === 'budget_blocked') return;
        if (result.status === 'deferred') {
          if (result.scope === 'scan') return;
          if (result.scope === 'issue') break;
        }
        // A pre-dispatch rejection of this observation can still leave an
        // older one usable. Never spend again after a provider attempt.
        if (result.status !== 'deferred' && result.status !== 'invalid_input') break;
      }
    }
  }
  return { collect, finish };
}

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

/** Use the same 23:00 final minute for a new urgent request and an ordinary scan. */
export function generalCollectionOpen(now: number) {
  const interval = 15 * MINUTE;
  return activeSlot(new Date(Math.floor(now / interval) * interval), now) === 'general';
}

function eligible(mode: Mode, source: CollectionSource) {
  return mode === 'general' || (source.kind === 'official' && source.nightCollection);
}

// One consecutive index per general slot, including across nights.
function generalSlot(scheduledAt: Date) {
  const local = scheduledAt.getTime() + KST;
  const day = 24 * 60 * MINUTE;
  const slot = ((local % day) - 8 * 60 * MINUTE) / (15 * MINUTE);
  return Math.floor(local / day) * 61 + slot;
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

export const fold = (value: string) =>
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

export function readFeedApprovals(db: Pick<Db, 'select'>) {
  const { sourceArticleApprovals: reviews } = schema;
  return db
    .select({ id: reviews.id, sourceId: reviews.sourceId, feedUrl: reviews.feedUrl })
    .from(reviews);
}

export async function draftsEnabled(db: Db, options: ClassifierConfig) {
  return (
    !!(options.fake || options.apiKey?.trim()) &&
    (await getReleaseSetting(db, RELEASE_SETTINGS, CLAUDE_DAILY_DRAFT_LIMIT)).status === 'approved'
  );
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
    await expireUrgentRequests(db);
    if (mode === 'general') await recoverAbandonedDrafts(db);
    const { targets, keywords, reviews } = await db.transaction(
      async (tx) => ({
        targets: (await readCollectionSources(tx)).filter((source) => eligible(mode, source)),
        keywords: mode === 'general' ? await readCollectionKeywords(tx) : [],
        reviews: mode === 'general' ? await readFeedApprovals(tx) : [],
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
    const enabled = mode === 'general' && reviews.length > 0 && (await draftsEnabled(db, options));
    const slot = mode === 'general' ? generalSlot(scheduledAt) : 0;
    const drafts = draftingPool(db, enabled, active, slot, targets.length);
    const first = slot % targets.length;
    let next = 0;
    let unavailable = false;
    // Preserve evidence even without a keyword match. A calendar or existing market
    // can take precedence over a keyword (#439). Night collection has no consumer.
    async function run() {
      while (next < targets.length) {
        if (!active()) return;
        const rank = next++;
        const feedIndex = (first + rank) % targets.length;
        const target = targets[feedIndex]!;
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
            drafts.collect(batch, feedIndex);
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
      await drafts.finish();
    }
    const status = counts.failed ? 'failed' : counts.succeeded ? 'succeeded' : 'disabled';
    return { mode, status, ...counts };
  } catch {
    throw new Error('collection_scan_failed');
  }
}
