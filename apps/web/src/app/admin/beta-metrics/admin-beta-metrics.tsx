'use client';

import type { AdminBetaMetricsQuery } from '@buddha/shared';
import {
  Alert,
  Button,
  Field,
  Heading,
  HStack,
  Input,
  Link,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useQueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { useState } from 'react';
import { copy } from '@/copy';
import { useAdminBetaMetrics } from '@/hooks/use-admin-beta-metrics';
import { ME_QUERY_KEY, useMe } from '@/hooks/use-me';
import { isAccessRefusal, readRefusal } from '@/lib/query-client';
import { useSession } from '@/lib/use-session';
import { BetaReport } from './beta-report';

function BetaError({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <Alert.Root status="error" role="alert" data-testid="beta-error">
      <Alert.Content>
        <Alert.Description>{message}</Alert.Description>
      </Alert.Content>
      <Button
        type="button"
        size="sm"
        variant="outline"
        data-testid="beta-retry"
        onClick={retry ?? (() => window.location.reload())}
      >
        {copy.retry}
      </Button>
    </Alert.Root>
  );
}

// The shared admin layout guards direct visits. Recheck the signed-in
// administrator on an open tab before mounting any private report query.
export function AdminBetaMetricsScreen() {
  const me = useMe();
  const client = useQueryClient();
  const session = useSession();
  if (me.isPending || session.isPending) return <Skeleton height="40" />;
  const denied = readRefusal(client, ME_QUERY_KEY) ?? me.error;
  if (!session.data) return <BetaError message={copy.errUnauthenticated} />;
  if (isAccessRefusal(denied)) {
    return <BetaError message={denied.status === 401 ? copy.errUnauthenticated : copy.adminOnly} />;
  }
  if (me.isError)
    return <BetaError message={copy.errProfileLoad} retry={() => void me.refetch()} />;
  if (me.data?.profile?.role !== 'admin') return <BetaError message={copy.adminOnly} />;
  if (session.data.user.id !== me.data.id) return <BetaError message={copy.sessionChanged} />;
  return <ReportSelection key={me.data.id} operator={me.data.id} />;
}

function ReportSelection({ operator }: { operator: string }) {
  const [query, setQuery] = useState<AdminBetaMetricsQuery>({ period: 'day' });
  const [edited, setEdited] = useState<string>();
  const { read, denied, today, expired } = useAdminBetaMetrics(operator, query);
  if (denied)
    return <BetaError message={denied.status === 401 ? copy.errUnauthenticated : copy.adminOnly} />;
  const refresh = () => void read.refetch();

  // Keep "today" implicit on the wire so the server chooses its own KST
  // date. Explicit dates stay pinned when switching from day to week.
  function select(period: 'day' | 'week', date: string | undefined) {
    setEdited(undefined);
    if (query.period === period && query.date === date) refresh();
    else setQuery(date ? { period, date } : { period });
  }

  return (
    <Stack gap="4" minW="0" data-testid="admin-beta-metrics">
      <HStack justify="space-between" flexWrap="wrap">
        <Heading as="h3" size="lg">
          {copy.adminBetaMetrics}
        </Heading>
        <Link asChild variant="underline">
          <NextLink
            href="/admin/observation-metrics"
            prefetch={false}
            data-testid="beta-to-observation"
          >
            {copy.adminObservationMetrics}
          </NextLink>
        </Link>
      </HStack>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          select(query.period ?? 'day', edited ?? query.date);
        }}
      >
        <Stack gap="2">
          <HStack gap="2" align="end" flexWrap="wrap">
            <Field.Root w="auto" maxW="full">
              <Field.Label>{copy.adminBetaDate}</Field.Label>
              <Input
                size="sm"
                type="date"
                required
                min="1900-01-01"
                max={today}
                value={edited ?? query.date ?? read.data?.data.date ?? ''}
                onChange={(event) => setEdited(event.target.value)}
                data-testid="beta-date"
              />
            </Field.Root>
            <Button type="submit" size="sm" loading={read.isFetching} data-testid="beta-apply">
              {copy.adminBetaApply}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="beta-today"
              onClick={() => select(query.period ?? 'day', undefined)}
            >
              {copy.adminBetaToday}
            </Button>
            <HStack gap="1">
              {(['day', 'week'] as const).map((period) => (
                <Button
                  key={period}
                  size="sm"
                  type="button"
                  variant={query.period === period ? 'solid' : 'outline'}
                  aria-pressed={query.period === period}
                  data-testid={`beta-period-${period}`}
                  onClick={(event) => {
                    if (event.currentTarget.form?.reportValidity())
                      select(period, edited ?? query.date);
                  }}
                >
                  {period === 'day' ? copy.adminBetaDay : copy.adminBetaWeek}
                </Button>
              ))}
            </HStack>
          </HStack>
          <Text fontSize="sm" color="fg.muted">
            {copy.adminBetaPeriodHint}
          </Text>
        </Stack>
      </form>

      {read.isError || read.isPaused ? (
        <BetaError message={copy.adminBetaError} retry={refresh} />
      ) : !read.data || expired ? (
        <Skeleton height="64" />
      ) : (
        <BetaReport data={read.data.data} />
      )}
    </Stack>
  );
}
