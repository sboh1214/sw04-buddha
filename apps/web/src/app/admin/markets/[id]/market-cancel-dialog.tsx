'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { adminMarketKey, useApplyMarket } from '@/hooks/use-admin-markets';
import { useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { type AdminMarket, api, unwrap } from '@/lib/api';
import { cancelChanged, cancelFailure } from '@/lib/market-cancel';
import { revertDraft } from '@/lib/market-review';
import { ReasonField, ReviewDialogShell } from './market-review-dialogs';

/** What the cancel sends, taken from the dialog when its confirm is pressed; `by` is the admin. */
interface CancelVariables {
  statusEventId: string | null;
  reason: string;
  by: string;
}

/**
 * 시장 취소 (#20, ADR-0117; ADR-0107 결정 5 '#20 운영자의 취소 경로'): one admin cancels the SCHEDULED
 * market at once, with the reason the public judging record shows (the field says so). Drawn in the
 * review's frame (`ReviewDialogShell`), the confirm off until the reason is whole (`revertDraft`:
 * 1..500 trimmed) and until the admin on screen is known (`useOperatorId`, ADR-0092), whom it names.
 * It names the SCHEDULED state it was opened on too, kept from its first draw: a market opened, or
 * sent back to a draft and approved again meanwhile, gets no cancel its admin meant for the old one
 * — the dialog says so and its confirm stays off (`cancelChanged`), and the server refuses it. A
 * refusal stays in the dialog, under the reason or above the buttons (`cancelFailure`); another
 * account's cookie closes it with a toast. Sent, it closes with a toast and the market as the write
 * committed it goes on screen (`useApplyMarket`).
 */
export function CancelMarketDialog({
  market,
  onClose,
}: {
  market: AdminMarket;
  onClose: (sent: boolean) => void;
}) {
  const operatorId = useOperatorId();
  const apply = useApplyMarket(market.id);
  const queryClient = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [opened] = useState(() => ({ statusEventId: market.statusEventId }));
  const [reasonText, setReasonText] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const draft = revertDraft(reasonText);
  const changed = cancelChanged(opened, market);
  const mutation = useMutation({
    mutationFn: async ({ statusEventId, reason, by }: CancelVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/cancel', {
          params: { path: { id: market.id } },
          body: { statusEventId, reason, expectedAccountId: by },
        }),
      ).data,
    onMutate: () => {
      setFieldError(null);
      setRefusal(null);
    },
    onSuccess: async (fresh) => {
      toaster.create({ type: 'success', title: copy.adminMarketCancelled });
      onClose(true);
      await apply(fresh);
    },
    onError: (error) => {
      sessionChanged(error);
      const failure = cancelFailure(error);
      if (failure.kind === 'toast') {
        toaster.create({ type: 'error', title: failure.message });
        onClose(false);
        return;
      }
      if (failure.kind === 'field') {
        setFieldError(failure.message);
        return;
      }
      setRefusal(failure.message);
      if (failure.refresh) {
        void queryClient.invalidateQueries({ queryKey: adminMarketKey(market.id) });
      }
    },
  });
  return (
    <ReviewDialogShell
      testId="market-cancel-dialog"
      title={copy.adminMarketCancelTitle}
      body={copy.adminMarketCancelBody}
      confirmLabel={copy.adminMarketCancel}
      pending={mutation.isPending}
      confirmDisabled={!draft.ready || operatorId === undefined || changed !== null}
      refusal={refusal ?? changed}
      onClose={() => onClose(false)}
      onConfirm={() => {
        if (operatorId === undefined || changed !== null) return;
        mutation.mutate({ ...opened, reason: draft.reason, by: operatorId });
      }}
    >
      <ReasonField
        testId="market-cancel-reason"
        label={copy.adminMarketCancelReason}
        hint={copy.adminMarketCancelReasonHint}
        value={reasonText}
        onChange={setReasonText}
        error={fieldError}
        disabled={mutation.isPending}
      />
    </ReviewDialogShell>
  );
}
