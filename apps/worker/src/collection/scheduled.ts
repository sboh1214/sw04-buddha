import { randomUUID } from 'node:crypto';
import {
  expireUrgentRequests,
  matchesDuty,
  readDraftQueue,
  readDutyEvents,
  recoverAbandonedRuns,
  servesDuty,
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
import { CLAUDE_LIMITS } from '../jobs/claude-provider.js';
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
  /** How many feeds can supply a draft. Any other would leave part of each window unused. */
  feedCount: number,
  /** Whether one more draft may still begin. */
  fits: () => boolean = () => true,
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
  // A draft can take minutes, so each admission checks the time again, and at night
  // whether an admin is still on duty for the event of its issue.
  async function finish(
    report?: (issueId: string, result: Awaited<ReturnType<typeof runIssueDraft>>) => void,
    night = false,
  ) {
    const startable = () => active() && fits();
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
        row.item.titleFingerprint !== observed.titleFingerprint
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
        if (!startable()) return;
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
            night,
          },
          startable,
          input.urgentRequest,
        );
        report?.(issue.id, result);
        // The draft of another article may still fit in what is left of the cap.
        if (result.status === 'budget_blocked') {
          if (result.exhausted) return;
          continue;
        }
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

// A draft may take its whole time limit. Start one only if it would still end within the
// slot of this scan, before the next scan is due on the same queue.
function draftFits(scheduledAt: Date, mode: Mode) {
  const now = Date.now();
  return [now, now + CLAUDE_LIMITS.draft.timeoutMs].every(
    (at) => activeSlot(scheduledAt, at) === mode,
  );
}

/** Use the same 23:00 final minute for a new urgent request and an ordinary scan. */
export function generalCollectionOpen(now: number) {
  const interval = 15 * MINUTE;
  return activeSlot(new Date(Math.floor(now / interval) * interval), now) === 'general';
}

const archived = (source: CollectionSource) => source.kind === 'official' && source.nightCollection;

// One consecutive index per slot of a mode, across days: 61 general slots a day, 8 at night.
function slotIndex(scheduledAt: Date, mode: Mode) {
  const local = scheduledAt.getTime() + KST;
  const hour = 60 * MINUTE;
  const day = Math.floor(local / (24 * hour));
  const time = local % (24 * hour);
  return mode === 'archive' ? day * 8 + time / hour : day * 61 + (time - 8 * hour) / (15 * MINUTE);
}

/** Only the four collection responses and the two active classifications hold
 * full text outside this bounded buffer. Never hold a fetch slot waiting for
 * a classifier. Deferred items can use a fresh observation on the next scan. */
function classificationPool(db: Db, active: () => boolean) {
  type Job = { input: Evidence; rank: number; round: number; bytes: number; held?: true };
  const waiting: Job[] = [];
  const running = new Map<number, Promise<unknown>>();
  let bytes = 0;
  let failed = false;
  // Claude takes no article for now. Those that need a call are held for a later scan, unless
  // a call that was still under way gets an answer. The others are grouped without one.
  let stopped = false;

  // A late feed's first article can displace an earlier feed's hundredth.
  function enqueue(jobs: Job[]) {
    for (const job of jobs) bytes += job.bytes;
    waiting.push(...jobs);
    waiting.sort((a, b) => a.round - b.round || a.rank - b.rank);
  }

  function dispatch() {
    while (running.size < CLASSIFIERS && active()) {
      // Preserve order within a feed and serve other feeds before its next round.
      const index = waiting.findIndex(
        ({ input, held }) => !running.has(input.source.id) && !(stopped && held),
      );
      if (index < 0) return;
      const job = waiting.splice(index, 1)[0]!;
      bytes -= job.bytes;
      const { input } = job;
      const task = triageItem(db, input.observed.id, input, (outcome) => {
        if (outcome === 'classified') stopped = false;
        if (outcome !== 'stopped') return;
        stopped = true;
        enqueue([{ ...job, held: true }]);
      })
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
    // An article whose call failed before goes last, so it cannot keep an outage going.
    const { claudeRuns, collectedItems, issueEvidence } = schema;
    const calls = db.$count(claudeRuns, eq(claudeRuns.itemId, collectedItems.id));
    const rows = await db
      .select({ id: collectedItems.id, sourceId: collectedItems.sourceId })
      .from(collectedItems)
      .leftJoin(issueEvidence, eq(issueEvidence.itemId, collectedItems.id))
      .where(and(inArray(collectedItems.id, [...batch.keys()]), isNull(issueEvidence.itemId)))
      .orderBy(calls, collectedItems.collectedAt, collectedItems.id);
    if (!active()) return;
    const jobs: Job[] = [];
    for (const { id, sourceId } of rows) {
      const input = batch.get(id)!;
      if (input.source.id !== sourceId) continue;
      const size = Buffer.byteLength(input.body) + Buffer.byteLength(input.observed.title);
      jobs.push({ input, rank, round: jobs.length, bytes: size });
    }
    enqueue(jobs);
    while (waiting.length > MAX_WAITING || bytes > MAX_WAITING_BYTES) {
      bytes -= waiting.pop()!.bytes;
    }
    dispatch();
  }

  async function finish() {
    while (running.size) await Promise.all(running.values());
    if (failed) throw new Error('evidence_consumer_failed');
  }
  return { submit, finish, stopped: () => stopped };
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
    await recoverAbandonedRuns(db);
    const day = mode === 'general';
    const { sources, keywords, reviews, duty } = await db.transaction(
      async (tx) => ({
        sources: await readCollectionSources(tx),
        keywords: day ? await readCollectionKeywords(tx) : [],
        reviews: await readFeedApprovals(tx),
        // Nobody would look at a night's draft unless an admin is on duty for its event.
        duty: day ? [] : await readDutyEvents(tx, new Date()),
      }),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    const reviewOf = (source: CollectionSource) =>
      reviews.find((row) => row.sourceId === source.id && row.feedUrl === source.feedUrl);
    // Whether the articles of a feed are read now, rather than only archived.
    const consumed = (source: CollectionSource) =>
      day || (reviewOf(source) !== undefined && servesDuty(duty, source.category?.id ?? null));
    const eligible = (source: CollectionSource) => archived(source) || consumed(source);
    const targets = sources.filter(eligible);
    const active = () => !drain?.aborted && activeSlot(scheduledAt, Date.now()) === mode;
    if (!targets.length) {
      await recordDisabledCollection(db);
      if (day) await triageArchived(db, [], scheduledAt, active);
      return { mode, status: 'disabled' as const, ...counts };
    }

    const matches = matcher(keywords);
    const matchingIds = new Set<string>();
    const refreshed: CollectionSource[] = [];
    const currentRunIds: string[] = [];
    const keyFor = collectionKeyReader();
    const allowed = (source: CollectionSource) =>
      activeSlot(scheduledAt, Date.now()) === mode && eligible(source);
    const pool = classificationPool(db, active);
    // Once an outage holds an article back, the call that tries again is not left to a later
    // article or a draft of this scan. The next scan starts over with the first in order.
    const queued: ClassifierConfig = { ...options, behind: pool.stopped };
    const drafting = targets.filter((source) => consumed(source) && reviewOf(source) !== undefined);
    const enabled = drafting.length > 0 && (await draftsEnabled(db, options));
    const slot = slotIndex(scheduledAt, mode);
    const drafts = draftingPool(db, enabled, active, slot, drafting.length, () =>
      draftFits(scheduledAt, mode),
    );
    const first = slot % targets.length;
    let next = 0;
    let unavailable = false;
    // Preserve evidence even without a keyword match. A calendar or existing market
    // can take precedence over a keyword (#439). At night only the articles about an
    // event with an admin on duty have a consumer. The others wait for the morning.
    async function run() {
      while (next < targets.length) {
        if (!active()) return;
        const rank = next++;
        const target = targets[(first + rank) % targets.length]!;
        const batch = new Map<string, Evidence>();
        const review = reviewOf(target);
        try {
          const result = await collectSource(
            db,
            target.id,
            consumed(target)
              ? (item, body, redirected) => {
                  if (!day && !matchesDuty(duty, item, body)) return Promise.resolve();
                  if (matches(target, item.title, body)) matchingIds.add(item.id);
                  if (active())
                    batch.set(item.id, {
                      observed: item,
                      body,
                      source: target,
                      redirected,
                      options: queued,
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
          if (consumed(target) && result.status === 'succeeded') {
            refreshed.push(target);
            currentRunIds.push(result.id);
            drafts.collect(batch, drafting.indexOf(target));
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
    if (day) await triageArchived(db, refreshed, scheduledAt, active, currentRunIds);
    await drafts.finish(undefined, !day);
    const status = counts.failed ? 'failed' : counts.succeeded ? 'succeeded' : 'disabled';
    return { mode, status, ...counts };
  } catch {
    throw new Error('collection_scan_failed');
  }
}
