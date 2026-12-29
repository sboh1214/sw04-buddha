import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
  MARKET_MAKER_REQUIRED_SETTINGS,
  MARKET_MAKER_SUPPLY_CAP_SETTINGS,
  RELEASE_SETTINGS,
} from '@buddha/shared';
import { describe, expect, it, vi } from 'vitest';
import { MARKET_MAKER_TEST_SETTINGS } from '../../e2e/market-maker-setup';

vi.mock('../../e2e/helpers', () => ({}));

const WORKER = fileURLToPath(new URL('../../e2e/market-maker-funding.mjs', import.meta.url));

describe('market-maker E2E setup', () => {
  it.each(Object.entries(MARKET_MAKER_TEST_SETTINGS))(
    'gives the %s profile a valid value of every setting a market needs to open',
    (_profile, values) => {
      const needed = [
        ...Object.values(MARKET_MAKER_REQUIRED_SETTINGS),
        ...Object.values(MARKET_MAKER_SUPPLY_CAP_SETTINGS),
        MARKET_MAKER_DEFAULT_TRIAL_CAP_SETTING,
      ].map(({ key }) => key);
      expect(Object.keys(values).sort()).toEqual([...needed].sort());
      for (const [key, value] of Object.entries(values))
        expect(RELEASE_SETTINGS.get(key)?.schema.safeParse(value).success, key).toBe(true);
      expect(values['market_maker.reduce_at_bp']!).toBeLessThanOrEqual(
        values['market_maker.halt_at_bp']!,
      );
      expect(values['realtime.bot_order_renew_seconds']!).toBeLessThan(
        values['realtime.bot_order_ttl_seconds']!,
      );
    },
  );

  it('lifts the funding limit only on an isolated test database', () => {
    const run = (port: string, database: string, args = ['market-maker-funding']) =>
      spawnSync(process.execPath, [WORKER, ...args], {
        env: {
          ...process.env,
          DATABASE_URL: `postgres://buddha_app@localhost:${port}/${database}`,
          DATABASE_MIGRATE_URL: `postgres://buddha_migrate@localhost:${port}/${database}`,
          CI: '',
          GITHUB_ACTIONS: '',
        },
        encoding: 'utf8',
        timeout: 5_000,
      });
    const refused = run('5432', 'buddha');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toBe('');
    expect(run('5432', 'buddha', []).status).toBe(0);
  });
});
