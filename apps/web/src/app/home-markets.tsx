'use client';

import { Grid, Heading, Stack, Text } from '@chakra-ui/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { MARKET_GRID_COLUMNS, MarketCard } from '@/components/market/market-card';
import { copy } from '@/copy';
import { useMarketSocket } from '@/hooks/use-market-socket';
import { useHomeMarkets, useMarkets } from '@/hooks/use-markets';
import { type MarketSummary } from '@/lib/api';
import { tickingNow } from '@/lib/datetime';
import { arrangeHomeMarkets } from '@/lib/home-sections';
import { isWatchlistView, listEmptyMessage } from '@/lib/home-view';
import { type HomeFilters, type MarketFilters } from '@/lib/market-keys';
import { MarketGrid, WatchlistViewList } from './market-list';
import { ScheduledMarketList } from './scheduled-market-list';

interface HomeReadTimes {
  now?: number;
  sectionsNow?: number;
  scheduledNow?: number;
}

/** The private view has no public reads or rooms, even on a warm cache. */
export function HomeMarketSections({
  filters,
  ...times
}: HomeReadTimes & { filters: HomeFilters }) {
  return isWatchlistView(filters) ? (
    <WatchlistViewList filters={filters} testId="market-list" />
  ) : (
    // Keep a sort change's cards while it loads, but never another category's.
    <PublicMarketList key={filters.category ?? ''} filters={filters} {...times} />
  );
}

function PublicMarketList({
  filters,
  now,
  sectionsNow,
  scheduledNow,
}: HomeReadTimes & { filters: MarketFilters }) {
  const markets = useMarkets(filters);
  const home = useHomeMarkets(filters);
  const sections = home.data;
  useMarketSocket(
    sections
      ? [...sections.featured, ...sections.closing, ...sections.settled].map((row) => row.id)
      : [],
  );

  // The two reads run concurrently. A closure or slot expiry matters to both
  // grids, even if no socket event arrives. Keep one timer for the next one.
  const [anchor] = useState(Math.max(now ?? 0, sectionsNow ?? 0) || undefined);
  const [clock, setClock] = useState(anchor);
  const start = useRef<number | undefined>(undefined);
  const loaded = markets.data?.pages.flatMap((page) => page.items) ?? [];
  const { featured, tradable, closing, settled, shown, nextChange } = arrangeHomeMarkets(
    loaded,
    sections,
    filters.category,
    clock,
    markets.dataUpdatedAt > home.dataUpdatedAt,
  );
  useEffect(() => {
    start.current ??= performance.now();
    const origin = start.current;
    function check() {
      const current = tickingNow(anchor, performance.now() - origin, Date.now());
      if (clock === undefined || (nextChange !== undefined && nextChange <= current)) {
        setClock(current);
      } else if (nextChange !== undefined) {
        timer = setTimeout(check, Math.min(nextChange - current, 86_400_000));
      }
    }
    let timer = setTimeout(check, 0);
    return () => clearTimeout(timer);
  }, [anchor, clock, nextChange]);

  // A timer or either read can move a card between sections. An existing
  // card keeps its own clock. Only the original render may start at SSR.
  const original =
    (home.dataUpdatedAt || undefined) === sectionsNow &&
    (markets.dataUpdatedAt || undefined) === now &&
    clock === anchor;
  const sectionAnchor = original ? sectionsNow : undefined;
  const grid = (
    <MarketGrid
      list={markets}
      visibleRows={tradable}
      cardTitleAs="h3"
      now={original ? now : undefined}
      testId="market-list"
      emptyMessage={featured.length || closing.length ? undefined : listEmptyMessage(filters)}
    />
  );
  return (
    <>
      <SectionCards
        name="featured"
        title={copy.homeFeaturedTitle}
        hint={copy.homeFeaturedHint}
        rows={featured}
        now={sectionAnchor}
      />
      {tradable.length > 0 ? (
        <Section name="tradable" title={copy.homeTradableTitle}>
          {grid}
        </Section>
      ) : (
        grid
      )}
      <SectionCards
        name="closing"
        title={copy.homeClosingTitle}
        rows={closing}
        now={sectionAnchor}
      />
      <SectionCards
        name="settled"
        title={copy.homeSettledTitle}
        rows={settled}
        now={sectionAnchor}
      />
      <ScheduledMarketList
        filters={filters}
        now={original ? scheduledNow : undefined}
        excludeIds={shown}
      />
    </>
  );
}

interface SectionProps {
  name: 'featured' | 'tradable' | 'closing' | 'settled';
  title: string;
  hint?: string;
}

function Section({ name, title, hint, children }: SectionProps & { children: ReactNode }) {
  const id = `home-${name}`;
  return (
    <Stack as="section" gap="3" data-testid={id} aria-labelledby={`${id}-title`}>
      <Stack gap="1">
        <Heading as="h2" size="lg" id={`${id}-title`}>
          {title}
        </Heading>
        {hint && (
          <Text fontSize="sm" color="fg.muted">
            {hint}
          </Text>
        )}
      </Stack>
      {children}
    </Stack>
  );
}

function SectionCards({
  rows,
  now,
  ...section
}: SectionProps & { rows: MarketSummary[]; now?: number }) {
  if (!rows.length) return null;
  return (
    <Section {...section}>
      <Grid templateColumns={MARKET_GRID_COLUMNS} gap="4" data-testid={`home-${section.name}-grid`}>
        {rows.map((row) => (
          <MarketCard key={row.id} market={row} now={now} titleAs="h3" />
        ))}
      </Grid>
    </Section>
  );
}
