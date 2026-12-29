import { randomUUID } from 'node:crypto';
import { liquidityPresetListSchema, type LiquidityPresetRef } from '@buddha/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  STANDARD_LIQUIDITY_PRESET_ID as standard,
  changeLiquidityPreset,
  listLiquidityPresets,
  liquidityPresetPinKey,
  readLiquidityPresetPins,
} from './liquidity-presets.js';
import { readMarketMakerConfig, setMarketLiquidity } from './market-liquidity.js';
import { storedReleaseSettingValue } from './release-settings.js';
import {
  adminActions,
  liquidityPresetVersions,
  marketLiquidityVersions,
  markets,
  releaseSettings,
} from './schema/index.js';
import {
  createMarket,
  createUser,
  setReleaseSetting,
  setSupplyCapStandards,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { waitForLockWaiter } from './test/wait.js';

const core = {
  budgetCoin: 10_000n,
  maxLossCoin: 5_000n,
  b: 50.25,
  quantity: 10,
  safetyTicks: 0,
};
/** The caps of `settings`, as a liquidity version records them. */
const caps = { supplyIncreaseCap: 12, supplyDecreaseCap: 45, trialCap: 4 };
const settings = {
  ...core,
  budgetCoin: '10000',
  maxLossCoin: '5000',
  supplyCaps: { increaseQty: 12, decreaseQty: 45 },
  trialCap: 4,
};
const reason = '표준값과 다른 시장 특성을 확인함';
type Change = Parameters<typeof changeLiquidityPreset>[2];

describe.skipIf(!hasTestDb())('versioned market liquidity presets (#427)', () => {
  let t: TestDb;
  let adminId: string;
  let marketId: string;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close();
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    marketId = (await createMarket(t.db, { status: 'draft', createdBy: adminId })).id;
  });
  const change = (body: Change, actor = adminId) =>
    t.db.transaction((tx) => changeLiquidityPreset(tx, actor, body));
  const create = (name = '기본 A') => change({ action: 'create', name, settings, reason });
  const audit = () =>
    t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.type, 'liquidity_preset_change'))
      .orderBy(sql`(${adminActions.payload}->>'version')::integer`);
  const save = (baseVersion: number | null, preset?: LiquidityPresetRef, values = core) =>
    t.db.transaction((tx) =>
      setMarketLiquidity(tx, {
        actorId: adminId,
        marketId,
        settings: values,
        reason,
        baseVersion,
        ...(preset && { preset }),
      }),
    );
  const decide = (suffix: string, value: unknown) =>
    setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.default_' + suffix,
      status: value === null ? 'undecided' : 'test',
      value,
    });

  it('reads virtual v1 without writes after reset and advances only on effective changes', async () => {
    const initial = await t.db.transaction(async (tx) => {
      await tx.execute(sql`SET TRANSACTION READ ONLY`);
      return listLiquidityPresets(tx);
    });
    expect(initial).toMatchObject([
      { id: standard, standard: true, version: 1, createdBy: null, createdAt: null },
    ]);
    expect(Object.values(initial[0]!.settings).every((x) => x === null)).toBe(true);
    expect(await t.db.select().from(liquidityPresetVersions)).toHaveLength(0);

    // No market takes a standard whose caps are undecided, and the refusal stores nothing.
    await expect(save(null)).rejects.toMatchObject({ code: 'caps_undecided' });
    expect(await t.db.select().from(liquidityPresetVersions)).toHaveLength(0);

    await decide('supply_increase_cap', 3);
    expect(await listLiquidityPresets(t.db)).toHaveLength(1);
    await decide('supply_decrease_cap', 9);
    await expect(save(null)).rejects.toMatchObject({ code: 'caps_undecided' });
    await decide('trial_cap', 2);
    const v1 = await save(null);
    expect(v1).toMatchObject({
      presetId: standard,
      presetVersion: 3,
      supplyIncreaseCap: 3,
      supplyDecreaseCap: 9,
      trialCap: 2,
    });
    await decide('quantity', 13);
    await expect(save(1)).rejects.toMatchObject({ code: 'unchanged' });
    await expect(save(1, { id: standard, version: 3 })).rejects.toMatchObject({ code: 'stale' });
    // A deliberate change of pin alone is a new content version.
    const v2 = await save(1, { id: standard, version: 4 });
    expect(v2).toMatchObject({ version: 2, presetVersion: 4, quantity: 10 });
    await setReleaseSetting(t.db, {
      adminId,
      key: 'market_maker.default_quantity',
      value: 13,
      status: 'proposal',
    });
    await decide('quantity', null);
    const history = await listLiquidityPresets(t.db);
    expect(history.map((v) => [v.version, v.settings.quantity])).toEqual([
      [5, null],
      [4, 13],
      [3, null],
      [2, null],
      [1, null],
    ]);
    // An undecided term deviates from nothing.
    const pins = await readLiquidityPresetPins(t.db, [v1, v2]);
    expect([...pins.values()].map((p) => p.deviated)).toEqual([false, true]);
    expect(await readMarketMakerConfig(t.db, marketId)).toEqual(v2);
    expect((await t.db.select().from(markets))[0]!.contentVersion).toBe(3);
    expect(await audit()).toEqual([]);
  });

  it('makes one standard version of a statement that sets several defaults at once', async () => {
    // Before and after the standard is stored: the first statement also captures v1, all 미정.
    for (const [version, defaults] of [
      [2, { budget_coin: '10000', b: 50.25, safety_ticks: 1 }],
      [3, { budget_coin: '20000', b: 60, quantity: 10 }],
    ] as const) {
      await t.db.transaction(async (tx) => {
        const at = new Date(Date.now() + version);
        const rows = await tx
          .select({
            key: releaseSettings.key,
            status: releaseSettings.status,
            value: storedReleaseSettingValue,
          })
          .from(releaseSettings);
        const changes = Object.entries(defaults).map(([suffix, value]) => {
          const key = 'market_maker.default_' + suffix;
          const row = rows.find((stored) => stored.key === key);
          return {
            key,
            before: { status: row?.status ?? 'undecided', value: row?.value ?? null },
            after: { status: 'approved' as const, value },
          };
        });
        await tx.insert(adminActions).values(
          changes.map((payload) => ({
            adminId,
            type: 'release_setting_change' as const,
            targetType: 'release_setting',
            targetId: payload.key,
            payload: { ...payload, reason },
            createdAt: at,
          })),
        );
        await tx
          .insert(releaseSettings)
          .values(
            changes.map(({ key, after }) => ({
              key,
              ...after,
              updatedAt: at,
              updatedBy: adminId,
            })),
          )
          .onConflictDoUpdate({
            target: releaseSettings.key,
            set: { value: sql`excluded.value`, updatedAt: sql`excluded.updated_at` },
          });
      });
      expect((await listLiquidityPresets(t.db))[0]?.version).toBe(version);
    }
    expect(
      (await listLiquidityPresets(t.db)).map(({ version, settings }) => [
        version,
        settings.budgetCoin,
        settings.b,
        settings.safetyTicks,
        settings.quantity,
      ]),
    ).toEqual([
      [3, '20000', 60, 1, 10],
      [2, '10000', 50.25, 1, null],
      [1, null, null, null, null],
    ]);
  });

  it('records exactly one matching audit in the revision transaction or rolls back both', async () => {
    const rejected = () =>
      t.db.transaction(async (tx) => {
        await changeLiquidityPreset(tx, adminId, {
          action: 'create',
          name: '기본 A',
          settings,
          reason,
        });
        const [entry] = await tx
          .select()
          .from(adminActions)
          .where(eq(adminActions.type, 'liquidity_preset_change'));
        expect(entry).toBeDefined();
        await tx.insert(adminActions).values({ ...entry!, id: randomUUID() });
      });
    await expect(rejected()).rejects.toMatchObject({
      cause: { code: '23505', constraint: 'admin_actions_liquidity_preset_version_idx' },
    });
    expect(await t.db.select().from(liquidityPresetVersions)).toEqual([]);
    expect(await audit()).toEqual([]);

    const v = await create();
    const [entry] = await audit();
    for (const patch of [
      { targetId: randomUUID() },
      { payload: { ...entry!.payload, version: 2 } },
      { payload: { ...entry!.payload, version: '01' } },
      // Even an accurate copy of an earlier transaction's audit fails the current-write guard.
      {},
    ]) {
      await expect(
        t.db.insert(adminActions).values({ ...entry!, id: randomUUID(), ...patch }),
      ).rejects.toMatchObject({ cause: { code: '23514' } });
    }
    expect(await audit()).toMatchObject([{ targetId: v.id }]);
  });

  it.each(['repeatable read', 'serializable'] as const)(
    'refuses a %s snapshot missing the opposite supply cap',
    async (isolationLevel) => {
      await decide('trial_cap', 4);
      await expect(
        t.db.transaction(
          async (tx) => {
            await tx.select().from(liquidityPresetVersions);
            await decide('supply_increase_cap', 12);
            await setReleaseSetting(tx as unknown as TestDb['db'], {
              adminId,
              key: 'market_maker.default_supply_decrease_cap',
              value: 45,
              status: 'test',
            });
          },
          { isolationLevel },
        ),
      ).rejects.toMatchObject({
        cause: {
          code: '40001',
          message: 'standard preset synchronization requires a fresh snapshot',
        },
      });
      expect((await listLiquidityPresets(t.db))[0]).toMatchObject({
        version: 2,
        settings: { supplyCaps: null },
      });
      await decide('supply_decrease_cap', 45);
      expect(await save(null)).toMatchObject({ presetId: standard, presetVersion: 3, ...caps });
    },
  );

  it('rejects a malformed default before materializing a standard', async () => {
    // Simulate a value the guard would refuse in a rolled-back owner transaction. A JSON
    // string must not become an operational cap just because it can be cast.
    await t.asOwner('BEGIN');
    try {
      await t.asOwner('ALTER TABLE release_settings DISABLE TRIGGER liquidity_standard_before');
      await t.asOwner('ALTER TABLE release_settings DISABLE TRIGGER liquidity_standard_after');
      await t.asOwner(
        `INSERT INTO release_settings(key,status,value,updated_by,updated_at)
        VALUES('market_maker.default_trial_cap','test',to_jsonb('5'::text),$1,clock_timestamp())`,
        [adminId],
      );
      await expect(t.asOwner('SELECT sync_liquidity_standard()')).rejects.toMatchObject({
        code: '23514',
        message: 'invalid liquidity default: market_maker.default_trial_cap',
      });
    } finally {
      await t.asOwner('ROLLBACK');
    }
    expect(await t.db.select().from(liquidityPresetVersions)).toEqual([]);
  });

  it('validates all eight original JSON values, even when the other supply cap is undecided', async () => {
    for (const [key, value] of [
      ['budget_coin', 10000],
      ['budget_coin', '010'],
      ['max_loss_coin', 5000],
      ['max_loss_coin', '1000000000000001'],
      ['b', '50.25'],
      ['b', 0],
      ['b', 1e-310],
      ['b', 1e307],
      ['quantity', '3'],
      ['quantity', 1.25],
      ['safety_ticks', '0'],
      ['safety_ticks', -1],
      ['safety_ticks', 9007199254740992],
      ['supply_increase_cap', '20'],
      ['supply_increase_cap', 0],
      ['supply_decrease_cap', 1000001],
      ['supply_decrease_cap', true],
      ['trial_cap', '5'],
      ['trial_cap', 5.1],
    ] as const) {
      await expect(decide(key, value), key + ' ' + String(value)).rejects.toMatchObject({
        cause: { code: '23514', message: 'invalid liquidity default: market_maker.default_' + key },
      });
    }
    expect(await t.db.select().from(liquidityPresetVersions)).toEqual([]);
    await decide('budget_coin', '1000000000000000');
    await decide('quantity', 1000000);
    await decide('safety_ticks', 0);
    expect((await listLiquidityPresets(t.db))[0]!.settings).toMatchObject({
      budgetCoin: '1000000000000000',
      quantity: 1000000,
      safetyTicks: 0,
    });
  });

  it('captures all defaults, serializes different concurrent keys, and ignores unset terms when comparing', async () => {
    await Promise.all([decide('budget_coin', '10000'), decide('max_loss_coin', '5000')]);
    await decide('b', 50.25);
    await decide('quantity', 10);
    await decide('safety_ticks', 0);
    await setSupplyCapStandards(t.db, { adminId, increase: 12, decrease: 45, trial: 4 });
    const items = await listLiquidityPresets(t.db);
    expect(items[0]).toMatchObject({ version: 8, settings });
    expect(items).toHaveLength(8);
    const v1 = await save(null);
    const v2 = await save(1, undefined, { ...core, b: 100 });
    await decide('b', 100);
    const pins = await readLiquidityPresetPins(t.db, [v1, v2]);
    expect(pins.get(liquidityPresetPinKey(v1))).toEqual({
      id: standard,
      version: 8,
      name: '표준',
      deviated: false,
    });
    expect(pins.get(liquidityPresetPinKey(v2))).toMatchObject({ version: 8, deviated: true });
    expect(await readLiquidityPresetPins(t.db, [])).toEqual(new Map());
  });

  it('pins the chosen version, copies its caps and retains old pins after archive', async () => {
    await decide('trial_cap', 50);
    const v = await create('  기본 A  ');
    expect(v).toMatchObject({ name: '기본 A', version: 1, settings, createdBy: adminId, reason });
    const ref = { id: v.id, version: v.version };
    const first = await save(null, ref);
    expect(first).toMatchObject({ presetId: v.id, presetVersion: 1, ...caps });
    // Without a selection the market keeps its custom preset.
    const second = await save(1, undefined, { ...core, budgetCoin: 15_000n });
    expect(second).toMatchObject({ presetId: v.id, presetVersion: 1, ...caps });
    const revised = await change({
      action: 'revise',
      ...ref,
      settings: { ...settings, b: 90 },
      reason,
    });
    expect(revised).toMatchObject({ version: 2, name: v.name, settings: { ...settings, b: 90 } });
    await expect(save(2, ref)).rejects.toMatchObject({ code: 'stale' });
    await expect(save(2)).rejects.toMatchObject({ code: 'stale' });
    const third = await save(2, { id: v.id, version: 2 }, { ...core, b: 90 });
    await change({ action: 'archive', id: v.id, version: 2, reason: '더 이상 채택하지 않음' });
    const items = await listLiquidityPresets(t.db);
    expect(
      liquidityPresetListSchema
        .parse({ items })
        .items.slice(2)
        .map((x) => [x.id, x.version, x.archived]),
    ).toEqual([3, 2, 1].map((n) => [v.id, n, true]));
    await expect(save(3, { id: v.id, version: 3 })).rejects.toMatchObject({ code: 'archived' });
    await expect(
      change({ action: 'revise', id: v.id, version: 3, settings, reason }),
    ).rejects.toMatchObject({ code: 'archived' });
    await expect(create('기본 a')).rejects.toMatchObject({ code: 'duplicate' });
    const rows = [first, second, third];
    const pins = await readLiquidityPresetPins(t.db, rows);
    expect(rows.map((row) => pins.get(liquidityPresetPinKey(row))?.deviated)).toEqual([
      false,
      true,
      false,
    ]);
    expect(await readMarketMakerConfig(t.db, marketId)).toEqual(third);
  });

  it('refuses unauthorized, mixed, no-op and duplicate changes, and admits only one concurrent revision', async () => {
    const member = (await createUser(t.db)).user.id;
    await expect(
      change({ action: 'create', name: '기본', settings, reason }, member),
    ).rejects.toMatchObject({ code: 'forbidden' });
    await expect(create('표준')).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      change({ action: 'archive', id: standard, version: 1, reason }),
    ).rejects.toMatchObject({ code: 'standard' });
    const { id, version } = await create();
    await expect(create()).rejects.toMatchObject({ code: 'duplicate' });
    const revise = (values: typeof settings) =>
      change({ action: 'revise', id, version, settings: values, reason });
    await expect(revise(settings)).rejects.toMatchObject({ code: 'unchanged' });
    await expect(revise({ ...settings, b: 99, budgetCoin: '20000' })).rejects.toMatchObject({
      code: 'mixed',
    });
    await expect(revise({ ...settings, b: 99, trialCap: 8 })).rejects.toMatchObject({
      code: 'mixed',
    });
    const results = await Promise.allSettled([
      revise({ ...settings, trialCap: 3 }),
      revise({ ...settings, b: 30 }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'stale' },
    });
    await expect(change({ action: 'archive', id, version, reason })).rejects.toMatchObject({
      code: 'stale',
    });
    expect((await audit()).map(({ payload }) => payload?.action)).toEqual(['create', 'revise']);
  });

  it('canonicalizes names and prevents invisible aliases in both the service and raw SQL', async () => {
    const current = await create('기본'.normalize('NFD'));
    expect(current.name).toBe('기본');
    await expect(create('기본')).rejects.toMatchObject({ code: 'duplicate' });
    const [base] = await t.db
      .select()
      .from(liquidityPresetVersions)
      .where(eq(liquidityPresetVersions.id, current.id));
    const insert = (name: string) =>
      t.db.insert(liquidityPresetVersions).values({ ...base!, id: randomUUID(), name });
    for (const name of [
      '표준'.normalize('NFD'),
      '표준\u200b',
      '\u3164',
      '표준\ufe0f',
      '가\ufeff나',
      '표준\u{e0100}',
      '기본\u2800',
      '기본  A',
      '기본\u00a0A',
      '기본\u3000A',
    ]) {
      await expect(create(name)).rejects.toMatchObject({ code: 'invalid' });
      await expect(insert(name)).rejects.toMatchObject({ cause: { code: '23514' } });
    }
    await expect(insert('맞춤'.normalize('NFD'))).rejects.toMatchObject({
      cause: { code: '23514' },
    });
    expect(await audit()).toHaveLength(1);
  });

  it('rejects a deviation reason made only of JavaScript whitespace in a direct draft insert', async () => {
    const { id, version } = await create();
    for (const blank of ['\ufeff', ' \u00a0\ufeff\u2009 ', '\u2028\u2029']) {
      await expect(
        t.db.insert(marketLiquidityVersions).values({
          marketId,
          version: 1,
          ...core,
          ...caps,
          b: 100,
          presetId: id,
          presetVersion: version,
          createdBy: adminId,
          createdAt: new Date(),
          reason: blank,
        }),
      ).rejects.toMatchObject({
        cause: { code: '23514', message: 'liquidity version requires a reason' },
      });
    }
    expect(await t.db.select().from(marketLiquidityVersions)).toEqual([]);
  });

  it('takes only the caps of the preset that a direct draft insert names', async () => {
    const { id, version } = await create();
    const insert = (patch: Partial<typeof marketLiquidityVersions.$inferInsert>) =>
      t.db.transaction(async (tx) => {
        await tx.insert(marketLiquidityVersions).values({
          marketId,
          version: 1,
          ...core,
          ...caps,
          presetId: id,
          presetVersion: version,
          createdBy: adminId,
          createdAt: new Date(),
          reason,
          ...patch,
        });
        await tx
          .update(markets)
          .set({ currentLiquidityVersion: 1, contentVersion: sql`${markets.contentVersion}+1` })
          .where(eq(markets.id, marketId));
      });
    for (const patch of [{ supplyIncreaseCap: 13 }, { supplyDecreaseCap: 44 }, { trialCap: 5 }]) {
      await expect(insert(patch)).rejects.toMatchObject({
        cause: { code: '23514', message: 'a version copies the selected preset caps' },
      });
    }
    // Neither the caps nor the pin has a default.
    for (const column of [
      'supplyIncreaseCap',
      'supplyDecreaseCap',
      'trialCap',
      'presetId',
    ] as const) {
      await expect(insert({ [column]: null })).rejects.toMatchObject({ cause: { code: '23502' } });
    }
    await insert({});
    expect(await readMarketMakerConfig(t.db, marketId)).toMatchObject({ presetId: id, ...caps });
  });

  it('rejects a direct insert using a snapshot from before an archive', async () => {
    const { id, version } = await create();
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
        await tx.select().from(liquidityPresetVersions);
        await change({ action: 'archive', id, version, reason });
        await tx.insert(marketLiquidityVersions).values({
          marketId,
          version: 1,
          ...core,
          ...caps,
          presetId: id,
          presetVersion: version,
          createdBy: adminId,
          createdAt: new Date(),
          reason,
        });
      }),
    ).rejects.toMatchObject({
      cause: { code: '40001', message: 'draft preset selection requires a fresh snapshot' },
    });
  });

  it('rechecks the administrator profile if a concurrent role change invalidates the snapshot', async () => {
    const { id } = await create();
    await expect(
      t.db.transaction(async (tx) => {
        await tx.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`);
        const [v] = await tx
          .select()
          .from(liquidityPresetVersions)
          .where(eq(liquidityPresetVersions.id, id));
        await t.db.execute(sql`UPDATE profiles SET role='user' WHERE user_id=${adminId}`);
        await tx.insert(liquidityPresetVersions).values({ ...v!, version: 2, b: 100 });
      }),
    ).rejects.toMatchObject({ cause: { code: '40001' } });
    expect(await audit()).toHaveLength(1);
  });

  it('rechecks the selected revision after waiting for archive', async () => {
    const { id, version } = await create();
    const client = await t.db.$client.connect();
    let pending: ReturnType<typeof save> | undefined;
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO liquidity_preset_versions SELECT
        id,version+1,name,true,budget_coin,max_loss_coin,b,quantity,safety_ticks,
        supply_increase_cap,supply_decrease_cap,trial_cap,'보관',created_by,now()
        FROM liquidity_preset_versions WHERE id=$1`,
        [id],
      );
      pending = save(null, { id, version });
      const rejected = expect(pending).rejects.toMatchObject({ code: 'archived' });
      await waitForLockWaiter(client, 'selection waiting for archive');
      await client.query('COMMIT');
      await rejected;
    } finally {
      await client.query('ROLLBACK');
      client.release();
      await pending?.catch(() => undefined);
    }
    expect(await readMarketMakerConfig(t.db, marketId)).toBeNull();
  });

  it('enforces the same immutable history, group and selection constraints for direct SQL writers', async () => {
    const { id } = await create();
    const [v1] = await t.db
      .select()
      .from(liquidityPresetVersions)
      .where(eq(liquidityPresetVersions.id, id));
    const raw = (patch: Partial<typeof liquidityPresetVersions.$inferInsert>) =>
      t.db.insert(liquidityPresetVersions).values({ ...v1!, version: 2, ...patch });
    const member = (await createUser(t.db)).user.id;
    for (const patch of [
      { version: 3, b: 100 },
      { createdBy: member, b: 100 },
      { reason: '\t', b: 100 },
      { name: '새 이름', b: 100 },
      { b: 100, budgetCoin: 20000n },
      { archived: true, b: 100 },
      { trialCap: 0 },
      { supplyIncreaseCap: null },
      { supplyIncreaseCap: null, supplyDecreaseCap: null },
      { trialCap: null },
      { b: null },
      { maxLossCoin: 10001n },
      { id: standard, version: 1, name: '표준', createdBy: null },
      { id: randomUUID(), version: 1, name: '표준' },
      {},
    ]) {
      await expect(raw(patch)).rejects.toMatchObject({ cause: { code: '23514' } });
    }
    await expect(t.db.update(liquidityPresetVersions).set({ b: 20 })).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    await expect(t.db.delete(liquidityPresetVersions)).rejects.toMatchObject({
      cause: { code: '42501' },
    });
    await raw({ b: 100 });
    const bypass = (presetVersion: number) =>
      t.db.transaction(async (tx) => {
        await tx.insert(marketLiquidityVersions).values({
          marketId,
          version: 1,
          ...core,
          ...caps,
          presetId: id,
          presetVersion,
          createdBy: adminId,
          createdAt: new Date(),
          reason,
        });
        await tx
          .update(markets)
          .set({ currentLiquidityVersion: 1 })
          .where(eq(markets.id, marketId));
      });
    await expect(bypass(1)).rejects.toMatchObject({ cause: { code: '23514' } });
    await raw({ version: 3, b: 100, archived: true });
    expect((await audit()).map(({ payload }) => payload?.action)).toEqual([
      'create',
      'revise',
      'archive',
    ]);
    await expect(bypass(3)).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(raw({ version: 4 })).rejects.toMatchObject({ cause: { code: '23514' } });
  });
});
