'use client';
import {
  Alert,
  Button,
  Card,
  Field,
  HStack,
  Input,
  SimpleGrid,
  Stack,
  Text,
} from '@chakra-ui/react';
import {
  type MutationOptions,
  type QueryClient,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { type ReactNode, useContext, useId, useState } from 'react';
import NextLink from 'next/link';
import {
  approveMarketMakerTrialBodySchema,
  expandMarketMakerTrialBodySchema,
} from '@buddha/shared';
import { copy } from '@/copy';
import { toaster } from '@/components/ui/toaster';
import { LoadMoreFailed } from '@/components/ui/load-more-failed';
import { adminMarketKey } from '@/hooks/use-admin-markets';
import {
  adminMarketMakerKey,
  denyConsoleAccess,
  useAdminMarketMaker,
} from '@/hooks/use-admin-market-maker';
import { useHeldForOperator, useOperatorId } from '@/hooks/use-operator';
import { useSessionChanged } from '@/hooks/use-session-changed';
import {
  CONTROL_KEY,
  MakerControlOffline,
  applyControlWrite,
  immediateMakerWrite,
  useMarketMakerControlHistory,
} from '@/hooks/use-market-maker-controls';
import { ME_QUERY_KEY } from '@/hooks/use-me';
import {
  makerMetricsKey,
  makerMetricsListKey,
  makerOverviewKey,
} from '@/hooks/use-market-maker-metrics';
import { treasuryBalanceKey } from '@/hooks/use-treasury';
import {
  api,
  isApiError,
  unwrap,
  type AdminMarket,
  type AdminMarketMaker,
  type MarketMakerControlWrite,
} from '@/lib/api';
import { formatKst } from '@/lib/datetime';
import { operationTimeDelta } from '@/lib/market-maker';
import { isAccessRefusal, readFailed } from '@/lib/query-client';
import {
  CONTROL_LABEL,
  CONTROL_EFFECT,
  controlForm,
  controlDraft,
  reviewMakerSettings,
  trialCapLocked,
  controlBaseChanged,
  controlFailure,
  makerSettingsMissing,
  type ControlAction,
  type ControlForm,
} from '@/lib/market-maker-controls';
import { ReviewDialogShell, ReasonField } from './market-review-dialogs';
import {
  CurrentMakerOperation,
  TrialObservation,
  type ObservedMakerOperation,
} from '../../market-makers/maker-operation';

type TrialAction = 'trial' | 'expand';
type SwitchAction = 'stop' | 'resume';
type Target =
  | { kind: TrialAction; maker: AdminMarketMaker }
  | { kind: 'control'; action: ControlAction; maker: AdminMarketMaker };
const DONE: Record<TrialAction | ControlAction, string> = {
  stop: copy.makerStopped,
  resume: copy.makerResumed,
  settings: copy.makerSettingsSaved,
  increase: copy.makerIncreased,
  trial: copy.makerTrialSaved,
  expand: copy.makerTrialExpandSaved,
};
function ReadFailure({ retry, busy }: { retry: () => void; busy: boolean }) {
  return (
    <Stack>
      <Alert.Root status="error">
        <Alert.Indicator />
        <Alert.Description>{copy.makerControlsReadFailed}</Alert.Description>
      </Alert.Root>
      <Button type="button" variant="outline" loading={busy} disabled={busy} onClick={retry}>
        {copy.retry}
      </Button>
    </Stack>
  );
}
type ControlResult = MarketMakerControlWrite | AdminMarketMaker;
export function controlWriteOptions<T extends ControlResult>(
  client: QueryClient,
  send: (by: string) => Promise<T>,
  close: () => void,
  sessionChanged: (error: unknown) => boolean,
  setRefusal: (message: string | null) => void,
  marketId: string,
  action: TrialAction | ControlAction,
  onDenied?: () => void,
): MutationOptions<T, unknown, string> {
  return {
    ...immediateMakerWrite(send),
    onMutate: () => setRefusal(null),
    onSuccess: async (fresh, by) => {
      // A late response belonging to the old screen never enters the next operator's cache.
      if (client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id !== by) return;
      if (!(await applyControlWrite(client, by, fresh))) return;
      if (client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id !== by) return;
      toaster.create({ type: 'success', title: DONE[action] });
      close();
      void client.invalidateQueries({ queryKey: CONTROL_KEY });
    },
    onError: async (error, by) => {
      if (client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id !== by) return;
      if (error instanceof MakerControlOffline) return setRefusal(copy.makerControlOffline);
      sessionChanged(error);
      // Console approvals must be chosen afresh after an access refusal,
      // even if all following reads fail or the role is restored immediately.
      if (onDenied && isAccessRefusal(error)) {
        denyConsoleAccess(client, by);
        return onDenied();
      }
      const failure = controlFailure(error);
      if (failure.close) {
        toaster.create({ type: 'error', title: failure.message });
        close();
      } else {
        setRefusal(
          action === 'expand' &&
            isApiError(error, 'MARKET_MAKER_CONTROL_NOT_ALLOWED') &&
            (failure.message === copy.makerSwitchChanged ||
              failure.message === copy.makerControlsInvalid)
            ? copy.makerTrialExpandChanged
            : action === 'trial' && failure.message === copy.makerSwitchChanged
              ? copy.makerTrialChanged
              : failure.message,
        );
        // The write might have committed before its response was lost.
        const reads = [
          adminMarketMakerKey(marketId),
          adminMarketKey(marketId),
          makerMetricsKey(by, marketId),
          makerOverviewKey(by),
          makerMetricsListKey(by),
          // An increase takes its Coin out of the treasury.
          ...(action === 'increase' ? [treasuryBalanceKey] : []),
        ];
        await Promise.all(reads.map((queryKey) => client.cancelQueries({ queryKey })));
        if (client.getQueryData<{ id: string }>(ME_QUERY_KEY)?.id !== by) return;
        for (const queryKey of reads) void client.invalidateQueries({ queryKey });
      }
      void client.invalidateQueries({ queryKey: CONTROL_KEY });
    },
  };
}

function useWrite<T extends ControlResult>(
  send: (by: string) => Promise<T>,
  close: () => void,
  marketId: string,
  action: TrialAction | ControlAction,
  onDenied?: () => void,
) {
  const client = useQueryClient();
  const sessionChanged = useSessionChanged();
  const [refusal, setRefusal] = useState<string | null>(null);
  const mutation = useMutation(
    controlWriteOptions(
      client,
      send,
      close,
      sessionChanged,
      setRefusal,
      marketId,
      action,
      onDenied,
    ),
  );
  return { mutation, refusal };
}

/** The maker read checks the market and incident together. A recovered
 * market may still be paused in the parent detail until its close-time poll.
 * Trust a newer eligible reading, never an older reading over a fresh pause.
 * Retry exhaustion itself disables quoting until trial approval. */
export function trialApprovalSnapshot(
  market: Pick<AdminMarket, 'status' | 'updatedAt'>,
  maker: AdminMarketMaker | undefined,
  observed: ObservedMakerOperation | undefined,
  action: TrialAction = 'trial',
) {
  const operation = observed ?? maker?.operation;
  const open =
    market.status === 'open' ||
    (market.status === 'paused' && operationTimeDelta(maker?.operationAsOf, market.updatedAt) > 0);
  if (
    !open ||
    !maker?.runtime ||
    !maker.config ||
    !(observed?.stageReady ?? maker.settings.status === 'ready') ||
    maker.readiness.blockers.includes('ledger_hold') ||
    maker.readiness.blockers.includes('market_not_open') ||
    (observed?.controlGeneration && observed.controlGeneration !== maker.runtime.controlGeneration)
  )
    return undefined;
  if (action === 'expand') {
    const selected = operation ? { ...maker, operation } : maker;
    return maker.runtime.desiredEnabled && !expansionBaseChanged(maker, selected)
      ? selected
      : undefined;
  }
  return operation?.trialRequired &&
    operation.incidentKey &&
    maker.operation.incidentKey === operation.incidentKey
    ? maker
    : undefined;
}

/** A later poll may withdraw an incident without changing the control generation. */
export function trialBaseChanged(base: AdminMarketMaker, current: AdminMarketMaker | undefined) {
  return (
    !base.config ||
    !base.runtime ||
    !base.operation.incidentKey ||
    current?.marketId !== base.marketId ||
    current.operation.incidentKey !== base.operation.incidentKey ||
    current.config?.trialCap !== base.config.trialCap ||
    controlBaseChanged(current, {
      baseVersion: base.config.version,
      baseControlGeneration: base.runtime.controlGeneration,
    })
  );
}

function passedObservation(operation: AdminMarketMaker['operation'] | undefined) {
  return operation?.state === 'trial' &&
    !operation.trialRequired &&
    operation.fault === null &&
    operation.trial?.observation?.status === 'passed'
    ? operation.trial.observation
    : undefined;
}

/** Pin both the trial generation and the policy the administrator saw.
 * Further fills alone cannot undo a latched pass. */
export function expansionBaseChanged(
  base: AdminMarketMaker,
  current: AdminMarketMaker | undefined,
) {
  const before = passedObservation(base.operation);
  const now = passedObservation(current?.operation);
  return (
    !base.config ||
    !base.runtime ||
    !before ||
    !now ||
    current?.marketId !== base.marketId ||
    current.config?.trialCap !== base.config.trialCap ||
    before.startedAt !== now.startedAt ||
    before.deadline !== now.deadline ||
    before.windowSeconds !== now.windowSeconds ||
    before.minQty !== now.minQty ||
    before.biasBp !== now.biasBp ||
    controlBaseChanged(current, {
      baseVersion: base.config.version,
      baseControlGeneration: base.runtime.controlGeneration,
    })
  );
}

export function TrialDialog({
  notice,
  onDenied,
  base,
  action,
  current,
  onClose,
}: {
  notice?: ReactNode;
  onDenied?: () => void;
  base: AdminMarketMaker;
  action: TrialAction;
  current: AdminMarketMaker | undefined;
  onClose: () => void;
}) {
  const operator = useOperatorId();
  const [reason, setReason] = useState('');
  const expand = action === 'expand';
  const changed = expand ? expansionBaseChanged(base, current) : trialBaseChanged(base, current);
  const fields = {
    expectedAccountId: operator,
    baseVersion: base.config?.version,
    baseControlGeneration: base.runtime?.controlGeneration,
    reason,
  };
  const draft = expand
    ? { action: 'expand' as const, data: expandMarketMakerTrialBodySchema.safeParse(fields).data }
    : {
        action: 'trial' as const,
        data: approveMarketMakerTrialBodySchema.safeParse({
          ...fields,
          incidentKey: base.operation.incidentKey,
        }).data,
      };
  const { mutation, refusal } = useWrite(
    async (by) => {
      if (changed || !draft.data || draft.data.expectedAccountId !== by)
        throw new Error('invalid trial');
      const params = { path: { marketId: base.marketId } };
      if (draft.action === 'expand')
        return unwrap(
          await api.POST('/api/v1/admin/markets/{marketId}/market-maker/trial/expand', {
            params,
            body: draft.data,
          }),
        ).data;
      return unwrap(
        await api.POST('/api/v1/admin/markets/{marketId}/market-maker/trial', {
          params,
          body: draft.data,
        }),
      ).data;
    },
    onClose,
    base.marketId,
    action,
    onDenied,
  );
  const stale =
    changed || (expand && isApiError(mutation.error, 'MARKET_MAKER_CONTROL_NOT_ALLOWED'));
  const ready = !stale && !!draft.data && !mutation.isPending;
  const title = expand ? copy.makerTrialExpand : copy.makerTrialApprove;
  return (
    <ReviewDialogShell
      testId={expand ? 'maker-trial-expand-dialog' : 'maker-trial-dialog'}
      title={title}
      body={expand ? copy.makerTrialExpandEffect : copy.makerTrialEffect}
      confirmLabel={title}
      pending={mutation.isPending}
      confirmDisabled={!ready}
      refusal={changed ? (expand ? copy.makerTrialExpandChanged : copy.makerTrialChanged) : refusal}
      onClose={onClose}
      onConfirm={() => {
        if (operator && ready) mutation.mutate(operator);
      }}
    >
      <Stack>
        {notice}
        {expand && <TrialObservation reading={base.operation.trial?.observation ?? null} />}
        <Text>
          {copy.makerTrialLimit} {base.config?.trialCap}
          {copy.unitContracts}
        </Text>
        <ReasonField
          testId={expand ? 'maker-trial-expand-reason' : 'maker-trial-reason'}
          label={expand ? copy.makerTrialExpandReason : copy.makerTrialReason}
          error={null}
          value={reason}
          onChange={setReason}
          disabled={stale || mutation.isPending}
        />
      </Stack>
    </ReviewDialogShell>
  );
}
export function canSwitch(
  maker: AdminMarketMaker | undefined,
  action: SwitchAction,
  status: AdminMarket['status'],
  operation: ObservedMakerOperation | undefined,
) {
  if (
    !maker?.config ||
    !maker.controlWindowOpen ||
    !maker.runtime ||
    maker.readiness.blockers.includes('ledger_hold') ||
    maker.readiness.blockers.includes('not_allocated')
  )
    return false;
  if (
    (operation?.controlGeneration &&
      operation.controlGeneration !== maker.runtime.controlGeneration) ||
    [operation, maker.operation].some(
      (o) =>
        o?.state === 'ended' ||
        o?.fault === 'assets' ||
        o?.fault === 'ledger_hold' ||
        o?.fault === 'ledger_failure',
    )
  )
    return false;
  if (action === 'stop')
    return (status === 'open' || status === 'paused') && maker.runtime.desiredEnabled;
  return (
    status === 'open' &&
    !maker.runtime.desiredEnabled &&
    !maker.readiness.blockers.includes('market_not_open') &&
    maker.settings.status === 'ready' &&
    operation?.stageReady !== false &&
    !operation?.trialRequired &&
    !maker.operation.trialRequired
  );
}
function canChange(
  maker: AdminMarketMaker,
  action: 'settings' | 'increase',
  status: AdminMarket['status'],
) {
  return (
    (status === 'open' || (status === 'paused' && action === 'settings')) &&
    maker.controlWindowOpen &&
    !maker.readiness.blockers.includes('ledger_hold') &&
    // The server refuses an increase until every setting a bot needs is decided and fits.
    (action === 'settings' || maker.settings.status === 'ready')
  );
}
interface ControlDialogProps {
  target: Extract<Target, { kind: 'control' }>;
  status: AdminMarket['status'];
  onClose: () => void;
}

export function ControlDialog(props: ControlDialogProps) {
  const current = useAdminMarketMaker(props.target.maker.marketId);
  return <ControlDialogBody {...props} current={current} />;
}

export function ControlDialogBody({
  target,
  status,
  onClose,
  current,
  notice,
  onDenied,
  blocked = false,
}: ControlDialogProps & {
  current: ReturnType<typeof useAdminMarketMaker>;
  notice?: ReactNode;
  onDenied?: () => void;
  blocked?: boolean;
}) {
  const operator = useOperatorId();
  const [base] = useState(target.maker);
  const [form, setForm] = useState(() => controlForm(base));
  const operation = useContext(CurrentMakerOperation) ?? current.data?.operation;
  const action = target.action;
  const trialLocked = trialCapLocked(base.operation, operation, current.data?.operation);
  const review =
    action === 'settings' ? reviewMakerSettings(base, form, status, trialLocked) : undefined;
  const draft = controlDraft(base, action, form, operator, review);
  const changed =
    blocked ||
    !current.data ||
    current.isError ||
    (action === 'stop' || action === 'resume'
      ? !canSwitch(current.data, action, status, operation)
      : !canChange(current.data, action, status)) ||
    controlBaseChanged(current.data, {
      baseVersion: base.config!.version,
      baseControlGeneration: base.runtime!.controlGeneration,
    });
  const { mutation, refusal } = useWrite(
    async (by) => {
      const sent = controlDraft(base, action, form, by, review);
      if (!sent) throw new Error('invalid control');
      const params = { path: { marketId: base.marketId } };
      if (sent.action === 'settings') {
        return unwrap(
          await api.POST('/api/v1/admin/markets/{marketId}/market-maker/settings', {
            params,
            body: sent.body,
          }),
        ).data;
      }
      if (sent.action === 'increase') {
        return unwrap(
          await api.POST('/api/v1/admin/markets/{marketId}/market-maker/increase', {
            params,
            body: sent.body,
          }),
        ).data;
      }
      return unwrap(
        await api.POST('/api/v1/admin/markets/{marketId}/market-maker/switch', {
          params,
          body: sent.body,
        }),
      ).data;
    },
    onClose,
    base.marketId,
    action,
    onDenied,
  );
  const field = (key: keyof ControlForm, label: string, type = 'text', disabled = false) => (
    <Field.Root key={key}>
      <Field.Label>{label}</Field.Label>
      <Input
        data-testid={`maker-control-${key}`}
        type={type}
        value={form[key]}
        inputMode={type === 'text' ? (key === 'b' ? 'decimal' : 'numeric') : undefined}
        disabled={disabled || mutation.isPending}
        onChange={(e) => setForm({ ...form, [key]: e.target.value })}
      />
    </Field.Root>
  );
  return (
    <ReviewDialogShell
      testId="maker-control-dialog"
      title={CONTROL_LABEL[action]}
      body={CONTROL_EFFECT[action]}
      confirmLabel={action === 'settings' ? copy.makerSettingsApply : CONTROL_LABEL[action]}
      pending={mutation.isPending}
      confirmDisabled={!draft || changed || mutation.isPending}
      refusal={refusal ?? (changed ? copy.makerSwitchChanged : null)}
      onClose={onClose}
      onConfirm={() => {
        if (operator && draft && !changed && !mutation.isPending) mutation.mutate(operator);
      }}
    >
      <Stack>
        {notice}
        <Text>{copy.makerSwitchImmediate}</Text>
        {current.isError && (
          <ReadFailure retry={() => void current.refetch()} busy={current.isFetching} />
        )}
        {action === 'settings' && (
          <>
            <Text data-testid="maker-settings-base" overflowWrap="anywhere">
              {copy.makerControlsVersion}: {base.config!.version} · {copy.makerControlsGeneration}:{' '}
              {base.runtime!.controlGeneration}
            </Text>
            <Stack gap="2">
              <Text fontWeight="semibold">{copy.makerSettingsVolume}</Text>
              <Text fontSize="sm">
                {copy.makerControlsBudget} {base.config!.budgetCoin} ·{' '}
                {copy.marketLiquidityMaxLossHint}
              </Text>
              <SimpleGrid columns={{ base: 1, sm: 2 }} gap="3">
                {field('maxLossCoin', copy.makerControlsMaxLoss)}
                {field('quantity', copy.makerControlsQuantity)}
                {field('safetyTicks', copy.makerControlsSafety)}
              </SimpleGrid>
              <Text fontSize="sm">{copy.makerSettingsCapsHint}</Text>
              <SimpleGrid columns={{ base: 1, sm: 2 }} gap="3">
                {field('supplyIncreaseCap', copy.makerSettingsIncreaseCap)}
                {field('supplyDecreaseCap', copy.makerSettingsDecreaseCap)}
              </SimpleGrid>
              {field('trialCap', copy.marketLiquidityTrialCap, 'text', trialLocked)}
              {trialLocked && <Text fontSize="sm">{copy.makerSettingsTrialLocked}</Text>}
            </Stack>
            <Stack borderTopWidth="1px" pt="3" gap="2">
              <Text fontWeight="semibold">{copy.makerSettingsSensitivity}</Text>
              {field('b', copy.makerControlsCurve, 'text', status !== 'paused')}
              <Text fontSize="sm">{copy.makerSettingsSensitivityHint}</Text>
            </Stack>
            {review?.issue && (
              <Text
                role="status"
                fontSize="sm"
                fontWeight="medium"
                color={review.issue === copy.makerSettingsUnchanged ? 'fg.muted' : 'fg.error'}
                data-testid="maker-settings-validation"
              >
                {review.issue}
              </Text>
            )}
          </>
        )}
        {action === 'increase' && (
          <>
            {field('additionalCoin', copy.makerControlsAdditional)}
            {field('from', copy.makerControlsFrom, 'datetime-local')}
            {field('to', copy.makerControlsTo, 'datetime-local')}
            {(['independentParticipants', 'bidirectionalTrading', 'actualDemand'] as const).map(
              (key, i) => (
                <ReasonField
                  error={null}
                  key={key}
                  testId={`maker-control-${key}`}
                  label={
                    [
                      copy.makerControlsIndependent,
                      copy.makerControlsBidirectional,
                      copy.makerControlsDemand,
                    ][i]!
                  }
                  value={form[key]}
                  onChange={(value) => setForm({ ...form, [key]: value })}
                  disabled={mutation.isPending}
                />
              ),
            )}
          </>
        )}
        <ReasonField
          error={null}
          testId="maker-control-reason"
          label={copy.makerSwitchReason}
          hint={copy.makerActionReasonHint}
          value={form.reason}
          onChange={(reason) => setForm({ ...form, reason })}
          disabled={mutation.isPending}
        />
      </Stack>
    </ReviewDialogShell>
  );
}
export function MarketMakerControlsPanel({ market }: { market: AdminMarket }) {
  const operator = useOperatorId();
  const maker = useAdminMarketMaker(market.id);
  const history = useMarketMakerControlHistory(operator, market.id);
  const [target, hold] = useHeldForOperator<Target>();
  const allocated = !!maker.data?.runtime && !!maker.data.config;
  const held = maker.data?.readiness.blockers.includes('ledger_hold');
  const observed = useContext(CurrentMakerOperation);
  const operation = observed ?? maker.data?.operation;
  // Withdrawing the current snapshot also disables confirmation of an open dialog.
  const current = operator && !maker.isError ? maker.data : undefined;
  const trial = trialApprovalSnapshot(market, current, observed);
  const expansion = trialApprovalSnapshot(market, current, observed, 'expand');
  // Why no increase is offered, while a setting the bot needs is all that stands in its way.
  const missingId = useId();
  const missing =
    current &&
    allocated &&
    market.status === 'open' &&
    current.settings.status !== 'ready' &&
    canChange(current, 'settings', market.status)
      ? makerSettingsMissing(current.settings.keys)
      : null;
  return (
    <Card.Root data-testid="maker-controls">
      <Card.Header>
        <Card.Title>{copy.makerControlsTitle}</Card.Title>
        <Card.Description>{copy.makerControlsHelp}</Card.Description>
      </Card.Header>
      <Card.Body>
        <Stack gap="4">
          {maker.isError && (
            <ReadFailure retry={() => void maker.refetch()} busy={maker.isFetching} />
          )}
          {!allocated && <Text>{copy.makerControlsUnavailable}</Text>}
          <HStack flexWrap="wrap">
            <Text fontSize="sm">{copy.makerSettingsGlobal}</Text>
            <Button asChild size="xs" variant="outline">
              <NextLink href="/admin/settings">{copy.makerSettingsGlobalLink}</NextLink>
            </Button>
          </HStack>
          <HStack flexWrap="wrap">
            {trial && (
              <Button
                type="button"
                data-testid="maker-trial-open"
                onClick={() => hold({ kind: 'trial', maker: trial })}
              >
                {copy.makerTrialApprove}
              </Button>
            )}
            {expansion && (
              <Button
                type="button"
                data-testid="maker-trial-expand-open"
                onClick={() => hold({ kind: 'expand', maker: expansion })}
              >
                {copy.makerTrialExpand}
              </Button>
            )}
            {(['stop', 'resume', 'settings', 'increase'] as const).map((action) => (
              <Button
                type="button"
                key={action}
                data-testid={`maker-control-open-${action}`}
                variant="outline"
                aria-describedby={action === 'increase' && missing !== null ? missingId : undefined}
                disabled={
                  !operator ||
                  !allocated ||
                  maker.isError ||
                  !!held ||
                  (action === 'stop' || action === 'resume'
                    ? !canSwitch(maker.data, action, market.status, operation)
                    : !maker.data || !canChange(maker.data, action, market.status))
                }
                onClick={() => {
                  if (maker.data) hold({ kind: 'control', action, maker: maker.data });
                }}
              >
                {CONTROL_LABEL[action]}
              </Button>
            ))}
          </HStack>
          {missing !== null && (
            <Text
              id={missingId}
              fontSize="sm"
              color="fg.muted"
              data-testid="maker-control-settings-missing"
            >
              {missing}
            </Text>
          )}
          <Text fontWeight="semibold">{copy.makerControlsHistory}</Text>
          {readFailed(history) && (
            <ReadFailure retry={() => void history.refetch()} busy={history.isFetching} />
          )}
          {history.data?.pages
            .flatMap((p) => p.items)
            .map((row) => (
              <Text key={row.approvalId}>
                {CONTROL_LABEL[row.action]} · {formatKst(row.performedAt)} ·{' '}
                {copy.makerControlsGeneration} {row.beforeControlGeneration} →{' '}
                {row.afterControlGeneration}
                {row.additionalCoin !== null ? ` · +${row.additionalCoin} Coin` : ''}
              </Text>
            ))}
          {history.isSuccess && !history.data.pages.some((p) => p.items.length) && (
            <Text>{copy.makerControlsHistoryEmpty}</Text>
          )}
          {history.hasNextPage && (
            <>
              <LoadMoreFailed
                list={history}
                message={copy.makerControlsReadFailed}
                data-testid="maker-controls-history-more-failed"
              />
              <Button
                type="button"
                loading={history.isFetchingNextPage}
                disabled={history.isFetching}
                onClick={() => void history.fetchNextPage()}
              >
                {copy.loadMore}
              </Button>
            </>
          )}
          {(target?.kind === 'trial' || target?.kind === 'expand') && (
            <TrialDialog
              action={target.kind}
              base={target.maker}
              current={target.kind === 'expand' ? expansion : trial}
              onClose={() => hold(null)}
            />
          )}
          {target?.kind === 'control' && (
            <ControlDialog status={market.status} target={target} onClose={() => hold(null)} />
          )}
        </Stack>
      </Card.Body>
    </Card.Root>
  );
}
