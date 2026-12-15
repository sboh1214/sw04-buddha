'use client';

import { Button, HStack, Stack, Text } from '@chakra-ui/react';
import type { FetchStatus, RefetchOptions } from '@tanstack/react-query';
import { useState } from 'react';
import { copy } from '@/copy';
import { useConsoleGeneration, type useAdminMarketMaker } from '@/hooks/use-admin-market-maker';
import type { AdminMarketMaker, AdminMarketMakerMetricsListItem as Row } from '@/lib/api';
import { CONTROL_LABEL } from '@/lib/market-maker-controls';
import {
  canSwitch,
  trialApprovalSnapshot,
  RequestDialogBody,
  TrialDialog,
} from '../markets/[id]/market-maker-controls';
import { ReviewDialogShell } from '../markets/[id]/market-review-dialogs';
import { CurrentMakerOperation } from './maker-operation';

const labels = {
  stop: CONTROL_LABEL.stop,
  resume: CONTROL_LABEL.resume,
  trial: copy.makerTrialApprove,
  expand: copy.makerTrialExpand,
};
type Action = keyof typeof labels;
export type ConsoleTarget = { row: Row; action: Action };

const stageReady = (row: Row) => row.risk.kind === 'ready' && row.risk.stageStatus === 'ready';

/** Only list clues here. A separate read of the selected bot must establish
 * current readiness again before any action is enabled in its dialog. */
export function consoleActions(row: Row): { action: Action; eligible: boolean }[] {
  const { status, runtime, operation } = row;
  if (
    row.controlWindowOpen !== true ||
    !runtime?.controlGeneration ||
    row.configVersion === null ||
    (status !== 'open' && status !== 'paused') ||
    operation?.state === 'ended'
  )
    return [];
  const actions: { action: Action; eligible: boolean }[] = [];
  // Healthy assets are mandatory even for stopping. A missing risk-stage
  // policy alone must never prevent stopping a bot.
  const clear =
    row.risk.kind === 'ready' &&
    operation?.fault !== 'assets' &&
    operation?.fault !== 'ledger_hold' &&
    operation?.fault !== 'ledger_failure';
  if (operation?.trialRequired) {
    actions.push({
      action: 'trial',
      eligible: clear && status === 'open' && stageReady(row) && !!operation.incidentKey,
    });
  } else if (operation?.state === 'trial' && operation.trial?.observation?.status === 'passed') {
    actions.push({
      action: 'expand',
      eligible: clear && status === 'open' && stageReady(row) && runtime.desiredEnabled,
    });
  }
  if (runtime.desiredEnabled) actions.push({ action: 'stop', eligible: clear });
  else if (!operation?.trialRequired && status === 'open')
    actions.push({ action: 'resume', eligible: clear && stageReady(row) });
  return actions;
}

export function ConsoleActions({
  row,
  disabled,
  onPick,
}: {
  row: Row;
  disabled: boolean;
  onPick: (target: ConsoleTarget) => void;
}) {
  const actions = consoleActions(row);
  if (!actions.length) return null;
  return (
    <Stack gap="1">
      <HStack flexWrap="wrap">
        {actions.map(({ action, eligible }) => (
          <Button
            size="sm"
            key={action}
            type="button"
            variant={action === 'stop' ? 'outline' : 'solid'}
            disabled={disabled || !eligible}
            data-testid={`maker-console-${action}`}
            onClick={() => onPick({ row, action })}
          >
            {labels[action]}
          </Button>
        ))}
      </HStack>
      {actions.some(
        ({ action, eligible }) => !eligible && (action === 'trial' || action === 'expand'),
      ) && (
        <Text fontSize="sm" color="fg.muted">
          {copy.makerConsoleActionBlocked}
        </Text>
      )}
    </Stack>
  );
}

function observed(row: Row) {
  return (
    row.operation && {
      ...row.operation,
      controlGeneration: row.operationControlGeneration,
      stageReady: stageReady(row),
    }
  );
}

/** Both the clicked row and subsequent polls must still agree with the
 * selected detail. No new incident, trial or control generation can inherit
 * a confirmation opened on the previous one. */
export function consoleSnapshot(
  target: ConsoleTarget,
  current: Row | undefined,
  maker: AdminMarketMaker | undefined,
) {
  const { row, action } = target;
  if (
    !current ||
    !maker?.config ||
    row.controlWindowOpen !== true ||
    maker.controlWindowOpen !== true ||
    !maker.runtime ||
    current.marketId !== row.marketId ||
    maker.marketId !== row.marketId ||
    row.status !== current.status ||
    maker.readiness.blockers.includes('market_not_open') !== (row.status !== 'open') ||
    row.configVersion !== current.configVersion ||
    row.configVersion !== maker.config.version ||
    !row.runtime?.controlGeneration ||
    row.runtime.controlGeneration !== current.runtime?.controlGeneration ||
    row.runtime.controlGeneration !== maker.runtime.controlGeneration ||
    row.operationControlGeneration !== current.operationControlGeneration ||
    (row.operationControlGeneration !== undefined &&
      row.operationControlGeneration !== maker.runtime.controlGeneration) ||
    [current.operation, maker.operation].some(
      (observed) =>
        row.operation?.state !== observed?.state ||
        row.operation?.incidentKey !== observed?.incidentKey ||
        row.operation?.trialRequired !== observed?.trialRequired ||
        row.operation?.fault !== observed?.fault,
    ) ||
    row.runtime?.desiredEnabled !== current.runtime?.desiredEnabled ||
    current.runtime?.desiredEnabled !== maker.runtime.desiredEnabled ||
    !consoleActions(current).some((choice) => choice.action === action && choice.eligible)
  )
    return undefined;
  if (action === 'stop' || action === 'resume') {
    return canSwitch(maker, action, current.status, observed(current)) ? maker : undefined;
  }
  if (maker.stageSettings.status !== 'ready') return undefined;
  const read = (item: Row) =>
    trialApprovalSnapshot(
      { status: item.status, updatedAt: item.asOf },
      maker,
      observed(item),
      action,
    );
  return read(row) && read(current);
}

/** A failed read is undefined. A successful list without the selected
 * market is null. Check each available response against the original
 * pair even while the other read is down. Only two good reads can enable
 * confirmation, but either one can discard an obsolete draft. */
export function consoleDialogState(
  target: ConsoleTarget,
  current: Row | null | undefined,
  detail: AdminMarketMaker | undefined,
  base: AdminMarketMaker | undefined,
  acknowledged?: string,
) {
  const selected = target.row.runtime?.controlGeneration;
  if (acknowledged && (!selected || BigInt(selected) < BigInt(acknowledged))) {
    return { snapshot: undefined, base: undefined };
  }
  const checked =
    current === null ? undefined : consoleSnapshot(target, current ?? target.row, detail ?? base);
  const snapshot = current && detail ? checked : undefined;
  return { snapshot, base: checked ? (base ?? snapshot) : undefined };
}

// A failed background attempt retains both cached data and isSuccess while
// the retryer is running. Keep the reason, but require another good read.
export function consoleDetailState(query: {
  isFetchedAfterMount: boolean;
  isError: boolean;
  failureCount: number;
}) {
  const failed = query.isError || query.failureCount > 0;
  return { failed, ready: query.isFetchedAfterMount && !failed };
}

type ConsoleRead = {
  fetchStatus: FetchStatus;
  refetch: (options: RefetchOptions) => Promise<unknown>;
};

// Replacing an automatic retry clears failureCount before any new response
// arrives. Let both reads finish, including retries paused while offline.
export function consoleRetry(list: ConsoleRead, detail: ConsoleRead) {
  const busy = list.fetchStatus !== 'idle' || detail.fetchStatus !== 'idle';
  return {
    busy,
    retry: () => {
      if (busy) return;
      void list.refetch({ cancelRefetch: false });
      void detail.refetch({ cancelRefetch: false });
    },
  };
}

export function ConsoleActionDialog({
  operator,
  target,
  current,
  query,
  list,
  close,
  deny,
}: {
  operator: string;
  target: ConsoleTarget;
  current: Row | null | undefined;
  query: ReturnType<typeof useAdminMarketMaker>;
  list: ConsoleRead;
  close: () => void;
  deny: () => void;
}) {
  const { row, action } = target;
  const acknowledged = useConsoleGeneration(operator, row.marketId);
  const { failed, ready } = consoleDetailState(query);
  const [held, setHeld] = useState<AdminMarketMaker>();
  const { snapshot, base } = consoleDialogState(
    target,
    current,
    ready ? query.data : undefined,
    held,
    acknowledged,
  );
  if (base !== held) setHeld(base);
  const { busy, retry } = consoleRetry(list, query);
  const notice = (
    <>
      <Text fontWeight="semibold" overflowWrap="anywhere" data-testid="maker-console-target">
        {row.title}
      </Text>
      {(!current || failed) && (
        <Stack>
          <Text role="alert">{copy.makerControlsReadFailed}</Text>
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={retry}>
            {copy.retry}
          </Button>
        </Stack>
      )}
    </>
  );
  if (!base) {
    return (
      <ReviewDialogShell
        testId="maker-console-check"
        title={labels[action]}
        body={
          failed || !current
            ? copy.makerControlsReadFailed
            : ready
              ? copy.makerSwitchChanged
              : copy.makerConsoleLoading
        }
        pending={false}
        confirmDisabled
        confirmLabel={labels[action]}
        refusal={null}
        onClose={close}
        onConfirm={() => {}}
      >
        {notice}
        {ready && current && (
          <Button type="button" variant="outline" disabled={busy} onClick={retry}>
            {copy.retry}
          </Button>
        )}
      </ReviewDialogShell>
    );
  }
  return (
    <CurrentMakerOperation.Provider value={current ? observed(current) : undefined}>
      {action === 'trial' || action === 'expand' ? (
        <TrialDialog
          notice={notice}
          onDenied={deny}
          base={base}
          current={snapshot}
          action={action}
          onClose={close}
        />
      ) : (
        <RequestDialogBody
          notice={notice}
          onDenied={deny}
          current={query}
          target={{ kind: 'request', action, maker: base }}
          blocked={!snapshot}
          status={row.status}
          onClose={close}
        />
      )}
    </CurrentMakerOperation.Provider>
  );
}
