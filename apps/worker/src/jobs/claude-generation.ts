import {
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
  reserveIssueDraft,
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
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import * as z from 'zod';
import {
  ARTICLE_PROMPT_VERSION,
  callClaude,
  classificationSchema,
  CLAUDE_MAX_OUTPUT_TOKENS,
  CLAUDE_PROMPT_VERSION,
  DRAFT_PROMPT_VERSION,
  isValidClaudeRequest,
  prepareArticleClassification,
  prepareSemanticValidation,
  prepareIssueDraft,
  SEMANTIC_PROMPT_VERSION,
  WEEKLY_PROMPT_VERSION,
  prepareWeeklyPlan,
  type ClassificationInput,
  type ClassificationResult,
  type ClaudeModel,
  type ClaudeReply,
  type ClaudeRequest,
} from './claude-provider.js';

export type { ClassificationInput } from './claude-provider.js';

const runs = schema.claudeRuns;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Status = typeof runs.$inferSelect.status;
type Options = { apiKey?: string | undefined; fake: boolean };
// One approval for the article and one per candidate, even when a feed occurs twice.
const articleTaskSchema = z
  .object({ article: classificationSchema, approvalIds: z.array(z.uuid()) })
  .refine(({ article, approvalIds }) => approvalIds.length === article.candidates.length + 1);
// Even invalid article tasks retain the slot check and cannot become a category job.
type ArticleTask = (
  z.infer<typeof articleTaskSchema> | { article: null; approvalIds: readonly [] }
) & {
  active: (() => boolean) | undefined;
  urgentRequest: boolean;
};
type RunResult = { runId: string; status: Status; classification?: ClassificationResult };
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

async function lockBudget(tx: Tx) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:claude-spend'), 0)`);
}

// Admission and settlement hold the same short lock. An unanswered request must never become
// "free" through a timeout, a lost Redis acknowledgement or a worker dying after COMMIT.
async function checkBudget(tx: Tx, budget: Budget, needed: bigint) {
  const { day, month, startDay, endDay, startMonth, endMonth } = claudePeriods(budget.at);
  const spend = sql`coalesce(${runs.costUsdE7}, ${runs.reservedUsdE7})`;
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
  let blocked = false;
  for (const [period, key] of [
    ['daily', day],
    ['monthly', month],
  ] as const) {
    const spent = BigInt(total![period]);
    const limit = budget[period];
    if (limit === null) continue; // An admin cleared this cap during the call.
    // Reserve the worst case before dispatch. At settlement signal an exact hit immediately.
    if (spent < limit && spent + needed <= limit) continue;
    blocked = true;
    const reason = spent >= limit ? 'reached' : 'insufficient_headroom';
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
  return blocked;
}

async function admit(
  tx: Tx,
  input: ClaudeGenerationJobData,
  options: Options,
  task?: ArticleTask,
  drafting?: DraftTask,
): Promise<
  | { status: Status }
  | Deferred
  | {
      model: ClaudeModel;
      semantic: boolean;
      send: (options: Options) => Promise<ClaudeReply>;
      budget: Budget;
    }
> {
  // A slot can expire while queued for the spend or source locks. Leave the
  // stable article ID unclaimed so the next scan can submit a fresh body.
  const inactive = () => task?.active?.() === false || drafting?.active() === false;
  await lockBudget(tx);
  if (inactive()) return deferred;
  const [previous] = await tx
    .select({ status: runs.status })
    .from(runs)
    .where(eq(runs.id, input.runId));
  if (previous) return { status: previous.status };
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
  const chosen = configured && input.kind !== 'classification' ? 'claude-opus-5-5' : configured;
  const semantic = input.kind === 'validation' && input.trigger === 'manual';
  const base = {
    id: input.runId,
    kind: input.kind,
    trigger: input.trigger,
    model: chosen,
    fake: options.fake,
    promptVersion:
      input.kind === 'weekly'
        ? WEEKLY_PROMPT_VERSION
        : drafting
          ? DRAFT_PROMPT_VERSION +
            (drafting.urgentRequest || plan?.urgent ? URGENT_DRAFT_VERSION_SUFFIX : '')
          : semantic
            ? SEMANTIC_PROMPT_VERSION
            : task === undefined
              ? CLAUDE_PROMPT_VERSION
              : ARTICLE_PROMPT_VERSION,
    startedAt: at,
  };
  async function skip(
    status: Extract<Status, 'disabled' | 'no_categories' | 'invalid_input' | 'budget_blocked'>,
  ) {
    if (inactive()) return deferred;
    await tx
      .insert(runs)
      .values({ ...base, status, reservedUsdE7: 0n, costUsdE7: 0n, finishedAt: at });
    return { status };
  }
  // A generic queue message has neither a fresh body nor a grant. It
  // cannot spend money on a category-only call disguised as a draft.
  if (input.kind === 'draft' && !drafting) return skip('invalid_input');
  if (input.kind === 'weekly' && !weekly) return skip('invalid_input');
  if (weekly && !weekly.settingsComplete) return skip('disabled');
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
    (task && !(await lockArticleApprovals(tx, task.approvalIds, input.runId)))
  )
    return skip('invalid_input');
  if (inactive()) return deferred;

  let send: ((options: Options) => Promise<ClaudeReply>) | null;
  if (weekly) {
    const { categories, firstDate, through, themes, events } = weekly;
    if (!categories.length) return skip('no_categories');
    send = prepareWeeklyPlan({ categories, firstDate, through, themes, events });
  } else if (plan) {
    send = prepareIssueDraft(plan.categories, plan.evidence);
  } else if (semantic) {
    // A manual validation is never a category job. Recheck consent and the
    // stored version under the market lock, held only through reservation.
    const vetted = await loadSemanticInput(tx, input.runId);
    send = vetted && prepareSemanticValidation(vetted);
  } else {
    const categories = (await readAutoGenerationCategories(tx)).map(({ id, slug }) => ({
      id,
      slug,
    }));
    if (!categories.length) return skip('no_categories');
    const request: ClaudeRequest = { kind: input.kind, model: chosen, categories };
    send = task
      ? prepareArticleClassification(request, task.article)
      : isValidClaudeRequest(request)
        ? (options: Options) => callClaude(request, options)
        : null;
  }
  if (!send) return drafting ? { ...deferred, scope: 'observation' } : skip('invalid_input');

  const budget: Budget = {
    // A market or source lock may have put admission in the next KST day.
    at: await clockTimestamp(tx),
    fake: options.fake,
    daily: centsToUnits(day.value),
    monthly: centsToUnits(month.value),
  };
  // The tokenizer is the provider's. Bound usage by its context window, not a local estimate.
  const reservedUsdE7 = claudeCostUsdE7(chosen, 1_000_000, CLAUDE_MAX_OUTPUT_TOKENS);
  if (plan && !(await draftSlotAvailable(tx, budget.at, options.fake))) return stopScan;
  if (await checkBudget(tx, budget, reservedUsdE7)) return skip('budget_blocked');
  if (inactive()) return deferred;
  await tx.insert(runs).values({
    ...base,
    trigger: plan?.reservation.retryOf ? 'manual' : base.trigger,
    startedAt: budget.at,
    status: 'running',
    reservedUsdE7,
  });
  if (plan) await reserveIssueDraft(tx, input.runId, plan);
  if (weekly) await recordSeriesPlanInputs(tx, input.runId, weekly.approvalIds);
  return { model: chosen, semantic, send, budget };
}

/** One logical run per UUID, across all worker replicas. Redis sees only an id and a status. */
export async function runClaudeGeneration(
  db: Db,
  input: ClaudeGenerationJobData,
  options: Options,
): Promise<{ runId: string; status: Status }> {
  const { runId, status } = await run(db, input, options);
  return { runId, status };
}

/** Only the collector supplies this separately approved, in-memory task. Replayed run IDs
 * return their prior status without reconstructing any suggestions from persisted data. */
export function runArticleClassification(
  db: Db,
  runId: string,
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
    active,
    urgentRequest,
  };
  return run(db, { runId, kind: 'classification', trigger: 'scheduled' }, options, task);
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

function run(db: Db, input: ClaudeGenerationJobData, options: Options): Promise<RunResult>;
function run(
  db: Db,
  input: ClaudeGenerationJobData,
  options: Options,
  task: undefined,
  drafting: DraftTask,
): Promise<ArticleResult>;
function run(
  db: Db,
  input: ClaudeGenerationJobData,
  options: Options,
  task: ArticleTask,
): Promise<ArticleResult>;
async function run(
  db: Db,
  input: ClaudeGenerationJobData,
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
    reply = { status: 'provider_error' };
  }
  const usage =
    reply.status === 'provider_error'
      ? {}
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
    if (kind === 'weekly' && reply.status === 'succeeded') {
      if (reply.ideas?.length) await saveSeriesIdeas(tx, runId, reply.ideas);
      else status = 'invalid_response';
    }
    if (drafting) {
      const [current] = await tx
        .select({ status: runs.status })
        .from(runs)
        .where(eq(runs.id, runId));
      if (current?.status !== 'running') {
        status = 'provider_error';
        return;
      }
      const saved = await finishIssueDraft(tx, runId, candidate);
      if (!saved && status === 'succeeded') status = 'invalid_response';
    }
    await tx
      .update(runs)
      .set({
        ...usage,
        ...matches,
        status,
        ...(status === 'invalid_response' && { result: null }),
        finishedAt: await clockTimestamp(tx),
      })
      .where(eq(runs.id, runId));
    // The charge belongs to the original period. Other work may have been admitted under a
    // new cap while the provider was answering, so alert against the current approved caps.
    const { dailyUsd, monthlyUsd } = CLAUDE_GENERATION_SETTINGS;
    const [day, month] = await getReleaseSettings(tx, RELEASE_SETTINGS, [dailyUsd, monthlyUsd]);
    await checkBudget(
      tx,
      {
        at: budget.at,
        fake: budget.fake,
        daily: day?.status === 'approved' ? centsToUnits(day.value) : null,
        monthly: month?.status === 'approved' ? centsToUnits(month.value) : null,
      },
      0n,
    );
    if (!budget.fake && (status === 'provider_error' || status === 'invalid_response')) {
      const failureReason =
        reply.status === 'invalid_response' && reply.refused === true
          ? 'refusal'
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
