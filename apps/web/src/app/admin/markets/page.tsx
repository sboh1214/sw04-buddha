import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminMarkets } from './admin-markets';

/** PLAN 12 시장 목록 / 생성 폼. Access is checked in the admin layout. */
export default async function AdminMarketsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const initial = (await searchParams).status === 'draft' ? 'draft' : '';
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminMarkets}
      </Heading>
      <AdminMarkets key={initial} initialStatus={initial} />
    </Stack>
  );
}
