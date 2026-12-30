'use client';

import {
  Alert,
  Badge,
  Button,
  Heading,
  HStack,
  Link as ChakraLink,
  NativeSelect,
  Skeleton,
  Stack,
  Switch,
  Text,
} from '@chakra-ui/react';
import NextLink from 'next/link';
import { useState } from 'react';
import { type ReconciliationTarget } from '@buddha/shared';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { copy } from '@/copy';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useReconciliationHolds, useReconciliationResults } from '@/hooks/use-reconciliation';
import { type ReconciliationHoldDetail, type ReconciliationResult } from '@/lib/api';
import { nicknameShown } from '@/lib/account-closure';
import { formatKst } from '@/lib/datetime';
import {
  RECONCILIATION_SCOPE_LABEL,
  RECONCILIATION_SOURCE_LABEL,
  reconciliationFindingLabel,
  reconciliationHoldTarget,
  reconciliationRecoveryState,
} from '@/lib/reconciliation';
import { ReconciliationRecoveryDialog, RunReconciliationDialog } from './reconciliation-dialogs';
import { CorrectionDialog } from './reconciliation-correction-dialogs';

type DialogState =
  | { kind: 'run'; target: ReconciliationTarget | null }
  | { kind: 'correction'; resultId: string }
  | { kind: 'recovery'; opened: ReconciliationHoldDetail };

function ReadError({ stale = false }: { stale?: boolean }) {
  if (stale)
    return (
      <Alert.Root status="warning" role="status">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Description>{copy.adminMarketRefreshFailed}</Alert.Description>
        </Alert.Content>
      </Alert.Root>
    );
  return (
    <Alert.Root status="error" role="alert">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Description>{copy.errUnknown}</Alert.Description>
      </Alert.Content>
    </Alert.Root>
  );
}

export function ReconciliationResultCard({
  result,
  onCorrection,
}: {
  result: ReconciliationResult;
  onCorrection?: (resultId: string) => void;
}) {
  const operatorId = useOperatorId();
  return (
    <Stack
      gap="2"
      borderWidth="1px"
      borderRadius="l2"
      p="3"
      data-testid={`reconciliation-result-${result.id}`}
    >
      <HStack justify="space-between" flexWrap="wrap" gap="2">
        <HStack flexWrap="wrap">
          <Badge colorPalette={result.passed ? 'green' : 'orange'}>
            {result.passed ? copy.reconciliationPassed : copy.reconciliationFailed}
          </Badge>
          <Text fontWeight="semibold">{RECONCILIATION_SCOPE_LABEL[result.scope]}</Text>
        </HStack>
        <Text color="fg.muted" fontSize="sm">
          {formatKst(result.checkedAt)}
        </Text>
      </HStack>
      {/* Coin 총량 names its one target in the heading. */}
      {result.scope !== 'supply' && (
        <Text fontSize="sm" wordBreak="break-all" data-testid="reconciliation-result-target">
          {copy.reconciliationTarget}{' '}
          {result.marketId === null ? (
            result.targetKey
          ) : (
            <ChakraLink asChild>
              <NextLink href={`/admin/markets/${result.marketId}`}>{result.marketId}</NextLink>
            </ChakraLink>
          )}
        </Text>
      )}
      <Text fontSize="sm" color="fg.muted">
        {RECONCILIATION_SOURCE_LABEL[result.source]}
      </Text>
      {result.findings.map((finding, index) => (
        <Stack key={`${finding.code}-${index}`} gap="1" borderLeftWidth="2px" pl="3">
          <Text fontWeight="medium">{reconciliationFindingLabel(finding)}</Text>
          <Text fontSize="sm" wordBreak="break-word">
            {copy.reconciliationExpected} {finding.expected} · {copy.reconciliationActual}{' '}
            {finding.actual}
          </Text>
          {finding.detail && (
            <Text fontSize="sm" color="fg.muted" wordBreak="break-word">
              {finding.detail}
            </Text>
          )}
        </Stack>
      ))}
      {!result.passed && onCorrection && (
        <Button
          alignSelf="start"
          size="sm"
          variant="outline"
          disabled={operatorId === undefined}
          onClick={() => onCorrection(result.id)}
          data-testid={`correction-preview-${result.id}`}
        >
          {copy.reconciliationCorrectionPreview}
        </Button>
      )}
    </Stack>
  );
}

/** The results loaded so far, or what an empty list means under the filter. */
export function ReconciliationResultRows({
  rows,
  failedOnly,
  onCorrection,
}: {
  rows: ReconciliationResult[];
  failedOnly: boolean;
  onCorrection: (resultId: string) => void;
}) {
  if (rows.length === 0)
    return (
      <Text color="fg.muted" data-testid="reconciliation-results-empty">
        {failedOnly ? copy.reconciliationNoFailures : copy.reconciliationNoResults}
      </Text>
    );
  return rows.map((result) => (
    <ReconciliationResultCard key={result.id} result={result} onCorrection={onCorrection} />
  ));
}

function HoldCard({
  detail,
  onRun,
  onRecover,
}: {
  detail: ReconciliationHoldDetail;
  onRun: (target: ReconciliationTarget) => void;
  onRecover: () => void;
}) {
  const operatorId = useOperatorId();
  const state = reconciliationRecoveryState(detail, operatorId);
  const target = reconciliationHoldTarget(detail);
  return (
    <Stack
      gap="4"
      borderWidth="1px"
      borderRadius="l2"
      p="4"
      data-testid={`reconciliation-hold-${detail.hold.id}`}
    >
      <HStack justify="space-between" flexWrap="wrap" gap="2">
        <Badge colorPalette={state.active ? 'orange' : 'green'}>
          {state.active ? copy.reconciliationHeld : copy.reconciliationRecovered}
        </Badge>
        <Text fontSize="sm" color="fg.muted">
          {copy.reconciliationStartedAt} {formatKst(detail.hold.startedAt)}
        </Text>
      </HStack>
      {detail.market ? (
        <ChakraLink asChild fontWeight="semibold" wordBreak="break-word">
          <NextLink href={`/admin/markets/${detail.market.id}`}>{detail.market.title}</NextLink>
        </ChakraLink>
      ) : detail.user ? (
        <ChakraLink asChild fontWeight="semibold">
          <NextLink href={`/admin/moderation/users/${encodeURIComponent(detail.user.id)}`}>
            {nicknameShown(detail.user.nickname)}
          </NextLink>
        </ChakraLink>
      ) : (
        <Text wordBreak="break-all">{detail.hold.targetKey}</Text>
      )}
      {state.active && (
        <Text fontSize="sm" color="fg.muted">
          {detail.hold.scope === 'market'
            ? copy.reconciliationMarketHoldHint
            : copy.reconciliationAccountHoldHint}
        </Text>
      )}
      {detail.hold.recoveredAt && (
        <Stack gap="1" fontSize="sm" data-testid={`reconciliation-recovery-${detail.hold.id}`}>
          <Text>
            {copy.reconciliationRecoveredAt} {formatKst(detail.hold.recoveredAt)}
          </Text>
          {detail.recovery && (
            <>
              <Text>
                {copy.reconciliationRecoveredBy}{' '}
                {nicknameShown(detail.recovery.recoveredBy.nickname)}
              </Text>
              <Text whiteSpace="pre-wrap" wordBreak="break-word">
                {detail.recovery.reason}
              </Text>
            </>
          )}
        </Stack>
      )}
      {detail.latestResult ? (
        <ReconciliationResultCard result={detail.latestResult} />
      ) : (
        <Text color="fg.muted">{copy.reconciliationNotChecked}</Text>
      )}
      {state.active && (
        <Stack gap="3">
          {state.paused ? (
            <Text fontSize="sm">{copy.reconciliationPausePath}</Text>
          ) : !state.passed ? (
            <Text fontSize="sm" color="fg.muted">
              {copy.reconciliationRecoverNeedsPass}
            </Text>
          ) : null}
          <HStack flexWrap="wrap" gap="2">
            <Button
              size="sm"
              variant="outline"
              disabled={operatorId === undefined || target === null}
              onClick={() => {
                if (target) onRun(target);
              }}
              data-testid={`reconciliation-rerun-${detail.hold.id}`}
            >
              {copy.reconciliationRerun}
            </Button>
            {state.paused && detail.market ? (
              <Button asChild size="sm" variant="outline">
                <NextLink href={`/admin/markets/${detail.market.id}`}>
                  {copy.reconciliationOpenMarket}
                </NextLink>
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={!state.canRecover}
                onClick={onRecover}
                data-testid={`reconciliation-recover-${detail.hold.id}`}
              >
                {copy.reconciliationRecover}
              </Button>
            )}
          </HStack>
        </Stack>
      )}
    </Stack>
  );
}

export function AdminReconciliation() {
  const [all, setAll] = useState(false);
  const [failedOnly, setFailedOnly] = useState(false);
  const holds = useReconciliationHolds(all);
  const results = useReconciliationResults(failedOnly);
  const operatorId = useOperatorId();
  const [dialog, setDialog] = useHeldForOperator<DialogState>();
  const rows = holds.data?.pages.flatMap((page) => page.items) ?? [];
  const resultRows = results.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Stack gap="8" data-testid="admin-reconciliation">
      <Stack gap="3">
        <Heading as="h4" size="md">
          {copy.reconciliationTitle}
        </Heading>
        <Text color="fg.muted">{copy.reconciliationIntro}</Text>
        <HStack flexWrap="wrap">
          <Button
            size="sm"
            disabled={operatorId === undefined}
            onClick={() => setDialog({ kind: 'run', target: null })}
            data-testid="reconciliation-run"
          >
            {copy.reconciliationRun}
          </Button>
          <Button
            size="sm"
            variant="outline"
            loading={holds.isRefetching || results.isRefetching}
            onClick={() => {
              void holds.refetch();
              void results.refetch();
            }}
          >
            {copy.refresh}
          </Button>
        </HStack>
      </Stack>
      <Stack gap="4">
        <Heading as="h5" size="sm">
          {copy.reconciliationHolds}
        </Heading>
        <NativeSelect.Root maxW="sm">
          <NativeSelect.Field
            aria-label={copy.reconciliationHolds}
            value={all ? 'all' : 'active'}
            onChange={(event) => setAll(event.target.value === 'all')}
            data-testid="reconciliation-hold-filter"
          >
            <option value="active">{copy.reconciliationActiveOnly}</option>
            <option value="all">{copy.reconciliationAllHolds}</option>
          </NativeSelect.Field>
          <NativeSelect.Indicator />
        </NativeSelect.Root>
        {holds.isPending ? (
          <Skeleton height="24" />
        ) : holds.isLoadingError ? (
          <ReadError />
        ) : (
          <>
            {holds.isRefetchError && <ReadError stale />}
            {rows.length === 0 && <Text color="fg.muted">{copy.reconciliationNoHolds}</Text>}
            {rows.map((detail) => (
              <HoldCard
                key={detail.hold.id}
                detail={detail}
                onRun={(target) => setDialog({ kind: 'run', target })}
                onRecover={() => setDialog({ kind: 'recovery', opened: detail })}
              />
            ))}
            {holds.hasNextPage && (
              <>
                <LoadMoreFailed
                  list={holds}
                  message={copy.errUnknown}
                  data-testid="reconciliation-holds-more-failed"
                />
                <Button
                  alignSelf="center"
                  size="sm"
                  variant="ghost"
                  loading={holds.isFetchingNextPage}
                  onClick={() => void holds.fetchNextPage()}
                  data-testid="reconciliation-holds-more"
                >
                  {copy.loadMore}
                </Button>
              </>
            )}
          </>
        )}
      </Stack>
      <Stack gap="4">
        <Heading as="h5" size="sm">
          {copy.reconciliationResults}
        </Heading>
        <Switch.Root
          alignSelf="start"
          checked={failedOnly}
          onCheckedChange={(details) => setFailedOnly(details.checked)}
          colorPalette="brand"
          data-testid="reconciliation-results-failed-only"
        >
          <Switch.HiddenInput />
          <Switch.Control />
          <Switch.Label>{copy.reconciliationFailedOnly}</Switch.Label>
        </Switch.Root>
        {results.isPending ? (
          <Skeleton height="24" />
        ) : results.isLoadingError ? (
          <ReadError />
        ) : (
          <>
            {results.isRefetchError && <ReadError stale />}
            <ReconciliationResultRows
              rows={resultRows}
              failedOnly={failedOnly}
              onCorrection={(resultId) => setDialog({ kind: 'correction', resultId })}
            />
            {results.hasNextPage && (
              <>
                <LoadMoreFailed
                  list={results}
                  message={copy.errUnknown}
                  data-testid="reconciliation-results-more-failed"
                />
                <Button
                  alignSelf="center"
                  size="sm"
                  variant="ghost"
                  loading={results.isFetchingNextPage}
                  onClick={() => void results.fetchNextPage()}
                  data-testid="reconciliation-results-more"
                >
                  {copy.loadMore}
                </Button>
              </>
            )}
          </>
        )}
      </Stack>
      {dialog?.kind === 'run' && (
        <RunReconciliationDialog target={dialog.target} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'correction' && (
        <CorrectionDialog
          target={{ action: 'preview', resultId: dialog.resultId }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'recovery' && (
        <ReconciliationRecoveryDialog
          opened={dialog.opened}
          current={rows.find((row) => row.hold.id === dialog.opened.hold.id)}
          onClose={() => setDialog(null)}
        />
      )}
    </Stack>
  );
}
