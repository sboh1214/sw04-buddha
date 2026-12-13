import {
  MARKET_MAKER_STAGE_SETTINGS,
  RELEASE_SETTINGS,
  marketMakerStageSettings,
  type ReleaseSettingsRegistry,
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
