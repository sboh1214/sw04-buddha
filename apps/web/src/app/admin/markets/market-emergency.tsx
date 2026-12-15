'use client';

import { ORDER_ACCEPTING_SETTING } from '@buddha/shared';
import { Button, Card, Heading, HStack, Link, SimpleGrid, Stack, Text } from '@chakra-ui/react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { useState } from 'react';
import { copy } from '@/copy';
import { ADMIN_RELEASE_SETTINGS_KEY } from '@/hooks/use-admin-release-settings';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { type ReleaseSetting, api, unwrap } from '@/lib/api';
import { isAccessRefusal } from '@/lib/query-client';
import { intakeCloseForm } from '@/lib/release-settings';
import { StopAllMarketMakers } from '../market-makers/stop-all-market-makers';
import { ChangeDialog } from '../settings/admin-release-settings';

const intakeKey = (operator: string | undefined) =>
  [...ADMIN_RELEASE_SETTINGS_KEY, 'emergency', operator] as const;

// A cancelled refetch can resolve successfully with the previous data.
// Only this disabled observer writes the key, and a completed fetch advances
// the counter even when the response is identical within the same millisecond.
export async function checkIntake(
  client: QueryClient,
  operator: string,
  refetch: () => Promise<{
    isSuccess: boolean;
    data: ReleaseSetting | null | undefined;
    error: unknown;
  }>,
) {
  const key = intakeKey(operator);
  const before = client.getQueryState(key)?.dataUpdateCount ?? 0;
  const result = await refetch();
  const current = client.getQueryState(key);
  if (
    !result.isSuccess ||
    !current ||
    current.dataUpdateCount <= before ||
    current.data !== result.data
  )
    return { item: null, denied: isAccessRefusal(result.error) };
  return { item: result.data, denied: false };
}

/** Read the actual setting on demand. Never open a dialog on a cached value
 * or one that belonged to the admin who previously viewed this page. */
function CloseIntake({ onAccessDenied }: { onAccessDenied: () => void }) {
  const operator = useOperatorId();
  const client = useQueryClient();
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useHeldForOperator<ReleaseSetting>();
  const intake = useQuery({
    queryKey: intakeKey(operator),
    enabled: false,
    gcTime: 0,
    networkMode: 'always',
    retry: false,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/admin/release-settings', { signal })).data.find(
        (item) => item.key === ORDER_ACCEPTING_SETTING.key,
      ) ?? null,
  });
  const check = async () => {
    if (!operator || intake.isFetching) return;
    const { item, denied } = await checkIntake(client, operator, intake.refetch);
    if (denied) return onAccessDenied();
    const open = item && intakeCloseForm(item);
    setFailed(!item || (!open && item.status !== 'undecided' && item.value !== false));
    if (open) setEditing(item);
  };
  const closed =
    intake.isSuccess && (intake.data?.value === false || intake.data?.status === 'undecided');
  return (
    <Stack align="start">
      <Button
        type="button"
        size="sm"
        colorPalette="red"
        variant="outline"
        data-testid="admin-market-intake-close"
        disabled={!operator}
        loading={intake.isFetching}
        onClick={() => void check()}
      >
        {copy.adminIntakeClose}
      </Button>
      {editing && (
        <ChangeDialog
          closeIntake
          onAccessDenied={onAccessDenied}
          item={editing}
          items={[editing]}
          onClose={() => setEditing(null)}
        />
      )}
      {!intake.isFetching && (failed || closed) && (
        <Text role="status" fontSize="sm" data-testid="admin-intake-status">
          {failed ? copy.adminIntakeFailed : copy.adminIntakeClosed}
        </Text>
      )}
    </Stack>
  );
}

export function MarketEmergency({ onAccessDenied }: { onAccessDenied: () => void }) {
  const operator = useOperatorId();
  return (
    <Card.Root data-testid="admin-market-emergency">
      <Card.Body minW="0" gap="3">
        <HStack justify="space-between" flexWrap="wrap">
          <Heading as="h3" size="md">
            {copy.adminMarketEmergency}
          </Heading>
          <Link asChild fontSize="sm">
            <NextLink href="/admin/settings" prefetch={false}>
              {copy.adminReleaseSettings}
            </NextLink>
          </Link>
        </HStack>
        <SimpleGrid columns={{ base: 1, md: 2 }} gap="4">
          <Stack minW="0">
            <CloseIntake key={operator ?? ''} onAccessDenied={onAccessDenied} />
            <Text fontSize="sm" color="fg.muted">
              {copy.adminIntakeEffect}
            </Text>
          </Stack>
          <Stack minW="0">
            <StopAllMarketMakers onAccessDenied={onAccessDenied} />
            <Text fontSize="sm" color="fg.muted">
              {copy.adminBotStopEffect}
            </Text>
          </Stack>
        </SimpleGrid>
      </Card.Body>
    </Card.Root>
  );
}
