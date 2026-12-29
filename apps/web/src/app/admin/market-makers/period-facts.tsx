'use client';

import { Heading, Stack, Text } from '@chakra-ui/react';
import { marketMakerProtectionReasonSchema, type MarketMakerPeriodMetrics } from '@buddha/shared';
import { copy } from '@/copy';
import { formatKst } from '@/lib/datetime';
import { metricsCount, metricsPercent, metricsSeconds } from '@/lib/market-maker-metrics';
import { MetricsFields } from './metrics-facts';
import { PROTECTION_REASON_LABEL } from './protection';

/** The latest request's immutable facts; parent query guards the administrator and freshness. */
export function MakerPeriodFacts({ period }: { period: MarketMakerPeriodMetrics }) {
  const { activity, protection, supply } = period;
  const unfilled = activity.humanUnfilled;
  const ratio = (value: string | null) => (value === null ? '—' : metricsPercent(value));
  return (
    <Stack gap="4" data-testid="maker-period-metrics">
      <Heading as="h4" size="sm">
        {copy.makerPeriodTitle}
      </Heading>
      <Text fontSize="sm">
        {period.window.from
          ? `${formatKst(period.window.from)} – ${formatKst(period.window.to)}`
          : copy.makerPeriodNotOpened}
      </Text>
      <Text fontSize="sm">{copy.makerPeriodOrdersGuide}</Text>
      {activity.coverage === 'unavailable' && (
        <Text role="status" fontSize="sm">
          {copy.makerPeriodUnobserved}
        </Text>
      )}
      <MetricsFields
        fields={[
          [copy.makerPeriodPosted, activity.bot ? metricsCount(activity.bot.postedQty) : '—'],
          [copy.makerPeriodFilled, activity.bot ? metricsCount(activity.bot.filledQty) : '—'],
          [copy.makerPeriodFillRate, activity.bot ? ratio(activity.bot.fillBp) : '—'],
          [
            copy.makerPeriodIocOrders,
            activity.humanIoc ? metricsCount(activity.humanIoc.orders) : '—',
          ],
          [
            copy.makerPeriodIocFilled,
            activity.humanIoc ? metricsCount(activity.humanIoc.filledOrders) : '—',
          ],
          [copy.makerPeriodIocRate, activity.humanIoc ? ratio(activity.humanIoc.fillBp) : '—'],
        ]}
      />
      <Heading as="h4" size="sm">
        {copy.makerPeriodUnfilled}
      </Heading>
      <MetricsFields
        fields={[
          [copy.makerPeriodUnfilledAssets, unfilled ? metricsCount(unfilled.assets) : '—'],
          [copy.makerPeriodUnfilledNoQuote, unfilled ? metricsCount(unfilled.noQuote) : '—'],
          [copy.makerPeriodUnfilledPriceLimit, unfilled ? metricsCount(unfilled.priceLimit) : '—'],
          [copy.makerPeriodUnfilledRemainder, unfilled ? metricsCount(unfilled.iocRemainder) : '—'],
        ]}
      />
      <Heading as="h4" size="sm">
        {copy.makerPeriodProtection}
      </Heading>
      <MetricsFields
        fields={[
          ...marketMakerProtectionReasonSchema.options.map(
            (reason) =>
              [
                `${copy.makerPeriodProtectionEntries} · ${PROTECTION_REASON_LABEL[reason]}`,
                metricsCount(protection.entries[reason]),
              ] as const,
          ),
          [copy.makerPeriodTrials, metricsCount(protection.trials)],
          [copy.makerPeriodFailedTrials, metricsCount(protection.failedTrials)],
          [copy.makerPeriodFalseAlarms, metricsCount(protection.falseAlarms)],
        ]}
      />
      <Heading as="h4" size="sm">
        {copy.makerPeriodSupply}
      </Heading>
      <Text fontSize="sm">{copy.makerPeriodSupplyGuide}</Text>
      <Text fontSize="sm">{copy.makerPeriodSupplyLimits}</Text>
      {supply.coverage === 'unavailable' ? (
        <Text role="status">{copy.makerPeriodUnobserved}</Text>
      ) : (
        <>
          {supply.coverage === 'partial' && (
            <Text role="status" fontSize="sm">
              {copy.makerPeriodPartialSupply}
            </Text>
          )}
          <Text fontSize="sm">
            {copy.makerPeriodObserved}: {formatKst(supply.observedFrom!)} –{' '}
            {formatKst(supply.observedTo!)}
          </Text>
          <MetricsFields
            fields={[
              [copy.makerPeriodOpenSeconds, metricsSeconds(supply.openMs)],
              [copy.makerPeriodBotGap, metricsSeconds(supply.botGapMs)],
              [copy.makerPeriodCombinedGap, metricsSeconds(supply.combinedGapMs)],
            ]}
          />
        </>
      )}
    </Stack>
  );
}
