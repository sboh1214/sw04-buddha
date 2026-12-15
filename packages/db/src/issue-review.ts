import { isOfficialAnnouncementQuestion } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { lockIssue, readIssueQueue } from './issue-queue.js';
import {
  duplicatesOpenDraft,
  rememberMatchingQuestions,
  stageAllowsDraft,
} from './issue-stages.js';
import { issueDraftRuns, markets } from './schema/index.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Question = Pick<typeof markets.$inferSelect, 'title' | 'yesCondition' | 'eventDeadline'>;

// Call after locking the market and before its first write. Keep a newly
// discovered candidate even when the attempted transition cannot proceed.
export async function reviewGeneratedQuestion(tx: Tx, issueId: string, question: Question) {
  await lockIssue(tx, issueId);
  if (await rememberMatchingQuestions(tx, issueId, question)) return 'issue';
  const [issue] = await readIssueQueue(tx, issueId);
  const review = issue?.stageReview;
  if (!review?.confirmed || !stageAllowsDraft(review)) return 'issue';
  if (review.stage === 'considering' && !isOfficialAnnouncementQuestion(question)) return 'wording';
  return null;
}

export async function issueBlocksOpening(tx: Tx, marketId: string) {
  const [question] = await tx
    .select({
      issueId: issueDraftRuns.issueId,
      title: markets.title,
      yesCondition: markets.yesCondition,
      eventDeadline: markets.eventDeadline,
      visibility: markets.visibility,
      groupId: markets.groupId,
    })
    .from(markets)
    .leftJoin(issueDraftRuns, eq(markets.id, issueDraftRuns.marketId))
    .where(eq(markets.id, marketId));
  if (!question) return false;
  // A manual opening can also change the answer to the duplicate check.
  // Take the issue lock first (also held by an immediate approval), then
  // serialize every opening before reading the trading set in a fresh statement.
  if (question.issueId) await lockIssue(tx, question.issueId);
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('buddha:generated-market-open'),0)`);
  if (!question.issueId) {
    // Only the reverse case (live generated question, manual opening)
    // belongs here. Leave comparisons between manual questions to review.
    return (
      question.visibility === 'public' && !question.groupId && duplicatesOpenDraft(tx, question)
    );
  }
  return (await reviewGeneratedQuestion(tx, question.issueId, question)) !== null;
}
