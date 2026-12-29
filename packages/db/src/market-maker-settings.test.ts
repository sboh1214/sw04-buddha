import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MARKET_MAKER_REQUIRED_SETTINGS as definitions } from '@buddha/shared';
import { readMarketMakerSettings } from './market-maker-settings.js';
import { createUser, setReleaseSetting } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { decideMarketMakerSettings, TEST_MARKET_MAKER_SETTINGS } from './test/market-maker.js';

describe.skipIf(!hasTestDb())('the settings of the bot in one snapshot (#129)', () => {
  let t: TestDb;
  let adminId: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
  });
  const set = (name: keyof typeof definitions, value: number | null) =>
    setReleaseSetting(t.db, {
      adminId,
      key: definitions[name].key,
      status: value === null ? 'undecided' : 'proposal',
      value,
    });
  const versionOf = async () => {
    const read = await readMarketMakerSettings(t.db);
    return read.kind === 'ready' ? read.versions : null;
  };

  function interceptSelect(afterSelect: () => Promise<void>) {
    const intercept = <T extends object>(target: T): T =>
      new Proxy(target, {
        get(object, key, receiver) {
          const value: unknown = Reflect.get(object, key, receiver);
          if (key === 'then')
            return (resolve: (rows: unknown) => unknown, reject: (error: unknown) => unknown) =>
              Promise.resolve(object as PromiseLike<unknown>)
                .then(async (rows) => {
                  await afterSelect();
                  return rows;
                })
                .then(resolve, reject);
          if (typeof value === 'function')
            return (...args: unknown[]) => {
              const result: unknown = Reflect.apply(value, object, args);
              return result !== null && typeof result === 'object' ? intercept(result) : result;
            };
          return value;
        },
      });
    return intercept;
  }

  it('cannot synthesize a valid combination from concurrently committed invalid versions', async () => {
    await decideMarketMakerSettings(t.db, adminId, { reduceAtBp: 9_000, haltAtBp: 7_000 });
    let statements = 0;
    // After the first SELECT has obtained its actual PostgreSQL result, another connection
    // commits two edits. All three real database states are invalid (reduce > halt), but
    // the 9000 from before and the 9500 from after would together be valid.
    const intercept = interceptSelect(async () => {
      if (++statements === 1) {
        await set('reduceAtBp', 10_000);
        await set('haltAtBp', 9_500);
      }
    });
    const invalid = {
      kind: 'unavailable',
      reason: 'invalid',
      keys: [definitions.reduceAtBp.key, definitions.haltAtBp.key],
    };
    const result = await t.db.transaction((tx) => readMarketMakerSettings(intercept(tx)), {
      isolationLevel: 'read committed',
    });
    expect(result).toEqual(invalid);
    expect(statements).toBe(1);
    expect(await readMarketMakerSettings(t.db)).toEqual(invalid);
  });

  it('names every undecided value, and is ready with any decided one', async () => {
    expect(await readMarketMakerSettings(t.db)).toEqual({
      kind: 'unavailable',
      reason: 'undecided',
      keys: Object.values(definitions).map(({ key }) => key),
    });
    await decideMarketMakerSettings(t.db, adminId);
    const first = await versionOf();
    // A proposal counts as much as a test value.
    await set('trialMinQty', 11);
    expect(await readMarketMakerSettings(t.db)).toMatchObject({
      kind: 'ready',
      settings: { ...TEST_MARKET_MAKER_SETTINGS, trialMinQty: 11 },
    });
    expect((await versionOf())!.trialMinQty.getTime()).toBeGreaterThan(
      first!.trialMinQty.getTime(),
    );
    await set('trialMinQty', null);
    expect(await readMarketMakerSettings(t.db)).toEqual({
      kind: 'unavailable',
      reason: 'undecided',
      keys: [definitions.trialMinQty.key],
    });
  });
});
