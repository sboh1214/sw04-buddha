'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  Field,
  Heading,
  HStack,
  Input,
  Link,
  NativeSelect,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  createUrgentIssueBodySchema,
  type AdminIssueDetail,
  type UrgentIssueRequest,
} from '@buddha/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { OperatorFieldset } from '@/components/ui/operator-fieldset';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { refreshOwnMe } from '@/hooks/use-me';
import { useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import {
  URGENT_REASON_LABEL,
  URGENT_STATUS_LABEL,
  issueDetailKey,
  issueDetailPath,
  issueFailure,
  issueQueueKey,
  urgentCompletionTracker,
  urgentIssuesKey,
  urgentPollDelay,
} from '@/lib/admin-issues';
import { api, isApiError, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { marketReviewScreenPath } from '@/lib/market-review';

function UrgentHistory({
  requests,
  issueId,
}: {
  requests: UrgentIssueRequest[];
  issueId?: string;
}) {
  return (
    <Stack gap="3" aria-live="polite" maxH={issueId ? 'none' : '80'} overflowY="auto">
      {requests.length === 0 && (
        <Text color="fg.muted" fontSize="sm">
          {copy.adminIssueRequestsEmpty}
        </Text>
      )}
      {requests.map((request) => (
        <Stack
          key={request.id}
          gap="1"
          borderTopWidth="1px"
          pt="2"
          fontSize="sm"
          data-testid={`urgent-request-${request.id}`}
        >
          <HStack flexWrap="wrap" gap="2">
            <Badge
              colorPalette={
                request.status === 'failed'
                  ? 'red'
                  : request.status === 'finished'
                    ? 'green'
                    : 'orange'
              }
            >
              {URGENT_STATUS_LABEL[request.status]}
            </Badge>
            <Text>{request.kind === 'link' ? copy.adminIssueLink : copy.adminIssueKeyword}</Text>
            <Text color="fg.muted">{formatKst(request.createdAt)}</Text>
          </HStack>
          {request.reason && <Text>{URGENT_REASON_LABEL[request.reason]}</Text>}
          {request.results
            .filter((row) => !issueId || row.issueId === issueId)
            .map((row) => (
              <Stack key={row.issueId} gap="1" data-testid={`urgent-result-${row.issueId}`}>
                {!issueId && (
                  <Link asChild>
                    <NextLink href={issueDetailPath(row.issueId)}>{row.title}</NextLink>
                  </Link>
                )}
                {row.generatedMarketId && (
                  <Link asChild>
                    <NextLink href={marketReviewScreenPath(row.generatedMarketId)}>
                      {copy.adminGeneratedIssueLink}
                    </NextLink>
                  </Link>
                )}
                {row.reason && <Text color="fg.muted">{URGENT_REASON_LABEL[row.reason]}</Text>}
              </Stack>
            ))}
        </Stack>
      ))}
    </Stack>
  );
}

// Only the operator's receipt list exposes queued/running work. The issue
// history gets its first row when a worker commits the result and finishes.
function useUrgentReceipts(operatorId: string, offset: number, detail?: AdminIssueDetail) {
  const client = useQueryClient();
  const key = urgentIssuesKey(operatorId);
  const recent = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/admin/issues/urgent', { signal })).data,
    gcTime: 0,
    retry: false,
    refetchInterval: ({ state }) =>
      state.status === 'error' ? false : urgentPollDelay(state.data?.requests),
  });
  // Refresh the visible screen without replacing an open decision's evidence.
  const issueId = detail?.issue.id;
  const tracker = useRef(urgentCompletionTracker(detail));
  const submitting = () => tracker.current.submitting();
  useEffect(() => {
    if (recent.data && tracker.current.hasNewCompletion(recent.data.requests)) {
      const queryKey = issueId
        ? issueDetailKey(operatorId, issueId)
        : issueQueueKey(operatorId, offset);
      void client.invalidateQueries({ queryKey, exact: true });
    }
  }, [client, recent.data, offset, operatorId, issueId]);
  const denied =
    (isApiError(recent.error) && [401, 403].includes(recent.error.status)) ||
    isApiError(recent.error, 'ONBOARDING_REQUIRED');
  useEffect(() => {
    if (denied) void refreshOwnMe(client, operatorId);
  }, [client, denied, operatorId]);
  return { recent, denied, submitting };
}

export function IssueRequestHistory({
  operatorId,
  detail,
}: {
  operatorId: string;
  detail: AdminIssueDetail;
}) {
  useUrgentReceipts(operatorId, 0, detail);
  // Watch even when this is the first ever collection for this issue.
  if (!detail.requests.length) return null;
  return (
    <Stack gap="2">
      <Heading as="h4" size="md">
        {copy.adminIssueRequests}
      </Heading>
      <UrgentHistory requests={detail.requests} issueId={detail.issue.id} />
    </Stack>
  );
}

export function UrgentIssues({ operatorId, offset }: { operatorId: string; offset: number }) {
  const { recent, denied, submitting } = useUrgentReceipts(operatorId, offset);
  return (
    <Card.Root data-testid="urgent-issues">
      <Card.Body gap="3" minW="0">
        <Heading as="h4" size="md">
          {copy.adminIssueIntake}
        </Heading>
        {!denied && <UrgentInput key={operatorId} submitting={submitting} />}
        <HStack flexWrap="wrap" justify="space-between">
          <Heading as="h4" size="sm">
            {copy.adminIssueMyRequests}
          </Heading>
          <Button
            size="xs"
            variant="outline"
            onClick={() => void recent.refetch()}
            loading={recent.isFetching}
          >
            {copy.adminIssueRequestsReload}
          </Button>
        </HStack>
        {recent.isError ? (
          <Alert.Root role="alert" status="error">
            <Alert.Indicator />
            <Alert.Content>{issueFailure(recent.error)}</Alert.Content>
          </Alert.Root>
        ) : recent.isPending ? (
          <Skeleton height="6" />
        ) : (
          <UrgentHistory requests={recent.data.requests} />
        )}
      </Card.Body>
    </Card.Root>
  );
}

function UrgentInput({ submitting }: { submitting: () => void }) {
  const operatorId = useOperatorId();
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [kind, setKind] = useState<'link' | 'keyword'>('link');
  const [input, setInput] = useState('');
  const parsed = createUrgentIssueBodySchema.safeParse({
    expectedAccountId: operatorId,
    kind,
    input,
  });
  const invalid = kind === 'link' ? copy.adminIssueBadLink : copy.adminIssueBadKeyword;
  async function refreshReceipts() {
    if (!operatorId) return;
    const filters = { queryKey: urgentIssuesKey(operatorId), exact: true };
    // The first GET may still be on its way with a snapshot from before the
    // submission. A stale empty list would never start polling the new request.
    await client.cancelQueries(filters);
    await client.invalidateQueries(filters);
  }
  // Keep the submitted link/keyword out of URLs, query keys, mutation variables
  // and receipts. The worker receives only the request id.
  const send = useMutation({
    gcTime: 0,
    retry: false,
    mutationFn: async () => {
      if (!parsed.success) return;
      submitting();
      const body = parsed.data;
      const { data } = unwrap(await api.POST('/api/v1/admin/issues/urgent', { body }));
      return data;
    },
    onSuccess: async (request) => {
      if (!request || !operatorId) return;
      setInput('');
      if (request.status === 'failed') {
        toaster.create({
          type: 'error',
          title: request.reason
            ? URGENT_REASON_LABEL[request.reason]
            : copy.adminIssueRequestFailed,
        });
      } else {
        toaster.create({ type: 'success', title: copy.adminIssueCollectedRequest });
      }
      await refreshReceipts();
    },
    onError: async (error) => {
      toaster.create({
        type: 'error',
        title: isApiError(error, 'VALIDATION_ERROR') ? invalid : issueFailure(error),
      });
      if (!operatorId || sessionChanged(error)) return;
      if (isApiError(error) && (error.status === 403 || error.code === 'ONBOARDING_REQUIRED'))
        await refreshOwnMe(client, operatorId);
      // Re-read a possible receipt before the operator retries an ambiguous write.
      await refreshReceipts();
    },
  });

  return (
    <OperatorFieldset disabled={operatorId === undefined}>
      <Stack gap="2">
        <Text fontSize="sm">{copy.adminIssueIntakeHint}</Text>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminIssuePrivacy}
        </Text>
        <Stack direction={{ base: 'column', md: 'row' }} align="start" gap="2">
          <Field.Root w={{ base: 'full', md: '40' }} flexShrink={0}>
            <Field.Label>{copy.adminIssueInputType}</Field.Label>
            <NativeSelect.Root disabled={send.isPending}>
              <NativeSelect.Field
                value={kind}
                data-testid="urgent-kind"
                onChange={(e) => {
                  setKind(e.target.value === 'keyword' ? 'keyword' : 'link');
                  setInput('');
                }}
              >
                <option value="link">{copy.adminIssueLink}</option>
                <option value="keyword">{copy.adminIssueKeyword}</option>
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </Field.Root>
          <Field.Root required minW="0" invalid={input !== '' && !parsed.success}>
            <Field.Label>
              {kind === 'link' ? copy.adminIssueLink : copy.adminIssueKeyword}
            </Field.Label>
            <Input
              data-testid="urgent-input"
              autoComplete="off"
              spellCheck={false}
              type={kind === 'link' ? 'url' : 'text'}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={send.isPending}
            />
            <Field.ErrorText>{invalid}</Field.ErrorText>
          </Field.Root>
        </Stack>
        <Button
          alignSelf="start"
          size="sm"
          data-testid="urgent-send"
          loading={send.isPending}
          disabled={operatorId === undefined || !parsed.success || send.isPending}
          onClick={() => {
            if (parsed.success && !send.isPending) send.mutate();
          }}
        >
          {copy.adminIssueCollect}
        </Button>
      </Stack>
    </OperatorFieldset>
  );
}
