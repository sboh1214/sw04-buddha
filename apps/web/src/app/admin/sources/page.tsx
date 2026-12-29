import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminSources } from './admin-sources';

/** 허용 출처 (#434, ADR-0233). Access is checked in the admin layout. */
export default function AdminSourcesPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminNavSources}
      </Heading>
      <AdminSources />
    </Stack>
  );
}
