import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminThemes } from './admin-themes';

/**
 * 주제 목록 / 만들기 / 추천 주제 순서 (#81, ADR-0088; #409, ADR-0230). Access is checked in the admin
 * layout.
 */
export default function AdminThemesPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminThemes}
      </Heading>
      <AdminThemes />
    </Stack>
  );
}
