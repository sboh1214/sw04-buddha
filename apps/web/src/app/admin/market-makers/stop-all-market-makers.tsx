'use client';
import { useState } from 'react';
import NextLink from 'next/link';
import { Alert, Button, HStack, Link, Stack, Text } from '@chakra-ui/react';
import {
  MARKET_MAKER_HALT_AT_BP_SETTING,
  resumeAllMarketMakersBodySchema,
  stopAllMarketMakersBodySchema,
  type ResumeAllMarketMakersResult,
  type StopAllMarketMakersResult,
} from '@buddha/shared';
import { copy } from '@/copy';
import { toaster } from '@/components/ui/toaster';
import { useReleaseSettings } from '@/hooks/use-admin-release-settings';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { MakerControlOffline } from '@/hooks/use-market-maker-controls';
import {
  useResumeAllMarketMakers,
  useStopAllMarketMakers,
} from '@/hooks/use-stop-all-market-makers';
import { isApiError } from '@/lib/api';
import { controlFailure } from '@/lib/market-maker-controls';
import { releaseSettingStatusLabel, settingLabels } from '@/lib/release-settings';
import { ReasonField, ReviewDialogShell } from '../markets/[id]/market-review-dialogs';

/** What a dialog says of a refused stop or restart; `unknown` when its result is not known. */
function allMakersRefusal(error: unknown, unknown: string): string | null {
  if (!error) return null;
  if (error instanceof MakerControlOffline) return copy.makerControlOffline;
  if (isApiError(error, 'MARKET_MAKER_CONTROL_NOT_ALLOWED')) {
    const { reason } = (error.details ?? {}) as { reason?: unknown };
    if (reason === 'stale') return copy.errReleaseSettingStale;
    return controlFailure(error).message;
  }
  return isApiError(error, 'TRANSACTION_BUSY') ||
    isApiError(error, 'FORBIDDEN') ||
    isApiError(error, 'UNAUTHENTICATED')
    ? controlFailure(error).message
    : unknown;
}

function StopAllDialog({
  operator,
  close,
  onAccessDenied,
}: {
  operator: string;
  close: (result: StopAllMarketMakersResult | null) => void;
  onAccessDenied: (() => void) | undefined;
}) {
  const [reason, setReason] = useState('');
  const draft = stopAllMarketMakersBodySchema.safeParse({ expectedAccountId: operator, reason });
  const mutation = useStopAllMarketMakers(
    close,
    () => {
      close(null);
      toaster.create({ type: 'error', title: copy.sessionChanged });
    },
    onAccessDenied,
  );
  return (
    <ReviewDialogShell
      testId="maker-stop-all-dialog"
      title={copy.makerStopAllConfirm}
      body={copy.makerStopAllEffect}
      confirmLabel={copy.makerStopAll}
      pending={mutation.isPending}
      confirmDisabled={!draft.success || mutation.isPending}
      refusal={allMakersRefusal(mutation.error, copy.makerStopAllFailed)}
      onClose={() => close(null)}
      onConfirm={() => {
        if (draft.success && !mutation.isPending) mutation.mutate(draft.data);
      }}
    >
      <Text>{copy.makerStopAllPolicy}</Text>
      <ReasonField
        testId="maker-stop-all-reason"
        label={copy.makerStopAllReason}
        hint={copy.makerActionReasonHint}
        value={reason}
        onChange={setReason}
        error={null}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}

/** `expectedUpdatedAt`: the stop the admin saw when the dialog opened, and no later one. */
function ResumeAllDialog({
  operator,
  expectedUpdatedAt,
  close,
  onAccessDenied,
}: {
  operator: string;
  expectedUpdatedAt: string | null;
  close: (result: ResumeAllMarketMakersResult | null) => void;
  onAccessDenied: (() => void) | undefined;
}) {
  const [reason, setReason] = useState('');
  const draft = resumeAllMarketMakersBodySchema.safeParse({
    expectedAccountId: operator,
    reason,
    expectedUpdatedAt,
  });
  const mutation = useResumeAllMarketMakers(
    close,
    () => {
      close(null);
      toaster.create({ type: 'error', title: copy.sessionChanged });
    },
    onAccessDenied,
  );
  return (
    <ReviewDialogShell
      testId="maker-resume-all-dialog"
      title={copy.makerResumeAllConfirm}
      body={copy.makerResumeAllEffect}
      confirmLabel={copy.makerResumeAll}
      pending={mutation.isPending}
      confirmDisabled={!draft.success || mutation.isPending}
      refusal={allMakersRefusal(mutation.error, copy.makerResumeAllFailed)}
      onClose={() => close(null)}
      onConfirm={() => {
        if (draft.success && !mutation.isPending) mutation.mutate(draft.data);
      }}
    >
      <Text>{copy.makerResumeAllPolicy}</Text>
      <ReasonField
        testId="maker-resume-all-reason"
        label={copy.makerResumeAllReason}
        hint={copy.makerActionReasonHint}
        value={reason}
        onChange={setReason}
        error={null}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}

/** The ratio in force again; the settings that still keep every bot stopped are named. */
export function ResumeAllReceipt({ result }: { result: ResumeAllMarketMakersResult }) {
  const { status, keys } = result.settings;
  return (
    <Alert.Root
      data-testid="maker-resume-all-result"
      status={status === 'ready' ? 'success' : 'warning'}
      role="status"
    >
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{copy.makerResumeAllDone}</Alert.Title>
        <Alert.Description>
          {copy.makerResumeAllValue
            .replace('{value}', result.haltAtBp.toLocaleString('ko-KR'))
            .replace('{status}', releaseSettingStatusLabel(result.status))}
        </Alert.Description>
        {status !== 'ready' && (
          <Text>{copy.makerResumeAllUndecided.replace('{settings}', settingLabels(keys))}</Text>
        )}
        <Link asChild>
          <NextLink href="/admin/settings">{copy.adminReleaseSettings}</NextLink>
        </Link>
      </Alert.Content>
    </Alert.Root>
  );
}

export function StopAllReceipt({ result }: { result: StopAllMarketMakersResult }) {
  const held = result.heldMarkets > 0;
  return (
    <Alert.Root
      data-testid="maker-stop-all-result"
      status={held ? 'warning' : 'success'}
      role="status"
    >
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{copy.makerStopAllDone}</Alert.Title>
        <Alert.Description>
          {copy.makerStopAllCounts
            .replace('{stopped}', result.stoppedMarkets.toLocaleString('ko-KR'))
            .replace('{cancelled}', result.cancelledOrders.toLocaleString('ko-KR'))
            .replace('{held}', result.heldMarkets.toLocaleString('ko-KR'))}
        </Alert.Description>
        {held && <Text>{copy.makerStopAllHeld}</Text>}
        <HStack>
          {held && (
            <Link asChild>
              <NextLink href="/admin/audit-failures">{copy.adminAuditFailures}</NextLink>
            </Link>
          )}
          <Link asChild>
            <NextLink href="/admin/settings">{copy.adminReleaseSettings}</NextLink>
          </Link>
        </HStack>
      </Alert.Content>
    </Alert.Root>
  );
}

type Held =
  | { stage: 'stop' }
  | { stage: 'resume'; expectedUpdatedAt: string | null }
  | { stage: 'stopped'; result: StopAllMarketMakersResult }
  | { stage: 'resumed'; result: ResumeAllMarketMakersResult };

/** `전체 봇 끄기`, and beside it `전체 봇 다시 켜기` while the halt ratio is 미정, which stops every bot. */
export function StopAllMarketMakers({
  onAccessDenied,
  onOpen,
}: {
  onAccessDenied?: () => void;
  onOpen?: () => void;
}) {
  const operator = useOperatorId();
  const settings = useReleaseSettings(operator !== undefined);
  const halt = settings.data?.find(({ key }) => key === MARKET_MAKER_HALT_AT_BP_SETTING.key);
  const [state, hold] = useHeldForOperator<Held>();
  const open = (next: Held) => {
    onOpen?.();
    hold(next);
  };
  return (
    <Stack>
      <HStack flexWrap="wrap">
        <Button
          type="button"
          colorPalette="red"
          variant="outline"
          data-testid="maker-stop-all-open"
          disabled={!operator}
          onClick={() => open({ stage: 'stop' })}
        >
          {copy.makerStopAll}
        </Button>
        {halt?.status === 'undecided' && (
          <Button
            type="button"
            variant="outline"
            data-testid="maker-resume-all-open"
            disabled={!operator}
            onClick={() => open({ stage: 'resume', expectedUpdatedAt: halt.updatedAt })}
          >
            {copy.makerResumeAll}
          </Button>
        )}
      </HStack>
      {halt?.status === 'undecided' && (
        <Text fontSize="sm" data-testid="maker-all-stopped">
          {copy.makerAllStopped}
        </Text>
      )}
      {state?.stage === 'stop' && operator && (
        <StopAllDialog
          operator={operator}
          close={(result) => hold(result && { stage: 'stopped', result })}
          onAccessDenied={onAccessDenied}
        />
      )}
      {state?.stage === 'resume' && operator && (
        <ResumeAllDialog
          operator={operator}
          expectedUpdatedAt={state.expectedUpdatedAt}
          close={(result) => hold(result && { stage: 'resumed', result })}
          onAccessDenied={onAccessDenied}
        />
      )}
      {state?.stage === 'stopped' && <StopAllReceipt result={state.result} />}
      {state?.stage === 'resumed' && <ResumeAllReceipt result={state.result} />}
    </Stack>
  );
}
