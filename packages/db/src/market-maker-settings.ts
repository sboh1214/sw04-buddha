import {
  CONTRACT_TERMS,
  MARKET_MAKER_REQUIRED_SETTINGS,
  RELEASE_SETTINGS,
  marketMakerSettings,
  planMarketMakerQuotes,
  supplyCapsOf,
  type MarketLiquidityTerms,
  type MarketMakerPlanInput,
  type MarketMakerSettingName,
  type MarketMakerSettings,
  type MarketMakerSettingsRefusal,
  type ReleaseSettingReading,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import type { Db } from './client.js';
import type { MarketMakerRiskSnapshot } from './market-maker-risk.js';
import { lockReleaseSettings, readReleaseSettingVersions } from './release-settings.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type ReadyRisk = Extract<MarketMakerRiskSnapshot, { kind: 'ready' }>;

const NAMES = Object.keys(MARKET_MAKER_REQUIRED_SETTINGS) as MarketMakerSettingName[];
const DEFINITIONS = Object.values(MARKET_MAKER_REQUIRED_SETTINGS);

export type MarketMakerSettingVersions = Readonly<Record<MarketMakerSettingName, Date>>;
export type MarketMakerSettingsReading =
  | { kind: 'ready'; settings: MarketMakerSettings; versions: MarketMakerSettingVersions }
  | MarketMakerSettingsRefusal;

/**
 * Every value the bot needs, with its version (`updated_at`), in one statement: a READ COMMITTED
 * reader must not combine one setting's old value with another's new one.
 */
export async function readMarketMakerSettings(
  executor: Pick<Db | Tx, 'select'>,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<MarketMakerSettingsReading> {
  const rows = await readReleaseSettingVersions(executor, registry, DEFINITIONS);
  const byName = <T>(of: (row: (typeof rows)[number]) => T) =>
    Object.fromEntries(NAMES.map((name, i) => [name, of(rows[i]!)])) as Record<
      MarketMakerSettingName,
      T
    >;
  const read = marketMakerSettings(
    byName(({ reading }) => reading as ReleaseSettingReading<number>),
  );
  if (read.kind !== 'ready') return read;
  // A decided value always has a row: none of these is in force without one.
  return { ...read, versions: byName(({ updatedAt }) => updatedAt!) };
}

/** Keeps every value stable through the commit, a key with no row yet included. */
export async function lockMarketMakerSettings(
  tx: Tx,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<MarketMakerSettingsReading> {
  await lockReleaseSettings(
    tx,
    DEFINITIONS.map(({ key }) => key),
    'read',
  );
  return readMarketMakerSettings(tx, registry);
}

/** The plan inputs of a market whose assets are valid: its version, its book and the stages. */
export function marketMakerPlanInput(
  config: MarketLiquidityTerms,
  risk: ReadyRisk,
  settings: MarketMakerSettings,
): MarketMakerPlanInput {
  const { reduceAtBp, haltAtBp, reduceRatioBp } = settings;
  return {
    settings: config,
    book: risk.book,
    liveOrders: risk.liveOrders,
    limits: { ...risk.limits, reduceAtBp, haltAtBp, reduceRatioBp },
    terms: CONTRACT_TERMS,
    supplyCaps: supplyCapsOf(config),
    decreaseOnly: risk.decreaseOnly === true,
    ...(risk.trialRemainingQty !== undefined ? { trialRemainingQty: risk.trialRemainingQty } : {}),
  };
}

/** The plan a renewal compares the live quotes with. */
export function currentMakerPlan(
  config: MarketLiquidityTerms,
  risk: ReadyRisk,
  settings: MarketMakerSettings,
) {
  return planMarketMakerQuotes(marketMakerPlanInput(config, risk, settings)).plan;
}
