'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  Heading,
  HStack,
  Link,
  SimpleGrid,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  DRAFT_REVIEW_PAGE_SIZE,
  DRAFT_REVIEW_TIMING,
  type DraftReview,
  type DraftReviewsQuery,
} from '@buddha/shared';
import NextLink from 'next/link';
import { useState } from 'react';
import { copy } from '@/copy';
import { useDraftQueue, useDraftReviewOperator } from '@/hooks/use-draft-reviews';
import { nicknameShown } from '@/lib/account-closure';
import { formatKst } from '@/lib/datetime';
import { draftReviewElapsed, reviewerFailure } from '@/lib/draft-reviews';
import { marketReviewScreenPath } from '@/lib/market-review';

export function DraftReviewProgress({
  review,
  operator,
}: {
  review: DraftReview;
  operator: string;
}) {
  const reviewer = review.reviewer;
  return (
    <Stack gap="1" fontSize="sm" overflowWrap="anywhere">
      <HStack gap="2" flexWrap="wrap">
        <Badge>
          {review.status === 'draft' ? copy.adminGeneratedDraft : copy.adminGeneratedSubmitted}
        </Badge>
        <Badge colorPalette={reviewer?.isAdmin ? 'blue' : 'gray'} whiteSpace="normal">
          {reviewer
            ? `${copy.adminDraftReviewOwner} · ${nicknameShown(reviewer.nickname)}`
            : copy.adminDraftReviewUnclaimed}
        </Badge>
        {reviewer?.id === operator && <Badge colorPalette="green">{copy.adminDraftReviewMe}</Badge>}
        {reviewer && !reviewer.isAdmin && (
          <Badge colorPalette="orange">{copy.adminMarketAssignedAdminFormer}</Badge>
        )}
        {review.overdue && <Badge colorPalette="red">{copy.adminDraftReviewOverdue}</Badge>}
      </HStack>
      <Text color="fg.muted">
        {copy.adminDraftReviewEntered} {formatKst(review.enteredAt)} · {draftReviewElapsed(review)}
      </Text>
      {review.targetAt && (
        <Text>
          {copy.adminDraftReviewTarget} {formatKst(review.targetAt)}
        </Text>
      )}
      {review.startedAt && (
        <Text>
          {copy.adminDraftReviewStarted} {formatKst(review.startedAt)}
        </Text>
      )}
    </Stack>
  );
}

function DraftQueue({ queue, operator }: { queue: DraftReviewsQuery['queue']; operator: string }) {
  const [offset, setOffset] = useState(0);
  const read = useDraftQueue(operator, queue, offset);
  const title = queue === 'urgent' ? copy.adminDraftUrgent : copy.adminDraftGeneral;
  return (
    <Card.Root as="section" minW="0" data-testid={`draft-queue-${queue}`}>
      <Card.Body gap="3" minW="0">
        <HStack flexWrap="wrap" justify="space-between">
          <Heading as="h5" size="sm">
            {title}
          </Heading>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void read.refetch()}
            loading={read.isFetching}
          >
            {copy.adminDraftReviewRefresh}
          </Button>
        </HStack>
        {read.isError ? (
          <Alert.Root status="error" role="alert">
            <Alert.Indicator />
            <Alert.Content>{reviewerFailure(read.error)}</Alert.Content>
          </Alert.Root>
        ) : read.isPending ? (
          <Skeleton height="16" />
        ) : (
          <>
            {!read.data.reviews.length ? (
              <Text color="fg.muted" fontSize="sm">
                {copy.adminDraftReviewEmpty}
              </Text>
            ) : (
              <Stack key={offset} as="ul" gap="3" listStyleType="none" maxH="96" overflowY="auto">
                {read.data.reviews.map((review) => (
                  <Stack
                    key={review.marketId}
                    as="li"
                    gap="2"
                    pt="2"
                    borderTopWidth="1px"
                    data-testid={`draft-row-${review.marketId}`}
                  >
                    <Link asChild fontWeight="medium" overflowWrap="anywhere">
                      <NextLink href={marketReviewScreenPath(review.marketId)}>
                        {review.title}
                      </NextLink>
                    </Link>
                    <Text fontSize="sm" color="fg.muted" overflowWrap="anywhere">
                      {review.origin.kind === 'series'
                        ? copy.adminDraftReviewFromSeries
                        : copy.adminDraftReviewFromIssue}{' '}
                      · {review.origin.title}
                    </Text>
                    <DraftReviewProgress review={review} operator={operator} />
                  </Stack>
                ))}
              </Stack>
            )}
            {(offset > 0 || read.data.hasMore) && (
              <HStack as="nav" aria-label={title} justify="center" flexWrap="wrap">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!offset}
                  onClick={() => setOffset(offset - DRAFT_REVIEW_PAGE_SIZE)}
                >
                  {copy.adminDraftReviewPrevious}
                </Button>
                <Text aria-current="page" fontSize="sm">
                  {copy.adminDraftReviewPage.replace(
                    '{n}',
                    String(offset / DRAFT_REVIEW_PAGE_SIZE + 1),
                  )}
                </Text>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!read.data.hasMore}
                  onClick={() => setOffset(offset + DRAFT_REVIEW_PAGE_SIZE)}
                >
                  {copy.adminDraftReviewNext}
                </Button>
              </HStack>
            )}
          </>
        )}
      </Card.Body>
    </Card.Root>
  );
}

export function AdminDraftReviews() {
  const operator = useDraftReviewOperator();
  if (!operator) return null;
  return (
    <Stack gap="3" data-testid="admin-draft-reviews">
      <Heading as="h4" size="md">
        {copy.adminDraftReviews}
      </Heading>
      <Text fontSize="sm">
        {copy.adminDraftReviewIntro.replace('{minutes}', String(DRAFT_REVIEW_TIMING.targetMinutes))}
      </Text>
      <Text fontSize="sm" color="fg.muted">
        {copy.adminDraftReviewClock}
      </Text>
      <SimpleGrid key={operator} columns={{ base: 1, xl: 2 }} gap="4">
        <DraftQueue queue="urgent" operator={operator} />
        <DraftQueue queue="general" operator={operator} />
      </SimpleGrid>
    </Stack>
  );
}
