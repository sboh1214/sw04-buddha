'use client';

import { Stack } from '@chakra-ui/react';
import { useInstantReached } from '@/hooks/use-instant-reached';
import { nextReviewWaitAt, shownJudgementDelay } from '@/lib/market-detail';
import { marketStatusLabel } from '@/lib/market-status';
import { closesOnSchedule, marketTimeline, type TimelineMarket } from '@/lib/market-timeline';
import { MarketJudgingRecord } from './market-judging-record';
import { MarketTimelineCard } from './market-timeline-card';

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
      : closesOnSchedule(market.status)
        ? market.closeAt
        : market.status === 'provisional' && market.disputeOpen
          ? market.disputeDeadline
          : nextReviewWaitAt(shownJudgementDelay(market));
  const reached = useInstantReached(at, now);
  const rows = market ? marketTimeline(market, reached && at ? Date.parse(at) : now) : [];
  return (
    <Stack gap="6">
      {market && (
        <MarketTimelineCard
          statusLabel={marketStatusLabel(market)}
          rows={rows}
          judgementTimeZone={market.judgementTimeZone}
        />
      )}
      <MarketJudgingRecord market={snapshot} testId="market-judging-record" />
    </Stack>
  );
}
