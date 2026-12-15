import type { Db } from './client.js';
import * as schema from './schema/index.js';
import { MARKET_REVIEW_UNFINISHED_STATUSES } from '@buddha/shared';
import { type SQL, type SQLWrapper, inArray, sql } from 'drizzle-orm';

const { markets } = schema;
type Executor = Pick<Db, 'select'>;
type Subject = Pick<typeof markets.$inferSelect, 'id' | 'title' | 'categoryId' | 'eventDeadline'>;
const LIMIT = 5;
// Lower scores also join distinct seed subjects sharing a long question template.
const MIN_SIMILARITY = 0.75;
const fields = sql`${markets.id}, ${markets.title}, ${markets.categoryId}, ${markets.eventDeadline}`;

// A Korean multiplier can itself span several characters (3천만), followed by a
// currency or counter. Keep the sign and full suffix (%p, mm, °c) separate
// while normalizing only the magnitude as an exact decimal, including -.5%.
const NUMBER_WITH_UNIT =
  '([-+]?)([0-9]+(?:[.][0-9]+)?|[.][0-9]+)([십백천만억조경]*' +
  '(?:%p|(?:%|퍼센트)(?:포인트)?|‰|°[cf]|[a-z]+|달러|유로|위안|분기|마리|[원엔년월일시분초명호개건장회곳대톤도])?)';

// Shared by review suggestions and exact matches at issue intake. Preserve
// decimal points and signs, including the mathematical minus in a headline.
export function compactMarketTitle(title: SQLWrapper) {
  return sql<string>`lower(regexp_replace(translate(normalize(${title}, NFKC), '−', '-'), '[[:space:],?!]+', '', 'g'))`;
}

// The ordered numbers distinguish thresholds and dates in recurring questions.
function titleKeys(rows: SQL) {
  return sql`
    select id, category_id, (event_deadline at time zone 'Asia/Seoul')::date as deadline_day,
           compact,
           array(select token[1] || trim_scale(token[2]::numeric)::text || token[3]
                 from regexp_matches(compact, ${NUMBER_WITH_UNIT}, 'g') as n(token)) as numbers
    from (
      select id, category_id, event_deadline,
             ${compactMarketTitle(sql`title`)} as compact
      from (${rows}) as source_rows
    ) as normalized`;
}

/**
 * P44 (#437): exact questions also match across categories. For near matches require the
 * same category and compatible observation dates (a draft may have no date). Materialize
 * each title's keys once per read, even when checking a whole bulk preview. Only the five
 * best ids per question leave PostgreSQL. pg_trgm is available since migration 0033.
 */
function candidatePairs(executor: Executor, subjects: SQL) {
  const others = sql`select ${fields} from ${markets}
    where ${inArray(markets.status, ['draft', ...MARKET_REVIEW_UNFINISHED_STATUSES])}
      and not exists (select 1 from ${schema.issueDraftRuns}
        where ${schema.issueDraftRuns.marketId} = ${markets.id}
          and ${inArray(schema.issueDraftRuns.lifecycle, ['discarded', 'requested', 'replaced'])})`;
  return executor
    .select({
      subjectId: sql<string>`ranked.subject_id`,
      candidateId: sql<string>`ranked.candidate_id`,
    })
    .from(
      sql`(
      with subjects as materialized (${titleKeys(subjects)}),
           others as materialized (${titleKeys(others)})
      select s.id as subject_id, o.id as candidate_id,
             row_number() over (
               partition by s.id
               order by (s.compact = o.compact) desc, similarity(s.compact, o.compact) desc, o.id
             ) as position
      from subjects s join others o on s.id <> o.id and s.numbers = o.numbers
      where s.compact <> '' and (
        s.compact = o.compact or (
          s.category_id = o.category_id
          and (s.deadline_day is null or o.deadline_day is null or s.deadline_day = o.deadline_day)
          and similarity(s.compact, o.compact) >= ${MIN_SIMILARITY}
        )
      )
    ) as ranked`,
    )
    .where(sql`ranked.position <= ${LIMIT}`)
    .orderBy(sql`ranked.subject_id, ranked.position`);
}

/** Use the content being validated, which may differ from the row currently in storage. */
export async function similarMarketIds(executor: Executor, row: Subject): Promise<string[]> {
  const subjects = sql`select ${row.id}::uuid as id, ${row.title}::text as title,
    ${row.categoryId}::integer as category_id, ${row.eventDeadline?.toISOString() ?? null}::timestamptz as event_deadline`;
  return (await candidatePairs(executor, subjects)).map(({ candidateId }) => candidateId);
}

/** One read for a bulk preview. Include an empty list for every id without a candidate. */
export async function similarMarketsById(
  executor: Executor,
  ids: readonly string[],
): Promise<Map<string, string[]>> {
  const matches = new Map<string, string[]>(ids.map((id) => [id, []]));
  if (matches.size === 0) return matches;
  const subjects = sql`select ${fields} from ${markets} where ${inArray(markets.id, [...matches.keys()])}`;
  for (const { subjectId, candidateId } of await candidatePairs(executor, subjects)) {
    matches.get(subjectId)?.push(candidateId);
  }
  return matches;
}
