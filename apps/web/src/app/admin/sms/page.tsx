import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminSmsStatus } from './admin-sms-status';

/** SMS 발송 현황 (#183, ADR-0070). Access is checked in the admin layout. */
export default function AdminSmsPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminSms}
      </Heading>
      <AdminSmsStatus />
    </Stack>
  );
}
