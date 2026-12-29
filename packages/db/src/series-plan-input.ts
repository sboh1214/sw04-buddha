import { CLAUDE_GENERATION_SETTINGS, koreanDateAt, type SeriesIdea } from '@buddha/shared';
import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { readDraftCategories } from './draft-admission.js';
import { lockReleaseSettings } from './release-settings.js';
import { latestAdminRevocation } from './role-boundary.js';
import {
  calendarEvents as events,
  profiles,
  categories as categoryRows,
  seriesPlans,
  seriesPlanInputs,
  seriesIdeas,
  seriesPlanApprovals as approvals,
  themes,
} from './schema/index.js';
import { clockTimestamp, lockAdminRoles } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** A weekly plan can wait for its one call until the next one takes its place. */
export function weeklyPlanReplaced(scheduledAt: Date, now: Date) {
  return now.getTime() - scheduledAt.getTime() >= 7 * 86_400_000;
}

// Approval and revocation lock the source before the grant. Recheck the
// exact version and hold both through reservation, never across a request.
export async function loadSeriesPlanInput(tx: Tx, runId: string, trigger: 'manual' | 'scheduled') {
  const [plan] = await tx
    .select({
      slot: seriesPlans.scheduledAt,
      created: seriesPlans.createdAt,
      until: seriesPlans.until,
      categoryId: seriesPlans.categoryId,
      themeId: seriesPlans.themeId,
      themeName: seriesPlans.themeName,
      grant: seriesPlans.themeApprovalId,
      requester: seriesPlans.requestedBy,
    })
    .from(seriesPlans)
    .where(eq(seriesPlans.id, runId));
  if (!plan || (trigger === 'scheduled') !== (plan.slot !== null)) return null;
  if (trigger === 'manual' && (!plan.grant || !plan.requester || !plan.themeId || !plan.themeName))
    return null;
  if (plan.requester) {
    await lockAdminRoles(tx, 'shared');
    const [actor] = await tx
      .select({ role: profiles.role })
      .from(profiles)
      .where(and(eq(profiles.userId, plan.requester), isNull(profiles.closedAt)));
    const revoked = await latestAdminRevocation(tx, plan.requester);
    if (actor?.role !== 'admin' || (revoked && revoked >= plan.created)) return null;
  }
  const start = plan.slot ?? plan.created;
  const names = await tx
    .select({ id: approvals.id, name: themes.name })
    .from(themes)
    .innerJoin(
      approvals,
      and(
        eq(approvals.kind, 'theme'),
        eq(approvals.targetId, themes.id),
        eq(approvals.updatedAt, themes.updatedAt),
        eq(approvals.title, themes.name),
        isNull(approvals.revokedAt),
      ),
    )
    .where(
      plan.grant && plan.themeId && plan.themeName
        ? and(
            eq(approvals.id, plan.grant),
            eq(themes.id, plan.themeId),
            eq(themes.name, plan.themeName),
          )
        : undefined,
    )
    .orderBy(desc(approvals.createdAt), asc(themes.id))
    .limit(12)
    .for('share');
  if (plan.grant && names.length !== 1) return null;
  // Pin eligible leaves and their parents in the same order as category
  // administration. Recheck after any wait and ignore newly eligible leaves
  // whose parent we did not lock.
  const candidates = (await readDraftCategories(tx))
    .filter((row) => plan.categoryId === null || row.id === plan.categoryId)
    .map((row) => row.id);
  const parents = tx
    .select({ id: categoryRows.parentId })
    .from(categoryRows)
    .where(inArray(categoryRows.id, candidates));
  const locked = await tx
    .select({ id: categoryRows.id })
    .from(categoryRows)
    .where(sql`${inArray(categoryRows.id, candidates)} or ${categoryRows.id} in (${parents})`)
    .orderBy(sql`${categoryRows.parentId} nulls first`, asc(categoryRows.id))
    .for('share');
  const pinned = new Set(locked.map((row) => row.id));
  const categories = (await readDraftCategories(tx)).filter(
    (row) => pinned.has(row.id) && candidates.includes(row.id),
  );
  const calendar = await tx
    .select({
      id: approvals.id,
      title: events.title,
      startsAt: events.startsAt,
      endsAt: events.endsAt,
    })
    .from(events)
    .innerJoin(
      approvals,
      and(
        eq(approvals.kind, 'event'),
        eq(approvals.targetId, events.id),
        eq(approvals.updatedAt, events.updatedAt),
        eq(approvals.title, events.title),
        eq(approvals.startsAt, events.startsAt),
        eq(approvals.endsAt, events.endsAt),
        isNull(approvals.revokedAt),
      ),
    )
    .where(
      and(
        isNull(events.cancelledAt),
        inArray(
          events.categoryId,
          categories.map((row) => row.id),
        ),
        lt(events.startsAt, plan.until),
        gt(events.endsAt, await clockTimestamp(tx)),
      ),
    )
    .orderBy(asc(events.startsAt), asc(events.id))
    .limit(30)
    .for('share');
  // A cap or the switch can change during any source lock wait. Pin the
  // settings before taking the admission timestamp and reading them.
  const keys = Object.values(CLAUDE_GENERATION_SETTINGS).map((setting) => setting.key);
  await lockReleaseSettings(tx, keys, 'read');
  const now = await clockTimestamp(tx);
  const through = koreanDateAt(plan.until.getTime() - 86_400_000);
  const expired = plan.slot ? weeklyPlanReplaced(plan.slot, now) : now >= plan.until;
  if (start > now || expired || koreanDateAt(now) > through) return null;
  const current = calendar.filter((row) => row.endsAt > now);
  return {
    categories,
    firstDate: koreanDateAt(now),
    through,
    themes: names.map((row) => row.name),
    events: current.map(({ title, startsAt, endsAt }) => ({
      title,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
    })),
    approvalIds: [...names, ...current].map((row) => row.id),
  };
}

export async function recordSeriesPlanInputs(tx: Tx, runId: string, approvalIds: string[]) {
  if (approvalIds.length)
    await tx
      .insert(seriesPlanInputs)
      .values(approvalIds.map((approvalId) => ({ planId: runId, approvalId })));
}

// Only validated suggestions, in the same transaction as usage accounting.
// This path has no access to the activation or occurrence writers.
export async function saveSeriesIdeas(tx: Tx, runId: string, ideas: SeriesIdea[]) {
  await tx.insert(seriesIdeas).values(ideas.map((suggestion) => ({ planId: runId, suggestion })));
}
