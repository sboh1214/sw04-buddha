import { Alert, Button, Card, Heading, HStack, Stack, Text } from '@chakra-ui/react';
import type { MarketStatus } from '@buddha/shared';
import type { ReactNode } from 'react';
import { copy } from '@/copy';
import { formatKst } from '@/lib/datetime';
import type { ReviewDialogKind } from './market-review-dialogs';

/** Display data only. The caller supplies its notices, permitted controls and history. */
export function MarketApprovalCard({
  status,
  versionLine,
  pending,
  waitingForReview,
  notices,
  actions,
  children,
}: {
  status: MarketStatus;
  versionLine: string;
  pending?: { by: string; at: string } | null;
  waitingForReview?: boolean;
  notices?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Card.Root data-testid="market-review" data-status={status}>
      <Card.Header>
        {/* An h3 as the other panels of the 질문 검토 화면 are (ADR-0225 결정 3): a heading
            outline reaches 승인·반려 as its own panel, not as part of 운영 설정 above it. */}
        <Heading as="h3" size="md">
          {copy.adminMarketReview}
        </Heading>
      </Card.Header>
      <Card.Body>
        <Stack gap="5">
          {/* The 내용 버전 an approval names, and what made it (#399). */}
          <Text fontSize="sm" data-testid="market-review-content-version">
            {versionLine}
          </Text>
          {status === 'review' && pending && (
            <Alert.Root status="info" role="status" data-testid="market-review-pending">
              <Alert.Indicator />
              <Alert.Content>
                <Alert.Description>
                  {copy.adminMarketReviewPendingBy}{' '}
                  <Text as="span" fontWeight="medium" data-testid="market-review-pending-by">
                    {pending.by}
                  </Text>{' '}
                  · {copy.adminMarketReviewPendingAt}{' '}
                  <Text as="span" data-testid="market-review-pending-at">
                    {formatKst(pending.at)}
                  </Text>
                </Alert.Description>
                <Text fontSize="sm">{copy.adminMarketReviewPendingNote}</Text>
              </Alert.Content>
            </Alert.Root>
          )}
          {notices}
          {status === 'review' && waitingForReview && (
            <Text fontSize="sm" role="status" data-testid="market-review-wait-for-claude">
              {copy.adminSemanticWaitForApproval}
            </Text>
          )}
          {actions}
          {children}
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}

export function MarketApprovalActions({ children }: { children: ReactNode }) {
  return (
    <HStack gap="2" flexWrap="wrap" data-testid="market-review-actions">
      {children}
    </HStack>
  );
}

const choices = {
  approve: [copy.adminMarketReviewApprove, 'market-review-approve'],
  reject: [copy.adminMarketReviewReject, 'market-review-reject'],
  revert: [copy.adminMarketReviewRevert, 'market-review-revert'],
  reschedule: [copy.adminMarketReviewReschedule, 'market-review-reschedule'],
  knownResultHold: [copy.adminKnownResultHoldSet, 'market-known-result-hold-set'],
  knownResultHoldRelease: [copy.adminKnownResultHoldRelease, 'market-known-result-hold-release'],
} as const satisfies Record<ReviewDialogKind, readonly [string, string]>;

/** A preview without a dialog opener is always inert. */
export function MarketApprovalButton({
  action,
  disabled = true,
  onClick,
}: {
  action: ReviewDialogKind;
  disabled?: boolean;
  onClick?: () => void;
}) {
  const [label, testId] = choices[action];
  const hold = action === 'knownResultHold' || action === 'knownResultHoldRelease';
  return (
    <Button
      size="sm"
      variant={action === 'approve' ? undefined : 'outline'}
      colorPalette={hold ? 'orange' : undefined}
      disabled={disabled || !onClick}
      onClick={onClick}
      data-testid={testId}
    >
      {label}
    </Button>
  );
}
