import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminRegrants } from './admin-regrants';

/** 재지급 기록 (#74, ADR-0155). Access is checked in the admin layout. */
export default function AdminRegrantsPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminRegrants}
      </Heading>
      <AdminRegrants />
    </Stack>
  );
}
