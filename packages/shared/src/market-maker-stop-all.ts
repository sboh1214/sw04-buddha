import * as z from 'zod';
import { releaseSettingChangeBodySchema } from './release-settings.js';

export const stopAllMarketMakersBodySchema = releaseSettingChangeBodySchema
  .pick({ expectedAccountId: true, reason: true })
  .strict()
  .meta({ id: 'StopAllMarketMakersBody' });
export type StopAllMarketMakersBody = z.infer<typeof stopAllMarketMakersBodySchema>;

export const stopAllMarketMakersResultSchema = z
  .object({
    stoppedMarkets: z.number().int().nonnegative(),
    cancelledOrders: z.number().int().nonnegative(),
    heldMarkets: z.number().int().nonnegative(),
  })
  .strict()
  .meta({ id: 'StopAllMarketMakersResult' });
export type StopAllMarketMakersResult = z.infer<typeof stopAllMarketMakersResultSchema>;
