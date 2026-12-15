import {
  CONTRACT_TERMS,
  planMarketMakerQuotes,
  supplyCapsOf,
  BOT_ORDER_TTL_SECONDS_SETTING,
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_STAGE_SETTINGS,
  MARKET_MAKER_SUPPLY_CAP_SETTINGS,
  MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  RELEASE_SETTINGS,
  marketMakerStageSettings,
  type ReleaseSettingsRegistry,
  type SupplyCaps,
} from '@buddha/shared';
import type { readMarketMakerConfig } from './market-liquidity.js';
import type { MarketMakerRiskSnapshot } from './market-maker-risk.js';
import { inArray } from 'drizzle-orm';
import { releaseSettings } from './schema/index.js';
import type { Db } from './client.js';
import { getReleaseSetting, getReleaseSettings } from './release-settings.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Keep all three required settings stable through commit. Missing rows cannot
 * authorize an opening, resume or trial even if a concurrent first decision inserts them later. */
export async function lockMarketMakerStageSettings(
  tx: Tx,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
) {
  const keys = MARKET_MAKER_STAGE_SETTINGS.map(({ key }) => key);
  const locked = await tx
    .select({ key: releaseSettings.key })
    .from(releaseSettings)
    .where(inArray(releaseSettings.key, keys))
    .orderBy(releaseSettings.key)
    .for('share');
  if (locked.length !== keys.length) return { kind: 'unavailable', reason: 'undecided' } as const;
  return readMarketMakerStageSettings(tx, registry);
}

/**
 * Each operation reads the registered values once; undecided is never a launch default. The three
 * risk stages only (`MARKET_MAKER_STAGE_SETTINGS`, ADR-0124 결정 4): no M15 key is read here, so
 * none holds an opening or stops a bot while 미정 (#410, ADR-0232).
 */
export async function readMarketMakerStageSettings(
  tx: Db | Tx,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
) {
  const [reduceAtBp, haltAtBp, reduceRatioBp] = await getReleaseSettings(
    tx,
    registry,
    MARKET_MAKER_STAGE_SETTINGS,
  );
  return marketMakerStageSettings({
    reduceAtBp: reduceAtBp,
    haltAtBp: haltAtBp,
    reduceRatioBp: reduceRatioBp,
  });
}

/**
 * Freeze the marked version's directional pair (#411) and independent trial cap (#420) in
 * one snapshot, for any status except 미정. Only setMarketLiquidity reads the standards.
 */
export async function readSupplyCapStandards(
  reader: Pick<Db | Tx, 'select'>,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<{ supplyCaps: SupplyCaps | null; trialCap: number | null }> {
  const [increase, decrease, trial] = await getReleaseSettings(reader, registry, [
    MARKET_MAKER_SUPPLY_CAP_SETTINGS.increase,
    MARKET_MAKER_SUPPLY_CAP_SETTINGS.decrease,
    ...(registry.has(MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING.key)
      ? [MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING]
      : []),
  ]);
  return {
    supplyCaps:
      increase.status === 'undecided' || decrease.status === 'undecided'
        ? null
        : { increaseQty: increase.value, decreaseQty: decrease.value },
    trialCap: trial?.value ?? null,
  };
}

/** #424: only a marked market's bot GTC orders take an approved lifetime (ADR-0215 I-6).
 * An injected registry without this optional key keeps the pre-#424 behaviour. */
export async function readBotOrderTtlSeconds(
  tx: Db | Tx,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<number | null> {
  if (!registry.has(BOT_ORDER_TTL_SECONDS_SETTING.key)) return null;
  const ttl = await getReleaseSetting(tx, registry, BOT_ORDER_TTL_SECONDS_SETTING);
  return ttl.status === 'approved' ? ttl.value : null;
}

/** A worker at READ COMMITTED must not combine the old thresholds with a
 * separately read new basis. Only the three thresholds can block a cycle. */
export async function readQuoteStagePolicy(
  tx: Db | Tx,
  registry: ReleaseSettingsRegistry,
  eligible: boolean,
) {
  if (!eligible || !registry.has(MARKET_MAKER_USE_PLANNED_RISK_SETTING.key))
    return { stage: await readMarketMakerStageSettings(tx, registry), usePlannedRisk: false };
  const [reduceAtBp, haltAtBp, reduceRatioBp, basis] = await getReleaseSettings(tx, registry, [
    ...MARKET_MAKER_STAGE_SETTINGS,
    MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  ]);
  return {
    stage: marketMakerStageSettings({ reduceAtBp, haltAtBp, reduceRatioBp }),
    usePlannedRisk: basis.value === true,
  };
}

/** Recheck the cycle's plan before extending a quote. A settings write can commit before its refresh arrives. */
export async function currentMakerPlan(
  tx: Tx,
  registry: ReleaseSettingsRegistry,
  config: Awaited<ReturnType<typeof readMarketMakerConfig>>,
  risk: MarketMakerRiskSnapshot,
) {
  if (!config?.m15Rules || risk.kind !== 'ready' || risk.decreaseOnly) return null;
  const supplyCaps = supplyCapsOf(config);
  const { stage, usePlannedRisk } = await readQuoteStagePolicy(tx, registry, supplyCaps !== null);
  if (stage.kind !== 'ready') return null;
  return planMarketMakerQuotes({
    settings: config,
    book: risk.book,
    liveOrders: risk.liveOrders,
    limits: { ...risk.limits, ...stage.settings },
    terms: CONTRACT_TERMS,
    m15Rules: true,
    supplyCaps,
    usePlannedRisk,
    ...(risk.trialRemainingQty !== undefined ? { trialRemainingQty: risk.trialRemainingQty } : {}),
  }).plan;
}
