'use client';

import { useIsFetching } from '@tanstack/react-query';
import { useMe } from '@/hooks/use-me';
import { DRAFT_REVIEWS_KEY } from '@/lib/draft-reviews';
import { useHashScrollOnce } from '@/hooks/use-hash-scroll-once';
import {
  useAdminMarketJudgementIncidents,
  useAdminMarketJudgements,
  useAdminMarketPauseDecisions,
  useAdminMarketReviews,
  useAdminMarketSupplements,
} from '@/hooks/use-admin-markets';

/**
 * Scrolls again to the section the address's hash names — 운영 대기열's '판정 승인 대기로' opens
 * `#market-judgements` (#145, ADR-0163), and `#market-judgement-incidents` (#144) names the list
 * under it — once the lists above it and its own have drawn their
 * first read. The browser scrolls to the section at load, while each list is still a skeleton;
 * their rows (or empty sentences) then move it, and a page too short to bring it to the top at
 * load cannot be kept in place by the browser's scroll anchoring. Reads the same queries the lists
 * do (one request each), draws nothing.
 */
export function ReviewsHashScroll() {
  const me = useMe();
  const drafts = useIsFetching({ queryKey: DRAFT_REVIEWS_KEY });
  const reviews = useAdminMarketReviews();
  const supplements = useAdminMarketSupplements();
  const pauses = useAdminMarketPauseDecisions();
  const judgements = useAdminMarketJudgements();
  const incidents = useAdminMarketJudgementIncidents();
  useHashScrollOnce(
    !me.isPending &&
      !drafts &&
      !reviews.isPending &&
      !supplements.isPending &&
      !pauses.isPending &&
      !judgements.isPending &&
      !incidents.isPending,
  );
  return null;
}
