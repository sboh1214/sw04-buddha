'use client';

import {
  Badge,
  Button,
  Card,
  Field,
  Heading,
  HStack,
  NativeSelect,
  Skeleton,
  Stack,
  Text,
  Textarea,
} from '@chakra-ui/react';
import {
  APPROVAL_REASON_MAX_LENGTH,
  type ChangeDraftReviewerBody,
  type DraftReview,
} from '@buddha/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { useAdmins } from '@/hooks/use-admin-accounts';
import { useDraftReviewOperator, useDraftReviewer } from '@/hooks/use-draft-reviews';
import { ME_QUERY_KEY, refreshOwnMe } from '@/hooks/use-me';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { type AdminAccount, type Me, api, isApiError, unwrap } from '@/lib/api';
import {
  DRAFT_REVIEWS_KEY,
  draftReviewerKey,
  reviewerChange,
  reviewerFailure,
  sameReviewer,
  type ReviewerDialog,
} from '@/lib/draft-reviews';
import { DraftReviewProgress } from '../admin-draft-reviews';

const done = {
  start: copy.adminDraftReviewStartDone,
  release: copy.adminDraftReviewReleaseDone,
  transfer: copy.adminDraftReviewTransferDone,
} satisfies Record<ChangeDraftReviewerBody['action'], string>;

export function DraftReviewMarker({ runId, marketId }: { runId: string; marketId: string }) {
  const operator = useDraftReviewOperator();
  if (!operator) return null;
  return (
    <Reviewer key={`${operator}:${runId}`} runId={runId} marketId={marketId} operator={operator} />
  );
}

/** The marker coordinates work only. The review and the publication
 * assignment continue to use their own checks and their own endpoints. */
function Reviewer({
  runId,
  marketId,
  operator,
}: {
  runId: string;
  marketId: string;
  operator: string;
}) {
  const read = useDraftReviewer({ operator, runId, marketId });
  const operatorId = useOperatorId();
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [dialog, setDialog] = useHeldForOperator<ReviewerDialog>();
  const keys = { queryKey: [...DRAFT_REVIEWS_KEY, operator] };
  const write = useMutation({
    mutationFn: async (body: ChangeDraftReviewerBody): Promise<DraftReview> =>
      unwrap(
        await api.PUT('/api/v1/admin/draft-reviews/{id}', {
          params: { path: { id: runId } },
          body,
        }),
      ).data,
    onSuccess: async (updated, body) => {
      setDialog(null);
      const key = draftReviewerKey(operator, runId);
      await client.cancelQueries({ queryKey: key, exact: true });
      if (client.getQueryData<Me>(ME_QUERY_KEY)?.id !== operator) return;
      client.setQueryData<DraftReview>(key, (old) =>
        old && old.revision <= updated.revision ? updated : old,
      );
      toaster.create({ type: 'success', title: done[body.action] });
      await client.invalidateQueries(keys);
    },
    onError: async (error) => {
      setDialog(null);
      toaster.create({ type: 'error', title: reviewerFailure(error) });
      if (sessionChanged(error)) {
        client.removeQueries(keys);
        return;
      }
      if (isApiError(error) && (error.status === 403 || error.status === 401))
        await refreshOwnMe(client, operator);
      await client.invalidateQueries(keys);
    },
  });
  if (read.isPending) return <Skeleton height="16" />;
  if (read.isError || read.data.marketId !== marketId || read.data.runId !== runId) {
    if (dialog) setDialog(null);
    return (
      <HStack flexWrap="wrap" gap="2" data-testid="draft-review-unavailable">
        <Text role="status" fontSize="sm">
          {read.isError ? reviewerFailure(read.error) : copy.adminDraftReviewGone}
        </Text>
        <Button
          size="xs"
          variant="outline"
          loading={read.isFetching}
          onClick={() => void read.refetch()}
        >
          {copy.retry}
        </Button>
      </HStack>
    );
  }
  const review = read.data;
  return (
    <Card.Root data-testid="draft-review-marker">
      <Card.Body gap="3" minW="0">
        <HStack flexWrap="wrap" gap="2">
          <Heading as="h3" size="md">
            {copy.adminDraftReviewOwner}
          </Heading>
          <Badge colorPalette={review.urgent ? 'red' : 'gray'}>
            {review.urgent ? copy.adminDraftUrgent : copy.adminDraftGeneral}
          </Badge>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void read.refetch()}
            loading={read.isFetching}
          >
            {copy.adminDraftReviewRefresh}
          </Button>
        </HStack>
        <DraftReviewProgress review={review} operator={operator} />
        <Text color="fg.muted" fontSize="sm">
          {copy.adminDraftReviewClock}
        </Text>
        <Text fontSize="sm">{copy.adminDraftReviewHint}</Text>
        <HStack flexWrap="wrap" gap="2">
          {review.reviewer ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={operatorId === undefined || write.isPending}
                data-testid="draft-review-transfer"
                onClick={() => setDialog({ action: 'transfer', review })}
              >
                {copy.adminDraftReviewTransfer}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={operatorId === undefined || write.isPending}
                data-testid="draft-review-release"
                onClick={() => setDialog({ action: 'release', review })}
              >
                {copy.adminDraftReviewRelease}
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              data-testid="draft-review-start"
              loading={write.isPending}
              disabled={operatorId === undefined || write.isPending}
              onClick={() => {
                const body = reviewerChange(review, operatorId, 'start');
                if (body && !write.isPending) write.mutate(body);
              }}
            >
              {copy.adminDraftReviewStart}
            </Button>
          )}
        </HStack>
        {dialog && (
          <ChangeDialog
            dialog={dialog}
            current={sameReviewer(dialog.review, review)}
            pending={write.isPending}
            close={() => setDialog(null)}
            confirm={write.mutate}
          />
        )}
      </Card.Body>
    </Card.Root>
  );
}

interface DialogProps {
  dialog: ReviewerDialog;
  current: boolean;
  pending: boolean;
  close: () => void;
  confirm: (body: ChangeDraftReviewerBody) => void;
}

function ChangeDialog(props: DialogProps) {
  if (props.dialog.action === 'release') return <Decision {...props} />;
  return <Transfer {...props} />;
}

function Transfer(props: DialogProps) {
  const admins = useAdmins();
  return (
    <Decision
      {...props}
      admins={admins.isError ? [] : (admins.data ?? [])}
      error={admins.isError ? reviewerFailure(admins.error) : null}
    />
  );
}

function Decision({
  dialog,
  current,
  pending,
  close,
  confirm,
  admins,
  error,
}: DialogProps & {
  admins?: readonly AdminAccount[];
  error?: string | null;
}) {
  const operatorId = useOperatorId();
  const [picked, setPicked] = useState('');
  const [reason, setReason] = useState('');
  const { review, action } = dialog;
  const title = action === 'release' ? copy.adminDraftReviewRelease : copy.adminDraftReviewTransfer;
  const eligible = admins?.filter(({ id }) => id !== review.reviewer?.id);
  const body =
    current && (action === 'release' || eligible?.some(({ id }) => id === picked))
      ? reviewerChange(review, operatorId, action, reason, picked)
      : null;
  return (
    <ConfirmDialog
      testId="draft-review-dialog"
      open
      title={title}
      confirmLabel={title}
      onClose={close}
      loading={pending}
      confirmDisabled={operatorId === undefined || pending || !body}
      onConfirm={() => {
        if (body && !pending) confirm(body);
      }}
    >
      <Stack gap="3" overflowWrap="anywhere">
        <Text fontWeight="medium">{review.title}</Text>
        <DraftReviewProgress review={review} operator={operatorId ?? ''} />
        {action === 'transfer' && (
          <Field.Root required>
            <Field.Label>{copy.adminDraftReviewPick}</Field.Label>
            <NativeSelect.Root disabled={!current || pending || !eligible?.length}>
              <NativeSelect.Field
                value={picked}
                onChange={(e) => setPicked(e.target.value)}
                data-testid="draft-review-pick"
              >
                <option value="">{copy.adminMarketAssignedAdminNone}</option>
                {eligible?.map(({ id, nickname }) => (
                  <option key={id} value={id}>
                    {nickname}
                  </option>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </Field.Root>
        )}
        <Field.Root required>
          <Field.Label>{copy.adminMarketReviewReason}</Field.Label>
          <Textarea
            disabled={!current || pending}
            value={reason}
            maxLength={APPROVAL_REASON_MAX_LENGTH}
            onChange={(e) => setReason(e.target.value)}
            data-testid="draft-review-reason"
          />
          <Field.HelperText>{copy.adminDraftReviewReasonHint}</Field.HelperText>
        </Field.Root>
        {error && (
          <Text role="alert" color="fg.error">
            {error}
          </Text>
        )}
        {!current && (
          <Text role="alert" color="fg.error">
            {copy.adminDraftReviewConflict}
          </Text>
        )}
      </Stack>
    </ConfirmDialog>
  );
}
