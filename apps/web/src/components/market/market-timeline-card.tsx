import { Badge, Box, Card, Heading, HStack, Text, Timeline } from '@chakra-ui/react';
import { DateTimeText } from '@/components/time-zone/time-zone-provider';
import { copy } from '@/copy';
import type { marketTimeline, TimelineMarket } from '@/lib/market-timeline';

/** Draw only the published milestones selected by the caller, in their supplied order. */
export function MarketTimelineCard({
  headingAs = 'h2',
  statusLabel,
  rows,
  judgementTimeZone,
}: {
  headingAs?: 'h2' | 'h6';
  statusLabel: string;
  rows: Readonly<ReturnType<typeof marketTimeline>>;
  judgementTimeZone: TimelineMarket['judgementTimeZone'];
}) {
  return (
    <Card.Root data-testid="market-timeline">
      <Card.Header>
        <HStack justify="space-between" wrap="wrap">
          <Heading as={headingAs} size="md">
            {copy.marketDetailTimeline}
          </Heading>
          <Badge data-testid="market-timeline-status">{statusLabel}</Badge>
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
                            judgementTimeZone={judgementTimeZone}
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
  );
}
