'use client';

import {
  Alert,
  Button,
  Card,
  Link as ChakraLink,
  Heading,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { DateTimeText } from '@/components/time-zone/time-zone-provider';
import { EmptyState } from '@/components/ui/empty-state';
import { copy } from '@/copy';
import { useMarketNews } from '@/hooks/use-market-news';
import { type MarketNewsItem } from '@/lib/api';
import { httpHrefOf } from '@/lib/market-detail';
import { listSection } from '@/lib/query-client';

/**
 * 관련 소식 (#82, ADR-0184; owner answers 82-4, 82-5, 82-8): the news items an operator entered
 * for this market, as a section of the detail — a card with its `h2`, and under it the one line
 * 82-8 gives, verbatim (`copy.marketNewsNotice`, small and muted as the chart's line), drawn in
 * every state of the list: loading, failed, empty and rows alike, as `market-price-notice` is
 * under the chart (ADR-0135). The line is outside the list's ladder for that reason.
 *
 * The list is the API's, in its order (newest publish time first, 82-4) and never re-sorted here.
 * Each row is its title — a link to the original in a new tab, with the rule source's look and
 * `rel` plus `nofollow` (`RuleSourceLink`, ADR-0184 I-16); plain text for an address that is not
 * http(s), which the API never stores (`httpHrefOf`) — then its source name and its publish time
 * in the reader's zone (`DateTimeText`, ADR-0063; no judgement-zone line, which is the rules'). No
 * operator, entry time or edit mark (ADR-0184 결정 7, I-2), no price, no YES/NO: a news item is
 * never the market's official source (ADR-0061 decision 1, item 19) and says nothing of the price
 * (82-8).
 *
 * Public (item 18): the page read the list on the server (`prefetchMarketNews`) and dehydrated
 * it, so every visitor's HTML holds it. The ladder is 최근 체결's (`listSection`): a first read that
 * failed with 다시 시도, a refresh that failed over the rows kept, and the house empty block.
 * Where the detail draws it is `DETAIL_SLOTS`' one shared slot `news` (lib/market-detail.ts).
 */
export function MarketNews({ marketId }: { marketId: string }) {
  const news = useMarketNews(marketId);
  const rows = news.data ?? [];
  const section = listSection(news, rows.length);
  return (
    <Card.Root data-testid="market-news">
      <Card.Header>
        <Stack gap="1">
          <Heading as="h2" size="md">
            {copy.marketNewsHeading}
          </Heading>
          <Text fontSize="xs" color="fg.muted" data-testid="market-news-notice">
            {copy.marketNewsNotice}
          </Text>
        </Stack>
      </Card.Header>
      <Card.Body>
        {section.stale && (
          <Alert.Root status="warning" role="status" data-testid="market-news-stale" mb="3">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{copy.marketRefreshFailed}</Alert.Description>
            </Alert.Content>
            <Button size="xs" variant="outline" ml="auto" onClick={() => void news.refetch()}>
              {copy.retry}
            </Button>
          </Alert.Root>
        )}
        {section.body === 'pending' ? (
          <Skeleton height="12" data-testid="market-news-loading" />
        ) : section.body === 'failed' ? (
          <Stack gap="2" align="flex-start" data-testid="market-news-failed">
            <Alert.Root status="error" role="alert">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{copy.errUnknown}</Alert.Description>
              </Alert.Content>
            </Alert.Root>
            <Button size="sm" variant="outline" onClick={() => void news.refetch()}>
              {copy.retry}
            </Button>
          </Stack>
        ) : section.body === 'empty' ? (
          <EmptyState message={copy.marketNewsEmpty} data-testid="market-news-empty" />
        ) : (
          <Stack as="ul" listStyleType="none" gap="3" data-testid="market-news-list">
            {rows.map((item) => (
              <NewsRow key={item.id} item={item} />
            ))}
          </Stack>
        )}
      </Card.Body>
    </Card.Root>
  );
}

/** One item: its title (the original's link), then '출처 이름 · 게시 시각' in the reader's zone. */
function NewsRow({ item }: { item: MarketNewsItem }) {
  const href = httpHrefOf(item.sourceUrl);
  return (
    <Stack as="li" gap="0.5" data-testid={`market-news-item-${item.id}`}>
      {href === null ? (
        <Text
          fontWeight="medium"
          overflowWrap="anywhere"
          data-testid={`market-news-title-${item.id}`}
        >
          {item.title}
        </Text>
      ) : (
        // Below md a focused link can rest in the band the 매수 bar covers: the page's scroll
        // padding brings it above the bar (ORDER_ENTRY_SCROLL_PADDING), and this 4px margin keeps
        // the ring clear of a rounded scroll, as the chart's guide link does. A PR choice made
        // ahead of the 375 focus check the design made it depend on (ADR-0184 I-16); e2e
        // market-news.spec.ts '관련 소식 · 375px' pins `bottom + 4 ≤ the bar's top`.
        <ChakraLink
          href={href}
          target="_blank"
          rel="noopener noreferrer nofollow"
          colorPalette="brand"
          color="colorPalette.fg"
          textDecoration="underline"
          fontWeight="medium"
          overflowWrap="anywhere"
          scrollMarginBottom="1"
          data-testid={`market-news-title-${item.id}`}
        >
          {item.title}
        </ChakraLink>
      )}
      <Text fontSize="sm" color="fg.muted" overflowWrap="anywhere">
        <span data-testid={`market-news-source-${item.id}`}>{item.sourceName}</span>
        {' · '}
        <DateTimeText iso={item.publishedAt} testId={`market-news-time-${item.id}`} />
      </Text>
    </Stack>
  );
}
