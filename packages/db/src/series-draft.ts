import { createHash } from 'node:crypto';
import {
  LEAD_CLOSE_GAP_SETTING,
  PRICE_PROTECTION_TICKS_SETTING,
  RELEASE_SETTINGS,
  isSportsText,
  normalizeIssueDraftText,
  renderSeriesDraft,
  slugify,
  timeRuleViolations,
  validateMarket,
  type MarketValidationCheck,
  type SeriesRule,
} from '@buddha/shared';
import { eq } from 'drizzle-orm';
import { ZodError } from 'zod';
import { automationAccountId } from './account-types.js';
import { readCategorySelectability } from './category-selectability.js';
import type { Db } from './client.js';
import { readDraftCategories } from './draft-admission.js';
import { similarMarketIds } from './market-candidates.js';
import { ruleContentOf } from './market-rules-content.js';
import { getReleaseSetting } from './release-settings.js';
import { marketCreationTimestamp } from './role-boundary.js';
import {
  marketEvents,
  marketSources,
  markets,
  type series,
  type seriesOccurrences,
} from './schema/index.js';
import { insertSeedTags } from './seed-writes.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Series = typeof series.$inferSelect;
type Period = typeof seriesOccurrences.$inferSelect;

function render(row: Series, period: Period, rule: SeriesRule) {
  try {
    const draft = renderSeriesDraft(rule, row.categoryId, {
      targetStart: period.targetStart,
      targetEnd: period.targetEnd,
      scheduledOpenAt: period.scheduledOpenAt.toISOString(),
      closeAt: period.closeAt.toISOString(),
      eventDeadline: period.eventDeadline.toISOString(),
      scheduledAnnouncementAt: period.scheduledAnnouncementAt?.toISOString() ?? null,
      scheduledJudgementAt: period.scheduledJudgementAt.toISOString(),
    });
    // M15-D1 applies to the rendered question even in a permitted category.
    for (const field of [
      row.name,
      draft.title,
      draft.yesCondition,
      draft.noCondition,
      draft.primarySource.name,
      ...draft.tags,
    ]) {
      const text = normalizeIssueDraftText(field);
      if (text === null || isSportsText(text)) return null;
    }
    return draft;
  } catch (error) {
    if (error instanceof ZodError) return null;
    throw error;
  }
}

/**
 * The scheduler holds the series, occurrence and calendar locks and has checked the
 * registered source. It links the new market and stores these checks in the same transaction.
 * The automation account writes only its own draft and creation event.
 */
export async function createSeriesDraft(
  tx: Tx,
  row: Series,
  period: Period,
  rule: SeriesRule,
): Promise<{ marketId: string; checks: MarketValidationCheck[] } | null> {
  if (row.state !== 'active' || period.seriesId !== row.id || period.marketId !== null) return null;
  const draft = render(row, period, rule);
  if (!draft) return null;
  const actor = await automationAccountId(tx);
  if (!actor) return null;
  const category = await readCategorySelectability(tx, row.categoryId);
  if (
    !category.found ||
    category.reason ||
    !(await readDraftCategories(tx)).some((option) => option.id === row.categoryId)
  )
    return null;

  const gap = await getReleaseSetting(tx, RELEASE_SETTINGS, LEAD_CLOSE_GAP_SETTING);
  const ticks = await getReleaseSetting(tx, RELEASE_SETTINGS, PRICE_PROTECTION_TICKS_SETTING);
  const leadCloseGapMinutes = gap.status === 'undecided' ? null : gap.value;
  const priceProtectionTicks = ticks.status === 'undecided' ? null : ticks.value;
  // The window starts at the scheduled run, even if the job arrived late. The close
  // still has to be in the future after waiting for the category and role locks.
  const now = await marketCreationTimestamp(tx);
  if (period.closeAt <= now || timeRuleViolations(draft, leadCloseGapMinutes ?? 0).length)
    return null;

  const suffix = createHash('sha256').update(period.id).digest('hex').slice(0, 16);
  const slug = (slugify(draft.title) || 'series') + '-' + suffix;
  const [market] = await tx
    .insert(markets)
    .values({
      slug,
      categoryId: row.categoryId,
      title: draft.title,
      yesCondition: draft.yesCondition,
      noCondition: draft.noCondition,
      scheduledOpenAt: period.scheduledOpenAt,
      closeAt: period.closeAt,
      eventDeadline: period.eventDeadline,
      scheduledAnnouncementAt: period.scheduledAnnouncementAt,
      scheduledJudgementAt: period.scheduledJudgementAt,
      judgementTimeZone: draft.judgementTimeZone,
      priceProtectionTicks,
      status: 'draft',
      openAt: null,
      legacyOpenItems: false,
      createdBy: actor,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!market) throw new Error('missing_automated_series_draft');
  const marketId = market.id;
  const { primarySource, tags } = draft;
  await tx.insert(marketSources).values({ marketId, priority: 0, ...primarySource });
  // Only the administrator's template tags. Reuse the ordered, case-insensitive upsert.
  if (tags.length) await insertSeedTags(tx, marketId, tags);
  const [event] = await tx
    .insert(marketEvents)
    .values({
      marketId,
      type: 'created',
      actorId: actor,
      toStatus: 'draft',
      createdAt: now,
      payload: {
        ...draft,
        slug,
        seriesId: row.id,
        occurrenceId: period.id,
        ruleVersion: period.ruleVersion,
      },
    })
    .returning({ id: marketEvents.id });
  await tx
    .update(markets)
    .set({ statusEventId: event!.id, updatedAt: now })
    .where(eq(markets.id, marketId));

  const checks = validateMarket(
    {
      ...ruleContentOf(market, { primarySource, fallbackSources: [] }),
      categorySelectable: true,
      tagCount: tags.length,
      legacyOpenItems: false,
      liquidityVersion: null,
      assignedAdminId: null,
      priceProtectionTicks,
      leadCloseGapMinutes,
    },
    now.getTime(),
    {
      // A registered URL has not been probed by this local job.
      sourceUnreachable: ['primarySource'],
      similarMarkets: await similarMarketIds(tx, market),
    },
  );
  return { marketId, checks };
}
