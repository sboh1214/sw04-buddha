import { randomUUID } from 'node:crypto';
import {
  changeLiquidityPresetBodySchema,
  liquidityPresetChangedGroup,
  liquidityPresetRefSchema,
  type ChangeLiquidityPresetBody,
  type LiquidityPreset,
  type LiquidityPresetPin,
  type LiquidityPresetRef,
  type LiquidityPresetValues,
  type ReleaseSettingsRegistry,
} from '@buddha/shared';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import {
  liquidityPresetVersions as versions,
  marketLiquidityVersions as configs,
  profiles,
} from './schema/index.js';
import { clockTimestamp, lockAdminRoles, type StatementExecutor } from './tx-helpers.js';

export const STANDARD_LIQUIDITY_PRESET_ID = '00000000-0000-4000-8000-000000000427';
type Reader = Pick<Db, 'select'>;
type Writer = Reader & Pick<Db, 'insert'> & StatementExecutor;
type PresetRow = typeof versions.$inferSelect;
type MarketVersion = Pick<typeof configs.$inferSelect, 'marketId' | 'version'>;
type WithoutAccount<T> = T extends unknown ? Omit<T, 'expectedAccountId'> : never;
type Refusal =
  | 'not_found'
  | 'forbidden'
  | 'stale'
  | 'standard'
  | 'archived'
  | 'duplicate'
  | 'mixed'
  | 'unchanged'
  | 'invalid';
export class LiquidityPresetError extends Error {
  readonly code: Refusal;
  constructor(code: Refusal) {
    super(`Liquidity preset change refused: ${code}`);
    this.name = 'LiquidityPresetError';
    this.code = code;
  }
}

function project(row: PresetRow): LiquidityPreset {
  return {
    id: row.id,
    version: row.version,
    name: row.name,
    standard: row.id === STANDARD_LIQUIDITY_PRESET_ID,
    archived: row.archived,
    settings: {
      budgetCoin: row.budgetCoin?.toString() ?? null,
      maxLossCoin: row.maxLossCoin?.toString() ?? null,
      b: row.b,
      levels: row.levels,
      quantity: row.quantity,
      safetyTicks: row.safetyTicks,
      supplyCaps:
        row.supplyIncreaseCap === null || row.supplyDecreaseCap === null
          ? null
          : { increaseQty: row.supplyIncreaseCap, decreaseQty: row.supplyDecreaseCap },
      trialCap: row.trialCap,
    },
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy,
  };
}

/** One snapshot, newest first within each preset. The SQL standard follows
 * all existing defaults even through withdrawals. A GET after a reset must
 * not need a write to expose the undecided first version. */
export async function listLiquidityPresets(
  reader: Reader,
  _registry?: ReleaseSettingsRegistry,
): Promise<LiquidityPreset[]> {
  const rows = await reader
    .select()
    .from(versions)
    .orderBy(
      desc(eq(versions.id, STANDARD_LIQUIDITY_PRESET_ID)),
      versions.name,
      versions.id,
      desc(versions.version),
    );
  const archived = new Set(rows.filter((row) => row.archived).map((row) => row.id));
  const items = rows.map((row) => ({ ...project(row), archived: archived.has(row.id) }));
  if (!items[0]?.standard) {
    items.unshift({
      id: STANDARD_LIQUIDITY_PRESET_ID,
      version: 1,
      name: '표준',
      standard: true,
      archived: false,
      createdBy: null,
      createdAt: null,
      reason: '출시 설정 표준값',
      settings: {
        budgetCoin: null,
        maxLossCoin: null,
        b: null,
        levels: null,
        quantity: null,
        safetyTicks: null,
        supplyCaps: null,
        trialCap: null,
      },
    });
  }
  return items;
}

async function latest(tx: Reader, id: string) {
  const [row] = await tx
    .select()
    .from(versions)
    .where(eq(versions.id, id))
    .orderBy(desc(versions.version))
    .limit(1);
  return row;
}

function requireActive(row: PresetRow | undefined, version?: number) {
  if (!row) throw new LiquidityPresetError('not_found');
  if (row.archived) throw new LiquidityPresetError('archived');
  if (version !== undefined && row.version !== version) throw new LiquidityPresetError('stale');
  return row;
}

/** Same per-preset lock as migration 0125. Separate SELECT after waiting
 * sees a revision/withdrawal that committed during the wait. */
export async function resolveLiquidityPreset(
  tx: Reader & StatementExecutor,
  ref?: LiquidityPresetRef,
): Promise<LiquidityPreset> {
  const requested = liquidityPresetRefSchema.optional().safeParse(ref);
  if (!requested.success) throw new LiquidityPresetError('invalid');
  const id = requested.data?.id ?? STANDARD_LIQUIDITY_PRESET_ID;
  // Avoid a shared -> exclusive upgrade on two simultaneous first saves.
  if (id === STANDARD_LIQUIDITY_PRESET_ID && !(await latest(tx, id))) {
    await tx.execute(sql`SELECT sync_liquidity_standard()`);
  } else {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock_shared(hashtext('buddha:liquidity_presets'),hashtext(${id}))`,
    );
  }
  return project(requireActive(await latest(tx, id), requested.data?.version));
}

/** The caller has checked the expected account and owns the transaction.
 * Each new version, including archive, appends a matching admin_actions row in 0125. */
export async function changeLiquidityPreset(
  tx: Writer,
  actorId: string,
  body: WithoutAccount<ChangeLiquidityPresetBody>,
): Promise<LiquidityPreset> {
  const parsed = changeLiquidityPresetBodySchema.safeParse({ ...body, expectedAccountId: actorId });
  if (!parsed.success) throw new LiquidityPresetError('invalid');
  const input = parsed.data;
  await lockAdminRoles(tx, 'shared');
  const [actor] = await tx
    .select({ role: profiles.role, closedAt: profiles.closedAt })
    .from(profiles)
    .where(eq(profiles.userId, actorId));
  if (actor?.role !== 'admin' || actor.closedAt !== null)
    throw new LiquidityPresetError('forbidden');

  let ref: LiquidityPresetRef & { name: string };
  let settings: LiquidityPresetValues;
  if (input.action === 'create') {
    ref = { id: randomUUID(), version: 1, name: input.name };
    settings = input.settings;
  } else {
    if (input.id === STANDARD_LIQUIDITY_PRESET_ID) throw new LiquidityPresetError('standard');
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext('buddha:liquidity_presets'),hashtext(${input.id}))`,
    );
    const current = project(requireActive(await latest(tx, input.id), input.version));
    ref = { id: current.id, version: current.version + 1, name: current.name };
    settings = current.settings;
    if (input.action === 'revise') {
      const group = liquidityPresetChangedGroup(current.settings, input.settings);
      if (group === 'mixed' || group === 'unchanged') throw new LiquidityPresetError(group);
      settings = input.settings;
    }
  }
  const { budgetCoin, maxLossCoin, supplyCaps, ...other } = settings;
  if (budgetCoin === null || maxLossCoin === null) throw new LiquidityPresetError('invalid');
  const [row] = await tx
    .insert(versions)
    .values({
      ...ref,
      ...other,
      budgetCoin: BigInt(budgetCoin),
      maxLossCoin: BigInt(maxLossCoin),
      supplyIncreaseCap: supplyCaps?.increaseQty ?? null,
      supplyDecreaseCap: supplyCaps?.decreaseQty ?? null,
      archived: input.action === 'archive',
      reason: input.reason,
      createdBy: actorId,
      createdAt: await clockTimestamp(tx),
    })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new LiquidityPresetError(input.action === 'create' ? 'duplicate' : 'stale');
  return project(row);
}

export function liquidityPresetPinKey(row: MarketVersion) {
  return `${row.marketId}:${row.version}`;
}

function deviates(config: typeof configs.$inferSelect, preset: PresetRow) {
  for (const key of [
    'budgetCoin',
    'maxLossCoin',
    'b',
    'levels',
    'quantity',
    'safetyTicks',
  ] as const) {
    if (preset[key] !== null && preset[key] !== config[key]) return true;
  }
  if (config.m15Rules) {
    for (const key of ['supplyIncreaseCap', 'supplyDecreaseCap', 'trialCap'] as const) {
      if (
        (preset.id !== STANDARD_LIQUIDITY_PRESET_ID || preset[key] !== null) &&
        preset[key] !== config[key]
      )
        return true;
    }
  }
  return false;
}

/** Historical pins survive both revision and archive. Legacy rows have no
 * pin and are not silently compared to today's standard. One batched read. */
export async function readLiquidityPresetPins(
  reader: Reader,
  rows: readonly MarketVersion[],
): Promise<Map<string, LiquidityPresetPin>> {
  const pins = new Map<string, LiquidityPresetPin>();
  if (!rows.length) return pins;
  const requested = rows.map((row) => sql`(${row.marketId}::uuid,${row.version}::integer)`);
  const configsWithPins = await reader
    .select({ config: configs, preset: versions })
    .from(configs)
    .innerJoin(
      versions,
      and(eq(configs.presetId, versions.id), eq(configs.presetVersion, versions.version)),
    )
    .where(sql`(${configs.marketId},${configs.version}) IN (${sql.join(requested, sql`,`)})`);
  for (const { config, preset } of configsWithPins) {
    pins.set(liquidityPresetPinKey(config), {
      id: preset.id,
      version: preset.version,
      name: preset.name,
      deviated: deviates(config, preset),
    });
  }
  return pins;
}
