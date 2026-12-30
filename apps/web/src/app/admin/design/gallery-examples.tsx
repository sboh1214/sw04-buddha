'use client';

import { Badge, Box, Card, Grid, HStack, Heading, Stack, Table, Text } from '@chakra-ui/react';
import { CoreRules } from '@/components/market/core-rules';
import { MarketCardView } from '@/components/market/market-card';
import { MarketTimelineCard } from '@/components/market/market-timeline-card';
import { OrderBookRow, OrderBookView } from '@/components/market/order-book';
import { OrderNumberField } from '@/components/market/order-number-field';
import { ExecutionPlot } from '@/components/market/probability-chart';
import { KstTimeZone } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import type { MarketSummary } from '@/lib/api';
import { chartLayout } from '@/lib/chart';
import { formatKst, formatRemaining, SEOUL_TIME_ZONE } from '@/lib/datetime';
import { formatContracts } from '@/lib/market-admin';
import { marketStatusLabel } from '@/lib/market-status';
import { contractSideLabel } from '@/lib/order-confirm';

export const GALLERY_SAMPLES = [
  'standard',
  'long',
  'empty',
  'partial',
  'late',
  'keyboard',
] as const;
type Sample = (typeof GALLERY_SAMPLES)[number];

// One fictional market, one frozen book. NO's last price is 40, its ask is 41.
const NOW = '2027-06-29T06:00:00.000Z';
const CLOSE = '2027-06-30T09:00:00.000Z';
const YES_ASK = 60;
const REQUESTED = 3;
const FILLED = 1;
const fills = [
  { fillId: '1', ts: '2027-06-29T05:02:00.000Z', pYesBp: 5400, quantity: 1 },
  { fillId: '2', ts: '2027-06-29T05:14:00.000Z', pYesBp: 5600, quantity: 2 },
  { fillId: '3', ts: '2027-06-29T05:29:00.000Z', pYesBp: 5500, quantity: 1 },
  { fillId: '4', ts: '2027-06-29T05:37:00.000Z', pYesBp: 5900, quantity: 3 },
  { fillId: '5', ts: '2027-06-29T05:54:00.000Z', pYesBp: 6000, quantity: 1 },
] as const;
const last = fills[4];
const plot = chartLayout(
  { from: '2027-06-29T05:00:00.000Z', to: NOW, points: fills, tradeCount: fills.length },
  { bp: last.pYesBp, lastFillAt: last.ts, tradeCount: fills.length },
  false,
);

function exampleMarket(sample: Sample): MarketSummary {
  const empty = sample === 'empty';
  const late = sample === 'late';
  return {
    id: 'example',
    slug: 'example',
    category: { slug: 'society', nameKo: copy.designSampleCategory },
    title: sample === 'long' ? copy.designSampleLongTitle : copy.designSampleTitle,
    imageUrl: null,
    representativeTheme: null,
    series: null,
    status: late ? 'closed' : 'open',
    judgementDelayed: late,
    disputeUnderReview: false,
    lastPrice: empty ? null : last.pYesBp / 100,
    lastFillAt: empty ? null : last.ts,
    bestAsks: late ? undefined : empty ? { yes: null, no: null } : { yes: YES_ASK, no: 41 },
    volumeCoin: empty ? '0' : '458',
    tradeCount: empty ? 0 : fills.length,
    traderCount: empty ? 0 : 4,
    statsRevision: empty ? '0' : String(fills.length),
    closeAt: CLOSE,
    openAt: '2027-06-27T00:00:00.000Z',
    scheduledOpenAt: '2027-06-27T00:00:00.000Z',
    resolvedResult: null,
    judgementVersion: null,
    disputeDeadline: null,
    disputeOpen: false,
    statusEventId: late ? '2' : '1',
    createdAt: '2027-06-26T00:00:00.000Z',
  };
}

function PartialOrder() {
  return (
    <Card.Root size="sm" data-testid="design-example-order">
      <Card.Body gap="4">
        <Stack gap="1">
          <Heading as="h6" size="sm">
            {copy.designSampleBeforeOrder}
          </Heading>
          <Table.Root size="sm" tableLayout="fixed" aria-label={copy.designSampleBeforeOrder}>
            <Table.Header>
              <Table.Row>
                <Table.ColumnHeader px="1">{copy.marketBookPrice}</Table.ColumnHeader>
                <Table.ColumnHeader px="1" textAlign="end">
                  {copy.marketBookQty}
                </Table.ColumnHeader>
                <Table.ColumnHeader px="1" textAlign="end">
                  {copy.marketBookCumulative}
                </Table.ColumnHeader>
              </Table.Row>
            </Table.Header>
            <Table.Body>
              <OrderBookRow
                outcome="YES"
                side="asks"
                priceCoin={YES_ASK}
                qty={FILLED}
                cumulativeQty={FILLED}
              />
            </Table.Body>
          </Table.Root>
        </Stack>
        <HStack justify="space-between" wrap="wrap">
          <Heading as="h6" size="sm">
            {contractSideLabel('YES', 'buy')} · {copy.orderKindGtc}
          </Heading>
          <Badge colorPalette="orange">{copy.orderStatusPartiallyFilled}</Badge>
        </HStack>
        <Grid as="dl" templateColumns="repeat(3, minmax(0, 1fr))" gap="2">
          {(
            [
              [copy.orderOrderedQty, REQUESTED],
              [copy.orderFilledQty, FILLED],
              [copy.orderRestingQty, REQUESTED - FILLED],
            ] as const
          ).map(([label, qty]) => (
            <Box key={label}>
              <Text as="dt" fontSize="xs" color="fg.muted">
                {label}
              </Text>
              <Text as="dd" fontWeight="semibold" fontVariantNumeric="tabular-nums">
                {formatContracts(qty)}
              </Text>
            </Box>
          ))}
        </Grid>
      </Card.Body>
    </Card.Root>
  );
}

function OrderKeyboard() {
  return (
    <Card.Root size="sm" data-testid="design-example-keypad">
      <Card.Body gap="3">
        <Heading as="h6" size="sm">
          {contractSideLabel('YES', 'buy')} · {copy.orderKindGtc}
        </Heading>
        <OrderNumberField field="limit" value={String(YES_ASK)} />
        <OrderNumberField field="qty" value={String(REQUESTED)} />
        <Text fontSize="xs" color="fg.muted">
          {copy.designSampleKeypad}
        </Text>
        <Grid
          aria-hidden="true"
          templateColumns="repeat(3, 1fr)"
          bg="bg.muted"
          borderRadius="l2"
          gap="1"
          p="1.5"
        >
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, null, 0, copy.designSampleBackspace].map((key) =>
            key === null ? (
              <Box key="blank" />
            ) : (
              <Text
                key={key}
                textAlign="center"
                py="1"
                bg="surface.card"
                borderRadius="l2"
                fontWeight="medium"
              >
                {key}
              </Text>
            ),
          )}
        </Grid>
      </Card.Body>
    </Card.Root>
  );
}

function Detail({ sample, market }: { sample: Sample; market: MarketSummary }) {
  switch (sample) {
    case 'standard':
      return (
        <Stack gap="4" px="1" py="2">
          <Heading as="h6" size="sm">
            {copy.chartLabel} · {copy.chartRangeHour}
          </Heading>
          <ExecutionPlot layout={plot} status="open" side="YES" label={market.title} />
          <Text fontSize="xs" color="fg.muted">
            {copy.marketPriceNotice}
          </Text>
        </Stack>
      );
    case 'long':
      // The lane stays phone-sized even on a wide desktop. Keep the rule labels above the values.
      return (
        <Box
          css={{ '& dl > div': { flexDirection: 'column', gap: '1' }, '& dt': { minWidth: '0' } }}
        >
          <CoreRules
            headingAs="h6"
            market={{
              yesCondition: copy.designSampleCondition,
              closeAt: market.closeAt,
              judgementTimeZone: SEOUL_TIME_ZONE,
              primarySource: { name: copy.designSampleSource, url: '' },
            }}
          />
        </Box>
      );
    case 'empty': {
      const empty = { asks: [], bids: [], bestAskCoin: null, bestBidCoin: null };
      return (
        <OrderBookView
          headingAs="h6"
          view="ready"
          outcome="YES"
          book={{
            marketId: market.id,
            readStartedAt: market.createdAt,
            asOf: market.createdAt,
            marketRejectReason: null,
            contracts: [
              { outcome: 'YES', ...empty },
              { outcome: 'NO', ...empty },
            ],
          }}
          expanded={{ 'yes-asks': false, 'yes-bids': false, 'no-asks': false, 'no-bids': false }}
          showLiquidityHint={false}
          onToggle={() => undefined}
          onRetry={() => undefined}
        />
      );
    }
    case 'partial':
      return <PartialOrder />;
    case 'late':
      return (
        <Box
          css={{
            '& .chakra-timeline__content > div': {
              gridTemplateColumns: 'minmax(0, 1fr)',
              gap: '0.5',
            },
          }}
        >
          <MarketTimelineCard
            headingAs="h6"
            statusLabel={marketStatusLabel(market)}
            judgementTimeZone={SEOUL_TIME_ZONE}
            rows={[
              { id: 'close', label: copy.marketTradingClose, at: market.closeAt },
              { id: 'judgement', label: copy.marketJudgementAt, at: '2027-07-02T00:00:00.000Z' },
              { id: 'next-review', label: copy.marketNextReviewAt, at: '2027-07-02T07:00:00.000Z' },
            ]}
          />
        </Box>
      );
    case 'keyboard':
      return <OrderKeyboard />;
  }
}

export function GalleryExample({ sample }: { sample: Sample }) {
  const market = exampleMarket(sample);
  const clock = Date.parse(sample === 'late' ? '2027-07-02T03:00:00.000Z' : NOW);
  return (
    <KstTimeZone>
      <Stack gap="3" minW="0" overflowWrap="anywhere" data-testid={`design-example-${sample}`}>
        <MarketCardView
          market={market}
          clock={clock}
          iconSlug={market.category.slug}
          titleAs="h6"
          formatDateTime={formatKst}
          countdown={
            <Text as="span" textStyle="bodyXs" color="fg.muted">
              {market.status === 'closed'
                ? copy.marketClosed
                : `${copy.marketCloseAt} ${formatRemaining(market.closeAt, clock)}`}
            </Text>
          }
          showQuotes
          data-testid="design-example-card"
        />
        <Detail sample={sample} market={market} />
      </Stack>
    </KstTimeZone>
  );
}
