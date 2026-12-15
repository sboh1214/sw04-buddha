// CLI entry: `pnpm db:seed` (tsx src/seed.ts). Idempotent: safe to re-run on every deploy, and
// safe to run twice at once — every step that checks before it inserts holds the `buddha:seed`
// advisory lock for its transaction, so a second seed waits and then finds the rows in place.
// The step a test calls itself — the display list's drafts (ADR-0210, ADR-0211; drafts since
// ADR-0227) — is in seed-display.ts and the writes it shares with this file in seed-writes.ts: this
// file runs at import.
//
// Runs as the runtime role (DATABASE_URL = buddha_app): 01-roles.sql grants it DML on every
// table created by migrations, which is all the seed needs.
import { randomUUID } from 'node:crypto';
import {
  AUTH_USER_NAME,
  NO_EMAIL_DOMAIN,
  type MarketStatus,
  SEED_ADMIN_GRANT_REASON,
  isNoEmailAddress,
} from '@buddha/shared';
import { hashPassword } from 'better-auth/crypto';
import { and, eq, sql } from 'drizzle-orm';
import { ensureAutomationAccount, ensureMarketMakerAccount } from './account-types.js';
import { closeDb, createDb, type Db } from './client.js';
import { loadRootEnv } from './env.js';
import type { MarketRowWrite } from './market-stats.js';
import { SEED_CATEGORIES } from './seed-categories.js';
import { seedDisplayMarkets } from './seed-display.js';
import { SEED_MARKETS, seedScheduledOpenAt } from './seed-markets.js';
import { SUGGESTED_SOURCES, seedSuggestedSources } from './seed-sources.js';
import {
  assertSeedMarketLiteral,
  dbNow,
  insertSeedSources,
  insertSeedTags,
  lockSeed,
  seedMarketCategoryIds,
  seedMarketsInsertable,
  seedRuleColumns,
  seedTimeColumns,
  type Tx,
} from './seed-writes.js';
import { tryLockAdminRoles } from './tx-helpers.js';
import { cancelLockedOrders, lockAccountOrders } from './order-cancel.js';
import { countFilledMarkets } from './market-conflicts.js';
import { adminRoleChangeTimestamp, marketCreationTimestamp } from './role-boundary.js';
import { withTransactionRetry } from './transaction-retry.js';
import {
  account,
  adminActions,
  balances,
  categories,
  chargePackages,
  marketEvents,
  marketSources,
  marketTags,
  markets,
  profiles,
  user,
} from './schema/index.js';

/** better-auth looks a credential account up by (providerId 'credential', accountId = user id). */
const CREDENTIAL_PROVIDER = 'credential';

/**
 * The seed's category tree (SEED_CATEGORIES, ADR-0231) goes in whole into a database with no
 * category at all — a fresh one, or one a reset emptied (RESET.md) — and nothing of it goes into
 * a database that has any category: that tree is the operators' (#17, ADR-0096), the deployed
 * site's seven top-level categories and their sub-categories among them (M15-Q6 '재초기화 뒤부터'),
 * and the seed neither changes a row of it nor adds a row to it — not a missing seed slug, not a
 * new top-level category. Under the seed lock, so two seeds at once insert it once; one INSERT,
 * so a seed that stops leaves the whole tree or none of it. `ON CONFLICT DO NOTHING` with no
 * target as a backstop: a row an admin made in the same instant on an empty database (no route
 * waits on the seed lock) is skipped on either key, not failed on, and the line below counts it.
 * The rows carry their 자동 생성 허용 and 범위 설명 (ADR-0229's two columns) as the plan gives them;
 * no admin record is written — they are the rows' first values, not an admin's change.
 */
async function seedCategories(db: Db): Promise<void> {
  const outcome = await db.transaction(async (tx) => {
    await lockSeed(tx);
    const [existing] = await tx.select({ id: categories.id }).from(categories).limit(1);
    if (existing) return { inserted: undefined };
    const rows = await tx
      .insert(categories)
      .values(SEED_CATEGORIES.map((category) => ({ ...category, parentId: null })))
      .onConflictDoNothing()
      .returning({ id: categories.id });
    return { inserted: rows.length };
  });
  if (outcome.inserted === undefined) {
    console.log(
      "[db:seed] categories: the database has its tree already — none inserted, none changed; the tree is the operators' (관리자 → 카테고리, ADR-0231)",
    );
    return;
  }
  const skipped = SEED_CATEGORIES.length - outcome.inserted;
  if (skipped > 0) {
    console.warn(
      `[db:seed] categories: ${String(skipped)} not seeded — a category made meanwhile already has its slug or name; the tree is the operators' (관리자 → 카테고리)`,
    );
  }
  console.log(
    `[db:seed] categories: ${String(outcome.inserted)} inserted into an empty tree (ADR-0231: the five of N07 §2.1, 자동 생성 허용 on)`,
  );
}

/**
 * 제안 출처 목록 (#434, ADR-0233; M15-Q3): the suggested allowed sources, turned off, into a table
 * that holds none and no admin wrote (seed-sources.ts). After the categories, whose seed tree
 * files them. Nothing reads them before the owner confirms the list and turns one on.
 */
async function seedSources(db: Db): Promise<void> {
  const outcome = await seedSuggestedSources(db);
  console.log(
    outcome.kind === 'inserted'
      ? `[db:seed] allowed sources: ${String(outcome.count)} of ${String(SUGGESTED_SOURCES.length)} suggested inserted, all turned off (M15-Q3: the owner confirms the list before one is turned on — 관리자 → 출처)`
      : outcome.kind === 'managed'
        ? '[db:seed] allowed sources: written by an admin, left untouched'
        : '[db:seed] allowed sources: already listed, left untouched',
  );
}

/**
 * Starting charge packages (owner decision 2026-09-04): 4,900원 for 5,000 Coin, and the discount
 * grows with the size of the package. Inserted off sale (`is_active = false`): paid charging is
 * not offered at launch (D9, #112), so the ladder waits for an admin to put a package on sale.
 *
 * Admins edit these at runtime, so the seed only fills a table no admin has ever managed and
 * never overwrites what an admin has changed — which also means that once a developer has
 * touched packages through the admin screen, `db:seed` will not put the default ladder back
 * (buddha_app cannot delete the admin_actions trace, migration 0001): recreate them in the
 * admin screen, truncate admin_actions as buddha_migrate, or start from an empty database
 * (`docker compose down -v`).
 */
const CHARGE_PACKAGES = [
  { amountCoin: 5_000n, priceKrw: 4_900, sortOrder: 10 }, // 2%
  { amountCoin: 10_000n, priceKrw: 9_700, sortOrder: 20 }, // 3%
  { amountCoin: 30_000n, priceKrw: 28_500, sortOrder: 30 }, // 5%
  { amountCoin: 50_000n, priceKrw: 46_500, sortOrder: 40 }, // 7%
  { amountCoin: 100_000n, priceKrw: 90_000, sortOrder: 50 }, // 10%
] as const;

async function seedChargePackages(db: Db): Promise<void> {
  const outcome = await db.transaction(async (tx) => {
    await lockSeed(tx);
    const [existing] = await tx.select({ id: chargePackages.id }).from(chargePackages).limit(1);
    if (existing) return 'configured';
    // An empty table is not proof of a fresh database: deletion is a real DELETE (A-M2-8), so
    // an admin who took every package off sale on purpose leaves it empty too, and the next
    // deploy's seed must not reopen sales at the default prices. Every admin create, update
    // and delete writes an `admin_actions` row (charge_package_*), which is the durable trace
    // the seed reads: once an admin has managed the catalogue, it is theirs, empty or not.
    const [managed] = await tx
      .select({ id: adminActions.id })
      .from(adminActions)
      .where(eq(adminActions.targetType, 'charge_package'))
      .limit(1);
    if (managed) return 'managed';
    await tx
      .insert(chargePackages)
      .values(CHARGE_PACKAGES.map((row) => ({ ...row, isActive: false })));
    return 'inserted';
  });
  console.log(
    outcome === 'inserted'
      ? `[db:seed] charge packages: ${String(CHARGE_PACKAGES.length)} inserted, off sale`
      : outcome === 'managed'
        ? '[db:seed] charge packages: emptied by an admin, left untouched'
        : '[db:seed] charge packages: already configured, left untouched',
  );
}

/**
 * The 운영 마켓메이커 account (#115, ADR-0107 결정 2 #73 11항: 시드가 없을 때만 만들고): made on the
 * first seed of a database — whatever SEED_ADMIN_* says — and left alone on every later one, the
 * one place outside tests that makes it (`ensureMarketMakerAccount`: one `user` row of its type —
 * no profile, no sign-in method, no grant, no ledger account of its own: its Coin is in each
 * market's 마켓메이커 자금, made when #129 first allocates to it, #116). Its own transaction, before
 * the admins: the unique address and type make two seeds at once end with one, no seed lock
 * needed. Logs no id and no address.
 */
async function seedMarketMakerAccount(db: Db): Promise<void> {
  const { created } = await db.transaction((tx) => ensureMarketMakerAccount(tx));
  console.log(`[db:seed] market maker account: ${created ? 'created' : 'exists'}`);
}

interface AdminInput {
  email: string;
  password: string;
}

/**
 * One bootstrap admin, the way better-auth's email sign-up makes an account: a `user` row plus a
 * credential `account` row (providerId 'credential', accountId = user id, scrypt hash from
 * better-auth/crypto). The "user" AFTER INSERT trigger (migrations 0032, 0059 and 0060) creates the
 * profile (auto nickname) and a user ledger account at 0 with no entry, like every person's: the
 * operator account gets its start Coin as everyone does, after its 본인확인 and onboarding (#70,
 * ADR-0069 decision 4 #70), never from the seed. A fresh account keeps the trigger's auto nickname
 * — the seed no longer renames it 관리자, a reserved word the nickname rules refuse (#57-6): the admin
 * keeps it or picks its own at the onboarding's nickname step, as every account does (오너 결정
 * 2026-10-19 (2차) 2, ADR-0072) — and its better-auth `user.name` is AUTH_USER_NAME, as every
 * account's. A fresh account is promoted; an account the address already has keeps its nickname
 * and password and is verified and promoted. Writes its `admin_grant` record — actor the account
 * itself, reason SEED_ADMIN_GRANT_REASON — at `at`, and returns its id. Returns undefined,
 * changing nothing, for an account that was revoked once: the seed never gives the role back
 * (owner decision 2026-10-13).
 */
async function seedOneAdmin(tx: Tx, input: AdminInput): Promise<string | undefined> {
  const { email } = input;
  const now = new Date();
  let created = false;

  let [existing] = await tx
    .select({ id: user.id, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.email, email))
    .for('update', { noWait: true });
  if (existing) {
    const [revoked] = await tx
      .select({ id: adminActions.id })
      .from(adminActions)
      .where(
        and(
          eq(adminActions.type, 'admin_revoke'),
          eq(adminActions.targetType, 'user'),
          eq(adminActions.targetId, existing.id),
        ),
      )
      .limit(1);
    if (revoked) {
      console.warn(`[db:seed] admin ${email}: its admin role was revoked once, not promoted again`);
      return undefined;
    }
  } else {
    const id = randomUUID();
    await tx.insert(user).values({
      id,
      name: AUTH_USER_NAME,
      email,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    });
    existing = { id, emailVerified: true };
    created = true;
  }
  const userId = existing.id;
  // The address may already exist unverified: ADR-0024 lets anyone register it (a user row
  // with no password) before a deploy runs the seed. Adding the credential below would then
  // produce an admin that `requireEmailVerification` answers with 403 EMAIL_NOT_VERIFIED, so
  // verify it here as the fresh branch does — the operator owns the SEED_*ADMIN_EMAIL address.
  const verifiedNow = !created && !existing.emailVerified;
  if (verifiedNow) {
    await tx.update(user).set({ emailVerified: true, updatedAt: now }).where(eq(user.id, userId));
  }

  const [credential] = await tx
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, CREDENTIAL_PROVIDER)));
  if (!credential) {
    await tx.insert(account).values({
      id: randomUUID(),
      accountId: userId,
      providerId: CREDENTIAL_PROVIDER,
      userId,
      password: await hashPassword(input.password),
      createdAt: now,
      updatedAt: now,
    });
  }

  const [profile] = await tx
    .select({ role: profiles.role })
    .from(profiles)
    .where(eq(profiles.userId, userId))
    .for('update', { noWait: true });
  if (!profile) {
    throw new Error('[db:seed] the "user" trigger did not create a profile (run db:migrate)');
  }
  const locked = await lockAccountOrders(tx, userId, { wait: 'nowait' });
  const filledMarketCount = await countFilledMarkets(tx, userId);
  const at = await adminRoleChangeTimestamp(tx, 'admin_grant');
  const cancelled = await cancelLockedOrders(tx, locked, { reason: 'admin_role', at });
  await tx
    .update(profiles)
    .set({ role: 'admin', updatedAt: at })
    .where(eq(profiles.userId, userId));
  await tx.insert(adminActions).values({
    adminId: userId,
    type: 'admin_grant',
    targetType: 'user',
    targetId: userId,
    payload: {
      reason: SEED_ADMIN_GRANT_REASON,
      tradeEffects: {
        filledMarketCount,
        cancelledOrderCount: cancelled.cancelled.length,
        heldOrderCount: cancelled.held.length,
      },
      cancelledOrderIds: cancelled.cancelled.map((order) => order.id),
      heldOrderIds: cancelled.held.map((order) => order.id),
    },
    createdAt: at,
  });

  // The trigger created the user ledger account and its balance, at 0 (migration 0060) — like
  // every person's account. Never touched: a balance changes only with its ledger event (PLAN
  // 0.2, `recordLedgerEntry`), and a missing row is a broken account for the ledger audit to
  // report, not something the seed papers over.
  const [balance] = await tx
    .select({ userId: balances.userId })
    .from(balances)
    .where(eq(balances.userId, userId));
  if (!balance) {
    throw new Error('[db:seed] the "user" trigger did not create a balance (run db:migrate)');
  }

  console.log(
    `[db:seed] admin ${email}: ${created ? 'created' : 'promoted'}` +
      ` (role=admin, admin_grant recorded, credential ${credential ? 'kept' : 'created'}${verifiedNow ? ', verified' : ''})`,
  );
  return userId;
}

/**
 * The bootstrap admins (PLAN 10.5, #171): only while NO account holds the admin role, the first
 * from SEED_ADMIN_* and, when given, a second from SEED_SECOND_ADMIN_* (each pair both or neither,
 * the second only with the first and a different email, all checked before anything is seeded,
 * `adminPair`) — the two-person rule needs two distinct admins in every
 * environment (owner decision 2026-10-13). Once any admin exists the seed creates and promotes
 * nobody: admins come and go on the admin screen (`POST /admin/admins`, `…/revoke`), and a
 * revoked account is never promoted again.
 *
 * The one exception to the grant rule of the admin screen (a verified email AND a completed
 * SMS verification of the phone, ADR-0070): nobody exists yet who could grant, so the seed
 * promotes accounts it verifies the email of itself and whose phone nobody verified — they verify
 * it at their first sign-in, the onboarding gate covers /admin too. Each grant is recorded like
 * any other (`admin_grant`, actor the account itself, reason SEED_ADMIN_GRANT_REASON). Re-running
 * never resets a password.
 *
 * Returns the first admin's id when that account holds the role now: the `created_by` and event
 * actor of the seed markets.
 */
async function seedAdmins(
  db: Db,
  first: AdminInput,
  second: AdminInput | undefined,
): Promise<string | undefined> {
  return withTransactionRetry(db, async (tx) => {
    await lockSeed(tx);
    // After the seed lock, like every taker of both: the admin screen's grants and revokes hold
    // this one too, so "no admin yet" stays true until this commits.
    await tryLockAdminRoles(tx);
    const [anyAdmin] = await tx
      .select({ userId: profiles.userId })
      .from(profiles)
      .where(eq(profiles.role, 'admin'))
      .limit(1);

    if (!anyAdmin) {
      // One instant per grant, the second strictly after the first, so the history lists them
      // in the order they were made.
      const firstId = await seedOneAdmin(tx, first);
      if (second) {
        await seedOneAdmin(tx, second);
      } else {
        console.log(
          '[db:seed] SEED_SECOND_ADMIN_EMAIL / SEED_SECOND_ADMIN_PASSWORD not set: one admin only — a two-person approval needs a second (#171)',
        );
      }
      return firstId;
    }

    console.log('[db:seed] admins: an admin exists already, nobody created or promoted (#171)');
    const [seeded] = await tx
      .select({ id: user.id, role: profiles.role })
      .from(user)
      .innerJoin(profiles, eq(profiles.userId, user.id))
      .where(eq(user.email, first.email));
    return seeded?.role === 'admin' ? seeded.id : undefined;
  });
}

/**
 * How close a seeded market's cutoff may come before `db:seed` starts asking for fresh copy.
 * Two weeks: long enough that a warning is actionable (new copy needs an owner decision on the
 * subject, Q-M3-4), short enough that it is not shouting for most of the fixture's life.
 */
const SEED_CLOSE_SOON_DAYS = 14;
const SEED_CLOSE_SOON_MS = SEED_CLOSE_SOON_DAYS * 24 * 60 * 60 * 1_000;

/** Whether the market has any `market_tags` row: a set the seed or an admin gave it. */
async function hasTags(tx: Tx, marketId: string): Promise<boolean> {
  const [row] = await tx
    .select({ marketId: marketTags.marketId })
    .from(marketTags)
    .where(eq(marketTags.marketId, marketId))
    .limit(1);
  return row !== undefined;
}

/** Whether any admin record of the market has `key` in its `after` snapshot. */
async function adminSnapshotHas(tx: Tx, marketId: string, key: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: adminActions.id })
    .from(adminActions)
    .where(
      and(
        eq(adminActions.targetType, 'market'),
        eq(adminActions.targetId, marketId),
        sql`${adminActions.payload} -> 'after' ? ${key}`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Whether an admin has set this market's tags since #17: every admin market record from #17 on
 * (`market_create`, `market_update`, the transitions) carries the tag names in its `after`
 * snapshot, an empty set too, so a draft an admin cleared on purpose has one. Records written
 * before #17 have no `tags` key — the market's tags were never anybody's choice.
 */
async function adminSetTags(tx: Tx, marketId: string): Promise<boolean> {
  return adminSnapshotHas(tx, marketId, 'tags');
}

/**
 * Whether an admin has set this market's rule items since #23 (ADR-0097): every admin market
 * record from #23 on carries them all in its `after` snapshot, blank ones too, `yesCondition`
 * among them — so a draft an admin emptied on purpose has one. Records written before #23 have no
 * such key: what they recorded was the old `rules` text, which migration 0050 dropped (D4).
 */
async function adminSetRuleItems(tx: Tx, marketId: string): Promise<boolean> {
  return adminSnapshotHas(tx, marketId, 'yesCondition');
}

/**
 * Whether a market's rule items (#23) are all blank, 배경 aside, and whether its 배경 is: what
 * migration 0050 left of a market made before #23 — `rules` and `resolution_source` dropped with
 * their text (D4), every new column at its default and no `market_sources` row. Any item written
 * since, by whoever, makes them not blank. 배경 is the `description` such a market already had.
 */
async function blankRuleItems(
  tx: Tx,
  marketId: string,
): Promise<{ items: boolean; description: boolean }> {
  const [row] = await tx
    .select({
      description: markets.description,
      yesCondition: markets.yesCondition,
      noCondition: markets.noCondition,
      eventDeadline: markets.eventDeadline,
      fallbackCondition: markets.fallbackCondition,
      longDelayDays: markets.longDelayDays,
      delayHandling: markets.delayHandling,
    })
    .from(markets)
    .where(eq(markets.id, marketId));
  const [source] = await tx
    .select({ priority: marketSources.priority })
    .from(marketSources)
    .where(eq(marketSources.marketId, marketId))
    .limit(1);
  const blank = (text: string | null | undefined) => (text ?? '').trim() === '';
  return {
    items:
      row !== undefined &&
      source === undefined &&
      blank(row.yesCondition) &&
      blank(row.noCondition) &&
      row.eventDeadline === null &&
      blank(row.fallbackCondition) &&
      row.longDelayDays === null &&
      blank(row.delayHandling),
    description: blank(row?.description),
  };
}

/**
 * Whether an admin has set this market's times since #22 (ADR-0098): every admin record that
 * snapshots the market (its making, an edit, a transition) from #22 on carries them all in its
 * `after`, null ones too, `scheduledJudgementAt` among them — so a draft an admin cleared them
 * on, or edited at all, has one. A related-market link (`market_link`, `market_unlink`) has no
 * snapshot and does not count. Records written before #22 have no such key: the market had no
 * time but its close.
 */
async function adminSetTimes(tx: Tx, marketId: string): Promise<boolean> {
  return adminSnapshotHas(tx, marketId, 'scheduledJudgementAt');
}

/** The time columns (#22) a market row is read with, to tell whether they are blank. */
const TIME_COLUMNS = {
  scheduledOpenAt: markets.scheduledOpenAt,
  scheduledAnnouncementAt: markets.scheduledAnnouncementAt,
  scheduledJudgementAt: markets.scheduledJudgementAt,
  judgementTimeZone: markets.judgementTimeZone,
};

/**
 * Whether a market's times (#22) are all blank: what migration 0051 left of a market made before
 * #22 — every new column null, nothing converted (D4). Any time written since, by whoever, the
 * zone alone included, makes them not blank.
 */
function blankTimes(row: { [K in keyof typeof TIME_COLUMNS]: unknown }): boolean {
  return (
    row.scheduledOpenAt === null &&
    row.scheduledAnnouncementAt === null &&
    row.scheduledJudgementAt === null &&
    row.judgementTimeZone === null
  );
}

/**
 * What `seedMarkets` did with one seed market, and the row the staleness report judges. A market
 * that existed may have been given the seed's tags (`tagged`, #17), its rule items (`ruled`, #23)
 * and its times (`timed`, #22), each on its own.
 */
type SeedMarketOutcome =
  | { kind: 'inserted'; status: MarketStatus; closeAt: Date }
  | { kind: 'in-use' }
  | {
      kind: 'existed';
      status: MarketStatus;
      closeAt: Date;
      tagged: boolean;
      ruled: boolean;
      timed: boolean;
    }
  | { kind: 'no-category' };

/**
 * Inserts the seed markets as drafts, one transaction per market under the seed lock: the market
 * row with its rule items and its times, its sources, its tags and its 'created' event, as the
 * admin create path writes them (M3 design 3.4; #17; #23; #22), so a crash never leaves a market
 * without its history or with half its tags or sources. Drafts, because a market is shown and
 * opens only once an admin has reviewed and approved it (N03 §2; #125; N07 §1 '승인을 받지 않은
 * 질문은 사용자에게 노출하거나 봇을 가동하지 않는다', M15-D15) — the seed never makes one public: since
 * ADR-0227 nothing promotes its drafts to 개장 예정 (ADR-0210's promotion is gone), and the display
 * list after it is inserted as drafts too (seed-display.ts). An admin approves them one at a time
 * or with the bulk tool (ADR-0213, widened to seed drafts). No price and no statistic: a market has
 * none before its first fill (N02 §5; #121's 0063 needs that). Runs after `seedAdmins`: the first
 * admin is `created_by` and the actor of the event.
 *
 * A missing slug is inserted only when `insert` (`seedMarketsInsertable`, read once by the CLI,
 * ADR-0227): a database that holds markets past the seed's drafts — the deployed site's — gets no
 * new seed market from a deploy's seed, only from a reset (RESET.md); each such slug is counted and
 * named once.
 *
 * One deliberate divergence from that path: `close_at` is an absolute instant (ADR-0027), and
 * `assertFutureCloseAt` refuses a past one on create while this writes it anyway, so a late-run
 * seed still gets all its drafts. Submitting such a draft for review is refused until an admin
 * moves its close time; the loop below says so on every run. The times keep the database's order
 * (migration 0051) all the same: the scheduled open is the run's database clock, floored to the
 * minute and kept before the close (`seedScheduledOpenAt`) — the one seed time relative to the run
 * — and the announcement, the scheduled judgement and the zone are the seed's (#22, ADR-0098).
 *
 * A market whose slug exists is never updated, with three exceptions, each on its own and on a
 * DRAFT only. An environment seeded by an older seed — a database #174's migration 0048 wiped and
 * seeded before #17, #23 and #22 deployed — would otherwise keep its 14 drafts without what the
 * open-items check asks for, and none could be submitted for review:
 * - Tags (#17 AC 9): a draft with no `market_tags` row whose tags no admin has set since #17
 *   (`adminSetTags`) gets the seed's tags. A market with any tag keeps its set, and a draft an
 *   admin cleared on purpose stays clear.
 * - Rule items (#23, ADR-0097): a draft whose rule items are all blank (`blankRuleItems`: what
 *   migration 0050 left of it), whose rule items no admin has set since #23 (`adminSetRuleItems`)
 *   and whose title is still the seed's, as stored, gets the seed's — its 배경 only when it has
 *   none, so the one it was seeded with stays. A draft with any item written keeps them all, one
 *   an admin emptied on purpose stays empty, and one an admin re-titled stays blank: the seed's
 *   items answer the seed's question, and a record from before #23 holds no rule item to tell.
 * - Times (#22, ADR-0098): a draft whose times are all blank (`blankTimes`: what migration 0051
 *   left of it), whose times no admin has set since #22 (`adminSetTimes`), whose title is still
 *   the seed's, and whose close and 사건 기한 — the latter as it stands after the rule fill — are
 *   the seed's, as stored, gets the seed's times. One an admin re-scheduled keeps its own: the
 *   seed's judgement answers the seed's close and deadline, and against a moved deadline it could
 *   break the database's order (`markets_deadline_by_judgement_check`), which would fail the
 *   deploy's seed. This is the fill an environment #23 reached gets: its drafts have their tags
 *   and rule items and no time.
 *
 * A market past the draft is left alone: after the open its tags change with a record and its
 * rule items and times by a supplement (#172 item 14, #80), and the seed writes none — nor on one
 * a seed before ADR-0227 promoted to 개장 예정 (ADR-0210), whose cleared scheduled open is never
 * filled again (a draft again after a withdraw or a 되돌리기, its other times keep it from
 * `blankTimes`). The market row is taken FOR UPDATE before its status, its title, its close, its
 * tags, its rule items and its times are read again, the lock the admin PATCH takes, so an admin
 * who writes it meanwhile wins. No record is written: what is filled is what a fresh seed would
 * have inserted with the market. The rule and time fills move `updated_at`, on the database
 * clock.
 *
 * A seed market is filed under the top-level category its slug names, one with no sub-category
 * (`seedMarketCategoryIds`, ADR-0231). One whose category is not there so — the database has an
 * older tree the seed did not replace (`seedCategories`), or an operator made the slug a
 * sub-category or gave it sub-categories — is skipped with a warning: like the categories, a
 * deploy's seed never fails on the operators' tree.
 */
async function seedMarkets(db: Db, adminId: string, insert: boolean): Promise<void> {
  const categoryIds = await seedMarketCategoryIds(db);

  // One read of the database clock for the staleness report below and for the scheduled open of
  // every market this run writes (`seedScheduledOpenAt`, #22); a re-run that inserts nothing
  // spends this single round trip rather than one per market.
  const reportedAt = await dbNow(db);

  const counts = {
    inserted: 0,
    existed: 0,
    tagged: 0,
    ruled: 0,
    timed: 0,
    'no-category': 0,
    'in-use': 0,
  };
  for (const seed of SEED_MARKETS) {
    // Its instants are dates and its tags the names the API would take (#17), as written.
    assertSeedMarketLiteral(seed);
    const closeAt = new Date(seed.closeAt);
    // Typed, not only its helper: the stats-writer guard pins `...times` by its text (#121).
    const times: MarketRowWrite = seedTimeColumns(seed, seedScheduledOpenAt(closeAt, reportedAt));
    const outcome = await db.transaction(async (tx): Promise<SeedMarketOutcome> => {
      await lockSeed(tx);
      const [existing] = await tx
        .select({
          id: markets.id,
          status: markets.status,
          closeAt: markets.closeAt,
          ...TIME_COLUMNS,
        })
        .from(markets)
        .where(eq(markets.slug, seed.slug));
      // Left as it is, status included: a re-seed never rewrites a market an admin has been
      // working with. Its status and close time are read back so the report below judges the
      // row that exists, not the literal in this file.
      if (existing) {
        const unchanged = {
          kind: 'existed',
          status: existing.status,
          closeAt: existing.closeAt,
          tagged: false,
          ruled: false,
          timed: false,
        } as const;
        // Only a draft is filled: a market that opened changes its tags with a record and its rule
        // items and times by a supplement (#172 item 14, #80), and the seed writes none.
        if (existing.status !== 'draft') return unchanged;
        if (
          (await hasTags(tx, existing.id)) &&
          !(await blankRuleItems(tx, existing.id)).items &&
          !blankTimes(existing)
        ) {
          return unchanged;
        }
        // A draft seeded before #17 (no tag at all), #23 (no rule item) or #22 (no time). Locked,
        // then read again, title and close included — an admin's PATCH or submission that committed
        // while this waited is the market's — and each filled on its own unless an admin has set
        // it since (cleared it on purpose, say): a draft seeded before all three needs all three.
        const [locked] = await tx
          .select({
            status: markets.status,
            closeAt: markets.closeAt,
            title: markets.title,
            eventDeadline: markets.eventDeadline,
            ...TIME_COLUMNS,
          })
          .from(markets)
          .where(eq(markets.id, existing.id))
          .for('update');
        if (locked?.status !== 'draft') {
          return locked
            ? { ...unchanged, status: locked.status, closeAt: locked.closeAt }
            : unchanged;
        }
        const row = { kind: 'existed', status: locked.status, closeAt: locked.closeAt } as const;
        const tagged = !(await hasTags(tx, existing.id)) && !(await adminSetTags(tx, existing.id));
        if (tagged) await insertSeedTags(tx, existing.id, seed.tags);
        const blank = await blankRuleItems(tx, existing.id);
        // The seed's items answer the seed's question: a draft an admin re-titled before #23 has
        // no record naming a rule item, so its title, compared as stored, is what tells it apart.
        const ruled =
          blank.items && locked.title === seed.title && !(await adminSetRuleItems(tx, existing.id));
        if (ruled) {
          await tx
            .update(markets)
            .set({
              ...seedRuleColumns(seed),
              ...(blank.description ? { description: seed.description } : {}),
              // The database clock, as every instant the seed leaves (ADR-0027), not the
              // runner's that `$onUpdate` would write.
              updatedAt: sql`clock_timestamp()`,
            })
            .where(eq(markets.id, existing.id));
          await insertSeedSources(tx, existing.id, seed);
        }
        // The seed's judgement answers the seed's close and 사건 기한: the deadline as it stands
        // now, the seed's when the rule fill above just wrote it (a draft seeded before #23).
        const eventDeadline = ruled ? new Date(seed.eventDeadline) : locked.eventDeadline;
        const timed =
          blankTimes(locked) &&
          locked.title === seed.title &&
          locked.closeAt.getTime() === closeAt.getTime() &&
          eventDeadline?.getTime() === Date.parse(seed.eventDeadline) &&
          !(await adminSetTimes(tx, existing.id));
        if (timed) {
          await tx
            .update(markets)
            .set({ ...times, updatedAt: sql`clock_timestamp()` })
            .where(eq(markets.id, existing.id));
        }
        return { ...row, tagged, ruled, timed };
      }

      // A database in use gets no new seed market (ADR-0227): only a fresh or reset one does.
      if (!insert) return { kind: 'in-use' };
      // `seedCategories` ran first: the seed's tree in an empty database, the operators' otherwise.
      const categoryId = categoryIds.get(seed.category);
      if (categoryId === undefined) return { kind: 'no-category' };

      const createdAt = await marketCreationTimestamp(tx);
      const [creator] = await tx
        .select({ role: profiles.role })
        .from(profiles)
        .where(eq(profiles.userId, adminId));
      if (creator?.role !== 'admin')
        throw new Error('[db:seed] market creator no longer holds the admin role');

      // `created_at`, `last_price` (NULL: no fill yet) and the statistics are column defaults.
      const [market] = await tx
        .insert(markets)
        .values({
          slug: seed.slug,
          title: seed.title,
          description: seed.description,
          ...seedRuleColumns(seed),
          // A seed draft is held to the open items as they stood before #400 (M15-D40, ADR-0221).
          legacyOpenItems: true,
          categoryId,
          status: 'draft',
          openAt: null,
          closeAt,
          ...times,
          createdBy: adminId,
          createdAt,
          updatedAt: createdAt,
        })
        .returning({ id: markets.id, status: markets.status });
      if (!market) throw new Error(`[db:seed] market ${seed.slug}: insert returned no row`);
      await insertSeedSources(tx, market.id, seed);
      await insertSeedTags(tx, market.id, seed.tags);
      const [created] = await tx
        .insert(marketEvents)
        .values({
          marketId: market.id,
          type: 'created',
          actorId: adminId,
          toStatus: 'draft',
          payload: { source: 'seed' },
          createdAt,
        })
        .returning({ id: marketEvents.id });
      // The status key every transition writes (M5): the 'created' event is what put the row in
      // `draft`, so a `market:status` a client compares this row against orders after it.
      await tx
        .update(markets)
        .set({ statusEventId: created?.id ?? null, updatedAt: createdAt })
        .where(eq(markets.id, market.id));
      return { kind: 'inserted', status: market.status, closeAt };
    });
    counts[outcome.kind]++;
    if (outcome.kind === 'in-use') {
      console.log(
        `[db:seed] market ${seed.slug}: not inserted — the database holds markets past the seed's drafts (ADR-0227: new seed markets come with a fresh database or a reset)`,
      );
      continue;
    }
    if (outcome.kind === 'no-category') {
      console.warn(
        `[db:seed] market ${seed.slug}: not seeded — its category "${seed.category}" is not in the tree as a top-level category with no sub-category; the tree is the operators' (관리자 → 카테고리)`,
      );
      continue;
    }
    if (outcome.kind === 'inserted') {
      console.log(`[db:seed] market ${seed.slug}: created`);
    } else {
      if (outcome.tagged) counts.tagged++;
      if (outcome.ruled) counts.ruled++;
      if (outcome.timed) counts.timed++;
      const given = [
        ...(outcome.tagged ? ['tags (it had none)'] : []),
        ...(outcome.ruled ? ['rule items (they were blank)'] : []),
        ...(outcome.timed ? ['times (they were blank)'] : []),
      ];
      // "a", "a and b", "a, b and c".
      const listed = [given.slice(0, -1).join(', '), given.at(-1)].filter(Boolean).join(' and ');
      console.log(
        `[db:seed] market ${seed.slug}: already exists${
          given.length > 0 ? `, given the seed's ${listed}` : ''
        }`,
      );
    }
    // Every run, not only the one that inserts: the cutoffs are absolute, so an environment
    // seeded before one passes reaches the same state without the seed doing anything — and
    // that is the larger half. Against the row's own close time, so an admin who pushed it
    // forward (the copy refresh Q-M3-4 describes) is not nagged about a market they fixed. A
    // market not yet open — a draft, or one in review or scheduled (#78, #21) — or an open or a
    // paused one (#114: the close comes on schedule while PAUSED) has a close time still ahead of
    // it to care about.
    const trading = ['open', 'paused'].includes(outcome.status);
    if (!trading && !['draft', 'review', 'scheduled'].includes(outcome.status)) continue;
    const remainingMs = outcome.closeAt.getTime() - reportedAt.getTime();
    if (remainingMs <= 0 && outcome.status === 'draft') {
      // Seeded as written rather than skipped: skipping would make the fixture's size a
      // function of the calendar (every cutoff is a fixed date, the last on 2027-03-31, so a
      // fresh seed run after it would insert nothing at all). Submitting it for review (#78) is refused until an admin
      // moves the close time (관리자 → 시장 상세 → 수정). The real fix is fresh copy (Q-M3-4),
      // under a new slug — which, since ADR-0227, a database reaches only through a reset (#149):
      // the seed inserts no seed market into one holding markets past its drafts.
      console.warn(
        `[db:seed] market ${seed.slug}: closeAt ${seed.closeAt} is already past — it cannot be submitted for review until its close time is moved forward (관리자 → 시장 상세 → 수정); refresh the seed copy`,
      );
    } else if (remainingMs <= 0 && !trading) {
      // Submitted, or approved, before its cutoff passed. The approval refuses a passed close
      // (#78) and the open never opens one (#21, ADR-0100), so it stays where it is — a
      // scheduled one public as 개장 예정 — until an admin sends it back to a draft and moves the
      // close there (ADR-0093 decision 2 #172 item 6).
      console.warn(
        `[db:seed] market ${seed.slug}: closeAt ${seed.closeAt} is already past — send it back to a draft and move its close (관리자 → 시장 상세 → 초안으로 되돌리기); refresh the seed copy`,
      );
    } else if (remainingMs <= 0) {
      // It opened — approved, then opened at its scheduled open (#21) — and its cutoff has since
      // passed: the worker's per-minute `market.close` scan closes it (PLAN 5.5, M5), paused or
      // not (#114, ADR-0093 decision 1 #173 item 3). No admin closes a market by hand any more: it
      // ends at its close, or earlier by a pause and an early close another admin approves.
      console.warn(
        `[db:seed] market ${seed.slug}: closeAt ${seed.closeAt} is already past — the worker's market.close scan will close it within a minute, paused or not (it ends at its close, or earlier by 거래 일시 중단 and an approved 조기 마감); refresh the seed copy`,
      );
    } else if (remainingMs <= SEED_CLOSE_SOON_MS) {
      // The M6 half of the same mechanism. The warnings above only fire once the fixture is
      // already broken — a developer who clones the repo that week gets markets that cannot
      // open and no idea it was foreseeable. This one fires while it can still be acted on,
      // and it is the same signal at a different distance, so refreshing the copy silences all.
      console.warn(
        `[db:seed] market ${seed.slug}: closeAt ${seed.closeAt} is within ${String(
          SEED_CLOSE_SOON_DAYS,
        )} days — refresh the seed copy (Q-M3-4) before the fixture expires`,
      );
    }
  }
  console.log(
    `[db:seed] markets: ${String(counts.inserted)} inserted, ${String(
      counts.existed,
    )} already existed (${String(counts.tagged)} of them given the seed's tags, ${String(
      counts.ruled,
    )} the seed's rule items, ${String(counts.timed)} the seed's times), ${String(
      counts['no-category'],
    )} skipped (category not in the tree), ${String(
      counts['in-use'],
    )} not inserted (the database holds markets past the seed's drafts)`,
  );
}

loadRootEnv();

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('[db:seed] DATABASE_URL is not set (copy .env.example to .env)');
  process.exit(1);
}
/** A configuration the seed refuses: said once on stderr, before anything is seeded. */
function configError(message: string): never {
  console.error(`[db:seed] ${message}`);
  process.exit(1);
}

/**
 * One SEED_*ADMIN_* pair: both values or neither, whitespace alone counting as empty — terraform's
 * validation reads seed_*admin_* the same way, and this catches a local .env or any other direct
 * run. One without the other is an admin someone meant to configure: seeding without it would
 * leave the environment with fewer admins than meant (none, or no two-person approval, #171), so
 * nothing is seeded. The password length is checked here too, and the email lower-cased the way
 * better-auth does on sign-up and sign-in.
 */
function adminPair(emailVariable: string, passwordVariable: string): AdminInput | undefined {
  const email = process.env[emailVariable] ?? '';
  const password = process.env[passwordVariable] ?? '';
  const hasEmail = email.trim() !== '';
  if (hasEmail !== (password.trim() !== '')) {
    configError(
      `${hasEmail ? passwordVariable : emailVariable} is empty: set both ${emailVariable} and ${passwordVariable}, or neither (#171)`,
    );
  }
  if (!hasEmail) return undefined;
  // An address on the service's own unroutable domain signs in nowhere — and the 운영 마켓메이커's
  // (#115), which is one, is never an admin (ADR-0108): the seed promotes none.
  if (isNoEmailAddress(email.trim())) {
    configError(`${emailVariable} must be an address mail reaches, not one on ${NO_EMAIL_DOMAIN}`);
  }
  if (password.length < 8 || password.length > 128) {
    configError(`${passwordVariable} must be 8-128 characters (better-auth defaults)`);
  }
  return { email: email.trim().toLowerCase(), password };
}

// Every admin setting is checked before the pool opens: a refused configuration seeds nothing.
const firstAdmin = adminPair('SEED_ADMIN_EMAIL', 'SEED_ADMIN_PASSWORD');
const secondAdmin = adminPair('SEED_SECOND_ADMIN_EMAIL', 'SEED_SECOND_ADMIN_PASSWORD');
// The second is the second of two: with no first, seedAdmins would not run, and the seed would
// end with no admin at all and the configured second skipped.
if (secondAdmin && !firstAdmin) {
  configError(
    'SEED_SECOND_ADMIN_* is set but SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD are not: set the first admin too, or neither (#171)',
  );
}
if (secondAdmin && secondAdmin.email === firstAdmin?.email) {
  configError('SEED_SECOND_ADMIN_EMAIL must differ from SEED_ADMIN_EMAIL');
}

const db = createDb(url, { max: 1, applicationName: 'buddha-seed' });
try {
  await seedCategories(db);
  await seedSources(db);
  await seedChargePackages(db);
  await seedMarketMakerAccount(db);
  await db.transaction((tx) => ensureAutomationAccount(tx));
  if (firstAdmin) {
    const adminId = await seedAdmins(db, firstAdmin, secondAdmin);
    if (adminId) {
      // ADR-0227 (M15-Q6 '재초기화 뒤부터'): read once, before either step inserts — a database in
      // use (the deployed site's 547 markets, ADR-0214) gets no new seed market from a deploy.
      const insert = await seedMarketsInsertable(db);
      if (!insert) {
        console.log(
          "[db:seed] markets: the database holds markets past the seed's drafts — no seed market is inserted, and none is changed but a draft's blank items (ADR-0227)",
        );
      }
      await seedMarkets(db, adminId, insert);
      // The display list (ADR-0210, ADR-0211), as drafts since ADR-0227: nothing the seed inserts
      // is public before an admin approves it (M15-D15). Off only for seed.test.ts, which sets the
      // switch on its child alone (`seedSpawnOptions`): every deploy, reset and CI run keeps it.
      if (process.env.SEED_TEST_SKIP_DISPLAY_MARKETS !== '1') {
        await seedDisplayMarkets(db, adminId, undefined, { insert });
      }
    } else {
      console.log('[db:seed] markets skipped (the SEED_ADMIN_EMAIL account is not an admin)');
    }
  } else {
    console.log('[db:seed] SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD not set: admin skipped');
    console.log('[db:seed] markets skipped (no admin)');
  }
} finally {
  await closeDb(db);
}
