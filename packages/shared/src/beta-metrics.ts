import * as z from 'zod';

const period = z.enum(['day', 'week']);
const day = z.iso
  .date()
  .min(10)
  .regex(/^(?:19|20)\d\d-/);
const count = z.string().regex(/^(0|[1-9]\d*)$/);

export const adminBetaMetricsQuerySchema = z.strictObject({
  date: day.optional(),
  period: period.optional(),
});
export type AdminBetaMetricsQuery = z.infer<typeof adminBetaMetricsQuerySchema>;

// No per-user, market or sample data. Totals travel as strings so even a
// week's aggregate keeps exact Coin, contract and duration arithmetic.
export const adminBetaMetricsSchema = z.strictObject({
  period,
  date: day,
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  asOf: z.iso.datetime(),
  activity: z.strictObject({
    botPostedQty: count,
    botFilledQty: count,
    memberSellQty: count,
    memberSoldQty: count,
    openMs: count,
    twoSidedMs: count,
    botTwoSidedMs: count,
    approvalCount: count,
    approvalMs: count,
    assetMismatches: count,
    collateralMismatches: count,
    settlementMismatches: count,
  }),
  risk: z.strictObject({
    observations: count,
    missed: count,
    maxHeldLossCoin: count.nullable(),
    maxReservedLossCoin: count.nullable(),
  }),
});
export type AdminBetaMetrics = z.infer<typeof adminBetaMetricsSchema>;
