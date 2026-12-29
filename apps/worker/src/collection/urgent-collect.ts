import { setTimeout as wait } from 'node:timers/promises';
import {
  attachIssue,
  matchesDuty,
  readCollectionSources,
  readDutyEvents,
  schema,
  servesDuty,
  type CollectionSource,
  type Db,
  type DutyEvents,
} from '@buddha/db';
import {
  feedUrlOnDomain,
  normaliseLink,
  type CreateUrgentIssueBody,
  type UrgentIssueReason,
} from '@buddha/shared';
import { publicUrl } from '@buddha/shared/public-http';
import { and, desc, eq, exists, inArray, notInArray, sql } from 'drizzle-orm';
import { collectEmergencyLink, collectSource } from './collect.js';
import { collectionKeyReader } from './credentials.js';
import {
  draftingPool,
  draftsEnabled,
  FANOUT,
  fold,
  generalCollectionOpen,
  MAX_WAITING_BYTES,
  readFeedApprovals,
} from './scheduled.js';
import { triageItem, type ClassifierConfig } from './triage.js';

const { collectedItems: items, issueEvidence: reports, claudeRuns: runs } = schema;
const LIMIT = 20;
type Evidence = NonNullable<Parameters<typeof triageItem>[2]>;
type Request = Pick<CreateUrgentIssueBody, 'kind' | 'input'>;
type Result = {
  issueIds: string[];
  deferredItemId?: string;
  reason: UrgentIssueReason | null;
  // An explicit null means the item was processed successfully even if
  // another publisher failed. A missing entry uses the batch fallback.
  reasons?: Map<string, UrgentIssueReason | null>;
};

const empty = (reason: UrgentIssueReason): Result => ({ issueIds: [], reason });

// A concurrent scan owns its classification through attachment. Wait only for
// recent receipts (the same two-minute handoff as attachIssue) and read the
// published association in batches. No transaction spans the wait or repeats
// a dispatch. Unattached archives with no receipt have nothing to wait for, nor
// has an article whose call failed or was too dear: a later scan tries it again.
async function assignedIssues(db: Db, itemIds: string[], active: () => boolean) {
  const found = new Map<string, string>();
  let pending = itemIds;
  let delay = 25;
  while (pending.length && active()) {
    const rows = await db
      .select({
        itemId: items.id,
        issueId: reports.issueId,
        recent: exists(
          db
            .select({ id: runs.id })
            .from(runs)
            .where(
              and(
                eq(runs.itemId, items.id),
                notInArray(runs.status, ['provider_error', 'budget_blocked']),
                sql`coalesce(${runs.finishedAt}, ${runs.startedAt}) >= statement_timestamp() - interval '2 minutes'`,
              ),
            ),
        ).mapWith(Boolean),
      })
      .from(items)
      .leftJoin(reports, eq(reports.itemId, items.id))
      .where(inArray(items.id, pending));
    pending = [];
    for (const row of rows) {
      if (row.issueId) found.set(row.itemId, row.issueId);
      else if (row.recent) pending.push(row.itemId);
    }
    if (!pending.length || !active()) break;
    await wait(delay);
    delay = Math.min(delay * 2, 1_000);
  }
  return found;
}

// Overnight an existing issue can still be found by its attached headlines.
async function localHeadlines(db: Db, term: string): Promise<Result> {
  const rows = await db
    .select({ issueId: reports.issueId })
    .from(reports)
    .innerJoin(items, eq(items.id, reports.itemId))
    .where(
      sql`strpos(lower(regexp_replace(normalize(${items.title}, NFKC), '[[:space:]]+', ' ', 'g')), ${term}) > 0`,
    )
    .groupBy(reports.issueId)
    .orderBy(desc(sql`max(${items.collectedAt})`), reports.issueId)
    .limit(LIMIT);
  return { issueIds: rows.map(({ issueId }) => issueId), reason: 'outside_hours' };
}

// Only an admin-owned item with an unchanged fingerprint may use the page
// body. A feed archive remains available for normal daytime classification.
async function localLink(
  db: Db,
  itemId: string,
  active: () => boolean,
  pageBody?: string,
): Promise<Result> {
  const [item] = await db.select().from(items).where(eq(items.id, itemId));
  if (!active()) return empty('expired');
  if (!item) return empty('collection_failed');
  const admin = item.sourceKind === 'admin';
  const attached = admin
    ? await attachIssue(db, item, { classification: 'skipped_unapproved' }, pageBody)
    : undefined;
  const issueId = attached ?? (await assignedIssues(db, [itemId], active)).get(itemId);
  if (!active()) return empty('expired');
  if (!issueId && !admin)
    return { issueIds: [], reason: 'archive_pending', deferredItemId: itemId };
  if (!issueId) return empty('collection_failed');
  return { issueIds: [issueId], reason: 'not_approved' };
}

async function adminLink(db: Db, link: string, active: () => boolean): Promise<Result> {
  let pageBody: string | undefined;
  const result = await collectEmergencyLink(
    db,
    link,
    (_, body) => {
      pageBody = body;
      return Promise.resolve();
    },
    active,
  );
  if (!active()) return empty('expired');
  const [itemId] = result.itemIds;
  if (result.status !== 'succeeded' || !itemId) return empty('collection_failed');
  return localLink(db, itemId, active, pageBody);
}

// Prefer one fresh report from each publisher before a second from the same
// feed, independent of fetch order. Bound both article count and retained bytes.
function matchesBuffer(db: Db) {
  const kept: { input: Evidence; round: number; bytes: number }[] = [];
  const localOnly = new Set<string>();
  const recency = (a: Evidence, b: Evidence) =>
    b.observed.publishedAt.getTime() - a.observed.publishedAt.getTime() ||
    a.observed.canonicalUrl.localeCompare(b.observed.canonicalUrl);
  async function add(source: CollectionSource, batch: Map<string, Evidence>) {
    if (!batch.size) return;
    const owned = await db
      .select({ id: items.id })
      .from(items)
      .where(and(eq(items.sourceId, source.id), inArray(items.id, [...batch.keys()])));
    // Keep only an ID from a different publisher's copy. Never forward
    // the observed article to triage or drafting under another feed's grant.
    const ownerIds = new Set(owned.map(({ id }) => id));
    for (const id of batch.keys()) {
      if (!ownerIds.has(id) && localOnly.size < LIMIT) localOnly.add(id);
    }
    const sorted = owned.map(({ id }) => batch.get(id)!).sort(recency);
    for (const [round, input] of sorted.slice(0, LIMIT).entries()) {
      const bytes = Buffer.byteLength(input.body) + Buffer.byteLength(input.observed.title);
      kept.push({ input, round, bytes });
    }
    kept.sort((a, b) => a.round - b.round || recency(a.input, b.input));
    let bytes = 0;
    const firstExcess = kept.findIndex((row, i) => {
      bytes += row.bytes;
      return i >= LIMIT || bytes > MAX_WAITING_BYTES;
    });
    if (firstExcess >= 0) kept.splice(firstExcess);
  }
  return { add, kept, localOnly };
}

async function fromFeeds(
  db: Db,
  keyword: string,
  canonical: string | undefined,
  active: () => boolean,
  options: ClassifierConfig,
  /**
   * At night only articles about these events, and only from feeds approved for Claude. The answer
   * is null when there are none, so that the caller looks through what is stored.
   */
  duty?: DutyEvents,
): Promise<Result | null> {
  const { sources, approvals } = await db.transaction(
    async (tx) => ({
      sources: await readCollectionSources(tx),
      approvals: new Map((await readFeedApprovals(tx)).map((row) => [row.sourceId, row])),
    }),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  const targets = sources.filter(
    (source) =>
      (!canonical || feedUrlOnDomain(canonical, source.domain)) &&
      (!duty ||
        (approvals.get(source.id)?.feedUrl === source.feedUrl &&
          servesDuty(duty, source.category?.id ?? null))),
  );
  const keyFor = collectionKeyReader();
  const { kept, add, localOnly } = matchesBuffer(db);
  let failed = false;
  let fetched = false;
  async function scan(source: CollectionSource) {
    const batch = new Map<string, Evidence>();
    const review = approvals.get(source.id);
    try {
      const outcome = await collectSource(
        db,
        source.id,
        (observed, body, redirected) => {
          const match =
            (canonical
              ? observed.canonicalUrl === canonical
              : fold(observed.title).includes(keyword) || fold(body).includes(keyword)) &&
            (!duty || matchesDuty(duty, observed, body));
          if (match && active()) {
            // The request is not linked to its issue until after classification
            // and drafting. Pass only this bit to the local failure monitor.
            batch.set(observed.id, {
              observed,
              body,
              source,
              review,
              redirected,
              options,
              active,
              urgentRequest: true,
            });
          }
          return Promise.resolve();
        },
        {
          keyFor,
          wanted: canonical,
          allowed: (current) =>
            active() &&
            current.feedUrl === source.feedUrl &&
            current.category?.id === source.category?.id,
        },
      );
      if (outcome.status === 'succeeded') {
        fetched = true;
        // A changed fingerprint suppresses the body callback. The successful
        // feed observation still proves a canonical match for this link.
        if (canonical && !batch.size && outcome.itemIds.length && active()) {
          const [match] = await db
            .select({ id: items.id })
            .from(items)
            .where(and(eq(items.canonicalUrl, canonical), inArray(items.id, outcome.itemIds)));
          if (match) localOnly.add(match.id);
        }
        // An entry left out may be this very link, so the answer does not prove its absence.
        if (canonical && outcome.unread?.some((url) => !url || normaliseLink(url) === canonical))
          failed = true;
        if (active()) await add(source, batch);
      } else if (outcome.status === 'failed' || outcome.superseded) failed = true;
    } catch {
      failed = true;
    }
  }

  // The first observation owns a canonical URL. Let approved feeds supply it
  // before an unapproved feed or a manual submission can claim that URL.
  for (const approved of [true, false]) {
    const group = targets.filter((source) => approvals.has(source.id) === approved);
    let next = 0;
    async function run() {
      while (next < group.length && active() && !(canonical && kept.length)) {
        await scan(group[next++]!);
      }
    }
    await Promise.all(Array.from({ length: Math.min(FANOUT, group.length) }, run));
  }
  if (!kept.length && canonical) {
    const [itemId] = localOnly;
    if (itemId) return localLink(db, itemId, active);
    // A failed, superseded or incomplete check says nothing about absence. A manual fetch
    // would permanently claim the canonical URL ahead of the recovering feed.
    if (!failed) return null;
    const [archived] = await db
      .select({ id: items.id })
      .from(items)
      .where(eq(items.canonicalUrl, canonical));
    return archived ? localLink(db, archived.id, active) : empty('collection_failed');
  }
  if (!kept.length && !localOnly.size) {
    if (duty && !failed) return null;
    return empty(failed ? 'collection_failed' : fetched ? 'no_match' : 'unavailable');
  }

  const enabled = approvals.size > 0 && (await draftsEnabled(db, options));
  const drafts = draftingPool(db, enabled, active, 0, kept.length);
  const ids = new Set<string>();
  const reasons = new Map<string, UrgentIssueReason | null>();
  const pending = new Map<string, number>();
  // Why the articles that got no issue yet still wait. A later scan tries them again.
  let waiting: UrgentIssueReason | undefined;
  function assign(id: string, index: number, failure?: UrgentIssueReason) {
    const { input } = kept[index]!;
    if (!input.review || input.redirected || input.review.feedUrl !== input.source.feedUrl) {
      if (!ids.has(id)) reasons.set(id, 'not_approved');
    } else {
      if (reasons.get(id) === 'not_approved') reasons.delete(id);
      if (failure) reasons.set(id, failure);
      else if (!enabled) reasons.set(id, 'unavailable');
      drafts.collect(new Map([[input.observed.id, input]]), index);
    }
    ids.add(id);
  }
  try {
    for (const [index, { input }] of kept.entries()) {
      if (!active()) break;
      const itemId = input.observed.id;
      localOnly.delete(itemId);
      let failure: UrgentIssueReason | undefined;
      const id = await triageItem(db, itemId, input, (outcome) => {
        if (outcome === 'skipped_budget') failure = 'budget_blocked';
        if (
          outcome === 'stopped' ||
          outcome === 'skipped_disabled' ||
          outcome === 'skipped_no_categories'
        )
          failure = 'unavailable';
        if (outcome === 'failed' || outcome === 'skipped_invalid') failure = 'draft_failed';
      });
      if (id) assign(id, index, failure);
      else {
        pending.set(itemId, index);
        waiting ??= failure;
      }
    }
    const assigned = await assignedIssues(db, [...pending.keys(), ...localOnly], active);
    for (const [itemId, index] of pending) {
      const id = assigned.get(itemId);
      if (id) assign(id, index);
    }
    for (const itemId of localOnly) {
      const id = assigned.get(itemId);
      if (id && !ids.has(id) && ids.size < LIMIT) {
        ids.add(id);
        reasons.set(id, 'not_approved');
      }
    }
    await drafts.finish((id, attempt) => {
      if (attempt.status === 'succeeded') reasons.delete(id);
      else if (attempt.status === 'budget_blocked') reasons.set(id, 'budget_blocked');
      else if (attempt.status === 'deferred') {
        if (attempt.scope === 'scan') reasons.set(id, 'unavailable');
      } else reasons.set(id, 'draft_failed');
    }, duty !== undefined);
  } catch {
    // Attachments and draft settlements commit independently. Keep earlier
    // matches and receipts, and never retry a possibly dispatched provider call.
    if (!ids.size) return empty('collection_failed');
    return { issueIds: [...ids], reason: 'collection_failed', reasons };
  }
  // Whoever tried to classify it, a linked article without an issue waits for a later scan.
  const [deferredItemId] = canonical ? pending.keys() : [];
  if (!ids.size && deferredItemId) return { ...empty('archive_pending'), deferredItemId };
  if (!ids.size) return empty(failed ? 'collection_failed' : (waiting ?? 'unavailable'));
  // An exact link completes the request regardless of other feeds on the
  // same domain. A keyword search remains incomplete across publishers.
  const partial = failed && !canonical;
  if (partial) for (const id of ids) if (!reasons.has(id)) reasons.set(id, null);
  return { issueIds: [...ids], reason: partial ? 'collection_failed' : null, reasons };
}

/** Nothing typed by an admin becomes a feed parameter or model input. */
export async function collectUrgentIssue(
  db: Db,
  request: Request,
  active: () => boolean,
  options: ClassifierConfig,
): Promise<Result> {
  if (!active()) return empty('expired');
  const open = () => generalCollectionOpen(Date.now());
  const daytime = () => active() && open();
  const { kind, input } = request;
  const keyword = kind === 'keyword' ? fold(input) : '';
  let canonical: string | undefined;
  if (kind === 'link') {
    try {
      canonical = normaliseLink(publicUrl(input).href);
    } catch {
      return empty('collection_failed');
    }
    if (!canonical) return empty('collection_failed');
  } else if (!keyword) return empty('no_match');

  if (!open()) {
    // A draft made at night has a reviewer only while an admin is on duty for its event.
    const duty = await readDutyEvents(db, new Date());
    if (duty.length) {
      const result = await fromFeeds(db, keyword, canonical, active, options, duty);
      if (!active()) return { issueIds: result?.issueIds ?? [], reason: 'expired' };
      // As by day, a failed feed keeps its link: a manual fetch would claim the URL.
      if (result) return result;
    }
    return canonical ? adminLink(db, input, active) : localHeadlines(db, keyword);
  }
  const result = await fromFeeds(db, keyword, canonical, daytime, options);
  if (!active()) return { issueIds: result?.issueIds ?? [], reason: 'expired' };
  if (!open()) return { issueIds: result?.issueIds ?? [], reason: 'outside_hours' };
  // Only a link absent from all checked feeds may fall back to a manual
  // fetch. An article already being classified can have no issue ID yet.
  return result ?? (kind === 'link' ? adminLink(db, input, active) : empty('no_match'));
}
