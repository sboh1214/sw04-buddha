import { adminAlertsFilterSchema } from '@buddha/shared';
import { AdminAlerts, InvalidAlertsFilter } from './admin-alerts';

/** 관리자 알림 (#397, #465). Access is checked in the admin layout. */
export default async function AdminAlertsPage({
  searchParams,
}: {
  searchParams: Promise<{ group?: string | string[]; day?: string | string[] }>;
}) {
  const { group, day } = await searchParams;
  if (group === undefined && day === undefined) return <AdminAlerts />;
  const filter = adminAlertsFilterSchema.safeParse({ group, day });
  return filter.success ? <AdminAlerts filter={filter.data} /> : <InvalidAlertsFilter />;
}
