'use client';

import { Badge, HStack, Stack, Text } from '@chakra-ui/react';
import { createContext } from 'react';
import { copy } from '@/copy';
import type { AdminMarketMaker, AdminMarketMakerMetricsListItem } from '@/lib/api';
import { formatChartTime, formatKst, SEOUL_TIME_ZONE } from '@/lib/datetime';
import { MARKET_MAKER_STATE_LABEL, marketMakerReason } from '@/lib/market-maker';
import { metricsCount, metricsPercent } from '@/lib/market-maker-metrics';
import { PROTECTION_REASON_LABEL, protectionFacts } from './protection';

type Operation = AdminMarketMaker['operation'];
type Observation = NonNullable<Operation['trial']>['observation'];

/** #421. Only the server observes a pass. A browser clock cannot lift the cap. */
export function TrialObservation({ reading }: { reading: Observation }) {
  if (!reading) return <Text fontSize="sm">{copy.makerTrialDisabled}</Text>;
  const { status, startedAt, deadline } = reading;
  return (
    <Stack gap="1" fontSize="sm" overflowWrap="anywhere">
      <Text fontWeight="medium">
        {
          {
            waiting: copy.makerTrialWaiting,
            observing: copy.makerTrialObserving,
            expired: copy.makerTrialExpired,
            passed: copy.makerTrialPassed,
          }[status]
        }
      </Text>
      {status === 'passed' && <Text>{copy.makerTrialPassedHint}</Text>}
      {status === 'expired' && <Text>{copy.makerTrialExpiredHint}</Text>}
      <Text>
        {copy.makerTrialObserved} {metricsCount(reading.totalQty)}
        {copy.unitContracts} · {copy.makerTrialNet} {metricsCount(reading.netQty)}
        {copy.unitContracts}
      </Text>
      <Text>
        {copy.makerTrialCriteria
          .replace('{seconds}', metricsCount(reading.windowSeconds))
          .replace('{qty}', metricsCount(reading.minQty))
          .replace('{bias}', metricsPercent(reading.biasBp))}
      </Text>
      {startedAt && deadline && (
        <Text>
          {copy.makerTrialStarted} {formatChartTime(Date.parse(startedAt), SEOUL_TIME_ZONE)} ·{' '}
          {copy.makerTrialDeadline} {formatChartTime(Date.parse(deadline), SEOUL_TIME_ZONE)}
        </Text>
      )}
      <Text color="fg.muted">{copy.makerTrialObservationHelp}</Text>
    </Stack>
  );
}

/** A newer control can keep the incident key. A withdrawn risk setting can
 * also leave the generation unchanged. Keep both checks with the observation. */
export type ObservedMakerOperation = Operation & {
  controlGeneration?: string | null;
  stageReady?: boolean;
};
export const CurrentMakerOperation = createContext<ObservedMakerOperation | undefined>(undefined);
const states = {
  protected: { label: copy.marketMakerProtected, color: 'orange' },
  trial: { label: copy.marketMakerTrial, color: 'blue' },
  manual_stop: { label: copy.marketMakerManualStop, color: 'gray' },
  fault: { label: copy.marketMakerFault, color: 'red' },
  ended: { label: copy.marketMakerEnded, color: 'gray' },
} satisfies Record<NonNullable<Operation['state']>, { label: string; color: string }>;

const faults: Record<NonNullable<Operation['fault']>, string> = {
  retry_exhausted: copy.marketMakerFaultRetry,
  assets: copy.marketMakerFaultAssets,
  ledger_hold: copy.marketMakerLedgerHold,
  ledger_failure: copy.marketMakerFaultLedger,
  execution_failed: copy.marketMakerFaultExecution,
};

/** #418. Only the server determines a special state and whether a trial is
 * required. The worker's last successful run cannot establish readiness now. */
export function MakerOperation({
  operation,
  runtime,
}: {
  operation: Operation;
  runtime?: AdminMarketMakerMetricsListItem['runtime'];
}) {
  const { state, fault, trialRequired, protection, trial } = operation;
  const badge = state && states[state];
  if (!badge && !trialRequired && !fault && !runtime && !trial && !protection) return null;
  return (
    <Stack gap="1" data-testid="market-maker-operation">
      {(badge || trialRequired) && (
        <HStack flexWrap="wrap">
          <Text fontSize="sm" fontWeight="medium">
            {copy.marketMakerOperation}
          </Text>
          {badge && (
            <Badge colorPalette={badge.color} data-testid="market-maker-state">
              {badge.label}
            </Badge>
          )}
          {trialRequired && (
            <Badge colorPalette="orange" data-testid="market-maker-trial-required">
              {copy.marketMakerTrialRequired}
            </Badge>
          )}
        </HStack>
      )}
      {fault && (
        <Text fontSize="sm" data-testid="market-maker-fault">
          {faults[fault]}
        </Text>
      )}
      {protection && (
        <Stack gap="1" fontSize="sm" overflowWrap="anywhere" data-testid="market-maker-protection">
          <Text>
            {copy.marketMakerProtectionEntered} {formatKst(protection.enteredAt)} ·{' '}
            {PROTECTION_REASON_LABEL[protection.reason]}
          </Text>
          <Text color="fg.muted">{protectionFacts(protection.signal)}</Text>
        </Stack>
      )}
      {trial && (
        <HStack flexWrap="wrap" fontSize="sm" data-testid="market-maker-trial-usage">
          <Text>
            {copy.makerTrialLimit} {trial.limitQty}
            {copy.unitContracts}
          </Text>
          <Text>
            {copy.makerTrialFilled} {trial.filledQty}
            {copy.unitContracts}
          </Text>
          <Text>
            {copy.makerTrialLive} {trial.liveQty}
            {copy.unitContracts}
          </Text>
          {trial.observation?.status !== 'expired' && (
            <Text>
              {copy.makerTrialRemaining} {trial.remainingQty}
              {copy.unitContracts}
            </Text>
          )}
        </HStack>
      )}
      {trial && (
        <Stack data-testid="market-maker-trial-observation">
          <TrialObservation reading={trial.observation} />
        </Stack>
      )}
      {runtime && (
        <Stack gap="1" data-testid="market-maker-execution">
          <Text fontSize="sm" fontWeight="medium">
            {copy.marketMakerRunHistory}
          </Text>
          <Text fontSize="sm" data-testid="market-maker-run">
            {runtime.state === 'ready'
              ? copy.marketMakerRecentSuccess
              : MARKET_MAKER_STATE_LABEL[runtime.state]}
          </Text>
          {runtime.reason && runtime.reason !== fault && (
            <Text fontSize="sm" data-testid="market-maker-run-reason">
              {runtime.reason === 'retry_exhausted'
                ? copy.marketMakerFaultRetry
                : marketMakerReason(runtime.reason)}
            </Text>
          )}
        </Stack>
      )}
    </Stack>
  );
}
