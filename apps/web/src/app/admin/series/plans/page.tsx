import { uuidParamSchema } from '@buddha/shared';
import { AdminSeriesPlans } from './admin-series-plans';

export default async function PlansPage({
  searchParams,
}: {
  searchParams: Promise<{ theme?: string | string[] }>;
}) {
  const { theme } = await searchParams;
  const themeId = uuidParamSchema.safeParse(theme).data;
  return <AdminSeriesPlans key={themeId} themeId={themeId} />;
}
