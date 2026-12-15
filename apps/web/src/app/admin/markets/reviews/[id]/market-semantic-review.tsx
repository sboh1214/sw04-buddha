'use client';

import type { RequestSemanticReviewBody, SemanticInput } from '@buddha/shared';
import { Button, Card, Checkbox, Heading, HStack, Stack, Text } from '@chakra-ui/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { ADMIN_MARKET_REVIEWS_KEY, adminMarketKey } from '@/hooks/use-admin-markets';
import { ADMIN_MARKET_WORK_KEY } from '@/hooks/use-admin-market-work';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { type AdminMarket, ApiError, api, isApiError } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { generatedDraftLocked } from '@/lib/generated-draft';
import { contentVersionName } from '@/lib/market-review';
import { ReviewDialogShell } from '../../[id]/market-review-dialogs';

interface SemanticTarget {
  id: string;
  expectedAccountId: string;
  version: number;
  requestId: string | null;
  retryRunId: string | null;
  fields: SemanticInput;
}

/** Freeze exactly the saved fields the worker can send. Only the version identifiers go to the API. */
export function semanticTarget(
  market: AdminMarket,
  operatorId: string | undefined,
): SemanticTarget | null {
  const {
    review,
    status,
    title,
    yesCondition,
    noCondition,
    closeAt,
    eventDeadline,
    scheduledAnnouncementAt,
    scheduledJudgementAt,
    judgementTimeZone,
  } = market;
  const requestId = review.pending?.requestId ?? null;
  if (
    !operatorId ||
    generatedDraftLocked(market) ||
    review.semanticReview?.status === 'reviewed' ||
    (review.semanticReview?.status === 'pending' && review.semanticReview.requeueable !== true) ||
    !title.trim() ||
    !yesCondition.trim() ||
    !noCondition.trim() ||
    !((status === 'draft' && requestId === null) || (status === 'review' && requestId !== null))
  ) {
    return null;
  }
  return {
    id: market.id,
    expectedAccountId: operatorId,
    version: review.contentVersion.version,
    requestId,
    retryRunId: review.semanticReview?.status === 'pending' ? review.semanticReview.runId : null,
    fields: {
      title,
      yesCondition,
      noCondition,
      closeAt,
      eventDeadline,
      scheduledAnnouncementAt,
      scheduledJudgementAt,
      judgementTimeZone,
    },
  };
}

export function sameSemanticTarget(held: SemanticTarget, current: SemanticTarget | null): boolean {
  return (
    current !== null &&
    held.id === current.id &&
    held.expectedAccountId === current.expectedAccountId &&
    held.version === current.version &&
    held.requestId === current.requestId &&
    held.retryRunId === current.retryRunId &&
    Object.entries(held.fields).every(
      ([key, value]) => current.fields[key as keyof SemanticInput] === value,
    )
  );
}

/** A retry authorizes only the delivery of its original, unadmitted run. */
export function semanticRequestBody(target: SemanticTarget): RequestSemanticReviewBody {
  const { expectedAccountId, version, requestId, retryRunId } = target;
  return {
    expectedAccountId,
    version,
    requestId,
    vetted: true,
    ...(retryRunId === null ? {} : { retryRunId }),
  };
}

/** Only pending runs get automatic reads. Stop after one minute, or on unmount / a status change. */
export function pollSemanticReview(refresh: () => void) {
  let remaining = 12;
  const timer = setInterval(() => {
    refresh();
    if (--remaining === 0) clearInterval(timer);
  }, 5000);
  return () => clearInterval(timer);
}

export function MarketSemanticReview({
  market,
  refreshFailed,
}: {
  market: AdminMarket;
  refreshFailed: boolean;
}) {
  const operatorId = useOperatorId();
  const [held, hold] = useHeldForOperator<SemanticTarget>();
  const client = useQueryClient();
  const current = refreshFailed ? null : semanticTarget(market, operatorId);
  const review = market.review.semanticReview;
  const pendingId = review?.status === 'pending' ? review.runId : null;
  const id = market.id;
  useEffect(() => {
    if (!pendingId) return;
    return pollSemanticReview(() => {
      void client.invalidateQueries(
        { queryKey: adminMarketKey(id), exact: true },
        { cancelRefetch: false },
      );
    });
  }, [client, id, pendingId]);
  const label = refreshFailed
    ? copy.adminSemanticNone
    : pendingId
      ? copy.adminSemanticPending
      : review?.status === 'reviewed'
        ? review.warnings.length
          ? copy.adminSemanticWarned
          : copy.adminSemanticClear
        : copy.adminSemanticNone;
  return (
    <Card.Root data-testid="market-semantic-review">
      <Card.Body gap="3">
        <Heading as="h3" size="md">
          {copy.adminSemanticReview}
        </Heading>
        <Text fontSize="sm" fontWeight="medium" data-testid="market-semantic-status">
          {label}
        </Text>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminSemanticRequestHint}
        </Text>
        <HStack flexWrap="wrap">
          {current && (
            <Button
              size="sm"
              variant="outline"
              disabled={operatorId === undefined}
              onClick={() => hold(current)}
              data-testid="market-semantic-request"
            >
              {pendingId ? copy.adminSemanticRetry : copy.adminSemanticRequest}
            </Button>
          )}
          {(pendingId || refreshFailed) && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="market-semantic-refresh"
              onClick={() =>
                void client.invalidateQueries({ queryKey: adminMarketKey(id), exact: true })
              }
            >
              {copy.adminSemanticRefresh}
            </Button>
          )}
        </HStack>
        {held && (
          <SemanticDialog
            target={held}
            stale={!sameSemanticTarget(held, current)}
            onClose={() => hold(null)}
          />
        )}
      </Card.Body>
    </Card.Root>
  );
}

function SemanticDialog({
  target,
  stale,
  onClose,
}: {
  target: SemanticTarget;
  stale: boolean;
  onClose: () => void;
}) {
  const [vetted, setVetted] = useState(false);
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const operatorId = useOperatorId();
  const { id, version, expectedAccountId } = target;
  const mutation = useMutation({
    retry: false,
    mutationFn: async () => {
      const { error, response } = await api.POST('/api/v1/admin/markets/{id}/semantic-review', {
        params: { path: { id } },
        body: semanticRequestBody(target),
      });
      if (error || response.status !== 204) throw new ApiError(response.status, error?.error);
    },
    onSettled: async (_, error) => {
      const changed = error && sessionChanged(error);
      const title = changed
        ? copy.sessionChanged
        : isApiError(error, 'VALIDATION_ERROR')
          ? copy.adminSemanticChanged
          : error
            ? copy.adminSemanticFailed
            : copy.adminSemanticAccepted;
      toaster.create({ type: error ? 'error' : 'success', title });
      onClose();
      if (changed) return;
      // Even a queue error can leave an accepted request pending.
      await Promise.all([
        client.invalidateQueries({ queryKey: adminMarketKey(id), exact: true }),
        client.invalidateQueries({ queryKey: ADMIN_MARKET_REVIEWS_KEY }),
        client.invalidateQueries({ queryKey: ADMIN_MARKET_WORK_KEY }),
      ]);
    },
  });
  return (
    <ReviewDialogShell
      testId="market-semantic-dialog"
      title={`${copy.adminSemanticRequest} · ${contentVersionName(version)}`}
      body={copy.adminSemanticVetting}
      confirmLabel={copy.adminSemanticSend}
      pending={mutation.isPending}
      confirmDisabled={
        operatorId === undefined || operatorId !== expectedAccountId || stale || !vetted
      }
      refusal={stale ? copy.adminSemanticChanged : null}
      onClose={onClose}
      onConfirm={() => mutation.mutate()}
    >
      <SemanticPreview fields={target.fields} />
      <Checkbox.Root
        checked={vetted}
        disabled={stale || mutation.isPending}
        onCheckedChange={({ checked }) => setVetted(checked === true)}
        alignItems="flex-start"
        data-testid="market-semantic-vetted"
      >
        <Checkbox.HiddenInput autoComplete="off" />
        <Checkbox.Control mt="0.5" />
        <Checkbox.Label>{copy.adminSemanticVetted}</Checkbox.Label>
      </Checkbox.Root>
    </ReviewDialogShell>
  );
}

const labels: Record<keyof SemanticInput, string> = {
  title: copy.adminMarketTitle,
  yesCondition: copy.adminMarketYesCondition,
  noCondition: copy.adminMarketNoCondition,
  closeAt: copy.adminMarketCloseAt,
  eventDeadline: copy.adminMarketEventDeadline,
  scheduledAnnouncementAt: copy.adminMarketScheduledAnnouncementAt,
  scheduledJudgementAt: copy.adminMarketScheduledJudgementAt,
  judgementTimeZone: copy.adminMarketJudgementTimeZone,
};

export function SemanticPreview({ fields }: { fields: SemanticInput }) {
  return (
    <Stack as="dl" gap="2" fontSize="sm" data-testid="market-semantic-fields">
      {(Object.keys(labels) as (keyof SemanticInput)[]).map((field) => {
        const value = fields[field];
        const date =
          field === 'closeAt' ||
          field === 'eventDeadline' ||
          field === 'scheduledAnnouncementAt' ||
          field === 'scheduledJudgementAt';
        return (
          <div key={field}>
            <Text as="dt" color="fg.muted">
              {labels[field]}
            </Text>
            <Text
              as="dd"
              whiteSpace="pre-wrap"
              overflowWrap="anywhere"
              data-testid={`market-semantic-field-${field}`}
            >
              {date && value
                ? `${formatKst(value)} · ${value}`
                : (value ?? copy.adminSemanticMissing)}
            </Text>
          </div>
        );
      })}
    </Stack>
  );
}
