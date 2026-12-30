import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  AUTH_USER_NAME,
  AUTO_NICKNAME_PATTERN,
  CATEGORY_SLUGS,
  AUTOMATION_ACCOUNT_EMAIL,
  MARKET_MAKER_ACCOUNT_EMAIL,
  NO_EMAIL_DOMAIN,
  SEED_ADMIN_GRANT_REASON,
  floorToMinute,
  isPublicMarketStatus,
  missingOpenItems,
  tagKey,
} from '@buddha/shared';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  account,
  adminActions,
  allowedSources,
  approvalRequests,
  balances,
  categories,
  chargePackages,
  ledgerAccounts,
  ledgerEntries,
  marketEvents,
  marketLiquidityVersions,
  marketSources,
  marketTags,
  markets,
  phoneVerifications,
  orders,
  positions,
  profiles,
  releaseSettings,
  session,
  startGrants,
  tags,
  user,
} from './schema/index.js';
import {
  SEED_MARKETS,
  SEED_RULE_NO_DELAY_NO,
  type SeedMarket,
  seedScheduledOpenAt,
} from './seed-markets.js';
import { SEED_DISPLAY_MARKETS } from './seed-display-markets.js';
import { SUGGESTED_SOURCES } from './seed-sources.js';
import { SEED_DRAFT_PAYLOAD } from './seed-drafts.js';
import { lockSeed } from './seed-writes.js';
import {
  createCategory,
  createMarket,
  createMarketPause,
  createOpenedMarket,
  createScheduledMarket,
  createUser,
  giveFixtureLiquidity,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';
import { balanceOf, ledgerOf, mintTestPairs } from './test/ledger.js';
import { openOrderIntake, placeTestOrder } from './test/orders.js';

/**
 * `pnpm db:seed` against the docker `test` profile database (PLAN 14). seed.ts is a CLI entry
 * point (top-level await, its own pool), so this spawns it the way a deploy does with
 * DATABASE_URL pinned to the test database — `loadRootEnv()` never overrides a value that is
 * already set, so the child can never reach the dev database.
 */
const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const ADMIN_EMAIL = 'seed-admin@test.local';
const ADMIN_PASSWORD = 'seed-admin-1234';

interface SeedOptions {
  admin?: boolean;
  /** SEED_ADMIN_* exactly as given, in place of `admin`'s. */
  adminEnv?: { email: string; password: string };
  clockShiftMs?: number;
  /**
   * Run the display list step too (ADR-0210, ADR-0211, ADR-0227), as every deploy,
   * reset and CI run does. Default false: every other case here pins the drafts as `seedMarkets`
   * leaves them, so the child gets SEED_TEST_SKIP_DISPLAY_MARKETS=1.
   */
  displayMarkets?: boolean;
}

function seedSpawnOptions(options: SeedOptions = {}) {
  const urls = testDbUrls();
  if (!urls) throw new Error('TEST_DATABASE_URL is not set');
  const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: urls.appUrl };
  // On the child only: nothing reads it from the runner's environment, so turbo's strict env
  // mode has nothing to declare.
  if (options.clockShiftMs) env.SEED_TEST_CLOCK_SHIFT_MS = String(options.clockShiftMs);
  // The display list: the child alone, as the clock shift above; deleted, not emptied, when the
  // step runs, so a value in the runner's own environment never leaks into that case.
  if (options.displayMarkets) delete env.SEED_TEST_SKIP_DISPLAY_MARKETS;
  else env.SEED_TEST_SKIP_DISPLAY_MARKETS = '1';
  // Empty, not deleted: `loadRootEnv()` fills only variables that are absent, and the root
  // .env sets them, so a deleted variable would come back from the file. An empty value is
  // what a deploy without that admin configured looks like to the seed (`if (email && ...)`).
  const admin = options.admin ?? true;
  env.SEED_ADMIN_EMAIL = options.adminEnv?.email ?? (admin ? ADMIN_EMAIL : '');
  env.SEED_ADMIN_PASSWORD = options.adminEnv?.password ?? (admin ? ADMIN_PASSWORD : '');
  return {
    cwd: packageRoot,
    encoding: 'utf8' as const,
    // A child parked on a lock must not outlive the test that parked it.
    timeout: 55_000,
    env,
  };
}

/**
 * `--import tsx` compiles the CLI. The optional second one shifts the CHILD's own `Date`, so a
 * case can prove which clock a seeded instant came from. An absolute file URL because node
 * resolves a relative `--import` against the cwd, which `seedSpawnOptions` sets to the package
 * root.
 */
const CLOCK_SHIM = new URL('./test/fake-clock.mjs', import.meta.url).href;
function seedArgs(clockShiftMs = 0): string[] {
  return clockShiftMs
    ? ['--import', 'tsx', '--import', CLOCK_SHIM, 'src/seed.ts']
    : ['--import', 'tsx', 'src/seed.ts'];
}

function runSeed(options: SeedOptions = {}): string {
  return execFileSync(process.execPath, seedArgs(options.clockShiftMs), seedSpawnOptions(options));
}

/** Both streams: the staleness report is a warning, and a warning goes to stderr. */
function runSeedIo(options: SeedOptions = {}): {
  stdout: string;
  stderr: string;
} {
  const result = spawnSync(process.execPath, seedArgs(options.clockShiftMs), {
    ...seedSpawnOptions(options),
  });
  if (result.status !== 0) {
    throw new Error(`[db:seed] exited ${String(result.status)}
${result.stderr}`);
  }
  return { stdout: result.stdout, stderr: result.stderr };
}

/**
 * The seed's markets, all drafts, keyed by the category each is filed under (N07 §2.1's five,
 * which have no sub-category), each list in the topics' order of the comments. The nine weather
 * ones are under 사회·교육 with the tag 날씨 (WEATHER_MARKETS).
 */
const EXPECTED_MARKETS: Record<string, string[]> = {
  economy: [
    // rates, prices, fx, housing, jobs, stocks, exports
    'bok-october-rate-cut-2026',
    'bok-january-rate-hike-2027',
    'cpi-september-2026-above-2pct',
    'cpi-december-above-2-7pct-2026',
    'krw-usd-yearend-2026-above-1400',
    'seoul-apartment-price-november-2026-up',
    'molit-weekly-apartment-stats-change-2027',
    'unemployment-october-2026-below-3pct',
    'jobs-january-gain-150k-2027',
    'kospi-yearend-above-5500-2026',
    'exports-january-above-120b-usd-2027',
  ],
  society: [
    // rain, temperature, typhoons, air-quality: 날씨 (M15-D1)
    'seoul-first-snow-before-nov-20-2026',
    'seoul-october-2026-rain-above-50mm',
    'seoul-white-christmas-2026',
    'seoul-november-2026-below-minus-5',
    'seoul-december-below-minus-10-2026',
    'han-river-freeze-by-jan-20-2027',
    'korea-winter-mean-temp-above-2c-2027',
    'typhoon-33-by-end-of-2026',
    'seoul-fine-dust-emergency-by-jan-2027',
  ],
  tech: [
    // devices, semiconductors, ai, games (N07 §2.1 '게임·기기 출시')
    'korea-telco-6g-trial-2026',
    'samsung-trifold-korea-launch-2026',
    'msit-5g-average-download-1000mbps-2026',
    'galaxy-s27-unpacked-by-january-2027',
    'semiconductor-exports-december-720-2026',
    'sk-hynix-q4-operating-margin-83pct-2026',
    'sovereign-ai-upstage-final-two-2027',
    'ai-basic-act-grace-period-extension-2027',
    'ncsoft-astraea-oratio-korea-launch-2027',
  ],
  culture: [
    // movies, music, tv; exhibitions, books, food, performances
    'november-2026-korean-film-3m-in-2-weeks',
    'oscar-99-jeon-doyeon-actress-nomination-2027',
    'korea-box-office-admissions-120m-2026',
    'melon-last-week-2026-domestic-no1',
    'golden-disc-41-digital-daesang-ive-2027',
    'mbc-drama-awards-daesang-iu-2026',
    'kbs-drama-awards-daesang-namgoong-min-2026',
    'national-museum-2026-visitors-above-4m',
    'korea-new-books-2026-more-than-2025',
    'booker-intl-korean-longlist-2027',
    'k-food-exports-11bn-usd-2026',
    'rice-per-capita-below-53kg-2026',
    'michelin-seoul-busan-50-stars-2027',
    'kopis-ticket-bookings-up-2026',
  ],
  politics: [
    // assembly, government, diplomacy
    'dosi-jeongbi-act-plenary-2026',
    'retirement-age-65-bill-plenary-feb-2027',
    'gallup-president-approval-40pct-jan-2027',
    'public-institution-relocation-plan-2026',
    'korea-china-fta-services-initialing-mar-2027',
    'rok-us-scm-held-by-jan-2027',
  ],
};

/** The seed markets under 사회·교육, each tagged 날씨 (ADR-0231). */
const WEATHER_MARKETS = new Set(EXPECTED_MARKETS.society);

const SEED_MARKET_COUNT = 49;

/**
 * Absolute close instants (UTC): each sits at or before its rule's own cutoff, so trading
 * stops before the outcome is public no matter when the first seed ran. Kept in step with the
 * content by hand — this is the one field a drift in seed.ts would not show in the copy.
 */
const EXPECTED_CLOSE_AT: Record<string, string> = {
  'bok-october-rate-cut-2026': '2026-10-21T14:59:59.000Z',
  'cpi-september-2026-above-2pct': '2026-09-30T14:59:59.000Z',
  'krw-usd-yearend-2026-above-1400': '2026-12-29T14:59:59.000Z',
  'seoul-first-snow-before-nov-20-2026': '2026-11-19T14:59:59.000Z',
  'seoul-october-2026-rain-above-50mm': '2026-10-31T14:59:59.000Z',
  'seoul-november-2026-below-minus-5': '2026-11-30T14:59:59.000Z',
  'korea-telco-6g-trial-2026': '2026-12-31T14:59:59.000Z',
  'samsung-trifold-korea-launch-2026': '2026-12-31T14:59:59.000Z',
  'november-2026-korean-film-3m-in-2-weeks': '2026-12-13T14:59:59.000Z',
  'melon-last-week-2026-domestic-no1': '2026-12-27T14:59:59.000Z',
  'national-museum-2026-visitors-above-4m': '2026-12-31T14:59:59.000Z',
  'korea-new-books-2026-more-than-2025': '2026-12-31T14:59:59.000Z',
  'seoul-apartment-price-november-2026-up': '2026-11-30T14:59:59.000Z',
  'unemployment-october-2026-below-3pct': '2026-10-31T14:59:59.000Z',
  'bok-january-rate-hike-2027': '2027-01-13T13:59:59.000Z',
  'cpi-december-above-2-7pct-2026': '2026-12-30T14:59:59.000Z',
  'kospi-yearend-above-5500-2026': '2026-12-29T14:59:59.000Z',
  'exports-january-above-120b-usd-2027': '2027-01-31T14:59:59.000Z',
  'jobs-january-gain-150k-2027': '2027-01-31T14:59:59.000Z',
  'molit-weekly-apartment-stats-change-2027': '2027-02-26T14:59:59.000Z',
  'dosi-jeongbi-act-plenary-2026': '2026-12-31T14:59:59.000Z',
  'retirement-age-65-bill-plenary-feb-2027': '2027-02-28T14:59:59.000Z',
  'gallup-president-approval-40pct-jan-2027': '2027-01-03T14:59:59.000Z',
  'public-institution-relocation-plan-2026': '2026-12-31T14:59:59.000Z',
  'korea-china-fta-services-initialing-mar-2027': '2027-03-31T14:59:59.000Z',
  'rok-us-scm-held-by-jan-2027': '2027-01-31T14:59:59.000Z',
  'oscar-99-jeon-doyeon-actress-nomination-2027': '2027-01-20T13:59:59.000Z',
  'korea-box-office-admissions-120m-2026': '2026-12-21T14:59:59.000Z',
  'mbc-drama-awards-daesang-iu-2026': '2026-12-22T14:59:59.000Z',
  'kbs-drama-awards-daesang-namgoong-min-2026': '2026-12-22T14:59:59.000Z',
  'golden-disc-41-digital-daesang-ive-2027': '2027-01-08T14:59:59.000Z',
  'ncsoft-astraea-oratio-korea-launch-2027': '2026-12-22T14:59:59.000Z',
  'semiconductor-exports-december-720-2026': '2026-12-31T13:59:59.000Z',
  'sk-hynix-q4-operating-margin-83pct-2026': '2026-12-31T14:59:59.000Z',
  'msit-5g-average-download-1000mbps-2026': '2026-12-20T14:59:59.000Z',
  'galaxy-s27-unpacked-by-january-2027': '2026-12-15T14:59:59.000Z',
  'sovereign-ai-upstage-final-two-2027': '2027-01-31T14:59:59.000Z',
  'ai-basic-act-grace-period-extension-2027': '2026-12-15T14:59:59.000Z',
  'seoul-white-christmas-2026': '2026-12-24T14:59:59.000Z',
  'typhoon-33-by-end-of-2026': '2026-12-31T14:59:59.000Z',
  'seoul-december-below-minus-10-2026': '2026-12-31T14:59:59.000Z',
  'han-river-freeze-by-jan-20-2027': '2027-01-20T14:59:59.000Z',
  'seoul-fine-dust-emergency-by-jan-2027': '2027-01-31T14:59:59.000Z',
  'korea-winter-mean-temp-above-2c-2027': '2027-02-28T14:59:59.000Z',
  'k-food-exports-11bn-usd-2026': '2026-12-23T14:59:59.000Z',
  'booker-intl-korean-longlist-2027': '2027-03-15T13:59:59.000Z',
  'kopis-ticket-bookings-up-2026': '2026-12-23T14:59:59.000Z',
  'rice-per-capita-below-53kg-2026': '2027-01-17T14:59:59.000Z',
  'michelin-seoul-busan-50-stars-2027': '2027-01-31T14:59:59.000Z',
};

/** The same CLI, not awaited: for running two seeds at once. Rejects on a non-zero exit. */
function startSeed(): Promise<{ stdout: string; stderr: string }> {
  return promisify(execFile)(process.execPath, seedArgs(), seedSpawnOptions());
}

/** The seed's own output; Windows and the CI runner disagree about the line ending. */
const NEWLINE = /\r?\n/;

describe.skipIf(!hasTestDb())('db:seed (integration, docker test profile)', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await connectTestDb();
  });
  afterAll(async () => {
    await t?.close(); // undefined when beforeAll timed out waiting for the file lock
  });
  beforeEach(async () => {
    await t.reset();
  });

  async function adminState(email = ADMIN_EMAIL) {
    const [row] = await t.db
      .select({
        id: user.id,
        emailVerified: user.emailVerified,
        name: user.name,
        image: user.image,
      })
      .from(user)
      .where(eq(user.email, email));
    if (!row) throw new Error(`the seed did not create ${email}`);
    const [credential] = await t.db
      .select({ password: account.password })
      .from(account)
      .where(and(eq(account.userId, row.id), eq(account.providerId, 'credential')));
    const [profile] = await t.db
      .select({ role: profiles.role, nickname: profiles.nickname })
      .from(profiles)
      .where(eq(profiles.userId, row.id));
    return {
      ...row,
      password: credential?.password,
      role: profile?.role,
      nickname: profile?.nickname,
    };
  }

  /**
   * The 운영 마켓메이커 accounts the seed made (#115) — one, or the test fails — and what each
   * holds: its row, and the rows the database would refuse it, all expected empty.
   */
  async function marketMakerState() {
    const rows = await t.db.select().from(user).where(eq(user.email, MARKET_MAKER_ACCOUNT_EMAIL));
    expect(rows).toHaveLength(1);
    const id = rows[0]!.id;
    return {
      row: rows[0]!,
      balances: await t.db
        .select({ available: balances.availableCoin, locked: balances.lockedCoin })
        .from(balances)
        .where(eq(balances.userId, id)),
      held: [
        ...(await t.db.select().from(profiles).where(eq(profiles.userId, id))),
        ...(await t.db.select().from(account).where(eq(account.userId, id))),
        ...(await t.db.select().from(session).where(eq(session.userId, id))),
        ...(await t.db.select().from(startGrants).where(eq(startGrants.userId, id))),
        // No ledger account of its own (#116): its Coin is in each market's 마켓메이커 자금,
        // made when #129 first allocates to it — so neither does any event name it.
        ...(await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.ownerId, id))),
        ...(await t.db.select().from(adminActions).where(eq(adminActions.targetId, id))),
      ],
    };
  }

  /** The admin_grant / admin_revoke records, oldest first. */
  async function roleRecords() {
    return t.db
      .select({
        type: adminActions.type,
        adminId: adminActions.adminId,
        targetType: adminActions.targetType,
        targetId: adminActions.targetId,
        payload: adminActions.payload,
        createdAt: adminActions.createdAt,
      })
      .from(adminActions)
      .where(inArray(adminActions.type, ['admin_grant', 'admin_revoke']))
      .orderBy(asc(adminActions.createdAt), asc(adminActions.id));
  }

  /** What the admin screen's revoke leaves behind: the role reset and its record. */
  async function revoke(targetId: string, actorId: string) {
    await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, targetId));
    await t.db.insert(adminActions).values({
      adminId: actorId,
      type: 'admin_revoke',
      targetType: 'user',
      targetId,
      payload: { reason: '시험' },
    });
  }

  it('creates one verified admin with a credential and records the grant (#171)', async () => {
    runSeed();
    const admin = await adminState();
    // The trigger's auto nickname, kept: 관리자 is a reserved word the admin could not confirm at
    // its onboarding's nickname step (오너 결정 2026-10-19 (2차) 2). No name, no photo (3).
    expect(admin).toMatchObject({
      emailVerified: true,
      role: 'admin',
      name: AUTH_USER_NAME,
      image: null,
    });
    expect(admin.nickname).toMatch(AUTO_NICKNAME_PATTERN);
    expect(admin.password).toBeTruthy();
    expect(await roleRecords()).toEqual([
      expect.objectContaining({
        type: 'admin_grant',
        adminId: admin.id,
        targetType: 'user',
        targetId: admin.id,
        payload: {
          reason: SEED_ADMIN_GRANT_REASON,
          tradeEffects: { filledMarketCount: 0, cancelledOrderCount: 0, heldOrderCount: 0 },
          cancelledOrderIds: [],
          heldOrderIds: [],
        },
      }),
    ]);
    // Not verified: the bootstrap admin verifies at the first sign-in like every account
    // (ADR-0069 decision 4, #58; ADR-0070).
    expect(await t.db.select().from(phoneVerifications)).toEqual([]);
    // The 운영 마켓메이커 account, made once (ADR-0107 결정 2 #73 11항): its type, an address no
    // mail and no sign-in reaches — no profile, no sign-in method, no session, no grant, no
    // ledger account of its own, no ledger entry and no admin record (#116).
    const marketMaker = await marketMakerState();
    expect(marketMaker.row).toMatchObject({
      accountType: 'market_maker',
      emailVerified: false,
      name: AUTH_USER_NAME,
      image: null,
    });
    expect(marketMaker.balances).toEqual([]);
    expect(marketMaker.held).toEqual([]);
    const authors = await t.db.select().from(user).where(eq(user.email, AUTOMATION_ACCOUNT_EMAIL));
    expect(authors).toEqual([
      expect.objectContaining({
        accountType: 'automation',
        emailVerified: false,
        name: AUTH_USER_NAME,
      }),
    ]);
    expect(await t.db.select().from(ledgerEntries)).toEqual([]);
  });

  /** Nothing at all is seeded: the checks run before the first write. */
  async function expectNothingSeeded() {
    expect(await t.db.select().from(user)).toEqual([]);
    expect(await t.db.select().from(categories)).toEqual([]);
    expect(await t.db.select().from(chargePackages)).toEqual([]);
  }

  // One case per spawn: each start of the seed CLI takes several seconds on a CI runner, and
  // the 30 s test budget (vitest.config.ts) is for up to two of them.
  it.each<[string, SeedOptions, string]>([
    // Both or neither: one alone is an admin someone meant.
    [
      'an admin email without a password',
      { adminEnv: { email: ADMIN_EMAIL, password: '' } },
      'SEED_ADMIN_PASSWORD is empty: set both SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD, or neither',
    ],
    [
      'a blank admin email',
      { adminEnv: { email: ' ', password: ADMIN_PASSWORD } },
      'SEED_ADMIN_EMAIL is empty: set both SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD, or neither',
    ],
    [
      'a blank admin password',
      { adminEnv: { email: ADMIN_EMAIL, password: '\t' } },
      'SEED_ADMIN_PASSWORD is empty: set both SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD, or neither',
    ],
    [
      'a short password',
      { adminEnv: { email: ADMIN_EMAIL, password: 'short' } },
      'SEED_ADMIN_PASSWORD must be 8-128 characters',
    ],
    // An address that signs in nowhere — the 운영 마켓메이커's among them, never an admin (#115).
    [
      'the 운영 마켓메이커’s address as an admin',
      { adminEnv: { email: MARKET_MAKER_ACCOUNT_EMAIL, password: ADMIN_PASSWORD } },
      `SEED_ADMIN_EMAIL must be an address mail reaches, not one on ${NO_EMAIL_DOMAIN}`,
    ],
  ])(
    'fails before seeding anything on any admin setting it cannot seed as given (#171): %s',
    async (_, options, message) => {
      const result = spawnSync(process.execPath, seedArgs(), seedSpawnOptions(options));
      expect({ options, status: result.status }).toEqual({ options, status: 1 });
      expect(result.stderr, JSON.stringify(options)).toContain(message);
      await expectNothingSeeded();
    },
  );

  it('creates and promotes nobody once an admin exists', async () => {
    // An admin from somewhere else (the admin screen): the seed leaves the accounts alone and
    // writes no record — and with no SEED_ADMIN_EMAIL admin, no market names a creator.
    await createUser(t.db, { role: 'admin' });
    const output = runSeed();
    expect(output).toContain('nobody created or promoted');
    expect(output).toContain('markets skipped');
    expect(await t.db.select().from(user).where(eq(user.email, ADMIN_EMAIL))).toEqual([]);
    expect(await roleRecords()).toEqual([]);
    expect(await t.db.select().from(markets)).toEqual([]);
  });

  it('adds no admin to an existing one: a later SEED_ADMIN_* of another address creates nobody', async () => {
    // Another admin is granted on the admin screen instead.
    const other = { email: 'seed-admin-2@test.local', password: ADMIN_PASSWORD };
    expect(runSeed()).toContain('[db:seed] market maker account: created');
    const { row: marketMaker } = await marketMakerState();
    const authors = await t.db.select().from(user).where(eq(user.email, AUTOMATION_ACCOUNT_EMAIL));
    expect(authors).toHaveLength(1);
    const output = runSeed({ adminEnv: other });
    expect(output).toContain('nobody created or promoted');
    // The 운영 마켓메이커 account too is made once and kept (시드가 없을 때만 만든다, #115).
    expect(output).toContain('[db:seed] market maker account: exists');
    expect((await marketMakerState()).row.id).toBe(marketMaker.id);
    expect(await t.db.select().from(user).where(eq(user.email, AUTOMATION_ACCOUNT_EMAIL))).toEqual(
      authors,
    );
    expect(await t.db.select().from(user).where(eq(user.email, other.email))).toEqual([]);
    expect(await roleRecords()).toHaveLength(1);
  });

  it('never promotes a revoked seed admin again (#171)', async () => {
    runSeed();
    const first = await adminState();
    // Another admin, so the revoke below is one the admin screen allows (one remains).
    const other = await createUser(t.db, { role: 'admin' });
    await revoke(first.id, other.user.id);
    const before = await roleRecords();

    const output = runSeed();
    expect(output).toContain('nobody created or promoted');
    expect(await adminState()).toMatchObject({ role: 'user' });
    expect(await roleRecords()).toEqual(before);
    // The markets name the seed admin as their creator, and it no longer holds the role.
    expect(output).toContain('markets skipped');
  });

  it('never promotes a revoked account, even when no admin is left', async () => {
    // Not reachable through the admin screen (a revoke leaves an admin), but the rule is the
    // seed's own: an account that lost the role does not get it back from a deploy.
    runSeed();
    const first = await adminState();
    await revoke(first.id, first.id);

    const { stdout, stderr } = runSeedIo();
    expect(stderr).toContain('revoked once, not promoted again');
    expect(await adminState()).toMatchObject({ role: 'user' });
    expect(stdout).toContain('markets skipped');
  });

  it('verifies an address that was registered before the seed ran (ADR-0024)', async () => {
    // Exactly what POST /api/v1/auth/register leaves behind: a user row, unverified, and no
    // credential. Without the verification below the seeded password is refused with 403
    // EMAIL_NOT_VERIFIED, so the bootstrap would report success and produce an unusable admin.
    await t.db.insert(user).values({
      id: randomUUID(),
      name: ADMIN_EMAIL,
      email: ADMIN_EMAIL,
      emailVerified: false,
    });
    const output = runSeed();
    expect(output).toContain('verified');

    const state = await adminState();
    expect(state).toMatchObject({ emailVerified: true, role: 'admin' });
    expect(state.password).toBeTruthy();
  });

  it('never resets the password of an existing credential', async () => {
    runSeed();
    const before = await adminState();
    runSeed();
    expect(await adminState()).toMatchObject({ password: before.password, role: 'admin' });
  });

  it('atomically cancels an existing bootstrap member’s ordinary orders while keeping held orders and positions (#143)', async () => {
    const person = (await createUser(t.db, { email: ADMIN_EMAIL, balanceCoin: 1000n })).user.id;
    const other = (await createUser(t.db, { balanceCoin: 1000n })).user.id;
    const market = await createMarket(t.db);
    const heldMarket = await createMarket(t.db, { createdBy: market.createdBy });
    await openOrderIntake(t.db, { adminId: market.createdBy });
    await mintTestPairs(t.db, {
      marketId: market.id,
      yesHolderId: person,
      noHolderId: other,
      qty: 1,
    });
    const ordinary = await placeTestOrder(t.db, { marketId: market.id, ownerId: person });
    const held = await placeTestOrder(t.db, { marketId: heldMarket.id, ownerId: person });
    if (ordinary.kind !== 'placed' || held.kind !== 'placed') throw new Error('Orders not placed');
    await createMarketPause(t.db, {
      marketId: heldMarket.id,
      by: market.createdBy,
      reason: 'ledger_failure',
    });
    const owned = () => t.db.select().from(positions).where(eq(positions.userId, person));
    const before = await owned();
    // Bootstrap only runs with no current administrator. This pre-bootstrap fixture has no
    // historical revoke, so the existing account is eligible for the configured seed grant.
    await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.role, 'admin'));

    runSeed();

    expect(await adminState()).toMatchObject({ id: person, role: 'admin' });
    const [cancelled] = await t.db.select().from(orders).where(eq(orders.id, ordinary.order.id));
    const [preserved] = await t.db.select().from(orders).where(eq(orders.id, held.order.id));
    expect(cancelled).toMatchObject({ status: 'cancelled', cancelReason: 'admin_role' });
    expect(preserved).toEqual(held.order);
    expect(await owned()).toEqual(before);
    expect(await balanceOf(t.db, person)).toMatchObject({ lockedCoin: 50n });
    expect((await roleRecords()).find((row) => row.targetId === person)?.payload).toEqual({
      reason: SEED_ADMIN_GRANT_REASON,
      tradeEffects: { filledMarketCount: 1, cancelledOrderCount: 1, heldOrderCount: 1 },
      cancelledOrderIds: [ordinary.order.id],
      heldOrderIds: [held.order.id],
    });
  });

  it('gives the admin no Coin at sign-up, like every account (#70)', async () => {
    // The admin is a `user` row like any other, and creating one grants nothing: a zero balance
    // and no ledger entry. Its start Coin comes like everyone's (ADR-0069 decision 4 #70: an
    // operator account gets it under the same conditions), once it verifies its number and
    // finishes the onboarding (#58) — the seed grants nothing either.
    runSeed();
    const { id } = await adminState();
    async function wallet() {
      const [balance] = await t.db.select().from(balances).where(eq(balances.userId, id));
      const [own] = await t.db
        .select({ kind: ledgerAccounts.kind })
        .from(ledgerAccounts)
        .where(eq(ledgerAccounts.ownerId, id));
      const entries = await ledgerOf(t.db, id);
      return { balance, own, entries: entries.map((entry) => [entry.type, entry.amountCoin]) };
    }
    const first = await wallet();
    expect(first.balance).toMatchObject({ availableCoin: 0n, lockedCoin: 0n });
    // Its own user ledger account, made with the account (#116).
    expect(first.own).toEqual({ kind: 'user' });
    expect(first.entries).toEqual([]);
    // Re-running touches neither the balance nor the ledger.
    runSeed();
    expect(await wallet()).toEqual(first);
  });

  it('inserts the charge packages off sale (D9, #112)', async () => {
    // Paid charging is not offered at launch: the ladder is there for an admin to put on sale,
    // and the catalogue shows nothing until one does.
    runSeed();
    const seeded = await t.db.select().from(chargePackages);
    expect(seeded).toHaveLength(5);
    for (const pack of seeded) expect(pack.isActive).toBe(false);
  });

  it('inserts the suggested sources turned off with no address, and leaves them alone afterwards', async () => {
    const { stdout } = runSeedIo();
    const rows = await t.db.select().from(allowedSources).orderBy(asc(allowedSources.id));
    expect(stdout).toContain(
      `allowed sources: ${String(SUGGESTED_SOURCES.length)} of ${String(SUGGESTED_SOURCES.length)} suggested inserted, all turned off`,
    );
    expect(rows.map((row) => row.domain)).toEqual(SUGGESTED_SOURCES.map((row) => row.domain));
    for (const row of rows) {
      expect(row, row.domain).toMatchObject({ enabled: false, suggested: true, updatedBy: null });
    }
    expect(runSeedIo().stdout).toContain('allowed sources: already listed, left untouched');
    expect(await t.db.select().from(allowedSources).orderBy(asc(allowedSources.id))).toEqual(rows);
  });

  it('writes no release setting value: every item starts as its definition says (#170)', async () => {
    // Values come only from an admin's change on the admin screen (owner decision 2026-10-13~14),
    // so after a dev setup or a reset every item is 미정 or has its 출시 값 in force, with no record.
    runSeed();
    expect(await t.db.select().from(releaseSettings)).toEqual([]);
    const changes = await t.db
      .select()
      .from(adminActions)
      .where(eq(adminActions.type, 'release_setting_change'));
    expect(changes).toEqual([]);
  });

  it('leaves a catalogue an admin emptied on purpose alone', async () => {
    // Deletion is a real DELETE (A-M2-8), so an admin who takes every package off sale leaves
    // the table as empty as a fresh database. Their actions are logged, and that log is what
    // tells the next deploy's seed not to reopen sales at the default prices.
    runSeed();
    const seeded = await t.db.select().from(chargePackages);
    expect(seeded).toHaveLength(5);
    const { id: adminId } = await adminState();
    for (const pack of seeded) {
      await t.db.insert(adminActions).values({
        adminId,
        type: 'charge_package_delete',
        targetType: 'charge_package',
        targetId: pack.id,
        payload: { amountCoin: pack.amountCoin.toString(), priceKrw: pack.priceKrw },
      });
    }
    await t.db.delete(chargePackages);

    const output = runSeed();
    expect(output).toContain('emptied by an admin');
    expect(await t.db.select().from(chargePackages)).toHaveLength(0);
  });

  describe('categories (#17, ADR-0093 decision 2 #172 item 1; ADR-0231)', () => {
    /** Every category row, by slug, as the operators' screens read it. */
    async function tree() {
      return t.db.select().from(categories).orderBy(asc(categories.slug));
    }

    /** The admin records of a category write; the seed writes none. */
    async function categoryRecords() {
      return t.db.select().from(adminActions).where(eq(adminActions.targetType, 'category'));
    }

    it("starts an empty database with N07 §2.1's five in its order, 자동 생성 허용 on and the plan's 범위 설명, and no sports or weather (#408)", async () => {
      const output = runSeed({ admin: false });
      expect(output).toContain('categories: 5 inserted into an empty tree');
      const rows = await t.db.select().from(categories).orderBy(asc(categories.sortOrder));
      expect(
        rows.map(({ slug, nameKo, sortOrder, parentId, isActive, ...rest }) => ({
          slug,
          nameKo,
          sortOrder,
          parentId,
          isActive,
          autoGenerationAllowed: rest.autoGenerationAllowed,
          scopeDescription: rest.scopeDescription,
        })),
      ).toEqual(
        [
          ['politics', '정치·정책', '선거, 정책 발표, 법안 처리, 공공기관 결정'],
          ['economy', '경제·기업', '경제지표, 기업 실적, 제품·사업 발표, 기업 인사'],
          ['society', '사회·교육', '수능, 입시, 교통, 주요 사회 일정'],
          ['tech', '과학·IT', 'AI, 기술 발표, 게임·기기 출시'],
          ['culture', '문화·엔터', '영화, 음악, 방송, 시상식'],
        ].map(([slug, nameKo, scopeDescription], index) => ({
          slug,
          nameKo,
          sortOrder: (index + 1) * 10,
          parentId: null,
          isActive: true,
          autoGenerationAllowed: true,
          scopeDescription,
        })),
      );
      expect(rows.map((row) => row.slug)).toEqual([...CATEGORY_SLUGS]);
      // No sub-category, no sports and no weather category, by slug or by name.
      for (const row of rows) {
        expect(['sports', 'weather'], row.slug).not.toContain(row.slug);
        expect(row.nameKo).not.toMatch(/스포츠|날씨/);
      }
      // The two ADR-0229 values are the rows' first values, not an admin's change.
      expect(await categoryRecords()).toEqual([]);
    });

    it('leaves a category an admin renamed, reordered, hid, switched or described as the admin left it', async () => {
      // Every deploy runs the seed (deploy/deploy.sh): rewriting a seed slug's name, order or
      // parent would undo the operators' work on each one.
      runSeed({ admin: false });
      const set = (slug: string, values: Partial<typeof categories.$inferInsert>) =>
        t.db.update(categories).set(values).where(eq(categories.slug, slug));
      await set('economy', { nameKo: '경제·금융' });
      await set('politics', { sortOrder: 70 });
      await set('culture', { isActive: false });
      await set('tech', { autoGenerationAllowed: false });
      await set('society', { scopeDescription: null });
      const before = await tree();

      const output = runSeed({ admin: false });
      expect(output).toContain('categories: the database has its tree already');
      expect(await tree()).toEqual(before);
    });

    it('adds no category to a tree that has one — not a seed category it is missing, not a sub-category (ADR-0231)', async () => {
      // Any tree is the operators': one category of theirs is enough for the seed to add none.
      const [lifestyle] = await t.db
        .insert(categories)
        .values({ slug: 'lifestyle', nameKo: '생활', sortOrder: 10, parentId: null })
        .returning();

      const { stdout, stderr } = runSeedIo();
      expect(stdout).toContain('categories: the database has its tree already');
      expect(await tree()).toEqual([lifestyle]);
      // And every seed market is skipped and reported: none of the five is there.
      expect(stdout).toContain(
        `markets: 0 inserted, 0 already existed, ${String(SEED_MARKET_COUNT)} skipped (category not in the tree)`,
      );
      expect(
        stderr.split(NEWLINE).filter((line) => line.includes('not seeded — its category')),
      ).toHaveLength(SEED_MARKET_COUNT);
      expect(await t.db.select().from(markets)).toEqual([]);
    });

    it('files a seed market under a top-level category with no sub-category only (ADR-0231)', async () => {
      // The operators may make any slug at any level (D10): here 'politics' as the seed has it,
      // 'economy' with a sub-category of its own, and 'tech' a sub-category under 경제. Only the
      // 정치·정책 markets are filed; the others are reported and skipped, and every row stays.
      const politics = await createCategory(t.db, { slug: 'politics', nameKo: '정치' });
      const economy = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
      const housing = await createCategory(t.db, {
        slug: 'housing',
        nameKo: '주택',
        parentId: economy.id,
      });
      const tech = await createCategory(t.db, {
        slug: 'tech',
        nameKo: '테크',
        parentId: economy.id,
      });
      const before = await tree();

      const filed = SEED_MARKETS.filter((seed) => seed.category === 'politics');
      const skipped = SEED_MARKETS.filter((seed) => seed.category !== 'politics');
      const { stdout, stderr } = runSeedIo();
      expect(stdout).toContain(
        `markets: ${String(filed.length)} inserted, 0 already existed, ${String(skipped.length)} skipped (category not in the tree)`,
      );
      const errors = stderr.split(NEWLINE);
      for (const seed of skipped) {
        expect(
          errors.filter((line) => line.includes(`market ${seed.slug}:`)),
          seed.slug,
        ).toHaveLength(1);
      }
      expect(await tree()).toEqual(before);
      const rows = await t.db
        .select({ slug: markets.slug, categoryId: markets.categoryId })
        .from(markets);
      expect(new Set(rows.map((row) => row.slug))).toEqual(new Set(filed.map((seed) => seed.slug)));
      expect(rows.every((row) => row.categoryId === politics.id)).toBe(true);
      expect(before.map((row) => row.id).sort()).toEqual(
        [politics.id, economy.id, housing.id, tech.id].sort(),
      );
    });

    it('inserts the tree once when two seeds race on an empty database', async () => {
      // Held here, the seed lock parks both children at the categories step's check: released,
      // one inserts the five and the other finds a tree and adds none.
      let runs: Promise<{ stdout: string }>[] = [];
      await t.db.transaction(async (tx) => {
        await lockSeed(tx);
        runs = [startSeed(), startSeed()];
        for (let attempt = 0; attempt < 450; attempt++) {
          await tx.execute(sql`select pg_stat_clear_snapshot()`);
          const { rows } = await tx.execute<{ waiting: number }>(sql`
            select count(*)::int as waiting
            from pg_stat_activity
            where application_name = 'buddha-seed' and wait_event_type = 'Lock'
          `);
          if (rows[0]?.waiting === 2) return;
          await sleep(100);
        }
        throw new Error('the two seeds never reached the lock');
      });
      const outputs = (await Promise.all(runs)).map((run) => run.stdout);
      expect(outputs.filter((out) => out.includes('categories: 5 inserted'))).toHaveLength(1);
      expect(
        outputs.filter((out) => out.includes('categories: the database has its tree already')),
      ).toHaveLength(1);
      expect(await tree()).toHaveLength(CATEGORY_SLUGS.length);
    }, 60_000);
  });

  describe('markets (M3 design 2, PLAN 13 M3)', () => {
    /** The database's own clock, so a bound on a seeded instant compares like with like. */
    async function dbNow(): Promise<number> {
      const result = await t.db.execute<{ ms: string }>(
        sql`select (extract(epoch from clock_timestamp()) * 1000)::bigint::text as ms`,
      );
      return Number(result.rows[0]?.ms);
    }

    async function marketState() {
      const rows = await t.db
        .select({
          id: markets.id,
          slug: markets.slug,
          title: markets.title,
          // 배경 and the rule items (#23); the sources are below.
          description: markets.description,
          yesExplanation: markets.yesExplanation,
          noExplanation: markets.noExplanation,
          yesCondition: markets.yesCondition,
          noCondition: markets.noCondition,
          eventDeadline: markets.eventDeadline,
          fallbackCondition: markets.fallbackCondition,
          judgementAsOf: markets.judgementAsOf,
          longDelayDays: markets.longDelayDays,
          delayHandling: markets.delayHandling,
          // The open items it is held to (#400, M15-D40): a seed draft's, as they stood.
          seedDraftExempt: markets.seedDraftExempt,
          // #401's 근거 링크 and 담당 관리자: the seed writes neither (M15-D40).
          backgroundLinks: markets.backgroundLinks,
          assignedAdminId: markets.assignedAdminId,
          category: categories.slug,
          status: markets.status,
          lastPrice: markets.lastPrice,
          lastFillAt: markets.lastFillAt,
          volumeCoin: markets.volumeCoin,
          tradeCount: markets.tradeCount,
          traderCount: markets.traderCount,
          statusEventId: markets.statusEventId,
          openAt: markets.openAt,
          closeAt: markets.closeAt,
          // The times (#22) and the gap a lead close was checked against.
          scheduledOpenAt: markets.scheduledOpenAt,
          scheduledAnnouncementAt: markets.scheduledAnnouncementAt,
          scheduledJudgementAt: markets.scheduledJudgementAt,
          judgementTimeZone: markets.judgementTimeZone,
          leadCloseGapMinutes: markets.leadCloseGapMinutes,
          // The 가격 보호 폭 (#119): none of the seed's own.
          priceProtectionTicks: markets.priceProtectionTicks,
          createdAt: markets.createdAt,
          createdBy: markets.createdBy,
        })
        .from(markets)
        .innerJoin(categories, eq(categories.id, markets.categoryId))
        .orderBy(asc(markets.slug));
      const events = await t.db.select().from(marketEvents).orderBy(asc(marketEvents.id));
      // #17: each market's tags in their order, and the tags themselves.
      const linked = await t.db
        .select({ slug: markets.slug, position: marketTags.position, name: tags.name })
        .from(marketTags)
        .innerJoin(markets, eq(markets.id, marketTags.marketId))
        .innerJoin(tags, eq(tags.id, marketTags.tagId))
        .orderBy(asc(markets.slug), asc(marketTags.position));
      const tagRows = await t.db.select().from(tags).orderBy(asc(tags.id));
      // #23: each market's sources, priority 0 the 1차 출처 and the 대체 출처 after it.
      const sources = await t.db
        .select({
          slug: markets.slug,
          priority: marketSources.priority,
          name: marketSources.name,
          url: marketSources.url,
        })
        .from(marketSources)
        .innerJoin(markets, eq(markets.id, marketSources.marketId))
        .orderBy(asc(markets.slug), asc(marketSources.priority));
      return { rows, events, linked, tagRows, sources };
    }

    /** 배경 and the rule-item columns a seed market is inserted with (#23, ADR-0097). */
    function storedRuleItems(seed: SeedMarket) {
      return {
        description: seed.description,
        yesCondition: seed.yesCondition,
        noCondition: seed.noCondition,
        eventDeadline: new Date(seed.eventDeadline),
        fallbackCondition: seed.fallbackCondition,
        longDelayDays: seed.longDelayDays,
        delayHandling: seed.delayHandling,
      };
    }

    /** Its `market_sources` rows (#23): priority 0 the 1차 출처, then the 대체 출처 in order. */
    function storedSources(seed: SeedMarket) {
      return [seed.primarySource, ...seed.fallbackSources].map((source, priority) => ({
        slug: seed.slug,
        priority,
        name: source.name,
        url: source.url,
      }));
    }

    /**
     * The time columns a seed market is written with (#22, ADR-0098), the scheduled open aside: it
     * comes from the run's clock (`expectScheduledOpen`). No gap: the seed opens nothing.
     */
    function storedTimes(seed: SeedMarket) {
      return {
        scheduledAnnouncementAt:
          seed.scheduledAnnouncementAt === null ? null : new Date(seed.scheduledAnnouncementAt),
        scheduledJudgementAt: new Date(seed.scheduledJudgementAt),
        judgementTimeZone: seed.judgementTimeZone,
        leadCloseGapMinutes: null,
      };
    }

    type MarketRow = Awaited<ReturnType<typeof marketState>>['rows'][number];

    /**
     * The scheduled opens `rows` were written with by one run between the database clock readings
     * `startedAt` and `readAt` (`seedScheduledOpenAt`): its one reading floored to the minute — the
     * same for every market whose close is after it — or, for a close that run's minute reached,
     * the minute before the close.
     */
    function expectScheduledOpen(rows: readonly MarketRow[], startedAt: number, readAt: number) {
      const opens = new Set<number>();
      for (const row of rows) {
        expect(row.scheduledOpenAt, row.slug).toBeInstanceOf(Date);
        const open = row.scheduledOpenAt!.getTime();
        const lowest = seedScheduledOpenAt(row.closeAt, new Date(startedAt)).getTime();
        const highest = seedScheduledOpenAt(row.closeAt, new Date(readAt)).getTime();
        expect(open, row.slug).toBeGreaterThanOrEqual(lowest);
        expect(open, row.slug).toBeLessThanOrEqual(highest);
        expect(open % 60_000, row.slug).toBe(0);
        const beforeClose = floorToMinute(row.closeAt.getTime()) - 60_000;
        if (beforeClose < floorToMinute(startedAt)) {
          // Stale before the run began: the minute before the close, whichever minute it read.
          expect(open, row.slug).toBe(beforeClose);
        } else if (beforeClose >= floorToMinute(readAt)) {
          opens.add(open);
        }
      }
      // One reading of the clock for the whole run (ADR-0027).
      expect(opens.size).toBeLessThanOrEqual(1);
    }

    /** The terms an approval sets on a seed draft: its width and its 담당 관리자. */
    const approvedTerms = async () => ({
      priceProtectionTicks: 5,
      assignedAdminId: (await adminState()).id,
    });
    /** The columns that make a seed draft an opened market, in place of its review and open. */
    const openTerms = async () => ({
      ...(await approvedTerms()),
      status: 'open' as const,
      openAt: new Date(await dbNow()),
      ruleVersion: 1,
    });
    /** The liquidity version a market past the draft has. */
    async function liquidityBySlug(slug: string) {
      const [row] = await t.db.select().from(markets).where(eq(markets.slug, slug));
      await giveFixtureLiquidity(t.db, row!);
    }

    it('creates the seed markets as drafts with a created event, and no price or tick', async () => {
      // Drafts for a reviewer to check and approve (N03 §2, #125; #78), and no price before a fill
      // (N02 §5).
      const startedAt = await dbNow();
      runSeed();
      const readAt = await dbNow();
      const { id: adminId } = await adminState();
      const { rows, events, sources, linked } = await marketState();
      const seeds = new Map(SEED_MARKETS.map((seed) => [seed.slug, seed]));
      const sourcesBySlug = Object.groupBy(sources, (source) => source.slug);
      // The times (#22): the run's scheduled open, before each close; the seed's others.
      expectScheduledOpen(rows, startedAt, readAt);

      expect(rows).toHaveLength(SEED_MARKET_COUNT);
      const bySlug = Object.groupBy(rows, (row) => row.category);
      for (const [category, slugs] of Object.entries(EXPECTED_MARKETS)) {
        expect(bySlug[category]?.map((row) => row.slug).sort()).toEqual([...slugs].sort());
      }
      // Every market sits on one of the seed's five top-level categories (ADR-0231), none with a
      // sub-category; the 날씨 ones carry that tag, and no other does.
      const categoryRows = await t.db.select().from(categories);
      expect(categoryRows.every((row) => row.parentId === null)).toBe(true);
      expect(new Set(rows.map((row) => row.category))).toEqual(new Set(CATEGORY_SLUGS));
      const weatherTagged = linked.filter((link) => link.name === '날씨');
      expect(new Set(weatherTagged.map((link) => link.slug))).toEqual(WEATHER_MARKETS);
      // First of its tags, as the seed lists it.
      expect(weatherTagged.every((link) => link.position === 1)).toBe(true);
      for (const row of rows) {
        expect(row).toMatchObject({
          status: 'draft',
          openAt: null,
          // No fill, so the statistics are their defaults (#121).
          lastPrice: null,
          lastFillAt: null,
          volumeCoin: 0n,
          tradeCount: 0,
          traderCount: 0,
          createdBy: adminId,
        });
        // Every rule item as written (#23), and the sources in priority order; the times (#22).
        const seed = seeds.get(row.slug)!;
        expect(row, row.slug).toMatchObject(storedRuleItems(seed));
        expect(row, row.slug).toMatchObject(storedTimes(seed));
        const own = sourcesBySlug[row.slug] ?? [];
        expect(own, row.slug).toEqual(storedSources(seed));
        // Read back as the API reads them, none is missing and the times keep their order and
        // the 선행 마감 at the proposed gap of 60 minutes (#22): the draft can be submitted and
        // approved (#78) — a stale one aside, whose close has passed — once the owner enters the
        // gap.
        // The seed writes no 가격 보호 폭 (#119): a draft takes the default at its submission.
        expect(row.priceProtectionTicks, row.slug).toBeNull();
        // Seed data is exempt from N07 §4.1's added open items (M15-D40, ADR-0221), so its blank
        // 쉬운 설명 and 판정 기준 시점 are no missing item.
        expect(row.seedDraftExempt, row.slug).toBe(true);
        // Nor #401's: no 근거 링크 and no 담당 관리자 — its approval names the approving admin.
        expect(row.backgroundLinks, row.slug).toEqual([]);
        expect(row.assignedAdminId, row.slug).toBeNull();
        const iso = (instant: Date | null) => instant?.toISOString() ?? null;
        expect(
          missingOpenItems({
            title: row.title,
            description: row.description,
            backgroundLinks: row.backgroundLinks,
            yesExplanation: row.yesExplanation,
            noExplanation: row.noExplanation,
            yesCondition: row.yesCondition,
            noCondition: row.noCondition,
            eventDeadline: iso(row.eventDeadline),
            primarySource: own.find((source) => source.priority === 0) ?? null,
            fallbackSources: own.filter((source) => source.priority > 0),
            fallbackCondition: row.fallbackCondition,
            judgementAsOf: row.judgementAsOf,
            longDelayDays: row.longDelayDays,
            delayHandling: row.delayHandling,
            scheduledOpenAt: iso(row.scheduledOpenAt),
            closeAt: row.closeAt.toISOString(),
            scheduledAnnouncementAt: iso(row.scheduledAnnouncementAt),
            scheduledJudgementAt: iso(row.scheduledJudgementAt),
            judgementTimeZone: row.judgementTimeZone,
            seedDraftExempt: row.seedDraftExempt,
            // Filed under a leaf (checked above) with its tags (the tag tests below).
            categorySelectable: true,
            tagCount: linked.filter((link) => link.slug === row.slug).length,
            leadCloseGapMinutes: 60,
            // No width of its own (the seed writes none): the submission fills the default
            // (#119), here its test value.
            priceProtectionTicks: row.priceProtectionTicks ?? 5,
            liquidityVersion: null, // Seed examples do not invent operator settings.
            assignedAdminId: row.assignedAdminId,
          }),
          row.slug,
        ).toEqual(['liquidity']);
        // N03 §4: a late publication never makes it NO on its own.
        expect(row.delayHandling).toContain(SEED_RULE_NO_DELAY_NO);
        // Absolute, not seed time + N days: the rules name fixed cutoffs.
        expect(row.closeAt.toISOString()).toBe(EXPECTED_CLOSE_AT[row.slug]);

        const history = events.filter((event) => event.marketId === row.id);
        expect(history).toEqual([
          expect.objectContaining({
            type: 'created',
            actorId: adminId,
            payload: { source: 'seed' },
          }),
        ]);
        // The status key points at the event that put the row in `draft`.
        expect(row.statusEventId).toBe(history[0]!.id);
      }
      expect(events).toHaveLength(SEED_MARKET_COUNT);
    });

    it('takes the market instants from the database, not from the runner (ADR-0027)', async () => {
      // The one case that can tell the two clocks apart: the child runs an hour ahead of the
      // database. The rows and their events must not move — a runner-clock value would land an
      // hour in the future and sort them after whatever the API writes in that hour.
      const shift = 60 * 60 * 1000;
      runSeed({ clockShiftMs: shift });
      const after = await dbNow();
      const { rows, events } = await marketState();

      expect(rows).toHaveLength(SEED_MARKET_COUNT);
      for (const row of rows) expect(row.createdAt.getTime()).toBeLessThanOrEqual(after);
      for (const event of events) expect(event.createdAt.getTime()).toBeLessThanOrEqual(after);
      // The scheduled open too (#22): from the runner's clock it would be up to an hour ahead, and
      // an approval would leave the market waiting that hour instead of opening it at once (#21).
      for (const row of rows) {
        expect(row.scheduledOpenAt!.getTime(), row.slug).toBeLessThanOrEqual(after);
      }

      // And the shim really was in the child: better-auth's own columns follow the runner on
      // every real sign-up, so the seeded admin keeps that clock deliberately (A-M3-30).
      const [admin] = await t.db
        .select({ createdAt: user.createdAt })
        .from(user)
        .where(eq(user.email, ADMIN_EMAIL));
      expect(admin!.createdAt.getTime()).toBeGreaterThan(after + shift / 2);
    });

    it('reports a market whose cutoff has passed on every run, not only the one that inserts it', async () => {
      // The cutoffs are absolute, so the state arrives on its own date in an environment that
      // was seeded long before — and the seed never rewrites an existing row.
      const slug = 'cpi-september-2026-above-2pct';
      // This one opened (the trading gap allows it, #125) before its cutoff passed, and this one
      // was paused after it opened (#114): the worker closes both on schedule.
      const opened = 'seoul-october-2026-rain-above-50mm';
      const paused = 'bok-october-rate-cut-2026';
      runSeed();
      // The times move with the close, as an admin's edit would have to (#22): the database holds
      // the scheduled open before the close and the close at or before the judgement.
      const pastClose = {
        scheduledOpenAt: sql`clock_timestamp() - interval '1 day'`,
        closeAt: sql`clock_timestamp() - interval '1 minute'`,
        scheduledJudgementAt: sql`clock_timestamp() + interval '1 day'`,
      };
      await t.db.update(markets).set(pastClose).where(eq(markets.slug, slug));
      for (const trading of [opened, paused]) await liquidityBySlug(trading);
      await t.db
        .update(markets)
        .set({ ...(await openTerms()), ...pastClose })
        .where(eq(markets.slug, opened));
      await t.db
        .update(markets)
        .set({ ...(await openTerms()), status: 'paused', ...pastClose })
        .where(eq(markets.slug, paused));

      const { stdout, stderr } = runSeedIo();
      expect(stdout).toContain(`markets: 0 inserted, ${String(SEED_MARKET_COUNT)} already existed`);
      // Judged on THIS slug's own line, not on how many lines carry the wording: the other
      // cutoffs are absolute 2026 dates that pass on their own as the calendar advances
      // (the earliest, bok-october-rate-cut-2026, on 2026-10-21), and from then on the second
      // run legitimately reports them too. A market gets at most one line (seed.ts's
      // if / else if), so exactly one line names it.
      const mine = stderr.split(NEWLINE).filter((line) => line.includes(slug));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toContain('is already past');
      // A draft cannot be submitted for review (#78) past its cutoff, and only an approved market
      // opens (#21): the admin has to move the close first.
      expect(mine[0]).toContain('cannot be submitted for review until');
      expect(mine[0]).toContain('수정');
      // An open one is the worker's to close, and a paused one too (#114, ADR-0093 decision 1
      // #173 item 3): no admin closes one by hand — an earlier end is a pause and an
      // approved 조기 마감.
      for (const trading of [opened, paused]) {
        const line = stderr.split(NEWLINE).filter((entry) => entry.includes(trading));
        expect(line, trading).toHaveLength(1);
        expect(line[0]).toContain('market.close');
        expect(line[0]).toContain('paused or not');
        expect(line[0]).toContain('조기 마감');
        expect(line[0]).not.toContain('시장 상세 → 마감');
      }
      // And all are untouched — the seed reports, it does not rewrite.
      const statuses = await t.db
        .select({ slug: markets.slug, status: markets.status })
        .from(markets)
        .where(sql`${markets.slug} in (${slug}, ${opened}, ${paused})`)
        .orderBy(asc(markets.slug));
      expect(statuses).toEqual([
        { slug: paused, status: 'paused' },
        { slug, status: 'draft' },
        { slug: opened, status: 'open' },
      ]);
    });

    it('reports one in review or scheduled past its cutoff: back to a draft (#21)', async () => {
      // Submitted or approved before the cutoff, then left: the approval refuses a passed close
      // (#78) and the open never opens one (#21, ADR-0100), so it stays in review or scheduled —
      // public as 개장 예정 — until an admin sends it back to a draft and moves the close there
      // (ADR-0093 decision 2 #172 item 6). Two stale seeds, whose 사건 기한 the judgement below
      // still covers (`markets_deadline_by_judgement_check`).
      const inReview = 'bok-october-rate-cut-2026';
      const scheduled = 'unemployment-october-2026-below-3pct';
      runSeed();
      const pastClose = {
        scheduledOpenAt: sql`clock_timestamp() - interval '1 day'`,
        closeAt: sql`clock_timestamp() - interval '1 minute'`,
        scheduledJudgementAt: sql`clock_timestamp() + interval '1 day'`,
      };
      await t.db
        .update(markets)
        .set({ status: 'review', ...pastClose })
        .where(eq(markets.slug, inReview));
      await liquidityBySlug(scheduled);
      await t.db
        .update(markets)
        .set({ ...(await approvedTerms()), status: 'scheduled', ...pastClose })
        .where(eq(markets.slug, scheduled));

      const { stdout, stderr } = runSeedIo();
      expect(stdout).toContain(`markets: 0 inserted, ${String(SEED_MARKET_COUNT)} already existed`);
      // Each judged on its own slug's line, as above.
      for (const slug of [inReview, scheduled]) {
        const mine = stderr.split(NEWLINE).filter((line) => line.includes(slug));
        expect(mine, slug).toHaveLength(1);
        expect(mine[0], slug).toContain('is already past');
        expect(mine[0], slug).toContain('send it back to a draft and move its close');
        expect(mine[0], slug).toContain('초안으로 되돌리기');
        expect(mine[0], slug).not.toContain('market.close');
      }
      // Reported, not rewritten.
      const statuses = await t.db
        .select({ slug: markets.slug, status: markets.status })
        .from(markets)
        .where(inArray(markets.slug, [inReview, scheduled]))
        .orderBy(asc(markets.slug));
      expect(statuses).toEqual([
        { slug: inReview, status: 'review' },
        { slug: scheduled, status: 'scheduled' },
      ]);
    });

    it('goes quiet once the close time is pushed forward (the Q-M3-4 copy refresh)', async () => {
      // The report judges the row, not the literal in seed.ts: an admin who moved the cutoff
      // has done the documented refresh and must not be told about it on every deploy.
      const slug = 'cpi-september-2026-above-2pct';
      runSeed();
      // The judgement with it (#22): the close stays at or before it.
      await t.db
        .update(markets)
        .set({
          closeAt: sql`clock_timestamp() + interval '30 days'`,
          scheduledJudgementAt: sql`clock_timestamp() + interval '31 days'`,
        })
        .where(eq(markets.slug, slug));

      expect(runSeedIo().stderr).not.toContain(slug);
    });

    it('asks for fresh copy BEFORE a cutoff passes, not only after (M6)', async () => {
      // The warning above only fires once the fixture is already broken; a developer who clones
      // the repo that week gets a home page of closed markets and no warning that it was
      // foreseeable. This is the same signal at a distance that can still be acted on.
      const slug = 'cpi-september-2026-above-2pct';
      runSeed();
      // The judgement with it (#22): the close stays at or before it.
      await t.db
        .update(markets)
        .set({
          closeAt: sql`clock_timestamp() + interval '3 days'`,
          scheduledJudgementAt: sql`clock_timestamp() + interval '4 days'`,
        })
        .where(eq(markets.slug, slug));

      const { stderr } = runSeedIo();
      // This slug's line only, for BOTH wordings: the other cutoffs are absolute dates in
      // 2026, so as the calendar advances they enter the same window and then pass, each on its
      // own — a count of either wording across the whole stream would be a test that fails on
      // a date rather than on a change. What this pins is that the market THIS case moved is
      // reported, and reported as approaching rather than as past (a market that is still open
      // must not be announced as one the worker is about to close), which stays true for good.
      const mine = stderr.split(NEWLINE).filter((line) => line.includes(slug));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toContain('within 14 days');
      expect(mine[0]).not.toContain('is already past');
    });

    it('is idempotent: a second run adds no market, tick, event or tag', async () => {
      runSeed();
      const first = await marketState();
      expect(first.linked.length).toBeGreaterThan(0);
      const output = runSeed();
      expect(output).toContain('already exists');
      expect(output).toContain(`markets: 0 inserted, ${String(SEED_MARKET_COUNT)} already existed`);
      expect(await marketState()).toEqual(first);
    });

    it('tags each market as listed, in order, one tag per name across markets (#17)', async () => {
      // The admin create path's way (ADR-0093 decision 2 #172 item 2): positions 1..n in the
      // order given, and a name several markets carry ('서울', '기상청', '통계청') is one tag.
      runSeed();
      const { linked, tagRows } = await marketState();
      const bySlug = Object.groupBy(linked, (row) => row.slug);
      for (const market of SEED_MARKETS) {
        expect(
          bySlug[market.slug]?.map((row) => [row.position, row.name]),
          market.slug,
        ).toEqual(market.tags.map((name, index) => [index + 1, name]));
      }
      const keys = new Set(SEED_MARKETS.flatMap((market) => market.tags.map(tagKey)));
      expect(tagRows).toHaveLength(keys.size);
      // The generated key is the shared `tagKey` of the stored name.
      for (const row of tagRows) expect(row.nameKey, row.name).toBe(tagKey(row.name));
    });

    it('links a tag that exists in the spelling it was made with, and makes the rest (#17)', async () => {
      // An operator made 'cpi' before the seed ran: the CPI market's 'CPI' is that tag, shown as
      // first spelled (#17: a tag keeps the spelling it was first made with).
      const [existing] = await t.db.insert(tags).values({ name: 'cpi' }).returning();
      runSeed();
      const { linked, tagRows } = await marketState();
      const cpi = linked.filter((row) => row.slug === 'cpi-september-2026-above-2pct');
      expect(cpi.map((row) => row.name)).toEqual(['물가', 'cpi', '통계청']);
      expect(tagRows.filter((row) => row.nameKey === 'cpi')).toEqual([existing]);
    });

    it('leaves the tags an admin gave a seed market as they are (#17)', async () => {
      // A re-seed never rewrites the tags of a market that has any: an operator replaced this
      // one's five with one of their own, a name no seed market uses (ADR-0209 brought 'AI').
      runSeed();
      const [market] = await t.db
        .select({ id: markets.id })
        .from(markets)
        .where(eq(markets.slug, 'korea-telco-6g-trial-2026'));
      await t.db.delete(marketTags).where(eq(marketTags.marketId, market!.id));
      const [own] = await t.db.insert(tags).values({ name: '통신 시범' }).returning();
      await t.db.insert(marketTags).values({ marketId: market!.id, tagId: own!.id, position: 1 });
      const before = await marketState();
      runSeed();
      const after = await marketState();
      expect(after).toEqual(before);
      expect(after.linked.filter((row) => row.slug === 'korea-telco-6g-trial-2026')).toEqual([
        { slug: 'korea-telco-6g-trial-2026', position: 1, name: '통신 시범' },
      ]);
    });

    it('edits no market it finds: a draft an admin emptied keeps no tag, source, rule or time', async () => {
      runSeed();
      const [emptied, opened] = SEED_MARKETS.map((seed) => seed.slug);
      const [row] = await t.db
        .select({ id: markets.id })
        .from(markets)
        .where(eq(markets.slug, emptied!));
      await t.db.delete(marketTags).where(eq(marketTags.marketId, row!.id));
      await t.db.delete(marketSources).where(eq(marketSources.marketId, row!.id));
      await t.db
        .update(markets)
        .set({
          title: '운영자가 고친 제목',
          description: null,
          yesCondition: '',
          noCondition: '',
          eventDeadline: null,
          longDelayDays: null,
          delayHandling: '',
          scheduledOpenAt: null,
          scheduledAnnouncementAt: null,
          scheduledJudgementAt: null,
          judgementTimeZone: null,
        })
        .where(eq(markets.id, row!.id));
      await liquidityBySlug(opened!);
      await t.db
        .update(markets)
        .set(await openTerms())
        .where(eq(markets.slug, opened!));
      const before = await marketState();
      const rows = await t.db.select().from(markets).orderBy(asc(markets.id));

      expect(runSeed()).toContain(
        `markets: 0 inserted, ${String(SEED_MARKET_COUNT)} already existed, 0 skipped`,
      );
      expect(await marketState()).toEqual(before);
      expect(await t.db.select().from(markets).orderBy(asc(markets.id))).toEqual(rows);
    });

    it('skips a seed market whose category the operators gave a sub-category, with a warning', async () => {
      // The seed never fails on the operators' tree: once they file 경제·기업's markets under a
      // sub-category of their own ('rates', 금리), the seed's 경제·기업 markets have no place —
      // a market sits on no category that has sub-categories (#17) — and are not inserted.
      runSeed({ admin: false });
      const [economy] = await t.db
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.slug, 'economy'));
      await t.db
        .insert(categories)
        .values({ slug: 'rates', nameKo: '금리', sortOrder: 10, parentId: economy!.id });

      const inEconomy = SEED_MARKETS.filter((seed) => seed.category === 'economy').map(
        (seed) => seed.slug,
      );
      expect(inEconomy).toContain('bok-october-rate-cut-2026');
      const { stdout, stderr } = runSeedIo();
      expect(stdout).toContain(
        `markets: ${String(SEED_MARKET_COUNT - inEconomy.length)} inserted, 0 already existed, ${String(inEconomy.length)} skipped (category not in the tree)`,
      );
      for (const slug of inEconomy) {
        const skipped = stderr.split(NEWLINE).filter((line) => line.includes(`market ${slug}:`));
        expect(skipped, slug).toHaveLength(1);
        expect(skipped[0], slug).toContain('category "economy" is not in the tree');
      }
      const { rows } = await marketState();
      expect(rows).toHaveLength(SEED_MARKET_COUNT - inEconomy.length);
      for (const slug of inEconomy) {
        expect(rows.find((row) => row.slug === slug)).toBeUndefined();
      }
    });

    it('skips the markets when no admin is configured', async () => {
      const output = runSeed({ admin: false });
      expect(output).toContain('admin skipped');
      expect(output).toContain('markets skipped (no admin)');
      // The 운영 마켓메이커 account needs no admin (#115): made all the same.
      expect(output).toContain('[db:seed] market maker account: created');
      expect((await marketMakerState()).held).toEqual([]);
      expect(await t.db.select().from(markets)).toHaveLength(0);
      // The tree needs no admin: the five, every one top-level (ADR-0231).
      const categoryRows = await t.db.select().from(categories);
      expect(categoryRows.filter((row) => row.parentId === null)).toHaveLength(
        CATEGORY_SLUGS.length,
      );
      expect(categoryRows).toHaveLength(CATEGORY_SLUGS.length);
    });
  });

  it('seeds once when two seeds race on an empty database', async () => {
    // `charge_packages` has no natural key, so two seeds that both pass the existence check
    // both insert. To make the race certain rather than likely, hold the table lock while the
    // two children boot: both park on it (or, with the advisory lock, one parks on that) at
    // exactly the check-then-insert step, and releasing it lets them go at the same moment.
    let runs: Promise<unknown>[] = [];
    await t.db.transaction(async (tx) => {
      await tx.execute(sql`lock table charge_packages in access exclusive mode`);
      runs = [startSeed(), startSeed()];
      // Two node + tsx boots take a few seconds, far more on a loaded runner: wait for both
      // sessions to be parked on a lock (same role, so pg_stat_activity shows their wait).
      // Inside a transaction Postgres freezes pg_stat_activity at its first read, so every
      // look has to discard that snapshot first.
      for (let attempt = 0; attempt < 450; attempt++) {
        await tx.execute(sql`select pg_stat_clear_snapshot()`);
        const { rows } = await tx.execute<{ waiting: number }>(sql`
          select count(*)::int as waiting
          from pg_stat_activity
          where application_name = 'buddha-seed' and wait_event_type = 'Lock'
        `);
        if (rows[0]?.waiting === 2) return;
        await sleep(100);
      }
      throw new Error('the two seeds never reached the lock');
    });
    const outcomes = await Promise.allSettled(runs);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'fulfilled']);

    expect(await t.db.select().from(chargePackages)).toHaveLength(5);
    expect(await t.db.select().from(user).where(eq(user.email, ADMIN_EMAIL))).toHaveLength(1);
    // One 운영 마켓메이커 account however many seeds ran at once (#115): both left the lock together.
    expect((await marketMakerState()).held).toEqual([]);
    expect(await adminState()).toMatchObject({ role: 'admin' });
    // The admin too: the second seed found it and recorded no grant of its own.
    expect(await roleRecords()).toHaveLength(1);
    // Each market is a check-then-insert under the same lock: 14, not 28, one event each.
    expect(await t.db.select().from(markets)).toHaveLength(SEED_MARKET_COUNT);
    expect(await t.db.select().from(marketEvents)).toHaveLength(SEED_MARKET_COUNT);
    // And each market's tags once, every shared tag one row (#17).
    expect(await t.db.select().from(marketTags)).toHaveLength(
      SEED_MARKETS.reduce((count, market) => count + market.tags.length, 0),
    );
    expect(await t.db.select().from(tags)).toHaveLength(
      new Set(SEED_MARKETS.flatMap((market) => market.tags.map(tagKey))).size,
    );
    // And each market's sources once (#23).
    expect(await t.db.select().from(marketSources)).toHaveLength(
      SEED_MARKETS.reduce((count, market) => count + 1 + market.fallbackSources.length, 0),
    );
  }, 60_000);

  /**
   * The market steps as the CLI runs them on every deploy, reset and CI run (ADR-0227; M15-D15,
   * M15-Q6): `seedMarkets` and the display list (ADR-0210, ADR-0211) both insert drafts — none
   * public, nothing promoted — and only into a database that holds no market past the seed's own
   * drafts (`seedMarketsInsertable`). The clock lies between two reads of the test's own (`clockMs`
   * before and after the child), so the display entries' one-day rule is held between those bounds
   * rather than as an exact set from one instant, and never depends on the date.
   */
  describe('the seed markets as drafts (ADR-0227)', () => {
    const DAY_MS = 24 * 60 * 60 * 1_000;
    const DISPLAY_COUNT = SEED_DISPLAY_MARKETS.length;
    const DISPLAY_SLUGS = new Set(SEED_DISPLAY_MARKETS.map((seed) => seed.slug));
    const SEED_SLUGS = new Set(SEED_MARKETS.map((seed) => seed.slug));
    const displayLine = (inserted: number, existed: number, closeSoon: number, inUse = 0) =>
      `[db:seed] display markets (ADR-0227, drafts): ${String(inserted)} inserted, ${String(existed)} already existed, ${String(closeSoon)} skipped (close within a day), 0 skipped (category not in the tree), ${String(inUse)} not inserted (the database holds markets past the seed's drafts)`;
    async function clockMs(): Promise<number> {
      const result = await t.db.execute<{ ms: string }>(
        sql`select (extract(epoch from clock_timestamp()) * 1000)::bigint::text as ms`,
      );
      return Number(result.rows[0]?.ms);
    }
    const statusRows = () =>
      t.db
        .select({
          id: markets.id,
          slug: markets.slug,
          status: markets.status,
          closeAt: markets.closeAt,
          statusEventId: markets.statusEventId,
          contentVersion: markets.contentVersion,
          seedDraftExempt: markets.seedDraftExempt,
          assignedAdminId: markets.assignedAdminId,
        })
        .from(markets)
        .orderBy(asc(markets.id));

    it('inserts every seed market of an empty database as a draft no member sees, once (AC1)', async () => {
      const before = await clockMs();
      const output = runSeedIo({ displayMarkets: true });
      const after = await clockMs();
      const { id: adminId } = await adminState();
      // The deploy's output goes through SSM, which caps a stream at 24,000 characters: one line
      // for the display list, none per display market.
      expect(output.stdout.length).toBeLessThan(24_000);
      const lines = output.stdout.split(NEWLINE);
      const all = await statusRows();
      const rows = all.filter((row) => SEED_SLUGS.has(row.slug));
      const displayRows = all.filter((row) => DISPLAY_SLUGS.has(row.slug));
      expect(all).toHaveLength(rows.length + displayRows.length);
      expect(rows).toHaveLength(SEED_MARKET_COUNT);
      // The display entries closing more than a day after the run's clock, and those alone.
      const inserted = new Set(displayRows.map((row) => row.slug));
      for (const row of displayRows) {
        expect(row.closeAt.getTime() - before, row.slug).toBeGreaterThan(DAY_MS);
      }
      for (const seed of SEED_DISPLAY_MARKETS) {
        if (inserted.has(seed.slug)) continue;
        expect(Date.parse(seed.closeAt) - after, seed.slug).toBeLessThanOrEqual(DAY_MS);
      }
      expect(lines).toContain(
        displayLine(displayRows.length, 0, DISPLAY_COUNT - displayRows.length),
      );
      expect(lines.findIndex((line) => line.startsWith('[db:seed] markets:'))).toBeLessThan(
        lines.findIndex((line) => line.startsWith('[db:seed] display markets')),
      );
      // Nothing public and no line saying the database is in use.
      expect(output.stdout).not.toContain('개장 예정');
      expect(output.stdout).not.toContain("holds markets past the seed's drafts —");

      // Every one a draft, so in no status a member sees (PUBLIC_MARKET_STATUSES: the public list
      // and every public route filter on it; the API's AC2 case in
      // admin-seed-opening.controller.test.ts reads the member list and the 개장 예정 section's
      // query over the seed's own drafts and finds none), its one event the seed's insert, its
      // content the seed's (내용 버전 1), exempt from N07 §4.1's added open items (M15-D40) and
      // naming no 담당 관리자 (its approval names the approving admin).
      for (const row of all) {
        expect(row, row.slug).toMatchObject({
          status: 'draft',
          contentVersion: 1,
          seedDraftExempt: true,
          assignedAdminId: null,
        });
        expect(isPublicMarketStatus(row.status), row.slug).toBe(false);
      }
      const events = await t.db.select().from(marketEvents);
      expect(events).toHaveLength(all.length);
      for (const row of all) {
        const own = events.filter((event) => event.marketId === row.id);
        expect(own, row.slug).toHaveLength(1);
        expect(own[0], row.slug).toMatchObject({
          id: row.statusEventId,
          type: 'created',
          fromStatus: null,
          toStatus: 'draft',
          actorId: adminId,
          payload: { ...SEED_DRAFT_PAYLOAD },
        });
      }
      // No review request, and no admin record beyond the seed's own grants.
      expect(await t.db.select().from(approvalRequests)).toEqual([]);
      expect(
        (await t.db.select({ type: adminActions.type }).from(adminActions)).map((row) => row.type),
      ).toEqual(['admin_grant']);

      // A second run inserts nothing, writes no event and changes no row; an entry left out for
      // its close is left out again.
      const again = runSeedIo({ displayMarkets: true }).stdout.split(NEWLINE);
      expect(again).toContain(
        displayLine(0, displayRows.length, DISPLAY_COUNT - displayRows.length),
      );
      expect(await t.db.select().from(marketEvents)).toHaveLength(events.length);
      expect(await statusRows()).toEqual(all);
    }, 180_000);

    it("finishes a seed that stopped half way: a database holding the seed's drafts alone takes the rest", async () => {
      // The first run inserted SEED_MARKETS and stopped before the display list.
      runSeed();
      const before = (await statusRows()).length;
      expect(before).toBe(SEED_MARKET_COUNT);
      const start = await clockMs();
      const lines = runSeedIo({ displayMarkets: true }).stdout.split(NEWLINE);
      const end = await clockMs();
      const after = await statusRows();
      const added = after.length - before;
      // Not in use: every display entry is inserted or skipped for its close alone, none counted as
      // not inserted. The entries closing more than a day after the run are inserted, held between
      // the two clock reads as in AC1, so the case holds on any date (after the list's closes too).
      expect(lines).toContain(displayLine(added, 0, DISPLAY_COUNT - added));
      const dueBy = (at: number) =>
        SEED_DISPLAY_MARKETS.filter((seed) => Date.parse(seed.closeAt) - at > DAY_MS).length;
      expect(added).toBeGreaterThanOrEqual(dueBy(end));
      expect(added).toBeLessThanOrEqual(dueBy(start));
      expect(after.every((row) => row.status === 'draft')).toBe(true);
      expect(lines.join('\n')).not.toContain('not inserted —');
    }, 180_000);

    /**
     * AC3 (#405 위험): the deploy's seed on a database in use (ADR-0214: seed markets opened by their
     * reviews, the stale SEED_MARKETS drafts left as drafts), with seed slugs it lacks that it
     * would insert into an empty database — every market's status, texts, 내용 버전, liquidity and 시각,
     * every record and the number of markets stay as they were, and no seed market is inserted.
     */
    it('changes nothing in a database in use, and inserts no seed market (AC3)', async () => {
      // The seed's own markets as a site in use has them: SEED_MARKETS inserted as drafts
      // (the stale ones stay so there) …
      runSeed();
      const { id: adminId } = await adminState();
      const categoryIdOf = async (slug: string) =>
        (
          await t.db.select({ id: categories.id }).from(categories).where(eq(categories.slug, slug))
        )[0]!.id;
      // … and display markets opened by their reviews (ADR-0214) or approved and still 개장 예정.
      // The display list's other slugs are missing. The in-use gate comes before the one-day rule,
      // so each counts as not inserted, none as closing within a day, on any date (the line below).
      // The five made here keep their own close when it is later than three to seven days after the
      // database clock and take that instead otherwise, so the case runs after the list's closes
      // too.
      const now = await clockMs();
      const ahead = SEED_DISPLAY_MARKETS.slice(0, 5).map((seed, index) => ({
        ...seed,
        closeAt: new Date(Math.max(Date.parse(seed.closeAt), now + (3 + index) * DAY_MS)),
      }));
      for (const seed of ahead.slice(0, 3)) {
        await createOpenedMarket(t.db, {
          slug: seed.slug,
          title: seed.title,
          categoryId: await categoryIdOf(seed.category),
          createdBy: adminId,
          closeAt: seed.closeAt,
        });
      }
      for (const seed of ahead.slice(3, 5)) {
        await createScheduledMarket(t.db, {
          slug: seed.slug,
          title: seed.title,
          categoryId: await categoryIdOf(seed.category),
          createdBy: adminId,
          closeAt: seed.closeAt,
          scheduledOpenAt: new Date(now + DAY_MS),
        });
      }
      const snapshot = async () => ({
        markets: await t.db.select().from(markets).orderBy(asc(markets.id)),
        events: await t.db.select().from(marketEvents).orderBy(asc(marketEvents.id)),
        sources: await t.db
          .select()
          .from(marketSources)
          .orderBy(asc(marketSources.marketId), asc(marketSources.priority)),
        tags: await t.db
          .select()
          .from(marketTags)
          .orderBy(asc(marketTags.marketId), asc(marketTags.position)),
        liquidity: await t.db
          .select()
          .from(marketLiquidityVersions)
          .orderBy(asc(marketLiquidityVersions.marketId), asc(marketLiquidityVersions.version)),
        requests: await t.db.select().from(approvalRequests).orderBy(asc(approvalRequests.id)),
        actions: await t.db.select().from(adminActions).orderBy(asc(adminActions.id)),
        ledger: await t.db.select().from(ledgerEntries).orderBy(asc(ledgerEntries.id)),
      });
      const before = await snapshot();
      expect(before.markets).toHaveLength(SEED_MARKET_COUNT + 5);
      expect(before.markets.filter((row) => row.status === 'open')).toHaveLength(3);

      const output = runSeedIo({ displayMarkets: true });

      expect(await snapshot()).toEqual(before);
      const lines = output.stdout.split(NEWLINE);
      expect(lines).toContain(
        "[db:seed] markets: the database holds markets past the seed's drafts — no seed market is inserted (ADR-0227)",
      );
      expect(lines).toContain(displayLine(0, 5, 0, DISPLAY_COUNT - 5));
      expect(lines.find((line) => line.startsWith('[db:seed] markets: 0 inserted'))).toContain(
        `0 inserted, ${String(SEED_MARKET_COUNT)} already existed`,
      );
    }, 180_000);

    it('inserts no SEED_MARKETS entry into a database in use, and names each', async () => {
      // The seed admin already an admin, and its own draft: the database is in use before any seed
      // market is in it.
      const { user: admin } = await createUser(t.db, { role: 'admin', email: ADMIN_EMAIL });
      await createMarket(t.db, { createdBy: admin.id, status: 'draft' });

      const output = runSeedIo({ displayMarkets: true });

      expect(await statusRows()).toHaveLength(1);
      const lines = output.stdout.split(NEWLINE);
      for (const seed of SEED_MARKETS) {
        expect(lines, seed.slug).toContain(
          `[db:seed] market ${seed.slug}: not inserted — the database holds markets past the seed's drafts (ADR-0227: new seed markets come with a fresh database or a reset)`,
        );
      }
      expect(lines.find((line) => line.startsWith('[db:seed] markets: 0 inserted'))).toContain(
        `${String(SEED_MARKET_COUNT)} not inserted (the database holds markets past the seed's drafts)`,
      );
      expect(lines).toContain(displayLine(0, 0, 0, DISPLAY_COUNT));
    }, 180_000);
  });
});
