import { Badge } from '@chakra-ui/react';
import { copy } from '@/copy';

/**
 * Marks a market the admin on screen may not judge, having an interest in it (`conflicted`, #143),
 * on 운영 대기열's judging lists. The market's detail says what to do about it (`JudgingBlocked`).
 */
export function JudgingBlockedBadge({ testId }: { testId: string }) {
  return (
    <Badge colorPalette="red" variant="subtle" whiteSpace="nowrap" data-testid={testId}>
      {copy.marketConflictBlockedBadge}
    </Badge>
  );
}
