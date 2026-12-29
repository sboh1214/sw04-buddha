import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminInterestKeywords } from './admin-interest-keywords';

/** 관심 키워드 (#434, ADR-0233). Access is checked in the admin layout. */
export default function AdminInterestKeywordsPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminNavKeywords}
      </Heading>
      <AdminInterestKeywords />
    </Stack>
  );
}
