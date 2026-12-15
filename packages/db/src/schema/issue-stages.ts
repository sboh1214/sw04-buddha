import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { user } from './auth.js';
import { createdAt } from './columns.js';
import { issueGroups } from './issue-groups.js';
import { markets } from './markets.js';

// #442. These are independent of the first-grade impact link. A proposal
// survives closing but only an open, public, standalone market blocks a draft.
export const issueQuestionCandidates = pgTable(
  'issue_question_candidates',
  {
    issueId: uuid()
      .notNull()
      .references(() => issueGroups.id, { onDelete: 'restrict' }),
    marketId: uuid()
      .notNull()
      .references(() => markets.id, { onDelete: 'restrict' }),
    basis: varchar({ length: 16, enum: ['classification', 'title', 'condition'] }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.issueId, t.marketId] }),
    check(
      'issue_question_candidate_basis_check',
      sql`${t.basis} IN ('classification','title','condition')`,
    ),
  ],
);

// Immutable decisions refer to the complete, append-only evidence set. Sequence
// is allocated under the issue lock, including reviews in the same millisecond.
export const issueStageDecisions = pgTable(
  'issue_stage_decisions',
  {
    id: uuid().primaryKey().defaultRandom(),
    sequence: bigserial({ mode: 'number' }).notNull(),
    issueId: uuid()
      .notNull()
      .references(() => issueGroups.id, { onDelete: 'restrict' }),
    reports: integer().notNull(),
    stage: varchar({
      length: 16,
      enum: ['reported', 'considering', 'announced', 'effective'],
    }).notNull(),
    resultKnown: boolean().notNull(),
    adminId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    reason: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index('issue_stage_latest_idx').on(t.issueId, t.sequence),
    check(
      'issue_stage_decision_check',
      sql`${t.reports} > 0 AND length(btrim(${t.reason})) > 0
    AND ${t.stage} IN ('reported','considering','announced','effective')`,
    ),
  ],
);
