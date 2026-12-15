'use client';

import { isPreCloseMarketStatus } from '@buddha/shared';
import { Badge, Box, Card, Heading, HStack, Stack, Text, Timeline } from '@chakra-ui/react';
import { DateTimeText } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import { useInstantReached } from '@/hooks/use-instant-reached';
import { nextReviewWaitAt, shownJudgementDelay } from '@/lib/market-detail';
import { marketStatusLabel } from '@/lib/market-status';
import { marketTimeline, type TimelineMarket } from '@/lib/market-timeline';
import { MarketJudgingRecord } from './market-judging-record';

export function MarketTimeline({
  market,
  now,
}: {
  market: TimelineMarket | undefined;
  now?: number;
}) {
  // The close worker may trail closeAt. Advance the label on the same server
  // clock as the countdown without changing the status or fetching again.
  const snapshot = market?.publicReadRejected ? { ...market, judgingRecordStale: true } : market;
  const at =
    !market || snapshot?.judgingRecordStale
      ? null
      : isPreCloseMarketStatus(market.status)
        ? market.closeAt
        : market.status === 'provisional' && market.disputeOpen
          ? market.disputeDeadline
          : nextReviewWaitAt(shownJudgementDelay(market));
  const reached = useInstantReached(at, now);
  const rows = market ? marketTimeline(market, reached && at ? Date.parse(at) : now) : [];
  return (
    <Stack gap="6">
      {market && (
        <Card.Root data-testid="market-timeline">
          <Card.Header>
            <HStack justify="space-between" wrap="wrap">
              <Heading as="h2" size="md">
                {copy.marketDetailTimeline}
              </Heading>
              <Badge data-testid="market-timeline-status">{marketStatusLabel(market)}</Badge>
            </HStack>
          </Card.Header>
          <Card.Body>
            {rows.length === 0 ? (
              <Text color="fg.muted" data-testid="market-timeline-stale">
                {copy.judgingRecordStale}
              </Text>
            ) : (
              <Timeline.Root as="ol" variant="outline" size="sm">
                {rows.map((row) => {
                  const id = `market-timeline-${row.id}`;
                  return (
                    <Timeline.Item as="li" key={row.id} data-testid={id} gap="3">
                      <Timeline.Connector aria-hidden="true">
                        <Timeline.Separator />
                        <Timeline.Indicator colorPalette="brand" borderColor="colorPalette.fg" />
                      </Timeline.Connector>
                      <Timeline.Content
                        minW="0"
                        fontSize="sm"
                        pb={row.id === 'settled' || row.id === 'cancelled' ? 0 : '4'}
                      >
                        <Box
                          display="grid"
                          gridTemplateColumns={{ base: '1fr', md: '9rem 1fr' }}
                          gap={{ base: '0.5', md: '3' }}
                        >
                          <Text fontWeight="medium">{row.label}</Text>
                          <Box>
                            {row.note && <Text>{row.note}</Text>}
                            {row.at ? (
                              <DateTimeText
                                iso={row.at}
                                judgementTimeZone={market.judgementTimeZone}
                                testId={id}
                              />
                            ) : (
                              !row.note && '—'
                            )}
                          </Box>
                        </Box>
                      </Timeline.Content>
                    </Timeline.Item>
                  );
                })}
              </Timeline.Root>
            )}
          </Card.Body>
        </Card.Root>
      )}
      <MarketJudgingRecord market={snapshot} testId="market-judging-record" />
    </Stack>
  );
}
