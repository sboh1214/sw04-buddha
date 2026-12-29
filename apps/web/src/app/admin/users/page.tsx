import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminUsers } from './admin-users';

/**
 * PLAN 12 "사용자": search and balance; there is no balance adjustment (ADR-0109). Access is checked
 * in the layout.
 */
export default function AdminUsersPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminUsers}
      </Heading>
      <AdminUsers />
    </Stack>
  );
}
