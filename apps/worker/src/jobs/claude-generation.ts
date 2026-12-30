import { randomUUID } from 'node:crypto';
import {
  claimClaudeRetry,
  claudeCallsStopped,
  clockTimestamp,
  enqueueAdminAlert,
  enqueueGenerationFailure,
  URGENT_DRAFT_VERSION_SUFFIX,
  getReleaseSettings,
  loadSemanticInput,
  loadSeriesPlanInput,
  recordSeriesPlanInputs,
  saveSeriesIdeas,
  lockArticleApprovals,
  lockSemanticSettlement,
  planIssueDraft,
  readArticleReceipt,
  reserveIssueDraft,
  settleClaudeOutage,
  finishIssueDraft,
  draftSlotAvailable,
  type DraftObservation,
  type DraftPlan,
  type DraftDeferral,
  readAutoGenerationCategories,
  schema,
  type Db,
} from '@buddha/db';
import {
  CLAUDE_GENERATION_SETTINGS,
  RELEASE_SETTINGS,
  type ClaudeGenerationJobData,
} from '@buddha/shared';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import * as z from 'zod';
import {
  ARTICLE_PROMPT_VERSION,
  classificationSchema,
  DRAFT_PROMPT_VERSION,
  prepareArticleClassification,
  prepareSemanticValidation,
  prepareIssueDraft,
  SEMANTIC_PROMPT_VERSION,
  WEEKLY_PROMPT_VERSION,
  prepareWeeklyPlan,
  type ClassificationInput,
  type ClassificationResult,
  type ClaudeKind,
  type ClaudeModel,
  type ClaudeReply,
  type PreparedRequest,
} from './claude-provider.js';

export type { ClassificationInput } from './claude-provider.js';

const runs = schema.claudeRuns;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Status = typeof runs.$inferSelect.status;
type Options = {
  apiKey?: string | undefined;
  fake: boolean;
  /** Aborts an unanswered call and refuses new ones once the worker can wait no longer. */
  signal?: AbortSignal | undefined;
  /** Whether an outage already keeps others waiting, whose turn to try again comes first. */
  behind?: () => boolean;
};
// One approval for the article and one per candidate, even when a feed occurs twice.
const articleTaskSchema = z
  .object({ article: classificationSchema, approvalIds: z.array(z.uuid()) })
  .refine(({ article, approvalIds }) => approvalIds.length === article.candidates.length + 1);
// Even invalid article tasks retain the slot check and cannot become a category job.
type ArticleTask = (
  z.infer<typeof articleTaskSchema> | { article: null; approvalIds: readonly [] }
) & {
  itemId: string;
  active: (() => boolean) | undefined;
  urgentRequest: boolean;
};
type RunInput = { runId: string; kind: ClaudeKind; trigger: 'manual' | 'scheduled' };
type RunResult = {
  runId: string;
  status: Status;
  classification?: ClassificationResult;
  /** Of a refused draft: whether a cap is used up, rather than too small for this one. */
  exhausted?: boolean;
};
type DraftTask = { observation: DraftObservation; active: () => boolean; urgentRequest: boolean };
const deferred = { status: 'deferred' } as const;
type Deferred = typeof deferred & { scope?: DraftDeferral };
const stopScan = { ...deferred, scope: 'scan' } as const;
type ArticleResult = RunResult | ({ runId: string } & Deferred);
const USD_E7 = 10_000_000n;
const centsToUnits = (usd: number) => BigInt(Math.round(usd * 100)) * (USD_E7 / 100n);

// Standard, global, uncached Messages calls only. Prices are in 10^-7 USD per token.
// The long-context Haiku tier prices *both* sides of an entire call (#432, ADR-0237).
export function claudeCostUsdE7(model: ClaudeModel, inputTokens: number, outputTokens: number) {
  const [input, output] =
    model === 'claude-opus-5-5'
      ? ([40n, 200n] as const)
      : inputTokens > 100_000
        ? ([5n, 25n] as const)
        : ([1n, 5n] as const);
  return BigInt(inputTokens) * input + BigInt(outputTokens) * output;
}

// Articles arrive all day. Past this part of the daily cap the cheap model sorts them, so that
// drafts, reviews and the weekly plan still find money left.
export const CLASSIFICATION_DAILY_PERCENT = 60n;

/** Whether one more Opus classification stays within the share of a daily cap kept for them. */
export function classificationFitsShare(spent: bigint, needed: bigint, dailyCap: bigint) {
  return (spent + needed) * 100n <= dailyCap * CLASSIFICATION_DAILY_PERCENT;
}

// Budget belongs to the KST date of admission, even if the answer arrives after midnight.
// Seoul has no DST. Exclude future periods when settling a previous period's call.
export function claudePeriods(at: Date) {
  const local = new Date(at.getTime() + 9 * 3_600_000).toISOString();
  const day = local.slice(0, 10);
  const month = day.slice(0, 7);
  const startDay = new Date(day + 'T00:00:00+09:00');
  const startMonth = new Date(month + '-01T00:00:00+09:00');
  const endDay = new Date(startDay.getTime() + 86_400_000);
  const endMonth = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 1, -9));
  return { day, month, startDay, endDay, startMonth, endMonth };
}

type Budget = { at: Date; fake: boolean; daily: bigint | null; monthly: bigint | null };

// What a run counts for: its settled cost, else everything it reserved.
const spend = sql`coalesce(${runs.costUsdE7}, ${runs.reservedUsdE7})`;

async function lockBudget(tx: Tx) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`);
}

// The caps that `needed` more would break. Admission and settlement hold the same short lock. An
// unanswered request must never become "free" through a timeout, a lost Redis acknowledgement or
// a worker dying after COMMIT.
async function brokenCaps(tx: Tx, budget: Budget, needed: bigint) {
  const { day, month, startDay, endDay, startMonth, endMonth } = claudePeriods(budget.at);
  const [total] = await tx
    .select({
      daily: sql<string>`coalesce(sum(${spend}) filter (where ${runs.startedAt} >= ${startDay.toISOString()}::timestamptz
      and ${runs.startedAt} < ${endDay.toISOString()}::timestamptz), 0)::text`,
      monthly: sql<string>`coalesce(sum(${spend}), 0)::text`,
    })
    .from(runs)
    .where(
      and(
        eq(runs.fake, budget.fake),
        gte(runs.startedAt, startMonth),
        lt(runs.startedAt, endMonth),
        sql`${runs.reservedUsdE7} > 0`,
      ),
    );
  return (
    [
      ['daily', day],
      ['monthly', month],
    ] as const
  ).flatMap(([period, key]) => {
    const spent = BigInt(total![period]);
    const limit = budget[period];
    // An admin can clear a cap during the call. Reserve the worst case before dispatch, and at
    // settlement signal an exact hit immediately.
    if (limit === null || (spent < limit && spent + needed <= limit)) return [];
    const reason = spent >= limit ? ('reached' as const) : ('insufficient_headroom' as const);
    return [{ period, key, limit, reason }];
  });
}

type BrokenCaps = Awaited<ReturnType<typeof brokenCaps>>;

async function alertBudget(tx: Tx, budget: Budget, broken: BrokenCaps) {
  for (const { period, key, limit, reason } of broken) {
    await enqueueAdminAlert(tx, {
      type: 'claude_budget_limit',
      // A declined reservation must not mask a later hit or a new limit in the same period.
      eventKey: [
        'claude',
        budget.fake ? 'fake' : 'live',
        period,
        key,
        limit.toString(),
        reason,
      ].join(':'),
      urgency: 'regular',
      params: {
        period,
        periodStart: key,
        limitUsd: Number(limit / 100_000n) / 100,
        reason,
        fake: budget.fake,
      },
      // Simulated runs exercise the outbox but never trigger email.
      ...(budget.fake ? { recipients: [] } : {}),
    });
  }
}

// A refused draft leaves a run without its issue, so a second one would say nothing new. The
// refusals of a day share one until another draft starts, however many scans try.
async function refusedDraft(tx: Tx, { at, fake }: Budget) {
  const [latest] = await tx
    .select({ runId: runs.id, status: runs.status })
    .from(runs)
    .where(
      and(
        eq(runs.fake, fake),
        eq(runs.kind, 'draft'),
        gte(runs.startedAt, claudePeriods(at).startDay),
      ),
    )
    .orderBy(desc(runs.startedAt), desc(runs.id))
    .limit(1);
  return latest?.status === 'budget_blocked' ? latest : undefined;
}

async function classificationSpend(tx: Tx, { at, fake }: Budget) {
  const { startDay, endDay } = claudePeriods(at);
  const [total] = await tx
    .select({ spent: sql<string>`coalesce(sum(${spend}), 0)::text` })
    .from(runs)
    .where(
      and(
        eq(runs.fake, fake),
        eq(runs.kind, 'classification'),
        gte(runs.startedAt, startDay),
        lt(runs.startedAt, endDay),
        sql`${runs.reservedUsdE7} > 0`,
      ),
    );
  return BigInt(total!.spent);
}

async function admit(
  tx: Tx,
  input: RunInput,
  options: Options,
  task?: ArticleTask,
  drafting?: DraftTask,
): Promise<
  | Omit<RunResult, 'classification'>
  | Deferred
  | {
      model: ClaudeModel;
      semantic: boolean;
      send: PreparedRequest['send'];
      budget: Budget;
    }
> {
  // A slot can expire while queued for the spend or source locks. Leave the
  // article without a receipt so the next scan can submit a fresh body.
  const inactive = () => task?.active?.() === false || drafting?.active() === false;
  await lockBudget(tx);
  if (inactive()) return deferred;
  // An article keeps its latest receipt until that allows another attempt. Every other job
  // runs once under its own id.
  const receipt = task && (await readArticleReceipt(tx, task.itemId));
  if (receipt && !receipt.retry) return { runId: receipt.id, status: receipt.status };
  if (!task) {
    const [previous] = await tx
      .select({ status: runs.status })
      .from(runs)
      .where(eq(runs.id, input.runId));
    if (previous) return { runId: input.runId, status: previous.status };
  }
  // Leave the run unclaimed, so a retry or a new request can still use it.
  if (options.signal?.aborted) throw new Error('generation_stopping');
  let plan: DraftPlan | null = null;
  if (drafting) {
    const result = await planIssueDraft(tx, drafting.observation, options.fake);
    if (inactive()) return stopScan;
    if (typeof result === 'string') return { ...deferred, scope: result };
    plan = result;
  }
  const weekly =
    input.kind === 'weekly' ? await loadSeriesPlanInput(tx, input.runId, input.trigger) : null;
  // A draft's source, category and issue waits are over, and its five
  // settings are pinned. Decide authorization only now, before reserving.
  const at = await clockTimestamp(tx);
  const { enabled, model, dailyUsd, monthlyUsd } = CLAUDE_GENERATION_SETTINGS;
  const [on, selected, day, month] = await getReleaseSettings<boolean | string | number>(
    tx,
    RELEASE_SETTINGS,
    [enabled, model, dailyUsd, monthlyUsd],
  );
  const configured = selected?.status === 'approved' ? model.schema.parse(selected.value) : null;
  let chosen = configured && input.kind !== 'classification' ? 'claude-opus-5-5' : configured;
  const semantic = input.kind === 'validation' && input.trigger === 'manual';
  const base = {
    id: input.runId,
    kind: input.kind,
    trigger: input.trigger,
    itemId: task?.itemId ?? null,
    fake: options.fake,
    promptVersion:
      input.kind === 'weekly'
        ? WEEKLY_PROMPT_VERSION
        : drafting
          ? DRAFT_PROMPT_VERSION +
            (drafting.urgentRequest || plan?.urgent ? URGENT_DRAFT_VERSION_SUFFIX : '')
          : input.kind === 'validation'
            ? SEMANTIC_PROMPT_VERSION
            : ARTICLE_PROMPT_VERSION,
    startedAt: at,
  };
  async function skip(
    status: Extract<Status, 'disabled' | 'no_categories' | 'invalid_input' | 'budget_blocked'>,
  ) {
    if (inactive()) return deferred;
    await tx.insert(runs).values({
      ...base,
      model: chosen,
      status,
      reservedUsdE7: 0n,
      costUsdE7: 0n,
      finishedAt: at,
    });
    return { runId: input.runId, status };
  }
  // A generic queue message has neither a fresh body nor a grant, so it can
  // never spend money on a classification or a draft.
  if (!task && !drafting && !weekly && !semantic) return skip('invalid_input');
  if (
    !(options.fake || options.apiKey?.trim()) ||
    on?.status !== 'approved' ||
    on.value !== true ||
    !chosen ||
    day?.status !== 'approved' ||
    month?.status !== 'approved' ||
    typeof day.value !== 'number' ||
    typeof month.value !== 'number'
  )
    return drafting ? stopScan : skip('disabled');

  // Revocation while waiting on the spend lock must stop dispatch. Hold the sources
  // through reservation, never across the provider call.
  if (
    task?.article === null ||
    (task && !(await lockArticleApprovals(tx, task.approvalIds, task.itemId)))
  )
    return skip('invalid_input');
  if (inactive()) return deferred;

  let request: PreparedRequest | null;
  // Only a classification can use either model, so only it is prepared again.
  let classify: ((sorter: ClaudeModel) => PreparedRequest | null) | null = null;
  if (weekly) {
    const { categories, firstDate, through, themes, events } = weekly;
    if (!categories.length) return skip('no_categories');
    request = prepareWeeklyPlan({ categories, firstDate, through, themes, events });
  } else if (plan) {
    request = prepareIssueDraft(plan, plan.evidence);
  } else if (task) {
    const { article } = task;
    const categories = (await readAutoGenerationCategories(tx)).map(({ id, slug }) => ({
      id,
      slug,
    }));
    if (!categories.length) return skip('no_categories');
    classify = (sorter) => prepareArticleClassification({ model: sorter, categories }, article);
    request = classify(chosen);
  } else {
    // A manual validation is never a category job. Recheck consent and the
    // stored version under the market lock, held only through reservation.
    const vetted = await loadSemanticInput(tx, input.runId);
    request = vetted && prepareSemanticValidation(vetted);
  }
  if (!request) return drafting ? { ...deferred, scope: 'observation' } : skip('invalid_input');

  const budget: Budget = {
    // A market or source lock may have put admission in the next KST day.
    at: await clockTimestamp(tx),
    fake: options.fake,
    daily: centsToUnits(day.value),
    monthly: centsToUnits(month.value),
  };
  // During an outage no scheduled call starts. A check or a plan that an admin asks for still
  // may, so a repaired key can be tried at once. The weekly plan stays unclaimed for a later day.
  const scheduled = input.trigger === 'scheduled';
  if (scheduled && (await claudeCallsStopped(tx, budget.at, options.fake, options.behind?.())))
    return stopScan;
  // The tokenizer is the provider's, so reserve the most this request can be charged.
  let reservedUsdE7 = claudeCostUsdE7(chosen, request.maxInputTokens, request.maxOutputTokens);
  if (classify && chosen === 'claude-opus-5-5') {
    // Sort with the cheap model past the share of the day, and when only that still fits.
    const spent = await classificationSpend(tx, budget);
    if (
      !classificationFitsShare(spent, reservedUsdE7, centsToUnits(day.value)) ||
      (await brokenCaps(tx, budget, reservedUsdE7)).length
    ) {
      chosen = 'claude-haiku-5-5';
      request = classify(chosen);
      if (!request) return skip('invalid_input');
      reservedUsdE7 = claudeCostUsdE7(chosen, request.maxInputTokens, request.maxOutputTokens);
    }
  }
  if (plan && !(await draftSlotAvailable(tx, budget.at, options.fake))) return stopScan;
  const broken = await brokenCaps(tx, budget, reservedUsdE7);
  await alertBudget(tx, budget, broken);
  if (broken.length) {
    // An article that waits for money keeps the receipt that says so.
    if (receipt?.status === 'budget_blocked') return { runId: receipt.id, status: receipt.status };
    if (!plan) return skip('budget_blocked');
    const refusal = (await refusedDraft(tx, budget)) ?? (await skip('budget_blocked'));
    if (refusal.status === 'deferred') return refusal;
    return { ...refusal, exhausted: broken.some(({ reason }) => reason === 'reached') };
  }
  if (inactive()) return deferred;
  if (scheduled) await claimClaudeRetry(tx, budget.at, options.fake);
  await tx.insert(runs).values({
    ...base,
    model: chosen,
    trigger: plan?.requested ? 'manual' : base.trigger,
    startedAt: budget.at,
    status: 'running',
    reservedUsdE7,
  });
  if (plan) await reserveIssueDraft(tx, input.runId, plan);
  if (weekly) await recordSeriesPlanInputs(tx, input.runId, weekly.approvalIds);
  return { model: chosen, semantic, send: request.send, budget };
}

/** One logical run per UUID, across all worker replicas. Redis sees only an id and a status. */
export async function runClaudeGeneration(
  db: Db,
  input: ClaudeGenerationJobData,
  options: Options,
): Promise<{ runId: string; status: ArticleResult['status'] }> {
  const { runId, status } = await run(db, input, options);
  return { runId, status };
}

/** Only the collector supplies this separately approved, in-memory task. An article that already
 * has its receipt returns that one, without reconstructing any suggestions from persisted data. */
export function runArticleClassification(
  db: Db,
  itemId: string,
  options: Options,
  article: ClassificationInput,
  approvalIds: readonly string[],
  active?: () => boolean,
  urgentRequest = false,
): Promise<ArticleResult> {
  // Project and copy the complete approved input before the first asynchronous wait.
  const snapshot = articleTaskSchema.safeParse({ article, approvalIds }).data;
  const task: ArticleTask = {
    ...(snapshot ?? { article: null, approvalIds: [] }),
    itemId,
    active,
    urgentRequest,
  };
  const input = { runId: randomUUID(), kind: 'classification', trigger: 'scheduled' } as const;
  return run(db, input, options, task);
}

// Like classification, this path exists only for an in-memory feed observation.
// A queue message cannot supply a prompt, a draft candidate or article data.
export function runIssueDraft(
  db: Db,
  runId: string,
  options: Options,
  observation: DraftObservation,
  active: () => boolean,
  urgentRequest = false,
): Promise<ArticleResult> {
  const drafting = {
    urgentRequest,
    observation: { ...observation, observedAt: new Date(observation.observedAt) },
    active,
  };
  return run(db, { runId, kind: 'draft', trigger: 'scheduled' }, options, undefined, drafting);
}

async function run(
  db: Db,
  input: RunInput,
  options: Options,
  task?: ArticleTask,
  drafting?: DraftTask,
): Promise<ArticleResult> {
  const { runId, kind, trigger } = input;
  const decision = await db.transaction((tx) =>
    admit(tx, { runId, kind, trigger }, options, task, drafting),
  );
  if ('status' in decision) return { runId, ...decision };
  const { model, semantic, send, budget } = decision;
  // No transaction, lock or DB connection is held across a network call.
  let reply: ClaudeReply;
  try {
    reply = await send(options);
  } catch {
    reply = { status: 'provider_error', failure: 'network' };
  }
  const usage =
    reply.status === 'provider_error'
      ? // Null is an unknown cost, which counts as the whole reservation.
        { failure: reply.failure, costUsdE7: reply.unbilled ? 0n : null }
      : {
          inputTokens: reply.inputTokens,
          outputTokens: reply.outputTokens,
          costUsdE7: claudeCostUsdE7(model, reply.inputTokens, reply.outputTokens),
          result: reply.status === 'succeeded' ? { categoryIds: reply.result.categoryIds } : null,
          ...(semantic &&
            reply.status === 'succeeded' && { semanticWarnings: reply.semanticWarnings }),
        };
  let status = reply.status;
  const candidate = reply.status === 'succeeded' ? reply.draft : undefined;
  const matches =
    task && reply.status === 'succeeded' && reply.classification
      ? {
          articleApprovalId: task.approvalIds[0]!,
          matchedIssueId: reply.classification.issueId,
          matchedMarketId: reply.classification.marketId,
          articleStage: reply.classification.stage,
          articleResultKnown: reply.classification.resultKnown,
          sameQuestionMarketId: reply.classification.sameQuestionMarketId,
        }
      : {};
  await db.transaction(async (tx) => {
    await lockBudget(tx);
    if (semantic) await lockSemanticSettlement(tx, runId);
    // Recovery may have given this run up as abandoned before the answer came.
    const [current] = await tx.select({ status: runs.status }).from(runs).where(eq(runs.id, runId));
    if (current?.status !== 'running') {
      status = 'provider_error';
      return;
    }
    if (kind === 'weekly' && reply.status === 'succeeded') {
      if (reply.ideas?.length) await saveSeriesIdeas(tx, runId, reply.ideas);
      else status = 'invalid_response';
    }
    if (drafting) {
      const saved = await finishIssueDraft(tx, runId, candidate);
      if (!saved && status === 'succeeded') status = 'invalid_response';
    }
    const finishedAt = await clockTimestamp(tx);
    await tx
      .update(runs)
      .set({
        ...usage,
        ...matches,
        status,
        ...(status === 'invalid_response' && { result: null }),
        finishedAt,
      })
      .where(eq(runs.id, runId));
    const scheduled = trigger === 'scheduled';
    const outage = await settleClaudeOutage(tx, {
      fake: budget.fake,
      startedAt: budget.at,
      finishedAt,
      failure: reply.status === 'provider_error' ? reply.failure : null,
      scheduled,
    });
    // The charge belongs to the original period. Other work may have been admitted under a
    // new cap while the provider was answering, so alert against the current approved caps.
    const { dailyUsd, monthlyUsd } = CLAUDE_GENERATION_SETTINGS;
    const [day, month] = await getReleaseSettings(tx, RELEASE_SETTINGS, [dailyUsd, monthlyUsd]);
    const nowBudget = {
      at: budget.at,
      fake: budget.fake,
      daily: day?.status === 'approved' ? centsToUnits(day.value) : null,
      monthly: month?.status === 'approved' ? centsToUnits(month.value) : null,
    };
    const broken = await brokenCaps(tx, nowBudget, 0n);
    if (broken.length > 0) {
      // A savepoint, so that a failed alert undoes neither the paid result nor its cost. The next
      // call over the cap writes the same alert.
      try {
        await tx.transaction((savepoint) => alertBudget(savepoint, nowBudget, broken));
      } catch {
        // Never log an exception containing recipient data.
        console.warn('Claude budget alert could not be recorded');
      }
    }
    // The one alert of an outage stands for all the articles and drafts that wait for its end.
    // A weekly plan has had its only call.
    const covered = outage && scheduled && kind !== 'weekly' && status === 'provider_error';
    if (
      !budget.fake &&
      !covered &&
      (status === 'provider_error' || status === 'invalid_response')
    ) {
      const failureReason =
        reply.status === 'invalid_response'
          ? reply.reason
          : drafting && candidate && reply.status === 'succeeded'
            ? 'draft_rejected'
            : undefined;
      const urgentRequest = task?.urgentRequest ?? false;
      await enqueueGenerationFailure(tx, runId, failureReason, urgentRequest);
    }
  });
  if (task && reply.status === 'succeeded' && reply.classification) {
    return { runId, status, classification: reply.classification };
  }
  return { runId, status };
}
