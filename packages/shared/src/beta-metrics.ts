import * as z from 'zod';
import { marketMakerProtectionCountsSchema } from './market-maker-protection-signal.js';

const period = z.enum(['day', 'week']);
// A second regex on z.iso.date() exports two string schemas in allOf.
// Keep calendar validation and publish the year range on one date schema.
const supportedDate = /^(?:19|20)\d{2}-\d{2}-\d{2}$/;
const day = z.iso
  .date()
  .refine((value) => supportedDate.test(value))
  .meta({ pattern: supportedDate.source });
const count = z.string().regex(/^(0|[1-9]\d*)$/);

export const adminBetaMetricsQuerySchema = z.strictObject({
  date: day.optional(),
  period: period.optional(),
});
export type AdminBetaMetricsQuery = z.infer<typeof adminBetaMetricsQuerySchema>;

// No per-user, market or sample data. Totals travel as strings so even a
// week's aggregate keeps exact Coin, contract and duration arithmetic.
const latencySummary = z.strictObject({
  count: z.int().positive(),
  p95Ms: z.int().nonnegative(),
  maxMs: z.int().nonnegative(),
});
export const betaScreenSummarySchema = z.strictObject({
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  createdAt: z.iso.datetime(),
  passed: z.boolean(),
  mobile: latencySummary.nullable(),
  desktop: latencySummary.nullable(),
});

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
  quality: z.strictObject({
    generation: z.strictObject({
      attempts: count,
      succeeded: count,
      duplicates: count,
      editedDrafts: count,
      edits: count,
      changedItems: count,
    }),
    timedQuotes: count,
    expiredWithoutRenewal: count,
    botQuotes: count,
    protectionEntries: marketMakerProtectionCountsSchema,
    trialApprovals: count,
    expandedTrials: count,
    /** Trials approved in the period that ended back in protection before they were expanded. */
    failedTrials: count,
    /** `directional_flow` entries whose following trial passed: alarms on normal flow. */
    falseAlarms: count,
  }),
  latency: z.strictObject({
    trade: latencySummary.nullable(),
    cancel: latencySummary.nullable(),
    screen: betaScreenSummarySchema.nullable(),
  }),
  risk: z.strictObject({
    observations: count,
    missed: count,
    maxHeldLossCoin: count.nullable(),
    maxReservedLossCoin: count.nullable(),
    /** Markets whose held worst loss grew without reaching the cumulative-risk limit. */
    slowLossMarkets: count,
  }),
});
export type AdminBetaMetrics = z.infer<typeof adminBetaMetricsSchema>;
