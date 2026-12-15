'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  DataList,
  Heading,
  HStack,
  Link,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { formatCoin } from '@buddha/shared';
import NextLink from 'next/link';
import type { ReactNode } from 'react';
import { CurrentMakerOperation, MakerOperation } from '../../market-makers/maker-operation';
import { MarketMakerMetricsPanel } from './market-maker-metrics-panel';
import { copy } from '@/copy';
import { useAdminMarketMaker } from '@/hooks/use-admin-market-maker';
import { useMarketMakerMetrics } from '@/hooks/use-market-maker-metrics';
import { ANCHOR_SCROLL_MARGIN_TOP, MARKET_MAKER_RECALL_ANCHOR } from '@/lib/admin-operations';
import type { AdminMarketMaker } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { formatReleaseSettingState } from '@/lib/release-settings';
import {
  MARKET_MAKER_BLOCKER_LABEL,
  MARKET_MAKER_STAGE_LABEL,
  MARKET_MAKER_STATE_LABEL,
  marketMakerReason,
  operationTimeDelta,
} from '@/lib/market-maker';

/**
 * 시장 자금 회수 (#181, ADR-0125): the recall's record and its last observation. It carries the
 * anchor 운영 대기열's '봇 자금 회수 실패' row links to (#145, ADR-0163; 145-8 "회수 칸으로 연결만"),
 * which the detail scrolls to once it is drawn (`useHashScrollOnce`).
 */
function MarketMakerRecall({
  recall,
  attempt,
}: {
  recall: AdminMarketMaker['recall'];
  attempt: AdminMarketMaker['recallAttempt'];
}) {
  return (
    <Stack
      gap="2"
      p="3"
      borderWidth="1px"
      borderRadius="l2"
      id={MARKET_MAKER_RECALL_ANCHOR}
      scrollMarginTop={ANCHOR_SCROLL_MARGIN_TOP}
      data-testid="market-maker-recall"
    >
      <Text fontWeight="medium">{copy.marketMakerRecallTitle}</Text>
      {recall.status === 'not_due' ? (
        <Text fontSize="sm">{copy.marketMakerRecallNotDue}</Text>
      ) : recall.status === 'pending' ? (
        <>
          <Text>{copy.marketMakerRecallPending}</Text>
          <Text fontSize="sm">{copy.marketMakerRecallPendingHint}</Text>
        </>
      ) : (
        <>
          <Text>{copy.marketMakerRecallCompleted}</Text>
          <Text data-testid="market-maker-recall-outcome">
            {
              {
                not_allocated: copy.marketMakerRecallNotAllocated,
                empty: copy.marketMakerRecallEmpty,
                transferred: copy.marketMakerRecallTransferred,
              }[recall.outcome]
            }
          </Text>
          <DataList.Root orientation={{ base: 'vertical', md: 'horizontal' }} size="sm">
            <DataList.Item flexDirection={{ base: 'column', md: 'row' }}>
              <DataList.ItemLabel>{copy.marketMakerRecallAmount}</DataList.ItemLabel>
              <DataList.ItemValue>{formatCoin(BigInt(recall.amountCoin))}</DataList.ItemValue>
            </DataList.Item>
            <DataList.Item flexDirection={{ base: 'column', md: 'row' }}>
              <DataList.ItemLabel>{copy.marketMakerRecallCompletedAt}</DataList.ItemLabel>
              <DataList.ItemValue>{formatKst(recall.completedAt)}</DataList.ItemValue>
            </DataList.Item>
            <DataList.Item flexDirection={{ base: 'column', md: 'row' }}>
              <DataList.ItemLabel>{copy.marketMakerRecallBasis}</DataList.ItemLabel>
              <DataList.ItemValue>
                {recall.terminalStatus === 'settled'
                  ? copy.marketMakerRecallSettled
                  : copy.marketMakerRecallCancelled}
              </DataList.ItemValue>
            </DataList.Item>
          </DataList.Root>
          <Text fontSize="sm" color="fg.muted">
            {copy.marketMakerRecallHistoryHint}
          </Text>
        </>
      )}
      {attempt && (
        <Stack gap="1" data-testid="market-maker-recall-attempt">
          <Text fontSize="sm">
            {copy.marketMakerRecallAttempt}: {formatKst(attempt.lastAttemptAt)} · {attempt.attempts}
            {copy.marketMakerRecallAttemptCount}
          </Text>
          <Text>
            {attempt.state === 'completed'
              ? copy.marketMakerRecallAttemptCompleted
              : attempt.state === 'waiting'
                ? copy.marketMakerRecallAttemptWaiting
                : copy.marketMakerRecallAttemptFailed}
          </Text>
          {attempt.reason && (
            <Text>
              {
                {
                  ledger_hold: copy.marketMakerRecallHeld,
                  treasury_capacity: copy.marketMakerRecallCapacity,
                  books_inconsistent: copy.marketMakerRecallBooks,
                  recall_inconsistent: copy.marketMakerRecallBooks,
                  execution_failed: copy.marketMakerRecallExecution,
                }[attempt.reason]
              }
            </Text>
          )}
          {attempt.lastFailureAt && (
            <Text fontSize="sm">
              {copy.marketMakerRecallLastFailure}: {formatKst(attempt.lastFailureAt)}
            </Text>
          )}
        </Stack>
      )}
    </Stack>
  );
}

export function MarketMakerFacts({
  data,
  operation = data.operation,
}: {
  data: AdminMarketMaker;
  operation?: AdminMarketMaker['operation'];
}) {
  const { runtime, lastOpenAttempt: opening } = data;
  const versions = [
    [copy.marketMakerCurrentVersion, data.config?.version],
    [copy.marketMakerOpenedVersion, data.openedVersion],
    [copy.marketMakerAppliedVersion, runtime?.lastConfigVersion],
  ] as const;
  return (
    <Stack gap="4" data-testid="market-maker-facts">
      <Stack gap="2">
        {runtime === null ? (
          <Text>{copy.marketMakerNoRuntime}</Text>
        ) : (
          <>
            {operation ? (
              <MakerOperation operation={operation} runtime={runtime} />
            ) : (
              <>
                <Badge
                  alignSelf="start"
                  colorPalette={
                    runtime.state === 'error'
                      ? 'red'
                      : runtime.state === 'ready'
                        ? 'green'
                        : 'orange'
                  }
                  data-testid="market-maker-state"
                >
                  {MARKET_MAKER_STATE_LABEL[runtime.state]}
                </Badge>
                {runtime.reason && <Text fontSize="sm">{marketMakerReason(runtime.reason)}</Text>}
              </>
            )}
            {BigInt(runtime.generation) > BigInt(runtime.completedGeneration) && (
              <Text fontSize="sm" data-testid="market-maker-pending">
                {copy.marketMakerPending}
              </Text>
            )}
          </>
        )}
      </Stack>
      <Stack gap="2" data-testid="market-maker-readiness">
        <Text fontWeight="medium">{copy.marketMakerCurrentConditions}</Text>
        {data.readiness.blockers.length === 0 ? (
          <Text fontSize="sm">
            {operation?.state || operation?.trialRequired
              ? copy.marketMakerNoOtherBlockers
              : copy.marketMakerNoBlockers}
          </Text>
        ) : (
          data.readiness.blockers.map((blocker) => (
            <Text key={blocker} fontSize="sm">
              {MARKET_MAKER_BLOCKER_LABEL[blocker]}
            </Text>
          ))
        )}
      </Stack>
      <DataList.Root orientation={{ base: 'vertical', md: 'horizontal' }} size="sm">
        {versions.map(([label, version]) => (
          <DataList.Item key={label} flexDirection={{ base: 'column', md: 'row' }}>
            <DataList.ItemLabel>{label}</DataList.ItemLabel>
            <DataList.ItemValue>{version ?? '—'}</DataList.ItemValue>
          </DataList.Item>
        ))}
        <DataList.Item flexDirection={{ base: 'column', md: 'row' }}>
          <DataList.ItemLabel>{copy.marketMakerStageSettings}</DataList.ItemLabel>
          <DataList.ItemValue>
            {MARKET_MAKER_STAGE_LABEL[data.stageSettings.status]}
          </DataList.ItemValue>
        </DataList.Item>
        {(
          [
            [copy.marketMakerReduceAt, data.stageSettings.reduceAtBp],
            [copy.marketMakerHaltAt, data.stageSettings.haltAtBp],
            [copy.marketMakerReduceRatio, data.stageSettings.reduceRatioBp],
          ] as const
        ).map(([label, reading]) => (
          <DataList.Item key={label} flexDirection={{ base: 'column', md: 'row' }}>
            <DataList.ItemLabel>{label}</DataList.ItemLabel>
            <DataList.ItemValue>{formatReleaseSettingState(reading)}</DataList.ItemValue>
          </DataList.Item>
        ))}
        {runtime &&
          (
            [
              [copy.marketMakerLastAttempt, runtime.lastAttemptAt],
              [copy.marketMakerLastSuccess, runtime.lastSuccessAt],
              [copy.marketMakerLastFailure, runtime.lastFailureAt],
            ] as const
          ).map(([label, time]) => (
            <DataList.Item key={label} flexDirection={{ base: 'column', md: 'row' }}>
              <DataList.ItemLabel>{label}</DataList.ItemLabel>
              <DataList.ItemValue>{time === null ? '—' : formatKst(time)}</DataList.ItemValue>
            </DataList.Item>
          ))}
      </DataList.Root>
      {runtime?.lastError && (
        <Stack gap="1" data-testid="market-maker-last-error">
          <Text fontWeight="medium">{copy.marketMakerLastError}</Text>
          <Text fontSize="sm" whiteSpace="pre-wrap" overflowWrap="anywhere">
            {marketMakerReason(runtime.lastError, copy.marketMakerUnknownError)}
          </Text>
        </Stack>
      )}
      {opening && (
        <Stack
          gap="2"
          p="3"
          borderWidth="1px"
          borderRadius="l2"
          data-testid="market-maker-last-open"
        >
          <Text fontWeight="medium">{copy.marketMakerLastOpenAttempt}</Text>
          <Text fontSize="sm">{formatKst(opening.lastAttemptAt)}</Text>
          <Text>
            {opening.succeededAt === null
              ? copy.marketMakerOpenPending
              : copy.marketMakerOpenSucceeded}
          </Text>
          {opening.reason && <Text fontSize="sm">{marketMakerReason(opening.reason)}</Text>}
          {opening.requiredCoin !== null && (
            <Text fontSize="sm">
              {copy.marketMakerRequiredCoin} {formatCoin(BigInt(opening.requiredCoin))}
            </Text>
          )}
          {opening.availableCoin !== null && (
            <Text fontSize="sm">
              {copy.marketMakerAvailableCoin} {formatCoin(BigInt(opening.availableCoin))}
            </Text>
          )}
        </Stack>
      )}
      <MarketMakerRecall recall={data.recall} attempt={data.recallAttempt} />
      <HStack gap="4" flexWrap="wrap">
        <Link asChild>
          <NextLink href="/admin/treasury">{copy.adminTreasury}</NextLink>
        </Link>
        <Link asChild>
          <NextLink href="/admin/settings">{copy.adminReleaseSettings}</NextLink>
        </Link>
        <Link asChild>
          <NextLink href="/admin/audit-failures">{copy.adminAuditFailures}</NextLink>
        </Link>
      </HStack>
    </Stack>
  );
}

/** A single operation display across independently refreshed snapshots. */
export function MarketMakerPanel({
  marketId,
  children,
}: {
  marketId: string;
  children?: ReactNode;
}) {
  const query = useAdminMarketMaker(marketId);
  const metrics = useMarketMakerMetrics(marketId);
  // A poll started after a write timestamp can still see the pre-commit version.
  const metricsVersion = metrics.data?.operationControlGeneration;
  const controlVersion = query.data?.runtime?.controlGeneration;
  const serverDelta =
    (metricsVersion && controlVersion && Number(BigInt(metricsVersion) - BigInt(controlVersion))) ||
    operationTimeDelta(metrics.data?.asOf, query.data?.operationAsOf);
  const delta = serverDelta || metrics.dataUpdatedAt - query.dataUpdatedAt;
  const newerMetrics =
    delta > 0 || (delta === 0 && query.isRefetchError && !metrics.isRefetchError);
  const fromMetrics = !!metrics.data?.operation && (!query.data?.operation || newerMetrics);
  const operation = fromMetrics ? metrics.data?.operation : query.data?.operation;
  const metricsReady =
    metrics.data?.risk.kind === 'ready' && metrics.data.risk.stageStatus === 'ready';
  const controlReady = query.data?.stageSettings.status === 'ready';
  // Arrival order cannot settle a disagreement within one DB millisecond.
  const tied = !!metrics.data?.operation && !!query.data?.operation && !serverDelta;
  const observed = operation && {
    ...operation,
    controlGeneration: fromMetrics ? metricsVersion : controlVersion,
    stageReady: tied ? metricsReady && controlReady : fromMetrics ? metricsReady : controlReady,
  };
  return (
    <>
      <ExecutionPanel query={query} operation={operation} />
      <CurrentMakerOperation.Provider value={observed}>{children}</CurrentMakerOperation.Provider>
      <MarketMakerMetricsPanel query={metrics} showOperation={!query.data?.runtime} />
    </>
  );
}

function ExecutionPanel({
  query,
  operation,
}: {
  query: ReturnType<typeof useAdminMarketMaker>;
  operation: AdminMarketMaker['operation'];
}) {
  return (
    <Card.Root data-testid="market-maker-panel">
      <Card.Body gap="4">
        <HStack justify="space-between" align="start" flexWrap="wrap">
          <Heading as="h3" size="md">
            {copy.marketMakerTitle}
          </Heading>
          <Button
            size="sm"
            variant="outline"
            loading={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {copy.retry}
          </Button>
        </HStack>
        <Text color="fg.muted" fontSize="sm">
          {copy.marketMakerIntro}
        </Text>
        {query.isPending ? (
          <Skeleton height="24" />
        ) : (
          <>
            {query.isError && (
              <Alert.Root status="warning" role="alert">
                <Alert.Indicator />
                <Alert.Content>
                  <Alert.Description>
                    {query.data ? copy.adminMarketRefreshFailed : copy.errUnknown}
                  </Alert.Description>
                </Alert.Content>
              </Alert.Root>
            )}
            {query.data && <MarketMakerFacts data={query.data} operation={operation} />}
          </>
        )}
      </Card.Body>
    </Card.Root>
  );
}
