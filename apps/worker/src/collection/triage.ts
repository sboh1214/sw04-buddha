import { createHash } from 'node:crypto';
import {
  attachIssue,
  CLOSABLE_STATUSES,
  existingIssue,
  readCollectionSources,
  schema,
  type CollectionSource,
  type Db,
  type IssueDecision,
} from '@buddha/db';
import { and, desc, eq, gt, gte, inArray, isNull, lt, lte, notExists, sql } from 'drizzle-orm';
import { runArticleClassification } from '../jobs/claude-generation.js';

const {
  sourceArticleApprovals: approvals,
  issueGroups,
  issueEvidence,
  collectedItems,
  collectionObservations,
  collectionRuns,
  claudeRuns,
  markets,
} = schema;
type Item = typeof collectedItems.$inferSelect;
export type ClassifierConfig = Parameters<typeof runArticleClassification>[2];
type PrivacyReview = { id: string; sourceId: number; feedUrl: string };

// The same compact input is rechecked under the budget lock. Only titles from
// separately approved source revisions may appear in the candidate list.
async function classify(
  db: Db,
  article: Item,
  body: string,
  approvalId: string,
  options: ClassifierConfig,
  active?: () => boolean,
  urgentRequest = false,
): Promise<IssueDecision | undefined> {
  const eligibleIds = (await readCollectionSources(db)).map((source) => source.id);
  const candidates = await db
    .select({
      id: issueGroups.id,
      title: collectedItems.title,
      approvalId: approvals.id,
    })
    .from(issueGroups)
    .innerJoin(issueEvidence, eq(issueGroups.leadItemId, issueEvidence.itemId))
    .innerJoin(collectedItems, eq(collectedItems.id, issueEvidence.itemId))
    .innerJoin(
      approvals,
      and(
        eq(approvals.id, issueEvidence.approvalId),
        eq(approvals.sourceId, collectedItems.sourceId),
      ),
    )
    .where(
      and(
        inArray(approvals.sourceId, eligibleIds),
        gte(collectedItems.publishedAt, new Date(article.publishedAt.getTime() - 7 * 86_400_000)),
        lte(collectedItems.publishedAt, new Date(article.publishedAt.getTime() + 7 * 86_400_000)),
      ),
    )
    .orderBy(
      desc(sql`similarity(${collectedItems.title},${article.title})`),
      desc(issueGroups.createdAt),
      issueGroups.id,
    )
    .limit(12);
  const trading = await db
    .select({ id: markets.id, title: markets.title })
    .from(markets)
    .where(
      and(
        eq(markets.visibility, 'public'),
        isNull(markets.groupId),
        inArray(markets.status, CLOSABLE_STATUSES),
        gt(markets.closeAt, sql`statement_timestamp()`),
      ),
    )
    .orderBy(desc(sql`similarity(${markets.title},${article.title})`), markets.id)
    .limit(12);

  // A canonical item has one stable generation ID. Do not enqueue a body or a
  // second call after an uncertain settlement. The provider projects its inputs.
  if (active && !active()) return;
  const result = await runArticleClassification(
    db,
    article.id,
    options,
    {
      title: article.title,
      body,
      url: article.url,
      source: article.sourceName,
      publishedAt: article.publishedAt.toISOString(),
      collectedAt: article.collectedAt.toISOString(),
      candidates: candidates.map(({ id, title }) => ({ id, title })),
      markets: trading,
    },
    [approvalId, ...candidates.map((c) => c.approvalId)],
    active,
    urgentRequest,
  );
  if (result.status === 'deferred') return;
  const receipt = { runId: result.runId, approvalId };
  switch (result.status) {
    case 'succeeded':
      // A duplicate delivery sees only the receipt. Only the first caller has
      // the authoritative matches to attach after settlement.
      if (!result.classification) return;
      return {
        ...receipt,
        classification: 'classified',
        issueId: result.classification.issueId,
        marketId: result.classification.marketId,
        categoryId: result.classification.categoryIds[0] ?? null,
      };
    case 'disabled':
      return { ...receipt, classification: 'skipped_disabled' };
    case 'no_categories':
      return { ...receipt, classification: 'skipped_no_categories' };
    case 'budget_blocked':
      return { ...receipt, classification: 'skipped_budget' };
    case 'invalid_input':
      return { ...receipt, classification: 'skipped_invalid' };
    case 'running':
      return;
    default:
      return { ...receipt, classification: 'failed' };
  }
}

/** One public article after the collector has committed. Missing, changed and
 * unapproved text never enters the classifier, including its offline mode. */
export async function triageItem(
  db: Db,
  itemId: string,
  input?: {
    observed: Readonly<Item>;
    body: string;
    source: CollectionSource;
    review: PrivacyReview | undefined;
    redirected: boolean;
    options: ClassifierConfig;
    active?: () => boolean;
    urgentRequest?: true;
  },
  report?: (classification: IssueDecision['classification']) => void,
) {
  const previous = await existingIssue(db, itemId);
  if (previous) return previous;
  const [item] = await db.select().from(collectedItems).where(eq(collectedItems.id, itemId));
  if (!item) throw new Error('missing_collected_item');
  if (input?.active && !input.active()) return;
  // A concurrent feed may report the same canonical URL and body. The feed
  // that created the record owns its metadata and any in-flight classification.
  if (input && item.sourceId !== input.source.id) return;
  const categoryId =
    item.titleFingerprint === null ? (input?.source.category?.id ?? null) : item.sourceCategoryId;
  if (!input?.body.trim())
    return attachIssue(db, item, { classification: 'skipped_no_body', categoryId });
  const { observed, body, source, review, redirected, options } = input;
  // The same URL and body can have an older, differently titled archive record.
  // Never send that record or authorize its title for a later candidate list.
  if (
    !item.url ||
    !item.sourceName ||
    !item.collectedAt ||
    !item.publishedAt ||
    observed.id !== item.id ||
    observed.sourceId !== source.id ||
    observed.sourceName !== item.sourceName ||
    observed.sourceKind !== item.sourceKind ||
    observed.url !== item.url ||
    observed.canonicalUrl !== item.canonicalUrl ||
    observed.publishedAt.getTime() !== item.publishedAt.getTime() ||
    (item.titleFingerprint === null
      ? observed.title !== item.title
      : createHash('sha256').update(observed.title).digest('hex') !== item.titleFingerprint) ||
    createHash('sha256').update(body).digest('hex') !== item.fingerprint
  ) {
    return attachIssue(db, item, { classification: 'skipped_incomplete', categoryId });
  }
  const verified = { ...item, title: observed.title, collectedAt: observed.collectedAt };
  const authorized =
    review &&
    review.sourceId === source.id &&
    review.feedUrl === source.feedUrl &&
    !redirected &&
    item.sourceKind === source.kind &&
    item.sourceName === source.name &&
    /^https:\/\//i.test(source.feedUrl);
  const decision: IssueDecision | undefined = authorized
    ? await classify(db, verified, body, review.id, options, input.active, input.urgentRequest)
    : { classification: 'skipped_unapproved' };
  // If the first worker settled before it could attach its result, recover the
  // saved IDs under the observation lock and use this body's calendar terms.
  if (!decision) {
    if (input.active && !input.active()) return;
    return attachIssue(db, verified, { classification: 'pending', categoryId }, body);
  }
  // Only a decision made in this pass can explain a current request's
  // provider failure. Never infer the cause from an older receipt.
  report?.(decision.classification);
  return attachIssue(
    db,
    verified,
    { ...decision, categoryId: categoryId ?? decision.categoryId ?? null },
    body,
  );
}

// Give an item seen overnight the chance to be collected again with a body
// first. For an item that has fallen out of its feed, only the local title and
// excerpt remain. Also recovers a lost consumer after a committed collection.
export async function triageArchived(
  db: Db,
  sources: CollectionSource[],
  before: Date,
  active: () => boolean,
  currentRunIds: readonly string[] = [],
) {
  if (!active()) return;
  // A settled or abandoned run is recoverable even if an administrator has
  // disabled the feed or the next HTTP request failed. No external call here.
  const receipts = await db
    .select({ item: collectedItems })
    .from(claudeRuns)
    .innerJoin(collectedItems, eq(collectedItems.id, claudeRuns.id))
    .leftJoin(issueEvidence, eq(issueEvidence.itemId, collectedItems.id))
    .where(
      and(
        isNull(issueEvidence.itemId),
        inArray(claudeRuns.promptVersion, ['article-v1', 'article-v2']),
        eq(claudeRuns.kind, 'classification'),
        sql`coalesce(${claudeRuns.finishedAt}, ${claudeRuns.startedAt}) < statement_timestamp() - interval '2 minutes'`,
      ),
    )
    .orderBy(claudeRuns.startedAt, claudeRuns.id)
    .limit(100);
  for (const { item } of receipts) {
    if (!active()) return;
    await attachIssue(db, item, { classification: 'pending' });
  }
  if (!sources.length || !active()) return;
  const categories = new Map(sources.map((source) => [source.id, source.category?.id ?? null]));
  const pending = await db
    .select({ item: collectedItems })
    .from(collectedItems)
    .leftJoin(issueEvidence, eq(issueEvidence.itemId, collectedItems.id))
    // Do not take a live worker's article between reservation and attachment.
    // A crashed consumer is recoverable on the next 15-minute tick.
    .leftJoin(
      claudeRuns,
      and(
        eq(claudeRuns.id, collectedItems.id),
        sql`coalesce(${claudeRuns.finishedAt}, ${claudeRuns.startedAt}) >= statement_timestamp() - interval '2 minutes'`,
      ),
    )
    .where(
      and(
        isNull(issueEvidence.itemId),
        isNull(claudeRuns.id),
        inArray(collectedItems.sourceId, [...categories.keys()]),
        lt(collectedItems.collectedAt, before),
        // A body observed this tick may still be waiting for classification.
        // A different publisher's copy or changed fingerprint cannot replace it.
        currentRunIds.length
          ? notExists(
              db
                .select({ id: collectionObservations.itemId })
                .from(collectionObservations)
                .innerJoin(collectionRuns, eq(collectionObservations.runId, collectionRuns.id))
                .where(
                  and(
                    inArray(collectionObservations.runId, [...currentRunIds]),
                    eq(collectionObservations.itemId, collectedItems.id),
                    eq(collectionRuns.sourceId, collectedItems.sourceId),
                    eq(collectionObservations.fingerprint, collectedItems.fingerprint),
                  ),
                ),
            )
          : undefined,
      ),
    )
    .orderBy(collectedItems.collectedAt, collectedItems.id)
    .limit(100);
  for (const { item } of pending) {
    if (!active()) return;
    await attachIssue(db, item, {
      classification: 'skipped_no_body',
      categoryId: categories.get(item.sourceId!) ?? null,
    });
  }
}
