import { Heading, Stack } from '@chakra-ui/react';
import { adminAlertsFilterSchema } from '@buddha/shared';
import { copy } from '@/copy';
import { AdminAlerts, InvalidAlertsFilter } from './admin-alerts';

/** 관리자 알림 (#397, #465). Access is checked in the admin layout. */
export default async function AdminAlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string | string[]; day?: string | string[] }>;
}) {
  const { group, day } = await searchParams;
  const unfiltered = group === undefined && day === undefined;
  const filter = adminAlertsFilterSchema.safeParse({ group, day });
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminAlerts}
      </Heading>
      {unfiltered ? (
        <AdminAlerts />
      ) : filter.success ? (
        <AdminAlerts filter={filter.data} />
      ) : (
        <InvalidAlertsFilter />
      )}
    </Stack>
  );
}
