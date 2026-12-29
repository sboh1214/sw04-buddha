import * as z from 'zod';
import { adminMarketMakerOperationSchema } from './admin-market-maker.js';
import { coinAmountSchema } from './api/coin-amount.js';
import { marketStatusSchema, releaseSettingStatusSchema, marketResultSchema } from './enums.js';
import { cursorQuerySchema } from './api/pagination.js';
import { adminTreasurySchema } from './treasury.js';
import { marketMakerPeriodMetricsSchema } from './market-maker-period-metrics.js';

/** Counts, quantities and ratios can outgrow the JSON safe-integer range, just like capital. */
const count = z.string().regex(/^(0|[1-9]\d*)$/);
const pnlByResult = z.object({
  YES: coinAmountSchema,
  NO: coinAmountSchema,
  VOID: coinAmountSchema,
});
const unavailable = z.object({ kind: z.enum(['unavailable', 'inconsistent']), reason: z.string() });
const quote = z.object({ priceCoin: z.number().int().min(1).max(99), qty: count }).nullable();
const bestQuotes = z.object({ bid: quote, ask: quote });
/** The ratios at which planned loss reduces and halts the bot; null with an incomplete or invalid
 * set of bot settings. */
const stageLimits = z
  .object({ reduceAtBp: z.number().int(), haltAtBp: z.number().int() })
  .nullable();
const readyRisk = z.object({
  kind: z.literal('ready'),
  assets: z.object({
    coin: count,
    availableCoin: count,
    lockedCoin: count,
    yesQty: count,
    noQty: count,
    yesLockedQty: count,
    noLockedQty: count,
  }),
  /** NO minus YES contracts, the curve's position. */
  qDiff: z.string().regex(/^(0|-?[1-9]\d*)$/),
  /** The YES price of the bot's curve at `qDiff`, in Coin. Not a trade price. */
  referencePriceCoin: z.number().min(0).max(100),
  /** What the pairs the bot still holds would return at any result. */
  pairCollateralCoin: count,
  capital: z.object({ investedCoin: count, recoveredCoin: count }),
  maxLossCoin: count,
  worstLossCoin: count,
  reservedWorstLossCoin: count,
  /** The worst loss if the whole unscaled plan filled: it decides the stage (#412). Both are null
   * while a bot setting is missing or invalid, and outside trading. */
  plannedWorstLossCoin: count.nullable(),
  /** Held worst loss against the market's limit. */
  utilizationBp: count,
  stage: z.enum(['normal', 'reduce', 'halt']).nullable(),
  stageStatus: z.enum(['ready', 'undecided', 'invalid']),
  pnl: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('scenarios'),
      holdings: pnlByResult,
      reserved: pnlByResult,
      provisionalResult: marketResultSchema.nullable(),
    }),
    z.object({
      kind: z.literal('actual'),
      amountCoin: coinAmountSchema,
      reason: z.enum(['paid', 'cancelled']),
      result: marketResultSchema.nullable(),
    }),
  ]),
});
const levels = z.array(z.object({ priceCoin: z.number().int().min(1).max(99), qty: count }));
const contractDepth = z.object({ bids: levels, asks: levels });
const depth = z.object({ YES: contractDepth, NO: contractDepth });
const concentrationSide = z.object({
  totalQty: count,
  topQty: count.nullable(),
  topShareBp: count.nullable(),
  holders: z
    .array(
      z.object({
        userId: z.string(),
        nickname: z.string().nullable(),
        qty: count,
        shareBp: count,
      }),
    )
    .nullable(),
});

/** Admin-only current and cumulative observations; never automatic control or alerts. */
export const adminMarketMakerMetricsSchema = z
  .object({
    marketId: z.uuid(),
    operation: adminMarketMakerOperationSchema,
    /** The control generation `operation` was read at; null before the bot's first run. */
    operationControlGeneration: count.nullable(),
    title: z.string(),
    status: marketStatusSchema,
    asOf: z.iso.datetime(),
    configVersion: z.number().int().positive().nullable(),
    openedVersion: z.number().int().positive().nullable(),
    risk: z.union([readyRisk, unavailable]),
    stageLimits,
    /** The bot's best live bid and ask of each contract. */
    bestQuotes: z.object({ YES: bestQuotes, NO: bestQuotes }),
    /** The last fill with the bot in it. */
    lastFill: z.object({ id: count, at: z.iso.datetime() }).nullable(),
    depth: z.object({ bot: depth, human: depth }),
    period: marketMakerPeriodMetricsSchema,
    concentration: z.object({
      setting: z.object({
        key: z.string(),
        status: releaseSettingStatusSchema,
        value: z.number().int().positive().nullable(),
      }),
      YES: concentrationSide,
      NO: concentrationSide,
    }),
  })
  .meta({ id: 'AdminMarketMakerMetrics' });
export type AdminMarketMakerMetrics = z.infer<typeof adminMarketMakerMetricsSchema>;

export const adminMarketMakerMetricsListItemSchema = adminMarketMakerMetricsSchema
  .omit({ depth: true, concentration: true, period: true })
  .extend({
    /** DB time is before close, with the market open or paused. */
    controlWindowOpen: z.boolean(),
    /** Each live maker order counted once, even if it also quotes the opposite contract. */
    botOrders: z.object({ count, remainingQty: count }),
    runtime: z
      .object({
        /** Every console action pins this generation. */
        controlGeneration: count,
        desiredEnabled: z.boolean(),
        state: z.enum(['ready', 'waiting', 'stopped', 'error']),
        reason: z.string().nullable(),
      })
      .nullable(),
  })
  .meta({ id: 'AdminMarketMakerMetricsListItem' });
export type AdminMarketMakerMetricsListItem = z.infer<typeof adminMarketMakerMetricsListItemSchema>;
export const listMarketMakerMetricsQuerySchema = cursorQuerySchema
  .extend({})
  .meta({ id: 'ListMarketMakerMetricsQuery' });
export type ListMarketMakerMetricsQuery = z.infer<typeof listMarketMakerMetricsQuerySchema>;

const cap = z
  .string()
  .regex(/^[1-9]\d*$/)
  .nullable();
const limitReading = z.object({
  /** A lower bound while an account cannot be valued. */
  used: count,
  complete: z.boolean(),
  cap,
  status: releaseSettingStatusSchema,
});

/** All funded markets, terminal ones included; never a page subtotal. */
export const adminMarketMakerMetricsOverviewSchema = z
  .object({
    asOf: z.iso.datetime(),
    scope: z.literal('funded_markets'),
    marketCount: count,
    readyCount: count,
    complete: z.boolean(),
    treasury: adminTreasurySchema,
    /** #428. Current admission scopes differ from the historical metrics below. */
    limits: z.object({
      fundedMarkets: limitReading,
      allocatedCoin: limitReading,
      reservedLossCoin: limitReading,
      lossBudgetCoin: limitReading.extend({
        realizedCoin: count,
        reservedCoin: count,
        /** The stop survives unsetting the budget. */
        stopped: z.boolean(),
        stoppedBudgetCoin: cap,
      }),
    }),
    totals: z.object({
      worstLossCoin: count,
      reservedWorstLossCoin: count,
      maxLossCoin: count,
      investedCoin: count,
      recoveredCoin: count,
      fundsCoin: count,
    }),
    missing: z.array(
      z.object({
        marketId: z.uuid(),
        kind: z.enum(['unavailable', 'inconsistent']),
        reason: z.string(),
      }),
    ),
  })
  .meta({ id: 'AdminMarketMakerMetricsOverview' });
export type AdminMarketMakerMetricsOverview = z.infer<typeof adminMarketMakerMetricsOverviewSchema>;
