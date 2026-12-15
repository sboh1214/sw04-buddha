'use client';

import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Field,
  Heading,
  HStack,
  Link,
  Skeleton,
  Stack,
  Text,
  Textarea,
} from '@chakra-ui/react';
import {
  APPROVAL_REASON_MAX_LENGTH,
  ISSUE_EVIDENCE_LIMIT,
  ISSUE_PAGE_SIZE,
  promoteIssueBodySchema,
  type FeedReview,
  type IssueSummary,
} from '@buddha/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import NextLink from 'next/link';
import { useEffect, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { refreshOwnMe, useMe } from '@/hooks/use-me';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import {
  ISSUE_GRADE_LABEL,
  type IssueAction,
  type IssueRequest,
  actionIsCurrent,
  classificationLabel,
  evidenceHref,
  issueFailure,
  issueQueueKey,
  issueRequest,
  mayPromote,
  reviewableFeed,
} from '@/lib/admin-issues';
import { adminMarketPath } from '@/lib/admin-operations';
import { ApiError, api, isApiError, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { marketReviewScreenPath } from '@/lib/market-review';

/** Both writes acknowledge with 204. No issue or article content is sent back. */
export async function sendIssueRequest(request: IssueRequest) {
  const { error, response } =
    request.kind === 'promote'
      ? await api.POST('/api/v1/admin/issues/{id}/promote', {
          params: { path: { id: request.id } },
          body: request.body,
        })
      : await api.PUT('/api/v1/admin/issues/feeds/{sourceId}', {
          params: { path: { sourceId: request.sourceId } },
          body: request.body,
        });
  if (error || response.status !== 204) throw new ApiError(response.status, error?.error);
}

function LoadFailure({ error, reload }: { error: unknown; reload: () => void }) {
  return (
    <Alert.Root role="alert" status="error">
      <Alert.Indicator />
      <Alert.Content>{issueFailure(error)}</Alert.Content>
      <Button size="sm" variant="outline" onClick={reload}>
        {copy.retry}
      </Button>
    </Alert.Root>
  );
}

export function AdminIssues() {
  const operatorId = useOperatorId();
  const me = useMe();
  if (me.isError) return <LoadFailure error={me.error} reload={() => void me.refetch()} />;
  if (!operatorId)
    return me.isPending ? (
      <Skeleton height="24" />
    ) : (
      <Text role="alert">{copy.errUnauthenticated}</Text>
    );
  if (me.data?.profile.role !== 'admin') return <Text role="alert">{copy.adminOnly}</Text>;
  return <IssueQueue key={operatorId} operatorId={operatorId} />;
}

function IssueQueue({ operatorId }: { operatorId: string }) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [offset, setOffset] = useState(0);
  const queryKey = issueQueueKey(operatorId, offset);
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) =>
      unwrap(await api.GET('/api/v1/admin/issues', { params: { query: { offset } }, signal })).data,
    gcTime: 0,
    retry: false,
  });
  const [action, setAction] = useHeldForOperator<IssueAction>();
  const refresh = () => client.resetQueries({ queryKey, exact: true });
  const write = useMutation({
    mutationFn: sendIssueRequest,
    onSuccess: async (_, request) => {
      setAction(null);
      const title =
        request.kind === 'promote'
          ? copy.adminIssuePromotionSaved
          : request.body.approved
            ? copy.adminIssueFeedApproved
            : copy.adminIssueFeedRevoked;
      toaster.create({ type: 'success', title });
      await refresh();
    },
    onError: async (error) => {
      setAction(null);
      toaster.create({ type: 'error', title: issueFailure(error) });
      if (sessionChanged(error)) {
        client.removeQueries({ queryKey, exact: true });
        return;
      }
      // A concurrent edit, decision or access change makes the old rows unsafe to reuse.
      await refresh();
    },
  });
  const needsMe =
    isApiError(query.error, 'ONBOARDING_REQUIRED') || isApiError(query.error, 'FORBIDDEN');
  useEffect(() => {
    if (needsMe) void refreshOwnMe(client, operatorId);
  }, [client, operatorId, needsMe]);
  // Do not expose cached evidence or a previously opened confirmation after a failed read.
  if (query.isError) {
    if (action) setAction(null);
    return <LoadFailure error={query.error} reload={() => void query.refetch()} />;
  }
  if (query.isPending) return <Skeleton height="24" />;
  const { issues, feeds, hasMore } = query.data;
  const goTo = (next: number) => {
    setAction(null);
    setOffset(next);
    window.scrollTo({ top: 0 });
  };
  return (
    <Stack gap="5" overflowWrap="anywhere" data-testid="admin-issues">
      <Stack gap="2">
        <HStack justify="space-between" flexWrap="wrap">
          <Heading as="h3" size="lg">
            {copy.adminNavIssues}
          </Heading>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void query.refetch()}
            loading={query.isFetching}
            disabled={write.isPending}
          >
            {copy.adminIssueRefresh}
          </Button>
        </HStack>
        <Text color="fg.muted" fontSize="sm">
          {copy.adminIssuesHint}
        </Text>
        {(hasMore || offset > 0) && (
          <Text color="fg.muted" fontSize="sm">
            {copy.adminIssuesOrder.replace('{n}', String(ISSUE_PAGE_SIZE))}
          </Text>
        )}
      </Stack>
      {issues.length === 0 && <Text color="fg.muted">{copy.adminIssuesEmpty}</Text>}
      {issues.map((issue) => (
        <IssueCard key={issue.id} issue={issue} open={setAction} />
      ))}
      {(hasMore || offset > 0) && (
        <HStack as="nav" aria-label={copy.adminIssuesPages} justify="center" flexWrap="wrap">
          <Button
            size="sm"
            variant="outline"
            disabled={!offset || write.isPending}
            onClick={() => goTo(offset - ISSUE_PAGE_SIZE)}
            data-testid="issue-previous"
          >
            {copy.adminIssuesPrevious}
          </Button>
          <Text fontSize="sm" aria-current="page">
            {copy.adminIssuesPage.replace('{n}', String(offset / ISSUE_PAGE_SIZE + 1))}
          </Text>
          <Button
            size="sm"
            variant="outline"
            disabled={!hasMore || write.isPending}
            onClick={() => goTo(offset + ISSUE_PAGE_SIZE)}
            data-testid="issue-next"
          >
            {copy.adminIssuesNext}
          </Button>
        </HStack>
      )}
      <Stack gap="3" as="section" data-testid="admin-issue-feeds">
        <Heading as="h3" size="lg">
          {copy.adminIssueFeeds}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminIssueFeedsHint}
        </Text>
        {feeds.length === 0 && <Text color="fg.muted">{copy.adminIssueNoFeeds}</Text>}
        {feeds.map((feed) => (
          <FeedCard key={feed.id} feed={feed} open={setAction} />
        ))}
      </Stack>
      {action && (
        <IssueDecision
          key={
            action.kind === 'feed'
              ? `${action.feed.id}:${action.feed.updatedAt}:${action.feed.approvalId ?? 'new'}`
              : action.issue.id
          }
          action={action}
          current={actionIsCurrent(action, query.data)}
          pending={write.isPending}
          confirm={write.mutate}
          close={() => setAction(null)}
        />
      )}
    </Stack>
  );
}

type Open = (action: IssueAction) => void;

function EvidenceLimit({ issue }: { issue: IssueSummary }) {
  if (issue.reports <= issue.evidence.length) return null;
  return (
    <Text fontSize="sm" color="fg.muted">
      {copy.adminIssuePartialEvidence
        .replace('{total}', issue.reports.toLocaleString('ko-KR'))
        .replace('{shown}', issue.evidence.length.toLocaleString('ko-KR'))
        .replace('{limit}', String(ISSUE_EVIDENCE_LIMIT))}
    </Text>
  );
}

function IssueCard({ issue, open }: { issue: IssueSummary; open: Open }) {
  return (
    <Card.Root data-testid={`admin-issue-${issue.id}`}>
      <Card.Body gap="3" minW="0">
        <HStack flexWrap="wrap" gap="2">
          <Badge>{ISSUE_GRADE_LABEL[issue.grade]}</Badge>
          {issue.urgent && <Badge colorPalette="red">{copy.adminIssueUrgent}</Badge>}
          <Badge colorPalette={issue.eligible ? 'green' : 'orange'}>
            {issue.eligible ? copy.adminIssueEligible : copy.adminIssueNeedsReview}
          </Badge>
          {issue.promoted && <Badge>{copy.adminIssuePromoted}</Badge>}
        </HStack>
        <Heading as="h4" size="md">
          {issue.title}
        </Heading>
        <Text fontSize="sm" color="fg.muted">
          {copy.adminIssueIndependent.replace('{n}', issue.independent.toLocaleString('ko-KR'))} ·{' '}
          {copy.adminIssueReports.replace('{n}', issue.reports.toLocaleString('ko-KR'))} ·{' '}
          {copy.adminIssueLatest} {formatKst(issue.latestAt)}
        </Text>
        {(issue.marketId || issue.calendarEventId || issue.generatedMarketId) && (
          <HStack gap="3" flexWrap="wrap" fontSize="sm">
            {issue.generatedMarketId && (
              <Link asChild>
                <NextLink
                  href={marketReviewScreenPath(issue.generatedMarketId)}
                  data-testid={`issue-generated-${issue.id}`}
                >
                  {copy.adminGeneratedIssueLink}
                </NextLink>
              </Link>
            )}
            {issue.marketId && (
              <Link asChild>
                <NextLink href={adminMarketPath(issue.marketId)}>{copy.adminIssueMarket}</NextLink>
              </Link>
            )}
            {issue.calendarEventId && (
              <Link asChild>
                <NextLink href="/admin/calendar">{copy.adminIssueCalendar}</NextLink>
              </Link>
            )}
          </HStack>
        )}
        <EvidenceLimit issue={issue} />
        <details>
          <summary>{copy.adminIssueEvidence}</summary>
          <Stack as="ul" gap="3" mt="2" listStyleType="none" fontSize="sm">
            {issue.evidence.map((item) => {
              const href = evidenceHref(item.url);
              return (
                <Stack as="li" key={item.id} gap="1" data-testid={`issue-evidence-${item.id}`}>
                  {href ? (
                    <Link href={href} target="_blank" rel="noopener noreferrer">
                      {item.title}
                    </Link>
                  ) : (
                    <Text>{item.title}</Text>
                  )}
                  <Text>
                    {item.sourceName} · {classificationLabel(item.classification)}
                  </Text>
                  <Text color="fg.muted" fontSize="xs">
                    {copy.adminIssuePublished} {formatKst(item.publishedAt)} ·{' '}
                    {copy.adminIssueCollected} {formatKst(item.collectedAt)}
                  </Text>
                </Stack>
              );
            })}
          </Stack>
        </details>
        {mayPromote(issue) && (
          <Button
            alignSelf="start"
            size="sm"
            onClick={() => open({ kind: 'promote', issue })}
            data-testid={`issue-promote-${issue.id}`}
          >
            {copy.adminIssuePromote}
          </Button>
        )}
      </Card.Body>
    </Card.Root>
  );
}

function FeedCard({ feed, open }: { feed: FeedReview; open: Open }) {
  const approved = feed.approvalId !== null;
  const usable = reviewableFeed(feed);
  return (
    <Card.Root data-testid={`issue-feed-${feed.id}`}>
      <Card.Body gap="2" minW="0">
        <HStack flexWrap="wrap">
          <Heading as="h4" size="md">
            {feed.name}
          </Heading>
          <Badge colorPalette={approved ? 'green' : 'gray'}>
            {approved ? copy.adminIssueApproved : copy.adminIssueNotApproved}
          </Badge>
        </HStack>
        <Text fontSize="sm" color="fg.muted" wordBreak="break-all">
          {usable ? feed.feedUrl : copy.adminIssueUnsafeFeed}
        </Text>
        {(usable || approved) && (
          <Button
            size="sm"
            alignSelf="start"
            variant="outline"
            data-testid={`issue-feed-action-${feed.id}`}
            onClick={() => open({ kind: 'feed', feed })}
          >
            {approved ? copy.adminIssueRevoke : copy.adminIssueApprove}
          </Button>
        )}
      </Card.Body>
    </Card.Root>
  );
}

export function IssueDecision({
  action,
  current,
  pending,
  close,
  confirm,
}: {
  action: IssueAction;
  current: boolean;
  pending: boolean;
  close: () => void;
  confirm: (request: IssueRequest) => void;
}) {
  const operatorId = useOperatorId();
  const [reason, setReason] = useState('');
  const [vetted, setVetted] = useState(false);
  const approval = action.kind === 'feed' && action.feed.approvalId === null;
  const title =
    action.kind === 'promote'
      ? copy.adminIssuePromote
      : approval
        ? copy.adminIssueApprove
        : copy.adminIssueRevoke;
  const request = issueRequest(action, operatorId, reason, vetted);
  return (
    <ConfirmDialog
      testId="issue-decision"
      open
      onClose={close}
      title={title}
      confirmLabel={title}
      loading={pending}
      confirmDisabled={operatorId === undefined || !current || !request || pending}
      onConfirm={() => {
        if (current && request && !pending) confirm(request);
      }}
    >
      <Stack gap="3" overflowWrap="anywhere">
        {action.kind === 'promote' ? (
          <>
            <Text fontWeight="medium">{action.issue.title}</Text>
            <EvidenceLimit issue={action.issue} />
            <Text>{copy.adminIssuePromoteHint}</Text>
          </>
        ) : (
          <>
            <Text fontWeight="medium">{action.feed.name}</Text>
            <Text wordBreak="break-all">
              {reviewableFeed(action.feed) ? action.feed.feedUrl : copy.adminIssueUnsafeFeed}
            </Text>
            <Text>{approval ? copy.adminIssueApproveHint : copy.adminIssueRevokeHint}</Text>
            {approval && (
              <Checkbox.Root
                required
                checked={vetted}
                onCheckedChange={({ checked }) => setVetted(checked === true)}
                disabled={pending || !current}
                data-testid="issue-decision-vetted"
              >
                <Checkbox.HiddenInput name="vetted" autoComplete="off" />
                <Checkbox.Control />
                <Checkbox.Label>{copy.adminIssueVetted}</Checkbox.Label>
              </Checkbox.Root>
            )}
          </>
        )}
        <Field.Root
          required
          invalid={reason !== '' && !promoteIssueBodySchema.shape.reason.safeParse(reason).success}
        >
          <Field.Label>{copy.adminMarketReviewReason}</Field.Label>
          <Textarea
            maxLength={APPROVAL_REASON_MAX_LENGTH}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            disabled={pending || !current}
            data-testid="issue-decision-reason"
          />
          <Field.HelperText>{copy.adminIssueReasonHint}</Field.HelperText>
          <Field.ErrorText>{copy.adminIssueBadReason}</Field.ErrorText>
        </Field.Root>
        {!current && (
          <Text color="fg.error" role="alert">
            {copy.adminIssueConflict}
          </Text>
        )}
      </Stack>
    </ConfirmDialog>
  );
}
