import { AdminSeriesDetail } from './admin-series-detail';

export default async function AdminSeriesDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <AdminSeriesDetail id={id} />;
}
