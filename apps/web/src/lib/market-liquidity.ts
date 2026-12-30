import {
  type LiquidityPreset,
  type LiquidityPresetRef,
  type MarketLiquiditySettings,
  type MarketStatus,
  type MarketSupplyCaps,
  marketLiquiditySettingsInputSchema,
  MARKET_LIQUIDITY_DEFAULT_SETTINGS,
  type ReleaseSettingStatus,
} from '@buddha/shared';
import { copy } from '@/copy';
import { type ReleaseSetting, isApiError, validationMessage, validationPath } from './api';
import { type ReviewFailure, reviewFailure, reviewReasonDraft } from './market-review';

export const LIQUIDITY_FIELDS = [
  'budgetCoin',
  'maxLossCoin',
  'b',
  'quantity',
  'safetyTicks',
] as const satisfies readonly (keyof MarketLiquiditySettings)[];
export type LiquidityField = (typeof LIQUIDITY_FIELDS)[number];
export type LiquidityText = Record<LiquidityField, string>;
export interface LiquidityInitialForm {
  text: LiquidityText;
  sources: Partial<Record<LiquidityField, Exclude<ReleaseSettingStatus, 'undecided'>>>;
}

/** Valid explicit suggestions only. This never creates a version or fills a missing value. */
export function liquidityInitialForm(
  current: MarketLiquiditySettings | null,
  defaults: readonly ReleaseSetting[],
): LiquidityInitialForm {
  const form: LiquidityInitialForm = { text: liquidityTexts(current), sources: {} };
  if (current !== null) return form;
  for (const field of LIQUIDITY_FIELDS) {
    const definition = MARKET_LIQUIDITY_DEFAULT_SETTINGS[field];
    const row = defaults.find(({ key }) => key === definition.key);
    if (row === undefined || row.status === 'undecided') continue;
    const parsed = definition.schema.safeParse(row.value);
    if (!parsed.success) continue;
    form.text[field] = String(parsed.data);
    form.sources[field] = row.status;
  }
  return form;
}

export const LIQUIDITY_LABEL: Record<LiquidityField, string> = {
  budgetCoin: copy.marketLiquidityBudget,
  maxLossCoin: copy.marketLiquidityMaxLoss,
  b: copy.marketLiquidityB,
  quantity: copy.marketLiquidityQuantity,
  safetyTicks: copy.marketLiquiditySafety,
};
export const LIQUIDITY_HINT: Record<LiquidityField, string> = {
  budgetCoin: copy.marketLiquidityBudgetHint,
  maxLossCoin: copy.marketLiquidityMaxLossHint,
  b: copy.marketLiquidityBHint,
  quantity: copy.marketLiquidityQuantityHint,
  safetyTicks: copy.marketLiquiditySafetyHint,
};
export const LIQUIDITY_ERROR: Record<LiquidityField, string> = {
  budgetCoin: copy.errMarketLiquidityCoin,
  maxLossCoin: copy.errMarketLiquidityMaxLoss,
  b: copy.errMarketLiquidityB,
  quantity: copy.errMarketLiquidityPositiveInteger,
  safetyTicks: copy.errMarketLiquiditySafety,
};

/**
 * Whether the settings are saved in this status: a draft, a market in review (each save a new
 * version, which the approval names) or SCHEDULED (#404, M15-D10: the save releases the approval
 * and sends the market back to review).
 */
export function canEditLiquidity(status: MarketStatus): boolean {
  return status === 'draft' || status === 'review' || status === 'scheduled';
}

/** Coin stays decimal text, including values beyond Number's exact integer range. */
export function liquidityTexts(settings: MarketLiquiditySettings | null): LiquidityText {
  return {
    budgetCoin: settings?.budgetCoin ?? '',
    maxLossCoin: settings?.maxLossCoin ?? '',
    b: settings === null ? '' : String(settings.b),
    quantity: settings === null ? '' : String(settings.quantity),
    safetyTicks: settings === null ? '' : String(settings.safetyTicks),
  };
}

/**
 * 공급 상한 as the admin reads it (#411, ADR-0235): both caps, or 미정 on a preset without them.
 * The risk-increasing one is what the bot uses, min(increase cap, 기본 물량 `quantity`)
 * (ADR-0215 I-4 4), with the recorded cap named when the 기본 물량 is below it.
 */
export function supplyCapsText(caps: MarketSupplyCaps | null, quantity: number): string {
  if (caps === null) return copy.liquidityPresetUnset;
  const count = (n: number) => n.toLocaleString('ko-KR');
  const text = copy.marketLiquiditySupplyCapsValue
    .replace('{increase}', count(Math.min(caps.increaseQty, quantity)))
    .replace('{decrease}', count(caps.decreaseQty));
  if (caps.increaseQty <= quantity) return text;
  return `${text} ${copy.marketLiquiditySupplyCapsBaseBound.replace('{cap}', count(caps.increaseQty))}`;
}

export function trialCapText(cap: number | null): string {
  return cap === null
    ? copy.liquidityPresetUnset
    : copy.marketLiquidityTrialCapValue.replace('{qty}', cap.toLocaleString('ko-KR'));
}

/** The chosen preset as a save pins it: its revision and the caps the new version takes. */
export type LiquidityPresetChoice = LiquidityPresetRef & {
  settings: Pick<LiquidityPreset['settings'], 'supplyCaps' | 'trialCap'>;
};

/**
 * The dialog's settings and reason against the current version: `unchanged` when the settings, the
 * preset and the caps it gives are the current version's. A preset with a cap still 미정 gives no
 * version (`capsUndecided`), as the server refuses it.
 */
export function liquidityDraft(
  text: LiquidityText,
  reasonText: string,
  current:
    | (MarketLiquiditySettings & {
        supplyCaps: MarketSupplyCaps;
        trialCap: number;
        preset: LiquidityPresetRef;
      })
    | null,
  preset?: LiquidityPresetChoice,
): {
  settings: MarketLiquiditySettings | null;
  reason: string;
  reasonError: string | null;
  errors: Partial<Record<LiquidityField, string>>;
  unchanged: boolean;
  capsUndecided: boolean;
  ready: boolean;
} {
  const errors: Partial<Record<LiquidityField, string>> = {};
  const values: Record<LiquidityField, string | number> = { ...text };
  for (const field of LIQUIDITY_FIELDS) {
    const value = text[field].trim();
    // A blank field is not ready, but is not an error before the operator starts typing.
    // String(b) uses an exponent for valid very small/large values. Those saved values must
    // round-trip when another field changes; Coin and quote counts remain integer text.
    const validText = (field === 'b' ? /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/ : /^\d+$/).test(
      value,
    );
    values[field] =
      field === 'budgetCoin' || field === 'maxLossCoin'
        ? value
        : validText
          ? Number(value)
          : Number.NaN;
    if (value !== '' && !validText) errors[field] = LIQUIDITY_ERROR[field];
  }
  const parsed = marketLiquiditySettingsInputSchema.safeParse(values);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = LIQUIDITY_FIELDS.find((name) => name === issue.path[0]);
      if (field && text[field].trim() !== '') errors[field] = LIQUIDITY_ERROR[field];
    }
  }
  const settings: MarketLiquiditySettings | null =
    parsed.success && Object.keys(errors).length === 0
      ? {
          ...parsed.data,
          budgetCoin: parsed.data.budgetCoin.toString(),
          maxLossCoin: parsed.data.maxLossCoin.toString(),
        }
      : null;
  const { reason, error: reasonError } = reviewReasonDraft(reasonText);
  const caps = preset?.settings;
  const capsUndecided = caps !== undefined && (caps.supplyCaps === null || caps.trialCap === null);
  const unchanged =
    settings !== null &&
    current !== null &&
    LIQUIDITY_FIELDS.every((field) => settings[field] === current[field]) &&
    (preset === undefined ||
      (preset.id === current.preset.id &&
        preset.version === current.preset.version &&
        caps?.trialCap === current.trialCap &&
        caps.supplyCaps?.increaseQty === current.supplyCaps.increaseQty &&
        caps.supplyCaps.decreaseQty === current.supplyCaps.decreaseQty));
  return {
    settings,
    reason,
    reasonError,
    errors,
    unchanged,
    capsUndecided,
    ready: settings !== null && reasonError === null && !unchanged && !capsUndecided,
  };
}

/**
 * Whether the market moved under an open dialog: its status is not the one the dialog opened on,
 * it takes no settings now, or its version is not the one the dialog edits. Any status change is
 * stale (#404, ADR-0226 I-10): a dialog read in review never releases an approval another admin
 * gave meanwhile — the server refuses that save on `releaseApproval` too, which only a dialog
 * opened on a 개장 예정 market sends (`liquidityReleasesApproval`).
 */
export function liquidityVersionChanged(
  openedStatus: MarketStatus,
  status: MarketStatus,
  currentVersion: number | null,
  baseVersion: number | null,
): boolean {
  return status !== openedStatus || !canEditLiquidity(status) || currentVersion !== baseVersion;
}

/**
 * Whether a save from a dialog opened in `openedStatus` releases the approval — the body's
 * `releaseApproval` (#404, ADR-0226 I-10): a dialog opened on an approved 개장 예정 market, which
 * says so above its fields (`marketLiquidityScheduledNote`).
 */
export function liquidityReleasesApproval(openedStatus: MarketStatus): boolean {
  return openedStatus === 'scheduled';
}

export type LiquidityFailure =
  | { kind: 'field'; field: LiquidityField | 'reason'; message: string; refresh: boolean }
  | Exclude<ReviewFailure, { kind: 'field' }>;

export function liquidityFailure(error: unknown): LiquidityFailure {
  if (isApiError(error, 'VALIDATION_ERROR')) {
    const path = validationPath(error);
    // #404 (ADR-0226 I-10): the market was approved after the dialog read it in review.
    if (path?.[0] === 'baseVersion' || path?.[0] === 'releaseApproval') {
      return { kind: 'alert', message: copy.marketLiquidityStale, refresh: true };
    }
    if (path?.[0] === 'preset') {
      const undecided = validationMessage(error) === 'caps_undecided';
      return {
        kind: 'alert',
        message: undecided ? copy.marketLiquidityCapsUndecided : copy.liquidityPresetStale,
        refresh: true,
      };
    }
    if (path?.[0] === 'settings') {
      const field = LIQUIDITY_FIELDS.find((name) => name === path[1]);
      if (field) return { kind: 'field', field, message: LIQUIDITY_ERROR[field], refresh: false };
      if (validationMessage(error) === 'unchanged') {
        return { kind: 'alert', message: copy.marketLiquidityUnchanged, refresh: true };
      }
    }
  }
  const failure = reviewFailure(error);
  if (failure.kind !== 'field') return failure;
  if (failure.field === 'reason') return { ...failure, field: 'reason' };
  return { kind: 'alert', message: failure.message, refresh: failure.refresh };
}
