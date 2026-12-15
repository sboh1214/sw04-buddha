import type { IssueStageReview, SetIssueStageBody, WithoutExpectedAccount } from '@buddha/shared';
import { and, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { compactMarketTitle } from './market-candidates.js';
import { CLOSABLE_STATUSES } from './market-close.js';
import {
  adminActions,
  collectedItems,
  issueDraftRuns,
  issueDraftMatchBlocks,
  issueEvidence,
  markets,
  issueQuestionCandidates as candidates,
  issueQuestionDismissals as dismissed,
  issueStageDecisions as decisions,
} from './schema/index.js';
import { clockTimestamp } from './tx-helpers.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Reader = Pick<Db, 'select' | 'selectDistinctOn'>;
type Proposal = { stage: IssueStageReview['stage'] | null; resultKnown: boolean | null };

const trading = and(
  eq(markets.visibility, 'public'),
  isNull(markets.groupId),
  inArray(markets.status, CLOSABLE_STATUSES),
  gt(markets.closeAt, sql`statement_timestamp()`),
);

// A single review spans every report, not just the visible page. A new
// report invalidates a prior confirmation but never erases the last ID.
export async function stageReviews(db: Reader, ids: string[]) {
  const latest = await db
    .selectDistinctOn([decisions.issueId], {
      issueId: decisions.issueId,
      id: decisions.id,
      reports: decisions.reports,
      stage: decisions.stage,
      resultKnown: decisions.resultKnown,
    })
    .from(decisions)
    .where(inArray(decisions.issueId, ids))
    .orderBy(decisions.issueId, desc(decisions.sequence));
  const prior = new Map(latest.map((review) => [review.issueId, review]));
  const links = await db
    .select({ issueId: candidates.issueId, id: markets.id })
    .from(candidates)
    .innerJoin(markets, eq(candidates.marketId, markets.id))
    .where(and(inArray(candidates.issueId, ids), trading, notDismissed(candidates.issueId)))
    .orderBy(candidates.issueId, markets.id);
  // Reads include issues from before 0108 and newly opened exact matches,
  // even if a known result prevents an admission attempt. Do not mutate on GET.
  const live = await db
    .select({ issueId: issueEvidence.issueId, id: markets.id })
    .from(issueEvidence)
    .innerJoin(collectedItems, eq(collectedItems.id, issueEvidence.itemId))
    .innerJoin(
      markets,
      and(
        trading,
        sql`${compactMarketTitle(markets.title)} =
      nullif(${compactMarketTitle(collectedItems.title)}, '')`,
      ),
    )
    .where(and(inArray(issueEvidence.issueId, ids), notDismissed(issueEvidence.issueId)));
  const linked = Map.groupBy([...links, ...live], (row) => row.issueId);

  return (issueId: string, reports: Proposal[]): IssueStageReview => {
    const last = prior.get(issueId);
    const current = last?.reports === reports.length ? last : null;
    const stages = new Set(reports.map((row) => row.stage));
    // Missing classifications, conflicts and stale interventions need a human.
    // Known outcomes and official notices cannot be outvoted by more reports.
    const proposed = stages.has('effective')
      ? 'effective'
      : stages.has('announced')
        ? 'announced'
        : last || stages.size !== 1
          ? 'unclear'
          : (reports[0]?.stage ?? 'unclear');
    return {
      stage: current?.stage ?? proposed,
      resultKnown:
        current?.resultKnown ?? (!!last?.resultKnown || reports.some((r) => r.resultKnown)),
      confirmed: !!current,
      decisionId: last?.id ?? null,
      sameQuestionMarketIds: [...new Set(linked.get(issueId)?.map((row) => row.id))].sort(),
    };
  };
}

export function stageAllowsDraft(review: IssueStageReview) {
  return (
    !review.resultKnown &&
    (review.stage === 'reported' || review.stage === 'considering') &&
    !review.sameQuestionMarketIds.length
  );
}

// Called under the issue lock after checking the admin, report count and previous decision.
export async function recordIssueStage(
  tx: Tx,
  adminId: string,
  issueId: string,
  body: WithoutExpectedAccount<SetIssueStageBody>,
) {
  const { stage, resultKnown, reason, expectedReports: reports } = body;
  const createdAt = await clockTimestamp(tx);
  const fields = { issueId, reports, stage, resultKnown, reason };
  const [decision] = await tx
    .insert(decisions)
    .values({ ...fields, adminId, createdAt })
    .returning({ id: decisions.id });
  await tx.insert(adminActions).values({
    adminId,
    type: 'issue_stage_set',
    targetType: 'issue_group',
    targetId: issueId,
    createdAt,
    payload: { ...fields, decisionId: decision!.id },
  });
}

type Question = { title: string; yesCondition?: string; eventDeadline?: Date | null };

function notDismissed(issueId: typeof candidates.issueId | typeof issueEvidence.issueId | string) {
  return sql`not exists (select 1 from ${dismissed} where ${dismissed.issueId}=${issueId}
    and ${dismissed.marketId}=${markets.id})`;
}

// Two questions can use the same deadline and announcement template. Require
// a subject word from the question in the YES rule (수능, 기준금리, ...).
// Keep word boundaries so a particle left over from a date cannot qualify.
const timingWord =
  /^(?:한국$|기준$|한국시간|한국표준시|kst|utc|gmt|오전|오후|시간|시각|기한|마감|기간|일자|날짜|까지|이번|지난|다음|올해|내년|금년|오늘|내일|금주|주간|연말|월말|분기|상반기|하반기|현재)/u;
const templateWord =
  /^(?:yes|해당|예정|공식|발표|공지|공표|연기|취소|사임|사퇴|조건|충족|사건|발생|결과|확정|경우|종가|시가|넘으면|오르면|하락|상승|집계|보도자료)/u;
const comparison = /^(?:이상|이하|초과|미만)(?:이|인|일|이면|일까|으로|한다|하면|할까)?$/u;

function subjectWords(value: string) {
  const folded = value.normalize('NFKC').toLowerCase();
  const words = folded.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.flatMap((word) => {
    const stem = word.replace(/(?:에서|으로|부터|까지|[이가은는을를의에])$/u, '');
    if (
      !/^\p{L}{2}/u.test(stem) ||
      timingWord.test(stem) ||
      templateWord.test(stem) ||
      comparison.test(stem) ||
      comparison.test(word)
    )
      return [];
    return [word, stem];
  });
}

export function identifiesOutcome(title: string, condition: string) {
  const subjects = new Set(subjectWords(title));
  return subjectWords(condition).some((word) => subjects.has(word));
}

// Never infer a duplicate merely from a shared topic, market impact or a
// trigram score. A narrow deterministic match covers newly opened markets
// that were absent from the model's shortlist at classification time.
async function questionMatches(
  tx: Tx,
  question: Question,
  suggested?: string | null,
  issueId?: string,
  generatedOnly = false,
) {
  const { title, eventDeadline, yesCondition } = question;
  const key = compactMarketTitle(sql`${title}::text`);
  const marketKey = compactMarketTitle(markets.title);
  // Include the full evidence set even if the generated title paraphrases
  // the report or the matching market only opened after classification.
  const evidence = tx
    .select({ title: compactMarketTitle(collectedItems.title) })
    .from(issueEvidence)
    .innerJoin(collectedItems, eq(collectedItems.id, issueEvidence.itemId))
    .where(issueId ? eq(issueEvidence.issueId, issueId) : undefined);
  const directMatch = sql<boolean>`${marketKey} = nullif(${key}, '')`;
  const sameTitle = issueId
    ? sql<boolean>`(${directMatch} or nullif(${marketKey}, '') in (${evidence}))`
    : directMatch;
  const rows = await tx
    .select({ id: markets.id, title: markets.title, sameTitle })
    .from(markets)
    .where(
      and(
        trading,
        generatedOnly
          ? inArray(markets.id, tx.select({ id: issueDraftRuns.marketId }).from(issueDraftRuns))
          : undefined,
        issueId ? notDismissed(issueId) : undefined,
        or(
          suggested ? eq(markets.id, suggested) : undefined,
          sameTitle,
          eventDeadline && yesCondition
            ? and(
                eq(markets.eventDeadline, eventDeadline),
                sql`btrim(${markets.yesCondition})=${yesCondition.trim()}`,
              )
            : undefined,
        ),
      ),
    );
  // The identical rule can name the subject used by either paraphrase.
  // Use the same pair of titles whichever one reached trading first.
  if (!yesCondition || identifiesOutcome(title, yesCondition)) return rows;
  return rows.filter(
    (row) => row.sameTitle || row.id === suggested || identifiesOutcome(row.title, yesCondition),
  );
}

export async function duplicatesOpenDraft(tx: Tx, question: Question) {
  return (await questionMatches(tx, question, null, undefined, true)).length > 0;
}

export async function matchingQuestions(tx: Tx, question: Question, suggested?: string | null) {
  const rows = await questionMatches(tx, question, suggested);
  return rows.map(({ id, title }) => ({ id, title }));
}

export async function rememberMatchingQuestions(
  tx: Tx,
  issueId: string,
  question: Question,
  suggested?: string | null,
  settlement?: { runId: string; marketIds: string[] },
) {
  const rows = await questionMatches(tx, question, suggested, issueId);
  const matches = new Map<string, typeof candidates.$inferInsert.basis>();
  // Preserve prior classification links even when the provider paraphrases.
  // Existing bases are immutable. A new read-only match came from evidence.
  for (const id of settlement?.marketIds ?? []) matches.set(id, 'title');
  for (const { id, sameTitle } of rows)
    matches.set(id, id === suggested ? 'classification' : sameTitle ? 'title' : 'condition');
  if (!matches.size) return false;
  await tx
    .insert(candidates)
    .values(Array.from(matches, ([marketId, basis]) => ({ issueId, marketId, basis })))
    .onConflictDoNothing();
  if (settlement) {
    await tx
      .insert(issueDraftMatchBlocks)
      .values(
        Array.from(matches.keys(), (marketId) => ({ runId: settlement.runId, issueId, marketId })),
      )
      .onConflictDoNothing();
  }
  return true;
}
