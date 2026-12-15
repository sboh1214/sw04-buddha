import {
  BOT_ORDER_TTL_SECONDS_SETTING,
  MARKET_MAKER_STAGE_SETTINGS,
  MARKET_MAKER_SUPPLY_CAP_SETTINGS,
  MARKET_MAKER_USE_PLANNED_RISK_SETTING,
  RELEASE_SETTINGS,
  marketMakerStageSettings,
  type ReleaseSettingsRegistry,
  type SupplyCaps,
} from '@buddha/shared';
import type { Db } from './client.js';
import { getReleaseSetting, getReleaseSettings } from './release-settings.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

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
    reduceAtBp: reduceAtBp!,
    haltAtBp: haltAtBp!,
    reduceRatioBp: reduceRatioBp!,
  });
}

/**
 * The supply caps a new marked liquidity version records (#411, ADR-0235; M15-D19·D20): the two
 * standard values as they stand — any status but 미정, as the six liquidity standard values fill a
 * form — in one statement, or null when either is 미정 (M15-D6: that version plans as today).
 * Read only by `setMarketLiquidity`, never by a bot cycle.
 */
export async function readSupplyCapStandards(
  reader: Pick<Db | Tx, 'select'>,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<SupplyCaps | null> {
  const [increase, decrease] = await getReleaseSettings(reader, registry, [
    MARKET_MAKER_SUPPLY_CAP_SETTINGS.increase,
    MARKET_MAKER_SUPPLY_CAP_SETTINGS.decrease,
  ]);
  if (increase!.status === 'undecided' || decrease!.status === 'undecided') return null;
  return { increaseQty: increase!.value, decreaseQty: decrease!.value };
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

/** #412 changes only the basis of the existing stages. An undecided switch,
 * false, and a legacy registry all keep the holdings-only calculation. */
export async function readUsePlannedRisk(
  tx: Db | Tx,
  registry: ReleaseSettingsRegistry = RELEASE_SETTINGS,
): Promise<boolean> {
  if (!registry.has(MARKET_MAKER_USE_PLANNED_RISK_SETTING.key)) return false;
  const setting = await getReleaseSetting(tx, registry, MARKET_MAKER_USE_PLANNED_RISK_SETTING);
  return setting.status !== 'undecided' && setting.value;
}
