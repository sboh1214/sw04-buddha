import { type Keyset } from '@buddha/shared';
import { sql, type SQL } from 'drizzle-orm';
import { type AnyPgColumn } from 'drizzle-orm/pg-core';

/**
 * How the id half of a cursor must be cast for Postgres to compare it against its column.
 * Mirrors `KeysetIdShape` in packages/shared: `uuid` columns, `bigserial` ids, and better-auth's
 * `text` user id. A closed union of literals THIS package writes, never a caller's string —
 * `sql.raw` below renders it verbatim, so nothing request-supplied may ever reach it.
 */
export type KeysetIdCast = 'uuid' | 'bigint' | 'text';

/**
 * The cursor predicate of a keyset page, as a ROW COMPARISON.
 *
 * Every list in this API pages on `(sortKey, id)`. The equivalent disjunction —
 * `a < $1 OR (a = $1 AND b < $2)` — returns the same rows, but Postgres cannot turn it into an
 * index condition, so it attaches it as a FILTER: the scan starts at the top of the index and
 * discards every row before the cursor, one at a time, on every page. `(a, b) < ($1, $2)` is a
 * single ordered comparison the planner CAN push into a multicolumn index, so the same page becomes
 * one descent. The index and this predicate go together: the index alone leaves a deep page exactly
 * as slow (A-M3-10, ADR-0039).
 *
 * The casts are not decoration. A bare parameter inside a row constructor gives Postgres no
 * context to infer a type from, so it either fails to plan or compares as `text` — which sorts
 * `'10'` before `'9'`. The timestamp is passed as an ISO string rather than a `Date` for the
 * same reason: the cast is what fixes the type, so the value must be something `::timestamptz`
 * accepts. Both halves are BOUND PARAMETERS; only the cast keyword is rendered.
 *
 * `timestamp(3)` everywhere is what makes the millisecond cursor exact — see `Keyset` in
 * packages/shared for why that matters and what widening a column would silently break.
 */
export function keysetPredicate(
  sortColumn: AnyPgColumn,
  idColumn: AnyPgColumn,
  keyset: Keyset,
  idCast: KeysetIdCast,
  /** `before` for a DESC page (the default), `after` for an ASC one. */
  direction: 'before' | 'after' = 'before',
): SQL {
  const cursor = sql`(${keyset.createdAt.toISOString()}::timestamptz, ${keyset.id}::${sql.raw(idCast)})`;
  return direction === 'before'
    ? sql`(${sortColumn}, ${idColumn}) < ${cursor}`
    : sql`(${sortColumn}, ${idColumn}) > ${cursor}`;
}

/**
 * How a value half other than the id is cast: a bigint (a volume) or a timestamp (an open time,
 * a window end). The same closed union of literals as `KeysetIdCast`, for the same reason.
 */
export type KeysetValueCast = 'bigint' | 'timestamptz';

/** One key of `tupleKeysetPredicate`: what the row is ordered by, and the cursor's value for it. */
export interface TupleKey {
  /** A column, or an expression the ORDER BY spells the same way (an index may hold it). */
  key: AnyPgColumn | SQL;
  /** The bound value, a string the cast accepts (digits, ISO time, `-infinity`, a uuid). */
  value: string;
  cast: KeysetValueCast | KeysetIdCast;
}

/**
 * The same row comparison over any number of keys, for an order whose key is more than one
 * timestamp: the market orders of ADR-0065 — `(coalesce(open_at, '-infinity'), id)` for 신규 and
 * `(24-hour volume, coalesce(open_at, '-infinity'), id)` for 추천 (market-order.ts). Every key is
 * compared in the one direction, which is what a row comparison can say; a NULL is written as a
 * value by the caller (`-infinity`) because a row comparison with a NULL in it is NULL, which
 * would end the page at the first unopened market.
 *
 * The casts play the part they play in `keysetPredicate`: rendered from the closed unions, with
 * every value a BOUND PARAMETER.
 */
export function tupleKeysetPredicate(
  keys: readonly TupleKey[],
  /** `before` for a DESC page (the default), `after` for an ASC one. */
  direction: 'before' | 'after' = 'before',
): SQL {
  const row = sql.join(
    keys.map(({ key }) => sql`${key}`),
    sql`, `,
  );
  const cursor = sql.join(
    keys.map(({ value, cast }) => sql`${value}::${sql.raw(cast)}`),
    sql`, `,
  );
  return direction === 'before' ? sql`(${row}) < (${cursor})` : sql`(${row}) > (${cursor})`;
}
