import { MARKET_MAKER_REQUIRED_SETTINGS, type ReleaseSettingReading } from './release-settings.js';

export type MarketMakerSettingName = keyof typeof MARKET_MAKER_REQUIRED_SETTINGS;
export type MarketMakerSettings = Readonly<Record<MarketMakerSettingName, number>>;

/** `keys`: the release settings to decide or correct, in registry order of the required list. */
export type MarketMakerSettingsRefusal = {
  kind: 'unavailable';
  reason: 'undecided' | 'invalid';
  keys: string[];
};
export type MarketMakerSettingsResult =
  { kind: 'ready'; settings: MarketMakerSettings } | MarketMakerSettingsRefusal;

const REQUIRED = Object.entries(MARKET_MAKER_REQUIRED_SETTINGS) as [
  MarketMakerSettingName,
  (typeof MARKET_MAKER_REQUIRED_SETTINGS)[MarketMakerSettingName],
][];

/** Pairs whose first value may not pass the second. The renewal must come before the expiry. */
const ORDERED = [
  { low: 'reduceAtBp', high: 'haltAtBp', equal: true },
  { low: 'renewSeconds', high: 'ttlSeconds', equal: false },
] as const;

/**
 * The bot's settings as one value, or the keys that keep every bot stopped. Proposal and test
 * values count; a missing or incompatible one never gets a default.
 */
export function marketMakerSettings(
  readings: Readonly<Record<MarketMakerSettingName, ReleaseSettingReading<number>>>,
): MarketMakerSettingsResult {
  const missing = REQUIRED.filter(([name]) => readings[name].status === 'undecided');
  if (missing.length)
    return { kind: 'unavailable', reason: 'undecided', keys: missing.map(([, d]) => d.key) };
  const settings = Object.fromEntries(
    REQUIRED.map(([name]) => [name, readings[name].value]),
  ) as unknown as MarketMakerSettings;
  const wrong = ORDERED.filter(({ low, high, equal }) =>
    equal ? settings[low] > settings[high] : settings[low] >= settings[high],
  ).flatMap(({ low, high }) => [low, high]);
  return wrong.length
    ? {
        kind: 'unavailable',
        reason: 'invalid',
        keys: wrong.map((name) => MARKET_MAKER_REQUIRED_SETTINGS[name].key),
      }
    : { kind: 'ready', settings };
}
