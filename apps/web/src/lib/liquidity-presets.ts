import {
  changeLiquidityPresetBodySchema,
  liquidityPresetChangedGroup,
  liquidityPresetNameSchema,
  type ChangeLiquidityPresetBody,
  type LiquidityPreset,
  type LiquidityPresetValues,
  type LiquidityPresetRef,
  type MarketLiquiditySettings,
  marketSupplyCapsSchema,
  marketTrialCapSchema,
} from '@buddha/shared';
import { copy } from '@/copy';
import type { ReleaseSetting } from './api';
import {
  LIQUIDITY_FIELDS,
  type LiquidityInitialForm,
  type LiquidityText,
  liquidityDraft,
  liquidityInitialForm,
} from './market-liquidity';

export const presetRef = ({ id, version }: LiquidityPresetRef): LiquidityPresetRef => ({
  id,
  version,
});

/** GET includes immutable history. The latest version alone governs availability. */
export function presetHeads(rows: readonly LiquidityPreset[]) {
  const byId = new Map<string, LiquidityPreset>();
  for (const row of rows) {
    if ((byId.get(row.id)?.version ?? 0) < row.version) byId.set(row.id, row);
  }
  return [...byId.values()];
}

export function presetTexts(settings: LiquidityPresetValues): LiquidityText {
  return {
    budgetCoin: settings.budgetCoin ?? '',
    maxLossCoin: settings.maxLossCoin ?? '',
    b: String(settings.b ?? ''),
    quantity: String(settings.quantity ?? ''),
    levels: String(settings.levels ?? ''),
    safetyTicks: String(settings.safetyTicks ?? ''),
  };
}

// The two reads may have straddled a release edit. Only label values whose
// status was read for that exact standard, never for a custom preset.
export function presetForm(
  row: LiquidityPreset,
  defaults?: readonly ReleaseSetting[],
): LiquidityInitialForm {
  const text = presetTexts(row.settings);
  const sources: LiquidityInitialForm['sources'] = {};
  if (row.standard && defaults) {
    const form = liquidityInitialForm(null, defaults);
    for (const field of LIQUIDITY_FIELDS) {
      const status = form.sources[field];
      if (status && form.text[field] === text[field]) sources[field] = status;
    }
  }
  return { text, sources };
}

export function presetDifferences(
  preset: LiquidityPreset | undefined,
  settings: MarketLiquiditySettings | null,
) {
  if (!preset || !settings) return [];
  return LIQUIDITY_FIELDS.filter(
    (field) => preset.settings[field] !== null && preset.settings[field] !== settings[field],
  );
}

export function presetCapsText({ supplyCaps, trialCap }: LiquidityPresetValues) {
  return {
    increaseQty: String(supplyCaps?.increaseQty ?? ''),
    decreaseQty: String(supplyCaps?.decreaseQty ?? ''),
    trialCap: String(trialCap ?? ''),
  };
}

export function parsePresetCaps(input: ReturnType<typeof presetCapsText>) {
  function qty(raw: string) {
    const value = raw.trim();
    return value === '' ? null : /^\d+$/.test(value) ? Number(value) : NaN;
  }
  const increaseQty = qty(input.increaseQty);
  const decreaseQty = qty(input.decreaseQty);
  const caps = marketSupplyCapsSchema.safeParse(
    increaseQty === null && decreaseQty === null ? null : { increaseQty, decreaseQty },
  );
  const trial = marketTrialCapSchema.safeParse(qty(input.trialCap));
  if (!caps.success || !trial.success) return null;
  return { supplyCaps: caps.data, trialCap: trial.data };
}

export function presetChangeDraft({
  action,
  base,
  operator,
  heads,
  name,
  text,
  capText,
  reason,
}: {
  action: ChangeLiquidityPresetBody['action'];
  base: LiquidityPreset;
  operator: string;
  heads: readonly LiquidityPreset[];
  name: string;
  text: LiquidityText;
  capText: ReturnType<typeof presetCapsText>;
  reason: string;
}) {
  const draft = liquidityDraft(text, reason, null);
  const parsedCaps = parsePresetCaps(capText);
  const settings = draft.settings && parsedCaps && { ...draft.settings, ...parsedCaps };
  const group =
    action === 'revise' && settings && liquidityPresetChangedGroup(base.settings, settings);
  const head = heads.find((row) => row.id === base.id);
  // Create copies initial values, then submits an independent draft with no base revision.
  const stale =
    action !== 'create' &&
    (!head || head.version !== base.version || head.archived || head.standard);
  const normalizedName = name.normalize('NFC').trim();
  const nameError =
    action !== 'create'
      ? null
      : heads.some((row) => row.name === normalizedName)
        ? copy.liquidityPresetNameDuplicate
        : !liquidityPresetNameSchema.safeParse(name).success
          ? copy.liquidityPresetNameFormat
          : null;
  const parsed = changeLiquidityPresetBodySchema.safeParse({
    action,
    reason,
    expectedAccountId: operator,
    ...(action === 'create' ? { name } : presetRef(base)),
    ...(action === 'archive' ? {} : { settings }),
  });

  const refusal = stale
    ? copy.liquidityPresetStale
    : group === 'mixed'
      ? copy.liquidityPresetMixed
      : group === 'unchanged'
        ? copy.liquidityPresetSame
        : null;
  return {
    draft,
    stale,
    refusal,
    nameError,
    capsInvalid: !parsedCaps,
    body: !nameError && !refusal && parsed.success ? parsed.data : null,
  };
}
