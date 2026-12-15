import {
  marketLiquiditySettingsInputSchema,
  type LiquidityPresetRef,
  type MarketLiquidityRefusal,
  type MarketLiquiditySettingsInput,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type * as schema from './schema/index.js';
import { resolveLiquidityPreset, STANDARD_LIQUIDITY_PRESET_ID } from './liquidity-presets.js';
import { marketLiquidityVersions, markets, profiles } from './schema/index.js';
import {
  clockTimestamp,
  lockAdminRoles,
  lockMarket,
  type StatementExecutor,
} from './tx-helpers.js';

type Reader = Pick<NodePgDatabase<typeof schema>, 'select'>;
type Writer = Pick<NodePgDatabase<typeof schema>, 'select' | 'insert' | 'update'> &
  StatementExecutor;
export type MarketLiquidityVersionRow = typeof marketLiquidityVersions.$inferSelect;

export class MarketLiquidityError extends Error {
  readonly code: MarketLiquidityRefusal;
  constructor(code: MarketLiquidityRefusal) {
    super(`Market liquidity change refused: ${code}`);
    this.name = 'MarketLiquidityError';
    this.code = code;
  }
}

/** SELECT-only current settings, also usable in a REPEATABLE READ / READ ONLY preview. */
export async function readMarketMakerConfig(
  reader: Reader,
  marketId: string,
): Promise<MarketLiquidityVersionRow | null> {
  const [row] = await reader
    .select({ config: marketLiquidityVersions })
    .from(markets)
    .innerJoin(
      marketLiquidityVersions,
      and(
        eq(marketLiquidityVersions.marketId, markets.id),
        eq(marketLiquidityVersions.version, markets.currentLiquidityVersion),
      ),
    )
    .where(eq(markets.id, marketId));
  return row?.config ?? null;
}

export async function readMarketLiquidityHistory(
  reader: Reader,
  marketId: string,
): Promise<MarketLiquidityVersionRow[]> {
  return reader
    .select()
    .from(marketLiquidityVersions)
    .where(eq(marketLiquidityVersions.marketId, marketId))
    .orderBy(desc(marketLiquidityVersions.version));
}

/**
 * Market → roles; no asset locks or Coin transfers. Caller owns the transaction and audit. A new
 * liquidity version — the bot's settings and its budget — is a new 내용 버전 too (#399, ADR-0220:
 * `content_version` one up in the same UPDATE), which the caller's record names. A draft or a
 * market in REVIEW takes one (#404, ADR-0226; M15-D10 — migration 0093 admits REVIEW beside the
 * draft): an approved SCHEDULED market is first released to REVIEW by the caller, in the same
 * transaction, and any other status is `non_draft`. The version's 'M15 운영 규칙' 표시 is chosen here
 * only (#410, ADR-0232): an OPEN market's control version carries its current one (migration 0097).
 * Every new version pins a preset (#427). A caller without a selector uses
 * the current standard unless the market already names a custom preset.
 * The marked version copies the selected pair and trial cap independently.
 */
export async function setMarketLiquidity(
  tx: Writer,
  input: {
    marketId: string;
    actorId: string;
    settings: MarketLiquiditySettingsInput;
    /**
     * The version's 'M15 운영 규칙' 표시 (#410, ADR-0232): the admin's choice. Absent, a later version
     * keeps the current one's and a first version is unmarked (today's rules) — so a caller that
     * does not know the field neither adds nor drops it (ADR-0232 I-2). A version that changes only
     * this is a new version too.
     */
    m15Rules?: boolean;
    preset?: LiquidityPresetRef;
    baseVersion: number | null;
    reason: string;
    /** Retained for existing callers. Migration 0125 records the standard on release changes. */
    registry?: ReleaseSettingsRegistry;
  },
): Promise<MarketLiquidityVersionRow> {
  const settings = marketLiquiditySettingsInputSchema.parse({
    ...input.settings,
    budgetCoin: input.settings.budgetCoin.toString(),
    maxLossCoin: input.settings.maxLossCoin.toString(),
  });
  await lockMarket(tx, input.marketId);
  const [market] = await tx
    .select()
    .from(markets)
    .where(eq(markets.id, input.marketId))
    .for('update');
  if (!market) throw new MarketLiquidityError('not_found');
  await lockAdminRoles(tx, 'shared');
  const [actor] = await tx
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.userId, input.actorId));
  if (actor?.role !== 'admin') throw new MarketLiquidityError('forbidden');
  if (
    (market.status !== 'draft' && market.status !== 'review') ||
    market.openedLiquidityVersion !== null
  )
    throw new MarketLiquidityError('non_draft');
  if (market.currentLiquidityVersion !== input.baseVersion) throw new MarketLiquidityError('stale');
  const current = await readMarketMakerConfig(tx, input.marketId);
  const m15Rules = input.m15Rules ?? current?.m15Rules ?? false;
  // An older form cannot silently switch a custom market to the standard
  // or pick up a newer revision. A stale or archived selection must be
  // replaced explicitly, just as in the current admin screen.
  const inherited =
    current?.presetId && current.presetId !== STANDARD_LIQUIDITY_PRESET_ID && current.presetVersion
      ? { id: current.presetId, version: current.presetVersion }
      : undefined;
  const preset = await resolveLiquidityPreset(tx, input.preset ?? inherited);
  const { supplyCaps: caps, trialCap } = m15Rules
    ? preset.settings
    : { supplyCaps: null, trialCap: null };
  const supplyIncreaseCap = caps?.increaseQty ?? null;
  const supplyDecreaseCap = caps?.decreaseQty ?? null;
  // A version that would record other caps is a new one, the six values and the marker kept.
  if (
    current &&
    (!input.preset ||
      (current.presetId === preset.id && current.presetVersion === preset.version)) &&
    current.m15Rules === m15Rules &&
    current.supplyIncreaseCap === supplyIncreaseCap &&
    current.supplyDecreaseCap === supplyDecreaseCap &&
    current.trialCap === trialCap &&
    (Object.keys(settings) as (keyof typeof settings)[]).every(
      (key) => current[key] === settings[key],
    )
  )
    throw new MarketLiquidityError('unchanged');
  const now = await clockTimestamp(tx);
  const [row] = await tx
    .insert(marketLiquidityVersions)
    .values({
      marketId: input.marketId,
      version: (market.currentLiquidityVersion ?? 0) + 1,
      ...settings,
      presetId: preset.id,
      presetVersion: preset.version,
      m15Rules,
      supplyIncreaseCap,
      supplyDecreaseCap,
      trialCap,
      reason: input.reason,
      createdBy: input.actorId,
      createdAt: now,
    })
    .returning();
  if (!row) throw new Error('Liquidity version insert returned no row');
  await tx
    .update(markets)
    .set({
      currentLiquidityVersion: row.version,
      contentVersion: market.contentVersion + 1,
      updatedAt: now,
    })
    .where(eq(markets.id, market.id));
  return row;
}
