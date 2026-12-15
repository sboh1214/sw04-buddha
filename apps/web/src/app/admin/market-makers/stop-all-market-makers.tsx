'use client';
import { useState } from 'react';
import NextLink from 'next/link';
import { Alert, Button, HStack, Link, Stack, Text } from '@chakra-ui/react';
import { stopAllMarketMakersBodySchema, type StopAllMarketMakersResult } from '@buddha/shared';
import { copy } from '@/copy';
import { toaster } from '@/components/ui/toaster';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { MakerControlOffline } from '@/hooks/use-market-maker-controls';
import { useStopAllMarketMakers } from '@/hooks/use-stop-all-market-makers';
import { isApiError } from '@/lib/api';
import { controlFailure } from '@/lib/market-maker-controls';
import { isAccessRefusal } from '@/lib/query-client';
import { ReasonField, ReviewDialogShell } from '../markets/[id]/market-review-dialogs';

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
  const mutation = useStopAllMarketMakers(close, () => {
    close(null);
    toaster.create({ type: 'error', title: copy.sessionChanged });
  });
  const error = mutation.error;
  const refusal = !error
    ? null
    : error instanceof MakerControlOffline
      ? copy.makerControlOffline
      : isApiError(error, 'TRANSACTION_BUSY') ||
          isApiError(error, 'FORBIDDEN') ||
          isApiError(error, 'UNAUTHENTICATED') ||
          isApiError(error, 'MARKET_MAKER_CONTROL_NOT_ALLOWED')
        ? controlFailure(error).message
        : copy.makerStopAllFailed;
  return (
    <ReviewDialogShell
      testId="maker-stop-all-dialog"
      title={copy.makerStopAllConfirm}
      body={copy.makerStopAllEffect}
      confirmLabel={copy.makerStopAll}
      pending={mutation.isPending}
      confirmDisabled={!draft.success || mutation.isPending}
      refusal={refusal}
      onClose={() => close(null)}
      onConfirm={() => {
        if (draft.success && !mutation.isPending)
          mutation.mutate(draft.data, {
            onError: (error) => {
              if (isAccessRefusal(error)) onAccessDenied?.();
            },
          });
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

export function StopAllMarketMakers({
  onAccessDenied,
  onOpen,
}: {
  onAccessDenied?: () => void;
  onOpen?: () => void;
}) {
  const operator = useOperatorId();
  const [state, hold] = useHeldForOperator<'confirm' | StopAllMarketMakersResult>();
  return (
    <Stack>
      <Button
        type="button"
        colorPalette="red"
        variant="outline"
        alignSelf="start"
        data-testid="maker-stop-all-open"
        disabled={!operator}
        onClick={() => {
          onOpen?.();
          hold('confirm');
        }}
      >
        {copy.makerStopAll}
      </Button>
      {state === 'confirm' && operator && (
        <StopAllDialog operator={operator} close={hold} onAccessDenied={onAccessDenied} />
      )}
      {state && state !== 'confirm' && <StopAllReceipt result={state} />}
    </Stack>
  );
}
