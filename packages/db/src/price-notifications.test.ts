import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import {
  MARKET_PRICE_MOVED_NOTIFICATION,
  NOTIFICATION_EVENT_KEY_PATTERN,
  ORDER_ACCEPTING_SETTING,
  PRICE_ALERT_SETTINGS,
  PUBLIC_MARKET_STATUSES,
  RELEASE_SETTINGS,
  type MarketStatus,
  type ReleaseSettingStatus,
} from '@buddha/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { dayBefore, lastFillOf, marketPriceAt } from './market-stats.js';
import { runMarketMakerCycle } from './market-maker-cycle.js';
import {
  createNotifications,
  setNotificationCategory,
  type NotificationOutcome,
} from './notifications.js';
import { placeOrder, type PlaceOrderInput } from './orders.js';
import { readWatchSwitch, setPriceAlert } from './price-alert-switch.js';
import {
  priceAlertAudience,
  priceAlertInputs,
  priceMovedNotificationInputs,
  priceMoveOf,
  readPriceAlertRule,
  type PriceAlertIntake,
} from './price-notifications.js';
import {
  fills,
  marketWatchEvents,
  marketWatches,
  markets,
  notificationInboxes,
  notificationKeys,
  notifications,
} from './schema/index.js';
import {
  closeAccount,
  createMarket,
  createOpenedMarket,
  createUser,
  createWatch,
  setReleaseSetting,
} from './test/factories.js';
import { connectTestDb, hasTestDb, type TestDb } from './test/harness.js';
import { mintTestPairs } from './test/ledger.js';
import { createTestPriceAlert } from './test/notifications.js';
import { approveFillClassification, requestFillClassification } from './test/observation.js';
import {
  cancelTestOrder,
  createFillRecord,
  openOrderIntake,
  passMarketClose,
  placeTestOrder,
  tradeOnce,
} from './test/orders.js';
import { waitForLockWaiter } from './test/wait.js';

/*
 * 관심 시장 가격 변동 알림 (#146, ADR-0183; owner answers 146-1…146-16): the pure gates and
 * builders, the producer through the real intakes of both fill paths (`placeTestOrder` delivers
 * like the API's F1, `runMarketMakerCycle` is F2), the switch's own reads and writes, the races,
 * and the static pins of who builds the alerts and of the fill paths they ride on (ADR-0183 I-23).
 */

const HOUR = 3_600_000;
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR);

describe('priceMoveOf (146-3, 146-11)', () => {
  it('tells a change of at least the threshold either way, none without a baseline or below it', () => {
    expect(priceMoveOf({ lastPrice: 45, baseline: null, thresholdPp: 5 })).toBeNull();
    expect(priceMoveOf({ lastPrice: 44, baseline: 40, thresholdPp: 5 })).toBeNull();
    expect(priceMoveOf({ lastPrice: 45, baseline: 40, thresholdPp: 5 })).toBe(5);
    expect(priceMoveOf({ lastPrice: 35, baseline: 40, thresholdPp: 5 })).toBe(-5);
    expect(priceMoveOf({ lastPrice: 36, baseline: 40, thresholdPp: 5 })).toBeNull();
    // A change of 0 never, whatever the threshold (the badge hides 0).
    expect(priceMoveOf({ lastPrice: 40, baseline: 40, thresholdPp: 1 })).toBeNull();
    expect(priceMoveOf({ lastPrice: 40, baseline: 40, thresholdPp: 0 })).toBeNull();
    expect(priceMoveOf({ lastPrice: 99, baseline: 1, thresholdPp: 98 })).toBe(98);
    expect(priceMoveOf({ lastPrice: 1, baseline: 99, thresholdPp: 98 })).toBe(-98);
  });
});

describe('priceMovedNotificationInputs (146-5)', () => {
  it('builds one input per member: the price, the change, the fill’s ISO instant, keyed by the fill', () => {
    const at = new Date('2026-11-29T05:05:00.000Z');
    const inputs = priceMovedNotificationInputs(
      ['user-b', 'user-a'],
      { slug: 'first-snow', title: '첫눈이 올까' },
      { lastPrice: 62, change: -12, at, lastFillId: 77 },
    );
    expect(inputs).toEqual(
      ['user-b', 'user-a'].map((userId) => ({
        userId,
        type: 'market_price_moved',
        eventKey: 'fill:77',
        occurredAt: at,
        target: { kind: 'market', slug: 'first-snow' },
        params: {
          marketTitle: '첫눈이 올까',
          lastPrice: 62,
          change: -12,
          lastFillAt: '2026-11-29T05:05:00.000Z',
        },
      })),
    );
    for (const input of inputs) {
      expect(NOTIFICATION_EVENT_KEY_PATTERN.test(input.eventKey)).toBe(true);
      expect(input.mergeKey).toBeUndefined();
      expect(MARKET_PRICE_MOVED_NOTIFICATION.params.safeParse(input.params).success).toBe(true);
    }
    expect(
      priceMovedNotificationInputs(
        [],
        { slug: 's', title: 't' },
        {
          lastPrice: 62,
          change: 12,
          at,
          lastFillId: 1,
        },
      ),
    ).toEqual([]);
  });
});

// ---- static ------------------------------------------------------------------------------------

const ROOT = new URL('../../../', import.meta.url);
const read = (file: string) => readFileSync(new URL(file, ROOT), 'utf8');

/** Every production source of every app and package (order-notifications.test.ts's scan). */
function sourceFiles(): string[] {
  return ['apps', 'packages'].flatMap((group) =>
    readdirSync(new URL(`${group}/`, ROOT), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => {
        const src = `${group}/${entry.name}/src`;
        let files: string[];
        try {
          files = readdirSync(new URL(`${src}/`, ROOT), { recursive: true, encoding: 'utf8' });
        } catch {
          return [];
        }
        return files
          .map((file) => file.replaceAll('\\', '/'))
          .filter((file) => /\.(ts|tsx|mts)$/.test(file) && !/\.test\.tsx?$/.test(file))
          .map((file) => `${src}/${file}`)
          .filter((file) => !file.startsWith('packages/db/src/test/'));
      }),
  );
}

/** `source` without its comments (block and line), so a pin reads code only. */
const codeOf = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** A call of `name` that is not its definition (`function name(`). */
const callOf = (name: string) => new RegExp(String.raw`(?<!function\s+)\b${name}\(`);

/** The text of `name`'s exported function in `source`, up to its closing brace at column 0. */
function functionText(source: string, name: string): string {
  const start = source.indexOf(`export async function ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return source.slice(start, source.indexOf('\n}\n', start) + 2);
}

describe('who builds the price alerts, and the fill paths they ride on (#146, static; ADR-0183 I-23)', () => {
  const files = sourceFiles();
  const callers = (name: string) =>
    files.filter((file) => callOf(name).test(codeOf(read(file)))).sort();

  it('reads the source tree (the scan is not empty)', () => {
    expect(files).toEqual(expect.arrayContaining(['packages/db/src/orders.ts']));
    expect(files.some((file) => file.startsWith('packages/db/src/test/'))).toBe(false);
  });

  it('(a) builds them in placeOrder alone: priceAlertInputs from orders.ts, its builder and audience only inside it', () => {
    expect(callOf('priceAlertInputs').test('export async function priceAlertInputs(')).toBe(false);
    expect(callOf('priceAlertInputs').test('await priceAlertInputs(tx, {')).toBe(true);
    expect(callers('priceAlertInputs')).toEqual(['packages/db/src/orders.ts']);
    expect(callers('priceMovedNotificationInputs')).toEqual([
      'packages/db/src/price-notifications.ts',
    ]);
    expect(callers('priceAlertAudience')).toEqual(['packages/db/src/price-notifications.ts']);
    // No other production source names the type's definition to build an input with it.
    expect(
      files.filter(
        (file) =>
          /\bMARKET_PRICE_MOVED_NOTIFICATION\.type\b/.test(codeOf(read(file))) &&
          file !== 'packages/db/src/price-notifications.ts',
      ),
    ).toEqual([]);
  });

  it('(b) reads the audience with no row lock, and never a profile or an inbox', () => {
    const module = codeOf(read('packages/db/src/price-notifications.ts'));
    const audience = functionText(module, 'priceAlertAudience');
    for (const text of [audience, module]) {
      expect(text).not.toMatch(/\bFOR\s+(UPDATE|SHARE|KEY\s+SHARE|NO\s+KEY\s+UPDATE)\b/i);
      expect(text).not.toMatch(/\.for\(/);
      expect(text).not.toMatch(/\bprofiles\b|notification_inboxes|notificationInboxes/);
    }
    // It writes nothing either: no insert, update or delete, and no createNotifications.
    expect(module).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b|\.(insert|update|delete)\(/);
    expect(module).not.toMatch(/\bcreateNotifications\(/);
    expect(audience).toMatch(/FROM market_watches w/);
    expect(audience).toMatch(/NOT EXISTS/);
  });

  it('(c) has F1 and F2 pass the intake’s notifications verbatim to their one createNotifications', () => {
    const one = (file: string, argument: RegExp) => {
      const code = codeOf(read(file));
      expect(code.match(/\bcreateNotifications\(/g), file).toHaveLength(1);
      expect(code, file).toMatch(argument);
    };
    one(
      'apps/api/src/trades/order.service.ts',
      /createNotifications\(tx,\s*placed\.notifications\)/,
    );
    one(
      'packages/db/src/market-maker-cycle.ts',
      /createNotifications\(\s*tx,\s*placed\.flatMap\(\(result\) => result\.notifications\),?\s*\)/,
    );
  });

  it('(d) runs both fill paths in the default READ COMMITTED: no isolation level set', () => {
    for (const file of [
      'apps/api/src/trades/order.service.ts',
      'apps/worker/src/jobs/market-maker.ts',
      'packages/db/src/market-maker-cycle.ts',
      'packages/db/src/orders.ts',
    ]) {
      expect(codeOf(read(file)), file).not.toMatch(/isolationLevel|ISOLATION\s+LEVEL/i);
    }
  });

  it('(e) keeps F2 to one filling placement per transaction: the cycle returns after the first', () => {
    expect(codeOf(read('packages/db/src/market-maker-cycle.ts'))).toMatch(
      /if \(result\.fills\.length > 0\) return await finish\('ready', null\);/,
    );
  });
});

// ---- integration -------------------------------------------------------------------------------

/** A gate one transaction waits at until the test opens it. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

describe.skipIf(!hasTestDb())('가격 변동 알림 against the test database (#146)', () => {
  let t: TestDb;
  let adminId: string;

  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
    adminId = (await createUser(t.db, { role: 'admin' })).user.id;
    await openOrderIntake(t.db, { adminId });
  });

  /** Both settings at `status` (default 승인됨) with these values (146-4). */
  const settings = async (
    thresholdPp: number,
    intervalHours: number,
    status: ReleaseSettingStatus = 'approved',
  ) => {
    for (const [definition, value] of [
      [PRICE_ALERT_SETTINGS.thresholdPp, thresholdPp],
      [PRICE_ALERT_SETTINGS.intervalHours, intervalHours],
    ] as const) {
      await setReleaseSetting(t.db, {
        adminId,
        key: definition.key,
        status,
        value: status === 'undecided' ? null : value,
      });
    }
  };
  const setOne = (key: string, status: ReleaseSettingStatus, value: number) =>
    setReleaseSetting(t.db, { adminId, key, status, value: status === 'undecided' ? null : value });

  const member = async () => (await createUser(t.db, { balanceCoin: 10_000n })).user.id;
  const members = async (count: number) => {
    const ids: string[] = [];
    for (let index = 0; index < count; index++) ids.push(await member());
    return ids;
  };

  /**
   * An OPEN market whose 시장가격 is `priceBefore` and whose price 24 hours ago is `baseline`: a
   * fill record `baselineHoursAgo` hours back at it, and — when the price moved since — one an
   * hour ago at `priceBefore`, the market's statistics matching the last (`createFillRecord`
   * moves none). `baseline` null: no fill before; `priceBefore` null: no price yet.
   */
  const market = async (
    input: {
      baseline?: number | null;
      priceBefore?: number | null;
      baselineHoursAgo?: number;
      title?: string;
    } = {},
  ) => {
    const baseline = input.baseline === undefined ? 40 : input.baseline;
    const priceBefore = input.priceBefore === undefined ? baseline : input.priceBefore;
    const m = await createMarket(t.db, {
      createdBy: adminId,
      ...(input.title === undefined ? {} : { title: input.title }),
    });
    const [x, y] = [await member(), await member()];
    let last: Date | null = null;
    if (baseline !== null) {
      last = hoursAgo(input.baselineHoursAgo ?? 25);
      await createFillRecord(t.db, {
        marketId: m.id,
        incomingOwnerId: x,
        restingOwnerId: y,
        priceCoin: baseline,
        createdAt: last,
      });
    }
    if (priceBefore !== null && priceBefore !== baseline) {
      last = hoursAgo(1);
      await createFillRecord(t.db, {
        marketId: m.id,
        incomingOwnerId: x,
        restingOwnerId: y,
        priceCoin: priceBefore,
        createdAt: last,
      });
    }
    if (priceBefore !== null) {
      await t.db
        .update(markets)
        .set({ lastPrice: priceBefore, lastFillAt: last })
        .where(eq(markets.id, m.id));
    }
    return (await t.db.select().from(markets).where(eq(markets.id, m.id)))[0]!;
  };

  const watch = (userId: string, marketId: string, priceAlert = true) =>
    createWatch(t.db, { userId, marketId, priceAlert });

  /** One pair mint through the real intake: NO resting at 100 − `price`, then YES IOC of `yes`. */
  const trade = (marketId: string, price: number, owners: { yes?: string; no?: string } = {}) =>
    tradeOnce(t.db, marketId, { priceCoin: price, yesOwner: owners.yes, noOwner: owners.no });

  const alertsOf = (userId: string) =>
    t.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, userId), eq(notifications.type, 'market_price_moved')))
      .orderBy(asc(notifications.occurredAt), asc(notifications.id));
  const allAlerts = () =>
    t.db.select().from(notifications).where(eq(notifications.type, 'market_price_moved'));
  const typesOf = async (userId: string) =>
    (
      await t.db
        .select({ type: notifications.type })
        .from(notifications)
        .where(eq(notifications.userId, userId))
        .orderBy(asc(notifications.type))
    ).map((row) => row.type);

  /** An intake in a transaction of its own, delivering as F1 does, with its outcomes. */
  const intake = (input: Partial<PlaceOrderInput> & { ownerId: string; marketId: string }) =>
    t.db.transaction(async (tx) => {
      const result = await placeOrder(tx, {
        requestId: randomUUID(),
        outcome: 'YES',
        side: 'buy',
        timeInForce: 'ioc',
        limitPriceCoin: 50,
        qty: 1,
        budgetCoin: null,
        ...input,
      });
      if (result.kind !== 'placed') throw new Error(`intake: ${result.kind}`);
      return { result, outcomes: await createNotifications(tx, result.notifications) };
    });

  /** A resting GTC buy of `outcome` at `price` (a NO at 55 is a YES seller at 45). */
  const rest = async (ownerId: string, marketId: string, outcome: 'YES' | 'NO', price: number) => {
    const placed = await placeTestOrder(t.db, {
      ownerId,
      marketId,
      outcome,
      limitPriceCoin: price,
      qty: 1,
    });
    if (placed.kind !== 'placed' || placed.fills.length > 0) throw new Error('rest: not resting');
    return placed.order;
  };

  describe('who is told (146-2, 146-7, AC 2)', () => {
    it('tells an opted-in watcher once — never the requester, a watcher with the switch off or a holder who does not watch', async () => {
      await settings(5, 6);
      const m = await market();
      const [w, off, q, h] = [await member(), await member(), await member(), await member()];
      await watch(w, m.id);
      await watch(off, m.id, false);
      await watch(q, m.id);
      const { fills: made } = await trade(m.id, 45, { yes: q, no: h });
      const fill = lastFillOf(made);
      expect(await alertsOf(w)).toEqual([
        expect.objectContaining({
          userId: w,
          type: 'market_price_moved',
          category: 'price',
          params: {
            marketTitle: m.title,
            lastPrice: 45,
            change: 5,
            lastFillAt: fill.createdAt.toISOString(),
          },
          target: { kind: 'market', slug: m.slug },
          mergeKey: null,
          eventCount: 1,
          occurredAt: fill.createdAt,
        }),
      ]);
      expect(
        await t.db.select().from(notificationKeys).where(eq(notificationKeys.userId, w)),
      ).toEqual([
        expect.objectContaining({
          type: 'market_price_moved',
          eventKey: `fill:${String(fill.id)}`,
        }),
      ]);
      // The requester of the price-changing request (146-7), the switch off, and a holder (the
      // resting NO buyer, whose fill notice it is) who does not watch: none.
      for (const userId of [q, off]) expect(await typesOf(userId)).toEqual([]);
      expect(await typesOf(h)).toEqual(['order_filled']);
    });

    it('tells the opted-in resting owner its order_filled and the alert from the same intake (146-7)', async () => {
      await settings(5, 6);
      const m = await market();
      const [r, q] = [await member(), await member()];
      await watch(r, m.id);
      const { fills: made } = await trade(m.id, 45, { yes: q, no: r });
      expect(await typesOf(r)).toEqual(['market_price_moved', 'order_filled']);
      const keys = await t.db
        .select({ type: notificationKeys.type, eventKey: notificationKeys.eventKey })
        .from(notificationKeys)
        .where(eq(notificationKeys.userId, r))
        .orderBy(asc(notificationKeys.type));
      // One fill, one key per type (53-4): both delivered.
      expect(keys).toEqual([
        { type: 'market_price_moved', eventKey: `fill:${String(made[0]!.id)}` },
        { type: 'order_filled', eventKey: `fill:${String(made[0]!.id)}` },
      ]);
    });

    it('excludes the requester of that request only: a later move by someone else tells them (146-15)', async () => {
      await settings(5, 6);
      const m = await market({ baseline: 40 });
      const [a, b, w] = [await member(), await member(), await member()];
      for (const userId of [a, b, w]) await watch(userId, m.id);
      // A's request moves the price 40 → 52: A is not told; B and W are.
      await trade(m.id, 52, { yes: a });
      expect(await alertsOf(a)).toEqual([]);
      expect((await alertsOf(b)).map((row) => row.params)).toEqual([
        expect.objectContaining({ lastPrice: 52, change: 12 }),
      ]);
      // B's request moves it 52 → 53: A, told of nothing yet, is told with the change then (+13);
      // B is the requester now; W is within its interval.
      await trade(m.id, 53, { yes: b });
      expect((await alertsOf(a)).map((row) => row.params)).toEqual([
        expect.objectContaining({ lastPrice: 53, change: 13 }),
      ]);
      expect(await alertsOf(b)).toHaveLength(1);
      expect(await alertsOf(w)).toHaveLength(1);
    });

    it('stops at the switch turned off or an unwatch, starts off on a re-watch, and ends with the account’s closure', async () => {
      await settings(1, 1);
      const m = await market();
      const [w, c, s] = [await member(), await member(), await member()];
      await watch(w, m.id);
      await watch(c, m.id);
      await watch(s, m.id);
      expect(
        await t.db.transaction((tx) =>
          setPriceAlert(tx, { userId: s, marketId: m.id, enabled: false }),
        ),
      ).toEqual({ kind: 'set', watched: true, priceAlert: false });
      await t.db
        .delete(marketWatches)
        .where(and(eq(marketWatches.userId, w), eq(marketWatches.marketId, m.id)));
      // The closure deletes every watch (its switch with it) and the inbox (53-7).
      await closeAccount(t.db, c);
      await trade(m.id, 45);
      expect(await allAlerts()).toEqual([]);
      // A re-watch is a new row, off (146-2): still nothing.
      const { watch: again } = await watch(w, m.id, false);
      expect(again.priceAlert).toBe(false);
      await trade(m.id, 46);
      expect(await allAlerts()).toEqual([]);
      expect(await readWatchSwitch(t.db, c, m.id)).toEqual({ watched: false, priceAlert: false });
    });

    it('stores a 120-code-point title of astral characters (a refused input would refuse the fill)', async () => {
      await settings(5, 6);
      const title = '𝔸'.repeat(120);
      const m = await market({ title });
      const w = await member();
      await watch(w, m.id);
      await trade(m.id, 45);
      expect((await alertsOf(w))[0]?.params).toMatchObject({ marketTitle: title, change: 5 });
    });
  });

  describe('the two settings (146-4)', () => {
    it('tells nobody unless both are 승인됨, and stops at the next intake once one steps down', async () => {
      const w = await member();
      const cases: [ReleaseSettingStatus, ReleaseSettingStatus][] = [];
      for (const status of ['undecided', 'proposal', 'test'] as const) {
        cases.push([status, 'approved'], ['approved', status]);
      }
      for (const [threshold, interval] of cases) {
        await setOne(PRICE_ALERT_SETTINGS.thresholdPp.key, threshold, 1);
        await setOne(PRICE_ALERT_SETTINGS.intervalHours.key, interval, 1);
        const m = await market();
        await watch(w, m.id);
        await trade(m.id, 45);
        expect(await allAlerts(), `${threshold}/${interval}`).toEqual([]);
      }
      await settings(1, 1);
      const m = await market();
      await watch(w, m.id);
      await trade(m.id, 45);
      expect(await alertsOf(w)).toHaveLength(1);
      // One admin steps the threshold down to 시험값 with the same value: the next move, none.
      await setOne(PRICE_ALERT_SETTINGS.thresholdPp.key, 'test', 1);
      const next = await market();
      await watch(w, next.id);
      await trade(next.id, 45);
      expect(await alertsOf(w)).toHaveLength(1);
    });

    it('reads the rule in one statement and the later reads only once the earlier gates passed', async () => {
      const m = await market();
      const w = await member();
      await watch(w, m.id);
      const { fill } = await createFillRecord(t.db, {
        marketId: m.id,
        incomingOwnerId: await member(),
        restingOwnerId: await member(),
        priceCoin: 45,
      });
      const base: PriceAlertIntake = {
        marketId: m.id,
        slug: m.slug,
        title: m.title,
        priceBefore: 40,
        lastFill: fill,
        lastPrice: 45,
        requesterId: null,
        registry: RELEASE_SETTINGS,
      };
      /** The statements `priceAlertInputs` makes, by the builder method that makes each. */
      const counted = (intake: PriceAlertIntake) =>
        t.db.transaction(async (tx) => {
          const calls: string[] = [];
          const proxy = new Proxy(tx, {
            get(target, property, receiver) {
              const value = Reflect.get(target, property, receiver) as unknown;
              if (typeof value !== 'function') return value;
              return (...args: unknown[]) => {
                if (property === 'select' || property === 'execute') calls.push(property);
                return (value as (...a: unknown[]) => unknown).apply(target, args);
              };
            },
          });
          const inputs = await priceAlertInputs(proxy, intake);
          return { calls, users: inputs.map((input) => input.userId) };
        });
      // (0) The price unchanged: nothing read.
      expect(await counted({ ...base, priceBefore: 45 })).toEqual({ calls: [], users: [] });
      // (1) The rule not in force: the settings' one statement, no baseline, no audience.
      await settings(5, 6, 'test');
      expect(await counted(base)).toEqual({ calls: ['select'], users: [] });
      // (2)·(3) In force but the change below the threshold: the baseline too, no audience.
      await settings(6, 6);
      expect(await counted(base)).toEqual({ calls: ['select', 'select'], users: [] });
      // (4) Every gate passed: the audience last.
      await settings(5, 6);
      expect(await counted(base)).toEqual({ calls: ['select', 'select', 'execute'], users: [w] });
      expect(await readPriceAlertRule(t.db, RELEASE_SETTINGS)).toEqual({
        thresholdPp: 5,
        intervalHours: 6,
      });
    });

    it('throws for a registry that lacks the two keys, on an intake that changed the price only', async () => {
      const { defineReleaseSettings } = await import('@buddha/shared');
      const registry = defineReleaseSettings([ORDER_ACCEPTING_SETTING]);
      const m = await market();
      const [r, q] = [await member(), await member()];
      await rest(r, m.id, 'NO', 60);
      // A fill at the unchanged price reads no price-alert setting (I-8): it goes through.
      const same = await t.db.transaction((tx) =>
        placeOrder(
          tx,
          {
            ownerId: q,
            marketId: m.id,
            requestId: randomUUID(),
            outcome: 'YES',
            side: 'buy',
            timeInForce: 'ioc',
            limitPriceCoin: 40,
            qty: 1,
            budgetCoin: null,
          },
          { registry },
        ),
      );
      expect(same).toMatchObject({ kind: 'placed', stats: { lastPrice: 40 } });
      await rest(r, m.id, 'NO', 55);
      await expect(
        t.db.transaction((tx) =>
          placeOrder(
            tx,
            {
              ownerId: q,
              marketId: m.id,
              requestId: randomUUID(),
              outcome: 'YES',
              side: 'buy',
              timeInForce: 'ioc',
              limitPriceCoin: 45,
              qty: 1,
              budgetCoin: null,
            },
            { registry },
          ),
        ),
      ).rejects.toThrow(/not registered/);
    });
  });

  describe('the changed-price gate (ADR-0183 I-8)', () => {
    it('tells nobody of a fill at the unchanged price, while the 24-hour change stays at or above the threshold', async () => {
      await settings(5, 6);
      // 40 a day ago, 50 now: +10.
      const m = await market({ baseline: 40, priceBefore: 50 });
      const [w, q] = [await member(), await member()];
      await watch(w, m.id);
      await watch(q, m.id);
      await trade(m.id, 50, { yes: q });
      expect(await allAlerts()).toEqual([]);
    });

    it('never tells the requester of a price-changing intake of that move at the next no-change fill, nor one who turned on since', async () => {
      await settings(5, 6);
      const m = await market({ baseline: 40 });
      const [q, v, z] = [await member(), await member(), await member()];
      await watch(q, m.id);
      await watch(v, m.id, false);
      await setNotificationCategory(t.db, v, 'price', false);
      await trade(m.id, 45, { yes: q });
      expect(await allAlerts()).toEqual([]);
      // V turns its switch and its category on after the move.
      await t.db.transaction((tx) =>
        setPriceAlert(tx, { userId: v, marketId: m.id, enabled: true }),
      );
      await setNotificationCategory(t.db, v, 'price', true);
      // Z fills at the price as it stands (45): nobody is told of the earlier move.
      await trade(m.id, 45, { yes: z });
      // And an IOC whose levels end at the price before (42, then 45): none either.
      const [r1, r2] = [await member(), await member()];
      await rest(r1, m.id, 'NO', 58);
      await rest(r2, m.id, 'NO', 55);
      const { result } = await intake({ ownerId: z, marketId: m.id, limitPriceCoin: 45, qty: 2 });
      expect(result.fills.map((fill) => fill.yesPriceCoin)).toEqual([42, 45]);
      expect(await allAlerts()).toEqual([]);
    });

    it('stops the market’s first fill at the baseline gate (no price before, no fill a day ago)', async () => {
      await settings(1, 1);
      const m = await market({ baseline: null, priceBefore: null });
      const w = await member();
      await watch(w, m.id);
      const { fills: made } = await trade(m.id, 70);
      expect(made).toHaveLength(1);
      expect(await allAlerts()).toEqual([]);
    });

    it('tells nobody with no fill 24 hours before, only one 23 hours ago (146-3)', async () => {
      await settings(1, 1);
      const m = await market({ baseline: 40, baselineHoursAgo: 23 });
      const w = await member();
      await watch(w, m.id);
      await trade(m.id, 60);
      expect(await allAlerts()).toEqual([]);
    });

    it('tells nobody of what fills nothing: a resting order, a cancel, a rejection, an IOC that met nothing, a replay, closed intake', async () => {
      await settings(1, 1);
      const m = await market({ baseline: 40, priceBefore: 50 });
      const [w, a, poor] = [await member(), await member(), await member()];
      await watch(w, m.id);
      const resting = await rest(a, m.id, 'NO', 30);
      await cancelTestOrder(t.db, { ownerId: a, orderId: resting.id });
      // A rejected order: no Coin for it.
      const broke = (await createUser(t.db, { balanceCoin: 0n })).user.id;
      const rejected = await placeTestOrder(t.db, { ownerId: broke, marketId: m.id, qty: 1 });
      expect(rejected).toMatchObject({ kind: 'placed', order: { status: 'rejected' } });
      // An IOC that met nothing (an empty book).
      const missed = await intake({ ownerId: poor, marketId: m.id, limitPriceCoin: 60 });
      expect(missed.result.fills).toEqual([]);
      expect(await allAlerts()).toEqual([]);
      // A replay of a price-changing request writes nothing new.
      await rest(a, m.id, 'NO', 45);
      const requestId = randomUUID();
      const first = await placeTestOrder(t.db, {
        ownerId: poor,
        marketId: m.id,
        timeInForce: 'ioc',
        limitPriceCoin: 55,
        requestId,
      });
      expect(first).toMatchObject({ kind: 'placed', stats: { lastPrice: 55 } });
      expect(await alertsOf(w)).toHaveLength(1);
      const again = await placeTestOrder(t.db, {
        ownerId: poor,
        marketId: m.id,
        timeInForce: 'ioc',
        limitPriceCoin: 55,
        requestId,
      });
      expect(again.kind).toBe('replayed');
      expect(await alertsOf(w)).toHaveLength(1);
      // Intake closed: nothing written at all.
      await setReleaseSetting(t.db, {
        adminId,
        key: ORDER_ACCEPTING_SETTING.key,
        status: 'test',
        value: false,
      });
      expect(await placeTestOrder(t.db, { ownerId: poor, marketId: m.id })).toEqual({
        kind: 'closed',
        why: 'intake',
      });
      expect(await alertsOf(w)).toHaveLength(1);
    });
  });

  describe('the threshold and the price (146-3, 146-5, 146-11)', () => {
    it('tells at exactly the threshold either way and not a point short', async () => {
      await settings(5, 1);
      for (const [price, change] of [
        [45, 5],
        [44, null],
        [35, -5],
        [36, null],
      ] as const) {
        const m = await market({ baseline: 40 });
        const w = await member();
        await watch(w, m.id);
        await trade(m.id, price);
        expect(
          (await alertsOf(w)).map((row) => row.params.change),
          String(price),
        ).toEqual(change === null ? [] : [change]);
      }
    });

    it('takes a NO fill’s YES value (NO 37 is 63)', async () => {
      await settings(5, 1);
      const m = await market({ baseline: 40 });
      const [w, r, q] = [await member(), await member(), await member()];
      await watch(w, m.id);
      await rest(r, m.id, 'YES', 63);
      const { result } = await intake({
        ownerId: q,
        marketId: m.id,
        outcome: 'NO',
        limitPriceCoin: 37,
      });
      expect(result.fills.map((fill) => [fill.outcome, fill.priceCoin, fill.yesPriceCoin])).toEqual(
        [['NO', 37, 63]],
      );
      expect((await alertsOf(w)).map((row) => row.params)).toEqual([
        expect.objectContaining({ lastPrice: 63, change: 23 }),
      ]);
    });

    it('takes a multi-level IOC’s last fill, one alert per member keyed by it', async () => {
      await settings(3, 1);
      const m = await market({ baseline: 40 });
      const [w, r1, r2, q] = [await member(), await member(), await member(), await member()];
      await watch(w, m.id);
      await watch(r1, m.id);
      await rest(r1, m.id, 'NO', 58);
      await rest(r2, m.id, 'NO', 56);
      const { result, outcomes } = await intake({
        ownerId: q,
        marketId: m.id,
        limitPriceCoin: 45,
        qty: 2,
      });
      expect(result.fills.map((fill) => fill.yesPriceCoin)).toEqual([42, 44]);
      const last = lastFillOf(result.fills);
      for (const userId of [w, r1]) {
        expect(
          (await alertsOf(userId)).map((row) => row.params),
          userId,
        ).toEqual([expect.objectContaining({ lastPrice: 44, change: 4 })]);
      }
      expect(
        outcomes.filter(
          (outcome): outcome is Extract<NotificationOutcome, { kind: 'created' }> =>
            outcome.kind === 'created',
        ),
      ).toHaveLength(4); // r1's and r2's order_filled, w's and r1's alert
      expect(
        (
          await t.db
            .select()
            .from(notificationKeys)
            .where(eq(notificationKeys.type, 'market_price_moved'))
        ).map((key) => key.eventKey),
      ).toEqual([`fill:${String(last.id)}`, `fill:${String(last.id)}`]);
    });

    it('reads the baseline a day before the fill instant, a fill exactly then included, a millisecond later not', async () => {
      const m = await market({ baseline: null, priceBefore: null });
      const [x, y] = [await member(), await member()];
      const at = new Date('2026-11-29T05:05:00.123Z');
      const record = (ms: number, priceCoin: number) =>
        createFillRecord(t.db, {
          marketId: m.id,
          incomingOwnerId: x,
          restingOwnerId: y,
          priceCoin,
          createdAt: new Date(ms),
        });
      const dayAgo = at.getTime() - 24 * HOUR;
      await record(dayAgo - 1, 30);
      await record(dayAgo, 40);
      await record(dayAgo + 1, 60);
      expect(await marketPriceAt(t.db, m.id, dayBefore(at))).toBe(40);
      expect(await marketPriceAt(t.db, m.id, dayBefore(new Date(dayAgo + 24 * HOUR - 1)))).toBe(30);
    });

    it('keeps the price an abnormal-fill classification marks (#132, ADR-0131 결정 3)', async () => {
      await settings(5, 1);
      const decider = (await createUser(t.db, { role: 'admin' })).user.id;
      const m = await market({ baseline: 40 });
      const [baselineFill] = await t.db.select().from(fills).where(eq(fills.marketId, m.id));
      const request = await requestFillClassification(t.db, {
        fillId: baselineFill!.id,
        marketId: m.id,
        action: 'mark',
        askerId: adminId,
      });
      await approveFillClassification(t.db, {
        approvalId: request.id,
        marketId: m.id,
        deciderId: decider,
      });
      const w = await member();
      await watch(w, m.id);
      await trade(m.id, 46);
      expect((await alertsOf(w)).map((row) => row.params)).toEqual([
        expect.objectContaining({ lastPrice: 46, change: 6 }),
      ]);
    });
  });

  describe('the re-alert interval (146-10)', () => {
    it('counts the member’s own alerts of the market in (at − M, at]: one exactly M old no longer counts', async () => {
      const m = await market();
      const other = await market();
      const at = new Date('2026-11-29T05:05:00.000Z');
      const [fresh, old, inside, elsewhere, otherType] = [
        await member(),
        await member(),
        await member(),
        await member(),
        await member(),
      ];
      for (const userId of [fresh, old, inside, elsewhere, otherType]) await watch(userId, m.id);
      const sent = (userId: string, slug: string, ms: number) =>
        createTestPriceAlert(t.db, { userId, slug, at: new Date(ms) });
      expect(await sent(old, m.slug, at.getTime() - 6 * HOUR)).toMatchObject({ kind: 'created' });
      expect(await sent(inside, m.slug, at.getTime() - 6 * HOUR + 1)).toMatchObject({
        kind: 'created',
      });
      // Another market's alert, and another type of this market, do not count.
      await sent(elsewhere, other.slug, at.getTime() - HOUR);
      await t.db.transaction((tx) =>
        createNotifications(tx, [
          {
            userId: otherType,
            type: 'market_closed',
            eventKey: 'market_event:1',
            occurredAt: new Date(at.getTime() - HOUR),
            target: { kind: 'market', slug: m.slug },
            params: { marketTitle: m.title, early: false },
          },
        ]),
      );
      const audience = await t.db.transaction((tx) =>
        priceAlertAudience(tx, {
          marketId: m.id,
          slug: m.slug,
          at,
          intervalHours: 6,
          requesterId: fresh,
        }),
      );
      expect(audience).toEqual([old, elsewhere, otherType].sort());
      expect(
        await t.db.transaction((tx) =>
          priceAlertAudience(tx, {
            marketId: m.id,
            slug: m.slug,
            at,
            intervalHours: 6,
            requesterId: null,
          }),
        ),
      ).toEqual([fresh, old, elsewhere, otherType].sort());
    });

    it('tells a member of a market once per interval, per market, whatever the switch or the watch did meanwhile', async () => {
      await settings(1, 6);
      const m = await market({ baseline: 40 });
      const n = await market({ baseline: 40 });
      const [w, late] = [await member(), await member()];
      await watch(w, m.id);
      await watch(w, n.id);
      await trade(m.id, 45);
      await trade(n.id, 45);
      // Per market: m's alert does not hold n's back.
      expect((await alertsOf(w)).map((row) => row.target)).toEqual([
        { kind: 'market', slug: m.slug },
        { kind: 'market', slug: n.slug },
      ]);
      // The switch off and on, an unwatch and a re-watch (on): still within the interval.
      await t.db.transaction((tx) =>
        setPriceAlert(tx, { userId: w, marketId: m.id, enabled: false }),
      );
      await t.db.transaction((tx) =>
        setPriceAlert(tx, { userId: w, marketId: m.id, enabled: true }),
      );
      await t.db
        .delete(marketWatches)
        .where(and(eq(marketWatches.userId, w), eq(marketWatches.marketId, n.id)));
      await watch(w, n.id);
      await watch(late, m.id);
      await trade(m.id, 47);
      await trade(n.id, 47);
      expect(await alertsOf(w)).toHaveLength(2);
      // A member who turned on since is told (no alert of theirs to count from).
      expect((await alertsOf(late)).map((row) => row.params)).toEqual([
        expect.objectContaining({ lastPrice: 47, change: 7 }),
      ]);
    });
  });

  describe('수신 설정 (52-22, 56-1)', () => {
    it('skips the alert alone with 가격 변동 off — no row, no key, no interval started — and tells again once it is on', async () => {
      await settings(1, 6);
      const m = await market({ baseline: 40 });
      const [r, q] = [await member(), await member()];
      await watch(r, m.id);
      await setNotificationCategory(t.db, r, 'price', false);
      await rest(r, m.id, 'NO', 55);
      const { outcomes } = await intake({ ownerId: q, marketId: m.id, limitPriceCoin: 45 });
      expect(outcomes).toEqual([
        { kind: 'created', id: expect.any(String) as unknown, userId: r },
        { kind: 'skipped', userId: r, reason: 'category_off' },
      ]);
      expect(await typesOf(r)).toEqual(['order_filled']);
      expect(
        await t.db
          .select()
          .from(notificationKeys)
          .where(
            and(eq(notificationKeys.userId, r), eq(notificationKeys.type, 'market_price_moved')),
          ),
      ).toEqual([]);
      // On again: the next move tells (no interval was started by the skipped one).
      await setNotificationCategory(t.db, r, 'price', true);
      await trade(m.id, 47, { yes: q });
      expect((await alertsOf(r)).map((row) => row.params)).toEqual([
        expect.objectContaining({ lastPrice: 47, change: 7 }),
      ]);
    });
  });

  describe('reprocessing and rollback (53-4, ADR-0157 결정 4의 7)', () => {
    it('answers duplicate for the same alert delivered again', async () => {
      await settings(1, 6);
      const m = await market({ baseline: 40 });
      const [w, r, q] = [await member(), await member(), await member()];
      await watch(w, m.id);
      await rest(r, m.id, 'NO', 55);
      const again = await t.db.transaction(async (tx) => {
        const result = await placeOrder(tx, {
          ownerId: q,
          marketId: m.id,
          requestId: randomUUID(),
          outcome: 'YES',
          side: 'buy',
          timeInForce: 'ioc',
          limitPriceCoin: 45,
          qty: 1,
          budgetCoin: null,
        });
        if (result.kind !== 'placed') throw new Error(result.kind);
        const prices = result.notifications.filter((input) => input.type === 'market_price_moved');
        expect(prices.map((input) => input.userId)).toEqual([w]);
        await createNotifications(tx, prices);
        return createNotifications(tx, prices);
      });
      expect(again).toEqual([{ kind: 'duplicate', userId: w }]);
      expect(await alertsOf(w)).toHaveLength(1);
    });

    it('rolls the alert back with the fill when the transaction fails after it', async () => {
      await settings(1, 6);
      const m = await market({ baseline: 40 });
      const [w, r, q] = [await member(), await member(), await member()];
      await watch(w, m.id);
      await rest(r, m.id, 'NO', 55);
      await expect(
        t.db.transaction(async (tx) => {
          const result = await placeOrder(tx, {
            ownerId: q,
            marketId: m.id,
            requestId: randomUUID(),
            outcome: 'YES',
            side: 'buy',
            timeInForce: 'ioc',
            limitPriceCoin: 45,
            qty: 1,
            budgetCoin: null,
          });
          if (result.kind !== 'placed') throw new Error(result.kind);
          const outcomes = await createNotifications(tx, result.notifications);
          expect(outcomes.map((outcome) => outcome.kind)).toEqual(['created', 'created']);
          throw new Error('later failure');
        }),
      ).rejects.toThrow('later failure');
      expect(await allAlerts()).toEqual([]);
      expect(await t.db.select().from(fills).where(eq(fills.incomingOwnerId, q))).toEqual([]);
    });
  });

  describe('concurrency (two connections)', () => {
    /** A transaction that gives up on any lock wait after `ms` (55P03), so a regression fails. */
    const timedIntake = (input: Partial<PlaceOrderInput> & { ownerId: string; marketId: string }) =>
      t.db.transaction(async (tx) => {
        await tx.execute(sql.raw(`SET LOCAL lock_timeout = '2000ms'`));
        const result = await placeOrder(tx, {
          requestId: randomUUID(),
          outcome: 'YES',
          side: 'buy',
          timeInForce: 'ioc',
          limitPriceCoin: 50,
          qty: 1,
          budgetCoin: null,
          ...input,
        });
        if (result.kind !== 'placed') throw new Error(`intake: ${result.kind}`);
        return createNotifications(tx, result.notifications);
      });

    it('tells each member once of two qualifying intakes at once: the second waits on the market and sees the first', async () => {
      await settings(1, 6);
      const m = await market({ baseline: 40 });
      const [w1, w2, r1, r2, q1, q2] = (await members(6)) as [
        string,
        string,
        string,
        string,
        string,
        string,
      ];
      await watch(w1, m.id);
      await watch(w2, m.id);
      await rest(r1, m.id, 'NO', 55);
      await rest(r2, m.id, 'NO', 54);
      const placedFirst = gate();
      const release = gate();
      const first = t.db.transaction(async (tx) => {
        const result = await placeOrder(tx, {
          ownerId: q1,
          marketId: m.id,
          requestId: randomUUID(),
          outcome: 'YES',
          side: 'buy',
          timeInForce: 'ioc',
          limitPriceCoin: 45,
          qty: 1,
          budgetCoin: null,
        });
        if (result.kind !== 'placed') throw new Error(result.kind);
        const outcomes = await createNotifications(tx, result.notifications);
        placedFirst.open();
        await release.opened;
        return outcomes;
      });
      await placedFirst.opened;
      const second = timedIntake({ ownerId: q2, marketId: m.id, limitPriceCoin: 46 }).catch(
        (error: unknown) => error,
      );
      const client = await t.db.$client.connect();
      try {
        await waitForLockWaiter(client, 'the second intake waits on the market lock');
      } finally {
        client.release();
      }
      release.open();
      await first;
      const outcomes = await second;
      // The second moved the price 45 → 46 (+6), but both watchers were told of 45 within M.
      expect(outcomes).not.toBeInstanceOf(Error);
      expect(await alertsOf(w1)).toHaveLength(1);
      expect(await alertsOf(w2)).toHaveLength(1);
      expect((await t.db.select().from(markets).where(eq(markets.id, m.id)))[0]!.lastPrice).toBe(
        46,
      );
    });

    it('skips a member whose closure holds the inbox, without waiting (no_inbox)', async () => {
      await settings(1, 6);
      const m = await market({ baseline: 40 });
      const [w, c, r, q] = [await member(), await member(), await member(), await member()];
      await watch(w, m.id);
      await watch(c, m.id);
      await rest(r, m.id, 'NO', 55);
      const held = gate();
      const release = gate();
      const closure = t.db.transaction(async (tx) => {
        await tx
          .select()
          .from(notificationInboxes)
          .where(eq(notificationInboxes.userId, c))
          .for('update');
        held.open();
        await release.opened;
      });
      await held.opened;
      try {
        const outcomes = await timedIntake({ ownerId: q, marketId: m.id, limitPriceCoin: 45 });
        expect(outcomes).toEqual(
          expect.arrayContaining([
            { kind: 'skipped', userId: c, reason: 'no_inbox' },
            { kind: 'created', id: expect.any(String) as unknown, userId: w },
          ]),
        );
      } finally {
        release.open();
        await closure;
      }
      expect(await alertsOf(c)).toEqual([]);
    });

    it('neither waits for nor is held back by an open switch write, unwatch or category write: the committed state applies', async () => {
      await settings(1, 6);
      const m = await market({ baseline: 40 });
      const [toggling, leaving, muting, r, q] = (await members(5)) as [
        string,
        string,
        string,
        string,
        string,
      ];
      for (const userId of [toggling, leaving, muting]) await watch(userId, m.id);
      await rest(r, m.id, 'NO', 55);
      const written = gate();
      const release = gate();
      const open = t.db.transaction(async (tx) => {
        expect(
          await setPriceAlert(tx, { userId: toggling, marketId: m.id, enabled: false }),
        ).toEqual({ kind: 'set', watched: true, priceAlert: false });
        await tx
          .delete(marketWatches)
          .where(and(eq(marketWatches.userId, leaving), eq(marketWatches.marketId, m.id)));
        await setNotificationCategory(tx, muting, 'price', false);
        written.open();
        await release.opened;
      });
      await written.opened;
      try {
        const outcomes = await timedIntake({ ownerId: q, marketId: m.id, limitPriceCoin: 45 });
        // Statement-level (READ COMMITTED, ADR-0183 I-18): none of the three has committed.
        expect(
          outcomes
            .filter((outcome) => outcome.kind === 'created')
            .map((outcome) => outcome.userId)
            .sort(),
        ).toEqual([toggling, leaving, muting, r].sort());
      } finally {
        release.open();
        await open;
      }
    });
  });

  describe('the bot’s cycle (F2)', () => {
    const SETTINGS = {
      budgetCoin: 10_000n,
      maxLossCoin: 5_000n,
      b: 100_000,
      levels: 3,
      quantity: 10,
      safetyTicks: 1,
    };

    /** An opened market with the bot, a fill a day ago at `baseline` and `priceBefore` now. */
    const botMarket = async (baseline: number, priceBefore: number) => {
      const { market: m } = await createOpenedMarket(t.db, { liquiditySettings: SETTINGS });
      const [x, y] = [await member(), await member()];
      await createFillRecord(t.db, {
        marketId: m.id,
        incomingOwnerId: x,
        restingOwnerId: y,
        priceCoin: baseline,
        createdAt: hoursAgo(25),
      });
      await t.db
        .update(markets)
        .set({ lastPrice: priceBefore, lastFillAt: hoursAgo(1) })
        .where(eq(markets.id, m.id));
      return m;
    };
    const run = (marketId: string) =>
      t.db.transaction((tx) => runMarketMakerCycle(tx, { marketId }));

    /** A's resting YES sell at 1, which the bot's first YES buy fills (a fill at YES 1). */
    const sellToTheBot = async (marketId: string) => {
      const [a, b] = [await member(), await member()];
      await mintTestPairs(t.db, { marketId, yesHolderId: a, noHolderId: b, qty: 1 });
      await placeTestOrder(t.db, {
        marketId,
        ownerId: a,
        outcome: 'YES',
        side: 'sell',
        limitPriceCoin: 1,
        qty: 1,
      });
      return a;
    };

    it('tells the opted-in watchers of a bot fill that moved the price, the filled member too (no requester), and names them', async () => {
      await settings(5, 6);
      const m = await botMarket(50, 50);
      const a = await sellToTheBot(m.id);
      const w = await member();
      await watch(a, m.id);
      await watch(w, m.id);
      const result = await run(m.id);
      if (result.outcome !== 'ready') throw new Error(`cycle: ${result.outcome}`);
      expect(result.orders[0]!.fills.map((fill) => fill.yesPriceCoin)).toEqual([1]);
      expect([...result.notifiedUserIds].sort()).toEqual([a, w].sort());
      // The job's count is the fill notices' alone: A, not W (ADR-0183 결정 8).
      expect(result.fillNotified).toBe(1);
      for (const userId of [a, w]) {
        expect(
          (await alertsOf(userId)).map((row) => row.params),
          userId,
        ).toEqual([expect.objectContaining({ lastPrice: 1, change: -49 })]);
      }
      expect(await typesOf(a)).toEqual(['market_price_moved', 'order_filled']);
    });

    it('tells nobody of a bot fill at the price as it stood, and posts and cancels quotes silently', async () => {
      await settings(5, 6);
      const quiet = await botMarket(50, 50);
      const w = await member();
      await watch(w, quiet.id);
      // Quotes only: no fill, no alert.
      expect(await run(quiet.id)).toMatchObject({
        outcome: 'ready',
        notifiedUserIds: [],
        fillNotified: 0,
      });
      const m = await botMarket(50, 1);
      const a = await sellToTheBot(m.id);
      await watch(a, m.id);
      await watch(w, m.id);
      const result = await run(m.id);
      if (result.outcome !== 'ready') throw new Error(`cycle: ${result.outcome}`);
      expect(result.orders[0]!.fills.map((fill) => fill.yesPriceCoin)).toEqual([1]);
      // Only A's fill notice: the price stayed 1 (ADR-0183 I-8), −49 a day on.
      expect(result.notifiedUserIds).toEqual([a]);
      expect(result.fillNotified).toBe(1);
      expect(await allAlerts()).toEqual([]);
    });

    it('counts only the fill notices that reached someone: a resting owner with 거래 off told of the price alone is not counted (ADR-0183 결정 8; #56)', async () => {
      await settings(5, 6);
      const m = await botMarket(50, 50);
      const a = await sellToTheBot(m.id);
      const w = await member();
      await watch(a, m.id);
      await watch(w, m.id);
      await setNotificationCategory(t.db, a, 'trade', false);
      const result = await run(m.id);
      if (result.outcome !== 'ready') throw new Error(`cycle: ${result.outcome}`);
      expect(result.orders[0]!.fills.map((fill) => fill.yesPriceCoin)).toEqual([1]);
      // Both get the signal; neither is a fill notice's recipient.
      expect([...result.notifiedUserIds].sort()).toEqual([a, w].sort());
      expect(result.fillNotified).toBe(0);
      expect(await typesOf(a)).toEqual(['market_price_moved']);
    });
  });

  describe('the switch (146-2, 146-8, 146-12; ADR-0183 I-11, I-12)', () => {
    const judged = new Set<MarketStatus>(['provisional', 'resolved', 'settling', 'settled']);
    const marketOf = (status: MarketStatus) =>
      createMarket(t.db, {
        createdBy: adminId,
        status,
        ...(judged.has(status) ? { resolvedResult: 'YES' as const } : {}),
      });
    const set = (userId: string, marketId: string, enabled: boolean) =>
      t.db.transaction((tx) => setPriceAlert(tx, { userId, marketId, enabled }));

    it('turns on in scheduled, open and paused before the close, off in every status, idempotent, with no history', async () => {
      const w = await member();
      for (const status of PUBLIC_MARKET_STATUSES) {
        const m = await marketOf(status);
        await watch(w, m.id, false);
        const open = (['scheduled', 'open', 'paused'] as MarketStatus[]).includes(status);
        const on = await set(w, m.id, true);
        expect(on, status).toEqual(
          open
            ? { kind: 'set', watched: true, priceAlert: true }
            : { kind: 'refused', reason: 'market_ended' },
        );
        expect(await set(w, m.id, true), status).toEqual(on);
        expect(await readWatchSwitch(t.db, w, m.id), status).toEqual({
          watched: true,
          priceAlert: open,
        });
        expect(await set(w, m.id, false), status).toEqual({
          kind: 'set',
          watched: true,
          priceAlert: false,
        });
        expect(await set(w, m.id, false), status).toEqual({
          kind: 'set',
          watched: true,
          priceAlert: false,
        });
      }
      // The watch history records watches only: the switch wrote nothing there.
      expect(
        (await t.db.select().from(marketWatchEvents).where(eq(marketWatchEvents.userId, w))).map(
          (event) => event.action,
        ),
      ).toEqual(PUBLIC_MARKET_STATUSES.map(() => 'watch'));
    });

    it('refuses turning on an open or paused market past its close_at before the worker moves it (I-12), and keeps a flag left on', async () => {
      const w = await member();
      for (const status of ['open', 'paused'] as const) {
        const m = await marketOf(status);
        await watch(w, m.id);
        await passMarketClose(t.db, m.id);
        await set(w, m.id, false);
        expect(await set(w, m.id, true), status).toEqual({
          kind: 'refused',
          reason: 'market_ended',
        });
        expect(await readWatchSwitch(t.db, w, m.id)).toEqual({ watched: true, priceAlert: false });
      }
      // A flag turned on before the close stays stored (146-8: hidden, never read).
      const m = await marketOf('open');
      await watch(w, m.id);
      await passMarketClose(t.db, m.id);
      expect(await readWatchSwitch(t.db, w, m.id)).toEqual({ watched: true, priceAlert: true });
    });

    it('needs a watch to turn on, never to turn off, and answers no public market as not_found', async () => {
      const w = await member();
      const m = await marketOf('open');
      expect(await set(w, m.id, true)).toEqual({ kind: 'refused', reason: 'not_watched' });
      expect(await set(w, m.id, false)).toEqual({ kind: 'set', watched: false, priceAlert: false });
      expect(await t.db.select().from(marketWatches)).toEqual([]);
      expect(await readWatchSwitch(t.db, w, m.id)).toEqual({ watched: false, priceAlert: false });
      for (const status of ['draft', 'review'] as const) {
        const hidden = await marketOf(status);
        await watch(w, hidden.id);
        expect(await set(w, hidden.id, true), status).toEqual({ kind: 'not_found' });
        expect(await set(w, hidden.id, false), status).toEqual({ kind: 'not_found' });
        expect(await readWatchSwitch(t.db, w, hidden.id), status).toBeNull();
      }
      expect(await set(w, randomUUID(), true)).toEqual({ kind: 'not_found' });
      // Turning on while the rule is not in force is stored (I-11): inert until both are approved.
      await watch(w, m.id, false);
      expect(await readPriceAlertRule(t.db, RELEASE_SETTINGS)).toBeNull();
      expect(await set(w, m.id, true)).toEqual({ kind: 'set', watched: true, priceAlert: true });
    });

    it('answers an unwatch that commits between its read and its write as not watched, waiting on the row only', async () => {
      const w = await member();
      const m = await marketOf('open');
      for (const enabled of [true, false]) {
        await watch(w, m.id, !enabled);
        const held = gate();
        const release = gate();
        const unwatch = t.db.transaction(async (tx) => {
          await tx
            .delete(marketWatches)
            .where(and(eq(marketWatches.userId, w), eq(marketWatches.marketId, m.id)));
          held.open();
          await release.opened;
        });
        await held.opened;
        // The read sees the committed row; the UPDATE waits on the unwatch's row lock.
        const answer = set(w, m.id, enabled);
        const client = await t.db.$client.connect();
        try {
          await waitForLockWaiter(client, 'the switch waits on the watch row');
        } finally {
          client.release();
        }
        release.open();
        await unwatch;
        expect(await answer, String(enabled)).toEqual(
          enabled
            ? { kind: 'refused', reason: 'not_watched' }
            : { kind: 'set', watched: false, priceAlert: false },
        );
      }
      expect(await t.db.select().from(marketWatches)).toEqual([]);
    });
  });
});
