import { schema, type Db } from '@buddha/db';
import type { SemanticWarning } from '@buddha/shared';

/** Mimic just the worker's completed, structured receipt. No provider is contacted. */
export async function completeSemanticReview(db: Db, runId: string, warnings: SemanticWarning[]) {
  const now = new Date();
  await db.insert(schema.claudeRuns).values({
    id: runId,
    kind: 'validation',
    trigger: 'manual',
    model: 'claude-opus-5-5',
    promptVersion: 'semantic-v1',
    fake: true,
    status: 'succeeded',
    reservedUsdE7: 100n,
    costUsdE7: 10n,
    inputTokens: 1,
    outputTokens: 1,
    result: { categoryIds: [] },
    semanticWarnings: warnings,
    startedAt: now,
    finishedAt: now,
  });
}
