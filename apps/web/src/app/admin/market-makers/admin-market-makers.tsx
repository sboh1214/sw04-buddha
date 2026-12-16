'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  Heading,
  HStack,
  Link,
  Skeleton,
  SimpleGrid,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { formatCoin } from '@buddha/shared';
import NextLink from 'next/link';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { copy } from '@/copy';
import {
  makerMetricsListKey,
  makerOverviewKey,
  useMarketMakerMetricsList,
  useMarketMakerOverview,
} from '@/hooks/use-market-maker-metrics';
import {
  consoleMakerKey,
  freshConsoleRead,
  restoreConsoleAccess,
  useAdminMarketMaker,
  useConsoleAccess,
} from '@/hooks/use-admin-market-maker';
import { ME_QUERY_KEY, useMe } from '@/hooks/use-me';
import { useHeldForOperator } from '@/hooks/use-operator';
import { isAccessRefusal, readFailed, readRefusal, refreshFailed } from '@/lib/query-client';
import type { AdminMarketMakerMetricsListItem, AdminMarketMakerMetricsOverview } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { MARKET_STATUS_LABEL } from '@/lib/market-admin';
import { MARKET_MAKER_STATE_LABEL, marketMakerReason } from '@/lib/market-maker';
import { metricsCount, metricsReason } from '@/lib/market-maker-metrics';
import { TreasuryBalance } from '../treasury/admin-treasury';
import { MarketMakerControlInbox } from '../markets/[id]/market-maker-controls';
import { MakerRiskFacts, MetricsFields } from './metrics-facts';
import { MakerOperation } from './maker-operation';
import { StopAllMarketMakers } from './stop-all-market-makers';
import { MakerLimits, ReservedLossMeter, ConsoleInventory } from './console-metrics';
import { type ConsoleTarget, ConsoleActions, ConsoleActionDialog } from './console-actions';
import { LiquidityPresets } from './liquidity-presets';

export function MakerOverview({ data }: { data: AdminMarketMakerMetricsOverview }) {
  return (
    <Stack gap="4" data-testid="maker-metrics-overview">
      <Text fontSize="sm">
        {copy.makerMetricsAsOf}: {formatKst(data.asOf)}
      </Text>
      <MakerLimits limits={data.limits} />
      <Heading as="h3" size="lg">
        {copy.makerMetricsAllFunded}
      </Heading>
      <Text fontWeight="medium" data-testid="maker-overview-completeness">
        {data.complete ? copy.makerMetricsComplete : copy.makerMetricsPartial}
      </Text>
      <MetricsFields
        fields={[
          [
            copy.makerMetricsCoverage,
            `${metricsCount(data.readyCount)} / ${metricsCount(data.marketCount)}`,
          ],
          [copy.makerMetricsWorstLossSum, formatCoin(BigInt(data.totals.worstLossCoin))],
          [copy.makerMetricsReservedLossSum, formatCoin(BigInt(data.totals.reservedWorstLossCoin))],
          [copy.makerMetricsMaxLossSum, formatCoin(BigInt(data.totals.maxLossCoin))],
          [copy.makerMetricsInvested, formatCoin(BigInt(data.totals.investedCoin))],
          [copy.makerMetricsRecovered, formatCoin(BigInt(data.totals.recoveredCoin))],
          [copy.makerMetricsFunds, formatCoin(BigInt(data.totals.fundsCoin))],
        ]}
      />
      {data.missing.length > 0 && (
        <Stack gap="2" data-testid="maker-overview-missing">
          <Text fontWeight="medium">{copy.makerMetricsMissing}</Text>
          {data.missing.map((row, index) => (
            <Stack key={row.marketId} gap="1">
              <Link asChild>
                <NextLink href={`/admin/markets/${row.marketId}`}>
                  {copy.makerMetricsMarket} {index + 1}
                </NextLink>
              </Link>
              <Text fontSize="sm">
                {row.kind === 'inconsistent'
                  ? copy.makerMetricsInconsistent
                  : copy.makerMetricsUnavailable}
                : {metricsReason(row.reason)}
              </Text>
            </Stack>
          ))}
        </Stack>
      )}
      <Heading as="h3" size="lg">
        {copy.adminTreasury}
      </Heading>
      <TreasuryBalance treasury={data.treasury} />
      <MarketMakerControlInbox />
      <HStack gap="4" flexWrap="wrap">
        <Link asChild>
          <NextLink href="/admin/treasury">{copy.adminTreasury}</NextLink>
        </Link>
        <Link asChild>
          <NextLink href="/admin/audit-failures">{copy.adminAuditFailures}</NextLink>
        </Link>
      </HStack>
    </Stack>
  );
}

export function MakerMetricsRow({
  data,
  children,
}: {
  data: AdminMarketMakerMetricsListItem;
  children?: ReactNode;
}) {
  return (
    <Card.Root data-testid={`maker-metrics-market-${data.marketId}`}>
      <Card.Body gap="3">
        <Link asChild fontWeight="semibold" overflowWrap="anywhere">
          <NextLink href={`/admin/markets/${data.marketId}`}>{data.title}</NextLink>
        </Link>
        <HStack flexWrap="wrap">
          <Badge>{MARKET_STATUS_LABEL[data.status]}</Badge>
          {data.runtime && !data.operation && (
            <Badge>{MARKET_MAKER_STATE_LABEL[data.runtime.state]}</Badge>
          )}
        </HStack>
        {data.operation && <MakerOperation operation={data.operation} runtime={data.runtime} />}
        <Text fontSize="sm">
          {copy.makerMetricsAsOf}: {formatKst(data.asOf)}
        </Text>
        {data.runtime === null ? (
          <Text fontSize="sm">{copy.marketMakerNoRuntime}</Text>
        ) : (
          <>
            {!data.runtime.desiredEnabled && <Text fontSize="sm">{copy.marketMakerDisabled}</Text>}
            {!data.operation && data.runtime.reason && (
              <Text fontSize="sm">{marketMakerReason(data.runtime.reason)}</Text>
            )}
          </>
        )}
        {children}
        <SimpleGrid columns={{ base: 1, lg: 2 }} gap="4">
          <ConsoleInventory data={data} />
          <Stack gap="3" minW="0">
            {data.risk.kind === 'ready' && <ReservedLossMeter risk={data.risk} />}
            <MakerRiskFacts risk={data.risk} compact />
          </Stack>
        </SimpleGrid>
      </Card.Body>
    </Card.Root>
  );
}

export function AdminMarketMakersScreen() {
  const me = useMe();
  const operator = me.data?.id;
  const client = useQueryClient();
  const access = useConsoleAccess(operator);
  // Keep an access refusal, never the selected bot or its draft reason. A
  // successful retry of the console requires the operator to choose afresh.
  const [selection, hold] = useHeldForOperator<ConsoleTarget | 'denied'>();
  const target = selection === 'denied' ? null : selection;
  // A poll can replace an in-flight confirmation before its POST resolves.
  // Even choosing the same action again creates a distinct target object.
  const active = useRef<ConsoleTarget | null>(null);
  useLayoutEffect(() => {
    active.current = target;
    return () => {
      active.current = null;
    };
  }, [target]);
  const overview = useMarketMakerOverview();
  const list = useMarketMakerMetricsList();
  const detail = useAdminMarketMaker(target?.row.marketId ?? '', operator);
  const denied =
    (me.data?.profile && me.data.profile.role !== 'admin') ||
    [
      me.error,
      overview.error,
      list.error,
      detail.error,
      readRefusal(client, ME_QUERY_KEY),
      readRefusal(client, makerOverviewKey(operator)),
      readRefusal(client, makerMetricsListKey(operator)),
      target && operator && readRefusal(client, consoleMakerKey(target.row.marketId, operator)),
    ].some(isAccessRefusal);
  if (denied || selection === 'denied' || access?.denied) {
    if (target) hold('denied');
    const retry = async () => {
      const results = await Promise.all([
        freshConsoleRead(client, ME_QUERY_KEY, me.refetch),
        freshConsoleRead(client, makerOverviewKey(operator), overview.refetch),
        freshConsoleRead(client, makerMetricsListKey(operator), list.refetch),
      ]).catch(() => null);
      if (!results) return;
      const [account, totals, markets] = results;
      if (
        operator &&
        account?.isSuccess &&
        account.data?.id === operator &&
        account.data.profile?.role === 'admin' &&
        totals?.isSuccess &&
        markets?.isSuccess &&
        client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id === operator &&
        restoreConsoleAccess(client, operator, access)
      )
        hold(null);
    };
    return (
      <Stack>
        <Text role="alert">{copy.adminOnly}</Text>
        <Button
          type="button"
          variant="outline"
          disabled={[me, overview, list].some((read) => read.fetchStatus !== 'idle')}
          onClick={() => void retry()}
        >
          {copy.retry}
        </Button>
      </Stack>
    );
  }
  // A retryable failure leaves isError false while the last page data is
  // still held. An append failure says nothing about the rows already read.
  const retryingRefresh =
    list.failureCount > 0 &&
    list.fetchStatus !== 'idle' &&
    client.getQueryState(makerMetricsListKey(operator))?.fetchMeta?.fetchMore?.direction !==
      'forward';
  const failed = readFailed(list) || retryingRefresh;
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Stack gap="6" data-testid="admin-market-makers">
      <Heading as="h2" size="xl">
        {copy.adminMarketMakers}
      </Heading>
      <Text color="fg.muted">{copy.makerMetricsIntro}</Text>
      <StopAllMarketMakers />
      <Card.Root>
        <Card.Body gap="4">
          <Button
            size="sm"
            variant="outline"
            alignSelf="end"
            loading={overview.isFetching}
            onClick={() => void overview.refetch()}
          >
            {copy.retry}
          </Button>
          {overview.isPending ? (
            <Skeleton height="24" />
          ) : (
            <>
              {overview.isError && (
                <Alert.Root status="warning" role="alert">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>
                      {overview.data ? copy.adminMarketRefreshFailed : copy.errUnknown}
                    </Alert.Description>
                  </Alert.Content>
                </Alert.Root>
              )}
              {overview.data && <MakerOverview data={overview.data} />}
            </>
          )}
        </Card.Body>
      </Card.Root>
      <LiquidityPresets />
      <HStack justify="space-between" flexWrap="wrap">
        <Heading as="h3" size="lg">
          {copy.makerMetricsMarkets}
        </Heading>
        <Button
          size="sm"
          variant="outline"
          loading={list.isRefetching}
          disabled={list.fetchStatus !== 'idle'}
          data-testid="maker-metrics-refresh"
          onClick={() => void list.refetch({ cancelRefetch: false })}
        >
          {copy.retry}
        </Button>
      </HStack>
      {list.isPending ? (
        <Skeleton height="24" />
      ) : list.isLoadingError ? (
        <Alert.Root status="error" role="alert">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{copy.errUnknown}</Alert.Description>
          </Alert.Content>
        </Alert.Root>
      ) : (
        <>
          {(refreshFailed(list) || retryingRefresh) && (
            <Alert.Root status="warning" role="status">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{copy.adminMarketRefreshFailed}</Alert.Description>
              </Alert.Content>
            </Alert.Root>
          )}
          {items.length === 0 && <Text>{copy.makerMetricsEmpty}</Text>}
          {items.map((item) => (
            <MakerMetricsRow key={item.marketId} data={item}>
              <ConsoleActions row={item} disabled={!operator || failed || !!target} onPick={hold} />
            </MakerMetricsRow>
          ))}
          {operator && target && (
            <ConsoleActionDialog
              key={operator}
              operator={operator}
              query={detail}
              target={target}
              current={
                failed
                  ? undefined
                  : (items.find((item) => item.marketId === target.row.marketId) ?? null)
              }
              close={() => {
                if (active.current === target) hold(null);
              }}
              deny={() => hold('denied')}
              list={list}
            />
          )}
          {list.hasNextPage && (
            <>
              <LoadMoreFailed
                list={list}
                message={copy.errUnknown}
                data-testid="maker-metrics-more-failed"
              />
              <Button
                alignSelf="center"
                size="sm"
                variant="ghost"
                data-testid="maker-metrics-more"
                disabled={failed || list.fetchStatus !== 'idle'}
                loading={list.isFetchingNextPage}
                onClick={() => {
                  if (client.getQueryState(makerMetricsListKey(operator))?.fetchStatus === 'idle')
                    void list.fetchNextPage();
                }}
              >
                {copy.loadMore}
              </Button>
            </>
          )}
        </>
      )}
    </Stack>
  );
}
