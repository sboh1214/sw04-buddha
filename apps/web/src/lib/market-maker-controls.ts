import {
  applyMarketMakerSettingsBodySchema,
  increaseMarketMakerBudgetBodySchema,
  marketMakerSettingsChangeSchema,
  marketMakerSettingsGroup,
  switchMarketMakerBodySchema,
  type ApplyMarketMakerSettingsBody,
  type IncreaseMarketMakerBudgetBody,
  type SwitchMarketMakerBody,
} from '@buddha/shared';
import { copy } from '@/copy';
import {
  type AdminMarketMaker,
  type AdminMarket,
  type MarketMakerControlExecution,
  isApiError,
  isApiUnreachable,
  isForAnotherAccount,
} from './api';
import { kstLocalToIso } from './datetime';
import {
  LIQUIDITY_FIELDS,
  LIQUIDITY_LABEL,
  LIQUIDITY_ERROR,
  liquidityDraft,
} from './market-liquidity';
import { settingLabels } from './release-settings';

export type ControlAction = MarketMakerControlExecution['action'];
export const CONTROL_LABEL: Record<ControlAction, string> = {
  stop: copy.makerControlsStop,
  resume: copy.makerControlsResume,
  settings: copy.makerControlsSettings,
  increase: copy.makerControlsIncrease,
};
export const CONTROL_EFFECT: Record<ControlAction, string> = {
  stop: copy.makerControlsEffectStop,
  resume: copy.makerControlsEffectResume,
  settings: copy.makerControlsEffectSettings,
  increase: copy.makerControlsEffectIncrease,
};
export type ControlForm = {
  b: string;
  supplyIncreaseCap: string;
  supplyDecreaseCap: string;
  trialCap: string;
  maxLossCoin: string;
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
    supplyIncreaseCap: String(c?.supplyCaps.increaseQty ?? ''),
    supplyDecreaseCap: String(c?.supplyCaps.decreaseQty ?? ''),
    trialCap: String(c?.trialCap ?? ''),
    maxLossCoin: c?.maxLossCoin ?? '',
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
export function trialCapLocked(...operations: (AdminMarketMaker['operation'] | undefined)[]) {
  return operations.some((op) => op?.trialCapLocked || !!op?.trial || op?.state === 'trial');
}

/** The whole set of settings after the change, or why it cannot be sent. */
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
  const caps = ['supplyIncreaseCap', 'supplyDecreaseCap', 'trialCap'] as const;
  if (caps.some((key) => !/^[1-9]\d*$/.test(form[key])))
    return refuse(copy.makerSettingsInvalidCap);
  const after = {
    b: settings.b,
    maxLossCoin: settings.maxLossCoin,
    quantity: settings.quantity,
    safetyTicks: settings.safetyTicks,
    supplyIncreaseCap: Number(form.supplyIncreaseCap),
    supplyDecreaseCap: Number(form.supplyDecreaseCap),
    trialCap: Number(form.trialCap),
  };
  const group = marketMakerSettingsGroup(
    {
      b: c.b,
      maxLossCoin: BigInt(c.maxLossCoin),
      quantity: c.quantity,
      safetyTicks: c.safetyTicks,
      supplyIncreaseCap: c.supplyCaps.increaseQty,
      supplyDecreaseCap: c.supplyCaps.decreaseQty,
      trialCap: c.trialCap,
    },
    { ...after, maxLossCoin: BigInt(after.maxLossCoin) },
  );
  if (group === 'unchanged') return refuse(copy.makerSettingsUnchanged);
  if (group === 'mixed') return refuse(copy.makerSettingsMixed);
  if (group === 'sensitivity' && status !== 'paused')
    return refuse(copy.makerSettingsPauseRequired);
  if (trialLocked && after.trialCap !== c.trialCap) return refuse(copy.makerSettingsTrialLocked);
  const parsed = marketMakerSettingsChangeSchema.safeParse({ action: 'settings', settings: after });
  return parsed.success
    ? { change: parsed.data, issue: null }
    : refuse(copy.makerSettingsInvalidCap);
}

export type ControlDraft =
  | { action: 'settings'; body: ApplyMarketMakerSettingsBody }
  | { action: 'increase'; body: IncreaseMarketMakerBudgetBody }
  | { action: 'stop' | 'resume'; body: SwitchMarketMakerBody };

/** What the dialog sends, by the route of its action. Null while the form is not whole. */
export function controlDraft(
  maker: AdminMarketMaker,
  action: ControlAction,
  form: ControlForm,
  by: string | undefined,
  settingsReview?: SettingsReview,
): ControlDraft | null {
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
    const body = applyMarketMakerSettingsBodySchema.safeParse({ ...base, change }).data;
    return body ? { action, body } : null;
  }
  if (action === 'increase') {
    const change = {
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
    const body = increaseMarketMakerBudgetBodySchema.safeParse({ ...base, change }).data;
    return body ? { action, body } : null;
  }
  const body = switchMarketMakerBodySchema.safeParse({ ...base, change: { action } }).data;
  return body ? { action, body } : null;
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
/** Which 출시 설정 keep a bot from starting again or taking more budget. */
export const makerSettingsMissing = (keys: readonly string[]) =>
  `${copy.makerControlsSettingsMissing} (${settingLabels(keys)})`;
export function controlFailure(error: unknown) {
  if (isForAnotherAccount(error)) return { close: true, message: copy.sessionChanged };
  if (isApiUnreachable(error)) return { close: false, message: copy.errNetwork };
  if (isApiError(error, 'TRANSACTION_BUSY'))
    return { close: false, message: copy.errTransactionBusy };
  if (isApiError(error, 'FORBIDDEN')) return { close: false, message: copy.adminOnly };
  if (isApiError(error, 'UNAUTHENTICATED'))
    return { close: false, message: copy.errUnauthenticated };
  if (isApiError(error, 'MARKET_MAKER_CONTROL_NOT_ALLOWED')) {
    const { reason, keys } = (error.details ?? {}) as { reason?: unknown; keys?: unknown };
    if (reason === 'settings' && Array.isArray(keys) && keys.length > 0) {
      return { close: false, message: makerSettingsMissing(keys.map(String)) };
    }
    const messages: Record<string, string> = {
      not_allocated: copy.marketMakerNotAllocated,
      close_passed: copy.marketMakerClosePassed,
      settings: copy.makerControlsSettingsMissing,
      invalid: copy.makerControlsValues,
      assets: copy.marketMakerFundsInconsistent,
      treasury: copy.treasuryIssueLedgerMismatch,
      stale: copy.makerSwitchChanged,
      unchanged: copy.makerSettingsUnchanged,
      mixed_settings: copy.makerSettingsMixed,
      pause_required: copy.makerSettingsPauseRequired,
      reconciliation: copy.makerSettingsReconciliation,
      trial_locked: copy.makerSettingsTrialLocked,
      insufficient_treasury: copy.makerControlsTreasuryWait,
      allocation_limit: copy.makerControlsAllocationLimit,
      held: copy.makerControlsHeld,
      not_stopped: copy.makerResumeAllNotStopped,
    };
    const message =
      typeof reason === 'string' && Object.hasOwn(messages, reason)
        ? messages[reason]!
        : copy.makerControlsInvalid;
    return { close: false, message };
  }
  return { close: false, message: copy.makerControlsInvalid };
}
