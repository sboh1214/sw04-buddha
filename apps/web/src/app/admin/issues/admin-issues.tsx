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
  NativeSelect,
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
  uuidParamSchema,
  type AdminIssueDetail,
  type AdminIssueQueue,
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
  ISSUE_STAGE_LABEL,
  type IssueAction,
  type IssueRequest,
  actionIsCurrent,
  classificationLabel,
  evidenceHref,
  issueDetailKey,
  issueDetailPath,
  issueFailure,
  issueQueueKey,
  issueRequest,
  mayPromote,
  reviewableFeed,
} from '@/lib/admin-issues';
import {
  MARKET_PAUSE_ANCHOR,
  MARKET_JUDGEMENT_ANCHOR,
  adminMarketIssuePath,
  adminMarketPath,
} from '@/lib/admin-operations';
import { ApiError, api, isApiError, unwrap } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { marketReviewScreenPath } from '@/lib/market-review';
import {
  IssueRequestHistory,
  UrgentIssues,
  accessDenied,
  useUrgentReceipts,
} from './urgent-issues';

/** Decisions acknowledge with 204. No issue or article content is sent back. */
async function submitDecision(request: IssueRequest) {
  switch (request.kind) {
    case 'promote':
      return await api.POST('/api/v1/admin/issues/{id}/promote', {
        params: { path: { id: request.id } },
        body: request.body,
      });
    case 'feed':
      return await api.PUT('/api/v1/admin/issues/feeds/{sourceId}', {
        params: { path: { sourceId: request.sourceId } },
        body: request.body,
      });
    case 'dismiss':
      return await api.POST('/api/v1/admin/issues/{id}/dismiss', {
        params: { path: { id: request.id } },
        body: request.body,
      });
    case 'stage':
      return await api.PUT('/api/v1/admin/issues/{id}/stage', {
        params: { path: { id: request.id } },
        body: request.body,
      });
    case 'retry':
      return await api.POST('/api/v1/admin/issues/{id}/draft-retry', {
        params: { path: { id: request.id } },
        body: request.body,
      });
  }
}

export async function sendIssueRequest(request: IssueRequest) {
  const { error, response } = await submitDecision(request);
  if (error || response.status !== 204) throw new ApiError(response.status, error?.error);
}

function savedTitle(request: IssueRequest) {
  switch (request.kind) {
    case 'promote':
      return copy.adminIssuePromotionSaved;
    case 'feed':
      return request.body.approved ? copy.adminIssueFeedApproved : copy.adminIssueFeedRevoked;
    case 'dismiss':
      return copy.adminIssueDismissed;
    case 'stage':
      return copy.adminIssueStageSaved;
    case 'retry':
      return copy.adminIssueDraftRetrySaved;
  }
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

export function AdminIssues({ id }: { id?: string }) {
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
  if (id === undefined) return <IssueQueue key={operatorId} operatorId={operatorId} />;
  const issueId = uuidParamSchema.safeParse(id).data;
  return (
    <Stack gap="3" align="start">
      <Link asChild>
        <NextLink href="/admin/issues">{copy.adminIssueBack}</NextLink>
      </Link>
      {issueId ? (
        <IssueQueue key={`${operatorId}:${issueId}`} operatorId={operatorId} issueId={issueId} />
      ) : (
        <Text role="alert">{copy.adminIssueNotFound}</Text>
      )}
    </Stack>
  );
}

function IssueQueue({ operatorId, issueId }: { operatorId: string; issueId?: string }) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [offset, setOffset] = useState(0);
  const queryKey = issueId
    ? issueDetailKey(operatorId, issueId)
    : issueQueueKey(operatorId, offset);
  const query = useQuery<AdminIssueQueue | AdminIssueDetail>({
    queryKey,
    queryFn: async ({ signal }) =>
      issueId
        ? unwrap(
            await api.GET('/api/v1/admin/issues/{id}', {
              params: { path: { id: issueId } },
              signal,
            }),
          ).data
        : unwrap(await api.GET('/api/v1/admin/issues', { params: { query: { offset } }, signal }))
            .data,
    gcTime: 0,
    retry: false,
  });
  const [action, setAction] = useHeldForOperator<IssueAction>();
  const refresh = () => client.resetQueries({ queryKey, exact: true });
  const write = useMutation({
    mutationFn: sendIssueRequest,
    onSuccess: async (_, request) => {
      setAction(null);
      toaster.create({ type: 'success', title: savedTitle(request) });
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
  const recent = useUrgentReceipts(operatorId, query.isSuccess);
  const denied = accessDenied(recent.error);
  const needsMe = denied || accessDenied(query.error);
  useEffect(() => {
    if (needsMe) void refreshOwnMe(client, operatorId);
  }, [client, operatorId, needsMe]);
  // Do not expose cached evidence or a previously opened confirmation after a failed read.
  if (query.isError) {
    if (action) setAction(null);
    if (issueId && isApiError(query.error, 'NOT_FOUND'))
      return <Text role="alert">{copy.adminIssueNotFound}</Text>;
    return <LoadFailure error={query.error} reload={() => void query.refetch()} />;
  }
  if (query.isPending) return <Skeleton height="24" />;
  if (denied) {
    // An access refusal while polling protects the whole screen, including an
    // open decision. Retry both reads before reusing the evidence.
    if (action) setAction(null);
    return (
      <LoadFailure
        error={recent.error}
        reload={() => {
          void refresh();
          void recent.refetch();
        }}
      />
    );
  }
  const decision = action && (
    <IssueDecision
      key={
        action.kind === 'feed'
          ? `${action.feed.id}:${action.feed.updatedAt}:${action.feed.approvalId ?? 'new'}`
          : action.kind === 'dismiss'
            ? action.candidate.id
            : `${action.kind}:${action.issue.id}`
      }
      action={action}
      current={actionIsCurrent(action, query.data)}
      pending={write.isPending}
      confirm={write.mutate}
      close={() => setAction(null)}
    />
  );
  if ('issue' in query.data) {
    const { issue, candidates, failedDraft } = query.data;
    return (
      <Stack data-testid="admin-issue-detail" gap="4" w="full" overflowWrap="anywhere">
        {candidates.length > 0 && (
          <ExistingMarkets issue={issue} candidates={candidates} open={setAction} />
        )}
        <HStack flexWrap="wrap" justify="space-between">
          <Heading as="h3" size="lg">
            {copy.adminIssueDetail}
          </Heading>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void query.refetch()}
            loading={query.isFetching}
            disabled={write.isPending}
          >
            {copy.adminIssueReload}
          </Button>
        </HStack>
        {failedDraft && (
          <FailedDraft
            failed={failedDraft}
            pending={write.isPending}
            retry={() =>
              write.mutate({
                kind: 'retry',
                id: issue.id,
                body: { expectedAccountId: operatorId, runId: failedDraft.runId },
              })
            }
          />
        )}
        <IssueCard issue={issue} open={setAction} detail />
        <IssueRequestHistory recent={recent} operatorId={operatorId} detail={query.data} />
        {decision}
      </Stack>
    );
  }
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
      <UrgentIssues recent={recent} operatorId={operatorId} offset={offset} />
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
        <Heading as="h4" size="md">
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
      {decision}
    </Stack>
  );
}

type Open = (action: IssueAction) => void;

function ExistingMarkets({
  issue,
  candidates,
  open,
}: Pick<AdminIssueDetail, 'issue' | 'candidates'> & { open: Open }) {
  return (
    <Card.Root as="section" data-testid="issue-existing-markets" borderColor="orange.muted">
      <Card.Body gap="3" minW="0">
        <Heading as="h4" size="md">
          {copy.adminIssueExistingMarkets}
        </Heading>
        <Text fontSize="sm">{copy.adminIssueCandidateHint}</Text>
        {candidates.map((candidate) => (
          <Stack key={candidate.id} borderTopWidth="1px" pt="2">
            <Link asChild fontWeight="medium">
              <NextLink href={adminMarketPath(candidate.id)}>{candidate.title}</NextLink>
            </Link>
            <HStack flexWrap="wrap" gap="3" fontSize="sm">
              <Link asChild>
                <NextLink
                  href={adminMarketIssuePath(candidate.id, MARKET_PAUSE_ANCHOR)}
                  data-testid={`issue-pause-${candidate.id}`}
                >
                  {copy.adminIssuePause}
                </NextLink>
              </Link>
              <Link asChild>
                <NextLink
                  href={adminMarketIssuePath(candidate.id, MARKET_JUDGEMENT_ANCHOR)}
                  data-testid={`issue-judge-${candidate.id}`}
                >
                  {copy.adminIssueJudge}
                </NextLink>
              </Link>
              <Button
                size="sm"
                variant="outline"
                onClick={() => open({ kind: 'dismiss', issue, candidate })}
                data-testid={`issue-dismiss-${candidate.id}`}
              >
                {copy.adminIssueDismiss}
              </Button>
            </HStack>
          </Stack>
        ))}
      </Card.Body>
    </Card.Root>
  );
}

/** The last attempt failed and the issue has no draft. One more attempt waits for a collection. */
function FailedDraft({
  failed,
  pending,
  retry,
}: {
  failed: NonNullable<AdminIssueDetail['failedDraft']>;
  pending: boolean;
  retry: () => void;
}) {
  return (
    <Alert.Root status="warning" role="status" data-testid="issue-failed-draft">
      <Alert.Indicator />
      <Alert.Content gap="2">
        <Alert.Title>
          {copy.adminIssueDraftFailed} · {formatKst(failed.failedAt)}
        </Alert.Title>
        <Alert.Description>
          {failed.reason === 'provider_error'
            ? copy.adminAlertsProviderError
            : copy.adminAlertsInvalidResponse}
        </Alert.Description>
        {failed.retryRequestedAt ? (
          <Alert.Description>
            {copy.adminIssueDraftRetryWaiting.replace('{at}', formatKst(failed.retryRequestedAt))}
          </Alert.Description>
        ) : (
          <>
            <Alert.Description>{copy.adminIssueDraftRetryHint}</Alert.Description>
            <Button
              size="sm"
              alignSelf="start"
              loading={pending}
              data-testid="issue-draft-retry"
              onClick={retry}
            >
              {copy.adminIssueDraftRetry}
            </Button>
          </>
        )}
      </Alert.Content>
    </Alert.Root>
  );
}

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

function IssueCard({
  issue,
  open,
  detail = false,
}: {
  issue: IssueSummary;
  open: Open;
  detail?: boolean;
}) {
  const review = issue.stageReview;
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
        <HStack flexWrap="wrap" gap="2" data-testid={`issue-stage-${issue.id}`}>
          <Badge>{ISSUE_STAGE_LABEL[review.stage]}</Badge>
          {(review.confirmed || review.resultKnown) && (
            <Badge colorPalette={review.resultKnown ? 'orange' : 'gray'}>
              {review.resultKnown ? copy.adminIssueKnown : copy.adminIssueUnknownResult}
            </Badge>
          )}
          <Text color="fg.muted" fontSize="sm">
            {review.confirmed ? copy.adminIssueStageConfirmed : copy.adminIssueStageProposed}
          </Text>
        </HStack>
        {!detail && review.sameQuestionMarketIds.length > 0 && (
          <Text fontSize="sm">{copy.adminIssueSameQuestion}</Text>
        )}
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
        <details open={detail}>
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
        <HStack flexWrap="wrap" gap="3">
          {detail ? (
            <Button
              size="sm"
              variant="outline"
              data-testid="issue-stage-action"
              onClick={() => open({ kind: 'stage', issue })}
            >
              {copy.adminIssueStageAction}
            </Button>
          ) : (
            <Link asChild fontSize="sm">
              <NextLink href={issueDetailPath(issue.id)} data-testid={`issue-detail-${issue.id}`}>
                {copy.adminIssueDetail}
              </NextLink>
            </Link>
          )}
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
        </HStack>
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
          <Heading as="h5" size="sm">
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
  // A proposal can be incorrect. Require an explicit choice for both facts,
  // even when another administrator confirmed an earlier version.
  const [stage, setStage] = useState('');
  const [known, setKnown] = useState('');
  const approval = action.kind === 'feed' && action.feed.approvalId === null;
  const title =
    action.kind === 'stage'
      ? copy.adminIssueStageAction
      : action.kind === 'dismiss'
        ? copy.adminIssueDismiss
        : action.kind === 'promote'
          ? copy.adminIssuePromote
          : approval
            ? copy.adminIssueApprove
            : copy.adminIssueRevoke;
  const request = issueRequest(action, operatorId, reason, vetted, { stage, known });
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
        {action.kind !== 'feed' ? (
          <>
            <Text fontWeight="medium">{action.issue.title}</Text>
            <EvidenceLimit issue={action.issue} />
            {action.kind === 'promote' && <Text>{copy.adminIssuePromoteHint}</Text>}
            {action.kind === 'stage' && (
              <>
                <Text fontSize="sm">{copy.adminIssueStageHint}</Text>
                <Field.Root required>
                  <Field.Label>{copy.adminIssueStage}</Field.Label>
                  <NativeSelect.Root disabled={pending || !current}>
                    <NativeSelect.Field
                      value={stage}
                      onChange={(event) => setStage(event.target.value)}
                      data-testid="issue-decision-stage"
                    >
                      <option value="">{copy.adminIssueChoose}</option>
                      {Object.entries(ISSUE_STAGE_LABEL)
                        .filter(([value]) => value !== 'unclear')
                        .map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                </Field.Root>
                <Field.Root required>
                  <Field.Label>{copy.adminIssueResult}</Field.Label>
                  <NativeSelect.Root disabled={pending || !current}>
                    <NativeSelect.Field
                      value={known}
                      onChange={(event) => setKnown(event.target.value)}
                      data-testid="issue-decision-known"
                    >
                      <option value="">{copy.adminIssueChoose}</option>
                      <option value="yes">{copy.adminIssueKnown}</option>
                      <option value="no">{copy.adminIssueUnknownResult}</option>
                    </NativeSelect.Field>
                    <NativeSelect.Indicator />
                  </NativeSelect.Root>
                </Field.Root>
              </>
            )}
            {action.kind === 'dismiss' && (
              <>
                <Text>
                  {copy.adminIssueDismissTarget} · {action.candidate.title}
                </Text>
                <Text>{copy.adminIssueDismissHint}</Text>
              </>
            )}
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
