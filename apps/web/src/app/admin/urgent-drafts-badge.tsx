'use client';

import { Badge } from '@chakra-ui/react';
import { copy } from '@/copy';
import { useDraftQueue, useDraftReviewOperator } from '@/hooks/use-draft-reviews';

/**
 * How many urgent drafts wait in 긴급 대기함, beside its entry in the menu: seen on every admin
 * screen, whether or not the alert was sent. It reads the queue's first page, so a full page reads
 * `30+`; nothing is drawn while none waits or the number is not known.
 */
export function UrgentDraftsBadge() {
  const operator = useDraftReviewOperator();
  return operator === undefined ? null : <UrgentDrafts operator={operator} />;
}

function UrgentDrafts({ operator }: { operator: string }) {
  const { data, isError } = useDraftQueue(operator, 'urgent', 0);
  if (isError || data === undefined || data.reviews.length === 0) return null;
  const count = `${String(data.reviews.length)}${data.hasMore ? '+' : ''}`;
  return (
    <Badge colorPalette="red" data-testid="admin-nav-urgent-drafts">
      {copy.adminNavUrgentDrafts.replace('{count}', count)}
    </Badge>
  );
}
