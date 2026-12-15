'use client';

import { ORDER_ACCEPTING_SETTING } from '@buddha/shared';
import { Button, Card, Heading, HStack, Link, SimpleGrid, Stack, Text } from '@chakra-ui/react';
import { useQuery } from '@tanstack/react-query';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { ADMIN_RELEASE_SETTINGS_KEY } from '@/hooks/use-admin-release-settings';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { type ReleaseSetting, api, unwrap } from '@/lib/api';
import { intakeCloseForm } from '@/lib/release-settings';
import { StopAllMarketMakers } from '../market-makers/stop-all-market-makers';
import { ChangeDialog } from '../settings/admin-release-settings';

/** Read the actual setting on demand. Never open a dialog on a cached value
 * or one that belonged to the admin who previously viewed this page. */
function CloseIntake() {
  const operator = useOperatorId();
  const [editing, setEditing] = useHeldForOperator<ReleaseSetting>();
  const intake = useQuery({
    queryKey: [...ADMIN_RELEASE_SETTINGS_KEY, 'emergency', operator],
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
    const result = await intake.refetch();
    if (result.isSuccess && result.data && intakeCloseForm(result.data)) setEditing(result.data);
  };
  const closed =
    intake.isSuccess && (intake.data?.value === false || intake.data?.status === 'undecided');
  const failed =
    intake.isError ||
    (intake.isSuccess && (!intake.data || (!closed && !intakeCloseForm(intake.data))));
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

export function MarketEmergency() {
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
            <CloseIntake key={operator ?? ''} />
            <Text fontSize="sm" color="fg.muted">
              {copy.adminIntakeEffect}
            </Text>
          </Stack>
          <Stack minW="0">
            <StopAllMarketMakers />
            <Text fontSize="sm" color="fg.muted">
              {copy.adminBotStopEffect}
            </Text>
          </Stack>
        </SimpleGrid>
      </Card.Body>
    </Card.Root>
  );
}
