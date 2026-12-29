import { Heading, Stack } from '@chakra-ui/react';
import { copy } from '@/copy';
import { AdminDraftReviews } from './admin-draft-reviews';
import { AdminMarketReviews } from './admin-market-reviews';

/**
 * 질문 검토: the generated drafts waiting for their review (#444) and 검수 대기 (#78, ADR-0099), the
 * markets waiting for one admin's approval or 반려 — any admin's, the one who submitted it too
 * (ADR-0219). What waits on a market already open is on 운영 대기열 (규칙 보충, judgement
 * registrations, 판정 오류 사건). A static segment beside `[id]`, which Next matches first. Access is
 * checked in the admin layout; the API checks it on every call.
 */
export default function AdminMarketReviewsPage() {
  return (
    <Stack gap="4">
      <Heading as="h3" size="lg">
        {copy.adminNavReview}
      </Heading>
      <Stack gap="10">
        <AdminDraftReviews />
        <AdminMarketReviews />
      </Stack>
    </Stack>
  );
}
