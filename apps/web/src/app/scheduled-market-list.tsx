'use client';

import { Heading, Stack, Text } from '@chakra-ui/react';
import { copy } from '@/copy';
import { useScheduledMarkets } from '@/hooks/use-markets';
import { scheduledSectionFilters } from '@/lib/home-view';
import { type HomeFilters, type ScheduledListFilters } from '@/lib/market-keys';
import { MarketGrid } from './market-list';

export interface ScheduledMarketListProps {
  /** The SAME object the page put in the open list's cache key (`HomeMarketSections`'s `filters`). */
  filters: HomeFilters;
  /**
   * The instant the section's countdowns measure against: the server's own read time of the
   * section's first page, carried down from the page as `HomeMarketSections`'s `now` is — absent when the
   * prefetch failed, and each badge then shows the absolute close time until it has mounted.
   */
  now?: number;
  excludeIds?: ReadonlySet<string>;
}

/**
 * Only 전체 shows scheduled cards (ADR-0215 M15-D28). If one opens between
 * reads, drop it from this section immediately, even before the next page
 * snapshot. A failed optional first read leaves the home usable.
 */
export function ScheduledMarketList({ filters, ...rest }: ScheduledMarketListProps) {
  const section = scheduledSectionFilters(filters);
  return section === undefined ? null : <ScheduledSection filters={section} {...rest} />;
}

function ScheduledSection({
  filters,
  now,
  excludeIds,
}: {
  filters: ScheduledListFilters;
  now?: number;
  excludeIds?: ReadonlySet<string>;
}) {
  const list = useScheduledMarkets(filters);
  const seen = new Set(excludeIds);
  const rows =
    list.data?.pages
      .flatMap((page) => page.items)
      .filter((row) => {
        if (row.status !== 'scheduled' || seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      }) ?? [];
  if (rows.length === 0 && !list.hasNextPage) return null;
  const grid = (
    <MarketGrid
      list={list}
      visibleRows={rows}
      now={now}
      cardTitleAs="h3"
      idPrefix="scheduled-markets"
      testId="scheduled-markets"
    />
  );
  if (rows.length === 0) return grid;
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
      {grid}
    </Stack>
  );
}
