import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminCategories } from './admin-categories';

/** 카테고리 관리 (#17, ADR-0093). Access is checked in the admin layout. */
export default function AdminCategoriesPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminCategories}
      </Heading>
      <AdminCategories />
    </Stack>
  );
}
