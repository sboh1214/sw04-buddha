'use client';
import {
  Alert,
  Button,
  Card,
  Field,
  Heading,
  HStack,
  Input,
  Link,
  Skeleton,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  useMutation,
  useQueryClient,
  type MutationOptions,
  type QueryClient,
} from '@tanstack/react-query';
import { classificationFillIdSchema, approvalReasonSchema, formatCoin } from '@buddha/shared';
import { useState } from 'react';
import NextLink from 'next/link';
import { copy } from '@/copy';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import {
  CLASSIFICATIONS_KEY,
  applyClassificationWrite,
  useClassifiableFill,
  useClassifications,
} from '@/hooks/use-fill-classifications';
import {
  api,
  unwrap,
  isApiError,
  type AdminClassifiableFill,
  type FillClassification,
} from '@/lib/api';
import { nicknameShown } from '@/lib/account-closure';
import { formatKst } from '@/lib/datetime';
import { toaster } from '@/components/ui/toaster';
import { readFailed } from '@/lib/query-client';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { ReviewDialogShell, ReasonField } from '../markets/[id]/market-review-dialogs';

interface Target {
  action: 'mark' | 'clear';
  fill: AdminClassifiableFill;
}
const ACTION = { mark: copy.classificationsMarkAction, clear: copy.classificationsClearAction };
function ReadFailure({ retry, busy }: { retry: () => void; busy: boolean }) {
  return (
    <Stack>
      <Alert.Root status="error">
        <Alert.Indicator />
        <Alert.Description>{copy.classificationsReadFailed}</Alert.Description>
      </Alert.Root>
      <Button type="button" variant="outline" loading={busy} disabled={busy} onClick={retry}>
        {copy.retry}
      </Button>
    </Stack>
  );
}
export function ClassifiableFillFacts({ fill }: { fill: AdminClassifiableFill }) {
  return (
    <Stack gap="2" data-testid="classification-fill-facts">
      <Link asChild>
        <NextLink href={`/admin/markets/${fill.marketId}`}>{fill.marketTitle}</NextLink>
      </Link>
      <Text overflowWrap="anywhere">
        {copy.classificationsFillId}: {fill.id}
      </Text>
      <Text>
        {fill.outcome} · {fill.priceCoin} Coin · {fill.qty} · {formatCoin(BigInt(fill.amountCoin))}
      </Text>
      <Text>{formatKst(fill.createdAt)}</Text>
      <Text fontWeight="medium">
        {fill.excluded ? copy.classificationsExcluded : copy.classificationsNormal}
      </Text>
    </Stack>
  );
}
function ClassificationFacts({ item }: { item: FillClassification }) {
  return (
    <Stack gap="2">
      <Text>
        {ACTION[item.action]} · {formatKst(item.performedAt)}
      </Text>
      <Text overflowWrap="anywhere">
        {copy.classificationsPerformer}: {nicknameShown(item.performedBy.nickname)}
      </Text>
      <Text whiteSpace="pre-wrap" overflowWrap="anywhere">
        {item.reason}
      </Text>
    </Stack>
  );
}
/** Exported so the actual callbacks run under MutationObserver tests. */
export function classificationWriteOptions(
  client: QueryClient,
  send: (operator: string) => Promise<AdminClassifiableFill>,
  close: () => void,
  sessionChanged: (error: unknown) => boolean,
  setRefusal: (message: string | null) => void,
): MutationOptions<AdminClassifiableFill, unknown, string> {
  return {
    mutationFn: send,
    onMutate: () => setRefusal(null),
    onSuccess: async (fresh, operator) => {
      if (client.getQueryData<{ id: string }>(['me'])?.id !== operator) return;
      if (!(await applyClassificationWrite(client, operator, fresh))) return;
      if (client.getQueryData<{ id: string }>(['me'])?.id !== operator) return;
      toaster.create({ type: 'success', title: copy.classificationsSaved });
      close();
      void client.invalidateQueries({ queryKey: [...CLASSIFICATIONS_KEY, operator] });
    },
    onError: (error, operator) => {
      if (client.getQueryData<{ id: string }>(['me'])?.id !== operator) return;
      if (sessionChanged(error)) {
        close();
        return;
      }
      if (isApiError(error, 'FORBIDDEN') || isApiError(error, 'UNAUTHENTICATED')) {
        close();
        return;
      }
      setRefusal(copy.classificationsFailure);
      void client.invalidateQueries({ queryKey: CLASSIFICATIONS_KEY });
    },
  };
}
export function ClassifyDialog({ target, onClose }: { target: Target; onClose: () => void }) {
  const operator = useOperatorId();
  const client = useQueryClient(),
    sessionChanged = useSessionChanged();
  // The fill as the screen showed it: the write names its revision, and a newer one refuses it.
  const [base] = useState(target.fill);
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<string | null>(null);
  const query = useClassifiableFill(operator, base.id);
  const stale = !query.data || query.data.classificationRevision !== base.classificationRevision;
  const ready =
    !!operator && !query.isError && !stale && approvalReasonSchema.safeParse(reason).success;
  const mutation = useMutation(
    classificationWriteOptions(
      client,
      async (by) =>
        unwrap(
          await api.POST('/api/v1/admin/fills/{fillId}/classifications', {
            params: { path: { fillId: base.id } },
            body: {
              expectedAccountId: by,
              action: target.action,
              baseRevision: base.classificationRevision,
              reason: reason.trim(),
            },
          }),
        ).data,
      onClose,
      sessionChanged,
      setRefusal,
    ),
  );
  return (
    <ReviewDialogShell
      testId="classification-dialog"
      title={ACTION[target.action]}
      body={copy.classificationsFixed}
      confirmLabel={copy.classificationsConfirm}
      pending={mutation.isPending}
      confirmDisabled={!ready || mutation.isPending}
      refusal={
        refusal ??
        (stale && query.isSuccess && !mutation.isPending ? copy.classificationsStale : null)
      }
      onClose={onClose}
      onConfirm={() => {
        if (ready && operator && !mutation.isPending) mutation.mutate(operator);
      }}
    >
      <ClassifiableFillFacts fill={base} />
      <Text>{copy.classificationsEffect}</Text>
      {query.isError && <ReadFailure retry={() => void query.refetch()} busy={query.isFetching} />}
      <ReasonField
        testId="classification-reason"
        label={copy.classificationsReason}
        hint={copy.classificationsPrivacy}
        value={reason}
        onChange={setReason}
        error={null}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}
export function FillClassificationScreen({ fillId }: { fillId?: string }) {
  const operator = useOperatorId(),
    [lookup, setLookup] = useState('');
  const valid = fillId === undefined || classificationFillIdSchema.safeParse(fillId).success;
  const fill = useClassifiableFill(operator, valid ? (fillId ?? '') : '');
  const list = useClassifications(valid ? operator : undefined, fillId);
  const [target, setTarget] = useHeldForOperator<Target>();
  const records = list.data?.pages.flatMap((p) => p.items) ?? [];
  const lookupValid = classificationFillIdSchema.safeParse(lookup.trim()).success;
  return (
    <Stack gap="6" data-testid="fill-classification-screen">
      <Heading as="h3" size="lg">
        {copy.classificationsTitle}
      </Heading>
      <Text>{copy.classificationsPolicy}</Text>
      <Text>{copy.classificationsEffect}</Text>
      <Text color="fg.muted">{copy.classificationsPrivacy}</Text>
      <Field.Root>
        <Field.Label>{copy.classificationsFillId}</Field.Label>
        <HStack align="stretch">
          <Input inputMode="numeric" value={lookup} onChange={(e) => setLookup(e.target.value)} />
          {lookupValid ? (
            <Button asChild>
              <NextLink href={`/admin/fills/${lookup.trim()}`}>{copy.classificationsFind}</NextLink>
            </Button>
          ) : (
            <Button disabled>{copy.classificationsFind}</Button>
          )}
        </HStack>
      </Field.Root>
      {!valid && <Text>{copy.classificationsNotFound}</Text>}
      {fillId && valid && (
        <Card.Root>
          <Card.Body>
            <Stack gap="3">
              {fill.isError && (
                <ReadFailure retry={() => void fill.refetch()} busy={fill.isFetching} />
              )}
              {fill.data ? (
                <>
                  <ClassifiableFillFacts fill={fill.data} />
                  <Button
                    alignSelf="start"
                    disabled={!operator || fill.isError}
                    onClick={() =>
                      setTarget({
                        action: fill.data.excluded ? 'clear' : 'mark',
                        fill: fill.data,
                      })
                    }
                  >
                    {fill.data.excluded ? copy.classificationsClear : copy.classificationsMark}
                  </Button>
                </>
              ) : (
                !fill.isError && <Skeleton height="20" />
              )}
            </Stack>
          </Card.Body>
        </Card.Root>
      )}
      <Stack gap="3" data-testid="classification-list">
        <Heading as="h4" size="md">
          {fillId ? copy.classificationsHistory : copy.classificationsRecent}
        </Heading>
        {readFailed(list) && (
          <ReadFailure retry={() => void list.refetch()} busy={list.isFetching} />
        )}
        {list.isPending && valid && <Skeleton height="20" />}
        {list.isSuccess && records.length === 0 && <Text>{copy.classificationsEmpty}</Text>}
        {records.map((item) => (
          <Card.Root key={item.revision} data-testid={`classification-${item.revision}`}>
            <Card.Body>
              <Stack gap="3">
                <ClassificationFacts item={item} />
                {!fillId && (
                  <Link asChild>
                    <NextLink href={`/admin/fills/${item.fillId}`}>
                      {copy.classificationsFillId} {item.fillId}
                    </NextLink>
                  </Link>
                )}
              </Stack>
            </Card.Body>
          </Card.Root>
        ))}
        {list.hasNextPage && (
          <>
            <LoadMoreFailed
              list={list}
              message={copy.classificationsReadFailed}
              data-testid="classifications-more-failed"
            />
            <Button loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              {copy.loadMore}
            </Button>
          </>
        )}
      </Stack>
      {target && <ClassifyDialog target={target} onClose={() => setTarget(null)} />}
    </Stack>
  );
}
