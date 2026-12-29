import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminCoupons } from './admin-coupons';

/** PLAN 12 + ADR-0026: issue and retire Coin coupons. Access is checked in the admin layout. */
export default function AdminCouponsPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminCoupons}
      </Heading>
      <AdminCoupons />
    </Stack>
  );
}
