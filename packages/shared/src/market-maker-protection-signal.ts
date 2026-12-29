import * as z from 'zod';

export const MARKET_MAKER_PROTECTION_REASONS = [
  'directional_flow',
  'cumulative_risk',
  'trial_timeout',
] as const;
export const marketMakerProtectionReasonSchema = z
  .enum(MARKET_MAKER_PROTECTION_REASONS)
  .meta({ id: 'MarketMakerProtectionReason' });
export type MarketMakerProtectionReason = z.infer<typeof marketMakerProtectionReasonSchema>;

const quantity = z.string().regex(/^(0|[1-9]\d*)$/);
/** Positive for net YES purchases by the bot. */
const signedQuantity = z.string().regex(/^(0|-?[1-9]\d*)$/);
const bp = z.number().int().min(0).max(10_000);
const seconds = z.number().int().positive();
/** `updated_at` of each release setting the limits were read from, by key. */
const settingVersions = z.record(z.string(), z.iso.datetime());

const flowSignalSchema = z
  .strictObject({
    kind: z.literal('flow'),
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    windowSeconds: seconds,
    totalQty: quantity,
    netQty: signedQuantity,
    biasBp: bp,
    minQty: z.number().int().positive(),
    limitBp: bp,
    settings: settingVersions,
  })
  .meta({ id: 'MarketMakerFlowSignal' });
const lossSignalSchema = z
  .strictObject({
    kind: z.literal('loss'),
    since: z.iso.datetime(),
    to: z.iso.datetime(),
    holdSeconds: seconds,
    lossCoin: quantity,
    limitCoin: quantity,
    settings: settingVersions,
  })
  .meta({ id: 'MarketMakerLossSignal' });
/** The window and limits are the ones the trial's first quote froze. */
const trialSignalSchema = z
  .strictObject({
    kind: z.literal('trial'),
    from: z.iso.datetime(),
    to: z.iso.datetime(),
    windowSeconds: seconds,
    totalQty: quantity,
    netQty: signedQuantity,
    biasBp: bp,
    minQty: z.number().int().positive(),
    limitBp: bp,
    capQty: z.number().int().positive(),
  })
  .meta({ id: 'MarketMakerTrialSignal' });

/**
 * What put a bot into protection, as computed under the market lock: the values, the time they
 * cover and the limits in force then. `flow` and `loss` name the setting versions of the limits.
 */
export const marketMakerProtectionSignalSchema = z.discriminatedUnion('kind', [
  flowSignalSchema,
  lossSignalSchema,
  trialSignalSchema,
]);
export type MarketMakerProtectionSignal = z.infer<typeof marketMakerProtectionSignalSchema>;
/** The values, time and limits without the setting versions: flat, as an alert's parameters are.
 * Reads them back from the parameters of a protection alert, which name the market and event too. */
export const marketMakerSignalFactsSchema = z.discriminatedUnion('kind', [
  flowSignalSchema.omit({ settings: true }).strip(),
  lossSignalSchema.omit({ settings: true }).strip(),
  trialSignalSchema.strip(),
]);
export type MarketMakerSignalFacts = z.infer<typeof marketMakerSignalFactsSchema>;

const count = z.string().regex(/^(0|[1-9]\d*)$/);
/** Entries into protection by reason. */
export const marketMakerProtectionCountsSchema = z
  .strictObject({
    directional_flow: count,
    cumulative_risk: count,
    trial_timeout: count,
  } satisfies Record<MarketMakerProtectionReason, typeof count>)
  .meta({ id: 'MarketMakerProtectionCounts' });
export type MarketMakerProtectionCounts = z.infer<typeof marketMakerProtectionCountsSchema>;

/** The reason each signal records. */
export const MARKET_MAKER_PROTECTION_REASON_OF = {
  flow: 'directional_flow',
  loss: 'cumulative_risk',
  trial: 'trial_timeout',
} as const satisfies Record<MarketMakerProtectionSignal['kind'], MarketMakerProtectionReason>;
