'use client';

import { Badge, Button, Card, Heading, HStack, Link, Stack, Text } from '@chakra-ui/react';
import { type DraftGenerationBody } from '@buddha/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { invalidateMarket } from '@/hooks/use-admin-markets';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { evidenceHref } from '@/lib/admin-issues';
import { ApiError, api, isApiError, validationField } from '@/lib/api';
import {
  GENERATED_STATE_LABEL,
  type DraftMarket,
  type DraftTarget,
  type GeneratedDraft,
  draftDecision,
  draftEvidenceTime,
  draftTarget,
  generatedAction,
  generatedDraftLocked,
  sameDraftTarget,
} from '@/lib/generated-draft';
import { contentVersionName, reviewFailure, validationCheckRows } from '@/lib/market-review';
import { ReasonField, ReviewDialogShell } from '../../[id]/market-review-dialogs';
import { ValidationCheckItem } from './market-validation-card';

export function GeneratedDraftCard({
  market,
  readAt,
  refreshFailed,
}: {
  market: DraftMarket;
  readAt: number;
  refreshFailed: boolean;
}) {
  const operatorId = useOperatorId();
  const [held, hold] = useHeldForOperator<DraftTarget>();
  const draft = market.generatedDraft;
  if (!draft) return null;
  const current = refreshFailed ? null : draftTarget(market, operatorId);
  const action = generatedAction(market);
  const locked = generatedDraftLocked(market);
  const failed = validationCheckRows({ checks: draft.draftChecks }, null).filter(
    (row) => !row.passed,
  );
  return (
    <Card.Root
      data-testid="market-review-evidence"
      data-state={draft.state}
      data-lifecycle-revision={draft.lifecycleRevision}
    >
      <Card.Body gap="3" overflowWrap="anywhere">
        <HStack justify="space-between" flexWrap="wrap">
          <Heading as="h3" size="md">
            {copy.adminMarketReviewEvidence}
          </Heading>
          <Badge variant="subtle" data-testid="generated-draft-state">
            {GENERATED_STATE_LABEL[draft.state]}
          </Badge>
        </HStack>
        <Evidence draft={draft} readAt={readAt} />
        {draft.proposedTags.length > 0 && (
          <Stack gap="1" data-testid="generated-draft-tags">
            <Text fontSize="sm" fontWeight="medium">
              {copy.adminGeneratedNewTags}
            </Text>
            <HStack flexWrap="wrap" gap="1">
              {draft.proposedTags.map((tag) => (
                <Badge key={tag} whiteSpace="normal">
                  {tag}
                </Badge>
              ))}
            </HStack>
            {draft.tagsPending && !locked && (
              <Text fontSize="xs" color="fg.muted">
                {copy.adminGeneratedTagsHint}
              </Text>
            )}
          </Stack>
        )}
        {draft.themeSuggestion && (
          <Stack gap="1" data-testid="generated-draft-theme">
            <Text fontSize="sm" fontWeight="medium">
              {copy.adminGeneratedTheme}
            </Text>
            <Text fontSize="sm">{draft.themeSuggestion}</Text>
            <Text fontSize="xs" color="fg.muted">
              {copy.adminGeneratedThemeHint}
            </Text>
          </Stack>
        )}
        {draft.draftChecks.length > 0 && (
          <Stack gap="2" data-testid="generated-draft-checks">
            <Text fontSize="sm" fontWeight="medium">
              {copy.adminGeneratedChecks}
            </Text>
            {failed.length === 0 ? (
              <Text fontSize="sm">{copy.adminMarketValidationPassed}</Text>
            ) : (
              <Stack as="ul" listStyleType="none" gap="2">
                {failed.map((row) => (
                  <ValidationCheckItem key={row.check} row={row} seedPrefix="generated-draft" />
                ))}
              </Stack>
            )}
          </Stack>
        )}
        {locked && (
          <Text fontSize="sm" role="status">
            {copy.adminGeneratedLocked}
          </Text>
        )}
        {draft.state === 'requested' && <Text fontSize="sm">{copy.adminGeneratedRequestHint}</Text>}
        {action && (
          <Button
            size="sm"
            variant="outline"
            alignSelf="start"
            colorPalette={action === 'discard' ? 'red' : 'brand'}
            disabled={operatorId === undefined || !current}
            data-testid={`generated-draft-${action}`}
            onClick={() => hold(current)}
          >
            {action === 'discard' ? copy.adminGeneratedDiscard : copy.adminGeneratedRequest}
          </Button>
        )}
        {held && <DraftDialog held={held} current={current} close={() => hold(null)} />}
      </Card.Body>
    </Card.Root>
  );
}

function Evidence({ draft, readAt }: { draft: GeneratedDraft; readAt: number }) {
  if (!draft.evidence.length)
    return (
      <Text fontSize="sm" color="fg.muted" data-testid="market-review-evidence-empty">
        {copy.adminMarketReviewEvidenceEmpty}
      </Text>
    );
  return (
    <Stack gap="2">
      <Text color="fg.muted" fontSize="xs">
        {copy.adminGeneratedEvidenceHint}
      </Text>
      <Stack as="ul" listStyleType="none" gap="3" fontSize="sm">
        {draft.evidence.map((item) => {
          const href = evidenceHref(item.url);
          return (
            <Stack key={item.id} as="li" gap="1" data-testid={`generated-evidence-${item.id}`}>
              <Text fontWeight="medium">{item.sourceName}</Text>
              {href ? (
                <Link href={href} target="_blank" rel="noopener noreferrer">
                  {item.title}
                </Link>
              ) : (
                <Text>{item.title}</Text>
              )}
              <Text color="fg.muted" fontSize="xs">
                {copy.adminIssuePublished} {draftEvidenceTime(item.publishedAt, readAt)}
              </Text>
              <Text color="fg.muted" fontSize="xs">
                {copy.adminIssueCollected} {draftEvidenceTime(item.collectedAt, readAt)}
              </Text>
            </Stack>
          );
        })}
      </Stack>
    </Stack>
  );
}

export async function sendDraftDecision(id: string, body: DraftGenerationBody) {
  const { response, error } = await api.POST('/api/v1/admin/markets/{id}/draft-generation', {
    params: { path: { id } },
    body,
  });
  if (error || response.status !== 204) throw new ApiError(response.status, error?.error);
}

function DraftDialog({
  held,
  current,
  close,
}: {
  held: DraftTarget;
  current: DraftTarget | null;
  close: () => void;
}) {
  const operatorId = useOperatorId();
  const sessionChanged = useSessionChanged();
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const discard = held.action === 'discard';
  const label = discard ? copy.adminGeneratedDiscard : copy.adminGeneratedRequest;
  const stale = !sameDraftTarget(held, current);
  const request = draftDecision(held, current, reason);
  const mutation = useMutation({
    retry: false,
    mutationFn: (body: DraftGenerationBody) => sendDraftDecision(held.id, body),
    onSettled: async (_, error) => {
      // An old response must not close a new operator's confirmation.
      if (client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id !== held.expectedAccountId) return;
      const changed = error && sessionChanged(error);
      const title = changed
        ? copy.sessionChanged
        : isApiError(error, 'VALIDATION_ERROR') && validationField(error) === 'version'
          ? copy.adminGeneratedStale
          : error
            ? reviewFailure(error).message
            : discard
              ? copy.adminGeneratedDiscardSaved
              : copy.adminGeneratedRequestSaved;
      toaster.create({ type: error ? 'error' : 'success', title });
      close();
      if (changed) return;
      await Promise.all([
        invalidateMarket(client, held.id),
        client.invalidateQueries({ queryKey: ['admin', 'issues', held.expectedAccountId] }),
      ]);
    },
  });
  return (
    <ReviewDialogShell
      testId="generated-draft-dialog"
      title={label}
      body={discard ? copy.adminGeneratedDiscardHint : copy.adminGeneratedRequestHint}
      confirmLabel={label}
      pending={mutation.isPending}
      confirmDisabled={operatorId === undefined || !request}
      refusal={stale ? copy.adminGeneratedStale : null}
      onClose={close}
      onConfirm={() => {
        if (request) mutation.mutate(request);
      }}
    >
      <Text fontWeight="medium" overflowWrap="anywhere">
        {held.title} · {contentVersionName(held.version)}
      </Text>
      <ReasonField
        testId="generated-draft-reason"
        value={reason}
        onChange={setReason}
        label={copy.adminMarketReviewReason}
        hint={copy.adminGeneratedReasonHint}
        error={reason !== '' && !stale && !request ? copy.errMarketReviewReason : null}
        disabled={stale || mutation.isPending}
      />
    </ReviewDialogShell>
  );
}
