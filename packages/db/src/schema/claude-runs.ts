import { CLAUDE_FAILURES, type SemanticWarning } from '@buddha/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { collectedItems } from './collected-items.js';
import { timestampTz } from './columns.js';

// #432, ADR-0237. A run id survives queue retries. Its one reservation is committed BEFORE the
// network request. When usage is unknown the reservation still counts, even across a restart.
// A failed call has no cost when it may have been billed, and 0 when the API certainly did not
// bill it: it answered with an error status, or the request was never sent.
// An article may take several classification runs: the latest one is its receipt.
// USD in 10^-7 units keeps the cheapest Haiku token exact, including a single input token.
export const claudeRuns = pgTable(
  'claude_runs',
  {
    id: uuid().primaryKey(),
    kind: varchar({
      length: 24,
      enum: ['classification', 'draft', 'validation', 'weekly'],
    }).notNull(),
    trigger: varchar({ length: 16, enum: ['manual', 'scheduled'] }).notNull(),
    model: varchar({ length: 48, enum: ['claude-haiku-5-5', 'claude-opus-5-5'] }),
    promptVersion: varchar({ length: 64 }).notNull(),
    /** The article a classification reads. No other kind names one here. */
    itemId: uuid().references(() => collectedItems.id, { onDelete: 'restrict' }),
    fake: boolean().notNull(),
    status: varchar({
      length: 24,
      enum: [
        'disabled',
        'no_categories',
        'invalid_input',
        'budget_blocked',
        'running',
        'succeeded',
        'invalid_response',
        'provider_error',
      ],
    }).notNull(),
    /** Why there was no answer (`provider_error` only). Never the provider's text. */
    failure: varchar({ length: 16, enum: CLAUDE_FAILURES }),
    reservedUsdE7: bigint({ mode: 'bigint' }).notNull(),
    costUsdE7: bigint({ mode: 'bigint' }),
    inputTokens: integer(),
    outputTokens: integer(),
    // Only a validated structured result. Never store the outbound message or raw response.
    result: jsonb().$type<{ categoryIds: number[] }>(),
    // Replay an interrupted article attachment without storing the message.
    // The original approval can be revoked, so its historical ID has no FK.
    articleApprovalId: uuid(),
    matchedIssueId: uuid(),
    matchedMarketId: uuid(),
    articleStage: varchar({
      length: 16,
      enum: ['reported', 'considering', 'announced', 'effective', 'unclear'],
    }),
    articleResultKnown: boolean(),
    sameQuestionMarketId: uuid(),
    semanticWarnings: varchar({ length: 32 }).array().$type<SemanticWarning[]>(),
    startedAt: timestampTz().notNull(),
    finishedAt: timestampTz(),
  },
  (t) => [
    check(
      'claude_runs_semantic_review_check',
      sql`CASE WHEN ${t.promptVersion} = 'semantic-v1' AND ${t.status} = 'succeeded'
        THEN ${t.kind} = 'validation' AND ${t.trigger} = 'manual'
          AND ${t.result} = '{"categoryIds":[]}'::jsonb
          AND ${t.semanticWarnings} IS NOT NULL AND cardinality(${t.semanticWarnings}) <= 3
          AND ${t.semanticWarnings} <@ ARRAY['claudeTitleMismatch','claudeAllegationAsFact','claudeResultKnown']::varchar[]
        ELSE ${t.semanticWarnings} IS NULL END`,
    ),
    check(
      'claude_runs_article_receipt_check',
      sql`CASE WHEN ${t.promptVersion} = 'article-v2' AND ${t.status} = 'succeeded'
        THEN ${t.kind} = 'classification' AND ${t.articleApprovalId} IS NOT NULL
        ELSE ${t.articleApprovalId} IS NULL AND ${t.matchedIssueId} IS NULL AND ${t.matchedMarketId} IS NULL END`,
    ),
    check(
      'claude_runs_article_stage_check',
      sql`CASE WHEN ${t.promptVersion} = 'article-v2' AND ${t.status} = 'succeeded'
        THEN ${t.articleStage} IS NOT NULL AND ${t.articleStage} IN ('reported','considering','announced','effective','unclear')
          AND ${t.articleResultKnown} IS NOT NULL
        ELSE ${t.articleStage} IS NULL AND ${t.articleResultKnown} IS NULL AND ${t.sameQuestionMarketId} IS NULL END`,
    ),
    index('claude_runs_spend_idx')
      .on(t.fake, t.startedAt)
      .where(sql`${t.reservedUsdE7} > 0`),
    index('claude_runs_item_idx')
      .on(t.itemId, t.startedAt, t.id)
      .where(sql`${t.itemId} is not null`),
    // Two workers can meet the same article. Only one call for it is ever under way.
    uniqueIndex('claude_runs_item_running_idx')
      .on(t.itemId)
      .where(sql`${t.status} = 'running'`),
    index('claude_runs_finished_idx')
      .on(t.fake, t.finishedAt)
      .where(sql`${t.reservedUsdE7} > 0 and ${t.finishedAt} is not null`),
    // The latest draft, refused ones included: they reserve nothing and name no article.
    index('claude_runs_draft_idx')
      .on(t.fake, t.startedAt, t.id)
      .where(sql`${t.kind} = 'draft'`),
    check(
      'claude_runs_item_check',
      sql`(${t.kind} = 'classification') = (${t.itemId} IS NOT NULL)`,
    ),
    check(
      'claude_runs_failure_check',
      sql`(${t.status} = 'provider_error') = (${t.failure} IS NOT NULL)
      AND (${t.failure} IS NULL OR ${t.failure} IN (${sql.raw(CLAUDE_FAILURES.map((v) => `'${v}'`).join(', '))}))`,
    ),
    check(
      'claude_runs_task_check',
      sql`${t.kind} IN ('classification', 'draft', 'validation', 'weekly')
      AND ${t.trigger} IN ('manual', 'scheduled') AND length(${t.promptVersion}) > 0
      AND (${t.model} IS NULL OR ${t.model} = 'claude-opus-5-5'
        OR (${t.kind} = 'classification' AND ${t.model} = 'claude-haiku-5-5'))`,
    ),
    check(
      'claude_runs_state_check',
      sql`(${t.status} = 'running') = (${t.finishedAt} IS NULL)
      AND CASE WHEN ${t.status} IN ('disabled', 'no_categories', 'invalid_input', 'budget_blocked')
        THEN ${t.reservedUsdE7} = 0 AND ${t.costUsdE7} IS NOT DISTINCT FROM 0::bigint
        ELSE ${t.model} IS NOT NULL AND ${t.reservedUsdE7} > 0 AND (
          (${t.status} = 'running' AND ${t.costUsdE7} IS NULL) OR
          (${t.status} = 'provider_error' AND coalesce(${t.costUsdE7}, 0) = 0) OR
          (${t.status} IN ('succeeded', 'invalid_response') AND ${t.costUsdE7} IS NOT NULL
            AND ${t.costUsdE7} BETWEEN 0 AND ${t.reservedUsdE7}))
      END`,
    ),
    check(
      'claude_runs_usage_check',
      sql`(${t.status} IN ('succeeded', 'invalid_response')) = (${t.inputTokens} IS NOT NULL)
      AND (${t.inputTokens} IS NULL) = (${t.outputTokens} IS NULL)
      AND (${t.inputTokens} IS NULL OR (${t.inputTokens} >= 0 AND ${t.outputTokens} >= 0))
      AND (${t.status} = 'succeeded') = (${t.result} IS NOT NULL)
      AND (${t.result} IS NULL OR (jsonb_typeof(${t.result}) = 'object'
        AND ${t.result} ? 'categoryIds' AND jsonb_typeof(${t.result}->'categoryIds') = 'array'
        AND ${t.result} - 'categoryIds' = '{}'::jsonb))`,
    ),
  ],
);
