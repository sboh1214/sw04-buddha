import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminChargePackages } from './admin-charge-packages';

/** PLAN 12 + ADR-0026: the catalogue users buy from. Access is checked in the admin layout. */
export default function AdminChargePackagesPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminPackages}
      </Heading>
      <AdminChargePackages />
    </Stack>
  );
}
