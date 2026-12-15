import { Stack } from '@chakra-ui/react';
import { AdminDraftReviews } from './admin-draft-reviews';
import { AdminMarketCancelRequests } from './admin-market-cancel-requests';
import { AdminMarketJudgementIncidents } from './admin-market-judgement-incidents';
import { AdminMarketJudgements } from './admin-market-judgements';
import { AdminMarketPauseDecisions } from './admin-market-pause-decisions';
import { AdminMarketReviews } from './admin-market-reviews';
import { AdminMarketSupplements } from './admin-market-supplements';
import { ReviewsHashScroll } from './reviews-hash-scroll';

/**
 * 검수 대기 (#78, ADR-0099): the markets waiting for one admin's approval or 반려 — any admin's,
 * the one who submitted it too (ADR-0219) — and under them 규칙 보충 대기 (#80, ADR-0101), the
 * supplements of open markets waiting for another admin's approval, and 일시 중단 결정 대기 (#114,
 * ADR-0102), the paused markets' 재개·조기 마감 requests, and 판정 승인 대기 (#152, ADR-0103), the
 * closed markets' judgement registrations, and 판정 오류 사건 검토 대기 (#144, ADR-0165), the
 * incidents of result-confirmed markets, and 시장 취소 대기 (#20, ADR-0117), the SCHEDULED
 * markets' cancel requests (the menu keeps its name). A static segment beside `[id]`, which Next
 * matches first. Access is checked in the admin layout; the API checks it on every call.
 */
export default function AdminMarketReviewsPage() {
  return (
    <Stack gap="10">
      <AdminDraftReviews />
      <AdminMarketReviews />
      <AdminMarketSupplements />
      <AdminMarketPauseDecisions />
      <AdminMarketJudgements />
      <AdminMarketJudgementIncidents />
      <AdminMarketCancelRequests />
      <ReviewsHashScroll />
    </Stack>
  );
}
