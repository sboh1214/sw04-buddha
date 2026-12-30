import {
  readReleaseSetting,
  type ReleaseSettingDefinition,
  type ReleaseSettingReading,
  type ReleaseSettingsRegistry,
  type ReleaseSettingValue,
} from '@buddha/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Db } from './client.js';
import { releaseSettings } from './schema/release-settings.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * `release_settings.value` for a select list, read as JSON text and parsed here once. node-postgres
 * already parses jsonb, and drizzle's jsonb reader then `JSON.parse`s any STRING it is handed once
 * more — so through the column itself a stored string that is JSON text (`"24"`, `"null"`) would
 * come back as 24 or null. Object values are not affected; a top-level string value is, and an
 * item may well hold one. Every reader of the table selects this, never the bare column.
 */
export const storedReleaseSettingValue = sql<unknown>`${releaseSettings.value}::text`.mapWith(
  (text: string): unknown => JSON.parse(text),
);

/**
 * Holds the settings `keys` until the transaction ends: `write` for the one change of a key at a
 * time, `read` for work that must keep them as it reads them. In key order, in one statement, and
 * an advisory lock because a key nobody has changed yet has no row to lock.
 */
export async function lockReleaseSettings(
  tx: Tx,
  keys: readonly string[],
  mode: 'read' | 'write',
): Promise<void> {
  if (keys.length === 0) return;
  const lock = sql.raw(mode === 'write' ? 'pg_advisory_xact_lock' : 'pg_advisory_xact_lock_shared');
  const names = [...keys].sort().map((key) => sql`${`release_setting:${key}`}`);
  await tx.execute(
    sql`SELECT ${lock}(hashtext(name)) FROM unnest(ARRAY[${sql.join(names, sql`, `)}]::text[]) AS name`,
  );
}

/**
 * The one way server code reads a release setting (#170): the stored row of `definition`, through
 * `readReleaseSetting` (@buddha/shared) — so only the very definition object `registry` holds is
 * read, a key with no row reads as the value in force from the start or `undecided`, `undecided`
 * comes back with no value and any other status with the value its schema types.
 * apps/api reads through `ReleaseSettingsService.get` (its injected registry), the worker calls
 * this with RELEASE_SETTINGS, and a write here that reads one inside its own transaction takes the
 * registry from its caller (`placeOrder`'s `order.accepting`: the API passes its injected one,
 * the worker none, so RELEASE_SETTINGS; docs/SETTINGS.md '값 읽기'). A value applies to work started
 * after it changed (owner decision 2026-10-13): read it once when the work begins, inside that
 * work's transaction when it has one. Throws a plain Error for an unregistered definition or a
 * stored value that no longer fits.
 */
export async function getReleaseSetting<T extends ReleaseSettingValue>(
  executor: Db | Tx,
  registry: ReleaseSettingsRegistry,
  definition: ReleaseSettingDefinition<T>,
): Promise<ReleaseSettingReading<T>> {
  const [row] = await executor
    .select({ status: releaseSettings.status, value: storedReleaseSettingValue })
    .from(releaseSettings)
    .where(eq(releaseSettings.key, definition.key))
    .limit(1);
  return readReleaseSetting(registry, definition, row);
}

/** Coupled values must share a statement snapshot even when the caller uses READ COMMITTED.
 * Preserve the same registered-definition and value validation as the individual reader.
 */
export function getReleaseSettings<const D extends readonly ReleaseSettingDefinition[]>(
  executor: Pick<Db | Tx, 'select'>,
  registry: ReleaseSettingsRegistry,
  definitions: D,
): Promise<{
  -readonly [K in keyof D]: D[K] extends ReleaseSettingDefinition<infer V>
    ? ReleaseSettingReading<V>
    : never;
}>;
export function getReleaseSettings<T extends ReleaseSettingValue>(
  executor: Pick<Db | Tx, 'select'>,
  registry: ReleaseSettingsRegistry,
  definitions: readonly ReleaseSettingDefinition<T>[],
): Promise<ReleaseSettingReading<T>[]>;
export async function getReleaseSettings(
  executor: Pick<Db | Tx, 'select'>,
  registry: ReleaseSettingsRegistry,
  definitions: readonly ReleaseSettingDefinition[],
): Promise<ReleaseSettingReading[]> {
  return (await readReleaseSettingVersions(executor, registry, definitions)).map(
    (row) => row.reading,
  );
}

/** A running observation may span many transactions. Keep the setting's
 * version and value in the same snapshot, even across an unset and reset. */
export async function readReleaseSettingVersions(
  executor: Pick<Db | Tx, 'select'>,
  registry: ReleaseSettingsRegistry,
  definitions: readonly ReleaseSettingDefinition[],
) {
  if (definitions.length === 0) return [];
  const rows = await executor
    .select({
      key: releaseSettings.key,
      status: releaseSettings.status,
      value: storedReleaseSettingValue,
      updatedAt: releaseSettings.updatedAt,
    })
    .from(releaseSettings)
    .where(
      inArray(
        releaseSettings.key,
        definitions.map((definition) => definition.key),
      ),
    );
  const byKey = new Map(rows.map((row) => [row.key, row]));
  return definitions.map((definition) => {
    const row = byKey.get(definition.key);
    return { reading: readReleaseSetting(registry, definition, row), updatedAt: row?.updatedAt };
  });
}
