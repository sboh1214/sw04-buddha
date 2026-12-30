import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminPayments } from './admin-payments';

/** PLAN 12 결제 목록. Access is checked in the admin layout. */
export default function AdminPaymentsPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminPayments}
      </Heading>
      <AdminPayments />
    </Stack>
  );
}
