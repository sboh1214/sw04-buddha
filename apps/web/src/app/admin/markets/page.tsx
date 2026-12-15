import { AdminMarkets } from './admin-markets';

/** PLAN 12 시장 목록 / 생성 폼. Access is checked in the admin layout. */
export default async function AdminMarketsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const initial = (await searchParams).status === 'draft' ? 'draft' : '';
  return <AdminMarkets key={initial} initialStatus={initial} />;
}
