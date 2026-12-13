import {
  MARKET_MAKER_STAGE_SETTINGS,
  MARKET_MAKER_SUPPLY_CAP_SETTINGS,
  RELEASE_SETTINGS,
  marketMakerStageSettings,
  type ReleaseSettingsRegistry,
  type SupplyCaps,
} from '@buddha/shared';
import type { Db } from './client.js';
import { getReleaseSettings } from './release-settings.js';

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
