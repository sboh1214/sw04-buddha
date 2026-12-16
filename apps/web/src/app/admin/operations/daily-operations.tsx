'use client';

import { type AdminDailyOperations } from '@buddha/shared';
import {
  Alert,
  Badge,
  Button,
  Card,
  Heading,
  HStack,
  Link,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useQueryClient } from '@tanstack/react-query';
import type { Route } from 'next';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { useAdminDailyOperations } from '@/hooks/use-admin-daily-operations';
import { ME_QUERY_KEY, useMe } from '@/hooks/use-me';
import { ADMIN_LEDGER_HOLDS_PATH, adminOperationsPath } from '@/lib/admin-operations';
import { isApiError, isForAnotherAccount, validationField } from '@/lib/api';
import { formatKst, isoToKstLocal } from '@/lib/datetime';
import { isAccessRefusal, readRefusal } from '@/lib/query-client';
import { useSession } from '@/lib/use-session';

type Count = keyof Omit<AdminDailyOperations, 'day' | 'asOf' | 'check'>;
const destinations = {
  reconciliationHolds: [copy.adminDailyHolds, ADMIN_LEDGER_HOLDS_PATH],
  settlementRetries: [copy.adminDailyRetry, adminOperationsPath({ list: 'failures' })],
  // Series drafts, too, appear on the filtered market list.
  unreviewedDrafts: [copy.adminDailyDrafts, '/admin/markets?status=draft#admin-market-list'],
  pendingReviews: [copy.adminDailyReviews, '/admin/markets/reviews'],
  openingHolds: [copy.adminDailyOpenings, '/admin/markets'],
  reconciliationFailures: [copy.adminDailyReconciliation, ADMIN_LEDGER_HOLDS_PATH],
  generationFailures: [copy.adminDailyGeneration, '/admin/alerts?group=generation'],
  makerProtections: [copy.adminDailyProtection, '/admin/alerts?group=protection'],
  makerFaults: [copy.adminDailyFault, '/admin/alerts?group=fault'],
  urgentStops: [copy.adminDailyUrgent, '/admin/alerts?group=urgent'],
} satisfies Record<Count, [string, string]>;

const backlog: Count[] = [
  'reconciliationHolds',
  'settlementRetries',
  'unreviewedDrafts',
  'pendingReviews',
  'openingHolds',
];
const events: Count[] = [
  'urgentStops',
  'reconciliationFailures',
  'generationFailures',
  'makerProtections',
  'makerFaults',
];

function CountLink({ data, field }: { data: AdminDailyOperations; field: Count }) {
  const [label, path] = destinations[field];
  const daily = path.startsWith('/admin/alerts?');
  const href = daily ? `${path}&day=${data.day}` : path;
  const urgent = field === 'urgentStops' && data[field] > 0;
  return (
    <Link
      asChild
      display="flex"
      gap="2"
      minW="0"
      py="2"
      px="3"
      justifyContent="space-between"
      flexWrap="wrap"
      color={urgent ? 'red.fg' : 'fg'}
      bg={urgent ? 'red.subtle' : 'bg.subtle'}
      fontWeight={urgent ? 'bold' : 'medium'}
      borderRadius="md"
    >
      <NextLink prefetch={false} href={href as Route} data-testid={`admin-daily-${field}`}>
        <HStack as="span" flexWrap="wrap" gap="1">
          {label}
          {urgent && (
            <Badge colorPalette="red" variant="solid" data-testid="admin-daily-urgent">
              {copy.adminDailyAttention}
            </Badge>
          )}
        </HStack>
        <Text
          as="span"
          fontVariantNumeric="tabular-nums"
          whiteSpace="nowrap"
          data-testid={`admin-daily-count-${field}`}
        >
          {copy.adminDailyCount.replace('{count}', data[field].toLocaleString('ko-KR'))}
        </Text>
      </NextLink>
    </Link>
  );
}

function DailyError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <Alert.Root status="error" role="alert" data-testid="admin-daily-error">
      <Alert.Content>
        <Alert.Description>{message}</Alert.Description>
      </Alert.Content>
      <Button type="button" size="sm" variant="outline" onClick={retry}>
        {copy.retry}
      </Button>
    </Alert.Root>
  );
}

export function DailyOperations() {
  const me = useMe();
  const client = useQueryClient();
  const session = useSession();
  if (me.isPending || session.isPending) return <Skeleton height="24" />;
  const access = readRefusal(client, ME_QUERY_KEY) ?? me.error;
  const reload = () => window.location.reload();
  if (isAccessRefusal(access))
    return (
      <DailyError
        message={access.status === 401 ? copy.errUnauthenticated : copy.adminOnly}
        retry={reload}
      />
    );
  if (me.isError)
    return <DailyError message={copy.adminDailyReadError} retry={() => void me.refetch()} />;
  if (!me.data || me.data.profile?.role !== 'admin')
    return <DailyError message={copy.adminOnly} retry={reload} />;
  if (session.data?.user.id !== me.data.id)
    return <DailyError message={copy.sessionChanged} retry={reload} />;
  return <DailyCard key={me.data.id} operator={me.data.id} />;
}

function DailyCard({ operator }: { operator: string }) {
  const { read, write, expired, denied } = useAdminDailyOperations(operator);
  const { data } = read;
  if (denied)
    return (
      <DailyError
        message={
          isForAnotherAccount(denied)
            ? copy.sessionChanged
            : denied.status === 401
              ? copy.errUnauthenticated
              : copy.adminOnly
        }
        retry={() => window.location.reload()}
      />
    );
  const refresh = () => void read.refetch();
  const unavailable = read.isError || read.isPaused;
  if (unavailable && (!data || expired))
    return <DailyError message={copy.adminDailyReadError} retry={refresh} />;
  if (!data || expired) return <Skeleton height="24" />;
  return (
    <Card.Root as="section" size="sm" minW="0" data-testid="admin-daily">
      <Card.Body gap="3">
        <HStack justify="space-between" flexWrap="wrap">
          <Stack gap="1">
            <Heading as="h4" size="md">
              {copy.adminDailyTitle}
            </Heading>
            <Text fontSize="xs" color="fg.muted" data-testid="admin-daily-day">
              {copy.adminDailyAsOf
                .replace('{day}', data.day)
                .replace('{time}', isoToKstLocal(data.asOf).slice(11))}
            </Text>
          </Stack>
          <Button
            type="button"
            size="sm"
            variant="outline"
            loading={read.isFetching}
            disabled={write.isPending}
            onClick={refresh}
            data-testid="admin-daily-refresh"
          >
            {copy.adminDailyRefresh}
          </Button>
        </HStack>
        {unavailable && <DailyError message={copy.marketRefreshFailed} retry={refresh} />}
        <SimpleGrid columns={{ base: 1, md: 2 }} gap="4" fontSize="sm">
          <Stack gap="1">
            <Heading as="h5" size="sm" mb="1">
              {copy.adminDailyBacklog}
            </Heading>
            {backlog.map((field) => (
              <CountLink key={field} field={field} data={data} />
            ))}
          </Stack>
          <Stack gap="1">
            <Heading as="h5" size="sm" mb="1">
              {copy.adminDailyEvents}
            </Heading>
            {events.map((field) => (
              <CountLink key={field} field={field} data={data} />
            ))}
          </Stack>
        </SimpleGrid>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminDailyShared}
        </Text>
        {data.check ? (
          <Stack gap="1" role="status" data-testid="admin-daily-checked" fontSize="sm">
            <Text fontWeight="semibold">
              {copy.adminDailyCheck} · {formatKst(data.check.checkedAt)}
            </Text>
            <Text wordBreak="break-all">
              {copy.adminDailyCheckedBy} {data.check.checkedBy}
            </Text>
          </Stack>
        ) : (
          <>
            {write.isError && (
              <Text role="alert" color="red.fg" fontSize="sm" data-testid="admin-daily-write-error">
                {isApiError(write.error, 'VALIDATION_ERROR') &&
                validationField(write.error) === 'expectedDay'
                  ? copy.adminDailyChanged
                  : copy.adminDailyWriteError}
              </Text>
            )}
            <Button
              type="button"
              colorPalette="brand"
              size="sm"
              alignSelf="start"
              data-testid="admin-daily-check"
              disabled={unavailable || read.isFetching || write.isPending}
              loading={write.isPending}
              onClick={() => write.mutate({ expectedAccountId: operator, expectedDay: data.day })}
            >
              {copy.adminDailyCheck}
            </Button>
          </>
        )}
      </Card.Body>
    </Card.Root>
  );
}
