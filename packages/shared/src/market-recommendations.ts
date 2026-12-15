import * as z from 'zod';
import { uuidSchema } from './api/uuid.js';
import { expectedAccountIdSchema } from './expected-account.js';

/** M15-D28 (#455). A recommendation can exist without a home-page slot. */
export const MARKET_RECOMMENDATION_DEFAULT_HOURS = 24;
export const MARKET_RECOMMENDATION_MAX_HOURS = 72;
export const MARKET_RECOMMENDATION_SLOTS = [1, 2, 3] as const;
const slot = z.int().min(1).max(MARKET_RECOMMENDATION_SLOTS.length);

export const adminMarketRecommendationsQuerySchema = z.object({ marketId: uuidSchema });
export type AdminMarketRecommendationsQuery = z.infer<typeof adminMarketRecommendationsQuerySchema>;

/**
 * One market and the currently occupied slots, including its own when placed.
 * The id changes on every assignment. An expired assignment is absent.
 */
export const adminMarketRecommendationsSchema = z
  .object({
    marketId: uuidSchema,
    asOf: z.iso.datetime(),
    selected: z
      .object({
        id: uuidSchema,
        slot: slot.nullable(),
        startsAt: z.iso.datetime(),
        expiresAt: z.iso.datetime(),
      })
      .nullable(),
    slots: z
      .array(
        z.object({
          slot,
          marketId: uuidSchema,
          title: z.string(),
          expiresAt: z.iso.datetime(),
        }),
      )
      .max(MARKET_RECOMMENDATION_SLOTS.length),
  })
  .meta({ id: 'AdminMarketRecommendations' });
export type AdminMarketRecommendations = z.infer<typeof adminMarketRecommendationsSchema>;

/**
 * A null recommendation clears the current assignment. An object starts
 * a new period, with a null slot for a recommendation on the card alone.
 */
export const updateMarketRecommendationBodySchema = z
  .object({
    expectedAccountId: expectedAccountIdSchema,
    expectedPlacementId: uuidSchema.nullable(),
    recommendation: z
      .object({
        durationHours: z
          .int()
          .min(1)
          .max(MARKET_RECOMMENDATION_MAX_HOURS)
          .default(MARKET_RECOMMENDATION_DEFAULT_HOURS),
        slot: slot.nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'UpdateMarketRecommendationBody' });
export type UpdateMarketRecommendationBody = z.input<typeof updateMarketRecommendationBodySchema>;
export type ParsedUpdateMarketRecommendationBody = z.output<
  typeof updateMarketRecommendationBodySchema
>;
