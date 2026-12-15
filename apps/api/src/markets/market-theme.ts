import { schema } from '@buddha/db';
import type { RepresentativeTheme } from '@buddha/shared';
import { sql, type SQLWrapper } from 'drizzle-orm';

const { themeMarkets, themes, markets } = schema;

// SQL equivalent of representativeThemeId (ADR-0230 I-4, I-10). Check
// *all* other links, including unpublished ones. A published secondary
// membership never becomes a substitute for a private representative.
const representative = sql`(membership.representative_at is not null or not exists (
  select 1 from ${themeMarkets} other
  where other.market_id = membership.market_id and other.theme_id <> membership.theme_id
))`;

/** A scalar subquery keeps every card query at one row per market. */
export function publicRepresentativeTheme(marketId: SQLWrapper) {
  return sql<RepresentativeTheme | null>`(
    select json_build_object('id', theme.id, 'slug', theme.slug, 'name', theme.name)
    from ${themeMarkets} membership join ${themes} theme on theme.id = membership.theme_id
    where membership.market_id = ${marketId} and theme.published_at is not null
      and ${representative}
  )`;
}

/** The caller read the published representative in the same snapshot. */
export function representedBy(themeId: string) {
  return sql`${markets.id} in (
    select membership.market_id from ${themeMarkets} membership
    where membership.theme_id = ${themeId} and ${representative}
  )`;
}
