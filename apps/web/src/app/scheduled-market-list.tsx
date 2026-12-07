'use client';

import { Heading, Stack, Text } from '@chakra-ui/react';
import { copy } from '@/copy';
import { useScheduledMarkets } from '@/hooks/use-markets';
import { scheduledSectionFilters } from '@/lib/home-view';
import { type HomeFilters, type ScheduledListFilters } from '@/lib/market-keys';
import { MarketGrid } from './market-list';

export interface ScheduledMarketListProps {
  /** The SAME object the page put in the open list's cache key (`MarketList`'s `filters`). */
  filters: HomeFilters;
  /**
   * The instant the section's countdowns measure against: the server's own read time of the
   * section's first page, carried down from the page as `MarketList`'s `now` is — absent when the
   * prefetch failed, and each badge then shows the absolute close time until it has mounted.
   */
  now?: number;
}

/**
 * 개장 예정 on the home (ADR-0210, owner answer D-1 of 2026-12-05: "Each category page gets a
 * '개장 예정' list under the open markets (sorted by close)", amending ADR-0061 decision 1 item 13
 * and ADR-0065): below the open grid and outside it (`market-list`), the public SCHEDULED markets
 * of the view's category — 전체, a top-level category with every leaf under it, or one leaf — by
 * 마감 임박 whatever order the open list is on, one page per 더 보기 (`MarketGrid`, its rungs under
 * test ids of their own so the open grid's stay one each). Nothing in the 관심 시장 view
 * (`scheduledSectionFilters`), which is the member's watched open markets alone.
 *
 * Nothing either while the section holds no card: none is scheduled, its first read is still out
 * (the page read it on the server, so the HTML already has it unless that read failed), or that
 * read failed — it is a list beside the home's own, which says its own failures, as the theme row
 * above it does (home-themes.tsx). With no open market the open list keeps its own line
 * (`copy.marketsEmpty`, which is still true of it) and this section follows it, so a category
 * holding only 개장 예정 markets never looks empty. Once it has cards, a refresh or a 더 보기 that
 * failed says so above them, as on the open grid.
 *
 * The cards are the open grid's and live the same way: the query sits under `['markets']`
 * (`scheduledMarketsKey`), so the socket's `market:status` moves a card that opens to 거래 중 in
 * place, and a market sent back to a draft (a seed market withdrawn at its close, ADR-0210) leaves
 * at the list's next read (`applyStatus` writes no status a member does not see).
 */
export function ScheduledMarketList({ filters, now }: ScheduledMarketListProps) {
  const section = scheduledSectionFilters(filters);
  return section === undefined ? null : <ScheduledSection filters={section} now={now} />;
}

function ScheduledSection({ filters, now }: { filters: ScheduledListFilters; now?: number }) {
  const list = useScheduledMarkets(filters);
  const rows = list.data?.pages.flatMap((page) => page.items) ?? [];
  if (rows.length === 0) return null;
  return (
    <Stack
      as="section"
      gap="3"
      aria-labelledby="scheduled-market-list-title"
      data-testid="scheduled-market-list"
    >
      <Stack gap="1">
        <Heading as="h2" size="lg" id="scheduled-market-list-title">
          {copy.homeScheduledTitle}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.homeScheduledHint}
        </Text>
      </Stack>
      {/* No empty message: the section is drawn only with a card in it. The cards' titles are
          `h3`, under this section's `h2`. */}
      <MarketGrid
        list={list}
        now={now}
        cardTitleAs="h3"
        idPrefix="scheduled-markets"
        testId="scheduled-markets"
      />
    </Stack>
  );
}
