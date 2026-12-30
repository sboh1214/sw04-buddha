import { isPublicMarketStatusSql, schema } from '@buddha/db';
import type { PublicSeries, RepresentativeTheme } from '@buddha/shared';
import { and, eq, isNotNull, ne, sql, type SQLWrapper } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

const { themeMarkets, themes, markets, series, seriesOccurrences } = schema;

// The representative theme (ADR-0230 I-4, I-10): the one an admin set, else the
// market's one theme when it is in exactly one, else none. Check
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

// Both the theme's counts and a market's series refer to its current membership. An
// occurrence survives an unlink, a pause or the series ending. Only the unlink hides it.
// The unique occurrence market and the membership key give at most one row per market.
export const publishedSeriesMemberships = new QueryBuilder()
  .select({
    marketId: seriesOccurrences.marketId,
    themeId: series.themeId,
    id: series.id,
    name: series.name,
    themeSlug: themes.slug,
  })
  .from(seriesOccurrences)
  .innerJoin(series, eq(series.id, seriesOccurrences.seriesId))
  .innerJoin(themes, eq(themes.id, series.themeId))
  .innerJoin(
    themeMarkets,
    and(
      eq(themeMarkets.marketId, seriesOccurrences.marketId),
      eq(themeMarkets.themeId, series.themeId),
    ),
  )
  .where(and(ne(series.state, 'draft'), isNotNull(themes.publishedAt)))
  .as('published_series_memberships');

/** Use the status being shown, including when this is an admin's preview of a draft. */
export function publicMarketSeries(marketId: SQLWrapper, status: SQLWrapper) {
  const membership = publishedSeriesMemberships;
  return sql<PublicSeries | null>`(
    select json_build_object('id', ${membership.id}, 'name', ${membership.name}, 'themeSlug', ${membership.themeSlug})
    from ${membership}
    where ${membership.marketId} = ${marketId} and ${isPublicMarketStatusSql(status)}
  )`;
}

/** The caller read the published representative in the same snapshot. */
export function representedBy(themeId: string) {
  return sql`${markets.id} in (
    select membership.market_id from ${themeMarkets} membership
    where membership.theme_id = ${themeId} and ${representative}
  )`;
}
