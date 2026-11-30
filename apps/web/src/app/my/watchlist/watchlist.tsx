'use client';

import { Alert, Button, Grid, Skeleton, Stack } from '@chakra-ui/react';
import NextLink from 'next/link';
import { MARKET_GRID_COLUMNS, MarketCard } from '@/components/market/market-card';
import {
  WatchlistPriceAlert,
  watchlistPriceAlertRule,
} from '@/components/market/price-alert-switch';
import { EmptyState } from '@/components/ui/empty-state';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { copy } from '@/copy';
import { useMarketSocket } from '@/hooks/use-market-socket';
import { useMe } from '@/hooks/use-me';
import { useWatchlist } from '@/hooks/use-watchlist';
import { listSection } from '@/lib/query-client';
import { watchlistRows } from '@/lib/watchlist';
import { LoadFailed, Section, SessionEnded, useSessionEnded } from '../portfolio';

type Watchlist = ReturnType<typeof useWatchlist>;

/**
 * `/my/watchlist`: MY's 관심 시장 (#89, ADR-0064). The owner's list (ADR-0061 decision 3): newest
 * watch first, every item the home grid's market card, an ended market kept with its status (the
 * card's badge) until the member unwatches it on its detail, and no cap — 더 보기 pages through
 * all of them. Personal and client-only like every MY list. Under each card of a market before its
 * close, its 가격 변동 알림 switch (#146, ADR-0183; 146-12) — not a watch control: 관심 등록 stays
 * on the detail alone (ADR-0061 decision 3).
 */
export function MyWatchlist() {
  const ended = useSessionEnded();
  const watchlist = useWatchlist();
  if (ended) return <SessionEnded />;
  return (
    <Section title={copy.myWatchlist} testId="my-watchlist">
      <WatchlistBody watchlist={watchlist} />
    </Section>
  );
}

/**
 * The list's body, for the tab and for its preview on `/my` (`limit`, MY_PREVIEW_ROWS) — one body,
 * so the preview cannot read differently from the tab (ADR-0054), its 가격 변동 알림 switches
 * included (#146: the rule from the list's first page, `watchlistPriceAlertRule`). Which rows and
 * whether 더 보기 is drawn is `watchlistRows` (lib/watchlist.ts): the preview has the newest three
 * and no 더 보기.
 *
 * The ladder is the other MY lists' (`listSection`): skeleton, error and 다시 시도, empty, cards, and
 * a refresh that failed after the cards exist keeps them under a notice instead of dropping them.
 * Every card on screen joins its market's room, as the home grid's do: the provider writes a
 * `market:tick` or a `market:status` into these pages too (realtime-provider.tsx), so a watched
 * market that closes moves its badge here without a request.
 */
export function WatchlistBody({ watchlist, limit }: { watchlist: Watchlist; limit?: number }) {
  const { rows, more } = watchlistRows(watchlist.data?.pages, watchlist.hasNextPage, limit);
  // The account the switches name (`expectedAccountId`, ADR-0091): the `Me` the screen shows.
  const accountId = useMe().data?.id;
  const rule = watchlistPriceAlertRule(watchlist.data?.pages);
  useMarketSocket(rows.map((row) => row.id));
  const section = listSection(watchlist, rows.length);
  return (
    <>
      {section.stale && (
        <Alert.Root status="warning" role="status" data-testid="my-watchlist-stale" mb="4">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{copy.marketRefreshFailed}</Alert.Description>
          </Alert.Content>
          <Button size="xs" variant="outline" ml="auto" onClick={() => void watchlist.refetch()}>
            {copy.retry}
          </Button>
        </Alert.Root>
      )}
      {section.body === 'pending' ? (
        <Skeleton height="232px" borderRadius="card" />
      ) : section.body === 'failed' ? (
        <LoadFailed message={copy.errUnknown} onRetry={() => void watchlist.refetch()} />
      ) : section.body === 'empty' ? (
        <EmptyState
          message={copy.watchlistEmpty}
          action={
            <Button asChild size="sm" variant="outline">
              <NextLink href="/">{copy.navExplore}</NextLink>
            </Button>
          }
          data-testid="my-watchlist-empty"
        />
      ) : (
        <Stack gap="4">
          <Grid
            templateColumns={MARKET_GRID_COLUMNS}
            columnGap="4"
            rowGap="2"
            data-testid="my-watchlist-grid"
          >
            {rows.map((row) => (
              // Two rows of the list's grid per market (subgrid): the cards of a visual row share
              // one track and stretch to it, as when the card was the grid's item (its footer on
              // the bottom edge, market-card.tsx), and the switch or the '준비 중' line sits in the
              // shared track under it, outside the card's link (146-12, ADR-0183 I-13). A card with
              // nothing under it (past its close) is not stretched by a neighbour's switch. The rows
              // are 8px apart and the switch keeps 8px under it (`WatchlistPriceAlert`), so a row of
              // cards is 16px — the columns' gap — from the next, with or without switches.
              <Grid key={row.id} gridRow="span 2" templateRows="subgrid">
                {/* `h4`: under the section's `h3` on the tab and on the summary alike. */}
                <MarketCard market={row} titleAs="h4" />
                {accountId !== undefined && (
                  <WatchlistPriceAlert row={row} rule={rule} accountId={accountId} />
                )}
              </Grid>
            ))}
          </Grid>
          {more && (
            <>
              {/* A 더 보기 that failed: the cards stay, the message above the button that asks
                  again (owner decision 2026-10-20 7). Never on the preview, which has no 더 보기. */}
              <LoadMoreFailed
                list={watchlist}
                message={copy.errUnknown}
                data-testid="my-watchlist-more-failed"
              />
              <Button
                alignSelf="center"
                size="sm"
                variant="ghost"
                loading={watchlist.isFetchingNextPage}
                onClick={() => void watchlist.fetchNextPage()}
                data-testid="my-watchlist-more"
              >
                {copy.loadMore}
              </Button>
            </>
          )}
        </Stack>
      )}
    </>
  );
}
