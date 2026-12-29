import { Inject, Injectable } from '@nestjs/common';
import { readCategorySelectability, readDraftCategories, schema, type Db } from '@buddha/db';
import { koreanDateAt } from '@buddha/shared';
import type {
  DecideSeriesPlanInputBody,
  RequestSeriesPlanBody,
  SeriesPlan,
  SeriesPlanInput,
  SeriesPlans,
  WithoutExpectedAccount,
} from '@buddha/shared';
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, or, type SQL } from 'drizzle-orm';
import { AppError } from '../common/errors/app-error.js';
import { clockTimestamp } from '../infra/db/clock.js';
import { DB } from '../infra/db/db.provider.js';
import { requireAdmin } from '../issues/issue-triage.service.js';
import { MarketJobs } from '../jobs/market-jobs.service.js';
import { fieldError } from '../markets/market-item-rules.js';
import { decideSeriesPlanInput, readSeriesPlanInputs } from './series-plan-inputs.js';

const {
  adminActions,
  claudeRuns,
  seriesIdeas: ideas,
  seriesPlans: plans,
  seriesPlanApprovals: approvals,
  themes,
} = schema;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Request = WithoutExpectedAccount<RequestSeriesPlanBody>;
const RECENT_MANUAL = 20;
// A request may take four minutes. Stop fast polling an abandoned
// reservation without releasing its possible charge or replaying it.
const RUN_WINDOW_MS = 5 * 60_000;

// A full target day must remain. The final eligible date in the worker
// is koreanDateAt(until - 24h), regardless of the time of day of the slot.
function minimumUntil(now: Date) {
  return new Date(koreanDateAt(now.getTime() + 86_400_000) + 'T00:00:00+09:00');
}

// A weekly plan can wait for its one call until the next one takes its place.
function replaced(scheduledAt: Date | null, now: Date) {
  return scheduledAt !== null && now.getTime() - scheduledAt.getTime() >= 7 * 86_400_000;
}

// Select plans before grouping their suggestions. The history limit applies to plans
// and the presence of one undecided suggestion keeps every sibling visible.
async function readPlans(tx: Tx, viewer: string, where: SQL) {
  const now = await clockTimestamp(tx);
  const rows = await tx
    .select({
      plan: plans,
      status: claudeRuns.status,
      startedAt: claudeRuns.startedAt,
      idea: ideas,
      approvedTheme: themes.id,
    })
    .from(plans)
    .leftJoin(claudeRuns, eq(claudeRuns.id, plans.id))
    .leftJoin(ideas, eq(ideas.planId, plans.id))
    .leftJoin(
      approvals,
      and(
        eq(approvals.id, plans.themeApprovalId),
        eq(approvals.kind, 'theme'),
        eq(approvals.targetId, plans.themeId),
        eq(approvals.title, plans.themeName),
        isNull(approvals.revokedAt),
      ),
    )
    .leftJoin(
      themes,
      and(
        eq(themes.id, approvals.targetId),
        eq(themes.updatedAt, approvals.updatedAt),
        eq(themes.name, approvals.title),
      ),
    )
    .where(where)
    .orderBy(desc(plans.scheduledAt), desc(plans.createdAt), desc(plans.id), asc(ideas.id));
  const result = new Map<string, SeriesPlan>();
  for (const { plan, status, startedAt, idea, approvedTheme } of rows) {
    let value = result.get(plan.id);
    if (!value) {
      value = {
        id: plan.id,
        requestId: plan.requestedBy === viewer ? plan.requestId : null,
        createdAt: plan.createdAt.toISOString(),
        scheduledAt: plan.scheduledAt?.toISOString() ?? null,
        until: plan.until.toISOString(),
        themeId: plan.themeId,
        themeApprovalId: plan.themeApprovalId,
        themeName: plan.themeName,
        categoryId: plan.categoryId,
        schedule: plan.schedule,
        status:
          (status === 'running' &&
            startedAt &&
            now.getTime() - startedAt.getTime() >= RUN_WINDOW_MS) ||
          (status === null && (plan.until < minimumUntil(now) || replaced(plan.scheduledAt, now)))
            ? 'unavailable'
            : (status ?? (plan.themeId && !approvedTheme ? 'invalid_input' : 'queued')),
        ideas: [],
      };
      result.set(plan.id, value);
    }
    if (idea) {
      value.ideas.push({
        id: idea.id,
        suggestion: idea.suggestion,
        dismissed: idea.dismissedAt !== null,
        seriesId: idea.seriesId,
      });
    }
  }
  return [...result.values()];
}

async function readPlan(tx: Tx, adminId: string, id: string) {
  const [plan] = await readPlans(tx, adminId, eq(plans.id, id));
  if (!plan) throw new AppError('NOT_FOUND', { message: 'Series plan not found' });
  return plan;
}

// Dismissal and conversion to a draft series share this lock. A loser sees
// the winner's committed decision before it can create a series or an audit row.
export async function lockSeriesIdea(tx: Tx, id: string) {
  const [row] = await tx
    .select({ idea: ideas, categoryId: plans.categoryId, themeId: plans.themeId })
    .from(ideas)
    .innerJoin(plans, eq(ideas.planId, plans.id))
    .where(eq(ideas.id, id))
    .for('update', { of: ideas });
  if (!row) throw new AppError('NOT_FOUND', { message: 'Series suggestion not found' });
  if (row.idea.decidedBy !== null)
    throw new AppError('SERIES_CONFLICT', { message: 'The suggestion was already decided' });
  return row;
}

async function requestPlan(tx: Tx, adminId: string, fields: Request) {
  const { requestId, themeId, categoryId, themeApprovalId } = fields;
  const replay = async () => {
    const [saved] = await tx
      .select({
        id: plans.id,
        themeId: plans.themeId,
        themeApprovalId: plans.themeApprovalId,
        categoryId: plans.categoryId,
      })
      .from(plans)
      .where(and(eq(plans.requestedBy, adminId), eq(plans.requestId, requestId)));
    if (
      saved &&
      (saved.categoryId !== categoryId ||
        saved.themeId !== themeId ||
        saved.themeApprovalId !== themeApprovalId)
    )
      throw new AppError('SERIES_CONFLICT', { message: 'This request ID has different inputs' });
    return saved;
  };
  const saved = await replay();
  if (!saved) {
    // Lock the parent and leaf in category-admin order before checking eligibility.
    const category = await readCategorySelectability(tx, categoryId);
    if (!category.found) throw new AppError('NOT_FOUND', { message: 'Category not found' });
    if (category.reason || !(await readDraftCategories(tx)).some((c) => c.id === categoryId))
      throw fieldError('categoryId', 'Category unavailable', 'Automatic generation is not allowed');
  }
  // Replays also wait for an in-flight edit or revocation. readPlan returns the
  // original snapshot but marks an unadmitted stale request invalid_input.
  const [theme] = await tx
    .select({ name: themes.name, updatedAt: themes.updatedAt })
    .from(themes)
    .where(eq(themes.id, themeId))
    .for('share');
  if (!theme) throw new AppError('NOT_FOUND', { message: 'Theme not found' });
  if (saved) return saved.id;
  const [grant] = await tx
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.id, themeApprovalId),
        eq(approvals.kind, 'theme'),
        eq(approvals.targetId, themeId),
        eq(approvals.title, theme.name),
        eq(approvals.updatedAt, theme.updatedAt),
        isNull(approvals.revokedAt),
      ),
    )
    .for('share');
  if (!grant)
    throw new AppError('SERIES_CONFLICT', { message: 'Confirm the current theme name first' });

  const now = await clockTimestamp(tx);
  const [created] = await tx
    .insert(plans)
    .values({
      ...fields,
      requestedBy: adminId,
      themeName: theme.name,
      createdAt: now,
      until: new Date(now.getTime() + 14 * 86_400_000),
    })
    .onConflictDoNothing({ target: [plans.requestedBy, plans.requestId] })
    .returning({ id: plans.id });
  if (!created) {
    // A concurrent request committed first. Recheck the same key and arguments.
    const winner = await replay();
    if (!winner) throw new AppError('INTERNAL');
    return winner.id;
  }
  await tx.insert(adminActions).values({
    adminId,
    type: 'series_plan_request',
    targetType: 'series_plan',
    targetId: created.id,
    payload: { themeId, themeApprovalId, categoryId },
    createdAt: now,
  });
  return created.id;
}

@Injectable()
export class SeriesPlansService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: MarketJobs,
  ) {}

  list(adminId: string): Promise<SeriesPlans> {
    return this.db.transaction(
      async (tx) => {
        const now = await clockTimestamp(tx);
        const latest = tx
          .select({ id: plans.id })
          .from(plans)
          .where(isNotNull(plans.scheduledAt))
          .orderBy(desc(plans.scheduledAt))
          .limit(1);
        const recent = tx
          .select({ id: plans.id })
          .from(plans)
          .where(isNull(plans.scheduledAt))
          .orderBy(desc(plans.createdAt), desc(plans.id))
          .limit(RECENT_MANUAL);
        const undecided = tx
          .select({ id: ideas.planId })
          .from(ideas)
          .where(isNull(ideas.decidedBy));
        const rows = await readPlans(
          tx,
          adminId,
          or(
            inArray(plans.id, latest),
            inArray(plans.id, recent),
            inArray(plans.id, undecided),
            and(
              isNull(claudeRuns.status),
              gte(plans.until, minimumUntil(now)),
              or(isNull(plans.themeId), isNotNull(themes.id)),
            ),
            and(
              eq(claudeRuns.status, 'running'),
              gt(claudeRuns.startedAt, new Date(now.getTime() - RUN_WINDOW_MS)),
            ),
          )!,
        );
        const [weekly, ...previous] = rows.filter((row) => row.scheduledAt !== null);
        return {
          accountId: adminId,
          inputs: await readSeriesPlanInputs(tx),
          weekly: weekly ?? null,
          previous,
          manual: rows.filter((row) => row.scheduledAt === null),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  decideInput(
    adminId: string,
    fields: WithoutExpectedAccount<DecideSeriesPlanInputBody>,
  ): Promise<SeriesPlanInput> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      return decideSeriesPlanInput(tx, adminId, fields);
    });
  }

  async request(adminId: string, fields: Request): Promise<SeriesPlan> {
    const plan = await this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      const id = await requestPlan(tx, adminId, fields);
      return readPlan(tx, adminId, id);
    });
    if (plan.status === 'queued') {
      try {
        await this.jobs.enqueueSeriesPlan(plan.id);
      } catch {
        // The request and its snapshot are durable. Only its owner can replay this key.
        throw new AppError('INTERNAL', { message: 'Could not queue the series plan' });
      }
    }
    return plan;
  }

  dismiss(adminId: string, id: string): Promise<SeriesPlan> {
    return this.db.transaction(async (tx) => {
      await requireAdmin(tx, adminId);
      const { idea } = await lockSeriesIdea(tx, id);
      const now = await clockTimestamp(tx);
      await tx.update(ideas).set({ decidedBy: adminId, dismissedAt: now }).where(eq(ideas.id, id));
      await tx.insert(adminActions).values({
        adminId,
        type: 'series_idea_dismiss',
        targetType: 'series_idea',
        targetId: id,
        payload: { planId: idea.planId },
        createdAt: now,
      });
      return readPlan(tx, adminId, idea.planId);
    });
  }
}
