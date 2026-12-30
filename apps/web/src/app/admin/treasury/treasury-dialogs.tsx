'use client';

import { Button, Checkbox, DataList, Field, Input, Stack } from '@chakra-ui/react';
import { COIN_AMOUNT_INPUT_MAX_LENGTH, formatCoin } from '@buddha/shared';
import {
  type MutationOptions,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { useSessionChanged } from '@/hooks/use-session-changed';
import {
  ADMIN_TREASURY_KEY,
  applyTreasuryWrite,
  issueTreasury,
  useTreasury,
} from '@/hooks/use-treasury';
import { type AdminTreasury, type TreasuryIssueWrite } from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { IdempotencyKeys } from '@/lib/idempotency';
import {
  TREASURY_ISSUE_INTENT,
  treasuryAvailableAfter,
  treasuryFailure,
  treasuryIssueDraft,
  treasuryOutcomeUnknown,
} from '@/lib/treasury';
import { ReasonField, ReviewDialogShell } from '../markets/[id]/market-review-dialogs';

export function treasuryWriteOptions(
  client: QueryClient,
  send: (by: string) => Promise<TreasuryIssueWrite>,
  onClose: () => void,
  sessionChanged: (error: unknown) => boolean,
  setRefusal: (message: string | null) => void,
  onUnknown: () => void,
): MutationOptions<TreasuryIssueWrite, unknown, string> {
  return {
    mutationFn: send,
    onMutate: () => setRefusal(null),
    onSuccess: async (fresh, by) => {
      if (client.getQueryData<{ id: string }>(['me'])?.id !== by) return;
      if (!(await applyTreasuryWrite(client, by, fresh))) return;
      if (client.getQueryData<{ id: string }>(['me'])?.id !== by) return;
      // The recorded issuance's own amount and time: a repeated send answers the first one.
      toaster.create({
        type: 'success',
        title: copy.treasuryIssueSaved,
        description: `${formatCoin(BigInt(fresh.issuance.amountCoin))} · ${formatKst(fresh.issuance.issuedAt)}`,
      });
      onClose();
      void client.invalidateQueries({ queryKey: ADMIN_TREASURY_KEY });
    },
    onError: (error, by) => {
      if (client.getQueryData<{ id: string }>(['me'])?.id !== by) return;
      sessionChanged(error);
      const failure = treasuryFailure(error);
      const unknown = treasuryOutcomeUnknown(error);
      if (unknown) onUnknown();
      if (failure.close) {
        toaster.create({ type: 'error', title: failure.message });
        onClose();
      } else setRefusal(unknown ? copy.treasuryIssueUnknown : failure.message);
      void client.invalidateQueries({ queryKey: ADMIN_TREASURY_KEY });
    },
  };
}

/**
 * What the confirm step shows: the amount, what the treasury then has available, and the reason.
 * While an earlier send is `unsettled` its Coin may be in the balance already and this send may
 * only repeat it, so no sum is given.
 */
export function TreasuryIssueFacts({
  amountCoin,
  reason,
  treasury,
  unsettled,
}: {
  amountCoin: string;
  reason: string;
  treasury: AdminTreasury | undefined;
  unsettled: boolean;
}) {
  const after = treasuryAvailableAfter(treasury, amountCoin);
  const facts = [
    ['amount', copy.treasuryIssueAmount, formatCoin(BigInt(amountCoin))],
    [
      'after',
      copy.treasuryIssueAvailableAfter,
      unsettled
        ? copy.treasuryIssueAfterUnsettled
        : after === null
          ? copy.treasuryIssueAvailableUnknown
          : formatCoin(after),
    ],
    ['reason', copy.treasuryIssueReason, reason],
  ] as const;
  return (
    <DataList.Root data-testid="treasury-issue-facts">
      {facts.map(([key, label, value]) => (
        <DataList.Item key={key} data-testid={`treasury-issue-${key}-fact`}>
          <DataList.ItemLabel>{label}</DataList.ItemLabel>
          <DataList.ItemValue whiteSpace="pre-wrap" overflowWrap="anywhere">
            {value}
          </DataList.ItemValue>
        </DataList.Item>
      ))}
    </DataList.Root>
  );
}

/**
 * 금고 발행 by `operatorId`: the amount and the reason, then a confirm step that must be ticked —
 * so the second half of a double click on the first step's button issues nothing.
 */
export function TreasuryIssueDialog({
  operatorId,
  onClose,
}: {
  operatorId: string;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const treasury = useTreasury();
  const [keys] = useState(() => new IdempotencyKeys(operatorId, undefined, 'treasury-issue-key'));
  // The id this dialog sent and no answer has settled: its next press repeats it.
  const [sent] = useState<{ key: string | null }>(() => ({ key: null }));
  // A send of this tab still waits for its answer: one an earlier dialog left, or this one's.
  const [unsettled, setUnsettled] = useState(() => keys.has(TREASURY_ISSUE_INTENT));
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [checked, setChecked] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const amountInput = useRef<HTMLInputElement>(null);
  const checkInput = useRef<HTMLInputElement>(null);
  const draft = treasuryIssueDraft(amount, reason);
  const mutation = useMutation(
    treasuryWriteOptions(
      client,
      (by) => issueTreasury(by, draft, keys, sent),
      onClose,
      sessionChanged,
      setRefusal,
      () => setUnsettled(true),
    ),
  );
  /** The step's first control takes the focus the replaced one had. */
  const shown = useRef(confirming);
  useEffect(() => {
    if (shown.current === confirming) return;
    shown.current = confirming;
    (confirming ? checkInput : amountInput).current?.focus();
  }, [confirming]);
  const go = (next: boolean) => {
    setRefusal(null);
    setChecked(false);
    setConfirming(next);
  };
  return (
    <ReviewDialogShell
      testId="treasury-issue-dialog"
      title={copy.treasuryIssue}
      body={confirming ? copy.treasuryIssueConfirmBody : copy.treasuryIssueBody}
      confirmLabel={confirming ? copy.treasuryIssueConfirm : copy.treasuryIssueNext}
      pending={mutation.isPending}
      confirmDisabled={!draft.ready || (confirming && !checked)}
      refusal={refusal}
      onClose={onClose}
      onConfirm={() => {
        if (confirming) mutation.mutate(operatorId);
        else go(true);
      }}
    >
      {confirming ? (
        <Stack gap="4">
          <TreasuryIssueFacts
            amountCoin={draft.amountCoin}
            reason={draft.reason}
            treasury={treasury.data}
            unsettled={unsettled}
          />
          <Checkbox.Root
            checked={checked}
            disabled={mutation.isPending}
            onCheckedChange={(details) => setChecked(details.checked === true)}
            data-testid="treasury-issue-check"
          >
            <Checkbox.HiddenInput ref={checkInput} />
            <Checkbox.Control />
            <Checkbox.Label>{copy.treasuryIssueCheck}</Checkbox.Label>
          </Checkbox.Root>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            alignSelf="start"
            disabled={mutation.isPending}
            onClick={() => go(false)}
            data-testid="treasury-issue-edit"
          >
            {copy.treasuryIssueEdit}
          </Button>
        </Stack>
      ) : (
        <>
          <Field.Root invalid={amount.trim() !== '' && !draft.validAmount}>
            <Field.Label>{copy.treasuryIssueAmount}</Field.Label>
            <Input
              ref={amountInput}
              inputMode="numeric"
              value={amount}
              maxLength={COIN_AMOUNT_INPUT_MAX_LENGTH}
              onChange={(event) => setAmount(event.target.value)}
              data-testid="treasury-issue-amount"
            />
            <Field.HelperText>
              {draft.validAmount
                ? `${copy.treasuryIssueAmountRead} ${formatCoin(BigInt(draft.amountCoin))}`
                : copy.treasuryIssueAmountHint}
            </Field.HelperText>
            <Field.ErrorText>{copy.treasuryIssueAmountInvalid}</Field.ErrorText>
          </Field.Root>
          <ReasonField
            testId="treasury-issue-reason"
            label={copy.treasuryIssueReason}
            hint={copy.treasuryIssueReasonHint}
            value={reason}
            onChange={setReason}
            error={null}
            disabled={false}
          />
        </>
      )}
    </ReviewDialogShell>
  );
}
