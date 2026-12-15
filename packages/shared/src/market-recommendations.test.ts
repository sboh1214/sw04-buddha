import { describe, expect, it } from 'vitest';
import {
  MARKET_RECOMMENDATION_SLOTS,
  adminMarketRecommendationsQuerySchema,
  updateMarketRecommendationBodySchema,
} from './market-recommendations.js';

const id = '05aa8aa2-260d-4742-ba5a-8f48e5dd258d';
const update = { expectedAccountId: 'admin', expectedPlacementId: null };

describe('market recommendations (#455)', () => {
  it('uses canonical IDs and defaults to 24 hours, with or without a home slot', () => {
    expect(adminMarketRecommendationsQuerySchema.parse({ marketId: id.toUpperCase() })).toEqual({
      marketId: id,
    });
    for (const slot of [null, ...MARKET_RECOMMENDATION_SLOTS]) {
      const parsed = updateMarketRecommendationBodySchema.parse({
        ...update,
        recommendation: { slot },
      });
      expect(parsed.recommendation).toEqual({ slot, durationHours: 24 });
    }
    const release = { ...update, expectedPlacementId: id.toUpperCase(), recommendation: null };
    expect(updateMarketRecommendationBodySchema.parse(release)).toEqual({
      ...release,
      expectedPlacementId: id,
    });
  });

  it('requires the account, revision and action, with integral hours and a single slot', () => {
    for (const body of [
      { expectedAccountId: 'admin', recommendation: null },
      { expectedPlacementId: null, recommendation: null },
      { ...update, expectedAccountId: '', recommendation: null },
      { ...update, expectedPlacementId: 'stale', recommendation: null },
      update,
      ...[0, 4, 1.5, [1, 2], '1'].map((slot) => ({ ...update, recommendation: { slot } })),
      ...[0, 73, 3.5, '24', null].map((durationHours) => ({
        ...update,
        recommendation: { slot: null, durationHours },
      })),
    ])
      expect(updateMarketRecommendationBodySchema.safeParse(body).success).toBe(false);
  });
});
