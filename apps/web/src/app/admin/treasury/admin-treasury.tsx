'use client';

import {
  Alert,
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
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { copy } from '@/copy';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useTreasury, useTreasuryHistory } from '@/hooks/use-treasury';
import { type AdminTreasury } from '@/lib/api';
import { nicknameShown } from '@/lib/account-closure';
import { formatKst } from '@/lib/datetime';
import { treasuryFailure } from '@/lib/treasury';
import { TreasuryIssueDialog } from './treasury-dialogs';

export function TreasuryBalance({ treasury }: { treasury: AdminTreasury }) {
  const fields = [
    ['availableCoin', copy.treasuryAvailable],
    ['lockedCoin', copy.treasuryLocked],
    ['ledgerCoin', copy.treasuryLedger],
    ['issuedCoin', copy.treasuryIssued],
  ] as const;
  return (
    <Stack gap="3" data-testid="treasury-balance">
      {treasury.status === 'uninitialized' && (
        <Stack gap="1" data-testid="treasury-uninitialized">
          <Text fontWeight="medium">{copy.treasuryUninitialized}</Text>
          <Text color="fg.muted" fontSize="sm">
            {copy.treasuryUninitializedHint}
          </Text>
        </Stack>
      )}
      {treasury.status === 'inconsistent' && (
        <Alert.Root status="warning" role="alert">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Title>{copy.treasuryInconsistent}</Alert.Title>
            <Alert.Description>{copy.treasuryIssueLedgerMismatch}</Alert.Description>
            <Link asChild>
              <NextLink href="/admin/audit-failures">{copy.adminAuditFailures}</NextLink>
            </Link>
          </Alert.Content>
        </Alert.Root>
      )}
      <DataList.Root orientation={{ base: 'vertical', md: 'horizontal' }}>
        {fields.map(([key, label]) => (
          <DataList.Item
            key={key}
            flexDirection={{ base: 'column', md: 'row' }}
            data-testid={`treasury-${key}`}
          >
            <DataList.ItemLabel>{label}</DataList.ItemLabel>
            <DataList.ItemValue overflowWrap="anywhere">
              {treasury[key] === null ? '—' : formatCoin(BigInt(treasury[key]))}
            </DataList.ItemValue>
          </DataList.Item>
        ))}
      </DataList.Root>
    </Stack>
  );
}

function TreasuryHistory() {
  const list = useTreasuryHistory();
  const items = list.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Stack gap="4" data-testid="treasury-history">
      <HStack flexWrap="wrap" justify="space-between">
        <Heading as="h4" size="md">
          {copy.treasuryIssueHistory}
        </Heading>
        <Button
          size="sm"
          variant="outline"
          loading={list.isRefetching}
          onClick={() => void list.refetch()}
        >
          {copy.refresh}
        </Button>
      </HStack>
      <Text fontSize="sm" color="fg.muted">
        {copy.treasuryIssueHistoryHint}
      </Text>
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
          {list.isRefetchError && (
            <Alert.Root status="warning" role="status">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>{copy.adminMarketRefreshFailed}</Alert.Description>
              </Alert.Content>
            </Alert.Root>
          )}
          {items.length === 0 && <Text color="fg.muted">{copy.treasuryIssueHistoryEmpty}</Text>}
          {items.map((row) => (
            <Stack
              key={row.id}
              p="4"
              gap="2"
              borderWidth="1px"
              borderRadius="l2"
              data-testid={`treasury-issuance-${row.id}`}
            >
              <Text fontWeight="semibold">{formatCoin(BigInt(row.amountCoin))}</Text>
              <Text fontSize="sm">
                {copy.treasuryIssuedAt} {formatKst(row.issuedAt)}
              </Text>
              <Text fontSize="sm">
                {copy.treasuryIssuedBy} {nicknameShown(row.issuedBy.nickname)}
              </Text>
              <Text whiteSpace="pre-wrap" overflowWrap="anywhere">
                {row.reason}
              </Text>
            </Stack>
          ))}
          {list.hasNextPage && (
            <>
              <LoadMoreFailed
                list={list}
                message={copy.errUnknown}
                data-testid="treasury-history-more-failed"
              />
              <Button
                alignSelf="center"
                size="sm"
                variant="ghost"
                loading={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
                data-testid="treasury-history-more"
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

export function AdminTreasuryScreen() {
  const operatorId = useOperatorId();
  const treasury = useTreasury();
  const [issuing, setIssuing] = useHeldForOperator<true>();
  return (
    <Stack gap="6" data-testid="admin-treasury">
      <HStack justify="space-between" flexWrap="wrap">
        <Heading as="h3" size="lg">
          {copy.adminTreasury}
        </Heading>
        <Button
          disabled={operatorId === undefined}
          data-testid="treasury-issue-open"
          onClick={() => setIssuing(true)}
        >
          {copy.treasuryIssue}
        </Button>
      </HStack>
      <Text color="fg.muted">{copy.treasuryIntro}</Text>
      <Card.Root>
        <Card.Body gap="3">
          <Button
            alignSelf="end"
            size="sm"
            variant="outline"
            loading={treasury.isFetching}
            onClick={() => void treasury.refetch()}
          >
            {copy.refresh}
          </Button>
          {treasury.isPending ? (
            <Skeleton height="24" />
          ) : (
            <>
              {treasury.isError && (
                <Alert.Root status="warning" role="alert">
                  <Alert.Indicator />
                  <Alert.Content>
                    <Alert.Description>{treasuryFailure(treasury.error).message}</Alert.Description>
                  </Alert.Content>
                </Alert.Root>
              )}
              {treasury.data && <TreasuryBalance treasury={treasury.data} />}
            </>
          )}
        </Card.Body>
      </Card.Root>
      <TreasuryHistory />
      {issuing && operatorId !== undefined && (
        <TreasuryIssueDialog operatorId={operatorId} onClose={() => setIssuing(null)} />
      )}
    </Stack>
  );
}
