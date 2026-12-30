import * as z from 'zod';
import { marketMakerProtectionCountsSchema } from './market-maker-protection-signal.js';

const count = z.string().regex(/^(0|[1-9]\d*)$/);
const ratio = count.nullable();

/** Admin-only, opening-to-observation totals. No personal history or automatic control. */
export const marketMakerPeriodMetricsSchema = z
  .object({
    window: z.object({ from: z.iso.datetime().nullable(), to: z.iso.datetime() }),
    activity: z.object({
      basis: z.literal('recorded_orders'),
      /** Unavailable before the market opens. */
      coverage: z.enum(['complete', 'unavailable']),
      bot: z.object({ postedQty: count, filledQty: count, fillBp: ratio }).nullable(),
      humanIoc: z.object({ orders: count, filledOrders: count, fillBp: ratio }).nullable(),
      /** Member orders that did not fill at once, by why. */
      humanUnfilled: z
        .object({
          /** Rejected for too little Coin or too few contracts. */
          assets: count,
          /** Rejected with no quote to trade with. */
          noQuote: count,
          /** Rejected because every quote was outside the price limit. */
          priceLimit: count,
          /** Filled in part, the rest cancelled for lack of depth. */
          iocRemainder: count,
        })
        .nullable(),
    }),
    protection: z.object({
      entries: marketMakerProtectionCountsSchema,
      trials: count,
      /** Trials that ended back in protection before they were expanded. */
      failedTrials: count,
      /** `directional_flow` entries whose following trial passed: alarms on normal flow. */
      falseAlarms: count,
    }),
    supply: z.object({
      basis: z.literal('posted_book'),
      coverage: z.enum(['complete', 'partial', 'unavailable']),
      observedFrom: z.iso.datetime().nullable(),
      observedTo: z.iso.datetime().nullable(),
      openMs: count.nullable(),
      botGapMs: count.nullable(),
      combinedGapMs: count.nullable(),
    }),
  })
  .meta({ id: 'MarketMakerPeriodMetrics' });
export type MarketMakerPeriodMetrics = z.infer<typeof marketMakerPeriodMetricsSchema>;
