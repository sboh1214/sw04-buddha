import * as z from 'zod';
import { marketMakerSettingsStatusSchema } from './admin-market-maker.js';
import { releaseSettingStatusSchema } from './enums.js';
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

/**
 * `POST /admin/market-makers/resume-all` (전체 봇 다시 켜기), the end of a stop of every bot: puts
 * back the halt ratio the last change to 미정 replaced, or its launch value when there was none.
 * `expectedRevision` is that setting's revision on the admin's screen, which every stop moves, so a
 * stop made since is never undone unseen (`stale`).
 */
export const resumeAllMarketMakersBodySchema = releaseSettingChangeBodySchema
  .pick({ expectedAccountId: true, reason: true, expectedRevision: true })
  .strict()
  .meta({ id: 'ResumeAllMarketMakersBody' });
export type ResumeAllMarketMakersBody = z.infer<typeof resumeAllMarketMakersBodySchema>;

/** The halt ratio in force again, and the required bot settings that still keep bots stopped. */
export const resumeAllMarketMakersResultSchema = z
  .object({
    haltAtBp: z.number().int(),
    status: releaseSettingStatusSchema,
    settings: marketMakerSettingsStatusSchema,
  })
  .strict()
  .meta({ id: 'ResumeAllMarketMakersResult' });
export type ResumeAllMarketMakersResult = z.infer<typeof resumeAllMarketMakersResultSchema>;
