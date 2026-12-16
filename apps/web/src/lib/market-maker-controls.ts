import {
  applyMarketMakerSettingsBodySchema,
  marketMakerSettingsChangeSchema,
  marketMakerSettingsGroup,
  requestMarketMakerControlBodySchema,
  type ApplyMarketMakerSettingsBody,
  type MarketMakerControlChange,
} from '@buddha/shared';
import { copy } from '@/copy';
import {
  type AdminMarketMaker,
  type AdminMarket,
  type MarketMakerControlRequest,
  isApiError,
  isApiUnreachable,
  isForAnotherAccount,
  validationMessage,
} from './api';
import { kstLocalToIso } from './datetime';
import {
  LIQUIDITY_FIELDS,
  LIQUIDITY_LABEL,
  LIQUIDITY_ERROR,
  liquidityDraft,
} from './market-liquidity';
export const CONTROL_LABEL: Record<MarketMakerControlChange['action'], string> = {
  stop: copy.makerControlsStop,
  resume: copy.makerControlsResume,
  settings: copy.makerControlsSettings,
  increase: copy.makerControlsIncrease,
};
export const CONTROL_EFFECT: Record<MarketMakerControlChange['action'], string> = {
  stop: copy.makerControlsEffectStop,
  resume: copy.makerControlsEffectResume,
  settings: copy.makerControlsEffectSettings,
  increase: copy.makerControlsEffectIncrease,
};
export const CONTROL_STATUS: Record<MarketMakerControlRequest['status'], string> = {
  pending: copy.makerControlsPending,
  approved: copy.makerControlsApproved,
  rejected: copy.makerControlsRejected,
  retracted: copy.makerControlsRetracted,
};
export type ControlForm = {
  b: string;
  supplyIncreaseCap: string;
  supplyDecreaseCap: string;
  trialCap: string;
  maxLossCoin: string;
  levels: string;
  quantity: string;
  safetyTicks: string;
  additionalCoin: string;
  from: string;
  to: string;
  independentParticipants: string;
  bidirectionalTrading: string;
  actualDemand: string;
  reason: string;
};
export function controlForm(maker: AdminMarketMaker): ControlForm {
  const c = maker.config;
  return {
    b: c ? String(c.b) : '',
    supplyIncreaseCap: String(c?.supplyCaps?.increaseQty ?? ''),
    supplyDecreaseCap: String(c?.supplyCaps?.decreaseQty ?? ''),
    trialCap: String(c?.trialCap ?? ''),
    maxLossCoin: c?.maxLossCoin ?? '',
    levels: c ? String(c.levels) : '',
    quantity: c ? String(c.quantity) : '',
    safetyTicks: c ? String(c.safetyTicks) : '',
    additionalCoin: '',
    from: '',
    to: '',
    independentParticipants: '',
    bidirectionalTrading: '',
    actualDemand: '',
    reason: '',
  };
}
type SettingsReview =
  { change: ApplyMarketMakerSettingsBody['change']; issue: null } | { change: null; issue: string };

/** A new incident can hide the active trial from either admin snapshot.
 * Keep the cap locked if either read still shows an unexpanded trial. */
export function trialCapLocked(...operations: AdminMarketMaker['operation'][]) {
  return operations.some((op) => op?.trialCapLocked || !!op?.trial || op?.state === 'trial');
}

/** Only send optional fields that changed. A saved cap can never be cleared
 * and a changed supply cap always travels with its partner. */
export function reviewMakerSettings(
  maker: AdminMarketMaker,
  form: ControlForm,
  status: AdminMarket['status'] = 'open',
  trialLocked = trialCapLocked(maker.operation),
): SettingsReview {
  const c = maker.config;
  const refuse = (issue: string) => ({ change: null, issue });
  if (!c || (status !== 'open' && status !== 'paused')) return refuse(copy.makerControlsInvalid);
  const text = {
    budgetCoin: c.budgetCoin,
    maxLossCoin: form.maxLossCoin,
    b: form.b,
    levels: form.levels,
    quantity: form.quantity,
    safetyTicks: form.safetyTicks,
  };
  const { settings, errors } = liquidityDraft(text, form.reason, null);
  if (!settings) {
    const bad = LIQUIDITY_FIELDS.find((key) => errors[key] || !text[key].trim());
    return refuse(
      bad ? `${LIQUIDITY_LABEL[bad]} · ${LIQUIDITY_ERROR[bad]}` : copy.makerControlsInvalid,
    );
  }
  const before = {
    b: c.b,
    maxLossCoin: BigInt(c.maxLossCoin),
    levels: c.levels,
    quantity: c.quantity,
    safetyTicks: c.safetyTicks,
    supplyIncreaseCap: c.supplyCaps?.increaseQty ?? null,
    supplyDecreaseCap: c.supplyCaps?.decreaseQty ?? null,
    trialCap: c.trialCap,
  };
  const caps = ['supplyIncreaseCap', 'supplyDecreaseCap', 'trialCap'] as const;
  if (!c.m15Rules && caps.some((key) => form[key] !== '')) return refuse(copy.makerControlsInvalid);
  if (caps.some((key) => form[key] === '' && before[key] !== null))
    return refuse(copy.makerSettingsNoClear);
  if ((form.supplyIncreaseCap === '') !== (form.supplyDecreaseCap === ''))
    return refuse(copy.makerSettingsPair);
  if (caps.some((key) => form[key] !== '' && !/^[1-9]\d*$/.test(form[key])))
    return refuse(copy.makerSettingsInvalidCap);
  const increase = form.supplyIncreaseCap ? Number(form.supplyIncreaseCap) : null;
  const decrease = form.supplyDecreaseCap ? Number(form.supplyDecreaseCap) : null;
  const trial = form.trialCap ? Number(form.trialCap) : null;
  const { b, maxLossCoin, levels, quantity, safetyTicks } = settings;
  const group = marketMakerSettingsGroup(before, {
    b,
    maxLossCoin: BigInt(maxLossCoin),
    levels,
    quantity,
    safetyTicks,
    supplyIncreaseCap: increase,
    supplyDecreaseCap: decrease,
    trialCap: trial,
  });
  if (group === 'unchanged') return refuse(copy.makerSettingsUnchanged);
  if (group === 'mixed') return refuse(copy.makerSettingsMixed);
  if (group === 'sensitivity' && status !== 'paused')
    return refuse(copy.makerSettingsPauseRequired);
  if (trialLocked && trial !== before.trialCap) return refuse(copy.makerSettingsTrialLocked);
  const parsed = marketMakerSettingsChangeSchema.safeParse({
    action: 'settings',
    settings: {
      maxLossCoin,
      levels,
      quantity,
      safetyTicks,
      ...(group === 'sensitivity' ? { b } : {}),
      ...(increase !== before.supplyIncreaseCap || decrease !== before.supplyDecreaseCap
        ? { supplyIncreaseCap: increase, supplyDecreaseCap: decrease }
        : {}),
      ...(trial !== before.trialCap ? { trialCap: trial } : {}),
    },
  });
  return parsed.success
    ? { change: parsed.data, issue: null }
    : refuse(copy.makerSettingsInvalidCap);
}

export function controlDraft(
  maker: AdminMarketMaker,
  action: MarketMakerControlChange['action'],
  form: ControlForm,
  by: string | undefined,
  settingsReview?: SettingsReview,
) {
  if (!maker.config || !maker.runtime || !by) return null;
  const base = {
    expectedAccountId: by,
    baseVersion: maker.config.version,
    baseControlGeneration: maker.runtime.controlGeneration,
    reason: form.reason,
  };
  if (action === 'settings') {
    const { change } = settingsReview ?? reviewMakerSettings(maker, form);
    if (!change) return null;
    const parsed = applyMarketMakerSettingsBodySchema.safeParse({ ...base, change });
    return parsed.success ? parsed.data : null;
  }
  let change: unknown = { action };
  if (action === 'increase')
    change = {
      action,
      additionalCoin: form.additionalCoin,
      demand: {
        from: kstLocalToIso(form.from),
        to: kstLocalToIso(form.to),
        independentParticipants: form.independentParticipants,
        bidirectionalTrading: form.bidirectionalTrading,
        actualDemand: form.actualDemand,
      },
    };
  const parsed = requestMarketMakerControlBodySchema.safeParse({ ...base, change });
  if (!parsed.success) return null;
  return parsed.data;
}
export function controlBaseChanged(
  maker: AdminMarketMaker,
  base: { baseVersion: number; baseControlGeneration: string },
) {
  return (
    maker.config?.version !== base.baseVersion ||
    maker.runtime?.controlGeneration !== base.baseControlGeneration
  );
}
// A rollback can read newer recorded settings, but only changes accepted
// by this version's write schema can be approved.
export function unsupportedControlRequest(request: MarketMakerControlRequest) {
  return (
    request.status === 'pending' &&
    request.payload.change.action === 'settings' &&
    !requestMarketMakerControlBodySchema.shape.change.safeParse(request.payload.change).success
  );
}
export function controlStanding(request: MarketMakerControlRequest, operator: string | undefined) {
  const pending = request.status === 'pending';
  const own = !!operator && request.requestedBy.id === operator;
  return {
    approve: pending && !!operator && !own && !unsupportedControlRequest(request),
    reject: pending && !!operator && !own,
    retract: pending && own,
  };
}
export function controlFailure(error: unknown) {
  if (isForAnotherAccount(error)) return { close: true, message: copy.sessionChanged };
  if (isApiUnreachable(error)) return { close: false, message: copy.errNetwork };
  if (isApiError(error, 'TRANSACTION_BUSY'))
    return { close: false, message: copy.errTransactionBusy };
  if (isApiError(error, 'FORBIDDEN')) return { close: false, message: copy.adminOnly };
  if (isApiError(error, 'UNAUTHENTICATED'))
    return { close: false, message: copy.errUnauthenticated };
  if (isApiError(error, 'MARKET_MAKER_CONTROL_NOT_ALLOWED')) {
    const reason = (error.details as { reason?: unknown } | undefined)?.reason;
    const messages: Record<string, string> = {
      stale: copy.makerControlsChanged,
      unchanged: copy.makerSettingsUnchanged,
      mixed_settings: copy.makerSettingsMixed,
      pause_required: copy.makerSettingsPauseRequired,
      reconciliation: copy.makerSettingsReconciliation,
      trial_locked: copy.makerSettingsTrialLocked,
      insufficient_treasury: copy.makerControlsTreasuryWait,
      allocation_limit: copy.makerControlsAllocationLimit,
      held: copy.makerControlsHeld,
      requester: copy.makerControlsRequesterGone,
    };
    const message =
      typeof reason === 'string' && Object.hasOwn(messages, reason)
        ? messages[reason]!
        : copy.makerControlsInvalid;
    return { close: false, message };
  }
  if (isApiError(error, 'APPROVAL_NOT_ALLOWED')) {
    const reason = validationMessage(error);
    const messages: Record<string, string> = {
      requester: copy.treasuryIssueOwnRequest,
      no_decider: copy.errApprovalNoDecider,
      decided: copy.errApprovalDecided,
      retracted: copy.errApprovalRetracted,
      not_requester: copy.errApprovalNotRequester,
    };
    return { close: false, message: (reason && messages[reason]) || copy.makerControlsInvalid };
  }
  return { close: false, message: copy.makerControlsInvalid };
}
