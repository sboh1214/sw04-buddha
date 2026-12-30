import {
  CLAUDE_GENERATION_SETTINGS,
  RELEASE_SETTINGS,
  START_COIN_SETTING,
  type ReleaseSettingStatus,
} from '@buddha/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from './client.js';
import { getReleaseSetting, lockReleaseSettings } from './release-settings.js';
import { adminActions } from './schema/admin-actions.js';
import { releaseSettings } from './schema/release-settings.js';
import { createUser, setReleaseSetting } from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { waitForLockWaiter } from './test/wait.js';

type State = { status: ReleaseSettingStatus; value: unknown };
const undecided: State = { status: 'undecided', value: null };
const { dailyUsd } = CLAUDE_GENERATION_SETTINGS;

describe.skipIf(!hasTestDb())('values in force without a row, in the database', () => {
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

  /** A first change whose record says the item held `before`. */
  const first = (key: string, before: State, after: State) =>
    t.db.transaction(async (tx) => {
      const at = new Date();
      await tx.insert(adminActions).values({
        adminId,
        type: 'release_setting_change',
        targetType: 'release_setting',
        targetId: key,
        payload: { key, before, after, reason: '시험' },
        createdAt: at,
      });
      await tx.insert(releaseSettings).values({ key, ...after, updatedAt: at, updatedBy: adminId });
    });

  it('names the same values in the change-record trigger as in the registry', async () => {
    const { rows } = await t.db.execute<{ source: string }>(sql`
      SELECT prosrc AS source FROM pg_proc
       WHERE proname = 'release_settings_require_change_record'`);
    const [, literal] = /in_force constant jsonb := '([^']*)'::jsonb/.exec(rows[0]!.source)!;
    expect(JSON.parse(literal!)).toEqual(
      Object.fromEntries(
        [...RELEASE_SETTINGS.values()]
          .filter((definition) => definition.inForceUnset)
          .map((definition) => [definition.key, definition.launch]),
      ),
    );
  });

  it('accepts a first change only from the state the item really held', async () => {
    const inForce = [...RELEASE_SETTINGS.values()].filter((d) => d.inForceUnset);
    // A launch value that only waits for the launch action is not what the item holds.
    const items = [...inForce, START_COIN_SETTING];
    for (const { key, launch, inForceUnset } of items) {
      const held: State = inForceUnset ? { status: 'approved', value: launch } : undecided;
      const others: State[] = [
        inForceUnset ? undecided : { status: 'approved', value: launch },
        { status: 'test', value: held.value },
        { status: 'approved', value: 'another' },
      ];
      const after: State = { status: 'test', value: 7 };
      for (const before of others) {
        await expect(first(key, before, after), key).rejects.toMatchObject({
          cause: { code: '23000' },
        });
      }
      await first(key, held, after);
    }
    expect(await t.db.select().from(releaseSettings)).toHaveLength(items.length);
    expect(await t.db.select().from(adminActions)).toHaveLength(items.length);
  });

  it('reads the value in force until a row is stored, and 미정 after an admin chose it', async () => {
    const read = () => getReleaseSetting(t.db, RELEASE_SETTINGS, dailyUsd);
    const { key } = dailyUsd;
    expect(await read()).toEqual({ key, status: 'approved', value: 5 });
    await setReleaseSetting(t.db, { adminId, key, ...undecided });
    expect(await read()).toEqual({ key, ...undecided });
    await setReleaseSetting(t.db, { adminId, key, status: 'approved', value: 12 });
    expect(await read()).toEqual({ key, status: 'approved', value: 12 });
    const records = await t.db
      .select({ payload: adminActions.payload })
      .from(adminActions)
      .orderBy(adminActions.createdAt);
    expect(records.map((row) => (row.payload as { before: State }).before)).toEqual([
      { status: 'approved', value: 5 },
      undecided,
    ]);
  });

  it('holds a setting nobody stored yet against a change, but not against other readers', async () => {
    const { key } = dailyUsd;
    let change!: Promise<void>;
    await t.db.transaction(async (tx) => {
      await lockReleaseSettings(tx, [key], 'read');
      await t.db.transaction((other) => lockReleaseSettings(other, [key], 'read'));
      // As the API changes it: the lock first, then the row.
      change = t.db.transaction(async (admin) => {
        await lockReleaseSettings(admin, [key], 'write');
        await setReleaseSetting(admin as unknown as Db, {
          adminId,
          key,
          status: 'approved',
          value: 12,
        });
      });
      await waitForLockWaiter(t.db.$client, 'the change waits for the reader');
      expect((await getReleaseSetting(tx, RELEASE_SETTINGS, dailyUsd)).value).toBe(5);
    });
    await change;
    expect((await getReleaseSetting(t.db, RELEASE_SETTINGS, dailyUsd)).value).toBe(12);
  });
});
