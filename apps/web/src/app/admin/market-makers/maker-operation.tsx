'use client';

import { Badge, HStack, Stack, Text } from '@chakra-ui/react';
import { copy } from '@/copy';
import type { AdminMarketMaker, AdminMarketMakerMetricsListItem } from '@/lib/api';
import { MARKET_MAKER_STATE_LABEL, marketMakerReason } from '@/lib/market-maker';

type Operation = NonNullable<AdminMarketMaker['operation']>;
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
  const { state, fault, trialRequired } = operation;
  const badge = state && states[state];
  if (!badge && !trialRequired && !fault && !runtime) return null;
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
