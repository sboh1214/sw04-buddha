import { describe, expect, it } from 'vitest';
import {
  marketMakerSettings,
  type MarketMakerSettingName,
  type MarketMakerSettings,
} from './market-maker-settings.js';
import {
  MARKET_MAKER_REQUIRED_SETTINGS,
  readReleaseSetting,
  RELEASE_SETTINGS,
} from './release-settings.js';

const names = Object.keys(MARKET_MAKER_REQUIRED_SETTINGS) as MarketMakerSettingName[];
const launch = Object.fromEntries(
  names.map((name) => [name, MARKET_MAKER_REQUIRED_SETTINGS[name].launch]),
) as unknown as MarketMakerSettings;
const readings = (
  values: Partial<Record<MarketMakerSettingName, number | null>> = {},
  status: 'proposal' | 'test' | 'approved' = 'approved',
) =>
  Object.fromEntries(
    names.map((name) => {
      const value = values[name] === undefined ? launch[name] : values[name];
      const definition = MARKET_MAKER_REQUIRED_SETTINGS[name];
      const row = value === null ? undefined : { status, value };
      return [name, readReleaseSetting<number>(RELEASE_SETTINGS, definition, row)];
    }),
  ) as Parameters<typeof marketMakerSettings>[0];

describe('the required bot settings', () => {
  it.each(['proposal', 'test', 'approved'] as const)('counts every %s value as decided', (s) => {
    expect(marketMakerSettings(readings({}, s))).toEqual({ kind: 'ready', settings: launch });
  });

  it.each(names)('stops every bot and names %s while it is undecided', (name) => {
    expect(marketMakerSettings(readings({ [name]: null }))).toEqual({
      kind: 'unavailable',
      reason: 'undecided',
      keys: [MARKET_MAKER_REQUIRED_SETTINGS[name].key],
    });
  });

  it('names every undecided value at once, before judging the rest', () => {
    const nothing = Object.fromEntries(names.map((name) => [name, null]));
    expect(marketMakerSettings(readings(nothing))).toMatchObject({
      reason: 'undecided',
      keys: Object.values(MARKET_MAKER_REQUIRED_SETTINGS).map((definition) => definition.key),
    });
    expect(marketMakerSettings(readings({ trialMinQty: null, reduceAtBp: 9_500 }))).toMatchObject({
      reason: 'undecided',
      keys: ['market_maker.trial_min_qty'],
    });
  });

  it('refuses a reduce ratio past the halt ratio and a renewal at or past the expiry', () => {
    expect(marketMakerSettings(readings({ reduceAtBp: 9_000 })).kind).toBe('ready');
    expect(marketMakerSettings(readings({ reduceAtBp: 9_001 }))).toEqual({
      kind: 'unavailable',
      reason: 'invalid',
      keys: ['market_maker.reduce_at_bp', 'market_maker.halt_at_bp'],
    });
    expect(marketMakerSettings(readings({ renewSeconds: 9 })).kind).toBe('ready');
    for (const renewSeconds of [10, 11])
      expect(marketMakerSettings(readings({ renewSeconds }))).toEqual({
        kind: 'unavailable',
        reason: 'invalid',
        keys: ['realtime.bot_order_renew_seconds', 'realtime.bot_order_ttl_seconds'],
      });
  });
});
