import { Badge, Box, Heading, HStack, SimpleGrid, Stack, Text } from '@chakra-ui/react';
import { formatCoin, RELEASE_SETTING_STATUS_LABELS } from '@buddha/shared';
import { copy } from '@/copy';
import type { AdminMarketMakerMetricsListItem, AdminMarketMakerMetricsOverview } from '@/lib/api';
import { metricsCount, metricsPercent } from '@/lib/market-maker-metrics';

type Limits = AdminMarketMakerMetricsOverview['limits'];
const limitLabels = {
  fundedMarkets: copy.makerConsoleMarketCount,
  allocatedCoin: copy.makerConsoleAllocation,
  reservedLossCoin: copy.makerConsoleReservation,
  lossBudgetCoin: copy.makerConsoleLoss,
} satisfies Record<keyof Limits, string>;
const coin = (value: string) => formatCoin(BigInt(value));

/** Current limits are independent of the all-time totals, and of list pagination. */
export function MakerLimits({ limits }: { limits: Limits }) {
  const budget = limits.lossBudgetCoin;
  return (
    <Stack gap="3" data-testid="maker-console-limits" overflowWrap="anywhere">
      <Heading as="h4" size="md">
        {copy.makerConsoleLimits}
      </Heading>
      <Text fontSize="sm">{copy.makerConsoleLimitHelp}</Text>
      <SimpleGrid columns={{ base: 1, md: 2 }} gap="3">
        {(Object.keys(limitLabels) as (keyof Limits)[]).map((key) => {
          const { used, cap, status, complete } = limits[key];
          const format = key === 'fundedMarkets' ? metricsCount : coin;
          const configured = cap !== null && status !== 'undecided';
          const reached = configured && BigInt(used) >= BigInt(cap);
          return (
            <Stack
              key={key}
              minW="0"
              gap="1"
              p="3"
              borderWidth="1px"
              borderRadius="l2"
              data-testid={`maker-limit-${key}`}
            >
              <HStack justify="space-between" flexWrap="wrap">
                <Text fontSize="sm" fontWeight="medium">
                  {limitLabels[key]}
                </Text>
                <Badge>{RELEASE_SETTING_STATUS_LABELS[status]}</Badge>
              </HStack>
              <Text fontWeight="semibold" fontVariantNumeric="tabular-nums">
                {!complete && '≥ '}
                {format(used)} / {configured ? format(cap) : '—'}
              </Text>
              {reached && (
                <Text fontSize="sm" color="fg.warning">
                  {copy.makerConsoleLimitReached}
                </Text>
              )}
              {!complete && (
                <Text fontSize="sm" color="fg.warning">
                  {copy.makerConsoleLimitPartial}
                </Text>
              )}
              {key === 'lossBudgetCoin' && (
                <Stack gap="1" fontSize="sm">
                  <Text>
                    {copy.makerConsoleRealized} {coin(budget.realizedCoin)} ·{' '}
                    {copy.makerConsoleOngoing} {coin(budget.reservedCoin)}
                  </Text>
                  <Text color="fg.muted">{copy.makerConsoleLossHint}</Text>
                  {budget.stopped && (
                    <Stack
                      gap="1"
                      color="fg.warning"
                      data-testid="maker-limit-loss-stop"
                      role="status"
                    >
                      <Text>
                        {configured ? copy.makerConsoleLossStopped : copy.makerConsoleLossInactive}
                      </Text>
                      {budget.stoppedBudgetCoin !== null && (
                        <Text>
                          {copy.makerConsoleLossStoppedAt} {coin(budget.stoppedBudgetCoin)}
                        </Text>
                      )}
                    </Stack>
                  )}
                </Stack>
              )}
            </Stack>
          );
        })}
      </SimpleGrid>
    </Stack>
  );
}

type ReadyRisk = Extract<AdminMarketMakerMetricsListItem['risk'], { kind: 'ready' }>;

/** The bar is bounded, the text is not. Compute basis points on the wire
 * integers, independent of holdings utilization or projected stage. The marks
 * are the ratios in force: none while a bot setting is undecided or two contradict. */
export function ReservedLossMeter({
  risk,
  limits,
}: {
  risk: ReadyRisk;
  limits: AdminMarketMakerMetricsListItem['stageLimits'];
}) {
  const limit = BigInt(risk.maxLossCoin);
  if (limit <= 0n) return null;
  const bp = (BigInt(risk.reservedWorstLossCoin) * 10_000n) / limit;
  const percent = metricsPercent(String(bp));
  const fill = Number(bp > 10_000n ? 10_000n : bp) / 100;
  const marks = limits ? [...new Set([limits.reduceAtBp, limits.haltAtBp])] : [];
  const color = !limits
    ? 'fg.info'
    : bp >= BigInt(limits.haltAtBp)
      ? 'fg.error'
      : bp >= BigInt(limits.reduceAtBp)
        ? 'fg.warning'
        : 'fg.info';
  return (
    <Stack gap="2" minW="0" data-testid="maker-console-meter">
      <HStack justify="space-between" flexWrap="wrap" fontWeight="medium" fontSize="sm">
        <Text>{copy.makerConsoleMeter}</Text>
        <Text
          data-testid="maker-console-reserved-percent"
          fontVariantNumeric="tabular-nums"
          overflowWrap="anywhere"
        >
          {percent}
        </Text>
      </HStack>
      <Box
        role="meter"
        aria-label={copy.makerConsoleMeter}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={fill}
        aria-valuetext={percent}
        h="2.5"
        position="relative"
        bg="bg.muted"
        borderRadius="full"
        overflow="hidden"
      >
        <Box h="full" w={`${fill}%`} bg={color} />
        {marks.map((mark) => (
          <Box
            key={mark}
            position="absolute"
            top="0"
            left={`${mark / 100}%`}
            h="full"
            borderLeftWidth="2px"
            borderColor="fg"
          />
        ))}
      </Box>
      {marks.length > 0 && (
        <Box position="relative" h="4" fontSize="xs" color="fg.muted">
          {marks.map((mark) => (
            <Text
              key={mark}
              position="absolute"
              left={`${mark / 100}%`}
              transform={mark >= 9500 ? 'translateX(-100%)' : 'translateX(-50%)'}
              data-testid="maker-console-mark"
            >
              {metricsPercent(mark)}
            </Text>
          ))}
        </Box>
      )}
      <Text color="fg.muted" fontSize="xs">
        {marks.length > 0 ? copy.makerConsoleMeterHint : copy.makerConsoleMeterUndecided}
      </Text>
    </Stack>
  );
}

export function ConsoleInventory({ data }: { data: AdminMarketMakerMetricsListItem }) {
  const { risk, botOrders } = data;
  return (
    <Stack gap="2" fontSize="sm" overflowWrap="anywhere" minW="0">
      <Stack gap="1" data-testid="maker-console-orders">
        <Text fontWeight="medium">{copy.makerConsoleOrders}</Text>
        <Text>
          {copy.makerConsoleOrdersValue
            .replace('{count}', metricsCount(botOrders.count))
            .replace('{qty}', metricsCount(botOrders.remainingQty))}
        </Text>
        <Text fontSize="xs" color="fg.muted">
          {copy.makerConsoleOrdersHint}
        </Text>
      </Stack>
      {risk.kind === 'ready' && (
        <Stack gap="1" data-testid="maker-console-inventory">
          <Text fontWeight="medium">{copy.makerMetricsInventory}</Text>
          {(['YES', 'NO'] as const).map((outcome) => {
            const yes = outcome === 'YES';
            return (
              <Text key={outcome}>
                {yes ? copy.makerMetricsYesQty : copy.makerMetricsNoQty}{' '}
                {metricsCount(yes ? risk.assets.yesQty : risk.assets.noQty)}
                {' · '}
                {yes ? copy.makerMetricsYesLocked : copy.makerMetricsNoLocked}{' '}
                {metricsCount(yes ? risk.assets.yesLockedQty : risk.assets.noLockedQty)}
              </Text>
            );
          })}
          <Text>
            {copy.makerMetricsCoin} {coin(risk.assets.coin)}
          </Text>
          <Text>
            {copy.makerMetricsAvailable} {coin(risk.assets.availableCoin)} ·{' '}
            {copy.makerMetricsLocked} {coin(risk.assets.lockedCoin)}
          </Text>
        </Stack>
      )}
    </Stack>
  );
}
