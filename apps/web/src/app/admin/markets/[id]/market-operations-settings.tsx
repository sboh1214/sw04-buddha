'use client';

import {
  Badge,
  Button,
  Card,
  DataList,
  Field,
  HStack,
  Heading,
  NativeSelect,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { toaster } from '@/components/ui/toaster';
import { copy } from '@/copy';
import { useAdmins } from '@/hooks/use-admin-accounts';
import { adminMarketKey, useApplyMarket } from '@/hooks/use-admin-markets';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import { type AdminMarket, api, unwrap } from '@/lib/api';
import {
  type AssignedAdminField,
  assignedAdminDraft,
  assignedAdminFailure,
  assignedAdminText,
  assignedBudgetText,
  botSettingsVersionText,
  canChangeAssignedAdmin,
} from '@/lib/market-assigned-admin';
import { m15RulesText } from '@/lib/market-liquidity';
import { ReasonField, ReviewDialogShell } from './market-review-dialogs';

/**
 * 운영 설정 (#401, ADR-0222; N07 §4.1 '운영 설정 | 봇 설정 버전·배정 예산·담당자'): the three as one
 * card of the admin detail — the liquidity settings' current version and budget A (the 운영 유동성
 * 설정 panel below holds the rest and their history), that version's 'M15 운영 규칙' 표시 (#410,
 * ADR-0232) and the 담당 관리자. A market that stores none
 * past its review shows its approver, marked 승인한 관리자 (M15-D40, ADR-0222 I-3). Past the draft,
 * 담당 관리자 변경 opens a dialog held for the admin who opened it (`useHeldForOperator`). Keyed by
 * the market where it is drawn, so a dialog never names the next market. The 질문 검토 화면 (#403,
 * ADR-0225) draws the same card with rows of its own after the three (`children`).
 */
export function MarketOperationsSettings({
  market,
  children,
}: {
  market: AdminMarket;
  /** More `DataList.Item` rows, after the three. */
  children?: ReactNode;
}) {
  const operatorId = useOperatorId();
  const [open, setOpen] = useHeldForOperator<true>();
  const changeable = canChangeAssignedAdmin(market.status);
  const assigned = market.assignedAdmin;
  return (
    <Card.Root data-testid="market-operations">
      <Card.Body gap="3">
        <Heading as="h3" size="md">
          {copy.adminMarketOperationsTitle}
        </Heading>
        <DataList.Root orientation="horizontal" size="sm">
          <DataList.Item data-testid="market-operations-bot-version">
            <DataList.ItemLabel>{copy.adminMarketOperationsBotVersion}</DataList.ItemLabel>
            <DataList.ItemValue>{botSettingsVersionText(market.liquidity)}</DataList.ItemValue>
          </DataList.Item>
          <DataList.Item data-testid="market-operations-budget">
            <DataList.ItemLabel>{copy.adminMarketOperationsBudget}</DataList.ItemLabel>
            <DataList.ItemValue>{assignedBudgetText(market.liquidity)}</DataList.ItemValue>
          </DataList.Item>
          {/* #410 (ADR-0232): the current version's 'M15 운영 규칙' 표시, read-only. */}
          <DataList.Item data-testid="market-operations-m15-rules">
            <DataList.ItemLabel>{copy.marketLiquidityM15Rules}</DataList.ItemLabel>
            <DataList.ItemValue>
              {market.liquidity.current === null
                ? copy.adminMarketOperationsNone
                : m15RulesText(market.liquidity.current.m15Rules)}
            </DataList.ItemValue>
          </DataList.Item>
          <DataList.Item data-testid="market-operations-assigned-admin">
            <DataList.ItemLabel>{copy.adminMarketAssignedAdmin}</DataList.ItemLabel>
            <DataList.ItemValue>
              <HStack gap="2" flexWrap="wrap">
                <Text as="span" data-testid="market-operations-assigned-admin-value">
                  {assignedAdminText(assigned)}
                </Text>
                {assigned?.source === 'approver' && (
                  <Badge size="sm" data-testid="market-operations-assigned-admin-approver">
                    {copy.adminMarketAssignedAdminApprover}
                  </Badge>
                )}
                {changeable && (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={operatorId === undefined}
                    onClick={() => setOpen(true)}
                    data-testid="market-assigned-admin-change"
                  >
                    {copy.adminMarketAssignedAdminChange}
                  </Button>
                )}
              </HStack>
            </DataList.ItemValue>
          </DataList.Item>
          {children}
        </DataList.Root>
        {open !== null && changeable && (
          <AssignedAdminDialog market={market} onClose={() => setOpen(null)} />
        )}
      </Card.Body>
    </Card.Root>
  );
}

/** What the change sends, taken from the dialog when its confirm is pressed; `by` is the admin. */
interface ChangeVariables {
  assignedAdminId: string;
  reason: string;
  by: string;
}

/**
 * 담당 관리자 변경 (one admin, with the reason; every status past the draft): the one shown, a pick
 * of the accounts that hold the admin role now and the reason. The confirm waits for another admin
 * and a reason (`assignedAdminDraft`). A refusal stays in the dialog under its field or above the
 * buttons (`assignedAdminFailure`); another account's cookie closes it with a toast. Sent, it
 * closes with a toast and the market as the change committed it goes on screen — its approval
 * stands.
 */
function AssignedAdminDialog({ market, onClose }: { market: AdminMarket; onClose: () => void }) {
  const operatorId = useOperatorId();
  const apply = useApplyMarket(market.id);
  const queryClient = useQueryClient();
  const sessionChanged = useSessionChanged();
  const admins = useAdmins();
  const [picked, setPicked] = useState('');
  const [reasonText, setReasonText] = useState('');
  const [fieldError, setFieldError] = useState<{
    field: AssignedAdminField;
    message: string;
  } | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const draft = assignedAdminDraft(picked, reasonText, market.assignedAdmin);
  const mutation = useMutation({
    mutationFn: async ({ assignedAdminId, reason, by }: ChangeVariables) =>
      unwrap(
        await api.POST('/api/v1/admin/markets/{id}/assigned-admin', {
          params: { path: { id: market.id } },
          body: { assignedAdminId, reason, expectedAccountId: by },
        }),
      ).data,
    onMutate: () => {
      setFieldError(null);
      setRefusal(null);
    },
    onSuccess: async (fresh) => {
      toaster.create({ type: 'success', title: copy.adminMarketAssignedAdminChanged });
      onClose();
      await apply(fresh);
    },
    onError: (error) => {
      sessionChanged(error);
      const failure = assignedAdminFailure(error);
      if (failure.kind === 'toast') {
        toaster.create({ type: 'error', title: failure.message });
        onClose();
        return;
      }
      if (failure.kind === 'field') setFieldError(failure);
      else setRefusal(failure.message);
      if (failure.refresh) {
        void queryClient.invalidateQueries({ queryKey: adminMarketKey(market.id) });
        void admins.refetch();
      }
    },
  });
  const errorOf = (field: AssignedAdminField) =>
    fieldError?.field === field ? fieldError.message : null;
  const pickError = draft.unchanged
    ? copy.errMarketAssignedAdminUnchanged
    : errorOf('assignedAdminId');
  return (
    <ReviewDialogShell
      testId="market-assigned-admin-dialog"
      title={copy.adminMarketAssignedAdminChangeTitle}
      body={copy.adminMarketAssignedAdminChangeBody}
      confirmLabel={copy.adminMarketAssignedAdminChange}
      pending={mutation.isPending}
      confirmDisabled={!draft.ready || operatorId === undefined}
      refusal={refusal}
      onClose={onClose}
      onConfirm={() => {
        if (operatorId === undefined || picked === '') return;
        mutation.mutate({ assignedAdminId: picked, reason: draft.reason, by: operatorId });
      }}
    >
      <Stack gap="4">
        <Text fontSize="sm" color="fg.muted" data-testid="market-assigned-admin-current">
          {copy.adminMarketAssignedAdminCurrent} {assignedAdminText(market.assignedAdmin)}
        </Text>
        <Field.Root invalid={pickError !== null} required>
          <Field.Label>{copy.adminMarketAssignedAdminNew}</Field.Label>
          <NativeSelect.Root disabled={mutation.isPending}>
            <NativeSelect.Field
              value={picked}
              onChange={(event) => setPicked(event.target.value)}
              data-testid="market-assigned-admin-pick"
            >
              <option value="">{copy.adminMarketAssignedAdminNone}</option>
              {(admins.data ?? []).map((admin) => (
                <option key={admin.id} value={admin.id}>
                  {admin.nickname}
                </option>
              ))}
            </NativeSelect.Field>
            <NativeSelect.Indicator />
          </NativeSelect.Root>
          <Field.ErrorText data-testid="market-assigned-admin-pick-error">
            {pickError}
          </Field.ErrorText>
        </Field.Root>
        <ReasonField
          testId="market-assigned-admin-reason"
          label={copy.adminMarketReviewReason}
          value={reasonText}
          onChange={setReasonText}
          error={errorOf('reason')}
          disabled={mutation.isPending}
        />
      </Stack>
    </ReviewDialogShell>
  );
}
