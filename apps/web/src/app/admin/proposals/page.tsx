import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminProposals } from './admin-proposals';

/** 시장 제안 목록 (#77, ADR-0089). Access is checked in the admin layout. */
export default function AdminProposalsPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminProposals}
      </Heading>
      <AdminProposals />
    </Stack>
  );
}
