import {
  readCollectionKeywords,
  readCollectionSources,
  type CollectionKeyword,
  type CollectionSource,
  type Db,
} from '@buddha/db';
import { collectSource, recordDisabledCollection } from './collect.js';
import { collectionKeyReader } from './credentials.js';

const MINUTE = 60_000;
const KST = 9 * 60 * MINUTE;
const FANOUT = 4;
type Mode = 'general' | 'archive';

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
export async function runScheduledCollection(db: Db, scheduledAt: Date, drain?: AbortSignal) {
  const mode = activeSlot(scheduledAt, Date.now());
  const counts = { succeeded: 0, disabled: 0, failed: 0, matchedItems: 0 };
  if (!mode || drain?.aborted) {
    const planned: Mode =
      new Date(scheduledAt.getTime() + KST).getUTCHours() < 8 ? 'archive' : 'general';
    return { mode: planned, status: 'stale' as const, ...counts };
  }

  try {
    const { targets, keywords } = await db.transaction(
      async (tx) => ({
        targets: (await readCollectionSources(tx)).filter((source) => eligible(mode, source)),
        keywords: mode === 'general' ? await readCollectionKeywords(tx) : [],
      }),
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    if (!targets.length) {
      await recordDisabledCollection(db);
      return { mode, status: 'disabled' as const, ...counts };
    }

    const matches = matcher(keywords);
    const matchingIds = new Set<string>();
    const keyFor = collectionKeyReader();
    const allowed = (source: CollectionSource) =>
      activeSlot(scheduledAt, Date.now()) === mode && eligible(mode, source);
    let next = 0;
    let unavailable = false;
    // Preserve evidence even without a keyword match. A calendar or existing market
    // can take precedence over a keyword (#439). Night collection has no consumer.
    async function run() {
      while (next < targets.length) {
        if (drain?.aborted || activeSlot(scheduledAt, Date.now()) !== mode) return;
        const target = targets[next++]!;
        try {
          const result = await collectSource(
            db,
            target.id,
            mode === 'general'
              ? (item, body) => {
                  if (matches(target, item.title, body)) matchingIds.add(item.id);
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
        } catch {
          // A lookup or even writing a failure record can fail. Attempt the rest and
          // let BullMQ show the incomplete run with a fixed message and no retry.
          unavailable = true;
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(FANOUT, targets.length) }, run));
    if (unavailable) throw new Error('collection_record_failed');
    counts.matchedItems = matchingIds.size;
    if (next < targets.length) return { mode, status: 'incomplete' as const, ...counts };
    const status = counts.failed ? 'failed' : counts.succeeded ? 'succeeded' : 'disabled';
    return { mode, status, ...counts };
  } catch {
    throw new Error('collection_scan_failed');
  }
}
