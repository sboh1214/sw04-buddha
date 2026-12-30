import { desc } from 'drizzle-orm';
import { bigserial, index, jsonb, pgTable, varchar } from 'drizzle-orm/pg-core';
import { createdAt } from './columns.js';

/** Written by the worker `ledger.audit` job on invariant violations (PLAN 5.6). */
export const auditFailures = pgTable(
  'audit_failures',
  {
    id: bigserial({ mode: 'number' }).primaryKey(),
    /** AUDIT_FAILURE_KINDS in @buddha/shared. */
    kind: varchar({ length: 40 }).notNull(),
    payload: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    /**
     * `GET /admin/audit-failures`: the global list, ordered `(created_at DESC, id DESC)`. It
     * serves the row-comparison cursor predicate alone (`keysetPredicate`, apps/api): an OR-form
     * predicate on it measured 647 ms on a deep page at 2M rows against 172 ms with no index at
     * all, and the row comparison 0.07 ms and FOUR buffers, flat from 10k to 2M.
     */
    index('audit_failures_created_at_id_idx').on(desc(t.createdAt), desc(t.id)),
  ],
);
