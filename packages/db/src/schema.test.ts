import { randomUUID } from 'node:crypto';
import {
  ACCOUNT_RESTRICTION_APPROVAL_KINDS,
  ACCOUNT_RESTRICTION_REASONS,
  ACCOUNT_TYPES,
  APPROVAL_STATUSES,
  CONSENT_ITEMS,
  FILL_KINDS,
  ORDER_CANCEL_REASONS,
  ORDER_REJECT_REASONS,
  ORDER_STATUSES,
  NICKNAME_HOLD_DAYS,
  NOTICE_PIN_LIMIT,
  NOTIFICATION_CATEGORIES,
  LEDGER_ENTRY_TYPES,
  ONE_ADMIN_APPROVAL_KINDS,
  PUBLIC_ID_PATTERN,
  MARKET_CANCEL_APPROVAL_KIND,
  MARKET_JUDGEMENT_APPROVAL_KIND,
  MARKET_JUDGEMENT_COMPENSATION_APPROVAL_KIND,
  MARKET_JUDGEMENT_INCIDENT_APPROVAL_KIND,
  MARKET_MAKER_CONTROL_KIND,
  MARKET_MAKER_OPERATION_KIND,
  MARKET_PAUSE_DECISION_APPROVAL_KIND,
  MARKET_RESULTS,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_REVIEW_CHECKLIST,
  MARKET_REVIEW_REQUEST_REASON,
  MARKET_SOURCE_MAX,
  MARKET_SOURCE_URL_MAX,
  MARKET_STATUSES,
  MARKET_SUPPLEMENT_APPROVAL_KIND,
  OUTCOMES,
  MODERATION_REASONS,
  PRICE_TICK_TRIGGERS,
  PROPOSAL_REJECTION_REASONS,
  PROPOSAL_STATUSES,
  RECONCILIATION_CORRECTION_APPROVAL_KIND,
  RECONCILIATION_RECOVERY_APPROVAL_KIND,
  RELEASE_SETTING_CHANGE_APPROVAL_KIND,
  RELEASE_SETTING_STATUSES,
  REPORT_REASONS,
  REPORT_STATUSES,
  REPORT_TARGET_TYPES,
  RULE_VERSION_ITEMS,
  SIGNUP_ALLOWLIST_CLEAR_APPROVAL_KIND,
  TREASURY_ISSUE_APPROVAL_KIND,
  DEFAULT_JUDGEMENT_TIME_ZONE,
  closedAccountEmail,
  currentConsentVersion,
  isHumanAccountType,
  missingOpenItems,
  missingRuleItems,
  missingTimeItems,
  nicknameSchema,
  releaseSettingChangeBodySchema,
  releaseSettingChangePayloadSchema,
  timeRuleViolations,
  type MarketRuleItems,
  type TimeOrderRule,
  type TimeRuleInput,
} from '@buddha/shared';
import { TransactionRollbackError, and, eq, inArray, isNull, lt, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  account,
  adminActions,
  approvalRequests,
  auditFailures,
  balances,
  categories,
  commentLikes,
  consentRecords,
  fills,
  ledgerAccounts,
  ledgerEntries,
  linkFlags,
  linkUses,
  marketDisputes,
  marketEvents,
  marketJudgementDelays,
  marketJudgements,
  marketLinks,
  marketNews,
  marketPauses,
  marketProposals,
  marketRuleVersions,
  marketSearchTerms,
  marketSearches,
  marketSettlementSteps,
  marketSources,
  marketTags,
  marketWatchEvents,
  marketWatches,
  markets,
  mediaDeletions,
  mediaObjects,
  moderationActions,
  nicknameHolds,
  noticeImages,
  noticeRevisions,
  notices,
  notificationInboxes,
  notificationKeys,
  notifications,
  orders,
  paymentEvents,
  payments,
  phoneVerificationCodes,
  phoneVerificationRefusedSends,
  phoneVerifications,
  positions,
  postCommentCounts,
  postCommentRevisions,
  postComments,
  postImages,
  postLikes,
  postRevisions,
  posts,
  profileInterestCategories,
  profileItemRemovals,
  profiles,
  releaseSettings,
  reports,
  restrictionEndChanges,
  retentionPurges,
  session,
  startGrantNumbers,
  startGrants,
  tags,
  themeMarkets,
  themeNotices,
  themes,
  user,
  verification,
  writeLimitEvents,
} from './schema/index.js';
import { isHumanAccountSql, isHumanAccountTypeSql } from './account-types.js';
import { closeDb, createDb } from './client.js';
import { dueProvisionalMarkets, setCorrectionPending } from './market-judgement.js';
import { openScheduledMarket } from './market-open.js';
import { prepareMarketMakerOpening } from './test/ledger.js';
import { allowRuleSupplement } from './market-rules-content.js';
import { storedReleaseSettingValue } from './release-settings.js';
import { createOrder } from './test/orders.js';
import {
  closeAccount,
  completeOnboarding,
  createApprovalRequest,
  createCategory,
  createConsents,
  createCorrectedMarket,
  createCorrectionRequest,
  createDispute,
  createFill,
  createMarket,
  createMarketInReview,
  createMarketLink,
  createMarketMakerAccount,
  createMarketNews,
  createOpenedMarket,
  createComment,
  createCommentLike,
  createLinkFlag,
  createLinkUse,
  createMedia,
  createModerationAction,
  createNotice,
  createPhoneVerification,
  createPost,
  createPostLike,
  createPosition,
  createProfileImage,
  createProposal,
  createProvisionalMarket,
  createReport,
  createScheduledMarket,
  createSearch,
  createSettlementStep,
  createStartGrant,
  createTheme,
  createThemeMarket,
  createThemeNotice,
  createUser,
  createWatch,
  createWriteLimitEvent,
  randomPhoneHash,
} from './test/factories.js';
import { connectTestDb, hasTestDb, testDbUrls, type TestDb } from './test/harness.js';
import { ledgerOf } from './test/ledger.js';
import { createTestNotification } from './test/notifications.js';
import { createVisit, readVisits } from './test/visits.js';
import {
  hasStandingConsent,
  isNicknameHeld,
  lockNicknames,
  missingOnboardingStepsOf,
  newestConsentRowsOf,
  readOnboarding,
} from './onboarding.js';
import { isPhoneVerified } from './phone-verification.js';
import {
  cancelStartGrant,
  payStartGrant,
  pendingStartGrantIds,
  recordStartGrant,
  startGrantHoldsNumber,
} from './start-grants.js';
import { recordLedgerEntry, type LedgerEntryInput } from './ledger.js';
import { clockTimestamp, lockAdminRoles, lockMarket } from './tx-helpers.js';

/**
 * Postgres SQLSTATE. drizzle-orm 0.45 wraps driver errors in DrizzleQueryError and keeps the
 * node-postgres error (with `.code`) in `cause`; `db.execute` throws it bare.
 */
function sqlState(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } } | null;
  return e?.cause?.code ?? e?.code;
}

/** The constraint or index a 23505 names (node-postgres `error.constraint`). */
function sqlConstraint(error: unknown): string | undefined {
  const e = error as { constraint?: string; cause?: { constraint?: string } } | null;
  return e?.cause?.constraint ?? e?.constraint;
}

/**
 * The ON DELETE action (`pg_constraint.confdeltype`: 'r' restrict, 'c' cascade, 'n' set null) of
 * each named foreign key. A test of a table's RESTRICT on `user` reads it here rather than from a
 * refused `DELETE FROM "user"`: since 0060 every person has a `ledger_accounts` row that RESTRICTs
 * that delete on its own (#116, ADR-0109), so the refusal no longer says which key refused it.
 */
async function deleteActions(
  db: TestDb['db'],
  ...names: string[]
): Promise<Record<string, string>> {
  const { rows } = await db.execute<{ name: string; action: string }>(sql`
    SELECT conname AS name, confdeltype AS action FROM pg_constraint
    WHERE contype = 'f' AND conname IN ${names}`);
  return Object.fromEntries(rows.map((row) => [row.name, row.action]));
}

/** The Postgres message (a trigger's RAISE), wrapped or bare like `sqlState`. */
function errorMessage(error: unknown): string {
  const e = error as { message?: string; cause?: { message?: string } } | null;
  return e?.cause?.message ?? e?.message ?? '';
}

/** A refusal's SQLSTATE and constraint, from a write expected to fail. */
async function refusal(write: Promise<unknown>) {
  const error = await write.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  return { state: sqlState(error), constraint: sqlConstraint(error) };
}

/**
 * ANALYZE as the owner (buddha_app may not), for a test that reads a plan: the planner then costs
 * the rows the test wrote, not whatever an autoanalyze saw while an earlier file ran — on those
 * statistics a plan test once read another index (a `type` estimated at one row).
 */
async function analyze(table: string) {
  const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
  try {
    await owner.execute(sql.raw(`ANALYZE ${table}`));
  } finally {
    await closeDb(owner);
  }
}

describe.skipIf(!hasTestDb())('schema (integration, docker test profile)', () => {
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

  it('inserting a user row creates profile + balance through the trigger (PLAN 10.4)', async () => {
    await t.db.insert(user).values({ id: 'u-trigger', name: 'x', email: 'trigger@test.local' });
    const profile = await t.db.query.profiles.findFirst({
      where: eq(profiles.userId, 'u-trigger'),
    });
    const balance = await t.db.query.balances.findFirst({
      where: eq(balances.userId, 'u-trigger'),
    });
    // The #14 prefix (ADR-0052); the whole nickname passes the rule users are held to.
    expect(profile?.nickname).toMatch(/^user_[23456789A-HJ-NP-Z]{4}$/);
    expect(nicknameSchema.safeParse(profile?.nickname).success).toBe(true);
    expect(profile?.role).toBe('user');
    // Migration 0031 (#70): creating an account grants nothing — a zero balance and no ledger
    // entry, whatever the sign-up path. The start Coin comes from the start grant. The balance is
    // the person's own user ledger account's (#116, migration 0060), born with it.
    expect(balance?.availableCoin).toBe(0n);
    expect(balance?.lockedCoin).toBe(0n);
    const own = await t.db
      .select()
      .from(ledgerAccounts)
      .where(eq(ledgerAccounts.ownerId, 'u-trigger'));
    expect(own).toEqual([expect.objectContaining({ kind: 'user', marketId: null })]);
    expect(balance?.accountId).toBe(own[0]!.id);
    expect(await ledgerOf(t.db, 'u-trigger')).toEqual([]);
  });

  it('createUser applies nickname/role/balance and keeps the ledger invariant', async () => {
    const {
      user: u,
      profile,
      balance,
    } = await createUser(t.db, {
      nickname: '팩토리유저',
      role: 'admin',
      balanceCoin: 10_000n,
    });
    expect(profile.userId).toBe(u.id);
    expect(profile.nickname).toBe('팩토리유저');
    expect(profile.role).toBe('admin');
    expect(balance.availableCoin).toBe(10_000n);
    expect(balance.lockedCoin).toBe(0n);
    // Paid as its start grant, the one way Coin comes to a new account (#116): one START_GRANT.
    expect(
      (await ledgerOf(t.db, u.id)).map((e) => [e.type, e.amountCoin, e.balanceAfterCoin]),
    ).toEqual([['START_GRANT', 10_000n, 10_000n]]);
  });

  it('round-trips bigint amounts beyond 2^53 exactly', async () => {
    const big = 2n ** 53n + 1n;
    const { user: u } = await createUser(t.db, { balanceCoin: big });
    const row = await t.db.query.balances.findFirst({ where: eq(balances.userId, u.id) });
    expect(row?.availableCoin).toBe(big);
  });

  it('rejects negative balances via CHECK', async () => {
    const { user: u } = await createUser(t.db);
    // A lock move (the total kept, so migration 0060's ledger guards let it through) past 0.
    await expect(
      t.db
        .update(balances)
        .set({ availableCoin: -1n, lockedCoin: 1n })
        .where(eq(balances.userId, u.id)),
    ).rejects.toSatisfy((e) => sqlState(e) === '23514');
  });

  it('enforces unique nicknames, ignoring case (migration 0032, #57-6)', async () => {
    await createUser(t.db, { nickname: '중복닉' });
    await expect(createUser(t.db, { nickname: '중복닉' })).rejects.toSatisfy(
      (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'profiles_nickname_lower_unique',
    );
    await createUser(t.db, { nickname: 'Trader_Kim' });
    for (const variant of ['trader_kim', 'TRADER_KIM', 'Trader_Kim']) {
      await expect(createUser(t.db, { nickname: variant })).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'profiles_nickname_lower_unique',
      );
    }
    // The exact-case constraint it replaced is gone.
    const { rows } = await t.db.execute<{ name: string }>(sql`
      SELECT conname AS name FROM pg_constraint WHERE conname = 'profiles_nickname_unique'`);
    expect(rows).toEqual([]);
  });

  describe('the onboarding (migration 0032, #58)', () => {
    /** Runs `body` in a transaction that is rolled back, so a seeded random() replays. */
    async function rolledBack<T>(
      body: (tx: Parameters<Parameters<typeof t.db.transaction>[0]>[0]) => Promise<T>,
    ) {
      let result: T | undefined;
      await t.db
        .transaction(async (tx) => {
          result = await body(tx);
          tx.rollback();
        })
        .catch((error: unknown) => {
          if (!(error instanceof TransactionRollbackError)) throw error;
        });
      return result as T;
    }

    /** The auto nickname a new account gets with random() seeded so, plus a hold set up first. */
    async function autoNickname(seed: number, hold?: typeof nicknameHolds.$inferInsert) {
      return rolledBack(async (tx) => {
        if (hold) await tx.insert(nicknameHolds).values(hold);
        await tx.execute(sql`SELECT setseed(${seed})`);
        const id = randomUUID();
        await tx.insert(user).values({ id, name: 'x', email: `${id}@test.local` });
        const [row] = await tx
          .select({ nickname: profiles.nickname })
          .from(profiles)
          .where(eq(profiles.userId, id));
        // A new account is open: it has a nickname (only a closed one has none, #140).
        return row!.nickname!;
      });
    }

    it('gives no other account a nickname held less than 30 days, the auto one included', async () => {
      const seed = 0.4242;
      const first = await autoNickname(seed);
      // The same seed draws the same first candidate: replayed, it is the nickname again.
      expect(await autoNickname(seed)).toBe(first);
      const { user: other } = await createUser(t.db);
      const day = 24 * 60 * 60 * 1_000;
      // Held by another account (in any case) or by a withdrawn one: the generator draws again.
      for (const hold of [
        { nickname: first, userId: other.id, releasedAt: new Date(Date.now() - day) },
        { nickname: first.toLowerCase(), userId: other.id },
        { nickname: first, userId: null },
      ]) {
        const next = await autoNickname(seed, hold);
        expect(next).not.toBe(first);
        expect(next).toMatch(/^user_[23456789A-HJ-NP-Z]{4}$/);
      }
      // A hold past its 30 days holds nothing.
      expect(NICKNAME_HOLD_DAYS).toBe(30);
      expect(
        await autoNickname(seed, {
          nickname: first,
          userId: other.id,
          releasedAt: new Date(Date.now() - (NICKNAME_HOLD_DAYS * day + 60_000)),
        }),
      ).toBe(first);
    });

    it('holds a nickname from other accounts only, ignoring case, for 30 days', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      const day = 24 * 60 * 60 * 1_000;
      await t.db.insert(nicknameHolds).values([
        { nickname: 'Released_A', userId: a.id, releasedAt: new Date(Date.now() - 29 * day) },
        { nickname: 'old_one', userId: a.id, releasedAt: new Date(Date.now() - 31 * day) },
        { nickname: 'withdrawn', userId: null },
      ]);
      const held = (nickname: string, userId: string) =>
        t.db.transaction((tx) => isNicknameHeld(tx, nickname, userId));
      expect(await held('Released_A', b.id)).toBe(true);
      expect(await held('released_a', b.id)).toBe(true);
      // The account that gave it up may take it back.
      expect(await held('released_a', a.id)).toBe(false);
      expect(await held('old_one', b.id)).toBe(false);
      expect(await held('withdrawn', a.id)).toBe(true);
      expect(await held('never_used', b.id)).toBe(false);
    });

    it('locks a nickname ignoring case until the transaction ends', async () => {
      // pg_try_advisory_xact_lock on the key lock_nickname() takes: false while another holds it.
      const tryLock = (nickname: string) =>
        t.db.transaction(async (tx) => {
          const result = await tx.execute<{ locked: boolean }>(
            sql`SELECT pg_try_advisory_xact_lock(hashtext('buddha:nickname'), hashtext(lower(${nickname}))) AS locked`,
          );
          return result.rows[0]!.locked;
        });
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const lockTaken = new Promise<void>((resolve) => (locked = resolve));
      const holder = t.db.transaction(async (tx) => {
        await lockNicknames(tx, ['Foo_Bar', 'zeta', 'FOO_BAR']);
        locked();
        await released;
      });
      await lockTaken;
      expect(await tryLock('foo_bar')).toBe(false);
      expect(await tryLock('ZETA')).toBe(false);
      expect(await tryLock('other')).toBe(true);
      release();
      await holder;
      expect(await tryLock('foo_bar')).toBe(true);
    });

    it('makes the auto nickname’s generator wait on the lock of each candidate it draws', async () => {
      // The candidate a seeded sign-up draws first (replayed: the same seed draws it again).
      const seed = 0.1717;
      const first = await autoNickname(seed);
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const lockTaken = new Promise<void>((resolve) => (locked = resolve));
      // Whoever gives `first` up holds its lock until the hold it writes commits (a change).
      const holder = t.db.transaction(async (tx) => {
        await lockNicknames(tx, [first.toLowerCase()]);
        locked();
        await released;
      });
      await lockTaken;
      const id = randomUUID();
      const signUp = t.db.transaction(async (tx) => {
        await tx.execute(sql`SELECT setseed(${seed})`);
        await tx.insert(user).values({ id, name: 'x', email: `${id}@test.local` });
      });
      // The sign-up is parked on that lock (its trigger's `lock_nickname(candidate)`), not past it.
      const started = Date.now();
      for (;;) {
        const { rows } = await t.db.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM pg_stat_activity
           WHERE datname = current_database() AND pid <> pg_backend_pid()
             AND wait_event_type = 'Lock' AND wait_event = 'advisory'`);
        if ((rows[0]?.n ?? 0) > 0) break;
        if (Date.now() - started > 5_000) throw new Error('the sign-up never waited on the lock');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(
        await t.db.select({ id: profiles.userId }).from(profiles).where(eq(profiles.userId, id)),
      ).toEqual([]);
      release();
      await holder;
      await signUp;
      const [profile] = await t.db
        .select({ nickname: profiles.nickname })
        .from(profiles)
        .where(eq(profiles.userId, id));
      expect(profile?.nickname).toBe(first);
    });

    it('keeps consent records append-only, of the listed items, with their address and browser', async () => {
      const { user: u } = await createUser(t.db);
      const rows = await createConsents(t.db, {
        userId: u.id,
        marketing: true,
        clientIp: '2001:DB8::1',
        userAgent: 'Mozilla/5.0',
      });
      expect(rows.map((row) => [row.item, row.agreed])).toEqual(
        CONSENT_ITEMS.map((item) => [item, true]),
      );
      expect(rows[0]).toMatchObject({ clientIp: '2001:db8::1', userAgent: 'Mozilla/5.0' });
      await expect(
        t.db
          .update(consentRecords)
          .set({ agreed: false })
          .where(eq(consentRecords.id, rows[0]!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db
          .insert(consentRecords)
          .values({ userId: u.id, item: 'refund', version: 'v', agreed: true }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'consent_records_item_check',
      );
      // Kept past the account (restrict): a withdrawal keeps the user row (#140).
      expect(await deleteActions(t.db, 'consent_records_user_id_user_id_fk')).toEqual({
        consent_records_user_id_user_id_fk: 'r',
      });
      // DELETE stays for the retention work (#184).
      await t.db.delete(consentRecords).where(eq(consentRecords.userId, u.id));
      expect(await t.db.select().from(consentRecords)).toEqual([]);
    });

    it('keeps one pick per category and account, gone with the category or the account', async () => {
      const { user: u } = await createUser(t.db);
      const parent = await createCategory(t.db, { slug: 'interest-parent', nameKo: '상위' });
      const child = await createCategory(t.db, {
        slug: 'interest-child',
        nameKo: '하위',
        parentId: parent.id,
      });
      await t.db.insert(profileInterestCategories).values([
        { userId: u.id, categoryId: parent.id },
        { userId: u.id, categoryId: child.id },
      ]);
      await expect(
        t.db.insert(profileInterestCategories).values({ userId: u.id, categoryId: child.id }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23505');
      await t.db.delete(categories).where(eq(categories.id, child.id));
      expect(
        (await t.db.select().from(profileInterestCategories)).map((row) => row.categoryId),
      ).toEqual([parent.id]);
    });

    it('reads one newest row per item, however often an answer was changed', async () => {
      const { user: u } = await createUser(t.db);
      const { user: other } = await createUser(t.db);
      expect(await newestConsentRowsOf(t.db, u.id)).toEqual([]);
      await createConsents(t.db, { userId: u.id, versions: { terms: 'draft-1999-01-01' } });
      await createConsents(t.db, { userId: other.id, marketing: true });
      // The optional answer flipped many times over, then the terms agreed at the current version.
      await t.db.insert(consentRecords).values(
        Array.from({ length: 40 }, (_, index) => ({
          userId: u.id,
          item: 'marketing',
          version: currentConsentVersion('marketing'),
          agreed: index % 2 === 0,
        })),
      );
      await t.db.insert(consentRecords).values({
        userId: u.id,
        item: 'terms',
        version: currentConsentVersion('terms'),
        agreed: true,
      });
      const rows = await newestConsentRowsOf(t.db, u.id);
      // One row per item, oldest first — the account's own, the last of each.
      expect(rows.map((row) => [row.item, row.version, row.agreed])).toEqual([
        ['privacy', currentConsentVersion('privacy'), true],
        ['age', currentConsentVersion('age'), true],
        ['marketing', currentConsentVersion('marketing'), false],
        ['terms', currentConsentVersion('terms'), true],
      ]);
      expect(await hasStandingConsent(t.db, u.id)).toBe(true);
      expect((await readOnboarding(t.db, u.id))?.consents.map((c) => [c.item, c.agreed])).toEqual([
        ['terms', true],
        ['privacy', true],
        ['age', true],
        ['marketing', false],
      ]);
      // Each item is one lookup on the index, from the end of the account's entries of it (a table
      // this small would be scanned whole, so the planner is told not to).
      const plan = await t.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        const result = await tx.execute<{ 'QUERY PLAN': string }>(
          sql`EXPLAIN SELECT id FROM consent_records WHERE user_id = ${u.id} AND item = 'terms' ORDER BY id DESC LIMIT 1`,
        );
        return result.rows.map((row) => row['QUERY PLAN']).join('\n');
      });
      expect(plan).toMatch(/Index (Only )?Scan Backward using consent_records_user_id_item_id_idx/);
      expect(plan).not.toMatch(/Sort/);
    });

    it('reads the onboarding: consent, 본인확인, nickname and interests, in order', async () => {
      const { user: u } = await createUser(t.db);
      expect(await readOnboarding(t.db, 'nobody')).toBeNull();
      expect(await missingOnboardingStepsOf(t.db, 'nobody')).toEqual([
        'consent',
        'verification',
        'nickname',
      ]);
      expect(await readOnboarding(t.db, u.id)).toEqual({
        progress: { consent: false, verification: false, nickname: false, interests: false },
        consents: [],
      });
      expect(await hasStandingConsent(t.db, u.id)).toBe(false);
      // An answer from before a revision that asked again does not stand (an unknown version).
      await createConsents(t.db, { userId: u.id, versions: { terms: 'draft-1999-01-01' } });
      expect(await hasStandingConsent(t.db, u.id)).toBe(false);
      expect(await missingOnboardingStepsOf(t.db, u.id)).toEqual([
        'consent',
        'verification',
        'nickname',
      ]);
      await createConsents(t.db, { userId: u.id, marketing: true });
      expect(await hasStandingConsent(t.db, u.id)).toBe(true);
      const read = await readOnboarding(t.db, u.id);
      // The newest answer to each item, in CONSENT_ITEMS order.
      expect(read?.consents.map((c) => [c.item, c.agreed])).toEqual([
        ['terms', true],
        ['privacy', true],
        ['age', true],
        ['marketing', true],
      ]);
      expect(await missingOnboardingStepsOf(t.db, u.id)).toEqual(['verification', 'nickname']);
      await completeOnboarding(t.db, { userId: u.id });
      expect(await missingOnboardingStepsOf(t.db, u.id)).toEqual([]);
      expect((await readOnboarding(t.db, u.id))?.progress).toEqual({
        consent: true,
        verification: true,
        nickname: true,
        interests: false,
      });
    });
  });

  it('createMarket writes a market with no price before its first fill, and relations resolve', async () => {
    const category = await createCategory(t.db, { slug: 'economy', nameKo: '경제' });
    const market = await createMarket(t.db, { categoryId: category.id });
    expect(market.status).toBe('open');
    // N02 §5: no fill, no price — the direct AMM's initial probability is gone (#125).
    expect(market.lastPrice).toBeNull();
    expect(market.lastFillAt).toBeNull();
    expect(market.volumeCoin).toBe(0n);
    expect(market.tradeCount).toBe(0);
    expect(market.traderCount).toBe(0);
    expect(market).not.toHaveProperty('qYes');
    expect(market).not.toHaveProperty('mechanism');
    const withCategory = await t.db.query.markets.findFirst({
      where: eq(markets.id, market.id),
      with: { category: true, creator: { with: { profile: true } } },
    });
    expect(withCategory?.category.slug).toBe('economy');
    expect(withCategory?.creator.profile?.role).toBe('admin');
  });

  it('a watch and its event resolve their account and market, and both resolve them back (#89)', async () => {
    const { user: u } = await createUser(t.db);
    const market = await createMarket(t.db);
    await createWatch(t.db, { userId: u.id, marketId: market.id });
    const watch = await t.db.query.marketWatches.findFirst({
      where: eq(marketWatches.userId, u.id),
      with: { user: true, market: true },
    });
    expect(watch).toMatchObject({ user: { id: u.id }, market: { id: market.id } });
    const event = await t.db.query.marketWatchEvents.findFirst({
      where: eq(marketWatchEvents.userId, u.id),
      with: { user: true, market: true },
    });
    expect(event).toMatchObject({ action: 'watch', user: { id: u.id }, market: { id: market.id } });
    // The alerts (#54) and the measures (#151) read them from the market and from the account.
    const watchedMarket = await t.db.query.markets.findFirst({
      where: eq(markets.id, market.id),
      with: { watches: true, watchEvents: true },
    });
    expect(watchedMarket?.watches.map((row) => row.userId)).toEqual([u.id]);
    expect(watchedMarket?.watchEvents.map((row) => row.action)).toEqual(['watch']);
    const watcher = await t.db.query.user.findFirst({
      where: eq(user.id, u.id),
      with: { watches: true, watchEvents: true },
    });
    expect(watcher?.watches.map((row) => row.marketId)).toEqual([market.id]);
    expect(watcher?.watchEvents.map((row) => row.marketId)).toEqual([market.id]);
  });

  it('keeps a link once per unordered pair, never a market with itself, and reads it from both ends (#65)', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const [a, b] = [await createMarket(t.db), await createMarket(t.db)];
    const [low, high] = a.id < b.id ? [a, b] : [b, a];
    // Linked from the larger end, stored smaller first (`relatedMarketPair`): the CHECK and the
    // shared function agree on the order of two uuids.
    const link = await createMarketLink(t.db, {
      marketId: high.id,
      relatedMarketId: low.id,
      createdBy: admin,
    });
    expect(link).toMatchObject({ lowMarketId: low.id, highMarketId: high.id, createdBy: admin });
    // The same pair again — in either order — is the primary key's, and the reversed row is the
    // CHECK's: a pair cannot be written twice by spelling it the other way round.
    const insert = (lowMarketId: string, highMarketId: string) =>
      t.db.insert(marketLinks).values({ lowMarketId, highMarketId, createdBy: admin });
    const duplicate = await insert(low.id, high.id).catch((error: unknown) => error);
    expect(sqlState(duplicate)).toBe('23505');
    expect(sqlConstraint(duplicate)).toBe('market_links_low_market_id_high_market_id_pk');
    const reversed = await insert(high.id, low.id).catch((error: unknown) => error);
    expect(sqlState(reversed)).toBe('23514');
    expect(sqlConstraint(reversed)).toBe('market_links_order_check');
    const itself = await insert(a.id, a.id).catch((error: unknown) => error);
    expect(sqlConstraint(itself)).toBe('market_links_order_check');
    // A market's links are the rows where it is either end.
    const fromLow = await t.db.query.markets.findFirst({
      where: eq(markets.id, low.id),
      with: { linksAsLow: { with: { highMarket: true, creator: true } }, linksAsHigh: true },
    });
    expect(fromLow?.linksAsLow.map((row) => row.highMarket.id)).toEqual([high.id]);
    expect(fromLow?.linksAsLow[0]?.creator.id).toBe(admin);
    expect(fromLow?.linksAsHigh).toEqual([]);
    const fromHigh = await t.db.query.markets.findFirst({
      where: eq(markets.id, high.id),
      with: { linksAsHigh: { with: { lowMarket: true } } },
    });
    expect(fromHigh?.linksAsHigh.map((row) => row.lowMarket.id)).toEqual([low.id]);
    // Unlinking deletes the row: buddha_app keeps DELETE here (the history is admin_actions).
    const deleted = await t.db
      .delete(marketLinks)
      .where(eq(marketLinks.lowMarketId, low.id))
      .returning();
    expect(deleted).toHaveLength(1);
  });

  it('keeps a market’s news items with their CHECKs and RESTRICTs, deleted by buddha_app (#82)', async () => {
    // ADR-0184, migration 0086: one market per item, the four fields, the adding
    // admin and its times. The text CHECKs are a last line against blank text (the API's rule is
    // stricter), the address is http(s), and the publish time is never after the write.
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const market = await createMarket(t.db, { primarySource: null });
    const createdAt = new Date('2026-11-29T03:00:00.000Z');
    const item = await createMarketNews(t.db, { marketId: market.id, createdBy: admin, createdAt });
    expect(item).toMatchObject({
      marketId: market.id,
      title: '테스트 소식',
      sourceName: '예시 통신',
      sourceUrl: 'https://example.com/news/1',
      createdBy: admin,
      createdAt,
      editedAt: null,
    });
    // The factory's default: an hour before the entry, on the minute.
    expect(item.publishedAt).toEqual(new Date('2026-11-29T02:00:00.000Z'));
    const insert = (values: Partial<typeof marketNews.$inferInsert>) =>
      refusal(
        t.db.insert(marketNews).values({
          marketId: market.id,
          title: '제목',
          sourceName: '출처',
          sourceUrl: 'https://example.com',
          publishedAt: createdAt,
          createdBy: admin,
          createdAt,
          ...values,
        }),
      );
    for (const [values, constraint] of [
      // btrim takes spaces only: a tab or a line break is the API's refusal (one line).
      [{ title: '   ' }, 'market_news_title_check'],
      [{ title: '' }, 'market_news_title_check'],
      [{ sourceName: '  ' }, 'market_news_source_name_check'],
      [{ sourceUrl: 'ftp://example.com/x' }, 'market_news_source_url_check'],
      [{ sourceUrl: 'javascript:alert(1)' }, 'market_news_source_url_check'],
      [{ publishedAt: new Date(createdAt.getTime() + 1) }, 'market_news_published_at_check'],
      [
        {
          publishedAt: new Date(createdAt.getTime() + 2),
          editedAt: new Date(createdAt.getTime() + 1),
        },
        'market_news_published_at_check',
      ],
    ] as const) {
      expect(await insert(values), constraint).toEqual({ state: '23514', constraint });
    }
    // The address CHECK is case-blind like market_sources'; a publish time equal to the entry
    // holds, and one after the entry holds once an edit is later still.
    expect(await insert({ sourceUrl: 'HTTP://EXAMPLE.COM' })).toEqual({
      state: undefined,
      constraint: undefined,
    });
    expect(
      await insert({
        publishedAt: new Date(createdAt.getTime() + 1),
        editedAt: new Date(createdAt.getTime() + 1),
      }),
    ).toEqual({ state: undefined, constraint: undefined });
    // An edit that would leave the publish time after its own edit time is refused too.
    expect(
      await refusal(
        t.db
          .update(marketNews)
          .set({ publishedAt: new Date(createdAt.getTime() + 5), editedAt: createdAt })
          .where(eq(marketNews.id, item.id)),
      ),
    ).toEqual({ state: '23514', constraint: 'market_news_published_at_check' });
    // Varchar bounds: 100 code points of title, 500 of source name and address.
    expect(await insert({ title: '😀'.repeat(100) })).toEqual({
      state: undefined,
      constraint: undefined,
    });
    expect((await insert({ title: '가'.repeat(101) })).state).toBe('22001');
    expect((await insert({ sourceName: '가'.repeat(501) })).state).toBe('22001');
    // Both keys RESTRICT: a market and an admin are never deleted under an item.
    expect(await insert({ marketId: randomUUID() })).toEqual({
      state: '23503',
      constraint: 'market_news_market_id_markets_id_fk',
    });
    expect(await insert({ createdBy: 'no-such-admin' })).toEqual({
      state: '23503',
      constraint: 'market_news_created_by_user_id_fk',
    });
    expect(
      await deleteActions(
        t.db,
        'market_news_market_id_markets_id_fk',
        'market_news_created_by_user_id_fk',
      ),
    ).toEqual({
      market_news_market_id_markets_id_fk: 'r',
      market_news_created_by_user_id_fk: 'r',
    });
    // A delete removes the row (82-6): buddha_app keeps DELETE (the history is admin_actions).
    const deleted = await t.db
      .delete(marketNews)
      .where(eq(marketNews.marketId, market.id))
      .returning();
    expect(deleted).toHaveLength(4);
  });

  it('keeps a theme, its markets and its notices, a market in any number of themes (#81)', async () => {
    const admin = (await createUser(t.db, { role: 'admin' })).user.id;
    const [one, two] = [
      await createTheme(t.db, { createdBy: admin }),
      await createTheme(t.db, { createdBy: admin }),
    ];
    const market = await createMarket(t.db, { status: 'draft' });
    await createThemeMarket(t.db, { themeId: one.id, marketId: market.id, createdBy: admin });
    // The same market in a second theme: no cap and no exclusivity (ADR-0069 decision 4).
    await createThemeMarket(t.db, { themeId: two.id, marketId: market.id, createdBy: admin });
    const notice = await createThemeNotice(t.db, { themeId: one.id, createdBy: admin });
    // One row per (theme, market).
    const duplicate = await t.db
      .insert(themeMarkets)
      .values({ themeId: one.id, marketId: market.id, createdBy: admin })
      .catch((error: unknown) => error);
    expect(sqlState(duplicate)).toBe('23505');
    expect(sqlConstraint(duplicate)).toBe('theme_markets_theme_id_market_id_pk');
    // Relations both ways: the theme's markets and notices, the market's themes, the admin's.
    const theme = await t.db.query.themes.findFirst({
      where: eq(themes.id, one.id),
      with: { markets: { with: { market: true } }, notices: true, creator: true },
    });
    expect(theme?.markets.map((row) => row.market.id)).toEqual([market.id]);
    expect(theme?.notices.map((row) => row.id)).toEqual([notice.id]);
    expect(theme?.creator.id).toBe(admin);
    const inThemes = await t.db.query.markets.findFirst({
      where: eq(markets.id, market.id),
      with: { themeMarkets: { with: { theme: true } } },
    });
    expect(inThemes?.themeMarkets.map((row) => row.theme.id).sort()).toEqual(
      [one.id, two.id].sort(),
    );
    const maker = await t.db.query.user.findFirst({
      where: eq(user.id, admin),
      with: { themes: true, themeMarkets: true, themeNotices: true },
    });
    expect(maker?.themes).toHaveLength(2);
    expect(maker?.themeMarkets).toHaveLength(2);
    expect(maker?.themeNotices).toHaveLength(1);
  });

  it('refuses a theme whose period ends before it starts, keeps a one-day one, one slug per theme (#81)', async () => {
    const error = await createTheme(t.db, { startDate: '2026-10-20', endDate: '2026-10-19' }).catch(
      (caught: unknown) => caught,
    );
    expect(sqlState(error)).toBe('23514');
    expect(sqlConstraint(error)).toBe('themes_period_check');
    // Both days are in the period, so a theme of one day starts and ends on the same date.
    const oneDay = await createTheme(t.db, { startDate: '2026-10-20', endDate: '2026-10-20' });
    expect([oneDay.startDate, oneDay.endDate]).toEqual(['2026-10-20', '2026-10-20']);
    // The address is one theme's.
    const taken = await createTheme(t.db, { slug: oneDay.slug }).catch((caught: unknown) => caught);
    expect(sqlState(taken)).toBe('23505');
    expect(sqlConstraint(taken)).toBe('themes_slug_unique');
  });

  it('unpublishes a theme and hides a notice, never deletes either; unlinks a market (#81)', async () => {
    const theme = await createTheme(t.db, { publishedAt: new Date() });
    const notice = await createThemeNotice(t.db, { themeId: theme.id });
    const market = await createMarket(t.db);
    await createThemeMarket(t.db, { themeId: theme.id, marketId: market.id });
    // In place: the publish state and the notice's visibility are UPDATEs.
    await t.db.update(themes).set({ publishedAt: null }).where(eq(themes.id, theme.id));
    await t.db
      .update(themeNotices)
      .set({ hiddenAt: new Date() })
      .where(eq(themeNotices.id, notice.id));
    await expect(t.db.delete(themes).where(eq(themes.id, theme.id))).rejects.toSatisfy(
      (e) => sqlState(e) === '42501',
    );
    await expect(t.db.delete(themeNotices).where(eq(themeNotices.id, notice.id))).rejects.toSatisfy(
      (e) => sqlState(e) === '42501',
    );
    // Taking a market out deletes its row; the history is admin_actions.
    const removed = await t.db
      .delete(themeMarkets)
      .where(eq(themeMarkets.themeId, theme.id))
      .returning();
    expect(removed).toHaveLength(1);
  });

  describe('tags and the category tree (migration 0049, #17)', () => {
    it('keeps one tag per name, case ignored: name_key is lower(name), generated', async () => {
      // ADR-0093 decision 2 #172 item 2: two names that differ only in case are one tag, and the
      // tag keeps the spelling it was first made with (#17).
      const [ai] = await t.db.insert(tags).values({ name: 'AI' }).returning();
      expect(ai).toMatchObject({ name: 'AI', nameKey: 'ai' });
      expect(await refusal(t.db.insert(tags).values({ name: 'ai' }))).toEqual({
        state: '23505',
        constraint: 'tags_name_key_unique',
      });
      // The API's upsert: the second spelling links the first tag and changes nothing.
      const upserted = await t.db
        .insert(tags)
        .values({ name: 'Ai' })
        .onConflictDoNothing({ target: tags.nameKey })
        .returning();
      expect(upserted).toEqual([]);
      expect(await t.db.select().from(tags)).toEqual([ai]);
      // Hangul has no case: the key is the name.
      const [seoul] = await t.db.insert(tags).values({ name: '서울' }).returning();
      expect(seoul?.nameKey).toBe('서울');
      // The key is the database's, never the writer's.
      expect(
        (await refusal(t.db.execute(sql`INSERT INTO tags (name, name_key) VALUES ('KT', 'kt')`)))
          .state,
      ).toBe('428C9');
      // TAG_NAME_MAX characters, Hangul counted as one each (22001 past it).
      await t.db.insert(tags).values({ name: '가'.repeat(20) });
      expect((await refusal(t.db.insert(tags).values({ name: '나'.repeat(21) }))).state).toBe(
        '22001',
      );
    });

    it('holds a market at five tags, each once, in positions 1..5', async () => {
      // MARKET_TAGS_MAX whoever writes (ADR-0093 decision 2 #172 item 2): the CHECK bounds the
      // position and the market's positions are unique, so a sixth tag has nowhere to go.
      const market = await createMarket(t.db, { status: 'draft' });
      const made = await t.db
        .insert(tags)
        .values(['하나', '둘', '셋', '넷', '다섯', '여섯'].map((name) => ({ name })))
        .returning();
      const ids = made.map((row) => row.id);
      await t.db
        .insert(marketTags)
        .values(
          ids
            .slice(0, 5)
            .map((tagId, index) => ({ marketId: market.id, tagId, position: index + 1 })),
        );
      const link = (tagId: number, position: number, marketId = market.id) =>
        t.db.insert(marketTags).values({ marketId, tagId, position });
      for (const position of [6, 0, -1]) {
        expect(await refusal(link(ids[5]!, position)), String(position)).toEqual({
          state: '23514',
          constraint: 'market_tags_position_check',
        });
      }
      expect(await refusal(link(ids[5]!, 5))).toEqual({
        state: '23505',
        constraint: 'market_tags_market_id_position_unique',
      });
      // One tag once per market, whatever the position.
      await t.db
        .delete(marketTags)
        .where(and(eq(marketTags.marketId, market.id), eq(marketTags.position, 5)));
      expect(await refusal(link(ids[0]!, 5))).toEqual({
        state: '23505',
        constraint: 'market_tags_market_id_tag_id_pk',
      });
      // The bound is per market: another market takes the same tags and positions.
      const other = await createMarket(t.db, { status: 'draft' });
      await link(ids[0]!, 1, other.id);
      // Relations both ways: a market's tags in order, a tag's markets.
      const withTags = await t.db.query.markets.findFirst({
        where: eq(markets.id, market.id),
        with: { tags: { with: { tag: true }, orderBy: (row, { asc }) => [asc(row.position)] } },
      });
      expect(withTags?.tags.map((row) => [row.position, row.tag.name])).toEqual([
        [1, '하나'],
        [2, '둘'],
        [3, '셋'],
        [4, '넷'],
      ]);
      const first = await t.db.query.tags.findFirst({
        where: eq(tags.id, ids[0]!),
        with: { markets: { with: { market: true } } },
      });
      expect(first?.markets.map((row) => row.market.id).sort()).toEqual(
        [market.id, other.id].sort(),
      );
    });

    it('never renames or deletes a tag, and keeps a tag and a market while linked (RESTRICT)', async () => {
      const market = await createMarket(t.db, { status: 'draft' });
      const [tag] = await t.db.insert(tags).values({ name: '금리' }).returning();
      await t.db.insert(marketTags).values({ marketId: market.id, tagId: tag!.id, position: 1 });
      // buddha_app inserts and reads tags only (migration 0049): a tag keeps its first spelling.
      expect(
        (await refusal(t.db.update(tags).set({ name: '기준금리' }).where(eq(tags.id, tag!.id))))
          .state,
      ).toBe('42501');
      expect((await refusal(t.db.delete(tags).where(eq(tags.id, tag!.id)))).state).toBe('42501');
      // A linked market cannot go (markets are never deleted; this only backs that up).
      expect(await refusal(t.db.delete(markets).where(eq(markets.id, market.id)))).toEqual({
        state: '23503',
        constraint: 'market_tags_market_id_markets_id_fk',
      });
      // Nor a linked tag, even for the owner.
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        expect(await refusal(owner.delete(tags).where(eq(tags.id, tag!.id)))).toEqual({
          state: '23503',
          constraint: 'market_tags_tag_id_tags_id_fk',
        });
      } finally {
        await closeDb(owner);
      }
      const { rows: actions } = await t.db.execute<{ name: string; action: string }>(sql`
        SELECT conname AS name, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'market_tags'::regclass AND contype = 'f' ORDER BY conname`);
      expect(actions).toEqual([
        { name: 'market_tags_market_id_markets_id_fk', action: 'r' },
        { name: 'market_tags_tag_id_tags_id_fk', action: 'r' },
      ]);
      // An edit of a market's tags deletes its rows and inserts the new set.
      const removed = await t.db
        .delete(marketTags)
        .where(eq(marketTags.marketId, market.id))
        .returning();
      expect(removed).toHaveLength(1);
      expect(await t.db.select().from(tags)).toEqual([tag]);
    });

    it('gives no two siblings one name, the top level a group of its own', async () => {
      // categories_parent_name_ko_unique (#17): the pickers would show two the same. The key is
      // (coalesce(parent_id, 0), name_ko), so a top-level row and a sub-category may share one.
      const economy = await createCategory(t.db, { nameKo: '경제' });
      const culture = await createCategory(t.db, { nameKo: '문화' });
      const taken = { state: '23505', constraint: 'categories_parent_name_ko_unique' };
      expect(await refusal(createCategory(t.db, { nameKo: '경제' }))).toEqual(taken);
      const rates = await createCategory(t.db, { nameKo: '금리', parentId: economy.id });
      expect(await refusal(createCategory(t.db, { nameKo: '금리', parentId: economy.id }))).toEqual(
        taken,
      );
      // The same name under another parent, and at the top level.
      await createCategory(t.db, { nameKo: '금리', parentId: culture.id });
      await createCategory(t.db, { nameKo: '금리' });
      await createCategory(t.db, { nameKo: '경제', parentId: economy.id });
      // A rename into a sibling's name is refused too; a hidden sibling still holds its name.
      const prices = await createCategory(t.db, { nameKo: '물가', parentId: economy.id });
      expect(
        await refusal(
          t.db.update(categories).set({ nameKo: '금리' }).where(eq(categories.id, prices.id)),
        ),
      ).toEqual(taken);
      await t.db.update(categories).set({ isActive: false }).where(eq(categories.id, rates.id));
      expect(await refusal(createCategory(t.db, { nameKo: '금리', parentId: economy.id }))).toEqual(
        taken,
      );
    });
  });

  /** A market's rule items as the API reads them (ADR-0097): its row and its sources. */
  async function ruleItemsOf(marketId: string): Promise<MarketRuleItems> {
    const market = await t.db.query.markets.findFirst({
      where: eq(markets.id, marketId),
      with: { sources: { orderBy: (row, { asc }) => [asc(row.priority)] } },
    });
    const source = ({ name, url }: { name: string; url: string }) => ({ name, url });
    const primary = market!.sources.find((row) => row.priority === 0);
    return {
      description: market!.description,
      backgroundLinks: market!.backgroundLinks,
      yesExplanation: market!.yesExplanation,
      noExplanation: market!.noExplanation,
      yesCondition: market!.yesCondition,
      noCondition: market!.noCondition,
      eventDeadline: market!.eventDeadline?.toISOString() ?? null,
      primarySource: primary ? source(primary) : null,
      fallbackSources: market!.sources.filter((row) => row.priority > 0).map(source),
      fallbackCondition: market!.fallbackCondition,
      judgementAsOf: market!.judgementAsOf,
      longDelayDays: market!.longDelayDays,
      delayHandling: market!.delayHandling,
    };
  }

  describe('the rule items and market_sources (migration 0050, #23)', () => {
    /**
     * Every rule item a market made before #23 misses once 0050 ran: all but the fallbacks — #400's
     * and #401's among them unless the market is held to the open items as they stood (`legacy`,
     * M15-D40).
     */
    const ALL_MISSING = [
      'description',
      'backgroundLinks',
      'yesExplanation',
      'noExplanation',
      'yesCondition',
      'noCondition',
      'eventDeadline',
      'primarySource',
      'judgementAsOf',
      'longDelayDays',
      'delayHandling',
    ];
    const LEGACY_MISSING = ALL_MISSING.filter(
      (item) =>
        !['backgroundLinks', 'yesExplanation', 'noExplanation', 'judgementAsOf'].includes(item),
    );

    it('replaces rules and resolution_source with the items, blank until written (D4)', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'markets'
          AND column_name IN ('description', 'yes_condition', 'no_condition', 'event_deadline',
            'fallback_condition', 'long_delay_days', 'delay_handling', 'rules', 'resolution_source')
        ORDER BY ordinal_position`);
      // The old two are gone, text and all; 배경 stays as it was.
      expect(columns).toEqual([
        { column: 'description', type: 'text', nullable: 'YES', default: null },
        { column: 'yes_condition', type: 'text', nullable: 'NO', default: "''::text" },
        { column: 'no_condition', type: 'text', nullable: 'NO', default: "''::text" },
        {
          column: 'event_deadline',
          type: 'timestamp with time zone',
          nullable: 'YES',
          default: null,
        },
        { column: 'fallback_condition', type: 'text', nullable: 'NO', default: "''::text" },
        { column: 'long_delay_days', type: 'smallint', nullable: 'YES', default: null },
        { column: 'delay_handling', type: 'text', nullable: 'NO', default: "''::text" },
      ]);
      // A row written without them — as every market before #23 is after the migration — has
      // every item blank: missing to the open-items check, the empty fallback list aside ('없음').
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const category = await createCategory(t.db);
      await t.db.execute(sql`
        INSERT INTO markets (slug, title, category_id, close_at, created_by)
        VALUES ('before-23', '#23 전의 시장', ${category.id}, now() + interval '7 days', ${admin.id})`);
      const [bare] = await t.db.select().from(markets).where(eq(markets.slug, 'before-23'));
      expect(bare).toMatchObject({
        description: null,
        yesCondition: '',
        noCondition: '',
        eventDeadline: null,
        fallbackCondition: '',
        longDelayDays: null,
        delayHandling: '',
      });
      expect(bare).not.toHaveProperty('rules');
      expect(bare).not.toHaveProperty('resolutionSource');
      expect(missingRuleItems(await ruleItemsOf(bare!.id))).toEqual(ALL_MISSING);
      // Since 0090 (#400) such a row is held to the newer open items, as the admin's form writes
      // one; every market 0090 found was held to the older (`legacy_open_items`, its own test).
      expect(bare?.legacyOpenItems).toBe(false);
      expect(missingRuleItems(await ruleItemsOf(bare!.id), true)).toEqual(LEGACY_MISSING);

      // 사건 기한 to the millisecond, like every time column (columns.ts).
      const deadline = new Date('2026-11-30T14:59:59.999Z');
      await t.db.update(markets).set({ eventDeadline: deadline }).where(eq(markets.id, bare!.id));
      const [read] = await t.db.select().from(markets).where(eq(markets.id, bare!.id));
      expect(read?.eventDeadline?.toISOString()).toBe(deadline.toISOString());

      // 장기 지연 기한: whole days 1..365 (MARKET_LONG_DELAY_DAYS_MIN/MAX), or none.
      const days = (longDelayDays: number | null) =>
        t.db.update(markets).set({ longDelayDays }).where(eq(markets.id, bare!.id));
      for (const value of [1, 365, null]) await days(value);
      for (const value of [0, -1, 366]) {
        expect(await refusal(days(value)), String(value)).toEqual({
          state: '23514',
          constraint: 'markets_long_delay_days_check',
        });
      }
    });

    it('holds a market’s sources at priorities 0..3, http(s) or no address, never both blank', async () => {
      // ADR-0093 decision 2 #172 item 9 and decision 3 '#23 출처 주소', whoever writes.
      const market = await createMarket(t.db, { status: 'draft', primarySource: null });
      const write = (priority: number, name: string, url?: string, marketId = market.id) =>
        t.db.insert(marketSources).values({ marketId, priority, name, url });
      // 1차 at 0 and 대체 at 1..3; a draft may hold half a source, and the scheme in either case.
      await write(0, '한국은행 보도자료', 'https://www.bok.or.kr');
      await write(1, '연합뉴스', 'http://www.yna.co.kr');
      await write(2, '이름만'); // the address defaults to '', not NULL
      await write(3, '', 'HTTPS://KOSTAT.GO.KR');
      for (const priority of [4, -1]) {
        expect(await refusal(write(priority, '넷째')), String(priority)).toEqual({
          state: '23514',
          constraint: 'market_sources_priority_check',
        });
      }
      expect(await refusal(write(1, '둘째', 'https://example.com'))).toEqual({
        state: '23505',
        constraint: 'market_sources_market_id_priority_pk',
      });
      const clear = (priority: number) =>
        t.db
          .delete(marketSources)
          .where(and(eq(marketSources.marketId, market.id), eq(marketSources.priority, priority)));
      await clear(3);
      // http or https only, at the very start: the API trims before it stores.
      for (const url of [
        'ftp://example.com',
        'javascript:alert(1)',
        'mailto:news@example.com',
        'www.bok.or.kr',
        ' https://www.bok.or.kr',
        'httpss://example.com',
      ]) {
        expect(await refusal(write(3, '출처', url)), url).toEqual({
          state: '23514',
          constraint: 'market_sources_url_check',
        });
      }
      expect(await refusal(write(3, '', ''))).toEqual({
        state: '23514',
        constraint: 'market_sources_not_empty_check',
      });
      // 500 characters each (MARKET_SOURCE_MAX, MARKET_SOURCE_URL_MAX), Hangul one each.
      const address = (length: number) =>
        `https://example.com/${'a'.repeat(length - 'https://example.com/'.length)}`;
      await write(3, '가'.repeat(MARKET_SOURCE_MAX), address(MARKET_SOURCE_URL_MAX));
      await clear(3);
      expect((await refusal(write(3, '가'.repeat(MARKET_SOURCE_MAX + 1)))).state).toBe('22001');
      expect((await refusal(write(3, '', address(MARKET_SOURCE_URL_MAX + 1)))).state).toBe('22001');
      // The bound is per market: another takes the same priorities.
      const other = await createMarket(t.db, { status: 'draft' });
      await write(1, '대체', 'https://example.org', other.id);
      // Relations both ways: a market's sources in priority order, a source's market.
      const withSources = await t.db.query.markets.findFirst({
        where: eq(markets.id, market.id),
        with: { sources: { orderBy: (row, { asc }) => [asc(row.priority)] } },
      });
      expect(withSources?.sources.map((row) => [row.priority, row.name, row.url])).toEqual([
        [0, '한국은행 보도자료', 'https://www.bok.or.kr'],
        [1, '연합뉴스', 'http://www.yna.co.kr'],
        [2, '이름만', ''],
      ]);
      const back = await t.db.query.marketSources.findFirst({
        where: and(eq(marketSources.marketId, other.id), eq(marketSources.priority, 1)),
        with: { market: true },
      });
      expect(back?.market.slug).toBe(other.slug);
      // A half source is stored, and the open-items check names it — and, with fallbacks now
      // listed, the switch condition the factory left blank when there were none.
      expect(missingRuleItems(await ruleItemsOf(market.id))).toEqual([
        'fallbackSources',
        'fallbackCondition',
      ]);
    });

    it('keeps a market while it has sources (RESTRICT), and lets buddha_app replace them', async () => {
      const market = await createMarket(t.db, {
        status: 'draft',
        fallbackSources: [{ name: '대체', url: 'https://example.org' }],
      });
      expect(await refusal(t.db.delete(markets).where(eq(markets.id, market.id)))).toEqual({
        state: '23503',
        constraint: 'market_sources_market_id_markets_id_fk',
      });
      expect(
        await refusal(
          t.db
            .insert(marketSources)
            .values({ marketId: randomUUID(), priority: 0, name: '없는 시장' }),
        ),
      ).toEqual({ state: '23503', constraint: 'market_sources_market_id_markets_id_fk' });
      const { rows: actions } = await t.db.execute<{ name: string; action: string }>(sql`
        SELECT conname AS name, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'market_sources'::regclass AND contype = 'f'`);
      expect(actions).toEqual([{ name: 'market_sources_market_id_markets_id_fk', action: 'r' }]);
      // An edit of a market's sources, as the API's role writes it: delete the rows, insert the
      // new ordered set (the privileges are asserted with the other tables' below).
      const sources = [
        { name: '새 1차', url: 'https://example.com/primary' },
        { name: '새 대체 하나', url: 'https://example.com/one' },
        { name: '새 대체 둘', url: 'https://example.com/two' },
      ];
      await t.db.transaction(async (tx) => {
        await tx.delete(marketSources).where(eq(marketSources.marketId, market.id));
        await tx
          .insert(marketSources)
          .values(
            sources.map((source, priority) => ({ marketId: market.id, priority, ...source })),
          );
      });
      const read = await ruleItemsOf(market.id);
      expect(read.primarySource).toEqual(sources[0]);
      expect(read.fallbackSources).toEqual(sources.slice(1));
    });

    it('createMarket fills every item by default, blanks them on request, the sources in order', async () => {
      const closeAt = new Date('2026-12-01T00:00:00.000Z');
      const complete = await createMarket(t.db, { status: 'draft', closeAt });
      const items = await ruleItemsOf(complete.id);
      expect(missingRuleItems(items)).toEqual([]);
      expect(items).toMatchObject({
        primarySource: { url: 'https://example.com/source' },
        fallbackSources: [],
        fallbackCondition: '',
        longDelayDays: 14,
      });
      expect(complete.eventDeadline!.getTime()).toBeGreaterThan(closeAt.getTime());
      // Fallbacks in the order given, with a switch condition unless one is given.
      const fallbacks = [
        { name: '대체 하나', url: 'https://example.org/1' },
        { name: '대체 둘', url: 'https://example.org/2' },
      ];
      const withFallbacks = await createMarket(t.db, { fallbackSources: fallbacks });
      const read = await ruleItemsOf(withFallbacks.id);
      expect(read.fallbackSources).toEqual(fallbacks);
      expect(missingRuleItems(read)).toEqual([]);
      // A market from before #23, opened: every item blank.
      const before = await createMarket(t.db, { status: 'open', blankRuleItems: true });
      expect(missingRuleItems(await ruleItemsOf(before.id))).toEqual(ALL_MISSING);
      expect(
        missingRuleItems(
          await ruleItemsOf(
            (await createMarket(t.db, { blankRuleItems: true, yesCondition: 'YES 조건만' })).id,
          ),
        ),
      ).toEqual(ALL_MISSING.filter((item) => item !== 'yesCondition'));
      // One item at a time, or half a source.
      const halves = await createMarket(t.db, {
        status: 'draft',
        noCondition: '',
        eventDeadline: null,
        primarySource: { name: '이름만', url: '' },
        fallbackSources: [{ name: '', url: 'https://example.org' }],
        fallbackCondition: '',
        longDelayDays: null,
      });
      expect(missingRuleItems(await ruleItemsOf(halves.id))).toEqual([
        'noCondition',
        'eventDeadline',
        'primarySource',
        'fallbackSources',
        'fallbackCondition',
        'longDelayDays',
      ]);
    });
  });

  describe('the market times (migration 0051, #22)', () => {
    /** A market's times as the API reads them (ADR-0098), with the close and 사건 기한. */
    async function timesOf(marketId: string): Promise<TimeRuleInput> {
      const [row] = await t.db.select().from(markets).where(eq(markets.id, marketId));
      const iso = (value: Date | null) => value?.toISOString() ?? null;
      return {
        scheduledOpenAt: iso(row!.scheduledOpenAt),
        closeAt: row!.closeAt.toISOString(),
        scheduledAnnouncementAt: iso(row!.scheduledAnnouncementAt),
        scheduledJudgementAt: iso(row!.scheduledJudgementAt),
        judgementTimeZone: row!.judgementTimeZone,
        eventDeadline: iso(row!.eventDeadline),
      };
    }

    /** What a market misses to the open-items check, a selectable category and a tag given. */
    async function missingOf(marketId: string, leadCloseGapMinutes: number | null = null) {
      const [row] = await t.db.select().from(markets).where(eq(markets.id, marketId));
      const times = await timesOf(marketId);
      return missingOpenItems({
        ...(await ruleItemsOf(marketId)),
        ...times,
        closeAt: times.closeAt!,
        title: row!.title,
        legacyOpenItems: row!.legacyOpenItems,
        categorySelectable: true,
        tagCount: 1,
        leadCloseGapMinutes,
        priceProtectionTicks: row!.priceProtectionTicks ?? 5,
        liquidityVersion: 1, // This group isolates the time rules; other opening terms are supplied.
        assignedAdminId: row!.assignedAdminId ?? 'admin',
      });
    }

    it('adds the times blank with no default, the zone as given and a gap of 0 or more (D4)', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
        length: number | null;
        precision: number | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default", character_maximum_length AS length,
          datetime_precision AS precision
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'markets'
          AND column_name IN ('open_at', 'scheduled_open_at', 'close_at',
            'scheduled_announcement_at', 'scheduled_judgement_at', 'judgement_time_zone',
            'lead_close_gap_minutes')
        ORDER BY ordinal_position`);
      const instant = (column: string, nullable: string) => ({
        column,
        type: 'timestamp with time zone',
        nullable,
        default: null,
        length: null,
        precision: 3,
      });
      // `open_at` stays the actual open (ADR-0065); the new columns come after, null and with no
      // default — the zone's pre-fill is the form's, for the operator to confirm (#172 item 11).
      expect(columns).toEqual([
        instant('open_at', 'YES'),
        instant('close_at', 'NO'),
        instant('scheduled_open_at', 'YES'),
        instant('scheduled_announcement_at', 'YES'),
        instant('scheduled_judgement_at', 'YES'),
        {
          column: 'judgement_time_zone',
          type: 'character varying',
          nullable: 'YES',
          default: null,
          length: 64,
          precision: null,
        },
        {
          column: 'lead_close_gap_minutes',
          type: 'integer',
          nullable: 'YES',
          default: null,
          length: null,
          precision: null,
        },
      ]);
      // A row written without them — as every market before #22 is after the migration — has them
      // all null: the open-items check names the required ones, and no CHECK refuses it.
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const category = await createCategory(t.db);
      await t.db.execute(sql`
        INSERT INTO markets (slug, title, category_id, close_at, event_deadline, created_by)
        VALUES ('before-22', '#22 전의 시장', ${category.id}, now() + interval '7 days',
          now() + interval '30 days', ${admin.id})`);
      const [bare] = await t.db.select().from(markets).where(eq(markets.slug, 'before-22'));
      expect(bare).toMatchObject({
        scheduledOpenAt: null,
        scheduledAnnouncementAt: null,
        scheduledJudgementAt: null,
        judgementTimeZone: null,
        leadCloseGapMinutes: null,
      });
      // The scheduled open is no missing item since #404 (M15-D11).
      expect(missingTimeItems(await timesOf(bare!.id))).toEqual([
        'scheduledJudgementAt',
        'judgementTimeZone',
      ]);
      const set = (values: Partial<typeof markets.$inferInsert>) =>
        t.db.update(markets).set(values).where(eq(markets.id, bare!.id));

      // Each instant to the millisecond, like every time column (columns.ts): stored as entered.
      const at = (iso: string) => new Date(iso);
      await set({
        scheduledOpenAt: at('2026-11-01T00:00:59.999Z'),
        closeAt: at('2026-11-30T14:59:59.999Z'),
        scheduledAnnouncementAt: at('2026-12-01T00:00:00.001Z'),
        scheduledJudgementAt: at('2026-12-31T01:00:00.500Z'),
        eventDeadline: at('2026-12-31T01:00:59.999Z'),
      });
      expect(await timesOf(bare!.id)).toEqual({
        scheduledOpenAt: '2026-11-01T00:00:59.999Z',
        closeAt: '2026-11-30T14:59:59.999Z',
        scheduledAnnouncementAt: '2026-12-01T00:00:00.001Z',
        scheduledJudgementAt: '2026-12-31T01:00:00.500Z',
        judgementTimeZone: null,
        eventDeadline: '2026-12-31T01:00:59.999Z',
      });

      // The zone is stored as given: no CHECK can read pg_timezone_names, so the API's
      // `timeZoneSchema` is what refuses a name it does not know, as for `profiles.time_zone`.
      for (const zone of ['Asia/Seoul', 'ROK', 'America/New_York', `${'A'.repeat(63)}/`]) {
        await set({ judgementTimeZone: zone });
        expect((await timesOf(bare!.id)).judgementTimeZone).toBe(zone);
      }
      expect((await refusal(set({ judgementTimeZone: 'A'.repeat(65) }))).state).toBe('22001');

      // The gap the lead close was last checked against: minutes, 0 (close ≤ announcement) or more.
      for (const leadCloseGapMinutes of [0, 60, 10_080, null]) await set({ leadCloseGapMinutes });
      expect(await refusal(set({ leadCloseGapMinutes: -1 }))).toEqual({
        state: '23514',
        constraint: 'markets_lead_close_gap_minutes_check',
      });
    });

    it('holds the order of the times in whole UTC minutes once both ends are set, as timeRuleViolations does', async () => {
      // #172 item 12 (scheduled open < close ≤ scheduled judgement) and A1 (사건 기한 ≤ scheduled
      // judgement), whoever writes, in whole minutes: `minuteOf`'s and the CHECKs' must agree.
      const market = await createMarket(t.db, {
        status: 'draft',
        blankTimes: true,
        eventDeadline: null,
      });
      /** A rule, its earlier and later end, and whether it holds between them. */
      type Case = [rule: TimeOrderRule, earlier: string, later: string, holds: boolean];
      const cases: Case[] = [
        // Before the close by a minute at least: a millisecond across a minute is enough...
        ['openBeforeClose', '2026-11-02T00:59:59.999Z', '2026-11-02T01:00:00.000Z', true],
        // ...one minute is not, however far apart in seconds.
        ['openBeforeClose', '2026-11-02T01:00:00.000Z', '2026-11-02T01:00:59.999Z', false],
        ['openBeforeClose', '2026-11-02T01:01:00.000Z', '2026-11-02T01:00:00.000Z', false],
        // The close may be in the judgement's minute, even seconds after it (the accepted edge of
        // ADR-0098: every screen shows the minute), never a minute after.
        ['closeByJudgement', '2026-11-02T01:00:00.000Z', '2026-11-02T01:00:00.000Z', true],
        ['closeByJudgement', '2026-11-02T01:00:30.000Z', '2026-11-02T01:00:00.000Z', true],
        ['closeByJudgement', '2026-11-02T01:01:00.000Z', '2026-11-02T01:00:59.999Z', false],
        ['deadlineByJudgement', '2026-11-01T14:59:59.999Z', '2026-11-02T01:00:00.000Z', true],
        ['deadlineByJudgement', '2026-11-02T01:00:59.999Z', '2026-11-02T01:00:00.000Z', true],
        ['deadlineByJudgement', '2026-11-02T01:01:00.000Z', '2026-11-02T01:00:59.999Z', false],
        // Before 1970 a minute still floors toward −∞ in both; and Seoul's local mean time then
        // (+08:27:52) puts 00:00:05Z and 00:00:10Z in two local minutes but in one UTC minute.
        ['openBeforeClose', '1900-01-01T00:00:05.000Z', '1900-01-01T00:00:10.000Z', false],
        ['openBeforeClose', '1899-12-31T23:59:59.999Z', '1900-01-01T00:00:00.000Z', true],
        ['closeByJudgement', '1900-01-01T00:00:10.000Z', '1900-01-01T00:00:05.000Z', true],
        ['deadlineByJudgement', '1900-01-01T00:00:00.000Z', '1899-12-31T23:59:59.999Z', false],
      ];
      const CHECK_OF: Record<TimeOrderRule, string> = {
        openBeforeClose: 'markets_open_before_close_check',
        closeByJudgement: 'markets_close_by_judgement_check',
        deadlineByJudgement: 'markets_deadline_by_judgement_check',
      };
      /** The four columns a case writes: its two ends, the others null or out of its way. */
      const valuesOf = ([rule, earlier, later]: Case) => {
        const [from, to] = [new Date(earlier), new Date(later)];
        const none = { scheduledOpenAt: null, scheduledJudgementAt: null, eventDeadline: null };
        switch (rule) {
          case 'openBeforeClose':
            return { ...none, scheduledOpenAt: from, closeAt: to };
          case 'closeByJudgement':
            return { ...none, closeAt: from, scheduledJudgementAt: to };
          case 'deadlineByJudgement':
            // The close at the judgement, which close ≤ judgement takes.
            return { ...none, closeAt: to, scheduledJudgementAt: to, eventDeadline: from };
        }
      };
      const iso = (value: Date | null) => value?.toISOString() ?? null;
      type Tx = Parameters<Parameters<TestDb['db']['transaction']>[0]>[0];
      /** Runs `query` in a transaction whose session TimeZone is `zone`. */
      const inZone = <T>(zone: string, query: (tx: Tx) => Promise<T>) =>
        t.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT set_config('TimeZone', ${zone}, true)`);
          return query(tx);
        });

      // The 1900 cases mean something only if the session's zone moves a bare truncation.
      const { rows: truncations } = await inZone('Asia/Seoul', (tx) =>
        tx.execute<{ local: boolean; utc: boolean }>(sql`
          SELECT date_trunc('minute', a) = date_trunc('minute', b) AS local,
            date_trunc('minute', a AT TIME ZONE 'UTC')
              = date_trunc('minute', b AT TIME ZONE 'UTC') AS utc
          FROM (VALUES ('1900-01-01T00:00:05Z'::timestamptz, '1900-01-01T00:00:10Z'::timestamptz))
            AS pair (a, b)`),
      );
      expect(truncations).toEqual([{ local: false, utc: true }]);

      for (const testCase of cases) {
        const [rule, earlier, later, holds] = testCase;
        const values = valuesOf(testCase);
        const label = `${rule} ${earlier} → ${later}`;
        const violations = timeRuleViolations(
          {
            scheduledOpenAt: iso(values.scheduledOpenAt),
            closeAt: iso(values.closeAt),
            scheduledAnnouncementAt: null,
            scheduledJudgementAt: iso(values.scheduledJudgementAt),
            judgementTimeZone: null,
            eventDeadline: iso(values.eventDeadline),
          },
          null,
        );
        expect(
          violations.map((violation) => violation.rule),
          label,
        ).toEqual(holds ? [] : [rule]);
        // In UTC and in a session zone whose truncation would differ: the CHECKs read UTC alone.
        for (const zone of ['UTC', 'Asia/Seoul']) {
          const write = inZone(zone, (tx) =>
            tx.update(markets).set(values).where(eq(markets.id, market.id)),
          );
          expect(await refusal(write), `${label} in ${zone}`).toEqual(
            holds
              ? { state: undefined, constraint: undefined }
              : { state: '23514', constraint: CHECK_OF[rule] },
          );
        }
      }

      // Each end alone, or the rule's other end null, holds nothing: a draft may stay partial.
      const partial = [
        { scheduledJudgementAt: null, eventDeadline: new Date('2030-01-01T00:00:00Z') },
        { scheduledJudgementAt: new Date('2026-11-02T01:00:00Z'), eventDeadline: null },
      ];
      for (const values of partial) {
        await t.db
          .update(markets)
          .set({ ...values, closeAt: new Date('2026-11-02T00:00:00Z') })
          .where(eq(markets.id, market.id));
      }
      // The lead close is no CHECK: it depends on the release setting `market.lead_close_gap`.
      await t.db
        .update(markets)
        .set({ scheduledAnnouncementAt: new Date('2026-11-01T00:00:00Z') })
        .where(eq(markets.id, market.id));
      expect(
        timeRuleViolations(await timesOf(market.id), 60).map((violation) => violation.rule),
      ).toEqual(['leadClose']);
    });

    it('createMarket fills the times complete and in order by default, blank or as given on request', async () => {
      // The scheduled open a minute before the earlier of now and the close, floored; the
      // scheduled judgement 24 hours after the later of the close and 사건 기한, raised to the
      // minute; Asia/Seoul; no announcement ('없음'). It opens at once under any gap.
      const before = Date.now();
      const closeAt = new Date('2099-12-01T00:00:30.500Z');
      const draft = await createMarket(t.db, { status: 'draft', closeAt });
      const after = Date.now();
      const times = await timesOf(draft.id);
      const opens = Date.parse(times.scheduledOpenAt!);
      expect(opens % 60_000).toBe(0);
      expect(opens).toBeGreaterThanOrEqual(Math.floor(before / 60_000) * 60_000 - 60_000);
      expect(opens).toBeLessThanOrEqual(after - 60_000);
      expect(times).toMatchObject({
        closeAt: '2099-12-01T00:00:30.500Z',
        // 사건 기한 is the close + 24 hours by default (#23), so the judgement is 48 hours on.
        eventDeadline: '2099-12-02T00:00:30.500Z',
        scheduledJudgementAt: '2099-12-03T00:01:00.000Z',
        scheduledAnnouncementAt: null,
        judgementTimeZone: DEFAULT_JUDGEMENT_TIME_ZONE,
      });
      expect(draft.leadCloseGapMinutes).toBeNull();
      expect(await missingOf(draft.id)).toEqual([]);
      expect(await missingOf(draft.id, 60)).toEqual([]);

      // A past close — a market the worker closes, or one a test closed — opens before it.
      const closed = await createMarket(t.db, {
        status: 'closed',
        closeAt: new Date('2020-01-01T00:00:30.000Z'),
        eventDeadline: new Date('2019-12-31T00:00:00.000Z'),
      });
      expect(await timesOf(closed.id)).toMatchObject({
        scheduledOpenAt: '2019-12-31T23:59:00.000Z',
        // The close is the later end here (no order between the close and 사건 기한, ADR-0097).
        scheduledJudgementAt: '2020-01-02T00:01:00.000Z',
      });
      expect(timeRuleViolations(await timesOf(closed.id), 0)).toEqual([]);
      // No deadline: from the close alone; a whole minute is not raised.
      const noDeadline = await createMarket(t.db, {
        closeAt: new Date('2099-12-01T00:00:00.000Z'),
        eventDeadline: null,
      });
      expect((await timesOf(noDeadline.id)).scheduledJudgementAt).toBe('2099-12-02T00:00:00.000Z');

      // As given — an announcement, a zone, the gap the submission stored — or one left blank.
      const given = await createMarket(t.db, {
        closeAt: new Date('2099-12-01T00:00:00.000Z'),
        scheduledAnnouncementAt: new Date('2099-12-01T01:00:00.000Z'),
        judgementTimeZone: 'America/New_York',
        scheduledJudgementAt: null,
        leadCloseGapMinutes: 60,
      });
      expect(await timesOf(given.id)).toMatchObject({
        scheduledAnnouncementAt: '2099-12-01T01:00:00.000Z',
        scheduledJudgementAt: null,
        judgementTimeZone: 'America/New_York',
      });
      expect(given.leadCloseGapMinutes).toBe(60);
      expect(await missingOf(given.id, 60)).toEqual(['scheduledJudgementAt']);
      // An announcement under the undecided gap fails the lead close, so such a market can't be
      // submitted.
      expect(await missingOf(given.id, null)).toEqual(['scheduledJudgementAt', 'leadClose']);

      // A market from before #22: every time blank but those given.
      const blank = await createMarket(t.db, { status: 'open', blankTimes: true });
      expect(await timesOf(blank.id)).toMatchObject({
        scheduledOpenAt: null,
        scheduledAnnouncementAt: null,
        scheduledJudgementAt: null,
        judgementTimeZone: null,
      });
      // The scheduled open is no missing item since #404 (M15-D11).
      expect(await missingOf(blank.id)).toEqual(['scheduledJudgementAt', 'judgementTimeZone']);
      const zoneOnly = await createMarket(t.db, { blankTimes: true, judgementTimeZone: 'ROK' });
      expect(missingTimeItems(await timesOf(zoneOnly.id))).toEqual(['scheduledJudgementAt']);
    });
  });

  describe('the market review (migration 0052, #78)', () => {
    /** A market's `market_events` rows, oldest first, as the review log reads them. */
    const eventsOf = (marketId: string) =>
      t.db
        .select({
          id: marketEvents.id,
          type: marketEvents.type,
          actorId: marketEvents.actorId,
          fromStatus: marketEvents.fromStatus,
          toStatus: marketEvents.toStatus,
          payload: marketEvents.payload,
          createdAt: marketEvents.createdAt,
        })
        .from(marketEvents)
        .where(eq(marketEvents.marketId, marketId))
        .orderBy(marketEvents.id);

    it('adds one partial index of a market’s admin records, which the editors’ lookup reads', async () => {
      const { rows } = await t.db.execute<{ indexname: string; indexdef: string }>(
        sql`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'admin_actions' ORDER BY indexname`,
      );
      const defs = Object.fromEntries(rows.map((row) => [row.indexname, row.indexdef]));
      expect(Object.keys(defs)).toEqual([
        'admin_actions_liquidity_preset_version_idx', // #427: one audit per custom revision
        'admin_actions_loss_budget_change_idx', // #415: at most one budget change per instant
        'admin_actions_market_target_idx',
        'admin_actions_pkey',
        'admin_actions_revocation_target_idx', // #143: latest recorded revocation per account
        'admin_actions_role_change_created_at_id_idx',
        'admin_actions_type_created_at_id_idx',
      ]);
      expect(defs['admin_actions_market_target_idx']).toContain(
        "(target_id, created_at) WHERE ((target_type)::text = 'market'::text)",
      );
      expect(defs['admin_actions_liquidity_preset_version_idx']).toContain('CREATE UNIQUE INDEX');
      expect(defs['admin_actions_liquidity_preset_version_idx']).toContain(
        'liquidity_preset_change',
      );

      // Records of many targets and types, so the planner has a choice to make.
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const marketId = randomUUID();
      const base = Date.now() - 3_600_000;
      await t.db.insert(adminActions).values(
        Array.from({ length: 400 }, (_, index) => ({
          adminId: admin.id,
          type: ['market_update', 'market_open', 'theme_update', 'release_setting_change'][
            index % 4
          ]!,
          targetType: index % 4 === 2 ? 'theme' : index % 4 === 3 ? 'release_setting' : 'market',
          targetId: index % 40 === 0 ? marketId : randomUUID(),
          payload: {},
          createdAt: new Date(base + index * 1_000),
        })),
      );
      // The editors (#172 item 5): every admin with a `market_update` record on the market, first
      // edit first — one range of the index, in its order. A table this small would be scanned
      // whole, or read through a bitmap and sorted, so the planner is told not to, on the
      // statistics of these rows.
      await analyze('admin_actions');
      const plan = await t.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
        const result = await tx.execute<{ 'QUERY PLAN': string }>(sql`
          EXPLAIN SELECT admin_id FROM admin_actions
          WHERE target_type = 'market' AND target_id = ${marketId} AND type = 'market_update'
          ORDER BY created_at`);
        return result.rows.map((row) => row['QUERY PLAN']).join('\n');
      });
      expect(plan).toMatch(/Index Scan using admin_actions_market_target_idx/);
      expect(plan).not.toMatch(/Sort/);
    });

    it('ties no CHECK of the stored lead-close gap to a status: the review keeps it, and clears it', async () => {
      // ADR-0098 결정 7-6 left where the gap is kept to #78: the submission stores the gap it
      // checked, and a 반려 or a 되돌리기 clears it — in whatever status the market is then.
      const { rows } = await t.db.execute<{ name: string; def: string }>(sql`
        SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'markets'::regclass AND contype = 'c'
          AND pg_get_constraintdef(oid) LIKE '%lead_close_gap_minutes%'`);
      expect(rows).toEqual([
        {
          name: 'markets_lead_close_gap_minutes_check',
          def: 'CHECK ((lead_close_gap_minutes >= 0))',
        },
      ]);
      const { market } = await createMarketInReview(t.db, { leadCloseGapMinutes: 60 });
      expect(market).toMatchObject({ status: 'review', leadCloseGapMinutes: 60 });
      for (const leadCloseGapMinutes of [null, 0]) {
        await t.db.update(markets).set({ leadCloseGapMinutes }).where(eq(markets.id, market.id));
      }
    });

    it('createMarketInReview leaves a market as the submission does: a pending request, the event, the editors', async () => {
      const { user: creator } = await createUser(t.db, { role: 'admin' });
      const { user: editor } = await createUser(t.db, { role: 'admin' });
      const { user: submitter } = await createUser(t.db, { role: 'admin' });
      const before = Date.now();
      const { market, request } = await createMarketInReview(t.db, {
        createdBy: creator.id,
        editedBy: [editor.id, creator.id, editor.id],
        submittedBy: submitter.id,
      });
      expect(market).toMatchObject({
        status: 'review',
        createdBy: creator.id,
        openAt: null,
        leadCloseGapMinutes: null,
      });
      // A pending `market_review` request about the market, as ApprovalService.request writes it.
      expect(request).toMatchObject({
        kind: MARKET_REVIEW_APPROVAL_KIND,
        targetType: 'market',
        targetId: market.id,
        payload: { title: market.title },
        requestedBy: submitter.id,
        requestReason: MARKET_REVIEW_REQUEST_REASON,
        status: 'pending',
        decidedBy: null,
      });
      expect(request.requestedAt.getTime()).toBeGreaterThanOrEqual(before);
      // The `submitted` transition at the request's instant, and the market's status event.
      const events = await eventsOf(market.id);
      expect(events).toEqual([
        {
          id: market.statusEventId,
          type: 'submitted',
          actorId: submitter.id,
          fromStatus: 'draft',
          toStatus: 'review',
          payload: { approvalId: request.id, leadCloseGapMinutes: null },
          createdAt: request.requestedAt,
        },
      ]);
      expect(market.updatedAt).toEqual(request.requestedAt);
      // The editors' records, oldest first, each before the submission: read off the new index.
      const edits = await t.db
        .select({ adminId: adminActions.adminId, createdAt: adminActions.createdAt })
        .from(adminActions)
        .where(
          and(
            eq(adminActions.targetType, 'market'),
            eq(adminActions.targetId, market.id),
            eq(adminActions.type, 'market_update'),
          ),
        )
        .orderBy(adminActions.createdAt);
      expect(edits.map((edit) => edit.adminId)).toEqual([editor.id, creator.id, editor.id]);
      expect(edits.map((edit) => request.requestedAt.getTime() - edit.createdAt.getTime())).toEqual(
        [3, 2, 1],
      );
      // Complete, with a tag: the open-items check passes, as it did for the submission.
      const tagged = await t.db
        .select({ name: tags.name })
        .from(marketTags)
        .innerJoin(tags, eq(tags.id, marketTags.tagId))
        .where(eq(marketTags.marketId, market.id));
      expect(tagged).toEqual([{ name: '검수' }]);
      const times = {
        scheduledOpenAt: market.scheduledOpenAt?.toISOString() ?? null,
        closeAt: market.closeAt.toISOString(),
        scheduledAnnouncementAt: null,
        scheduledJudgementAt: market.scheduledJudgementAt?.toISOString() ?? null,
        judgementTimeZone: market.judgementTimeZone,
      };
      expect(
        missingOpenItems({
          ...(await ruleItemsOf(market.id)),
          ...times,
          title: market.title,
          legacyOpenItems: market.legacyOpenItems,
          categorySelectable: true,
          tagCount: tagged.length,
          leadCloseGapMinutes: null,
          priceProtectionTicks: market.priceProtectionTicks ?? 5,
          liquidityVersion: market.currentLiquidityVersion,
          assignedAdminId: market.assignedAdminId,
        }),
      ).toEqual([]);

      // By default the creator submits it, at the database clock, with the gap given and nothing
      // edited; its requester may decide it — the market review is one admin's (ADR-0219).
      const { user: other } = await createUser(t.db, { role: 'admin' });
      const at = new Date('2026-11-01T00:00:00.000Z');
      const own = await createMarketInReview(t.db, {
        createdBy: other.id,
        submittedAt: at,
        leadCloseGapMinutes: 30,
        tags: ['선거', '지방선거'],
      });
      expect(own.request).toMatchObject({ requestedBy: other.id, requestedAt: at });
      expect(own.market).toMatchObject({ leadCloseGapMinutes: 30, updatedAt: at });
      expect((await eventsOf(own.market.id)).map((event) => event.payload)).toEqual([
        { approvalId: own.request.id, leadCloseGapMinutes: 30 },
      ]);
      const [decidedByRequester] = await t.db
        .update(approvalRequests)
        .set({
          status: 'approved',
          decidedBy: other.id,
          decisionReason: '결정 사유',
          decidedAt: new Date(at.getTime() + 1),
        })
        .where(eq(approvalRequests.id, own.request.id))
        .returning();
      expect(decidedByRequester).toMatchObject({ status: 'approved', decidedBy: other.id });
    });

    it('createScheduledMarket leaves a market as the approval does, by any admin', async () => {
      const { user: creator } = await createUser(t.db, { role: 'admin' });
      const { user: editor } = await createUser(t.db, { role: 'admin' });
      const { user: submitter } = await createUser(t.db, { role: 'admin' });
      const { user: approver } = await createUser(t.db, { role: 'admin' });
      const parties = { createdBy: creator.id, editedBy: [editor.id], submittedBy: submitter.id };
      const { market, request } = await createScheduledMarket(t.db, {
        ...parties,
        approvedBy: approver.id,
        approvalReason: '체크리스트 확인',
      });
      expect(market).toMatchObject({ status: 'scheduled', openAt: null });
      expect(request).toMatchObject({
        kind: MARKET_REVIEW_APPROVAL_KIND,
        targetId: market.id,
        requestedBy: submitter.id,
        status: 'approved',
        decidedBy: approver.id,
        decisionReason: '체크리스트 확인',
      });
      expect(request.decidedAt!.getTime() - request.requestedAt.getTime()).toBe(1);
      const events = await eventsOf(market.id);
      expect(
        events.map(({ type, actorId, fromStatus, toStatus }) => [
          type,
          actorId,
          fromStatus,
          toStatus,
        ]),
      ).toEqual([
        ['submitted', submitter.id, 'draft', 'review'],
        ['approved', approver.id, 'review', 'scheduled'],
      ]);
      expect(events[1]).toMatchObject({
        id: market.statusEventId,
        payload: {
          approvalId: request.id,
          checklist: [...MARKET_REVIEW_CHECKLIST],
          reason: '체크리스트 확인',
        },
        createdAt: request.decidedAt,
      });

      // The creator, an editor and the submitter approve as any admin does (ADR-0219 — #172
      // item 5's exclusions ended): one admin who made, edited and submitted it approves it too.
      for (const approvedBy of [creator.id, editor.id, submitter.id]) {
        const own = await createScheduledMarket(t.db, { ...parties, approvedBy });
        expect(own.request).toMatchObject({ status: 'approved', decidedBy: approvedBy });
      }
      const alone = await createScheduledMarket(t.db, {
        createdBy: creator.id,
        editedBy: [creator.id],
        submittedBy: creator.id,
        approvedBy: creator.id,
      });
      expect(alone.request).toMatchObject({ requestedBy: creator.id, decidedBy: creator.id });
      // By default a fresh admin approves, a millisecond after the submission.
      const plain = await createScheduledMarket(t.db);
      expect(plain.market.status).toBe('scheduled');
      expect(plain.request.decidedBy).not.toBe(plain.request.requestedBy);
      expect(plain.request.decidedAt!.getTime() - plain.request.requestedAt.getTime()).toBe(1);
    });
  });

  describe('rule versions and the guard of a versioned market (migration 0053, #80)', () => {
    /** A full text with every version item, as the open records one (the content is not read). */
    const content = (title = '규칙 버전') => ({
      ...Object.fromEntries(RULE_VERSION_ITEMS.map((item) => [item, null])),
      title,
      fallbackSources: [],
      closeAt: '2026-12-01T00:00:00.000Z',
    });

    /**
     * Two admins and a `market_supplement` request of one approved by the other, about `marketId`,
     * as the supplement approval leaves it.
     */
    async function approvedSupplement(marketId: string) {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: approver } = await createUser(t.db, { role: 'admin' });
      const request = await createApprovalRequest(t.db, {
        kind: MARKET_SUPPLEMENT_APPROVAL_KIND,
        targetType: 'market',
        targetId: marketId,
        payload: { baseVersion: 1, changes: { title: '보충한 제목' }, settlementImpact: '없음' },
        requestedBy: requester.id,
        decision: { status: 'approved', by: approver.id },
      });
      return { requester, approver, request };
    }

    /** The UPDATE of one column of a market, in its own statement. */
    const setMarket = (marketId: string, set: Partial<typeof markets.$inferInsert>) =>
      t.db.update(markets).set(set).where(eq(markets.id, marketId));

    /** The refusal the guard raises: 23000 with its message. */
    async function guarded(write: Promise<unknown>) {
      const error = await write.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return { state: sqlState(error), message: errorMessage(error) };
    }
    const RULES_HELD = {
      state: '23000',
      message: expect.stringContaining(
        'its rules change by an approved supplement only',
      ) as unknown,
    };
    const SOURCES_HELD = {
      state: '23000',
      message: expect.stringContaining(
        'its sources change by an approved supplement only',
      ) as unknown,
    };

    it('adds market_rule_versions and markets.rule_version, with their keys and CHECKs', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND (table_name = 'market_rule_versions'
          OR (table_name = 'markets' AND column_name = 'rule_version'))
        ORDER BY table_name DESC, ordinal_position`);
      expect(columns).toEqual([
        { column: 'rule_version', type: 'integer', nullable: 'YES', default: null },
        { column: 'market_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'version', type: 'integer', nullable: 'NO', default: null },
        { column: 'content', type: 'jsonb', nullable: 'NO', default: null },
        { column: 'changed_items', type: 'ARRAY', nullable: 'NO', default: "'{}'::text[]" },
        { column: 'reason', type: 'text', nullable: 'YES', default: null },
        { column: 'settlement_impact', type: 'text', nullable: 'YES', default: null },
        { column: 'approval_id', type: 'uuid', nullable: 'YES', default: null },
        { column: 'requested_by', type: 'text', nullable: 'YES', default: null },
        { column: 'created_by', type: 'text', nullable: 'YES', default: null },
        {
          column: 'created_at',
          type: 'timestamp with time zone',
          nullable: 'NO',
          default: null,
        },
      ]);
      const { rows: constraints } = await t.db.execute<{
        name: string;
        type: string;
        action: string;
      }>(sql`
        SELECT conname AS name, contype AS type, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'market_rule_versions'::regclass
          OR (conrelid = 'markets'::regclass AND conname = 'markets_rule_version_check')
        ORDER BY conname`);
      // Every reference RESTRICTs (`r`): a market, a request and an account outlive no version.
      expect(constraints).toEqual([
        {
          name: 'market_rule_versions_approval_id_approval_requests_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'market_rule_versions_approval_id_unique', type: 'u', action: ' ' },
        { name: 'market_rule_versions_changed_items_check', type: 'c', action: ' ' },
        { name: 'market_rule_versions_content_check', type: 'c', action: ' ' },
        { name: 'market_rule_versions_created_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'market_rule_versions_market_id_markets_id_fk', type: 'f', action: 'r' },
        { name: 'market_rule_versions_market_id_version_pk', type: 'p', action: ' ' },
        { name: 'market_rule_versions_reasons_check', type: 'c', action: ' ' },
        { name: 'market_rule_versions_requested_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'market_rule_versions_supplement_check', type: 'c', action: ' ' },
        { name: 'market_rule_versions_version_check', type: 'c', action: ' ' },
        { name: 'markets_rule_version_check', type: 'c', action: ' ' },
      ]);
      // The current version is 1 or more, or none (D4: a market opened before #80 has none).
      const market = await createMarket(t.db);
      expect(market.ruleVersion).toBeNull();
      for (const ruleVersion of [0, -1]) {
        expect(await refusal(setMarket(market.id, { ruleVersion })), String(ruleVersion)).toEqual({
          state: '23514',
          constraint: 'markets_rule_version_check',
        });
      }
    });

    it('holds v1 to the open and a later version to its approved supplement, by another admin', async () => {
      const market = await createMarket(t.db, { status: 'draft' });
      const { requester, approver, request } = await approvedSupplement(market.id);
      const insert = (values: Partial<typeof marketRuleVersions.$inferInsert>) =>
        t.db.insert(marketRuleVersions).values({
          marketId: market.id,
          version: 1,
          content: content(),
          createdAt: new Date(),
          ...values,
        } as typeof marketRuleVersions.$inferInsert);
      const v2 = {
        version: 2,
        changedItems: ['title'],
        reason: '오탈자 수정',
        settlementImpact: '정산 영향 없음',
        approvalId: request.id,
        requestedBy: requester.id,
        createdBy: approver.id,
      };
      const supplementCheck = {
        state: '23514',
        constraint: 'market_rule_versions_supplement_check',
      };
      // v1 has none of a supplement's parts, made by the worker (null) or an admin.
      for (const part of [
        { changedItems: ['title'] },
        { reason: '사유' },
        { settlementImpact: '검토' },
        { approvalId: request.id },
        { requestedBy: requester.id },
      ]) {
        expect(await refusal(insert(part)), JSON.stringify(part)).toEqual(supplementCheck);
      }
      // A later one has every part, and its maker is an admin other than its requester.
      for (const part of [
        { changedItems: [] },
        { reason: null },
        { settlementImpact: null },
        { approvalId: null },
        { requestedBy: null },
        { createdBy: null },
        { createdBy: requester.id },
      ]) {
        expect(await refusal(insert({ ...v2, ...part })), JSON.stringify(part)).toEqual(
          supplementCheck,
        );
      }
      for (const part of [{ reason: ' ' }, { settlementImpact: '' }]) {
        expect(await refusal(insert({ ...v2, ...part })), JSON.stringify(part)).toEqual({
          state: '23514',
          constraint: 'market_rule_versions_reasons_check',
        });
      }
      // The changed items are keys of RULE_VERSION_ITEMS — not the category, the tags or a null.
      const itemsCheck = { state: '23514', constraint: 'market_rule_versions_changed_items_check' };
      for (const changedItems of [['category'], ['title', 'tags']]) {
        expect(await refusal(insert({ ...v2, changedItems })), changedItems.join()).toEqual(
          itemsCheck,
        );
      }
      expect(
        await refusal(
          t.db.execute(sql`
            INSERT INTO market_rule_versions (market_id, version, content, changed_items, reason,
              settlement_impact, approval_id, requested_by, created_by, created_at)
            VALUES (${market.id}, 2, ${JSON.stringify(content())}::jsonb,
              ARRAY['title', NULL]::text[], '사유', '검토', ${request.id}, ${requester.id},
              ${approver.id}, now())`),
        ),
      ).toEqual(itemsCheck);
      // The content is an object holding every version item.
      const missing = Object.fromEntries(
        Object.entries(content()).filter(([item]) => item !== 'judgementTimeZone'),
      );
      for (const value of [missing, [content()], 'text']) {
        expect(await refusal(insert({ content: value as never })), JSON.stringify(value)).toEqual({
          state: '23514',
          constraint: 'market_rule_versions_content_check',
        });
      }
      expect(await refusal(insert({ ...v2, version: 0 }))).toEqual({
        state: '23514',
        constraint: 'market_rule_versions_version_check',
      });

      await insert({});
      await insert(v2);
      // One row per number; one version per request; a market and a request that exist.
      expect(await refusal(insert({ createdBy: approver.id }))).toEqual({
        state: '23505',
        constraint: 'market_rule_versions_market_id_version_pk',
      });
      expect(await refusal(insert({ ...v2, version: 4 }))).toEqual({
        state: '23505',
        constraint: 'market_rule_versions_approval_id_unique',
      });
      expect(await refusal(insert({ marketId: randomUUID() }))).toEqual({
        state: '23503',
        constraint: 'market_rule_versions_market_id_markets_id_fk',
      });
      expect(await refusal(insert({ ...v2, version: 4, approvalId: randomUUID() }))).toEqual({
        state: '23503',
        constraint: 'market_rule_versions_approval_id_approval_requests_id_fk',
      });
      // Relations: a market's versions, a version's market, request and people.
      const read = await t.db.query.marketRuleVersions.findFirst({
        where: and(eq(marketRuleVersions.marketId, market.id), eq(marketRuleVersions.version, 2)),
        with: { market: true, approval: true, requester: true, creator: true },
      });
      expect(read).toMatchObject({
        market: { id: market.id },
        approval: { id: request.id, kind: MARKET_SUPPLEMENT_APPROVAL_KIND },
        requester: { id: requester.id },
        creator: { id: approver.id },
      });
      const withVersions = await t.db.query.markets.findFirst({
        where: eq(markets.id, market.id),
        with: { ruleVersions: { orderBy: (row, { asc }) => [asc(row.version)] } },
      });
      expect(withVersions?.ruleVersions.map((row) => row.version)).toEqual([1, 2]);
    });

    it('keeps every version as it was made: no UPDATE or DELETE, by buddha_app or the owner', async () => {
      const { market } = await createOpenedMarket(t.db);
      const where = and(
        eq(marketRuleVersions.marketId, market.id),
        eq(marketRuleVersions.version, 1),
      );
      const [v1] = await t.db.select().from(marketRuleVersions).where(where);
      expect(
        (await refusal(t.db.update(marketRuleVersions).set({ reason: '고침' }).where(where))).state,
      ).toBe('42501');
      expect((await refusal(t.db.delete(marketRuleVersions).where(where))).state).toBe('42501');
      // The owner too: a trigger refuses it whoever writes (N04 §5: permanent facts).
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        for (const [op, write] of [
          ['UPDATE', owner.update(marketRuleVersions).set({ createdAt: new Date() }).where(where)],
          ['DELETE', owner.delete(marketRuleVersions).where(where)],
        ] as const) {
          expect(await guarded(write)).toEqual({
            state: '23000',
            message: expect.stringContaining(`is a permanent record and takes no ${op}`) as unknown,
          });
        }
        expect(await t.db.select().from(marketRuleVersions).where(where)).toEqual([v1]);
      } finally {
        await closeDb(owner);
      }
    });

    it('refuses a change of a versioned market’s rules outside a supplement, whoever writes', async () => {
      const { market } = await createOpenedMarket(t.db);
      expect(market.ruleVersion).toBe(1);
      const minute = 60_000;
      const later = (date: Date, ms: number) => new Date(date.getTime() + ms);
      // Every version column, each a value its CHECKs take: only the guard refuses it.
      const changes: Partial<typeof markets.$inferInsert>[] = [
        { title: '고친 제목' },
        { description: '고친 배경' },
        { description: null },
        { yesCondition: '고친 YES 조건' },
        { noCondition: '고친 NO 조건' },
        { eventDeadline: later(market.eventDeadline!, minute) },
        { fallbackCondition: '고친 전환 조건' },
        { longDelayDays: 30 },
        { delayHandling: '고친 처리' },
        { scheduledOpenAt: later(market.scheduledOpenAt!, -minute) },
        { closeAt: later(market.closeAt, minute) },
        { scheduledAnnouncementAt: later(market.closeAt, 60 * minute) },
        { scheduledJudgementAt: later(market.scheduledJudgementAt!, minute) },
        { judgementTimeZone: 'UTC' },
        { ruleVersion: 2 },
        { ruleVersion: null },
      ];
      for (const change of changes) {
        expect(await guarded(setMarket(market.id, change)), JSON.stringify(change)).toEqual(
          RULES_HELD,
        );
      }
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        expect(
          await guarded(
            owner.update(markets).set({ title: '주인' }).where(eq(markets.id, market.id)),
          ),
        ).toEqual(RULES_HELD);
      } finally {
        await closeDb(owner);
      }
      expect(await t.db.select().from(markets).where(eq(markets.id, market.id))).toEqual([market]);

      // The same value again is no change, and the other columns are not held: the category, the
      // image, a fill's statistics, a transition's status and key.
      await setMarket(market.id, {
        title: market.title,
        closeAt: market.closeAt,
        ruleVersion: 1,
        description: market.description,
      });
      const category = await createCategory(t.db);
      await setMarket(market.id, {
        categoryId: category.id,
        imageUrl: 'https://example.com/image.png',
        lastPrice: 55,
        lastFillAt: new Date(),
        tradeCount: 1,
        status: 'closed',
        statusEventId: 1,
      });

      // In a transaction that names the market in `buddha.rule_supplement`, every one passes —
      // for that transaction alone, and that market alone.
      const other = await createOpenedMarket(t.db);
      await t.db.transaction(async (tx) => {
        await allowRuleSupplement(tx, market.id);
        await tx
          .update(markets)
          .set({ title: '보충한 제목', closeAt: later(market.closeAt, minute), ruleVersion: 2 })
          .where(eq(markets.id, market.id));
        // In a savepoint, so the refusal leaves the write above to commit.
        expect(
          await guarded(
            tx.transaction((savepoint) =>
              savepoint
                .update(markets)
                .set({ title: '다른 시장' })
                .where(eq(markets.id, other.market.id)),
            ),
          ),
        ).toEqual(RULES_HELD);
      });
      expect(await guarded(setMarket(market.id, { title: '보충 뒤' }))).toEqual(RULES_HELD);
      await t.db.transaction(async (tx) => {
        await allowRuleSupplement(tx, other.market.id);
        await allowRuleSupplement(tx, market.id); // a later call names another market instead
        expect(
          await guarded(
            tx.update(markets).set({ title: '다른 시장' }).where(eq(markets.id, other.market.id)),
          ),
        ).toEqual(RULES_HELD);
      });
      expect(await t.db.select().from(markets).where(eq(markets.id, market.id))).toMatchObject([
        { title: '보충한 제목', ruleVersion: 2 },
      ]);

      // A market with no version is not held (a draft up to SCHEDULED, or one opened before #80),
      // and its first version (null → 1, the open's) is no change of a held one.
      const unversioned = await createMarket(t.db);
      await setMarket(unversioned.id, {
        title: '#80 전의 시장',
        closeAt: later(unversioned.closeAt, minute),
      });
      await setMarket(unversioned.id, { ruleVersion: 1 });
      expect(await guarded(setMarket(unversioned.id, { title: '이제 고정' }))).toEqual(RULES_HELD);
    });

    it('refuses a change of a versioned market’s sources outside a supplement', async () => {
      const { market } = await createOpenedMarket(t.db);
      const unversioned = await createMarket(t.db, {
        fallbackSources: [{ name: '대체', url: 'https://example.org' }],
      });
      const sourceOf = (marketId: string, priority: number) =>
        and(eq(marketSources.marketId, marketId), eq(marketSources.priority, priority));
      const before = await t.db
        .select()
        .from(marketSources)
        .where(eq(marketSources.marketId, market.id));
      expect(before).toHaveLength(1);
      // An insert, an update, a delete — and a row moved in from a market with no version.
      for (const write of [
        t.db
          .insert(marketSources)
          .values({ marketId: market.id, priority: 1, name: '대체', url: 'https://example.org' }),
        t.db.update(marketSources).set({ name: '고친 출처' }).where(sourceOf(market.id, 0)),
        t.db.delete(marketSources).where(sourceOf(market.id, 0)),
        t.db.update(marketSources).set({ marketId: market.id }).where(sourceOf(unversioned.id, 1)),
      ]) {
        expect(await guarded(write)).toEqual(SOURCES_HELD);
      }
      // …and out of it to one with no version.
      expect(
        await guarded(
          t.db
            .update(marketSources)
            .set({ marketId: unversioned.id, priority: 2 })
            .where(sourceOf(market.id, 0)),
        ),
      ).toEqual(SOURCES_HELD);
      // An update that changes nothing is no change.
      await t.db.update(marketSources).set({ name: before[0]!.name }).where(sourceOf(market.id, 0));
      expect(
        await t.db.select().from(marketSources).where(eq(marketSources.marketId, market.id)),
      ).toEqual(before);
      // With the setting naming the market, the set is replaced as an edit replaces it.
      await t.db.transaction(async (tx) => {
        await allowRuleSupplement(tx, market.id);
        await tx.delete(marketSources).where(eq(marketSources.marketId, market.id));
        await tx.insert(marketSources).values([
          { marketId: market.id, priority: 0, name: '보충한 1차', url: 'https://example.com/1' },
          { marketId: market.id, priority: 1, name: '보충한 대체', url: 'https://example.com/2' },
        ]);
      });
      expect(
        (await t.db.select().from(marketSources).where(eq(marketSources.marketId, market.id)))
          .map((row) => row.name)
          .sort(),
      ).toEqual(['보충한 1차', '보충한 대체']);
      // A market with no version keeps every write.
      await t.db
        .update(marketSources)
        .set({ name: '고친 대체' })
        .where(sourceOf(unversioned.id, 1));
      await t.db.delete(marketSources).where(eq(marketSources.marketId, unversioned.id));
    });

    it('makes a source write racing the open wait for it, then refuses it', async () => {
      // The open holds the market row; a write of its sources reads the market FOR SHARE, so it
      // waits for the open's COMMIT and reads the version the open wrote — not the null before,
      // which would let a source in after v1 recorded the set.
      const { market } = await createScheduledMarket(t.db);
      await prepareMarketMakerOpening(t.db, market.id);
      let opened!: () => void;
      const opening = new Promise<void>((resolve) => (opened = resolve));
      let commit!: () => void;
      const committing = new Promise<void>((resolve) => (commit = resolve));
      const open = t.db.transaction(async (tx) => {
        await lockMarket(tx, market.id);
        const [current] = await tx
          .select()
          .from(markets)
          .where(eq(markets.id, market.id))
          .for('update');
        const now = await clockTimestamp(tx);
        const result = await openScheduledMarket(tx, {
          market: current!,
          now,
          actorId: null,
          source: 'job',
        });
        opened();
        await committing;
        return result;
      });
      await opening;
      let settled = false;
      const writing = guarded(
        t.db.insert(marketSources).values({
          marketId: market.id,
          priority: 1,
          name: '늦은 대체',
          url: 'https://example.org',
        }),
      ).finally(() => (settled = true));
      try {
        let waiting = false;
        for (let attempt = 0; attempt < 250 && !waiting && !settled; attempt++) {
          const { rows } = await t.db.execute<{ waiting: number }>(sql`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()
              AND wait_event_type = 'Lock' AND query ILIKE '%market_sources%'`);
          waiting = (rows[0]?.waiting ?? 0) > 0;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(waiting).toBe(true);
      } finally {
        commit();
      }
      expect(await open).toMatchObject({ opened: true, ruleVersion: 1 });
      expect(await writing).toEqual(SOURCES_HELD);
      const [v1] = await t.db
        .select()
        .from(marketRuleVersions)
        .where(eq(marketRuleVersions.marketId, market.id));
      expect(v1?.content.fallbackSources).toEqual([]);
      expect(
        await t.db.select().from(marketSources).where(eq(marketSources.marketId, market.id)),
      ).toHaveLength(1);
    });
  });

  describe('market pauses (migration 0054, #114)', () => {
    /** The note a pause row carries in these cases. */
    const NOTE = '거래를 멈추고 검토한다.';

    /** A PAUSED market, its `paused` event and the admin who paused: what a pause row names. */
    async function pausedFixture() {
      const market = await createMarket(t.db, { status: 'paused' });
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const [event] = await t.db
        .insert(marketEvents)
        .values({
          marketId: market.id,
          type: 'paused',
          actorId: admin.id,
          fromStatus: 'open',
          toStatus: 'paused',
        })
        .returning();
      return { market, admin, event: event! };
    }

    /** A `market_pause_decision` request about `marketId`, approved by another admin. */
    async function approvedDecision(marketId: string) {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: approver } = await createUser(t.db, { role: 'admin' });
      const request = await createApprovalRequest(t.db, {
        kind: MARKET_PAUSE_DECISION_APPROVAL_KIND,
        targetType: 'market',
        targetId: marketId,
        payload: { pauseId: randomUUID(), path: 'resume', reviewResult: 'judgeable' },
        requestedBy: requester.id,
        decision: { status: 'approved', by: approver.id },
      });
      return { approver, request };
    }

    /** The refusal the guard raises: 23000 with its message. */
    async function guarded(write: Promise<unknown>) {
      const error = await write.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return { state: sqlState(error), message: errorMessage(error) };
    }

    it('adds market_pauses with its keys, CHECKs and indexes', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'market_pauses'
        ORDER BY ordinal_position`);
      const instant = 'timestamp with time zone';
      expect(columns).toEqual([
        { column: 'id', type: 'uuid', nullable: 'NO', default: 'gen_random_uuid()' },
        { column: 'market_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'reason', type: 'character varying', nullable: 'NO', default: null },
        { column: 'note', type: 'text', nullable: 'NO', default: null },
        { column: 'result_published_at', type: instant, nullable: 'YES', default: null },
        { column: 'paused_at', type: instant, nullable: 'NO', default: null },
        { column: 'paused_by', type: 'text', nullable: 'YES', default: null },
        { column: 'pause_event_id', type: 'bigint', nullable: 'NO', default: null },
        { column: 'review_result', type: 'character varying', nullable: 'YES', default: null },
        { column: 'end_kind', type: 'character varying', nullable: 'YES', default: null },
        { column: 'ended_at', type: instant, nullable: 'YES', default: null },
        { column: 'ended_by', type: 'text', nullable: 'YES', default: null },
        { column: 'end_event_id', type: 'bigint', nullable: 'YES', default: null },
        { column: 'end_approval_id', type: 'uuid', nullable: 'YES', default: null },
      ]);
      const { rows: constraints } = await t.db.execute<{
        name: string;
        type: string;
        action: string;
      }>(sql`
        SELECT conname AS name, contype AS type, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'market_pauses'::regclass ORDER BY conname`);
      // Every reference RESTRICTs (`r`): a market, an event, a request and an account outlive no
      // pause.
      expect(constraints).toEqual([
        {
          name: 'market_pauses_end_approval_id_approval_requests_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'market_pauses_end_approval_id_unique', type: 'u', action: ' ' },
        { name: 'market_pauses_end_check', type: 'c', action: ' ' },
        { name: 'market_pauses_end_event_id_market_events_id_fk', type: 'f', action: 'r' },
        { name: 'market_pauses_end_kind_check', type: 'c', action: ' ' },
        { name: 'market_pauses_ended_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'market_pauses_market_id_markets_id_fk', type: 'f', action: 'r' },
        { name: 'market_pauses_note_check', type: 'c', action: ' ' },
        { name: 'market_pauses_pause_event_id_market_events_id_fk', type: 'f', action: 'r' },
        { name: 'market_pauses_paused_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'market_pauses_pkey', type: 'p', action: ' ' },
        { name: 'market_pauses_reason_check', type: 'c', action: ' ' },
        { name: 'market_pauses_result_published_at_check', type: 'c', action: ' ' },
        { name: 'market_pauses_review_check', type: 'c', action: ' ' },
        { name: 'market_pauses_review_result_check', type: 'c', action: ' ' },
        { name: 'market_pauses_system_actor_check', type: 'c', action: ' ' },
      ]);
      const { rows: indexes } = await t.db.execute<{ name: string; definition: string }>(sql`
        SELECT indexname AS name, indexdef AS definition FROM pg_indexes
        WHERE tablename = 'market_pauses' ORDER BY indexname`);
      expect(indexes).toEqual([
        {
          name: 'market_pauses_end_approval_id_unique',
          definition: expect.stringContaining('(end_approval_id)') as unknown,
        },
        {
          name: 'market_pauses_market_id_lasting_unique',
          definition: expect.stringMatching(
            /^CREATE UNIQUE INDEX .+ \(market_id\) WHERE \(ended_at IS NULL\)$/,
          ) as unknown,
        },
        {
          name: 'market_pauses_market_id_paused_at_idx',
          definition: expect.stringContaining('(market_id, paused_at)') as unknown,
        },
        {
          name: 'market_pauses_pkey',
          definition: expect.stringContaining('(id)') as unknown,
        },
      ]);
    });

    it('holds each pause to its reason, note, publication instant, end and review', async () => {
      const { market, admin, event } = await pausedFixture();
      const { approver, request } = await approvedDecision(market.id);
      const pausedAt = new Date(Date.now() - 60_000);
      const lasting = {
        marketId: market.id,
        reason: 'ledger_failure' as string,
        note: NOTE,
        pausedAt,
        pausedBy: admin.id,
        pauseEventId: event.id,
      };
      const resumed = {
        endKind: 'resumed' as string,
        endedAt: new Date(pausedAt.getTime() + 1_000),
        endedBy: approver.id,
        endEventId: event.id,
        endApprovalId: request.id,
      };
      const atClose = {
        endKind: 'closed_at_close',
        endedAt: new Date(pausedAt.getTime() + 1_000),
        endEventId: event.id,
      };
      const insert = (values: Record<string, unknown>) =>
        t.db
          .insert(marketPauses)
          .values({ ...lasting, ...values } as typeof marketPauses.$inferInsert)
          .returning();
      const refused = (constraint: string) => ({ state: '23514', constraint });
      const cases: [Record<string, unknown>, string][] = [
        // The three reasons only (#173 item 3).
        [{ reason: 'bot_stop' }, 'market_pauses_reason_check'],
        // A note of 1–500 characters, not blank.
        [{ note: '' }, 'market_pauses_note_check'],
        [{ note: '  ' }, 'market_pauses_note_check'],
        [{ note: '가'.repeat(501) }, 'market_pauses_note_check'],
        // The publication instant: exactly an early result's, never after the pause.
        [{ reason: 'early_result' }, 'market_pauses_result_published_at_check'],
        [{ resultPublishedAt: pausedAt }, 'market_pauses_result_published_at_check'],
        [
          { reason: 'early_result', resultPublishedAt: new Date(pausedAt.getTime() + 1) },
          'market_pauses_result_published_at_check',
        ],
        // The end: kind, instant and event together, never before the pause; an approver and a
        // request exactly for an approved path's end.
        [{ endKind: 'closed_at_close' }, 'market_pauses_end_check'],
        [{ ...atClose, endEventId: null }, 'market_pauses_end_check'],
        [{ ...atClose, endKind: null }, 'market_pauses_end_check'],
        [{ ...atClose, endedAt: new Date(pausedAt.getTime() - 1) }, 'market_pauses_end_check'],
        [{ ...atClose, endedBy: approver.id }, 'market_pauses_end_check'],
        [{ ...atClose, endApprovalId: request.id }, 'market_pauses_end_check'],
        [{ ...resumed, endedBy: null }, 'market_pauses_end_check'],
        [{ ...resumed, endApprovalId: null }, 'market_pauses_end_check'],
        [{ ...resumed, endKind: 'early_closed', endApprovalId: null }, 'market_pauses_end_check'],
        [{ ...atClose, endKind: 'voided' }, 'market_pauses_end_kind_check'],
        // The review result: exactly a basis_change pause ended by an approved path's, and
        // not_judgeable only with an early close.
        [{ reason: 'basis_change', ...resumed }, 'market_pauses_review_check'],
        [{ ...resumed, reviewResult: 'judgeable' }, 'market_pauses_review_check'],
        [{ reason: 'basis_change', reviewResult: 'judgeable' }, 'market_pauses_review_check'],
        [
          { reason: 'basis_change', ...atClose, reviewResult: 'judgeable' },
          'market_pauses_review_check',
        ],
        [
          { reason: 'basis_change', ...resumed, reviewResult: 'not_judgeable' },
          'market_pauses_review_check',
        ],
        [
          { reason: 'basis_change', ...resumed, reviewResult: 'maybe' },
          'market_pauses_review_result_check',
        ],
      ];
      for (const [values, constraint] of cases) {
        expect(await refusal(insert(values)), JSON.stringify(values)).toEqual(refused(constraint));
      }

      // What each reason and end takes, one row per market for the lasting ones.
      const accepted = [
        { note: '가'.repeat(500), ...atClose },
        { reason: 'early_result', resultPublishedAt: pausedAt, ...atClose },
        { reason: 'basis_change', ...atClose },
        {
          reason: 'basis_change',
          ...resumed,
          endKind: 'early_closed',
          reviewResult: 'not_judgeable',
        },
      ];
      for (const values of accepted) {
        const [row] = await insert(values);
        expect(row, JSON.stringify(values)).toMatchObject(values);
      }
      const [current] = await insert({});
      expect(current).toMatchObject({ endKind: null, endedAt: null, reviewResult: null });
      // One lasting pause per market; ended ones beside it, and another market's lasting one.
      expect(await refusal(insert({}))).toEqual({
        state: '23505',
        constraint: 'market_pauses_market_id_lasting_unique',
      });
      const { market: other, admin: otherAdmin, event: otherEvent } = await pausedFixture();
      await insert({ marketId: other.id, pausedBy: otherAdmin.id, pauseEventId: otherEvent.id });
      // One pause per approved request; a market, an event and an account that exist.
      expect(await refusal(insert({ marketId: other.id, ...resumed }))).toEqual({
        state: '23505',
        constraint: 'market_pauses_end_approval_id_unique',
      });
      expect(await refusal(insert({ marketId: randomUUID() }))).toEqual({
        state: '23503',
        constraint: 'market_pauses_market_id_markets_id_fk',
      });
      expect(await refusal(insert({ ...atClose, pauseEventId: event.id + 1_000_000 }))).toEqual({
        state: '23503',
        constraint: 'market_pauses_pause_event_id_market_events_id_fk',
      });
      expect(await refusal(insert({ ...atClose, endEventId: event.id + 1_000_000 }))).toEqual({
        state: '23503',
        constraint: 'market_pauses_end_event_id_market_events_id_fk',
      });
      expect(await refusal(insert({ ...atClose, pausedBy: 'nobody' }))).toEqual({
        state: '23503',
        constraint: 'market_pauses_paused_by_user_id_fk',
      });

      // Relations: a market's pauses, a pause's market, people, events and request.
      const [ended] = await t.db
        .select()
        .from(marketPauses)
        .where(eq(marketPauses.endApprovalId, request.id));
      const read = await t.db.query.marketPauses.findFirst({
        where: eq(marketPauses.id, ended!.id),
        with: {
          market: true,
          pausedByUser: true,
          pauseEvent: true,
          endedByUser: true,
          endEvent: true,
          endApproval: true,
        },
      });
      expect(read).toMatchObject({
        market: { id: market.id },
        pausedByUser: { id: admin.id },
        pauseEvent: { id: event.id, type: 'paused' },
        endedByUser: { id: approver.id },
        endEvent: { id: event.id },
        endApproval: { id: request.id, kind: MARKET_PAUSE_DECISION_APPROVAL_KIND },
      });
      const withPauses = await t.db.query.markets.findFirst({
        where: eq(markets.id, market.id),
        with: { pauses: true },
      });
      expect(withPauses?.pauses).toHaveLength(accepted.length + 1);
      const people = await t.db.query.user.findFirst({
        where: eq(user.id, approver.id),
        with: { marketPauseEnds: true, marketPauses: true },
      });
      expect(people?.marketPauseEnds.map((row) => row.id)).toEqual([ended!.id]);
      expect(people?.marketPauses).toEqual([]);
    });

    it('lets an UPDATE only end a lasting pause, once, and keeps every pause: no DELETE, whoever writes', async () => {
      const { market, admin, event } = await pausedFixture();
      const { approver, request } = await approvedDecision(market.id);
      const [pause] = await t.db
        .insert(marketPauses)
        .values({
          marketId: market.id,
          reason: 'basis_change',
          note: NOTE,
          pausedAt: new Date(Date.now() - 60_000),
          pausedBy: admin.id,
          pauseEventId: event.id,
        })
        .returning();
      const where = eq(marketPauses.id, pause!.id);
      const end = {
        endKind: 'resumed' as const,
        endedAt: new Date(),
        endedBy: approver.id,
        endEventId: event.id,
        endApprovalId: request.id,
        reviewResult: 'judgeable' as const,
      };
      const changesOnlyByItsEnd = {
        state: '23000',
        message: expect.stringContaining('changes only once, by its end') as unknown,
      };
      const keepsWhatItRecorded = {
        state: '23000',
        message: expect.stringContaining('keeps what its pause recorded') as unknown,
      };
      // A lasting pause takes no change but its end, and its end changes nothing it recorded.
      expect(
        await guarded(t.db.update(marketPauses).set({ note: '고친 메모' }).where(where)),
      ).toEqual(changesOnlyByItsEnd);
      for (const change of [
        { note: '고친 메모' },
        { reason: 'ledger_failure' as const, reviewResult: null },
        { pausedAt: new Date() },
        { pausedBy: approver.id },
        { marketId: (await createMarket(t.db)).id },
      ]) {
        expect(
          await guarded(
            t.db
              .update(marketPauses)
              .set({ ...end, ...change })
              .where(where),
          ),
          JSON.stringify(change),
        ).toEqual(keepsWhatItRecorded);
      }
      const [ended] = await t.db.update(marketPauses).set(end).where(where).returning();
      expect(ended).toEqual({ ...pause, ...end });
      // An ended pause takes no change at all — another end included.
      for (const change of [{ endedAt: new Date() }, { endKind: 'early_closed' as const }]) {
        expect(
          await guarded(t.db.update(marketPauses).set(change).where(where)),
          JSON.stringify(change),
        ).toEqual(changesOnlyByItsEnd);
      }
      // buddha_app may not DELETE one (migration 0054's REVOKE), and the owner neither.
      expect((await refusal(t.db.delete(marketPauses).where(where))).state).toBe('42501');
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        expect(await guarded(owner.delete(marketPauses).where(where))).toEqual({
          state: '23000',
          message: expect.stringContaining('is a permanent record and takes no DELETE') as unknown,
        });
        expect(
          await guarded(owner.update(marketPauses).set({ note: '고친 메모' }).where(where)),
        ).toEqual(changesOnlyByItsEnd);
      } finally {
        await closeDb(owner);
      }
      expect(await t.db.select().from(marketPauses).where(where)).toEqual([ended]);
      const { rows: privileges } = await t.db.execute<{ privilege: string; held: boolean }>(sql`
        SELECT p AS privilege, has_table_privilege('buddha_app', 'market_pauses', p) AS held
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p`);
      expect(privileges).toEqual([
        { privilege: 'SELECT', held: true },
        { privilege: 'INSERT', held: true },
        { privilege: 'UPDATE', held: true },
        { privilege: 'DELETE', held: false },
      ]);
    });
  });

  describe('market judgements (migration 0055, #152)', () => {
    const MINUTE = 60_000;
    const PUBLISHED_AT = new Date('2026-11-02T03:00:00.000Z');
    const DAY_WINDOW = 1_440;

    /** A market judged at PUBLISHED_AT, its registrant, approver and `provisional` event. */
    async function judgedFixture() {
      const market = await createMarket(t.db, {
        status: 'provisional',
        resolvedResult: 'YES',
        disputeDeadline: new Date(PUBLISHED_AT.getTime() + DAY_WINDOW * MINUTE),
      });
      const { user: registrant } = await createUser(t.db, { role: 'admin' });
      const { user: approver } = await createUser(t.db, { role: 'admin' });
      const [event] = await t.db
        .insert(marketEvents)
        .values({
          marketId: market.id,
          type: 'provisional',
          actorId: approver.id,
          fromStatus: 'closed',
          toStatus: 'provisional',
          createdAt: PUBLISHED_AT,
        })
        .returning();
      return { market, registrant, approver, event: event! };
    }

    /** A `market_judgement` request about `marketId` by `registrant`, approved by `approver`. */
    async function approvedRequest(marketId: string, registrant: string, approver: string) {
      return createApprovalRequest(t.db, {
        kind: MARKET_JUDGEMENT_APPROVAL_KIND,
        targetType: 'market',
        targetId: marketId,
        payload: { result: 'YES' },
        requestedBy: registrant,
        reason: '발표를 확인했다.',
        decision: { status: 'approved', by: approver },
      });
    }

    /** A judgement row of the fixture, every column as an approval of a YES writes it. */
    async function judgementRow() {
      const fixture = await judgedFixture();
      const request = await approvedRequest(
        fixture.market.id,
        fixture.registrant.id,
        fixture.approver.id,
      );
      const row = {
        marketId: fixture.market.id,
        version: 1,
        result: 'YES' as string,
        sourcePriority: 0 as number | null,
        sourceName: '통계청' as string | null,
        sourceUrl: 'https://example.com/source' as string | null,
        fallbackReason: null as string | null,
        voidReason: null as string | null,
        evidenceLinks: ['https://example.com/evidence'] as (string | null)[],
        evidenceDescription: '발표를 확인했다.',
        collectedAt: new Date(PUBLISHED_AT.getTime() - MINUTE),
        ruleVersion: 1 as number | null,
        eventDeadlineConfirmed: false,
        disputeWindowMinutes: DAY_WINDOW,
        publishedAt: PUBLISHED_AT,
        disputeDeadline: new Date(PUBLISHED_AT.getTime() + DAY_WINDOW * MINUTE),
        approvalId: request.id,
        registeredBy: fixture.registrant.id,
        approvedBy: fixture.approver.id,
        provisionalEventId: fixture.event.id,
      };
      return { ...fixture, request, row };
    }

    const insertJudgement = (values: Record<string, unknown>) =>
      t.db
        .insert(marketJudgements)
        .values(values as typeof marketJudgements.$inferInsert)
        .returning();

    /** The refusal the guard raises: 23000 with its message. */
    async function guarded(write: Promise<unknown>) {
      const error = await write.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return { state: sqlState(error), message: errorMessage(error) };
    }

    it('adds market_judgements with its keys, CHECKs and references, and the market’s judgement columns', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'market_judgements'
        ORDER BY ordinal_position`);
      const instant = 'timestamp with time zone';
      expect(columns).toEqual([
        { column: 'market_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'version', type: 'integer', nullable: 'NO', default: null },
        { column: 'result', type: 'USER-DEFINED', nullable: 'NO', default: null },
        { column: 'source_priority', type: 'smallint', nullable: 'YES', default: null },
        { column: 'source_name', type: 'character varying', nullable: 'YES', default: null },
        { column: 'source_url', type: 'character varying', nullable: 'YES', default: null },
        { column: 'fallback_reason', type: 'text', nullable: 'YES', default: null },
        { column: 'void_reason', type: 'text', nullable: 'YES', default: null },
        { column: 'evidence_links', type: 'ARRAY', nullable: 'NO', default: null },
        { column: 'evidence_description', type: 'text', nullable: 'NO', default: null },
        { column: 'collected_at', type: instant, nullable: 'NO', default: null },
        { column: 'rule_version', type: 'integer', nullable: 'YES', default: null },
        { column: 'event_deadline_confirmed', type: 'boolean', nullable: 'NO', default: null },
        { column: 'dispute_window_minutes', type: 'integer', nullable: 'NO', default: null },
        { column: 'published_at', type: instant, nullable: 'NO', default: null },
        { column: 'dispute_deadline', type: instant, nullable: 'NO', default: null },
        { column: 'approval_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'registered_by', type: 'text', nullable: 'NO', default: null },
        { column: 'approved_by', type: 'text', nullable: 'NO', default: null },
        { column: 'provisional_event_id', type: 'bigint', nullable: 'NO', default: null },
        { column: 'created_at', type: instant, nullable: 'NO', default: 'now()' },
        // Migration 0057 (#176): the 정정 사유, added last.
        { column: 'correction_reason', type: 'text', nullable: 'YES', default: null },
      ]);
      const { rows: constraints } = await t.db.execute<{
        name: string;
        type: string;
        action: string;
      }>(sql`
        SELECT conname AS name, contype AS type, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'market_judgements'::regclass ORDER BY conname`);
      // Every reference RESTRICTs (`r`): a market, a request, an event and an account outlive no
      // judgement.
      expect(constraints).toEqual([
        {
          name: 'market_judgements_approval_id_approval_requests_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'market_judgements_approval_id_unique', type: 'u', action: ' ' },
        { name: 'market_judgements_approved_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'market_judgements_approver_check', type: 'c', action: ' ' },
        { name: 'market_judgements_correction_reason_check', type: 'c', action: ' ' },
        { name: 'market_judgements_dispute_check', type: 'c', action: ' ' },
        { name: 'market_judgements_evidence_check', type: 'c', action: ' ' },
        { name: 'market_judgements_fallback_reason_check', type: 'c', action: ' ' },
        { name: 'market_judgements_market_id_markets_id_fk', type: 'f', action: 'r' },
        { name: 'market_judgements_market_id_version_pk', type: 'p', action: ' ' },
        {
          name: 'market_judgements_provisional_event_id_market_events_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'market_judgements_registered_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'market_judgements_source_check', type: 'c', action: ' ' },
        { name: 'market_judgements_version_check', type: 'c', action: ' ' },
        { name: 'market_judgements_void_reason_check', type: 'c', action: ' ' },
      ]);

      // The market's current version and deadline, null by default, and the CHECKs on them.
      const { rows: marketColumns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'markets'
          AND column_name IN ('judgement_version', 'dispute_deadline', 'dispute_until')
        ORDER BY ordinal_position`);
      expect(marketColumns).toEqual([
        { column: 'judgement_version', type: 'integer', nullable: 'YES', default: null },
        { column: 'dispute_deadline', type: instant, nullable: 'YES', default: null },
      ]);
      const { rows: checks } = await t.db.execute<{ name: string; def: string }>(sql`
        SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conrelid = 'markets'::regclass
          AND conname IN ('markets_judgement_version_check', 'markets_provisional_check')
        ORDER BY conname`);
      expect(checks).toEqual([
        { name: 'markets_judgement_version_check', def: 'CHECK ((judgement_version >= 1))' },
        {
          name: 'markets_provisional_check',
          def:
            "CHECK (((status <> 'provisional'::market_status) OR ((judgement_version IS NOT NULL)" +
            ' AND (dispute_deadline IS NOT NULL) AND (resolved_result IS NOT NULL))))',
        },
      ]);
    });

    it('holds each judgement to its source, reasons, evidence, deadline and approver', async () => {
      const { market, registrant, approver, event, row } = await judgementRow();
      const refused = (constraint: string) => ({ state: '23514', constraint });
      const voidNone = {
        result: 'VOID',
        sourcePriority: null,
        sourceName: null,
        sourceUrl: null,
        voidReason: '판정 불가로 조기 마감했다.',
      };
      const fallback = { sourcePriority: 1, fallbackReason: '1차 출처가 발표하지 않았다.' };
      const cases: [Record<string, unknown>, string][] = [
        // Versions from 1, the market's and the rules'.
        // (With a reason: a version other than 1 takes one since migration 0057.)
        [{ version: 0, correctionReason: '사유' }, 'market_judgements_version_check'],
        [{ ruleVersion: 0 }, 'market_judgements_version_check'],
        // The source: all three or none, a priority of the rules, none only for a VOID.
        [{ sourceName: null }, 'market_judgements_source_check'],
        [{ sourceUrl: null }, 'market_judgements_source_check'],
        [{ ...voidNone, sourceName: '통계청' }, 'market_judgements_source_check'],
        [{ sourcePriority: 4, fallbackReason: '이유' }, 'market_judgements_source_check'],
        [{ sourcePriority: -1 }, 'market_judgements_source_check'],
        [{ ...voidNone, result: 'NO', voidReason: null }, 'market_judgements_source_check'],
        // A fallback's reason: exactly for a fallback source, trimmed non-blank, at most 500.
        [{ ...fallback, fallbackReason: null }, 'market_judgements_fallback_reason_check'],
        [{ fallbackReason: '이유' }, 'market_judgements_fallback_reason_check'],
        [{ ...voidNone, fallbackReason: '이유' }, 'market_judgements_fallback_reason_check'],
        [{ ...fallback, fallbackReason: '  ' }, 'market_judgements_fallback_reason_check'],
        [
          { ...fallback, fallbackReason: '가'.repeat(501) },
          'market_judgements_fallback_reason_check',
        ],
        // A VOID's reason: exactly for a VOID, trimmed non-blank, at most 500.
        [{ ...voidNone, voidReason: null }, 'market_judgements_void_reason_check'],
        [{ voidReason: '이유' }, 'market_judgements_void_reason_check'],
        [{ ...voidNone, voidReason: ' ' }, 'market_judgements_void_reason_check'],
        [{ ...voidNone, voidReason: '가'.repeat(501) }, 'market_judgements_void_reason_check'],
        // The evidence: 1..5 links with no null, a description, collected by the publication.
        [{ evidenceLinks: [] }, 'market_judgements_evidence_check'],
        [
          { evidenceLinks: Array.from({ length: 6 }, (_, i) => `https://example.com/${i}`) },
          'market_judgements_evidence_check',
        ],
        [{ evidenceLinks: ['https://example.com/a', null] }, 'market_judgements_evidence_check'],
        [{ evidenceDescription: '' }, 'market_judgements_evidence_check'],
        [{ evidenceDescription: '   ' }, 'market_judgements_evidence_check'],
        [{ evidenceDescription: '가'.repeat(501) }, 'market_judgements_evidence_check'],
        [{ collectedAt: new Date(PUBLISHED_AT.getTime() + 1) }, 'market_judgements_evidence_check'],
        // The window 1..10,080 minutes and the deadline exactly the publication plus it.
        [
          { disputeWindowMinutes: 0, disputeDeadline: PUBLISHED_AT },
          'market_judgements_dispute_check',
        ],
        [
          {
            disputeWindowMinutes: 10_081,
            disputeDeadline: new Date(PUBLISHED_AT.getTime() + 10_081 * MINUTE),
          },
          'market_judgements_dispute_check',
        ],
        [
          { disputeDeadline: new Date(PUBLISHED_AT.getTime() + DAY_WINDOW * MINUTE + 1) },
          'market_judgements_dispute_check',
        ],
        [{ disputeWindowMinutes: 60 }, 'market_judgements_dispute_check'],
        // Never approved by its registrant.
        [{ approvedBy: registrant.id }, 'market_judgements_approver_check'],
      ];
      for (const [values, constraint] of cases) {
        expect(
          await refusal(insertJudgement({ ...row, ...values })),
          JSON.stringify(values),
        ).toEqual(refused(constraint));
      }

      // What each result and source takes: the fixture's YES on the primary source, a fallback
      // with its reason, a VOID with no source and one naming a source, and the bounds.
      const [primary] = await insertJudgement(row);
      expect(primary).toMatchObject({ ...row, createdAt: expect.any(Date) as unknown });
      const accepted = [
        { ...fallback, sourcePriority: 3, result: 'NO' },
        voidNone,
        { result: 'VOID', voidReason: '규칙의 출처로 판정할 수 없다.' },
        {
          evidenceLinks: Array.from({ length: 5 }, (_, i) => `https://example.com/${i}`),
          evidenceDescription: '가'.repeat(500),
          collectedAt: PUBLISHED_AT,
          ruleVersion: null,
          eventDeadlineConfirmed: true,
          disputeWindowMinutes: 1,
          disputeDeadline: new Date(PUBLISHED_AT.getTime() + MINUTE),
        },
        {
          disputeWindowMinutes: 10_080,
          disputeDeadline: new Date(PUBLISHED_AT.getTime() + 10_080 * MINUTE),
        },
      ];
      for (const [index, values] of accepted.entries()) {
        const request = await approvedRequest(market.id, registrant.id, approver.id);
        // A later version is a correction's, with its reason (migration 0057).
        const [made] = await insertJudgement({
          ...row,
          ...values,
          version: index + 2,
          correctionReason: '1차 출처가 발표를 정정했다.',
          approvalId: request.id,
        });
        expect(made, JSON.stringify(values)).toMatchObject(values);
      }

      // One judgement per (market, version) and per request; a market, an event and accounts that
      // exist.
      const another = await approvedRequest(market.id, registrant.id, approver.id);
      expect(await refusal(insertJudgement({ ...row, approvalId: another.id }))).toEqual({
        state: '23505',
        constraint: 'market_judgements_market_id_version_pk',
      });
      // Version 99 is a correction's: with its reason (migration 0057).
      const corrected = { ...row, version: 99, correctionReason: '1차 출처가 발표를 정정했다.' };
      expect(await refusal(insertJudgement(corrected))).toEqual({
        state: '23505',
        constraint: 'market_judgements_approval_id_unique',
      });
      const fresh = { ...corrected, approvalId: another.id };
      expect(await refusal(insertJudgement({ ...fresh, marketId: randomUUID() }))).toEqual({
        state: '23503',
        constraint: 'market_judgements_market_id_markets_id_fk',
      });
      expect(
        await refusal(insertJudgement({ ...fresh, provisionalEventId: event.id + 1_000_000 })),
      ).toEqual({
        state: '23503',
        constraint: 'market_judgements_provisional_event_id_market_events_id_fk',
      });
      expect(await refusal(insertJudgement({ ...fresh, registeredBy: 'nobody' }))).toEqual({
        state: '23503',
        constraint: 'market_judgements_registered_by_user_id_fk',
      });
      expect(await refusal(insertJudgement({ ...fresh, approvalId: randomUUID() }))).toEqual({
        state: '23503',
        constraint: 'market_judgements_approval_id_approval_requests_id_fk',
      });

      // Relations: a market's judgements, a judgement's market, request, people and event.
      const read = await t.db.query.marketJudgements.findFirst({
        where: and(eq(marketJudgements.marketId, market.id), eq(marketJudgements.version, 1)),
        with: {
          market: true,
          approval: true,
          registeredByUser: true,
          approvedByUser: true,
          provisionalEvent: true,
        },
      });
      expect(read).toMatchObject({
        market: { id: market.id },
        approval: { id: row.approvalId, kind: MARKET_JUDGEMENT_APPROVAL_KIND },
        registeredByUser: { id: registrant.id },
        approvedByUser: { id: approver.id },
        provisionalEvent: { id: event.id, type: 'provisional' },
      });
      const withJudgements = await t.db.query.markets.findFirst({
        where: eq(markets.id, market.id),
        with: { judgements: true },
      });
      expect(withJudgements?.judgements).toHaveLength(accepted.length + 1);
      const people = await t.db.query.user.findFirst({
        where: eq(user.id, approver.id),
        with: { judgementsApproved: true, judgementsRegistered: true },
      });
      expect(people?.judgementsApproved).toHaveLength(accepted.length + 1);
      expect(people?.judgementsRegistered).toEqual([]);
    });

    it('keeps every judgement as it was approved: no UPDATE, no DELETE, whoever writes', async () => {
      const { row } = await judgementRow();
      const [made] = await insertJudgement(row);
      const where = and(
        eq(marketJudgements.marketId, row.marketId),
        eq(marketJudgements.version, 1),
      );
      // buddha_app may neither UPDATE nor DELETE one (migration 0055's REVOKE)…
      expect(
        (await refusal(t.db.update(marketJudgements).set({ voidReason: '고친 이유' }).where(where)))
          .state,
      ).toBe('42501');
      expect((await refusal(t.db.delete(marketJudgements).where(where))).state).toBe('42501');
      // …and the owner neither: the trigger refuses both, a change of the deadline included.
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        expect(
          await guarded(
            owner
              .update(marketJudgements)
              .set({ disputeDeadline: new Date(), disputeWindowMinutes: 1 })
              .where(where),
          ),
        ).toEqual({
          state: '23000',
          message: expect.stringContaining('is a permanent record and takes no UPDATE') as unknown,
        });
        expect(await guarded(owner.delete(marketJudgements).where(where))).toEqual({
          state: '23000',
          message: expect.stringContaining('is a permanent record and takes no DELETE') as unknown,
        });
      } finally {
        await closeDb(owner);
      }
      expect(await t.db.select().from(marketJudgements).where(where)).toEqual([made]);
      const { rows: privileges } = await t.db.execute<{ privilege: string; held: boolean }>(sql`
        SELECT p AS privilege, has_table_privilege('buddha_app', 'market_judgements', p) AS held
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p`);
      expect(privileges).toEqual([
        { privilege: 'SELECT', held: true },
        { privilege: 'INSERT', held: true },
        { privilege: 'UPDATE', held: false },
        { privilege: 'DELETE', held: false },
      ]);
    });

    it('holds a PROVISIONAL market to its version, deadline and result, and no other status', async () => {
      const deadline = new Date(Date.now() + DAY_WINDOW * MINUTE);
      const provisional = { status: 'provisional' as const, resolvedResult: 'NO' as const };
      for (const missing of [
        { judgementVersion: null },
        { disputeDeadline: null },
        { resolvedResult: null },
      ]) {
        expect(
          await refusal(createMarket(t.db, { ...provisional, ...missing })),
          JSON.stringify(missing),
        ).toEqual({ state: '23514', constraint: 'markets_provisional_check' });
      }
      expect(await refusal(createMarket(t.db, { ...provisional, judgementVersion: 0 }))).toEqual({
        state: '23514',
        constraint: 'markets_judgement_version_check',
      });
      // A PROVISIONAL row loses none of them by an UPDATE either.
      const market = await createMarket(t.db, {
        ...provisional,
        judgementVersion: 2,
        disputeDeadline: deadline,
      });
      expect(market).toMatchObject({ judgementVersion: 2, disputeDeadline: deadline });
      expect(
        await refusal(
          t.db.update(markets).set({ disputeDeadline: null }).where(eq(markets.id, market.id)),
        ),
      ).toEqual({ state: '23514', constraint: 'markets_provisional_check' });
      // Every other status takes none of them: a market judged by the interim route before #152
      // (D4) has neither version nor deadline; one confirmed since keeps both.
      const interim = await createMarket(t.db, { status: 'resolved', resolvedResult: 'YES' });
      expect(interim).toMatchObject({ judgementVersion: null, disputeDeadline: null });
      const confirmed = await createMarket(t.db, {
        status: 'settled',
        resolvedResult: 'NO',
        judgementVersion: 1,
        disputeDeadline: new Date(Date.now() - MINUTE),
      });
      expect(confirmed.judgementVersion).toBe(1);
      // createMarket's PROVISIONAL default: version 1, a deadline a day ahead and a YES.
      const made = await createMarket(t.db, { status: 'provisional' });
      expect(made).toMatchObject({ judgementVersion: 1, resolvedResult: 'YES' });
      expect(made.disputeDeadline!.getTime()).toBeGreaterThan(Date.now());
    });

    it('serves the confirmation scan from the PROVISIONAL markets’ deadlines and the holds (the partial indexes)', async () => {
      const { rows: indexes } = await t.db.execute<{ definition: string }>(sql`
        SELECT indexdef AS definition FROM pg_indexes
        WHERE tablename = 'markets' AND indexname = 'markets_provisional_dispute_deadline_idx'`);
      expect(indexes).toEqual([
        {
          definition: expect.stringMatching(
            /\(dispute_deadline, id\) WHERE \(status = 'provisional'::market_status\)$/,
          ) as unknown,
        },
      ]);
      for (let index = 0; index < 20; index += 1) {
        await createMarket(t.db, {
          status: index % 2 === 0 ? 'provisional' : 'resolved',
          resolvedResult: 'YES',
          disputeDeadline: new Date(Date.now() + (index - 10) * MINUTE),
          judgementVersion: 1,
        });
      }
      // Markets past their deadline with a dispute of each status (#175): the pending and the
      // accepted one hold theirs, in the disputes' partial index.
      const disputed: Record<string, string> = {};
      for (const status of [
        'pending',
        'accepted',
        'dismissed',
        'retracted',
        'closed_by_correction',
      ] as const) {
        disputed[status] = (
          await createDispute(t.db, {
            status,
            market: { publishedAt: new Date(Date.now() - 2 * DAY_WINDOW * MINUTE) },
          })
        ).market.id;
      }
      // And one past its deadline a waiting correction holds (#176); a few retracted requests of
      // other markets give the approval requests' indexes rows to skip.
      const corrected = (
        await createProvisionalMarket(t.db, {
          publishedAt: new Date(Date.now() - 2 * DAY_WINDOW * MINUTE),
        })
      ).market.id;
      await createCorrectionRequest(t.db, { marketId: corrected });
      for (let index = 0; index < 5; index += 1) {
        const { market: other } = await createProvisionalMarket(t.db);
        await createApprovalRequest(t.db, {
          kind: MARKET_JUDGEMENT_APPROVAL_KIND,
          targetType: 'market',
          targetId: other.id,
          payload: {},
          requestedBy: (await createUser(t.db, { role: 'admin' })).user.id,
          retracted: {},
        });
      }
      // A table this small would be scanned whole, or read through a bitmap, or through any index
      // and sorted — with the anti-join, sorting these few rows costs the planner less than reading
      // them in order — so it is told not to, on the statistics of these rows: the worker's own
      // query (`dueProvisionalMarkets`, its NOT EXISTS included) is then read in the order of the
      // deadline index, and the holds from the disputes' partial index.
      await analyze('markets');
      await analyze('market_disputes');
      await analyze('approval_requests');
      const plan = await t.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL enable_seqscan = off`);
        await tx.execute(sql`SET LOCAL enable_bitmapscan = off`);
        await tx.execute(sql`SET LOCAL enable_sort = off`);
        const result = await tx.execute<{ 'QUERY PLAN': string }>(
          sql`EXPLAIN ${dueProvisionalMarkets(tx).getSQL()}`,
        );
        return result.rows.map((planRow) => planRow['QUERY PLAN']).join('\n');
      });
      expect(plan).toMatch(/Index (Only )?Scan using markets_provisional_dispute_deadline_idx/);
      expect(plan).toMatch(/Index (Only )?Scan using market_disputes_holding_idx/);
      // The waiting corrections (#176): by an index of the approval requests, never sequentially —
      // the few pending ones hashed once from the queue's partial index, or each market's looked
      // up in the target index, as the planner costs them.
      expect(plan).toMatch(
        /Index (Only )?Scan using approval_requests_(pending_requested_at|target)_idx/,
      );
      expect(plan).not.toMatch(/Sort/);
      const { rows: disputeIndexes } = await t.db.execute<{ definition: string }>(sql`
        SELECT indexdef AS definition FROM pg_indexes
        WHERE tablename = 'market_disputes' AND indexname = 'market_disputes_holding_idx'`);
      expect(disputeIndexes).toEqual([
        {
          definition: expect.stringMatching(
            /\(market_id, judgement_version\) WHERE \(\(status\)::text = ANY \(.*'pending'.*'accepted'.*\)\)$/,
          ) as unknown,
        },
      ]);
      // And it returns what the scan confirms: the due markets nothing holds, the earliest first.
      const due = (await dueProvisionalMarkets(t.db)).map((row) => row.id);
      expect(due.slice(0, 3).sort()).toEqual(
        [disputed.dismissed, disputed.retracted, disputed.closed_by_correction].sort(),
      );
      expect(due).not.toContain(disputed.pending);
      expect(due).not.toContain(disputed.accepted);
      expect(due).not.toContain(corrected);
    });
  });

  describe('market disputes (migration 0056, #175)', () => {
    const LINK = 'https://example.com/evidence';

    /** The refusal the guard raises: 23000 with its message. */
    async function guarded(write: Promise<unknown>) {
      const error = await write.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return { state: sqlState(error), message: errorMessage(error) };
    }

    /** A PROVISIONAL market with its judgement, a member, an admin and a pending dispute's row. */
    async function disputeFixture() {
      const { market, judgement } = await createProvisionalMarket(t.db);
      const { user: member } = await createUser(t.db);
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const submittedAt = new Date(judgement.publishedAt.getTime() + 1);
      const row = {
        marketId: market.id,
        judgementVersion: 1,
        userId: member.id,
        links: [LINK] as (string | null)[],
        reason: '발표 원문과 다르다.',
        status: 'pending' as string,
        submittedAt,
        decidedBy: null as string | null,
        decidedAt: null as Date | null,
        decisionReason: null as string | null,
        retractedAt: null as Date | null,
        purgedAt: null as Date | null,
      };
      return { market, judgement, member, decider, row };
    }

    const insertDispute = (values: Record<string, unknown>) =>
      t.db
        .insert(marketDisputes)
        .values(values as typeof marketDisputes.$inferInsert)
        .returning();

    it('adds market_disputes with its keys, CHECKs, indexes and references, and the market’s hold count', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'market_disputes'
        ORDER BY ordinal_position`);
      const instant = 'timestamp with time zone';
      expect(columns).toEqual([
        { column: 'id', type: 'uuid', nullable: 'NO', default: 'gen_random_uuid()' },
        { column: 'market_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'judgement_version', type: 'integer', nullable: 'NO', default: null },
        { column: 'user_id', type: 'text', nullable: 'NO', default: null },
        { column: 'links', type: 'ARRAY', nullable: 'NO', default: null },
        { column: 'reason', type: 'text', nullable: 'NO', default: null },
        {
          column: 'status',
          type: 'character varying',
          nullable: 'NO',
          default: "'pending'::character varying",
        },
        { column: 'submitted_at', type: instant, nullable: 'NO', default: null },
        { column: 'decided_by', type: 'text', nullable: 'YES', default: null },
        { column: 'decided_at', type: instant, nullable: 'YES', default: null },
        { column: 'decision_reason', type: 'text', nullable: 'YES', default: null },
        { column: 'retracted_at', type: instant, nullable: 'YES', default: null },
        { column: 'purged_at', type: instant, nullable: 'YES', default: null },
        // Migration 0057 (#176): 정정으로 종결's instant, added last.
        { column: 'closed_at', type: instant, nullable: 'YES', default: null },
      ]);
      const { rows: constraints } = await t.db.execute<{
        name: string;
        type: string;
        action: string;
      }>(sql`
        SELECT conname AS name, contype AS type, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'market_disputes'::regclass ORDER BY conname`);
      expect(constraints).toEqual([
        { name: 'market_disputes_closed_check', type: 'c', action: ' ' },
        { name: 'market_disputes_decided_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'market_disputes_decision_check', type: 'c', action: ' ' },
        { name: 'market_disputes_judgement_fk', type: 'f', action: 'r' },
        { name: 'market_disputes_links_check', type: 'c', action: ' ' },
        {
          name: 'market_disputes_market_id_judgement_version_user_id_unique',
          type: 'u',
          action: ' ',
        },
        { name: 'market_disputes_pkey', type: 'p', action: ' ' },
        { name: 'market_disputes_purged_check', type: 'c', action: ' ' },
        { name: 'market_disputes_reason_check', type: 'c', action: ' ' },
        { name: 'market_disputes_retracted_check', type: 'c', action: ' ' },
        { name: 'market_disputes_status_check', type: 'c', action: ' ' },
        { name: 'market_disputes_user_id_user_id_fk', type: 'f', action: 'r' },
      ]);
      const { rows: indexes } = await t.db.execute<{ name: string; definition: string }>(sql`
        SELECT indexname AS name, indexdef AS definition FROM pg_indexes
        WHERE tablename = 'market_disputes' ORDER BY indexname`);
      expect(indexes.map((index) => index.name)).toEqual([
        'market_disputes_ended_at_idx',
        'market_disputes_holding_idx',
        'market_disputes_market_id_judgement_version_user_id_unique',
        'market_disputes_pending_submitted_at_idx',
        'market_disputes_pkey',
        'market_disputes_user_id_submitted_at_idx',
      ]);
      const definition = (name: string) => indexes.find((index) => index.name === name)?.definition;
      // The closure too since migration 0057 (#176).
      expect(definition('market_disputes_ended_at_idx')).toMatch(
        /\(COALESCE\(decided_at, retracted_at, closed_at\), id\) WHERE \(\(status\)::text <> 'pending'::text\)$/,
      );
      expect(definition('market_disputes_pending_submitted_at_idx')).toMatch(
        /\(submitted_at, id\) WHERE \(\(status\)::text = 'pending'::text\)$/,
      );
      expect(definition('market_disputes_user_id_submitted_at_idx')).toMatch(
        /\(user_id, submitted_at, id\)$/,
      );
      // The market's mirror: an integer, 0 unless written, with its two CHECKs.
      const { rows: hold } = await t.db.execute<{
        type: string;
        nullable: string;
        default: string;
      }>(
        sql`
          SELECT data_type AS type, is_nullable AS nullable, column_default AS "default"
          FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'markets'
            AND column_name = 'dispute_hold_count'`,
      );
      expect(hold).toEqual([{ type: 'integer', nullable: 'NO', default: '0' }]);
      const { rows: marketChecks } = await t.db.execute<{ name: string }>(sql`
        SELECT conname AS name FROM pg_constraint
        WHERE conrelid = 'markets'::regclass AND conname LIKE 'markets_dispute_hold%'
        ORDER BY conname`);
      expect(marketChecks.map((check) => check.name)).toEqual([
        'markets_dispute_hold_count_check',
        'markets_dispute_hold_status_check',
      ]);
    });

    it('holds a dispute to its CHECKs, its judgement and accounts, and one per member per version', async () => {
      const { market, member, decider, row } = await disputeFixture();
      const later = new Date(row.submittedAt.getTime() + 1_000);
      const decided = {
        status: 'dismissed',
        decidedBy: decider.id,
        decidedAt: new Date(row.submittedAt.getTime() + 1),
        decisionReason: '바꿀 것이 없다.',
      };
      const refused = (constraint: string) => ({ state: '23514', constraint });
      const cases: [Record<string, unknown>, string][] = [
        [{ status: 'withdrawn' }, 'market_disputes_status_check'],
        // A status of migration 0057 (#176), refused without its instant.
        [{ status: 'closed_by_correction' }, 'market_disputes_closed_check'],
        [{ links: [] }, 'market_disputes_links_check'],
        [
          { links: Array.from({ length: 6 }, (_, i) => `${LINK}/${i}`) },
          'market_disputes_links_check',
        ],
        [{ links: [LINK, null] }, 'market_disputes_links_check'],
        [{ links: sql`ARRAY[ARRAY['a'], ARRAY['b']]` }, 'market_disputes_links_check'],
        [{ reason: '' }, 'market_disputes_reason_check'],
        [{ reason: '   ' }, 'market_disputes_reason_check'],
        [{ reason: '가'.repeat(2_001) }, 'market_disputes_reason_check'],
        // The decision: all three exactly for dismissed or accepted, its reason 1..500, not before
        // the submission.
        [{ status: 'dismissed' }, 'market_disputes_decision_check'],
        [{ ...decided, decidedBy: null }, 'market_disputes_decision_check'],
        [{ ...decided, decidedAt: null }, 'market_disputes_decision_check'],
        [{ ...decided, decisionReason: null }, 'market_disputes_decision_check'],
        [{ ...decided, decisionReason: ' ' }, 'market_disputes_decision_check'],
        [{ ...decided, decisionReason: '가'.repeat(501) }, 'market_disputes_decision_check'],
        [
          { ...decided, decidedAt: new Date(row.submittedAt.getTime() - 1) },
          'market_disputes_decision_check',
        ],
        [{ ...decided, status: 'pending' }, 'market_disputes_decision_check'],
        [{ ...decided, status: 'retracted', retractedAt: later }, 'market_disputes_decision_check'],
        // The retraction: its instant exactly for retracted, not before the submission.
        [{ status: 'retracted' }, 'market_disputes_retracted_check'],
        [{ retractedAt: later }, 'market_disputes_retracted_check'],
        [
          { status: 'retracted', retractedAt: new Date(row.submittedAt.getTime() - 1) },
          'market_disputes_retracted_check',
        ],
        // Emptied: decided or retracted, at or after its end, the two empty.
        [{ purgedAt: later, links: [], reason: '' }, 'market_disputes_purged_check'],
        [{ ...decided, purgedAt: later }, 'market_disputes_links_check'],
        [{ ...decided, purgedAt: later, links: [] }, 'market_disputes_reason_check'],
        [
          { ...decided, purgedAt: row.submittedAt, links: [], reason: '' },
          'market_disputes_purged_check',
        ],
      ];
      for (const [values, constraint] of cases) {
        expect(await refusal(insertDispute({ ...row, ...values })), JSON.stringify(values)).toEqual(
          refused(constraint),
        );
      }
      // What each status takes, and the bounds.
      const accepted = [
        { links: Array.from({ length: 5 }, (_, i) => `${LINK}/${i}`), reason: '가'.repeat(2_000) },
        { ...decided, decisionReason: '가'.repeat(500) },
        { ...decided, status: 'accepted' },
        { status: 'retracted', retractedAt: row.submittedAt },
        { ...decided, purgedAt: decided.decidedAt, links: [], reason: '' },
      ];
      for (const values of accepted) {
        const { user: other } = await createUser(t.db);
        const [made] = await insertDispute({ ...row, ...values, userId: other.id });
        expect(made, JSON.stringify(values)).toMatchObject(values);
      }
      // One per member per version, whatever its status; a judgement and accounts that exist.
      const [first] = await insertDispute(row);
      expect(
        await refusal(insertDispute({ ...row, status: 'retracted', retractedAt: later })),
      ).toEqual({
        state: '23505',
        constraint: 'market_disputes_market_id_judgement_version_user_id_unique',
      });
      expect(await refusal(insertDispute({ ...row, judgementVersion: 2 }))).toEqual({
        state: '23503',
        constraint: 'market_disputes_judgement_fk',
      });
      const unjudged = await createMarket(t.db, { status: 'provisional' });
      expect(await refusal(insertDispute({ ...row, marketId: unjudged.id }))).toEqual({
        state: '23503',
        constraint: 'market_disputes_judgement_fk',
      });
      expect(await refusal(insertDispute({ ...row, userId: 'nobody' }))).toEqual({
        state: '23503',
        constraint: 'market_disputes_user_id_user_id_fk',
      });
      expect(
        await refusal(
          insertDispute({ ...row, ...decided, userId: decider.id, decidedBy: 'nobody' }),
        ),
      ).toEqual({ state: '23503', constraint: 'market_disputes_decided_by_user_id_fk' });

      // Relations: a dispute's market, judgement and two accounts, and back.
      const read = await t.db.query.marketDisputes.findFirst({
        where: eq(marketDisputes.id, first!.id),
        with: { market: true, judgement: true, submitter: true, decider: true },
      });
      expect(read).toMatchObject({
        market: { id: market.id },
        judgement: { marketId: market.id, version: 1 },
        submitter: { id: member.id },
        decider: null,
      });
      const withDisputes = await t.db.query.markets.findFirst({
        where: eq(markets.id, market.id),
        with: { disputes: true, judgements: { with: { disputes: true } } },
      });
      expect(withDisputes?.disputes).toHaveLength(accepted.length + 1);
      expect(withDisputes?.judgements[0]?.disputes).toHaveLength(accepted.length + 1);
      const people = await t.db.query.user.findFirst({
        where: eq(user.id, decider.id),
        with: { disputesDecided: true, disputesSubmitted: true },
      });
      expect(people?.disputesDecided).toHaveLength(3);
      expect(people?.disputesSubmitted).toEqual([]);
    });

    it('lets an UPDATE only decide or retract a pending dispute, or the retention empty an ended one once; no DELETE, whoever writes', async () => {
      const { member, decider, row } = await disputeFixture();
      const later = new Date(row.submittedAt.getTime() + 1_000);
      const [pending] = await insertDispute(row);
      const where = eq(marketDisputes.id, pending!.id);
      const decision = {
        status: 'dismissed' as const,
        decidedBy: decider.id,
        decidedAt: new Date(row.submittedAt.getTime() + 1),
        decisionReason: '바꿀 것이 없다.',
      };
      // Migration 0057's message (#176): a closure by a correction and accepted → pending too.
      const changesOnce = {
        state: '23000',
        message: expect.stringContaining(
          'moves only from pending to dismissed, accepted, retracted or closed_by_correction, or from accepted back to pending',
        ) as unknown,
      };
      const keepsItsSubmission = {
        state: '23000',
        message: expect.stringContaining('keeps what its submission recorded') as unknown,
      };
      const emptiedAlone = {
        state: '23000',
        message: expect.stringContaining('is emptied by its retention alone') as unknown,
      };
      // A pending dispute takes no change but its decision or retraction, and that changes nothing
      // its submission recorded.
      expect(
        await guarded(t.db.update(marketDisputes).set({ reason: '고친 사유' }).where(where)),
      ).toEqual(changesOnce);
      expect(
        await guarded(t.db.update(marketDisputes).set({ status: 'pending' }).where(where)),
      ).toEqual(changesOnce);
      for (const change of [
        { reason: '고친 사유' },
        { links: ['https://example.com/other'] },
        { submittedAt: later },
        { userId: decider.id },
        { judgementVersion: 2 },
      ]) {
        expect(
          await guarded(
            t.db
              .update(marketDisputes)
              .set({ ...decision, ...change })
              .where(where),
          ),
          JSON.stringify(change),
        ).toEqual(keepsItsSubmission);
      }
      // Not emptied while pending: the purge branch passes, the CHECK refuses.
      expect(
        await refusal(
          t.db.update(marketDisputes).set({ purgedAt: later, links: [], reason: '' }).where(where),
        ),
      ).toEqual({ state: '23514', constraint: 'market_disputes_purged_check' });
      const [dismissed] = await t.db.update(marketDisputes).set(decision).where(where).returning();
      expect(dismissed).toEqual({ ...pending, ...decision });
      // A dismissed dispute takes no other move, nor a second decision, nor a 철회, nor a closure.
      for (const change of [
        { status: 'accepted' as const },
        { status: 'pending' as const, decidedBy: null, decidedAt: null, decisionReason: null },
        { decisionReason: '다른 사유' },
        { status: 'retracted' as const, retractedAt: later },
        { status: 'closed_by_correction' as const, closedAt: later },
      ]) {
        expect(
          await guarded(t.db.update(marketDisputes).set(change).where(where)),
          JSON.stringify(change),
        ).toEqual(changesOnce);
      }
      // The retention empties it once: the links and the reason, nothing else.
      const purgedAt = new Date(decision.decidedAt.getTime() + 1);
      for (const change of [
        { links: [LINK] },
        { reason: '남긴 사유' },
        { links: [], reason: '', status: 'accepted' as const },
        { links: [], reason: '', decisionReason: '다른 사유' },
      ]) {
        expect(
          await guarded(
            t.db
              .update(marketDisputes)
              .set({ purgedAt, links: [], reason: '', ...change })
              .where(where),
          ),
          JSON.stringify(change),
        ).toEqual(emptiedAlone);
      }
      const [purged] = await t.db
        .update(marketDisputes)
        .set({ purgedAt, links: [], reason: '' })
        .where(where)
        .returning();
      expect(purged).toEqual({ ...dismissed, purgedAt, links: [], reason: '' });
      expect(
        await guarded(t.db.update(marketDisputes).set({ purgedAt: later }).where(where)),
      ).toEqual(changesOnce);
      // A retraction is the other move from pending.
      const { user: other } = await createUser(t.db);
      const [second] = await insertDispute({ ...row, userId: other.id });
      const retractedAt = new Date(row.submittedAt.getTime() + 5);
      const [retracted] = await t.db
        .update(marketDisputes)
        .set({ status: 'retracted', retractedAt })
        .where(eq(marketDisputes.id, second!.id))
        .returning();
      expect(retracted).toEqual({ ...second, status: 'retracted', retractedAt });

      // buddha_app may not DELETE one (migration 0056's REVOKE), and the owner neither; nor does
      // the owner rewrite one.
      expect((await refusal(t.db.delete(marketDisputes).where(where))).state).toBe('42501');
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        expect(await guarded(owner.delete(marketDisputes).where(where))).toEqual({
          state: '23000',
          message: expect.stringContaining('is a permanent record and takes no DELETE') as unknown,
        });
        expect(
          await guarded(owner.update(marketDisputes).set({ reason: '고친 사유' }).where(where)),
        ).toEqual(changesOnce);
        expect(
          await guarded(
            owner
              .update(marketDisputes)
              .set({
                status: 'dismissed',
                decidedBy: member.id,
                decidedAt: later,
                decisionReason: '사유',
              })
              .where(eq(marketDisputes.id, second!.id)),
          ),
        ).toEqual(changesOnce);
      } finally {
        await closeDb(owner);
      }
      expect(await t.db.select().from(marketDisputes).where(where)).toEqual([purged]);
      const { rows: privileges } = await t.db.execute<{ privilege: string; held: boolean }>(sql`
        SELECT p AS privilege, has_table_privilege('buddha_app', 'market_disputes', p) AS held
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p`);
      expect(privileges).toEqual([
        { privilege: 'SELECT', held: true },
        { privilege: 'INSERT', held: true },
        { privilege: 'UPDATE', held: true },
        { privilege: 'DELETE', held: false },
      ]);
    });

    it('holds the mirror at 0 or more, and above 0 on a PROVISIONAL market alone', async () => {
      const provisional = await createMarket(t.db, { status: 'provisional', disputeHoldCount: 2 });
      expect(provisional.disputeHoldCount).toBe(2);
      expect((await createMarket(t.db)).disputeHoldCount).toBe(0);
      expect(
        await refusal(createMarket(t.db, { status: 'provisional', disputeHoldCount: -1 })),
      ).toEqual({ state: '23514', constraint: 'markets_dispute_hold_count_check' });
      for (const status of MARKET_STATUSES.filter((value) => value !== 'provisional')) {
        expect(
          await refusal(createMarket(t.db, { status, resolvedResult: 'YES', disputeHoldCount: 1 })),
          status,
        ).toEqual({ state: '23514', constraint: 'markets_dispute_hold_status_check' });
      }
      // A PROVISIONAL market that still counts one cannot leave PROVISIONAL.
      expect(
        await refusal(
          t.db.update(markets).set({ status: 'resolved' }).where(eq(markets.id, provisional.id)),
        ),
      ).toEqual({ state: '23514', constraint: 'markets_dispute_hold_status_check' });
      // The purge records take the new kind (retention_purges_kind_check, 0056).
      const [purge] = await t.db
        .insert(retentionPurges)
        .values({ kind: 'market_disputes', count: 1, periodDays: 30, ranAt: new Date() })
        .returning();
      expect(purge).toMatchObject({ kind: 'market_disputes', outcome: 'done' });
    });
  });

  describe('judgement corrections (migration 0057, #176)', () => {
    const LINK = 'https://example.com/evidence';
    const REASON = '1차 출처가 발표를 정정했다.';

    /** The refusal the guard raises: 23000 with its message. */
    async function guarded(write: Promise<unknown>) {
      const error = await write.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return { state: sqlState(error), message: errorMessage(error) };
    }

    /** A `judgement_corrected` event and an approved `market_judgement` request of `marketId`. */
    async function correctionOf(marketId: string, registrant: string, approver: string) {
      const [event] = await t.db
        .insert(marketEvents)
        .values({ marketId, type: 'judgement_corrected', actorId: approver })
        .returning();
      const request = await createApprovalRequest(t.db, {
        kind: MARKET_JUDGEMENT_APPROVAL_KIND,
        targetType: 'market',
        targetId: marketId,
        payload: { result: 'NO' },
        requestedBy: registrant,
        reason: '정정 발표를 확인했다.',
        decision: { status: 'approved', by: approver },
      });
      return { approvalId: request.id, provisionalEventId: event!.id };
    }

    it('adds the 정정 사유, the closure’s instant and the correction mirror, each with its CHECK', async () => {
      const { rows: columns } = await t.db.execute<{
        table: string;
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT table_name AS "table", column_name AS "column", data_type AS type,
          is_nullable AS nullable, column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND (table_name, column_name) IN (
          ('market_judgements', 'correction_reason'), ('market_disputes', 'closed_at'),
          ('markets', 'correction_pending'))
        ORDER BY table_name`);
      expect(columns).toEqual([
        {
          table: 'market_disputes',
          column: 'closed_at',
          type: 'timestamp with time zone',
          nullable: 'YES',
          default: null,
        },
        {
          table: 'market_judgements',
          column: 'correction_reason',
          type: 'text',
          nullable: 'YES',
          default: null,
        },
        {
          table: 'markets',
          column: 'correction_pending',
          type: 'boolean',
          nullable: 'NO',
          default: 'false',
        },
      ]);
      const refused = (constraint: string) => ({ state: '23514', constraint });

      // The 정정 사유: exactly for a version after the first, trimmed non-blank, at most 500.
      const { market, judgement } = await createProvisionalMarket(t.db);
      const v2 = {
        ...judgement,
        version: 2,
        correctionReason: REASON,
        ...(await correctionOf(market.id, judgement.registeredBy, judgement.approvedBy)),
      };
      const insertJudgement = (values: Record<string, unknown>) =>
        t.db
          .insert(marketJudgements)
          .values({ ...v2, ...values } as typeof marketJudgements.$inferInsert)
          .returning();
      const { market: fresh } = await createProvisionalMarket(t.db);
      for (const values of [
        { correctionReason: null },
        { correctionReason: '   ' },
        { correctionReason: '가'.repeat(501) },
        // Version 1 takes none (another market's v1, so no key is in the way).
        {
          marketId: fresh.id,
          version: 1,
          ...(await correctionOf(fresh.id, judgement.registeredBy, judgement.approvedBy)),
        },
      ]) {
        expect(await refusal(insertJudgement(values)), JSON.stringify(values)).toEqual(
          refused('market_judgements_correction_reason_check'),
        );
      }
      const [made] = await insertJudgement({ correctionReason: '가'.repeat(500) });
      expect(made).toMatchObject({ version: 2, correctionReason: '가'.repeat(500) });

      // 정정으로 종결: its instant exactly for that status, not before the submission; no decision
      // and no 철회 with it; emptied only from its instant on.
      const { user: member } = await createUser(t.db);
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const submittedAt = new Date(judgement.publishedAt.getTime() + 1);
      const closedAt = new Date(submittedAt.getTime() + 1_000);
      const row = {
        marketId: market.id,
        judgementVersion: 1,
        userId: member.id,
        links: [LINK],
        reason: '발표 원문과 다르다.',
        status: 'closed_by_correction',
        submittedAt,
        closedAt,
      };
      const insertDispute = (values: Record<string, unknown>) =>
        t.db
          .insert(marketDisputes)
          .values({ ...row, ...values } as typeof marketDisputes.$inferInsert)
          .returning();
      const cases: [Record<string, unknown>, string][] = [
        [{ closedAt: null }, 'market_disputes_closed_check'],
        [{ status: 'pending' }, 'market_disputes_closed_check'],
        [{ status: 'retracted', retractedAt: closedAt }, 'market_disputes_closed_check'],
        [{ closedAt: new Date(submittedAt.getTime() - 1) }, 'market_disputes_closed_check'],
        [
          { decidedBy: decider.id, decidedAt: closedAt, decisionReason: '사유' },
          'market_disputes_decision_check',
        ],
        [{ retractedAt: closedAt }, 'market_disputes_retracted_check'],
        [
          { purgedAt: new Date(closedAt.getTime() - 1), links: [], reason: '' },
          'market_disputes_purged_check',
        ],
      ];
      for (const [values, constraint] of cases) {
        expect(await refusal(insertDispute(values)), JSON.stringify(values)).toEqual(
          refused(constraint),
        );
      }
      for (const values of [
        { closedAt: submittedAt },
        { purgedAt: closedAt, links: [], reason: '' },
      ]) {
        const { user: other } = await createUser(t.db);
        const [closed] = await insertDispute({ ...values, userId: other.id });
        expect(closed, JSON.stringify(values)).toMatchObject({
          status: 'closed_by_correction',
          ...values,
        });
      }

      // The correction mirror: false unless written, true on a PROVISIONAL market alone, and a
      // market that still says a correction waits cannot leave PROVISIONAL.
      expect(market.correctionPending).toBe(false);
      for (const status of MARKET_STATUSES.filter((value) => value !== 'provisional')) {
        expect(
          await refusal(
            createMarket(t.db, { status, resolvedResult: 'YES', correctionPending: true }),
          ),
          status,
        ).toEqual(refused('markets_correction_pending_status_check'));
      }
      const waiting = await createMarket(t.db, { status: 'provisional', correctionPending: true });
      expect(waiting.correctionPending).toBe(true);
      expect(
        await refusal(
          t.db.update(markets).set({ status: 'resolved' }).where(eq(markets.id, waiting.id)),
        ),
      ).toEqual(refused('markets_correction_pending_status_check'));
      const at = await clockTimestamp(t.db);
      expect(
        await t.db.transaction((tx) =>
          setCorrectionPending(tx, { marketId: waiting.id, pending: false, now: at }),
        ),
      ).toMatchObject({ correctionPending: false, updatedAt: at });
    });

    it('lets the trigger close a pending dispute and reopen an accepted one, and still nothing else, whoever writes', async () => {
      const { market, judgement } = await createProvisionalMarket(t.db);
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const submittedAt = new Date(judgement.publishedAt.getTime() + 1);
      const decision = {
        status: 'accepted' as const,
        decidedBy: decider.id,
        decidedAt: new Date(submittedAt.getTime() + 1),
        decisionReason: '정정이 필요하다.',
      };
      const cleared = { decidedBy: null, decidedAt: null, decisionReason: null };
      const later = new Date(submittedAt.getTime() + 1_000);
      const dispute = async (values: Record<string, unknown> = {}) => {
        const { user: member } = await createUser(t.db);
        const [made] = await t.db
          .insert(marketDisputes)
          .values({
            marketId: market.id,
            judgementVersion: 1,
            userId: member.id,
            links: [LINK],
            reason: '발표 원문과 다르다.',
            submittedAt,
            ...values,
          } as typeof marketDisputes.$inferInsert)
          .returning();
        return made!;
      };
      const update = (id: string, values: Record<string, unknown>) =>
        t.db
          .update(marketDisputes)
          .set(values as Partial<typeof marketDisputes.$inferInsert>)
          .where(eq(marketDisputes.id, id))
          .returning();
      const moves = {
        state: '23000',
        message: expect.stringContaining(
          'moves only from pending to dismissed, accepted, retracted or closed_by_correction, or from accepted back to pending',
        ) as unknown,
      };

      // pending → closed_by_correction, at its instant, and nothing leaves that status.
      const pending = await dispute();
      const [closed] = await update(pending.id, {
        status: 'closed_by_correction',
        closedAt: later,
      });
      expect(closed).toEqual({ ...pending, status: 'closed_by_correction', closedAt: later });
      for (const change of [
        { status: 'pending', closedAt: null },
        { ...decision, status: 'dismissed', closedAt: null },
        { closedAt: new Date(later.getTime() + 1) },
      ]) {
        expect(await guarded(update(pending.id, change)), JSON.stringify(change)).toEqual(moves);
      }

      // accepted → pending, its decision cleared — the CHECK holds that — and decided again.
      const accepted = await dispute(decision);
      expect(await refusal(update(accepted.id, { status: 'pending' }))).toEqual({
        state: '23514',
        constraint: 'market_disputes_decision_check',
      });
      for (const change of [
        { status: 'dismissed' },
        { status: 'retracted', retractedAt: later, ...cleared },
        { status: 'closed_by_correction', closedAt: later, ...cleared },
      ]) {
        expect(await guarded(update(accepted.id, change)), JSON.stringify(change)).toEqual(moves);
      }
      expect(
        await guarded(update(accepted.id, { status: 'pending', ...cleared, reason: '고친 사유' })),
      ).toEqual({
        state: '23000',
        message: expect.stringContaining('keeps what its submission recorded') as unknown,
      });
      const [reopened] = await update(accepted.id, { status: 'pending', ...cleared });
      expect(reopened).toEqual({ ...accepted, status: 'pending', ...cleared });
      const [again] = await update(accepted.id, { ...decision, status: 'dismissed' });
      expect(again).toMatchObject({ status: 'dismissed', decidedBy: decider.id });

      // The retention empties a closed one once, its instant kept; an emptied accepted one never
      // goes back to pending.
      const emptied = { purgedAt: later, links: [], reason: '' };
      expect(
        await guarded(update(pending.id, { ...emptied, closedAt: new Date(later.getTime() + 1) })),
      ).toEqual({
        state: '23000',
        message: expect.stringContaining('is emptied by its retention alone') as unknown,
      });
      const [purged] = await update(pending.id, emptied);
      expect(purged).toEqual({ ...closed, ...emptied });
      const old = await dispute(decision);
      await update(old.id, emptied);
      expect(await guarded(update(old.id, { status: 'pending', ...cleared }))).toEqual(moves);

      // The owner neither: the trigger is every role's.
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        expect(
          await guarded(
            owner
              .update(marketDisputes)
              .set({ status: 'pending', closedAt: null })
              .where(eq(marketDisputes.id, pending.id)),
          ),
        ).toEqual(moves);
        const another = await dispute(decision);
        const [ownerReopened] = await owner
          .update(marketDisputes)
          .set({ status: 'pending', ...cleared })
          .where(eq(marketDisputes.id, another.id))
          .returning();
        expect(ownerReopened).toMatchObject({ status: 'pending', decidedBy: null });
      } finally {
        await closeDb(owner);
      }
    });

    it('writes a correction as the helpers do: v2 with v1’s window, the closures, the mirrors', async () => {
      // The whole write, through the factory over correctMarketJudgement: what each new column
      // and CHECK holds once a real correction has run (packages/db market-judgement.test.ts
      // covers the helper itself).
      const { market } = await createProvisionalMarket(t.db, { disputeWindowMinutes: 30 });
      const pending = (await createDispute(t.db, { marketId: market.id })).dispute;
      const corrected = await createCorrectedMarket(t.db, { marketId: market.id });
      expect(corrected.judgement).toMatchObject({
        version: 2,
        disputeWindowMinutes: 30,
        correctionReason: expect.any(String) as unknown,
      });
      const [closed] = await t.db
        .select()
        .from(marketDisputes)
        .where(eq(marketDisputes.id, pending.id));
      expect(closed).toMatchObject({
        status: 'closed_by_correction',
        closedAt: corrected.judgement.publishedAt,
      });
      expect(corrected.market).toMatchObject({
        disputeHoldCount: 0,
        correctionPending: false,
        statusEventId: corrected.eventId,
      });
    });
  });

  describe('judgement delay records (migration 0058, #142)', () => {
    const REASON = '1차 출처의 발표가 늦어진다.';
    const HOUR = 60 * 60 * 1000;
    const RECORDED_AT = new Date('2026-11-02T03:00:00.000Z');

    /** The refusal the guard raises: 23000 with its message. */
    async function guarded(write: Promise<unknown>) {
      const error = await write.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return { state: sqlState(error), message: errorMessage(error) };
    }

    /** A `judgement_delay_recorded` event of `marketId` by `actorId`: what a record row names. */
    async function delayEvent(marketId: string, actorId: string) {
      const [event] = await t.db
        .insert(marketEvents)
        .values({ marketId, type: 'judgement_delay_recorded', actorId, createdAt: RECORDED_AT })
        .returning();
      return event!;
    }

    /** A CLOSED market, an admin and an event: a record row of the market, every column given. */
    async function delayRow() {
      const market = await createMarket(t.db, { status: 'closed' });
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const event = await delayEvent(market.id, admin.id);
      const row = {
        marketId: market.id,
        reason: REASON,
        nextReviewAt: new Date(RECORDED_AT.getTime() + 24 * HOUR),
        marketStatus: 'closed' as string,
        judgementVersion: null as number | null,
        recordedBy: admin.id,
        recordedAt: RECORDED_AT,
        eventId: event.id,
      };
      return { market, admin, event, row };
    }

    const insertDelay = (values: Record<string, unknown>) =>
      t.db
        .insert(marketJudgementDelays)
        .values(values as typeof marketJudgementDelays.$inferInsert)
        .returning();

    it('adds market_judgement_delays with its keys, CHECKs and index', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        udt: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, udt_name AS udt,
          is_nullable AS nullable, column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'market_judgement_delays'
        ORDER BY ordinal_position`);
      const instant = { type: 'timestamp with time zone', udt: 'timestamptz' };
      expect(columns).toEqual([
        { column: 'id', type: 'uuid', udt: 'uuid', nullable: 'NO', default: 'gen_random_uuid()' },
        { column: 'market_id', type: 'uuid', udt: 'uuid', nullable: 'NO', default: null },
        { column: 'reason', type: 'text', udt: 'text', nullable: 'NO', default: null },
        { column: 'next_review_at', ...instant, nullable: 'NO', default: null },
        // The markets' own status enum, held to two of its values by a CHECK.
        {
          column: 'market_status',
          type: 'USER-DEFINED',
          udt: 'market_status',
          nullable: 'NO',
          default: null,
        },
        {
          column: 'judgement_version',
          type: 'integer',
          udt: 'int4',
          nullable: 'YES',
          default: null,
        },
        { column: 'recorded_by', type: 'text', udt: 'text', nullable: 'NO', default: null },
        { column: 'recorded_at', ...instant, nullable: 'NO', default: null },
        { column: 'event_id', type: 'bigint', udt: 'int8', nullable: 'NO', default: null },
      ]);
      const { rows: constraints } = await t.db.execute<{
        name: string;
        type: string;
        action: string;
      }>(sql`
        SELECT conname AS name, contype AS type, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'market_judgement_delays'::regclass ORDER BY conname`);
      // Every reference RESTRICTs (`r`): a market, an event and an account outlive no record.
      expect(constraints).toEqual([
        {
          name: 'market_judgement_delays_event_id_market_events_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'market_judgement_delays_event_id_unique', type: 'u', action: ' ' },
        { name: 'market_judgement_delays_judgement_version_check', type: 'c', action: ' ' },
        { name: 'market_judgement_delays_market_id_markets_id_fk', type: 'f', action: 'r' },
        { name: 'market_judgement_delays_market_status_check', type: 'c', action: ' ' },
        { name: 'market_judgement_delays_next_review_at_check', type: 'c', action: ' ' },
        { name: 'market_judgement_delays_pkey', type: 'p', action: ' ' },
        { name: 'market_judgement_delays_reason_check', type: 'c', action: ' ' },
        { name: 'market_judgement_delays_recorded_by_user_id_fk', type: 'f', action: 'r' },
      ]);
      const { rows: indexes } = await t.db.execute<{ name: string; definition: string }>(sql`
        SELECT indexname AS name, indexdef AS definition FROM pg_indexes
        WHERE tablename = 'market_judgement_delays' ORDER BY indexname`);
      expect(indexes).toEqual([
        {
          name: 'market_judgement_delays_event_id_unique',
          definition: expect.stringMatching(/^CREATE UNIQUE INDEX .+ \(event_id\)$/) as unknown,
        },
        {
          name: 'market_judgement_delays_market_id_event_id_idx',
          definition: expect.stringContaining('(market_id, event_id)') as unknown,
        },
        {
          name: 'market_judgement_delays_pkey',
          definition: expect.stringContaining('(id)') as unknown,
        },
      ]);
    });

    it('holds each record to its reason, episode and next review time, one per event', async () => {
      const { market, admin, event, row } = await delayRow();
      const after = (ms: number) => new Date(RECORDED_AT.getTime() + ms);
      const refused = (constraint: string) => ({ state: '23514', constraint });
      const cases: [Record<string, unknown>, string][] = [
        // 지연 사유: 1–500 characters, not blank (approvalReasonSchema's).
        [{ reason: '' }, 'market_judgement_delays_reason_check'],
        [{ reason: '   ' }, 'market_judgement_delays_reason_check'],
        [{ reason: '가'.repeat(501) }, 'market_judgement_delays_reason_check'],
        // The two statuses that read 판정 지연 only (JUDGEMENT_DELAY_STATUSES).
        ...(['open', 'paused', 'resolved', 'settling', 'settled'] as const).map(
          (marketStatus): [Record<string, unknown>, string] => [
            { marketStatus },
            'market_judgement_delays_market_status_check',
          ],
        ),
        // The episode: no version on CLOSED, one (≥ 1) on PROVISIONAL.
        [{ judgementVersion: 1 }, 'market_judgement_delays_judgement_version_check'],
        [{ marketStatus: 'provisional' }, 'market_judgement_delays_judgement_version_check'],
        [
          { marketStatus: 'provisional', judgementVersion: 0 },
          'market_judgement_delays_judgement_version_check',
        ],
        // 다음 검토 시각: after the record, at most 7 × 24 hours later (owner answer (1)).
        [{ nextReviewAt: RECORDED_AT }, 'market_judgement_delays_next_review_at_check'],
        [{ nextReviewAt: after(-1) }, 'market_judgement_delays_next_review_at_check'],
        [{ nextReviewAt: after(168 * HOUR + 1) }, 'market_judgement_delays_next_review_at_check'],
      ];
      for (const [values, constraint] of cases) {
        expect(await refusal(insertDelay({ ...row, ...values })), JSON.stringify(values)).toEqual(
          refused(constraint),
        );
      }

      // What each episode and bound takes, each with its own event.
      const accepted = [
        { nextReviewAt: after(1) },
        { nextReviewAt: after(168 * HOUR), reason: '가'.repeat(500) },
        { marketStatus: 'provisional', judgementVersion: 1 },
        { marketStatus: 'provisional', judgementVersion: 3, reason: ` ${REASON} ` },
      ];
      for (const values of accepted) {
        const own = await delayEvent(market.id, admin.id);
        const [stored] = await insertDelay({ ...row, eventId: own.id, ...values });
        expect(stored, JSON.stringify(values)).toMatchObject(values);
      }
      // One record per event; a market, an event and an account that exist.
      const [first] = await insertDelay(row);
      expect(await refusal(insertDelay(row))).toEqual({
        state: '23505',
        constraint: 'market_judgement_delays_event_id_unique',
      });
      const fresh = await delayEvent(market.id, admin.id);
      for (const [values, constraint] of [
        [{ marketId: randomUUID() }, 'market_judgement_delays_market_id_markets_id_fk'],
        [{ recordedBy: 'nobody' }, 'market_judgement_delays_recorded_by_user_id_fk'],
        [{ eventId: fresh.id + 1_000_000 }, 'market_judgement_delays_event_id_market_events_id_fk'],
      ] as const) {
        expect(await refusal(insertDelay({ ...row, eventId: fresh.id, ...values }))).toEqual({
          state: '23503',
          constraint,
        });
      }

      // Relations: a record's market, recorder and event; a market's and an account's records.
      const read = await t.db.query.marketJudgementDelays.findFirst({
        where: eq(marketJudgementDelays.id, first!.id),
        with: { market: true, recordedByUser: true, event: true },
      });
      expect(read).toMatchObject({
        market: { id: market.id },
        recordedByUser: { id: admin.id },
        event: { id: event.id, type: 'judgement_delay_recorded' },
      });
      const withDelays = await t.db.query.markets.findFirst({
        where: eq(markets.id, market.id),
        with: { judgementDelays: true },
      });
      expect(withDelays?.judgementDelays).toHaveLength(accepted.length + 1);
      const recorder = await t.db.query.user.findFirst({
        where: eq(user.id, admin.id),
        with: { judgementDelaysRecorded: true },
      });
      expect(recorder?.judgementDelaysRecorded).toHaveLength(accepted.length + 1);
    });

    it('bounds the next review time by 168 elapsed hours across a DST change of the session zone', async () => {
      // '168 hours', not '7 days': `timestamptz + interval '7 days'` follows the session TimeZone,
      // so across America/New_York's change of 2026-11-01 it would add 169 hours and take an
      // instant an hour past the bound the API and the screen keep (JUDGEMENT_DELAY_REVIEW_MAX_MS).
      const { row } = await delayRow();
      const recordedAt = new Date('2026-10-29T12:00:00.000Z');
      const at = (hours: number) => new Date(recordedAt.getTime() + hours * HOUR);
      const inZone = (values: Record<string, unknown>) =>
        t.db.transaction(async (tx) => {
          await tx.execute(sql`SET LOCAL TIME ZONE 'America/New_York'`);
          return tx
            .insert(marketJudgementDelays)
            .values({ ...row, recordedAt, ...values } as typeof marketJudgementDelays.$inferInsert)
            .returning();
        });
      expect(await refusal(inZone({ nextReviewAt: at(168.5) }))).toEqual({
        state: '23514',
        constraint: 'market_judgement_delays_next_review_at_check',
      });
      const [stored] = await inZone({ nextReviewAt: at(168) });
      expect(stored?.nextReviewAt).toEqual(at(168));
    });

    it('keeps every record as it was written: no UPDATE, no DELETE, whoever writes', async () => {
      const { row } = await delayRow();
      const [made] = await insertDelay(row);
      const where = eq(marketJudgementDelays.id, made!.id);
      // buddha_app may neither UPDATE nor DELETE one (migration 0058's REVOKE)…
      expect(
        (
          await refusal(
            t.db.update(marketJudgementDelays).set({ reason: '고친 사유' }).where(where),
          )
        ).state,
      ).toBe('42501');
      expect((await refusal(t.db.delete(marketJudgementDelays).where(where))).state).toBe('42501');
      // …and the owner neither: the trigger refuses both (owner answer (4): no withdrawal — a
      // change is a new record).
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        for (const [op, write] of [
          [
            'UPDATE',
            owner
              .update(marketJudgementDelays)
              .set({ nextReviewAt: new Date(RECORDED_AT.getTime() + HOUR) })
              .where(where),
          ],
          ['DELETE', owner.delete(marketJudgementDelays).where(where)],
        ] as const) {
          expect(await guarded(write)).toEqual({
            state: '23000',
            message: expect.stringContaining(`is a permanent record and takes no ${op}`) as unknown,
          });
        }
      } finally {
        await closeDb(owner);
      }
      expect(await t.db.select().from(marketJudgementDelays).where(where)).toEqual([made]);
      const { rows: privileges } = await t.db.execute<{ privilege: string; held: boolean }>(sql`
        SELECT p AS privilege,
          has_table_privilege('buddha_app', 'market_judgement_delays', p) AS held
        FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p`);
      expect(privileges).toEqual([
        { privilege: 'SELECT', held: true },
        { privilege: 'INSERT', held: true },
        { privilege: 'UPDATE', held: false },
        { privilege: 'DELETE', held: false },
      ]);
    });
  });

  describe('account types (migration 0059, #115)', () => {
    /** The refusal a guard raises: its SQLSTATE, the constraint it names and its message. */
    async function guarded(write: Promise<unknown>) {
      const error = await write.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return {
        state: sqlState(error),
        constraint: sqlConstraint(error),
        message: errorMessage(error),
      };
    }

    /** The account's stored type, read as the column. */
    async function typeOf(userId: string) {
      const [row] = await t.db
        .select({ accountType: user.accountType })
        .from(user)
        .where(eq(user.id, userId));
      return row?.accountType;
    }

    it('makes every account 일반 사용자 unless it is made otherwise, and takes no other type', async () => {
      // The default labels a sign-up (better-auth names no type) and a factory account alike,
      // an admin too (ADR-0107 결정 4 #115: the admin role is apart from the type).
      await t.db.insert(user).values({ id: 'u-plain', name: '', email: 'plain@test.local' });
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      expect(await typeOf('u-plain')).toBe('member');
      expect(admin.accountType).toBe('member');
      await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, admin.id));
      expect(await typeOf(admin.id)).toBe('member');
      // Only the registered types (no test-account, no system type), and never none.
      expect(
        (
          await guarded(
            t.db.execute(sql`INSERT INTO "user" (id, name, email, account_type)
              VALUES ('u-bot', '', 'bot@test.local', 'bot')`),
          )
        ).state,
      ).toBe('22P02');
      expect(
        (
          await guarded(
            t.db.execute(sql`INSERT INTO "user" (id, name, email, account_type)
              VALUES ('u-none', '', 'none@test.local', NULL)`),
          )
        ).state,
      ).toBe('23502');
      const { rows } = await t.db.execute<{ value: string }>(
        sql`SELECT unnest(enum_range(NULL::account_type))::text AS value`,
      );
      expect(rows.map((row) => row.value)).toEqual([...ACCOUNT_TYPES]);
    });

    it('keeps an account’s type from its creation: no change either way, whoever writes', async () => {
      const { user: member } = await createUser(t.db);
      const marketMaker = await createMarketMakerAccount(t.db);
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        for (const db of [t.db, owner]) {
          for (const [id, from, to] of [
            [member.id, 'member', 'market_maker'],
            [marketMaker, 'market_maker', 'member'],
          ] as const) {
            expect(
              await guarded(db.update(user).set({ accountType: to }).where(eq(user.id, id))),
            ).toEqual({
              state: '23000',
              constraint: undefined,
              message: `account ${id} is ${from} from its creation: its type takes no change to ${to}`,
            });
          }
        }
      } finally {
        await closeDb(owner);
      }
      // What better-auth and a closure write pass, and so does the same type written again.
      await t.db
        .update(user)
        .set({ email: 'moved@test.local', emailVerified: false, accountType: 'member' })
        .where(eq(user.id, member.id));
      await t.db.update(user).set({ emailVerified: false }).where(eq(user.id, marketMaker));
      expect([await typeOf(member.id), await typeOf(marketMaker)]).toEqual([
        'member',
        'market_maker',
      ]);
    });

    it('gives the 운영 마켓메이커 no profile and no ledger account of its own, and makes one only', async () => {
      // ADR-0107 결정 2 #73 11항: no auto nickname, no 소개, no public profile, no admin role — none
      // exists without a profile row — and its Coin only in each market's 마켓메이커 자금 (#116).
      const marketMaker = await createMarketMakerAccount(t.db);
      expect(await t.db.select().from(balances).where(eq(balances.userId, marketMaker))).toEqual(
        [],
      );
      expect(await t.db.select().from(profiles).where(eq(profiles.userId, marketMaker))).toEqual(
        [],
      );
      expect(
        await t.db.select().from(ledgerAccounts).where(eq(ledgerAccounts.ownerId, marketMaker)),
      ).toEqual([]);
      expect(
        await refusal(
          t.db.insert(user).values({
            id: 'u-second-mm',
            name: '',
            email: 'second-mm@test.local',
            accountType: 'market_maker',
          }),
        ),
      ).toEqual({ state: '23505', constraint: 'user_market_maker_uidx' });
    });

    it('refuses the 운영 마켓메이커 a profile, a login method, a start grant and public activity', async () => {
      // ADR-0107 결정 2 #73 11항: 로그인 수단 없음; 글·댓글·좋아요·신고·시장 제안은 서버가 거절.
      const marketMaker = await createMarketMakerAccount(t.db);
      const { user: member } = await createUser(t.db);
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: member.id });
      const comment = await createComment(t.db, { postId: post.id, authorId: member.id });
      const now = new Date();
      const rowsOf = (accountId: string) =>
        [
          [
            'profiles',
            () => t.db.insert(profiles).values({ userId: accountId, nickname: 'mm_profile' }),
          ],
          [
            'session',
            () =>
              t.db.insert(session).values({
                id: randomUUID(),
                token: randomUUID(),
                expiresAt: new Date(now.getTime() + 60_000),
                updatedAt: now,
                userId: accountId,
              }),
          ],
          [
            'account',
            () =>
              t.db.insert(account).values({
                id: randomUUID(),
                accountId,
                providerId: 'credential',
                userId: accountId,
                password: 'not-a-hash',
                updatedAt: now,
              }),
          ],
          [
            'verification',
            () =>
              t.db.insert(verification).values({
                id: randomUUID(),
                identifier: `reset-password:${randomUUID()}`,
                value: accountId,
                expiresAt: new Date(now.getTime() + 60_000),
              }),
          ],
          ['start_grants', () => createStartGrant(t.db, { userId: accountId })],
          ['posts', () => createPost(t.db, { marketId: market.id, authorId: accountId })],
          ['post_comments', () => createComment(t.db, { postId: post.id, authorId: accountId })],
          ['post_likes', () => createPostLike(t.db, { userId: accountId, postId: post.id })],
          [
            'comment_likes',
            () => createCommentLike(t.db, { userId: accountId, commentId: comment.id }),
          ],
          [
            'reports',
            () =>
              createReport(t.db, {
                reporterId: accountId,
                reportedUserId: member.id,
                postId: post.id,
              }),
          ],
          ['market_proposals', () => createProposal(t.db, { userId: accountId })],
          // #53 (53-5): an inbox and a notification are a person's, the admins' included.
          [
            'notification_inboxes',
            () => t.db.insert(notificationInboxes).values({ userId: accountId }),
          ],
          [
            'notifications',
            () =>
              t.db.insert(notifications).values({
                userId: accountId,
                type: 'test_notice',
                category: 'market',
                params: { label: 'x' },
                target: { kind: 'market', slug: market.slug },
                occurredAt: now,
              }),
          ],
        ] as const;
      for (const [table, write] of rowsOf(marketMaker)) {
        expect(await guarded(write()), table).toEqual({
          state: '23000',
          constraint: `${table}_human_account`,
          message: `account ${marketMaker} is an operating account (#115): ${table} takes no row of it`,
        });
      }
      // A password-reset row is the only `verification` row read: an email's names no account.
      await t.db.insert(verification).values({
        id: randomUUID(),
        identifier: `email-verification:${randomUUID()}`,
        value: marketMaker,
        expiresAt: new Date(now.getTime() + 60_000),
      });
      // A person writes each of the others (its profile and its inbox the trigger wrote, as for
      // every person).
      const { user: other } = await createUser(t.db);
      for (const [table, write] of rowsOf(other.id).filter(
        ([table]) => table !== 'profiles' && table !== 'notification_inboxes',
      )) {
        expect(await guarded(write().then(() => 'written')), table).toEqual({
          state: undefined,
          constraint: undefined,
          message: '',
        });
      }
      // And an account that is not there meets its foreign key, as before.
      expect(
        await refusal(
          t.db.insert(postLikes).values({
            userId: 'no-such-account',
            postId: post.id,
            phoneHash: randomPhoneHash(),
          }),
        ),
      ).toEqual({ state: '23503', constraint: 'post_likes_user_id_user_id_fk' });
      // Nothing of the 운영 마켓메이커's was written.
      expect(
        await t.db.select().from(startGrants).where(eq(startGrants.userId, marketMaker)),
      ).toEqual([]);
      expect(await t.db.select().from(posts).where(eq(posts.authorId, marketMaker))).toEqual([]);
    });

    it('says the same in SQL as `isHumanAccountType`, by type and by account (one rule)', async () => {
      for (const type of ACCOUNT_TYPES) {
        const { rows } = await t.db.execute<{ human: boolean }>(
          sql`SELECT is_human_account_type(${type}::account_type) AS human`,
        );
        expect(rows[0]?.human, type).toBe(isHumanAccountType(type));
      }
      const { user: member } = await createUser(t.db);
      const { user: closed } = await createUser(t.db);
      await closeAccount(t.db, closed.id);
      const marketMaker = await createMarketMakerAccount(t.db);
      const { rows } = await t.db.execute<{ id: string | null; human: boolean }>(sql`
        SELECT id, is_human_account(id) AS human
        FROM unnest(ARRAY[${member.id}, ${closed.id}, ${marketMaker}, 'no-such-account', NULL]::text[])
          AS id`);
      // A closed account stays a person (#177 13항). No owner (a ledger account of the
      // system's, #116) and no account are no person.
      expect(rows).toEqual([
        { id: member.id, human: true },
        { id: closed.id, human: true },
        { id: marketMaker, human: false },
        { id: 'no-such-account', human: false },
        { id: null, human: false },
      ]);
      // By type, the planner inlines the rule into a join over "user" (#121, #20).
      const { rows: plan } = await t.db.execute<{ 'QUERY PLAN': string }>(sql`
        EXPLAIN (VERBOSE, COSTS OFF)
        SELECT u.id FROM "user" u WHERE is_human_account_type(u.account_type)`);
      const text = plan.map((row) => row['QUERY PLAN']).join('\n');
      expect(text).toContain("(u.account_type = 'member'::account_type)");
      expect(text).not.toContain('is_human_account_type');
    });

    it('tells whose an order, a fill or a position is by the rule, and counts people the same', async () => {
      // N04 §5: the owner's type of every order, fill and holding is derivable — through its
      // account, both sides of a fill. ADR-0107 결과 4: the 운영 마켓메이커 is never counted.
      const market = await createMarket(t.db);
      const countPeople = async () => {
        const [row] = await t.db
          .select({ people: sql<number>`count(*)::int` })
          .from(user)
          .where(isHumanAccountTypeSql(user.accountType));
        return row?.people ?? 0;
      };
      const before = await countPeople();
      const { user: member } = await createUser(t.db);
      await createUser(t.db, { role: 'admin' });
      // An admin is a person (#177 13항); the 운영 마켓메이커 adds nobody.
      expect(await countPeople()).toBe(before + 2);
      const marketMaker = await createMarketMakerAccount(t.db);
      expect(await countPeople()).toBe(before + 2);
      // A closure takes nobody off the count (#177 13항).
      const { user: closed } = await createUser(t.db);
      await closeAccount(t.db, closed.id);
      expect(await countPeople()).toBe(before + 3);
      await createFill(t.db, {
        marketId: market.id,
        amountCoin: 50n,
        userId: member.id,
        makerId: marketMaker,
      });
      // An admin takes no order while it holds the role (ADR-0107 결정 5 '#119·#143'): another
      // member is the bot's counterparty here.
      const { user: other } = await createUser(t.db);
      await createFill(t.db, {
        marketId: market.id,
        amountCoin: 50n,
        userId: marketMaker,
        makerId: other.id,
      });
      await createPosition(t.db, {
        userId: marketMaker,
        marketId: market.id,
        outcome: 'YES',
        qty: 1,
      });
      await createPosition(t.db, { userId: member.id, marketId: market.id, outcome: 'NO', qty: 1 });
      const orderOwners = await t.db
        .select({ userId: orders.userId, human: isHumanAccountSql(orders.userId) })
        .from(orders)
        .where(eq(orders.marketId, market.id));
      expect(new Set(orderOwners.map((row) => `${row.userId}:${String(row.human)}`))).toEqual(
        new Set([`${member.id}:true`, `${other.id}:true`, `${marketMaker}:false`]),
      );
      // A fill's two sides: the incoming order and the resting one, through each order's account
      // and as the fill records them (#119, migration 0062: copied at the write).
      const resting = alias(orders, 'resting');
      const sides = await t.db
        .select({
          taker: orders.userId,
          takerHuman: isHumanAccountSql(orders.userId),
          takerType: fills.incomingAccountType,
          maker: resting.userId,
          makerHuman: isHumanAccountSql(resting.userId),
          makerType: fills.restingAccountType,
        })
        .from(fills)
        .innerJoin(orders, eq(orders.id, fills.incomingOrderId))
        .innerJoin(resting, eq(resting.id, fills.restingOrderId))
        .where(eq(fills.marketId, market.id));
      expect(sides).toEqual(
        expect.arrayContaining([
          {
            taker: member.id,
            takerHuman: true,
            takerType: 'member',
            maker: marketMaker,
            makerHuman: false,
            makerType: 'market_maker',
          },
          {
            taker: marketMaker,
            takerHuman: false,
            takerType: 'market_maker',
            maker: other.id,
            makerHuman: true,
            makerType: 'member',
          },
        ]),
      );
      const holders = await t.db
        .select({ userId: positions.userId, human: isHumanAccountSql(positions.userId) })
        .from(positions)
        .where(eq(positions.marketId, market.id));
      expect(holders).toEqual(
        expect.arrayContaining([
          { userId: marketMaker, human: false },
          { userId: member.id, human: true },
        ]),
      );
      // The people who traded the market: the two members, not the 운영 마켓메이커.
      const [traders] = await t.db
        .select({ people: sql<number>`count(DISTINCT ${orders.userId})::int` })
        .from(orders)
        .innerJoin(user, eq(user.id, orders.userId))
        .where(and(eq(orders.marketId, market.id), isHumanAccountTypeSql(user.accountType)));
      expect(traders?.people).toBe(2);
    });
  });

  it('a recorded search resolves its account and back, and holds a term of 100 at most (#15)', async () => {
    const { user: u } = await createUser(t.db);
    const row = await createSearch(t.db, { userId: u.id, query: '금리' });
    const search = await t.db.query.marketSearches.findFirst({
      where: eq(marketSearches.id, row.id),
      with: { user: true },
    });
    expect(search).toMatchObject({ query: '금리', user: { id: u.id } });
    const searcher = await t.db.query.user.findFirst({
      where: eq(user.id, u.id),
      with: { searches: true },
    });
    expect(searcher?.searches.map((entry) => entry.query)).toEqual(['금리']);
    // The column is the API's bound (MARKET_SEARCH_TERM_MAX), in characters: a hundred Hangul
    // syllables fit, one more does not (22001).
    await createSearch(t.db, { userId: u.id, query: '가'.repeat(100) });
    await expect(createSearch(t.db, { userId: u.id, query: '가'.repeat(101) })).rejects.toSatisfy(
      (e) => sqlState(e) === '22001',
    );
  });

  it('keeps each term of an account at its newest search, through any insert or delete (#15, migration 0026)', async () => {
    const { user: u } = await createUser(t.db);
    const { user: other } = await createUser(t.db);
    const base = Date.now() - 60_000;
    const at = (seconds: number) => new Date(base + seconds * 1_000);
    type Term = { userId: string; query: string; searchId: string; searchedAt: Date };
    /** By account, then term, in JS: the expectations below are written in the same order. */
    const sorted = (rows: Term[]) =>
      rows.sort((a, b) => (`${a.userId}\u0000${a.query}` < `${b.userId}\u0000${b.query}` ? -1 : 1));
    const terms = async () =>
      sorted(
        await t.db
          .select({
            userId: marketSearchTerms.userId,
            query: marketSearchTerms.query,
            searchId: marketSearchTerms.searchId,
            searchedAt: marketSearchTerms.searchedAt,
          })
          .from(marketSearchTerms),
      );
    const term = (row: { userId: string; query: string; id: string; searchedAt: Date }): Term => ({
      userId: row.userId,
      query: row.query,
      searchId: row.id,
      searchedAt: row.searchedAt,
    });

    // Inserted out of order, as only a factory or a script would: the newest search wins, by its
    // time and then by its id within one millisecond, whichever was written last.
    const middle = await createSearch(t.db, { userId: u.id, query: '금리', searchedAt: at(2) });
    await createSearch(t.db, { userId: u.id, query: '금리', searchedAt: at(1) });
    expect(await terms()).toEqual([term(middle)]);
    // One millisecond, one term twice: the larger id wins. The ids are given, so one tie has its
    // larger id written first (환율) and the other second (물가) — 'the first write stays' and
    // 'the last write wins' each fail one of them, where random ids left it to a coin flip.
    const ids = () => [randomUUID(), randomUUID()].sort() as [string, string];
    const [fxLow, fxHigh] = ids();
    const fx = await createSearch(t.db, {
      id: fxHigh,
      userId: u.id,
      query: '환율',
      searchedAt: at(3),
    });
    await createSearch(t.db, { id: fxLow, userId: u.id, query: '환율', searchedAt: at(3) });
    const [cpiLow, cpiHigh] = ids();
    await createSearch(t.db, { id: cpiLow, userId: u.id, query: '물가', searchedAt: at(3) });
    const cpi = await createSearch(t.db, {
      id: cpiHigh,
      userId: u.id,
      query: '물가',
      searchedAt: at(3),
    });
    const newest = await createSearch(t.db, { userId: u.id, query: '금리', searchedAt: at(4) });
    const theirs = await createSearch(t.db, { userId: other.id, query: '금리', searchedAt: at(5) });
    expect(await terms()).toEqual(sorted([term(newest), term(fx), term(cpi), term(theirs)]));

    // Deleting a term's newest search alone (no route does) points the term at the newest left.
    await t.db.delete(marketSearches).where(eq(marketSearches.id, newest.id));
    expect(await terms()).toEqual(sorted([term(middle), term(fx), term(cpi), term(theirs)]));
    // And when the newest left share a millisecond, at the larger id of them: a newer search of
    // 환율 and of 물가, deleted in one statement, hands each term back to its tie's larger id —
    // written first for 환율 and second for 물가, so neither the smaller id nor the order the
    // rows were written in can pass.
    const later = [
      await createSearch(t.db, { userId: u.id, query: '환율', searchedAt: at(6) }),
      await createSearch(t.db, { userId: u.id, query: '물가', searchedAt: at(6) }),
    ];
    expect(await terms()).toEqual(sorted([term(middle), ...later.map(term), term(theirs)]));
    await t.db.delete(marketSearches).where(
      inArray(
        marketSearches.id,
        later.map((row) => row.id),
      ),
    );
    expect(await terms()).toEqual(sorted([term(middle), term(fx), term(cpi), term(theirs)]));
    // Deleting every search of a term, as the delete route does, takes the term away — and only
    // that account's: the other account's search of the same term stays, and so does its term.
    await t.db
      .delete(marketSearches)
      .where(and(eq(marketSearches.userId, u.id), eq(marketSearches.query, '금리')));
    expect(await terms()).toEqual(sorted([term(fx), term(cpi), term(theirs)]));
    // A recorded search is never changed in place (migration 0026 revoked UPDATE).
    await expect(
      t.db.update(marketSearches).set({ query: '유가' }).where(eq(marketSearches.id, fx.id)),
    ).rejects.toSatisfy((e) => sqlState(e) === '42501');
    // Clearing an account's searches, as the clear route does, takes all its terms away.
    await t.db.delete(marketSearches).where(eq(marketSearches.userId, u.id));
    expect(await terms()).toEqual([term(theirs)]);
  });

  describe('posts and their images (migration 0033, #46)', () => {
    it('gives every profile a public id of its own, of the public shape, kept apart from the account id', async () => {
      const accounts = await Promise.all(Array.from({ length: 20 }, () => createUser(t.db)));
      const ids = accounts.map(({ profile }) => profile.publicId);
      for (const id of ids) expect(id).toMatch(PUBLIC_ID_PATTERN);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).not.toContain(accounts[0]!.user.id);
      await expect(
        t.db
          .update(profiles)
          .set({ publicId: ids[1]! })
          .where(eq(profiles.userId, accounts[0]!.user.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'profiles_public_id_unique',
      );
      for (const bad of ['ABCDEFGH23', 'abcdefgh10', 'short']) {
        await expect(
          t.db
            .update(profiles)
            .set({ publicId: bad })
            .where(eq(profiles.userId, accounts[0]!.user.id)),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'profiles_public_id_check',
        );
      }
    });

    it('stores a post with its text and images derived, and searches title and text together', async () => {
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db, { status: 'closed' });
      const media = await createMedia(t.db, { ownerId: author.id });
      const post = await createPost(t.db, {
        marketId: market.id,
        authorId: author.id,
        title: '금리 전망',
        text: '첫 줄\n둘째 줄',
        imageIds: [media.id],
      });
      expect(post).toMatchObject({
        title: '금리 전망',
        bodyText: '첫 줄\n둘째 줄',
        imageIds: [media.id],
        searchText: '금리 전망\n첫 줄\n둘째 줄',
        editedAt: null,
        deletedAt: null,
        hiddenAt: null,
      });
      // Attached as the API attaches: the post's image row and the upload's time.
      expect(await t.db.select().from(postImages)).toEqual([
        { postId: post.id, mediaId: media.id, createdAt: expect.any(Date) as unknown },
      ]);
      const [attached] = await t.db.select().from(mediaObjects);
      expect(attached?.attachedAt).toBeInstanceOf(Date);
      // The search reads the generated column, case-insensitively, through the trigram index.
      const found = await t.db
        .select({ id: posts.id })
        .from(posts)
        .where(sql`${posts.searchText} ILIKE ${'%전망\n첫%'}`);
      expect(found).toEqual([{ id: post.id }]);
      const [index] = (
        await t.db.execute<{ indexdef: string }>(
          sql`SELECT indexdef FROM pg_indexes WHERE indexname = 'posts_search_text_trgm_idx'`,
        )
      ).rows;
      expect(index?.indexdef).toContain('gin_trgm_ops');
      // The relations resolve both ways.
      const withAll = await t.db.query.posts.findFirst({
        where: eq(posts.id, post.id),
        with: {
          market: true,
          author: { with: { profile: true } },
          images: { with: { media: true } },
        },
      });
      expect(withAll?.market.id).toBe(market.id);
      expect(withAll?.author.profile?.publicId).toMatch(PUBLIC_ID_PATTERN);
      expect(withAll?.images.map((image) => image.media.id)).toEqual([media.id]);
    });

    it('refuses a blank title, a second post for one image and the removal of a post’s market or author', async () => {
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db);
      await expect(
        createPost(t.db, { marketId: market.id, authorId: author.id, title: '   ' }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'posts_title_check',
      );
      const media = await createMedia(t.db, { ownerId: author.id });
      await createPost(t.db, { marketId: market.id, authorId: author.id, imageIds: [media.id] });
      await expect(
        createPost(t.db, { marketId: market.id, authorId: author.id, imageIds: [media.id] }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'post_images_media_id_unique',
      );
      expect(await deleteActions(t.db, 'posts_author_id_user_id_fk')).toEqual({
        posts_author_id_user_id_fk: 'r',
      });
      await expect(t.db.delete(markets).where(eq(markets.id, market.id))).rejects.toSatisfy(
        (e) => sqlState(e) === '23503',
      );
    });

    it('keeps an edit’s history append-only, deletable later by the retention work', async () => {
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: author.id });
      const [revision] = await t.db
        .insert(postRevisions)
        .values({
          postId: post.id,
          title: null,
          body: post.body,
          bodyText: post.bodyText,
          imageIds: [],
          writtenAt: post.createdAt,
        })
        .returning();
      await expect(
        t.db
          .update(postRevisions)
          .set({ bodyText: 'rewritten' })
          .where(eq(postRevisions.id, revision!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await t.db.delete(postRevisions).where(eq(postRevisions.id, revision!.id));
      expect(await t.db.select().from(postRevisions)).toEqual([]);
    });

    it('takes an upload of the listed kinds and types only, with a size', async () => {
      const { user: owner } = await createUser(t.db);
      const base = {
        ownerId: owner.id,
        kind: 'post_image',
        storageKey: 'post-images/x.png',
        contentType: 'image/png',
        byteSize: 1,
        width: 1,
        height: 1,
      };
      for (const [values, constraint] of [
        [{ kind: 'avatar' }, 'media_objects_kind_check'],
        [{ contentType: 'image/svg+xml' }, 'media_objects_content_type_check'],
        [{ byteSize: 0 }, 'media_objects_size_check'],
        [{ width: 0 }, 'media_objects_size_check'],
      ] as const) {
        await expect(t.db.insert(mediaObjects).values({ ...base, ...values })).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === constraint,
        );
      }
      await t.db.insert(mediaObjects).values(base);
      await expect(t.db.insert(mediaObjects).values(base)).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'media_objects_storage_key_unique',
      );
    });

    it('queues an object key for removal once, never with a negative count (media_deletions)', async () => {
      const [queued] = await t.db
        .insert(mediaDeletions)
        .values({ storageKey: 'post-images/x.png' })
        .returning();
      // Queued now, due now, refused by nothing yet.
      expect(queued).toMatchObject({ attempts: 0, lastError: null });
      expect(queued!.nextAttemptAt.getTime()).toBe(queued!.queuedAt.getTime());
      await expect(
        t.db.insert(mediaDeletions).values({ storageKey: 'post-images/x.png' }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23505');
      await expect(
        t.db.insert(mediaDeletions).values({ storageKey: 'post-images/y.png', attempts: -1 }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'media_deletions_attempts_check',
      );
    });
  });

  describe('comments under a post (migration 0034, #48)', () => {
    /** A post on an open market by a new account, and that account. */
    async function postFixture() {
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: author.id });
      return { author, market, post };
    }

    it('stores a 댓글 and a 대댓글 under it, the relations both ways', async () => {
      const { author, post } = await postFixture();
      const comment = await createComment(t.db, {
        postId: post.id,
        authorId: author.id,
        body: '첫 줄\n둘째 줄',
      });
      const reply = await createComment(t.db, {
        postId: post.id,
        authorId: author.id,
        parentId: comment.id,
      });
      expect(comment).toMatchObject({
        parentId: null,
        body: '첫 줄\n둘째 줄',
        editedAt: null,
        deletedAt: null,
        hiddenAt: null,
        isReply: false,
        parentIsReply: null,
      });
      expect(reply).toMatchObject({
        parentId: comment.id,
        parentCreatedAt: comment.createdAt,
        isReply: true,
        parentIsReply: false,
      });
      expect(comment.parentCreatedAt).toBeNull();
      const withAll = await t.db.query.postComments.findFirst({
        where: eq(postComments.id, comment.id),
        with: { post: true, author: true, replies: true },
      });
      expect(withAll?.post.id).toBe(post.id);
      expect(withAll?.author.id).toBe(author.id);
      expect(withAll?.replies.map((row) => row.id)).toEqual([reply.id]);
      const withParent = await t.db.query.postComments.findFirst({
        where: eq(postComments.id, reply.id),
        with: { parent: true },
      });
      expect(withParent?.parent?.id).toBe(comment.id);
      const postWith = await t.db.query.posts.findFirst({
        where: eq(posts.id, post.id),
        with: { comments: true },
      });
      expect(postWith?.comments.map((row) => row.id).sort()).toEqual([comment.id, reply.id].sort());
    });

    it('holds two layers whoever writes: a 대댓글’s parent is a 댓글 of the same post (#45-2)', async () => {
      const { author, market, post } = await postFixture();
      const comment = await createComment(t.db, { postId: post.id, authorId: author.id });
      const reply = await createComment(t.db, {
        postId: post.id,
        authorId: author.id,
        parentId: comment.id,
      });
      const parentRefused = (e: unknown) =>
        sqlState(e) === '23503' && sqlConstraint(e) === 'post_comments_parent_fk';
      // A reply to a 대댓글.
      await expect(
        createComment(t.db, { postId: post.id, authorId: author.id, parentId: reply.id }),
      ).rejects.toSatisfy(parentRefused);
      // A reply under a 댓글 of another post.
      const other = await createPost(t.db, { marketId: market.id, authorId: author.id });
      await expect(
        createComment(t.db, { postId: other.id, authorId: author.id, parentId: comment.id }),
      ).rejects.toSatisfy(parentRefused);
      // A parent that does not exist, and a comment its own parent.
      await expect(
        createComment(t.db, {
          postId: post.id,
          authorId: author.id,
          parentId: randomUUID(),
          parentCreatedAt: comment.createdAt,
        }),
      ).rejects.toSatisfy(parentRefused);
      await expect(
        t.db
          .update(postComments)
          .set({ parentId: comment.id, parentCreatedAt: comment.createdAt })
          .where(eq(postComments.id, comment.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23503');
      // A 댓글 with a 대댓글 cannot become a 대댓글 itself, nor move to another post.
      const second = await createComment(t.db, { postId: post.id, authorId: author.id });
      await expect(
        t.db
          .update(postComments)
          .set({ parentId: second.id, parentCreatedAt: second.createdAt })
          .where(eq(postComments.id, comment.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23503');
      await expect(
        t.db.update(postComments).set({ postId: other.id }).where(eq(postComments.id, comment.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23503');
      // A 대댓글 carries its 댓글's time, exactly (the comment page walks the 대댓글 in their 댓글's
      // order by it, ADR-0074 decision 2): another time, none at all, and a 댓글 with one are
      // refused; the 댓글's own time cannot move from under its 대댓글.
      const off = new Date(comment.createdAt.getTime() + 1);
      await expect(
        createComment(t.db, {
          postId: post.id,
          authorId: author.id,
          parentId: comment.id,
          parentCreatedAt: off,
        }),
      ).rejects.toSatisfy(parentRefused);
      const timeMissing = (e: unknown) =>
        sqlState(e) === '23514' && sqlConstraint(e) === 'post_comments_parent_created_at_check';
      await expect(
        t.db.execute(
          sql`INSERT INTO post_comments (post_id, parent_id, author_id, body) VALUES (${post.id}, ${comment.id}, ${author.id}, 'x')`,
        ),
      ).rejects.toSatisfy(timeMissing);
      await expect(
        t.db
          .update(postComments)
          .set({ parentCreatedAt: null })
          .where(eq(postComments.id, reply.id)),
      ).rejects.toSatisfy(timeMissing);
      await expect(
        t.db
          .update(postComments)
          .set({ parentCreatedAt: second.createdAt })
          .where(eq(postComments.id, second.id)),
      ).rejects.toSatisfy(timeMissing);
      await expect(
        t.db.update(postComments).set({ createdAt: off }).where(eq(postComments.id, comment.id)),
      ).rejects.toSatisfy(parentRefused);
      // The generated keys are the database's: nobody writes them.
      await expect(
        t.db.execute(
          sql`INSERT INTO post_comments (post_id, author_id, body, is_reply) VALUES (${post.id}, ${author.id}, 'x', true)`,
        ),
      ).rejects.toSatisfy((e) => sqlState(e) === '428C9');
      expect(
        (await t.db.select({ id: postComments.id }).from(postComments)).map((row) => row.id).sort(),
      ).toEqual([comment.id, reply.id, second.id].sort());
    });

    it('refuses a blank body, a body over 1,000 characters and the removal of a comment’s post or author', async () => {
      const { author, post } = await postFixture();
      await expect(
        createComment(t.db, { postId: post.id, authorId: author.id, body: '   ' }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'post_comments_body_check',
      );
      // 1,000 code points fit (an emoji is one, as `codePointLength` counts it); one more does not.
      await createComment(t.db, { postId: post.id, authorId: author.id, body: '😀'.repeat(1_000) });
      await expect(
        createComment(t.db, { postId: post.id, authorId: author.id, body: '가'.repeat(1_001) }),
      ).rejects.toSatisfy((e) => sqlState(e) === '22001');
      await expect(t.db.delete(posts).where(eq(posts.id, post.id))).rejects.toSatisfy(
        (e) => sqlState(e) === '23503',
      );
      expect(await deleteActions(t.db, 'post_comments_author_id_user_id_fk')).toEqual({
        post_comments_author_id_user_id_fk: 'r',
      });
    });

    it('keeps an edit’s history append-only, deletable later by the retention work', async () => {
      const { author, post } = await postFixture();
      const comment = await createComment(t.db, { postId: post.id, authorId: author.id });
      const [revision] = await t.db
        .insert(postCommentRevisions)
        .values({ commentId: comment.id, body: comment.body, writtenAt: comment.createdAt })
        .returning();
      await expect(
        t.db
          .update(postCommentRevisions)
          .set({ body: 'rewritten' })
          .where(eq(postCommentRevisions.id, revision!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await t.db.delete(postCommentRevisions).where(eq(postCommentRevisions.id, revision!.id));
      expect(await t.db.select().from(postCommentRevisions)).toEqual([]);
    });

    it('pages from indexes that hold no deleted comment (Codex review on PR #220)', async () => {
      // The comment page and '답글 더 보기' walk these three (ADR-0074 decision 2 and 7-31): a
      // deleted 댓글 or 대댓글 is in none of them, so no history of written and deleted comments is
      // walked. This pins each index's predicate; that the statements read them, by their leading
      // columns, is comments.controller.test.ts's (rows read and pages touched, ADR-0074 decision 8).
      const { rows } = await t.db.execute<{ indexname: string; indexdef: string }>(
        sql`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'post_comments' ORDER BY indexname`,
      );
      const defs = Object.fromEntries(rows.map((row) => [row.indexname, row.indexdef]));
      expect(defs['post_comments_live_post_id_created_at_id_idx']).toContain(
        '(post_id, created_at, id) WHERE ((parent_id IS NULL) AND (deleted_at IS NULL))',
      );
      expect(defs['post_comments_live_post_id_parent_created_at_parent_id_idx']).toContain(
        '(post_id, parent_created_at, parent_id) WHERE ((parent_id IS NOT NULL) AND (deleted_at IS NULL))',
      );
      expect(defs['post_comments_live_parent_id_created_at_id_idx']).toContain(
        '(parent_id, created_at, id) WHERE ((parent_id IS NOT NULL) AND (deleted_at IS NULL))',
      );
      // No index of a post's or a thread's comments holds the deleted ones besides the key of the
      // parent's foreign key (whose leading post_id serves the operators' read of every comment).
      // #184's two (migration 0044) lead with the deletion's and the hiding's time and hold only
      // what is not emptied yet: the retention's scans, not a post's or a thread's comments.
      expect(Object.keys(defs).sort()).toEqual([
        'post_comments_author_id_created_at_idx',
        'post_comments_live_parent_id_created_at_id_idx',
        'post_comments_live_post_id_created_at_id_idx',
        'post_comments_live_post_id_parent_created_at_parent_id_idx',
        'post_comments_pkey',
        'post_comments_post_id_id_created_at_is_reply_unique',
        'post_comments_unpurged_deleted_at_idx',
        'post_comments_unpurged_hidden_at_idx',
      ]);
      expect(defs['post_comments_unpurged_deleted_at_idx']).toContain(
        '(deleted_at) WHERE ((deleted_at IS NOT NULL) AND (purged_at IS NULL))',
      );
      expect(defs['post_comments_unpurged_hidden_at_idx']).toContain(
        '(hidden_at) WHERE ((hidden_at IS NOT NULL) AND (deleted_at IS NULL) AND (purged_at IS NULL))',
      );
    });

    /**
     * Every post's kept count (`post_comment_counts`, 0 with no row) checked against its comments
     * counted afresh — neither deleted nor hidden, 댓글 and 대댓글 alike (ADR-0074 7-9) — and the
     * kept count of `postId`.
     */
    async function kept(postId: string): Promise<number> {
      const { rows } = await t.db.execute<{ id: string; kept: number; counted: number }>(sql`
        SELECT p.id, COALESCE(c.count, 0) AS kept,
               (SELECT count(*)::int FROM post_comments AS pc
                 WHERE pc.post_id = p.id AND pc.deleted_at IS NULL AND pc.hidden_at IS NULL) AS counted
        FROM posts AS p LEFT JOIN post_comment_counts AS c ON c.post_id = p.id`);
      for (const row of rows) expect(row.kept, `post ${row.id}`).toBe(row.counted);
      return rows.find((row) => row.id === postId)?.kept ?? Number.NaN;
    }
    const setComment = (commentId: string, values: Partial<typeof postComments.$inferInsert>) =>
      t.db.update(postComments).set(values).where(eq(postComments.id, commentId));

    it('keeps each post’s count of the comments in view through every write, in the write’s transaction (Codex review on PR #220, ADR-0074 7-33)', async () => {
      const { author, market, post } = await postFixture();
      const other = await createPost(t.db, { marketId: market.id, authorId: author.id });
      // No row until a comment is in view: the reads take 0.
      expect(await kept(post.id)).toBe(0);
      expect(await t.db.select().from(postCommentCounts)).toEqual([]);
      const comment = await createComment(t.db, { postId: post.id, authorId: author.id });
      const reply = await createComment(t.db, {
        postId: post.id,
        authorId: author.id,
        parentId: comment.id,
      });
      expect(await kept(post.id)).toBe(2);
      // Written hidden or deleted: out of view, not counted.
      const writtenHidden = await createComment(t.db, {
        postId: post.id,
        authorId: author.id,
        hiddenAt: new Date(),
      });
      const writtenDeleted = await createComment(t.db, {
        postId: post.id,
        authorId: author.id,
        deletedAt: new Date(),
      });
      expect(await kept(post.id)).toBe(2);
      await createComment(t.db, { postId: other.id, authorId: author.id });
      expect(await kept(other.id)).toBe(1);
      // An edit of the body moves nothing.
      await setComment(comment.id, { body: '고친 댓글', editedAt: new Date() });
      expect(await kept(post.id)).toBe(2);
      // The author's deletion takes one out; a later time on a deleted one moves nothing.
      await setComment(reply.id, { deletedAt: new Date() });
      expect(await kept(post.id)).toBe(1);
      await setComment(reply.id, { deletedAt: new Date(Date.now() + 1_000) });
      expect(await kept(post.id)).toBe(1);
      // Hiding (#50) takes one out and showing it again puts it back; a deleted one stays out
      // whether hidden or shown.
      await setComment(comment.id, { hiddenAt: new Date() });
      expect(await kept(post.id)).toBe(0);
      await setComment(comment.id, { hiddenAt: null });
      expect(await kept(post.id)).toBe(1);
      await setComment(reply.id, { hiddenAt: new Date() });
      await setComment(reply.id, { hiddenAt: null });
      expect(await kept(post.id)).toBe(1);
      // What was written hidden, shown; what was written deleted, back (no route does it — the
      // count follows whoever writes); both out at once in one statement.
      await setComment(writtenHidden.id, { hiddenAt: null });
      await setComment(writtenDeleted.id, { deletedAt: null });
      expect(await kept(post.id)).toBe(3);
      await setComment(writtenDeleted.id, { deletedAt: new Date(), hiddenAt: new Date() });
      expect(await kept(post.id)).toBe(2);
      // A 댓글 moved to another post (nothing hangs under it): one less here, one more there.
      await setComment(writtenHidden.id, { postId: other.id });
      expect(await kept(post.id)).toBe(1);
      expect(await kept(other.id)).toBe(2);
      // A hard delete (#184): one in view leaves the count, one out of view does not.
      await t.db.delete(postComments).where(eq(postComments.id, writtenHidden.id));
      expect(await kept(other.id)).toBe(1);
      await t.db.delete(postComments).where(eq(postComments.id, writtenDeleted.id));
      expect(await kept(post.id)).toBe(1);
      // In the write's transaction: rolled back, the count is as it was.
      await expect(
        t.db.transaction(async (tx) => {
          await tx.insert(postComments).values({ postId: post.id, authorId: author.id, body: 'x' });
          tx.rollback();
        }),
      ).rejects.toBeInstanceOf(TransactionRollbackError);
      expect(await kept(post.id)).toBe(1);
    });

    it('lets buddha_app read the counts and change them only through the trigger, which runs as their owner', async () => {
      const { author, post } = await postFixture();
      await createComment(t.db, { postId: post.id, authorId: author.id });
      const refused = (e: unknown) => sqlState(e) === '42501';
      await expect(
        t.db
          .update(postCommentCounts)
          .set({ count: 9 })
          .where(eq(postCommentCounts.postId, post.id)),
      ).rejects.toSatisfy(refused);
      await expect(
        t.db.delete(postCommentCounts).where(eq(postCommentCounts.postId, post.id)),
      ).rejects.toSatisfy(refused);
      const { market } = await postFixture();
      const bare = await createPost(t.db, { marketId: market.id, authorId: author.id });
      await expect(
        t.db.insert(postCommentCounts).values({ postId: bare.id, count: 5 }),
      ).rejects.toSatisfy(refused);
      const { rows: grants } = await t.db.execute<{ privilege: string }>(sql`
        SELECT privilege_type AS privilege FROM information_schema.role_table_grants
        WHERE grantee = 'buddha_app' AND table_schema = 'public' AND table_name = 'post_comment_counts'`);
      expect(grants.map((row) => row.privilege)).toEqual(['SELECT']);
      const { rows: functions } = await t.db.execute<{
        name: string;
        definer: boolean;
        config: string[] | null;
        owner: string;
      }>(sql`
        SELECT proname AS name, prosecdef AS definer, proconfig AS config,
               pg_get_userbyid(proowner) AS owner
        FROM pg_proc WHERE proname LIKE 'post_comment_counts_%' ORDER BY proname`);
      expect(functions).toEqual(
        ['post_comment_counts_clear', 'post_comment_counts_follow'].map((name) => ({
          name,
          definer: true,
          config: ['search_path=pg_catalog, public, pg_temp'],
          owner: 'buddha_migrate',
        })),
      );
      expect(await kept(post.id)).toBe(1);

      // Nor through a table of its own by the same name (Codex review on PR #220): PUBLIC may
      // create temporary tables, and a session's pg_temp is searched first for a relation unless
      // the search path names it, so a function reaching `post_comment_counts` by its bare name
      // would write buddha_app's table instead of the kept one. The functions name the table with
      // its schema and put pg_temp last.
      const session = createDb(testDbUrls()!.appUrl, { max: 1, applicationName: 'buddha-test' });
      try {
        await session.execute(sql`
          CREATE TEMP TABLE post_comment_counts (post_id uuid PRIMARY KEY, count integer NOT NULL DEFAULT 0)`);
        await session.execute(sql`GRANT ALL ON pg_temp.post_comment_counts TO PUBLIC`);
        const [shadowed] = await session
          .insert(postComments)
          .values({ postId: post.id, authorId: author.id, body: '같은 이름의 표' })
          .returning();
        expect(await kept(post.id)).toBe(2);
        await session
          .update(postComments)
          .set({ hiddenAt: sql`now()` })
          .where(eq(postComments.id, shadowed!.id));
        expect(await kept(post.id)).toBe(1);
        await session.delete(postComments).where(eq(postComments.id, shadowed!.id));
        expect(await kept(post.id)).toBe(1);
        const { rows: own } = await session.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM pg_temp.post_comment_counts`,
        );
        expect(own).toEqual([{ n: 0 }]);
      } finally {
        await closeDb(session);
      }
    });

    it('counts comments written and taken out at the same time exactly: the writers of one post queue on its row', async () => {
      // Each writer holds its transaction open after its write, so the others' writes meet its
      // lock — the first comments of the post among them, when it has no row yet.
      const { author, post } = await postFixture();
      const WRITERS = 12;
      const pool = createDb(testDbUrls()!.appUrl, { max: WRITERS, applicationName: 'buddha-test' });
      try {
        await Promise.all(
          Array.from({ length: WRITERS }, (_, index) =>
            pool.transaction(async (tx) => {
              await tx
                .insert(postComments)
                .values({ postId: post.id, authorId: author.id, body: `동시 ${String(index)}` });
              await tx.execute(sql`SELECT pg_sleep(0.05)`);
            }),
          ),
        );
        expect(await kept(post.id)).toBe(WRITERS);
        const ids = await t.db
          .select({ id: postComments.id })
          .from(postComments)
          .where(eq(postComments.postId, post.id));
        await Promise.all(
          ids.map(({ id }, index) =>
            pool.transaction(async (tx) => {
              await tx
                .update(postComments)
                .set(index % 2 === 0 ? { deletedAt: sql`now()` } : { hiddenAt: sql`now()` })
                .where(eq(postComments.id, id));
              await tx.execute(sql`SELECT pg_sleep(0.05)`);
            }),
          ),
        );
        expect(await kept(post.id)).toBe(0);
      } finally {
        await closeDb(pool);
      }
    });

    it('goes with its post, refuses a count gone wrong, and empties with the comments’ TRUNCATE', async () => {
      const { author, post } = await postFixture();
      const shown = await createComment(t.db, { postId: post.id, authorId: author.id });
      await createComment(t.db, { postId: post.id, authorId: author.id, deletedAt: new Date() });
      expect(await kept(post.id)).toBe(1);
      // A post with comments cannot be removed; once they are (#184), it goes and its row with it.
      await expect(t.db.delete(posts).where(eq(posts.id, post.id))).rejects.toSatisfy(
        (e) => sqlState(e) === '23503',
      );
      await t.db.delete(postComments).where(eq(postComments.postId, post.id));
      expect(await t.db.select().from(postCommentCounts)).toEqual([{ postId: post.id, count: 0 }]);
      await t.db.delete(posts).where(eq(posts.id, post.id));
      expect(await t.db.select().from(postCommentCounts)).toEqual([]);
      expect(shown.postId).toBe(post.id);

      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        // A count whose row went missing (the owner removed it) is not quietly left wrong: a
        // comment of that post leaving the view is refused.
        const second = await postFixture();
        const lost = await createComment(t.db, {
          postId: second.post.id,
          authorId: second.author.id,
        });
        await owner.delete(postCommentCounts).where(eq(postCommentCounts.postId, second.post.id));
        await expect(setComment(lost.id, { deletedAt: new Date() })).rejects.toSatisfy(
          (e) => sqlState(e) === '23000' && errorMessage(e).includes('never kept'),
        );
        // A count kept when the comments are emptied (Codex review on PR #220: the TRUNCATE
        // found the table empty, so it held without the statement trigger). `post_comments`'
        // CASCADE reaches post_comment_revisions only — the counts are the posts'.
        const third = await postFixture();
        await createComment(t.db, { postId: third.post.id, authorId: third.author.id });
        expect(await t.db.select().from(postCommentCounts)).toEqual([
          { postId: third.post.id, count: 1 },
        ]);
        await owner.execute(sql`TRUNCATE post_comments CASCADE`);
        expect(await t.db.select().from(postCommentCounts)).toEqual([]);
      } finally {
        await closeDb(owner);
      }
    });
  });

  describe('likes on posts and comments (migration 0035, #49)', () => {
    /** A post with a 댓글 under it, by a new account, and two other accounts that like them. */
    async function likeFixture() {
      const { user: author } = await createUser(t.db);
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: author.id });
      const comment = await createComment(t.db, { postId: post.id, authorId: author.id });
      return { author, a, b, post, comment };
    }

    it('stores a like of a post and of a comment, the relations both ways', async () => {
      const { author, a, post, comment } = await likeFixture();
      const postLike = await createPostLike(t.db, { postId: post.id, userId: a.id });
      const commentLike = await createCommentLike(t.db, { commentId: comment.id, userId: a.id });
      expect(postLike).toMatchObject({ postId: post.id, userId: a.id });
      expect(postLike.phoneHash).toMatch(/^[0-9a-f]{64}$/);
      expect(commentLike).toMatchObject({ commentId: comment.id, userId: a.id });
      // Liking one's own is allowed (#49): nothing here tells the author apart.
      await createPostLike(t.db, { postId: post.id, userId: author.id });
      const withLikes = await t.db.query.posts.findFirst({
        where: eq(posts.id, post.id),
        with: { likes: true },
      });
      expect(withLikes?.likes.map((row) => row.userId).sort()).toEqual([a.id, author.id].sort());
      const commentWith = await t.db.query.postComments.findFirst({
        where: eq(postComments.id, comment.id),
        with: { likes: { with: { user: true } } },
      });
      expect(commentWith?.likes.map((row) => row.user.id)).toEqual([a.id]);
      const likerWith = await t.db.query.user.findFirst({
        where: eq(user.id, a.id),
        with: { postLikes: true, commentLikes: true },
      });
      expect(likerWith?.postLikes.map((row) => row.postId)).toEqual([post.id]);
      expect(likerWith?.commentLikes.map((row) => row.commentId)).toEqual([comment.id]);
    });

    it('holds one like per verified number and one per account, whoever writes (decision 7)', async () => {
      const { a, b, post, comment } = await likeFixture();
      const hash = randomPhoneHash();
      await createPostLike(t.db, { postId: post.id, userId: a.id, phoneHash: hash });
      await createCommentLike(t.db, { commentId: comment.id, userId: a.id, phoneHash: hash });
      // The same number on another account — A withdrew and signed up again as B — likes nothing
      // twice.
      await expect(
        createPostLike(t.db, { postId: post.id, userId: b.id, phoneHash: hash }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'post_likes_phone_hash_post_id_pk',
      );
      await expect(
        createCommentLike(t.db, { commentId: comment.id, userId: b.id, phoneHash: hash }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23505' && sqlConstraint(e) === 'comment_likes_phone_hash_comment_id_pk',
      );
      // The same account on another number — changed outside the operator's procedure, which
      // carries the account's likes to the new number (ADR-0076) — neither.
      await expect(createPostLike(t.db, { postId: post.id, userId: a.id })).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'post_likes_user_id_post_id_unique',
      );
      await expect(
        createCommentLike(t.db, { commentId: comment.id, userId: a.id }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23505' && sqlConstraint(e) === 'comment_likes_user_id_comment_id_unique',
      );
      // The same number on another post or comment is another like.
      const other = await createPost(t.db, { marketId: post.marketId, authorId: b.id });
      await createPostLike(t.db, { postId: other.id, userId: a.id, phoneHash: hash });
      expect(await t.db.select().from(postLikes)).toHaveLength(2);
      expect(await t.db.select().from(commentLikes)).toHaveLength(1);
    });

    it('takes a keyed hash only, and keeps the target and the liker while a like stands', async () => {
      const { a, post, comment } = await likeFixture();
      for (const phoneHash of ['01012345678', 'A'.repeat(64), 'g'.repeat(64), 'a'.repeat(63)]) {
        await expect(
          createPostLike(t.db, { postId: post.id, userId: a.id, phoneHash }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'post_likes_phone_hash_check',
        );
        await expect(
          createCommentLike(t.db, { commentId: comment.id, userId: a.id, phoneHash }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'comment_likes_phone_hash_check',
        );
      }
      await createPostLike(t.db, { postId: post.id, userId: a.id });
      await createCommentLike(t.db, { commentId: comment.id, userId: a.id });
      // RESTRICT: a withdrawn account's likes stay and keep counting (#37-17), and nothing deletes
      // a liked post or comment.
      expect(
        await deleteActions(
          t.db,
          'post_likes_user_id_user_id_fk',
          'comment_likes_user_id_user_id_fk',
        ),
      ).toEqual({ post_likes_user_id_user_id_fk: 'r', comment_likes_user_id_user_id_fk: 'r' });
      await expect(
        t.db.delete(postComments).where(eq(postComments.id, comment.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23503');
    });

    it('lets buddha_app insert and delete a like, never rewrite one', async () => {
      const { a, b, post, comment } = await likeFixture();
      await createPostLike(t.db, { postId: post.id, userId: a.id });
      await createCommentLike(t.db, { commentId: comment.id, userId: a.id });
      await expect(
        t.db.update(postLikes).set({ userId: b.id }).where(eq(postLikes.postId, post.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db
          .update(commentLikes)
          .set({ userId: b.id })
          .where(eq(commentLikes.commentId, comment.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      // Unliking deletes the row; a repeated like after it is a new one.
      await t.db.delete(postLikes).where(eq(postLikes.postId, post.id));
      await t.db.delete(commentLikes).where(eq(commentLikes.commentId, comment.id));
      await createPostLike(t.db, { postId: post.id, userId: a.id });
      expect((await t.db.select().from(postLikes)).map((row) => row.userId)).toEqual([a.id]);
      expect(await t.db.select().from(commentLikes)).toEqual([]);
    });
  });

  describe('notices (migration 0036, #138)', () => {
    it('stores a notice with its text and images derived, unpinned, and gives an image to one notice only', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const media = await createMedia(t.db, { ownerId: admin.id });
      const notice = await createNotice(t.db, {
        title: '점검 안내',
        text: '첫 줄\n둘째 줄',
        imageIds: [media.id],
      });
      expect(notice).toMatchObject({
        title: '점검 안내',
        bodyText: '첫 줄\n둘째 줄',
        imageIds: [media.id],
        editedAt: null,
        pinnedAt: null,
        pinSlot: null,
      });
      expect(await t.db.select().from(noticeImages)).toEqual([
        { noticeId: notice.id, mediaId: media.id, createdAt: expect.any(Date) as unknown },
      ]);
      const [attached] = await t.db.select().from(mediaObjects);
      expect(attached?.attachedAt).toBeInstanceOf(Date);
      // One notice per image, as one post per image. Whether a post may hold it too is not the
      // database's to say (no constraint spans post_images and notice_images): the API refuses it
      // (notices.controller.test.ts).
      await expect(createNotice(t.db, { imageIds: [media.id] })).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'notice_images_media_id_unique',
      );
      // The relations resolve both ways.
      const withAll = await t.db.query.notices.findFirst({
        where: eq(notices.id, notice.id),
        with: { images: { with: { media: { with: { notice: true } } } } },
      });
      expect(withAll?.images.map((image) => image.media.notice?.noticeId)).toEqual([notice.id]);
    });

    it('requires a title with text', async () => {
      for (const title of ['', '   ']) {
        await expect(createNotice(t.db, { title })).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'notices_title_check',
        );
      }
    });

    it('holds the pin limit itself: a slot each, one to NOTICE_PIN_LIMIT, and a time with it', async () => {
      const pinned = [];
      for (let slot = 1; slot <= NOTICE_PIN_LIMIT; slot += 1) {
        pinned.push(await createNotice(t.db, { pinSlot: slot }));
      }
      expect(pinned.map((notice) => notice.pinnedAt)).toEqual(
        pinned.map(() => expect.any(Date) as unknown),
      );
      // A fourth pin has no slot to take, whoever writes: a slot taken, or one past the limit.
      await expect(createNotice(t.db, { pinSlot: 1 })).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'notices_pin_slot_unique',
      );
      for (const slot of [0, NOTICE_PIN_LIMIT + 1]) {
        await expect(createNotice(t.db, { pinSlot: slot })).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'notices_pin_slot_check',
        );
      }
      // Pinned means a time and a slot together.
      const unpinned = await createNotice(t.db);
      await expect(
        t.db.update(notices).set({ pinnedAt: new Date() }).where(eq(notices.id, unpinned.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'notices_pinned_check',
      );
      await expect(
        t.db.update(notices).set({ pinSlot: null }).where(eq(notices.id, pinned[0]!.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'notices_pinned_check',
      );
      // Unpinning frees the slot for another notice; unpinned notices are as many as written.
      await t.db
        .update(notices)
        .set({ pinnedAt: null, pinSlot: null })
        .where(eq(notices.id, pinned[0]!.id));
      await t.db
        .update(notices)
        .set({ pinnedAt: new Date(), pinSlot: 1 })
        .where(eq(notices.id, unpinned.id));
      const [count] = await t.db
        .select({ n: sql<number>`count(*)::int` })
        .from(notices)
        .where(sql`${notices.pinSlot} IS NOT NULL`);
      expect(count?.n).toBe(NOTICE_PIN_LIMIT);
    });

    it('keeps an edit’s history append-only, and deletable should a later decision ask', async () => {
      const notice = await createNotice(t.db);
      const [revision] = await t.db
        .insert(noticeRevisions)
        .values({
          noticeId: notice.id,
          title: notice.title,
          body: notice.body,
          bodyText: notice.bodyText,
          imageIds: [],
          writtenAt: notice.createdAt,
        })
        .returning();
      await expect(
        t.db
          .update(noticeRevisions)
          .set({ bodyText: 'rewritten' })
          .where(eq(noticeRevisions.id, revision!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      // A notice is not deleted while its history names it.
      await expect(t.db.delete(notices).where(eq(notices.id, notice.id))).rejects.toSatisfy(
        (e) => sqlState(e) === '23503',
      );
      // DELETE stays, as on post_revisions: the owner keeps a notice's history with no retention
      // period, so nothing deletes a version, and the database can still delete one should a later
      // decision ask (owner decision 2026-10-21, ADR-0077: «DB는 나중에 지울 수 있게»).
      await t.db.delete(noticeRevisions).where(eq(noticeRevisions.id, revision!.id));
      expect(await t.db.select().from(noticeRevisions)).toEqual([]);
    });
  });

  it('keeps a profile’s 소개 absent or with text, 160 characters at most (migration 0037, #41)', async () => {
    const { user: u, profile } = await createUser(t.db);
    // None until the member writes one: every new and existing profile.
    expect(profile.bio).toBeNull();
    const bioOf = async () =>
      (await t.db.select({ bio: profiles.bio }).from(profiles).where(eq(profiles.userId, u.id)))[0]
        ?.bio;
    // 160 characters, counted as code points (an emoji is one), line breaks kept.
    const longest = `${'😀'.repeat(80)}\n${'가'.repeat(79)}`;
    await t.db.update(profiles).set({ bio: longest }).where(eq(profiles.userId, u.id));
    expect(await bioOf()).toBe(longest);
    await expect(
      t.db
        .update(profiles)
        .set({ bio: `${longest}a` })
        .where(eq(profiles.userId, u.id)),
    ).rejects.toSatisfy((e) => sqlState(e) === '22001');
    for (const blank of ['', '   ']) {
      await expect(
        t.db.update(profiles).set({ bio: blank }).where(eq(profiles.userId, u.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'profiles_bio_check',
      );
    }
    // buddha_app writes it like the nickname and clears it with null.
    await t.db.update(profiles).set({ bio: null }).where(eq(profiles.userId, u.id));
    expect(await bioOf()).toBeNull();
  });

  describe('the profile image (migration 0038, #141)', () => {
    /** The image a profile names, read back. */
    const imageOf = async (userId: string) =>
      (
        await t.db
          .select({ imageId: profiles.imageId, imageKind: profiles.imageKind })
          .from(profiles)
          .where(eq(profiles.userId, userId))
      )[0];

    it('names a profile image of the profile’s own account, attached from the start', async () => {
      const { user: u, profile } = await createUser(t.db);
      // None until the member uploads one: every new and existing profile.
      expect(profile.imageId).toBeNull();
      expect(await imageOf(u.id)).toEqual({ imageId: null, imageKind: null });
      const image = await createProfileImage(t.db, { userId: u.id });
      expect(image).toMatchObject({ kind: 'profile_image', ownerId: u.id });
      expect(image.attachedAt).not.toBeNull();
      expect(await imageOf(u.id)).toEqual({ imageId: image.id, imageKind: 'profile_image' });
      // The relations resolve both ways.
      const withImage = await t.db.query.profiles.findFirst({
        where: eq(profiles.userId, u.id),
        with: { image: { with: { profile: true } } },
      });
      expect(withImage?.image?.id).toBe(image.id);
      expect(withImage?.image?.profile?.userId).toBe(u.id);
      // Cleared with null (a deletion, or an operator's removal that keeps the row, #50).
      await t.db.update(profiles).set({ imageId: null }).where(eq(profiles.userId, u.id));
      expect(await imageOf(u.id)).toEqual({ imageId: null, imageKind: null });
    });

    it('refuses another account’s image, a post’s image and a second profile for one image', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      // B's profile image, and an earlier one of B's that no profile names any more (as an
      // operator's removal keeps it, #50).
      const kept = await createProfileImage(t.db, { userId: b.id });
      const theirs = await createProfileImage(t.db, { userId: b.id });
      const postImage = await createMedia(t.db, { ownerId: a.id });
      // A post's image attached, as a post takes it, is still no profile image.
      await t.db
        .update(mediaObjects)
        .set({ attachedAt: new Date() })
        .where(eq(mediaObjects.id, postImage.id));
      for (const imageId of [kept.id, postImage.id, randomUUID()]) {
        await expect(
          t.db.update(profiles).set({ imageId }).where(eq(profiles.userId, a.id)),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23503' && sqlConstraint(e) === 'profiles_image_fk',
        );
      }
      // The image B's profile names is refused before its owner is looked at: one profile's.
      await expect(
        t.db.update(profiles).set({ imageId: theirs.id }).where(eq(profiles.userId, a.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'profiles_image_id_unique',
      );
      expect(await imageOf(a.id)).toEqual({ imageId: null, imageKind: null });
      expect(await imageOf(b.id)).toEqual({ imageId: theirs.id, imageKind: 'profile_image' });
      // The generated kind cannot be written.
      await expect(
        t.db.execute(sql`UPDATE profiles SET image_kind = 'post_image' WHERE user_id = ${a.id}`),
      ).rejects.toSatisfy((e) => sqlState(e) === '428C9');
    });

    it('keeps a profile image attached, and removable only once no profile names it', async () => {
      const { user: u } = await createUser(t.db);
      const image = await createProfileImage(t.db, { userId: u.id });
      await expect(
        t.db.update(mediaObjects).set({ attachedAt: null }).where(eq(mediaObjects.id, image.id)),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' &&
          sqlConstraint(e) === 'media_objects_profile_image_attached_check',
      );
      await expect(
        t.db.insert(mediaObjects).values({
          ownerId: u.id,
          kind: 'profile_image',
          storageKey: `profile-images/${randomUUID()}.png`,
          contentType: 'image/png',
          byteSize: 1,
          width: 1,
          height: 1,
        }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' &&
          sqlConstraint(e) === 'media_objects_profile_image_attached_check',
      );
      await expect(
        t.db.delete(mediaObjects).where(eq(mediaObjects.id, image.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23503' && sqlConstraint(e) === 'profiles_image_fk',
      );
      // Let go of first, in the same transaction, as the member's replacement and deletion do.
      await t.db.transaction(async (tx) => {
        await tx.update(profiles).set({ imageId: null }).where(eq(profiles.userId, u.id));
        await tx.delete(mediaObjects).where(eq(mediaObjects.id, image.id));
      });
      expect(await t.db.select().from(mediaObjects)).toEqual([]);
    });
  });

  describe('reports and moderation actions (migration 0039, #50)', () => {
    async function moderationFixture() {
      const { user: author } = await createUser(t.db);
      const { user: reporter } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: author.id });
      const comment = await createComment(t.db, { postId: post.id, authorId: author.id });
      return { author, reporter, admin, post, comment };
    }

    it('labels its enums exactly like their shared tuples', async () => {
      const labels = async (name: string) =>
        (
          await t.db.execute<{ label: string }>(
            sql`SELECT enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
                WHERE t.typname = ${name} ORDER BY e.enumsortorder`,
          )
        ).rows.map((row) => row.label);
      // #139 (migration 0042): the two reasons only an account restriction takes, at the end.
      expect(await labels('report_reason')).toEqual([...MODERATION_REASONS]);
      expect(MODERATION_REASONS.slice(0, REPORT_REASONS.length)).toEqual([...REPORT_REASONS]);
      expect(await labels('report_target_type')).toEqual([...REPORT_TARGET_TYPES]);
      expect(await labels('report_status')).toEqual([...REPORT_STATUSES]);
    });

    it('stores a report on a post, a comment and a profile, each in its own shape', async () => {
      const { author, reporter, post, comment } = await moderationFixture();
      const onPost = await createReport(t.db, {
        reporterId: reporter.id,
        reportedUserId: author.id,
        postId: post.id,
      });
      const onComment = await createReport(t.db, {
        reporterId: reporter.id,
        reportedUserId: author.id,
        commentId: comment.id,
        reason: 'other',
        description: '저작권 침해',
      });
      const onProfile = await createReport(t.db, {
        reporterId: reporter.id,
        reportedUserId: author.id,
        reason: 'impersonation',
      });
      expect([onPost.targetType, onComment.targetType, onProfile.targetType]).toEqual([
        'post',
        'comment',
        'profile',
      ]);
      // The generated key is the target as one text: the queue's group.
      expect([onPost.targetKey, onComment.targetKey, onProfile.targetKey]).toEqual([
        post.id,
        comment.id,
        author.id,
      ]);
      expect(onPost).toMatchObject({ status: 'pending', resolvedAt: null, actionId: null });
      // The wrong shapes, whoever writes.
      for (const values of [
        { targetType: 'post' as const, postId: null, commentId: null },
        { targetType: 'post' as const, postId: post.id, commentId: comment.id },
        { targetType: 'comment' as const, postId: post.id, commentId: null },
        { targetType: 'profile' as const, postId: post.id, commentId: null },
      ]) {
        await expect(
          t.db.insert(reports).values({
            ...values,
            reportedUserId: author.id,
            reporterId: reporter.id,
            reporterPhoneHash: randomPhoneHash(),
            reason: 'spam',
          }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'reports_target_check',
        );
      }
      await expect(
        t.db.execute(sql`UPDATE reports SET target_key = 'x' WHERE id = ${onPost.id}`),
      ).rejects.toSatisfy((e) => sqlState(e) === '428C9');
    });

    it('refuses a report on oneself, a 기타 without a description and a hash that is not one', async () => {
      const { author, reporter, post } = await moderationFixture();
      await expect(
        createReport(t.db, { reporterId: author.id, reportedUserId: author.id, postId: post.id }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'reports_not_own_check',
      );
      for (const description of [null, '  ']) {
        await expect(
          createReport(t.db, {
            reporterId: reporter.id,
            reportedUserId: author.id,
            postId: post.id,
            reason: 'other',
            description,
          }),
        ).rejects.toSatisfy((e) => sqlState(e) === '23514');
      }
      await expect(
        createReport(t.db, {
          reporterId: reporter.id,
          reportedUserId: author.id,
          postId: post.id,
          reporterPhoneHash: 'A'.repeat(64),
        }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'reports_phone_hash_check',
      );
    });

    it('holds one pending report per account and target, and takes another once it is processed (decision 7)', async () => {
      const { author, reporter, admin, post } = await moderationFixture();
      const first = await createReport(t.db, {
        reporterId: reporter.id,
        reportedUserId: author.id,
        postId: post.id,
      });
      await expect(
        createReport(t.db, { reporterId: reporter.id, reportedUserId: author.id, postId: post.id }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23505' && sqlConstraint(e) === 'reports_pending_reporter_target_idx',
      );
      // The same account on the profile is another target.
      await createReport(t.db, { reporterId: reporter.id, reportedUserId: author.id });
      await t.db
        .update(reports)
        .set({
          status: 'dismissed',
          resolvedAt: new Date(),
          resolvedBy: admin.id,
          dismissalReason: '위반 아님',
        })
        .where(eq(reports.id, first.id));
      await createReport(t.db, {
        reporterId: reporter.id,
        reportedUserId: author.id,
        postId: post.id,
      });
      expect(
        (await t.db.select().from(reports).where(eq(reports.postId, post.id))).map((r) => r.status),
      ).toEqual(expect.arrayContaining(['dismissed', 'pending']));
    });

    it('writes a processing once, with who and when, and never changes what was reported', async () => {
      const { author, reporter, admin, post } = await moderationFixture();
      const report = await createReport(t.db, {
        reporterId: reporter.id,
        reportedUserId: author.id,
        postId: post.id,
      });
      // A processing without its operator, time or reason is not one.
      for (const set of [
        { status: 'dismissed' as const, resolvedAt: new Date(), dismissalReason: '없음' },
        { status: 'dismissed' as const, resolvedAt: new Date(), resolvedBy: admin.id },
        { status: 'actioned' as const, resolvedAt: new Date(), resolvedBy: admin.id },
      ]) {
        await expect(
          t.db.update(reports).set(set).where(eq(reports.id, report.id)),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'reports_resolution_check',
        );
      }
      // The member reported never processes a report on themselves (decision 4 #50).
      await expect(
        t.db
          .update(reports)
          .set({
            status: 'dismissed',
            resolvedAt: new Date(),
            resolvedBy: author.id,
            dismissalReason: '없음',
          })
          .where(eq(reports.id, report.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'reports_not_own_check',
      );
      await expect(
        t.db.update(reports).set({ reason: 'harassment' }).where(eq(reports.id, report.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('cannot change what was reported'));
      const action = await createModerationAction(t.db, {
        userId: author.id,
        createdBy: admin.id,
        postId: post.id,
      });
      await t.db
        .update(reports)
        .set({
          status: 'actioned',
          resolvedAt: new Date(),
          resolvedBy: admin.id,
          actionId: action.id,
        })
        .where(eq(reports.id, report.id));
      await expect(
        t.db
          .update(reports)
          .set({ status: 'dismissed', actionId: null, dismissalReason: '번복' })
          .where(eq(reports.id, report.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('was processed'));
      // Removed with the retention period (#184): buddha_app deletes.
      await t.db.delete(reports).where(eq(reports.id, report.id));
      expect(await t.db.select().from(reports)).toEqual([]);
    });

    it('takes a change of the hash alone, and only from the operator’s number change (owner decision 2026-10-21)', async () => {
      // docs/OPERATIONS.md moves the person's pending and recent reports onto the new number's hash
      // (ADR-0081): the keep-record trigger takes that change from the transaction that names the
      // account and the new hash (its SET LOCAL lines), and nothing else of the row with it.
      const { author, reporter, admin, post, comment } = await moderationFixture();
      await createPhoneVerification(t.db, { userId: reporter.id });
      const oldHash = randomPhoneHash();
      const newHash = randomPhoneHash();
      const pending = await createReport(t.db, {
        reporterId: reporter.id,
        reporterPhoneHash: oldHash,
        reportedUserId: author.id,
        postId: post.id,
      });
      const dismissed = await createReport(t.db, {
        reporterId: reporter.id,
        reporterPhoneHash: oldHash,
        reportedUserId: author.id,
        commentId: comment.id,
        status: 'dismissed',
        resolvedBy: admin.id,
        dismissalReason: '위반 아님',
      });
      const { user: someoneElse } = await createUser(t.db);
      await createPhoneVerification(t.db, { userId: someoneElse.id });
      const others = await createReport(t.db, {
        reporterId: someoneElse.id,
        reporterPhoneHash: oldHash,
        reportedUserId: author.id,
        postId: post.id,
      });
      const keeps = 'keeps the number it was sent with';
      const moveTo = (id: string, hash: string) =>
        sql`UPDATE reports SET reporter_phone_hash = ${hash} WHERE id = ${id}`;
      /** A transaction as the number change's: its SET LOCAL lines, then `body`. */
      const asNumberChange = (
        body: (tx: Parameters<Parameters<typeof t.db.transaction>[0]>[0]) => Promise<unknown>,
        settings: Record<string, string> = {
          'phone_change.user_id': reporter.id,
          'phone_change.new_hash': newHash,
        },
      ) =>
        t.db.transaction(async (tx) => {
          for (const [name, value] of Object.entries(settings)) {
            await tx.execute(sql`SELECT set_config(${name}, ${value}, true)`);
          }
          await body(tx);
        });
      // Any write of the app's: no setting names it.
      await expect(t.db.execute(moveTo(pending.id, newHash))).rejects.toSatisfy((e) =>
        errorMessage(e).includes(keeps),
      );
      // In the change: another hash, another account's report, or more than the hash — refused.
      await expect(
        asNumberChange((tx) => tx.execute(moveTo(pending.id, randomPhoneHash()))),
      ).rejects.toSatisfy((e) => errorMessage(e).includes(keeps));
      await expect(
        asNumberChange((tx) => tx.execute(moveTo(others.id, newHash))),
      ).rejects.toSatisfy((e) => errorMessage(e).includes(keeps));
      for (const more of [
        sql`reason = 'harassment'`,
        sql`description = '바꾼 설명'`,
        sql`status = 'dismissed', resolved_at = now(), resolved_by = ${admin.id}, dismissal_reason = '없음'`,
      ]) {
        await expect(
          asNumberChange((tx) =>
            tx.execute(
              sql`UPDATE reports SET reporter_phone_hash = ${newHash}, ${more} WHERE id = ${pending.id}`,
            ),
          ),
        ).rejects.toSatisfy((e) => errorMessage(e).includes("changes its number's hash alone"));
      }
      // The hash alone, of the account's reports — a processed one too.
      await asNumberChange(async (tx) => {
        await tx.execute(moveTo(pending.id, newHash));
        await tx.execute(moveTo(dismissed.id, newHash));
      });
      const after = await t.db.select().from(reports);
      const byId = new Map(after.map((row) => [row.id, row]));
      expect(byId.get(pending.id)).toEqual({ ...pending, reporterPhoneHash: newHash });
      expect(byId.get(dismissed.id)).toEqual({ ...dismissed, reporterPhoneHash: newHash });
      expect(byId.get(others.id)).toEqual(others);
      // Once the change names the old number's hash (#49's final procedure), a withdrawn account's
      // report on that number is the account's too; a live account's never is.
      const { user: withdrawn } = await createUser(t.db);
      const inherited = await createReport(t.db, {
        reporterId: withdrawn.id,
        reporterPhoneHash: oldHash,
        reportedUserId: author.id,
      });
      const withOld = {
        'phone_change.user_id': reporter.id,
        'phone_change.new_hash': newHash,
        'phone_change.old_hash': oldHash,
      };
      await expect(
        asNumberChange((tx) => tx.execute(moveTo(inherited.id, newHash))),
      ).rejects.toSatisfy((e) => errorMessage(e).includes(keeps));
      await expect(
        asNumberChange((tx) => tx.execute(moveTo(others.id, newHash)), withOld),
      ).rejects.toSatisfy((e) => errorMessage(e).includes(keeps));
      await asNumberChange((tx) => tx.execute(moveTo(inherited.id, newHash)), withOld);
      const [moved] = await t.db.select().from(reports).where(eq(reports.id, inherited.id));
      expect(moved).toEqual({ ...inherited, reporterPhoneHash: newHash });
      // The processing's rules hold as before around it: a processed report keeps its result.
      await expect(
        t.db.update(reports).set({ reason: 'harassment' }).where(eq(reports.id, dismissed.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('was processed'));
    });

    it('holds an action to its types, its subject’s shape, its reason and another operator', async () => {
      const { author, admin, post, comment } = await moderationFixture();
      const base = { userId: author.id, createdBy: admin.id, reason: 'spam' as const };
      await expect(
        t.db.insert(moderationActions).values({ ...base, type: 'ban' }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_type_check',
      );
      for (const values of [
        { type: 'hide', postId: null, commentId: null },
        { type: 'hide', postId: post.id, commentId: comment.id },
        { type: 'warning', postId: post.id, commentId: comment.id },
        { type: 'bio_clear', postId: post.id, commentId: null },
      ]) {
        await expect(
          t.db.insert(moderationActions).values({ ...base, ...values }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_subject_check',
        );
      }
      await expect(
        t.db.insert(moderationActions).values({ ...base, type: 'warning', reason: 'other' }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_other_note_check',
      );
      await expect(
        t.db.insert(moderationActions).values({ ...base, type: 'warning', endsAt: new Date() }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_ends_at_check',
      );
      await expect(
        t.db.insert(moderationActions).values({ ...base, type: 'warning', createdBy: author.id }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_not_own_check',
      );
      // A warning about nothing, about a comment, and a hiding of each.
      await createModerationAction(t.db, { ...base, type: 'warning' });
      await createModerationAction(t.db, { ...base, type: 'warning', commentId: comment.id });
      await createModerationAction(t.db, { ...base, postId: post.id });
      await createModerationAction(t.db, { ...base, commentId: comment.id });
      expect(await t.db.select().from(moderationActions)).toHaveLength(4);
    });

    it('keeps one standing hiding per item, and writes a cancellation once', async () => {
      const { author, admin, post } = await moderationFixture();
      const { user: other } = await createUser(t.db, { role: 'admin' });
      const hide = await createModerationAction(t.db, {
        userId: author.id,
        createdBy: admin.id,
        postId: post.id,
      });
      await expect(
        createModerationAction(t.db, { userId: author.id, createdBy: other.id, postId: post.id }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23505' &&
          sqlConstraint(e) === 'moderation_actions_standing_post_hide_idx',
      );
      await expect(
        t.db
          .update(moderationActions)
          .set({ note: '다른 설명' })
          .where(eq(moderationActions.id, hide.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('cannot change what was done'));
      // The member never cancels an action on themselves either.
      await expect(
        t.db
          .update(moderationActions)
          .set({ cancelledAt: new Date(), cancelledBy: author.id, cancelReason: '이의 인정' })
          .where(eq(moderationActions.id, hide.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_not_own_check',
      );
      await expect(
        t.db
          .update(moderationActions)
          .set({ cancelledAt: new Date(), cancelledBy: other.id })
          .where(eq(moderationActions.id, hide.id)),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_cancellation_check',
      );
      await t.db
        .update(moderationActions)
        .set({ cancelledAt: new Date(), cancelledBy: other.id, cancelReason: '이의 인정' })
        .where(eq(moderationActions.id, hide.id));
      await expect(
        t.db
          .update(moderationActions)
          .set({ cancelReason: '다른 사유' })
          .where(eq(moderationActions.id, hide.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('was cancelled'));
      // Once cancelled, the item may be hidden again.
      await createModerationAction(t.db, {
        userId: author.id,
        createdBy: other.id,
        postId: post.id,
      });
    });

    it('keeps what a profile action took away, one item each, never rewritten', async () => {
      const { author, admin } = await moderationFixture();
      const image = await createProfileImage(t.db, { userId: author.id });
      await t.db.update(profiles).set({ imageId: null }).where(eq(profiles.userId, author.id));
      const removal = await createModerationAction(t.db, {
        userId: author.id,
        createdBy: admin.id,
        type: 'image_remove',
        removed: { imageId: image.id },
      });
      const [kept] = await t.db
        .select()
        .from(profileItemRemovals)
        .where(eq(profileItemRemovals.actionId, removal.id));
      expect(kept).toEqual({ actionId: removal.id, nickname: null, bio: null, imageId: image.id });
      // The image is the record's until #184 removes it.
      await expect(
        t.db.delete(mediaObjects).where(eq(mediaObjects.id, image.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23503');
      await expect(
        t.db
          .update(profileItemRemovals)
          .set({ imageId: null, bio: 'x' })
          .where(eq(profileItemRemovals.actionId, removal.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      const action = await createModerationAction(t.db, {
        userId: author.id,
        createdBy: admin.id,
        type: 'warning',
      });
      await expect(
        t.db.insert(profileItemRemovals).values({ actionId: action.id, nickname: 'a', bio: 'b' }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'profile_item_removals_item_check',
      );
      await t.db.delete(profileItemRemovals).where(eq(profileItemRemovals.actionId, removal.id));
      await t.db.delete(mediaObjects).where(eq(mediaObjects.id, image.id));
    });

    it('names the nickname reset a hold came from: one hold an action, kept with it, and handed to the member alone (owner decision 2026-10-22)', async () => {
      const { author, reporter, admin } = await moderationFixture();
      const reset = await createModerationAction(t.db, {
        userId: author.id,
        createdBy: admin.id,
        type: 'nickname_reset',
        removed: { nickname: '사칭닉네임' },
      });
      const held = (nickname: string, userId: string) =>
        t.db.transaction((tx) => isNicknameHeld(tx, nickname, userId));
      // The reset's hold names no account: held from everybody, the member too (2026-10-21).
      const [hold] = await t.db
        .insert(nicknameHolds)
        .values({ nickname: '사칭닉네임', userId: null, actionId: reset.id })
        .returning();
      expect(await held('사칭닉네임', author.id)).toBe(true);
      expect(await held('사칭닉네임', reporter.id)).toBe(true);
      // One hold an action, and only an action there is.
      await expect(
        t.db
          .insert(nicknameHolds)
          .values({ nickname: '사칭닉네임', userId: null, actionId: reset.id }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'nickname_holds_action_id_unique',
      );
      await expect(
        t.db.insert(nicknameHolds).values({ nickname: '아무닉네임', actionId: randomUUID() }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23503' &&
          sqlConstraint(e) === 'nickname_holds_action_id_moderation_actions_id_fk',
      );
      // The action stays while its hold does (#184 removes the hold first).
      await t.db.delete(profileItemRemovals).where(eq(profileItemRemovals.actionId, reset.id));
      await expect(
        t.db.delete(moderationActions).where(eq(moderationActions.id, reset.id)),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23503' &&
          sqlConstraint(e) === 'nickname_holds_action_id_moderation_actions_id_fk',
      );
      // Handed to the member (the reset's cancellation): theirs to pick, nobody else's yet.
      await t.db
        .update(nicknameHolds)
        .set({ userId: author.id })
        .where(eq(nicknameHolds.id, hold!.id));
      expect(await held('사칭닉네임', author.id)).toBe(false);
      expect(await held('사칭닉네임', reporter.id)).toBe(true);
      expect(await held('사칭닉네임', admin.id)).toBe(true);
      // A member's own change names no action.
      const [own] = await t.db
        .insert(nicknameHolds)
        .values({ nickname: '내가버린닉', userId: author.id })
        .returning();
      expect(own?.actionId).toBeNull();
    });
  });

  describe('writing restrictions and the changes of their end (migration 0040, #185)', () => {
    const DAY = 24 * 60 * 60 * 1_000;

    async function restrictionFixture() {
      const { user: member } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: member.id });
      const comment = await createComment(t.db, { postId: post.id, authorId: member.id });
      return { member, admin, post, comment };
    }
    /** A writing restriction given `ago` ms back for `term` ms (null: 무기한). */
    const restrict = (
      userId: string,
      createdBy: string,
      ago: number,
      term: number | null,
      extra: { postId?: string; commentId?: string } = {},
    ) => {
      const createdAt = new Date(Date.now() - ago);
      return createModerationAction(t.db, {
        userId,
        createdBy,
        type: 'writing_restriction',
        createdAt,
        endsAt: term === null ? null : new Date(createdAt.getTime() + term),
        ...extra,
      });
    };
    const setEnd = (id: string, endsAt: Date | null | ReturnType<typeof sql>) =>
      t.db.update(moderationActions).set({ endsAt }).where(eq(moderationActions.id, id));
    const onlyForward = (e: unknown) =>
      errorMessage(e).includes('only brings a standing restriction');

    it('takes a term or none, about one of the member’s items at most, never ending before it began', async () => {
      const { member, admin, post, comment } = await restrictionFixture();
      const base = {
        type: 'writing_restriction',
        userId: member.id,
        createdBy: admin.id,
        reason: 'spam' as const,
      };
      await restrict(member.id, admin.id, 0, 7 * DAY);
      await restrict(member.id, admin.id, 0, null);
      await restrict(member.id, admin.id, 0, DAY, { postId: post.id });
      await restrict(member.id, admin.id, 0, DAY, { commentId: comment.id });
      await expect(
        t.db.insert(moderationActions).values({ ...base, postId: post.id, commentId: comment.id }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_subject_check',
      );
      const at = new Date();
      await expect(
        t.db
          .insert(moderationActions)
          .values({ ...base, createdAt: at, endsAt: new Date(at.getTime() - 1) }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_ends_at_check',
      );
      // Nothing else has an end; the operator is never the member.
      for (const type of ['warning', 'hide', 'bio_clear']) {
        await expect(
          t.db.insert(moderationActions).values({
            ...base,
            type,
            postId: type === 'hide' ? post.id : null,
            endsAt: new Date(Date.now() + DAY),
          }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_ends_at_check',
        );
      }
      await expect(
        t.db.insert(moderationActions).values({ ...base, createdBy: member.id }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_not_own_check',
      );
      expect(
        await t.db
          .select()
          .from(moderationActions)
          .where(eq(moderationActions.type, 'writing_restriction')),
      ).toHaveLength(4);
    });

    it('brings a standing restriction’s end forward only — never back, never to 무기한, never to the past, never once ended', async () => {
      const { member, admin } = await restrictionFixture();
      const week = await restrict(member.id, admin.id, DAY, 7 * DAY);
      const sixDaysOn = new Date(week.createdAt.getTime() + 6 * DAY);
      await setEnd(week.id, new Date(week.createdAt.getTime() + 3 * DAY));
      // Back, to 무기한, to the past (after its start, before now): refused.
      await expect(setEnd(week.id, sixDaysOn)).rejects.toSatisfy(onlyForward);
      await expect(setEnd(week.id, null)).rejects.toSatisfy(onlyForward);
      await expect(setEnd(week.id, new Date(Date.now() - 60_000))).rejects.toSatisfy(onlyForward);
      // 무기한 to a term (감경 includes it).
      const indefinite = await restrict(member.id, admin.id, DAY, null);
      await setEnd(indefinite.id, new Date(Date.now() + DAY));
      // A lift: the end at the transaction's now; then it has ended, and nothing moves it again.
      await setEnd(week.id, sql`now()`);
      await expect(setEnd(week.id, new Date(Date.now() + 1_000))).rejects.toSatisfy(onlyForward);
      // One ended by its term is as closed.
      const ended = await restrict(member.id, admin.id, 2 * DAY, DAY);
      await expect(setEnd(ended.id, new Date(Date.now() + 1_000))).rejects.toSatisfy(onlyForward);
      // What was given stays: the reason, the operator, the time.
      await expect(
        t.db
          .update(moderationActions)
          .set({ note: '다른 설명' })
          .where(eq(moderationActions.id, indefinite.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('cannot change what was done'));
      // Another type's end never opens, and a cancelled restriction no longer changes.
      const warning = await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'warning',
      });
      await expect(setEnd(warning.id, new Date(Date.now() + DAY))).rejects.toSatisfy(onlyForward);
      await t.db
        .update(moderationActions)
        .set({ cancelledAt: new Date(), cancelledBy: admin.id, cancelReason: '이의 인정' })
        .where(eq(moderationActions.id, indefinite.id));
      await expect(setEnd(indefinite.id, new Date(Date.now() + 1_000))).rejects.toSatisfy((e) =>
        errorMessage(e).includes('was cancelled'),
      );
      // A cancellation and an end change are never one write.
      const both = await restrict(member.id, admin.id, 0, 7 * DAY);
      await expect(
        t.db
          .update(moderationActions)
          .set({
            endsAt: new Date(Date.now() + DAY),
            cancelledAt: new Date(),
            cancelledBy: admin.id,
            cancelReason: '이의 인정',
          })
          .where(eq(moderationActions.id, both.id)),
      ).rejects.toSatisfy(onlyForward);
    });

    it('keeps each change of an end as made: earlier only, a kind and a reason, never rewritten', async () => {
      const { member, admin } = await restrictionFixture();
      const action = await restrict(member.id, admin.id, 0, 7 * DAY);
      const previousEndsAt = action.endsAt!;
      const endsAt = new Date(previousEndsAt.getTime() - 4 * DAY);
      const base = { actionId: action.id, createdBy: admin.id, reason: '이의 일부 인정' };
      const [change] = await t.db
        .insert(restrictionEndChanges)
        .values({ ...base, kind: 'shorten', previousEndsAt, endsAt })
        .returning();
      // From 무기한 to anything.
      await t.db
        .insert(restrictionEndChanges)
        .values({ ...base, kind: 'lift', previousEndsAt: null, endsAt: new Date() });
      await expect(
        t.db
          .insert(restrictionEndChanges)
          .values({ ...base, kind: 'extend', previousEndsAt, endsAt }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'restriction_end_changes_kind_check',
      );
      await expect(
        t.db
          .insert(restrictionEndChanges)
          .values({ ...base, kind: 'shorten', previousEndsAt: endsAt, endsAt: previousEndsAt }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' && sqlConstraint(e) === 'restriction_end_changes_earlier_check',
      );
      await expect(
        t.db
          .insert(restrictionEndChanges)
          .values({ ...base, kind: 'shorten', previousEndsAt, endsAt, reason: '   ' }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' && sqlConstraint(e) === 'restriction_end_changes_reason_check',
      );
      await expect(
        t.db
          .insert(restrictionEndChanges)
          .values({ ...base, kind: 'shorten', previousEndsAt, endsAt, actionId: randomUUID() }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23503' &&
          sqlConstraint(e) === 'restriction_end_changes_action_id_moderation_actions_id_fk',
      );
      // buddha_app never rewrites one (UPDATE revoked); the action stays while its changes do.
      await expect(
        t.db
          .update(restrictionEndChanges)
          .set({ reason: '다른 사유' })
          .where(eq(restrictionEndChanges.id, change!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db.delete(moderationActions).where(eq(moderationActions.id, action.id)),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23503' &&
          sqlConstraint(e) === 'restriction_end_changes_action_id_moderation_actions_id_fk',
      );
      // #184 removes the changes first, then the action.
      await t.db.delete(restrictionEndChanges).where(eq(restrictionEndChanges.actionId, action.id));
      await t.db.delete(moderationActions).where(eq(moderationActions.id, action.id));
    });
  });

  describe('write limits and repeated links (migration 0041, #187)', () => {
    /** A post with a 댓글 under it, by a new account. */
    async function linkFixture() {
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: author.id });
      const comment = await createComment(t.db, { postId: post.id, authorId: author.id });
      return { author, post, comment };
    }

    it('records a counted write by number, kind and time only, never rewritten', async () => {
      const hash = randomPhoneHash();
      const event = await createWriteLimitEvent(t.db, { phoneHash: hash, action: 'post' });
      expect(event).toMatchObject({ phoneHash: hash, action: 'post' });
      for (const action of ['comment', 'edit', 'upload'] as const) {
        await createWriteLimitEvent(t.db, { phoneHash: hash, action });
      }
      await expect(
        t.db.insert(writeLimitEvents).values({ phoneHash: hash, action: 'report' as 'post' }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'write_limit_events_action_check',
      );
      for (const phoneHash of ['01012345678', 'A'.repeat(64), 'a'.repeat(63)]) {
        await expect(createWriteLimitEvent(t.db, { phoneHash, action: 'post' })).rejects.toSatisfy(
          (e) =>
            sqlState(e) === '23514' && sqlConstraint(e) === 'write_limit_events_phone_hash_check',
        );
      }
      await expect(
        t.db
          .update(writeLimitEvents)
          .set({ action: 'edit' })
          .where(eq(writeLimitEvents.id, event.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      // The worker's purge deletes a row once it left the longest window.
      await t.db.delete(writeLimitEvents).where(eq(writeLimitEvents.id, event.id));
      expect(await t.db.select().from(writeLimitEvents)).toHaveLength(3);
    });

    it('records a link use of exactly one post or comment, never rewritten', async () => {
      const { post, comment } = await linkFixture();
      const url = 'https://example.com/a';
      const onPost = await createLinkUse(t.db, { url, postId: post.id });
      await createLinkUse(t.db, { url, commentId: comment.id });
      await expect(createLinkUse(t.db, { url })).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'link_uses_target_check',
      );
      await expect(
        createLinkUse(t.db, { url, postId: post.id, commentId: comment.id }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'link_uses_target_check',
      );
      await expect(
        createLinkUse(t.db, { url, postId: post.id, phoneHash: 'x'.repeat(64) }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'link_uses_phone_hash_check',
      );
      await expect(
        t.db.update(linkUses).set({ url: 'https://b.example' }).where(eq(linkUses.id, onPost.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await t.db.delete(linkUses).where(eq(linkUses.id, onPost.id));
      expect(await t.db.select().from(linkUses)).toHaveLength(1);
    });

    it('keeps a review-list entry once per item, link and rule, changing only its mark, and lets it go', async () => {
      const { author, post, comment } = await linkFixture();
      const url = 'https://example.com/a';
      const flag = await createLinkFlag(t.db, { url, reason: 'same_account', postId: post.id });
      expect(flag.reviewActionId).toBeNull();
      // The same item, link and rule again: refused, the empty comment column notwithstanding.
      await expect(
        createLinkFlag(t.db, { url, reason: 'same_account', postId: post.id }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23505' && sqlConstraint(e) === 'link_flags_url_reason_target_unique',
      );
      await expect(
        createLinkFlag(t.db, { url, reason: 'same_account', commentId: comment.id }),
      ).resolves.toBeDefined();
      await expect(
        createLinkFlag(t.db, { url, reason: 'same_account', commentId: comment.id }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23505');
      // Another rule or another link is another entry.
      await createLinkFlag(t.db, { url, reason: 'many_accounts', postId: post.id });
      const other = await createLinkFlag(t.db, {
        url: 'https://b.example',
        reason: 'same_account',
        postId: post.id,
      });
      await expect(
        createLinkFlag(t.db, { url, reason: 'body_repeat' as 'same_account', postId: post.id }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'link_flags_reason_check',
      );
      await expect(createLinkFlag(t.db, { url, reason: 'same_account' })).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'link_flags_target_check',
      );
      // buddha_app updates the mark only (owner decision 2026-10-22).
      await expect(
        t.db.update(linkFlags).set({ url: 'https://c.example' }).where(eq(linkFlags.id, flag.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db.update(linkFlags).set({ flaggedAt: new Date() }).where(eq(linkFlags.id, flag.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      // The mark names an admin_actions row, and is set once.
      const mark = async () => {
        const [row] = await t.db
          .insert(adminActions)
          .values({
            adminId: author.id,
            type: 'link_flag_review',
            targetType: 'link',
            targetId: url,
          })
          .returning({ id: adminActions.id });
        return row!.id;
      };
      await expect(
        t.db
          .update(linkFlags)
          .set({ reviewActionId: randomUUID() })
          .where(eq(linkFlags.id, flag.id)),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23503' &&
          sqlConstraint(e) === 'link_flags_review_action_id_admin_actions_id_fk',
      );
      const first = await mark();
      await t.db.update(linkFlags).set({ reviewActionId: first }).where(eq(linkFlags.id, flag.id));
      for (const reviewActionId of [await mark(), null]) {
        await expect(
          t.db.update(linkFlags).set({ reviewActionId }).where(eq(linkFlags.id, flag.id)),
        ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      }
      // The relations resolve both ways, the mark's too.
      const withPost = await t.db.query.linkFlags.findFirst({
        where: eq(linkFlags.id, flag.id),
        with: { post: true, comment: true, review: true },
      });
      expect(withPost?.post?.id).toBe(post.id);
      expect(withPost?.comment).toBeNull();
      expect(withPost?.review?.id).toBe(first);
      const markWith = await t.db.query.adminActions.findFirst({
        where: eq(adminActions.id, first),
        with: { linkFlags: true },
      });
      expect(markWith?.linkFlags.map((row) => row.id)).toEqual([flag.id]);
      const postWith = await t.db.query.posts.findFirst({
        where: eq(posts.id, post.id),
        with: { linkFlags: true },
      });
      expect(postWith?.linkFlags).toHaveLength(3);
      const commentWith = await t.db.query.postComments.findFirst({
        where: eq(postComments.id, comment.id),
        with: { linkFlags: true },
      });
      expect(commentWith?.linkFlags.map((row) => row.reason)).toEqual(['same_account']);
      // Deleted when its retention period ends (#184, owner decision 2026-10-22), marked or not;
      // the operator's admin_actions row stays.
      await t.db.delete(linkFlags).where(inArray(linkFlags.id, [flag.id, other.id]));
      expect(await t.db.select().from(linkFlags)).toHaveLength(2);
      expect(await t.db.select().from(adminActions).where(eq(adminActions.id, first))).toHaveLength(
        1,
      );
    });
  });

  describe('account restrictions and their approvals (migration 0042, #139)', () => {
    const DAY = 24 * 60 * 60 * 1_000;

    async function accountFixture() {
      const { user: member } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const { user: second } = await createUser(t.db, { role: 'admin' });
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: member.id });
      return { member, admin, second, post };
    }
    /** A request of `kind` about `target`, asked by `by` and, unless `decidedBy` is null, approved. */
    const approval = (
      kind: string,
      targetType: string,
      targetId: string,
      by: string,
      decidedBy: string | null,
      status: 'approved' | 'rejected' = 'approved',
    ) =>
      createApprovalRequest(t.db, {
        kind,
        targetType,
        targetId,
        requestedBy: by,
        ...(decidedBy === null ? {} : { decision: { status, by: decidedBy } }),
      });
    const base = (member: string, admin: string) => ({
      type: 'account_restriction' as const,
      userId: member,
      createdBy: admin,
      reason: 'abnormal_trading' as const,
      note: '이상 거래',
    });
    const needsApproval = (e: unknown) =>
      errorMessage(e).includes('needs another admin') ||
      errorMessage(e).includes('only by an approved request') ||
      errorMessage(e).includes('only with an approved change');

    it('takes the owner’s reasons for it with an explanation, and keeps reports and every other action to the report reasons', async () => {
      const { member, admin, second, post } = await accountFixture();
      for (const reason of ACCOUNT_RESTRICTION_REASONS) {
        await createModerationAction(t.db, {
          ...base(member.id, admin.id),
          reason,
          approvedBy: second.id,
        });
      }
      for (const reason of ['off_topic', 'rights_infringement'] as const) {
        const request = await approval(
          'account_restriction',
          'user',
          member.id,
          admin.id,
          second.id,
        );
        await expect(
          t.db
            .insert(moderationActions)
            .values({ ...base(member.id, admin.id), reason, approvalId: request.id }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_reason_check',
        );
      }
      const request = await approval('account_restriction', 'user', member.id, admin.id, second.id);
      await expect(
        t.db
          .insert(moderationActions)
          .values({ ...base(member.id, admin.id), note: null, approvalId: request.id }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_reason_check',
      );
      for (const reason of ['abnormal_trading', 'multi_account'] as const) {
        await expect(
          createModerationAction(t.db, { userId: member.id, createdBy: admin.id, reason }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_reason_check',
        );
        await expect(
          t.db.insert(reports).values({
            targetType: 'post',
            postId: post.id,
            reportedUserId: member.id,
            reporterId: admin.id,
            reporterPhoneHash: randomPhoneHash(),
            reason: reason as never,
          }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'reports_reason_check',
        );
      }
      expect(
        await t.db
          .select()
          .from(moderationActions)
          .where(eq(moderationActions.type, 'account_restriction')),
      ).toHaveLength(ACCOUNT_RESTRICTION_REASONS.length);
    });

    it('comes into force only by another admin’s approval of a request for it, each approval once (ADR-0056 1-7)', async () => {
      const { member, admin, second } = await accountFixture();
      const values = base(member.id, admin.id);
      // No approval at all: the trigger refuses it before the CHECK would.
      await expect(t.db.insert(moderationActions).values(values)).rejects.toSatisfy(needsApproval);
      // Pending, rejected, of another kind, asked by another admin, about another member, or
      // approved by the member: none puts it in force.
      const { user: other } = await createUser(t.db);
      const { user: memberAdmin } = await createUser(t.db, { role: 'admin' });
      const refused = [
        await approval('account_restriction', 'user', member.id, admin.id, null),
        await approval('account_restriction', 'user', member.id, admin.id, second.id, 'rejected'),
        await approval('account_restriction_lift', 'user', member.id, admin.id, second.id),
        await approval('account_restriction', 'user', member.id, second.id, admin.id),
        await approval('account_restriction', 'user', other.id, admin.id, second.id),
      ];
      for (const request of refused) {
        await expect(
          t.db.insert(moderationActions).values({ ...values, approvalId: request.id }),
        ).rejects.toSatisfy(needsApproval);
      }
      const own = await approval(
        'account_restriction',
        'user',
        memberAdmin.id,
        admin.id,
        memberAdmin.id,
      );
      await expect(
        t.db
          .insert(moderationActions)
          .values({ ...base(memberAdmin.id, admin.id), approvalId: own.id }),
      ).rejects.toSatisfy(needsApproval);
      const approved = await approval(
        'account_restriction',
        'user',
        member.id,
        admin.id,
        second.id,
      );
      await t.db.insert(moderationActions).values({ ...values, approvalId: approved.id });
      await expect(
        t.db.insert(moderationActions).values({ ...values, approvalId: approved.id }),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23505' && sqlConstraint(e) === 'moderation_actions_approval_id_unique',
      );
      // Another type names no approval; the approval never changes once given.
      await expect(
        t.db.insert(moderationActions).values({
          ...values,
          type: 'writing_restriction',
          reason: 'spam',
          approvalId: (
            await approval('account_restriction', 'user', member.id, admin.id, second.id)
          ).id,
        }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'moderation_actions_approval_check',
      );
      const [action] = await t.db
        .select()
        .from(moderationActions)
        .where(eq(moderationActions.approvalId, approved.id));
      const another = await approval('account_restriction', 'user', member.id, admin.id, second.id);
      await expect(
        t.db
          .update(moderationActions)
          .set({ approvalId: another.id })
          .where(eq(moderationActions.id, action!.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('cannot change what was done'));
    });

    it('brings its end forward only with an approved change, and is cancelled only by an approved request', async () => {
      const { member, admin, second } = await accountFixture();
      const createdAt = new Date(Date.now() - DAY);
      const action = await createModerationAction(t.db, {
        ...base(member.id, admin.id),
        createdAt,
        endsAt: new Date(createdAt.getTime() + 7 * DAY),
        approvedBy: second.id,
      });
      const shortened = new Date(createdAt.getTime() + 3 * DAY);
      // The end alone: refused at the commit, with no change row.
      await expect(
        t.db
          .update(moderationActions)
          .set({ endsAt: shortened })
          .where(eq(moderationActions.id, action.id)),
      ).rejects.toSatisfy(needsApproval);
      const change = {
        actionId: action.id,
        kind: 'shorten',
        previousEndsAt: action.endsAt,
        endsAt: shortened,
        reason: '이의 일부 인정',
        createdBy: admin.id,
      };
      // A change row with no approval, a pending one, or another action's: refused.
      await expect(t.db.insert(restrictionEndChanges).values(change)).rejects.toSatisfy(
        needsApproval,
      );
      const pending = await approval(
        'account_restriction_shorten',
        'moderation_action',
        action.id,
        admin.id,
        null,
      );
      await expect(
        t.db.insert(restrictionEndChanges).values({ ...change, approvalId: pending.id }),
      ).rejects.toSatisfy(needsApproval);
      const lift = await approval(
        'account_restriction_lift',
        'moderation_action',
        action.id,
        admin.id,
        second.id,
      );
      await expect(
        t.db.insert(restrictionEndChanges).values({ ...change, approvalId: lift.id }),
      ).rejects.toSatisfy(needsApproval);
      // The end and its approved change together: in force.
      const shorten = await approval(
        'account_restriction_shorten',
        'moderation_action',
        action.id,
        admin.id,
        second.id,
      );
      await t.db.transaction(async (tx) => {
        await tx
          .update(moderationActions)
          .set({ endsAt: shortened })
          .where(eq(moderationActions.id, action.id));
        await tx.insert(restrictionEndChanges).values({ ...change, approvalId: shorten.id });
      });
      // Changed once, the end still moves only with a change that gives it: alone (a time the
      // record trigger lets through — to come, and before the end now) …
      const again = new Date(Date.now() + 60_000);
      await expect(
        t.db
          .update(moderationActions)
          .set({ endsAt: again })
          .where(eq(moderationActions.id, action.id)),
      ).rejects.toSatisfy(needsApproval);
      // … or with an approved change that gives another end.
      const another = await approval(
        'account_restriction_shorten',
        'moderation_action',
        action.id,
        admin.id,
        second.id,
      );
      await expect(
        t.db.transaction(async (tx) => {
          await tx
            .update(moderationActions)
            .set({ endsAt: again })
            .where(eq(moderationActions.id, action.id));
          await tx.insert(restrictionEndChanges).values({
            ...change,
            previousEndsAt: shortened,
            endsAt: new Date(again.getTime() + 60_000),
            approvalId: another.id,
          });
        }),
      ).rejects.toSatisfy(needsApproval);
      // A writing restriction's change names none.
      const writing = await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'writing_restriction',
        endsAt: new Date(Date.now() + DAY),
      });
      await expect(
        t.db.insert(restrictionEndChanges).values({
          ...change,
          actionId: writing.id,
          previousEndsAt: writing.endsAt,
          endsAt: new Date(Date.now() + 60_000),
          approvalId: lift.id,
        }),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('only an account restriction'));
      // Cancelled: only with an approved request to cancel this restriction.
      const cancel = { cancelledAt: new Date(), cancelledBy: admin.id, cancelReason: '이의 인정' };
      await expect(
        t.db.update(moderationActions).set(cancel).where(eq(moderationActions.id, action.id)),
      ).rejects.toSatisfy(needsApproval);
      await expect(
        t.db
          .update(moderationActions)
          .set({ ...cancel, cancelApprovalId: lift.id })
          .where(eq(moderationActions.id, action.id)),
      ).rejects.toSatisfy(needsApproval);
      const cancelRequest = await approval(
        'account_restriction_cancel',
        'moderation_action',
        action.id,
        admin.id,
        second.id,
      );
      await t.db
        .update(moderationActions)
        .set({ ...cancel, cancelApprovalId: cancelRequest.id })
        .where(eq(moderationActions.id, action.id));
      const [cancelled] = await t.db
        .select()
        .from(moderationActions)
        .where(eq(moderationActions.id, action.id));
      expect(cancelled).toMatchObject({ endsAt: shortened, cancelApprovalId: cancelRequest.id });
      // The factory's way: a cancelled account restriction names its cancellation's approval.
      await createModerationAction(t.db, {
        ...base(member.id, admin.id),
        approvedBy: second.id,
        cancelled: { at: new Date(), by: admin.id, reason: '취소', approvedBy: second.id },
      });
    });
  });

  describe('closed accounts (migration 0043, #140)', () => {
    type Kept =
      | 'session'
      | 'account'
      | 'reset'
      | 'verification'
      | 'watch'
      | 'unwatch'
      | 'search'
      | 'notification'
      | 'interest'
      | 'hold'
      | 'timeZone'
      | 'coin'
      | 'address'
      | 'request';

    /**
     * An account with every row a closure deletes or changes: a session, a sign-in method, a
     * password-reset token, a 본인확인 record, a watch (and its event), a search, a notification
     * (its inbox, #53), an interest
     * category, a nickname hold of its own, a time zone, Coin, its address and name — and the two
     * kinds of account restriction request about it still waiting: one to restrict it (`request`,
     * its target the member) and one to lift an ended restriction of its (`change`, its target that
     * restriction).
     */
    async function closable() {
      const { user: member } = await createUser(t.db, { balanceCoin: 5_000n });
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const { user: approver } = await createUser(t.db, { role: 'admin' });
      const market = await createMarket(t.db);
      const category = await createCategory(t.db);
      await t.db.insert(session).values({
        id: randomUUID(),
        token: randomUUID(),
        userId: member.id,
        expiresAt: new Date(Date.now() + 60_000),
        updatedAt: new Date(),
      });
      await t.db.insert(account).values({
        id: randomUUID(),
        accountId: member.id,
        providerId: 'credential',
        userId: member.id,
        password: 'salt:key',
        updatedAt: new Date(),
      });
      await t.db.insert(verification).values({
        id: randomUUID(),
        identifier: `reset-password:${randomUUID()}`,
        value: member.id,
        expiresAt: new Date(Date.now() + 60_000),
      });
      // Its 본인확인 record came with its Coin: `balanceCoin` pays it as the start grant (#116).
      await createWatch(t.db, { userId: member.id, marketId: market.id });
      // #151: an open of the market's detail, dated by the database (a column default).
      await t.db.execute(
        sql`INSERT INTO market_visits (user_id, market_id) VALUES (${member.id}, ${market.id})`,
      );
      await createSearch(t.db, { userId: member.id, query: '금리' });
      await createTestNotification(t.db, { userId: member.id, slug: market.slug });
      await t.db
        .insert(profileInterestCategories)
        .values({ userId: member.id, categoryId: category.id });
      await t.db.insert(nicknameHolds).values({ nickname: 'gave_up', userId: member.id });
      await t.db
        .update(profiles)
        .set({ timeZone: 'America/New_York' })
        .where(eq(profiles.userId, member.id));
      const request = await createApprovalRequest(t.db, {
        kind: 'account_restriction',
        targetType: 'user',
        targetId: member.id,
        requestedBy: admin.id,
      });
      const ended = await endedAccountRestriction(member.id, admin.id, approver.id);
      const change = await createApprovalRequest(t.db, {
        kind: 'account_restriction_lift',
        targetType: 'moderation_action',
        targetId: ended.id,
        requestedBy: admin.id,
      });
      return { member, admin, request, ended, change, requestIds: [request.id, change.id] };
    }

    /** An account restriction of `userId` that ended yesterday: it refuses no closure. */
    function endedAccountRestriction(userId: string, createdBy: string, approvedBy: string) {
      return createModerationAction(t.db, {
        userId,
        createdBy,
        approvedBy,
        type: 'account_restriction',
        reason: 'multi_account',
        createdAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1_000),
        endsAt: new Date(Date.now() - 24 * 60 * 60 * 1_000),
      });
    }

    /** A forfeiture entry of the wrong shape, written in place of the closure's own. */
    interface BadForfeiture {
      amountCoin?: bigint;
      refId?: string;
    }

    /**
     * The closure as the API's AccountClosureService writes it, in one transaction — leaving out
     * `keep`, to see the database refuse the commit, or writing `forfeiture` in place of its own
     * entry. With `hold`, the transaction stays open after its writes (holding the profile FOR
     * UPDATE) until `hold.release` resolves, telling `hold.written` once they are done. Returns the
     * closure's instant.
     */
    async function closeInDb(
      userId: string,
      requestIds: string[],
      keep?: Kept,
      options: {
        forfeiture?: BadForfeiture;
        hold?: { written: () => void; release: Promise<void> };
      } = {},
    ): Promise<Date> {
      return t.db.transaction(async (tx) => {
        const [balance] = await tx
          .select()
          .from(balances)
          .where(eq(balances.userId, userId))
          .for('update');
        const [profile] = await tx
          .select()
          .from(profiles)
          .where(eq(profiles.userId, userId))
          .for('update');
        const closedAt = new Date();
        if (keep !== 'coin' && balance!.availableCoin > 0n) {
          // Written as rows, not through `recordLedgerEntry`, so a wrong shape reaches the
          // database.
          const amountCoin = options.forfeiture?.amountCoin ?? balance!.availableCoin;
          await tx.insert(ledgerEntries).values({
            type: 'CLOSURE_FORFEIT',
            amountCoin,
            fromAccountId: balance!.accountId,
            fromBalanceAfterCoin: balance!.ledgerCoin - amountCoin,
            refType: 'account_closure',
            refId: options.forfeiture?.refId ?? userId,
            idempotencyKey: userId,
          });
          await tx
            .update(balances)
            .set({
              availableCoin: sql`${balances.availableCoin} - ${amountCoin}`,
              ledgerCoin: sql`${balances.ledgerCoin} - ${amountCoin}`,
            })
            .where(eq(balances.accountId, balance!.accountId));
        }
        if (keep !== 'hold') {
          await tx
            .update(nicknameHolds)
            .set({ userId: null })
            .where(eq(nicknameHolds.userId, userId));
        }
        await tx
          .insert(nicknameHolds)
          .values({ nickname: profile!.nickname!, userId: null, releasedAt: closedAt });
        await tx
          .update(profiles)
          .set({
            closedAt,
            nickname: null,
            bio: null,
            imageId: null,
            ...(keep === 'timeZone' ? {} : { timeZone: null }),
          })
          .where(eq(profiles.userId, userId));
        if (keep !== 'interest') {
          await tx
            .delete(profileInterestCategories)
            .where(eq(profileInterestCategories.userId, userId));
        }
        if (keep !== 'verification') {
          await tx.delete(phoneVerifications).where(eq(phoneVerifications.userId, userId));
        }
        if (keep !== 'watch') {
          const unwatched = await tx
            .delete(marketWatches)
            .where(eq(marketWatches.userId, userId))
            .returning({ marketId: marketWatches.marketId });
          if (keep !== 'unwatch') {
            for (const { marketId } of unwatched) {
              await tx.insert(marketWatchEvents).values({ userId, marketId, action: 'unwatch' });
            }
          }
        }
        if (keep !== 'search') {
          await tx.delete(marketSearches).where(eq(marketSearches.userId, userId));
        }
        if (keep !== 'notification') {
          await tx.delete(notificationInboxes).where(eq(notificationInboxes.userId, userId));
        }
        if (keep !== 'session') await tx.delete(session).where(eq(session.userId, userId));
        if (keep !== 'account') await tx.delete(account).where(eq(account.userId, userId));
        if (keep !== 'reset') await tx.delete(verification).where(eq(verification.value, userId));
        if (keep !== 'address') {
          await tx
            .update(user)
            .set({ email: closedAccountEmail(userId), name: '', image: null })
            .where(eq(user.id, userId));
        }
        if (keep !== 'request') {
          for (const id of requestIds) {
            await tx
              .update(approvalRequests)
              .set({ status: 'rejected', decisionReason: '탈퇴', decidedAt: closedAt })
              .where(eq(approvalRequests.id, id));
          }
        }
        if (options.hold) {
          options.hold.written();
          await options.hold.release;
        }
        return closedAt;
      });
    }

    /** A gate one transaction waits at until the test opens it. */
    function gate() {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    }
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    it('closes an account whose closure is whole, and the closed row never changes again', async () => {
      const { member, requestIds } = await closable();
      const closedAt = await closeInDb(member.id, requestIds);
      const [profile] = await t.db.select().from(profiles).where(eq(profiles.userId, member.id));
      expect(profile).toMatchObject({
        closedAt,
        nickname: null,
        bio: null,
        imageId: null,
        timeZone: null,
      });
      // The watch history is kept, each watch ended by its unwatch (owner decision 2026-10-23 (2차)).
      expect(
        (
          await t.db
            .select({ action: marketWatchEvents.action })
            .from(marketWatchEvents)
            .where(eq(marketWatchEvents.userId, member.id))
            .orderBy(marketWatchEvents.id)
        ).map((event) => event.action),
      ).toEqual(['watch', 'unwatch']);
      // So are its visit records, still linked to it until their period (151-5, ADR-0170).
      expect((await readVisits(t.db)).filter((row) => row.userId === member.id)).toHaveLength(1);
      // Whoever writes: no change, no reopening (#57-17).
      for (const change of [
        { timeZone: 'Asia/Seoul' },
        { closedAt: null, nickname: 'back_again' },
        { updatedAt: new Date() },
      ]) {
        await expect(
          t.db.update(profiles).set(change).where(eq(profiles.userId, member.id)),
        ).rejects.toSatisfy((e) => errorMessage(e).includes('never changes again'));
      }
      // The ledger sums to the balance, now 0, and ends with the forfeiture: a burn (#73 16항).
      const entries = await ledgerOf(t.db, member.id);
      expect(entries.map((e) => [e.type, e.amountCoin, e.balanceAfterCoin])).toEqual([
        ['START_GRANT', 5_000n, 5_000n],
        ['CLOSURE_FORFEIT', -5_000n, 0n],
      ]);
      const [forfeiture] = await t.db
        .select()
        .from(ledgerEntries)
        .where(eq(ledgerEntries.type, 'CLOSURE_FORFEIT'));
      expect(forfeiture).toMatchObject({ toAccountId: null, toBalanceAfterCoin: null });
    });

    it('refuses the commit of a closure that left anything behind (profiles_closed_completely)', async () => {
      const kept: [Kept, string][] = [
        ['session', 'a session'],
        ['account', 'a sign-in method'],
        ['reset', 'a password reset'],
        ['verification', 'its verified number'],
        ['watch', 'its watchlist'],
        ['unwatch', 'a watch with no unwatch event'],
        ['search', 'its search history'],
        // #53 (53-7): its inbox, and with it its notifications and their keys.
        ['notification', 'its notifications'],
        ['interest', 'its interest categories'],
        ['hold', 'a nickname hold of its own'],
        ['timeZone', 'its time zone'],
        ['coin', 'Coin'],
        ['address', 'its address, name or photo'],
        ['request', 'a request about it waiting'],
      ];
      for (const [keep, what] of kept) {
        const { member, requestIds } = await closable();
        await expect(closeInDb(member.id, requestIds, keep), keep).rejects.toSatisfy((e) =>
          errorMessage(e).includes(`closed keeping ${what}`),
        );
        const [profile] = await t.db.select().from(profiles).where(eq(profiles.userId, member.id));
        expect(profile?.closedAt, keep).toBeNull();
      }
      // Either kind of request left waiting: the one to restrict the member, or the one to change
      // a restriction of theirs (its target the restriction, not the member).
      for (const left of ['request', 'change'] as const) {
        const { member, request, change } = await closable();
        const closing = left === 'request' ? [change.id] : [request.id];
        await expect(closeInDb(member.id, closing), left).rejects.toSatisfy((e) =>
          errorMessage(e).includes('closed keeping a request about it waiting'),
        );
        const [profile] = await t.db.select().from(profiles).where(eq(profiles.userId, member.id));
        expect(profile?.closedAt, left).toBeNull();
      }
    });

    it('keeps a closed account without public items and never an admin; an open one keeps its nickname', async () => {
      const { user: open } = await createUser(t.db);
      await expect(
        t.db.update(profiles).set({ nickname: null }).where(eq(profiles.userId, open.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'profiles_closed_check');
      for (const set of [
        { closedAt: new Date() },
        { closedAt: new Date(), nickname: null, bio: '소개' },
        { closedAt: new Date(), nickname: null, role: 'admin' as const },
      ]) {
        await expect(
          t.db.update(profiles).set(set).where(eq(profiles.userId, open.id)),
        ).rejects.toSatisfy((e) => sqlConstraint(e) === 'profiles_closed_check');
      }
    });

    it('refuses a session or a sign-in method for a closed account, and takes them for an open one', async () => {
      const { member, requestIds } = await closable();
      await closeInDb(member.id, requestIds);
      const { user: open } = await createUser(t.db);
      for (const userId of [member.id, open.id]) {
        const sessionInsert = t.db.insert(session).values({
          id: randomUUID(),
          token: randomUUID(),
          userId,
          expiresAt: new Date(Date.now() + 60_000),
          updatedAt: new Date(),
        });
        const accountInsert = t.db.insert(account).values({
          id: randomUUID(),
          accountId: userId,
          providerId: 'credential',
          userId,
          password: 'salt:key',
          updatedAt: new Date(),
        });
        if (userId === open.id) {
          await sessionInsert;
          await accountInsert;
        } else {
          await expect(sessionInsert).rejects.toSatisfy((e) =>
            errorMessage(e).includes('signs in no more'),
          );
          await expect(accountInsert).rejects.toSatisfy((e) =>
            errorMessage(e).includes('signs in no more'),
          );
        }
      }
    });

    it('ends a closed account’s ledger with its forfeiture, the closing account’s own and once', async () => {
      const { member, requestIds } = await closable();
      await closeInDb(member.id, requestIds);
      // Nothing after the closure, to it or from it (#126 relies on it) — checked at the commit.
      const record = (input: Omit<LedgerEntryInput, 'idempotencyKey'>) =>
        t.db.transaction((tx) => recordLedgerEntry(tx, { ...input, idempotencyKey: randomUUID() }));
      await expect(
        record({
          type: 'START_GRANT',
          amountCoin: 1n,
          from: null,
          to: { kind: 'user', userId: member.id },
          refType: 'start_grant',
          refId: randomUUID(),
        }),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('takes no entry after the closure'));
      // One forfeiture per account: no other entry may refer to the closure again.
      const { user: open } = await createUser(t.db, { balanceCoin: 100n });
      await expect(
        record({
          type: 'START_GRANT',
          amountCoin: 1n,
          from: null,
          to: { kind: 'user', userId: open.id },
          refType: 'account_closure',
          refId: member.id,
        }),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'ledger_entries_account_closure_unique');
      // An open account takes no forfeiture, nor any entry that refers to a closure.
      for (const entry of [
        {
          type: 'CLOSURE_FORFEIT',
          from: { kind: 'user', userId: open.id },
          to: null,
          refType: 'payment',
        },
        {
          type: 'CLOSURE_FORFEIT',
          from: { kind: 'user', userId: open.id },
          to: null,
          refType: 'account_closure',
        },
        {
          type: 'START_GRANT',
          from: null,
          to: { kind: 'user', userId: open.id },
          refType: 'account_closure',
        },
      ] as const) {
        await expect(record({ ...entry, amountCoin: 100n, refId: open.id })).rejects.toSatisfy(
          (e) => errorMessage(e).includes('is a forfeiture only as'),
        );
      }
    });

    it('lets no nickname hold name a closed account (#57-18)', async () => {
      const { member, requestIds } = await closable();
      await closeInDb(member.id, requestIds);
      await expect(
        t.db.insert(nicknameHolds).values({ nickname: 'someone', userId: member.id }),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('no nickname hold names it'));
      const [hold] = await t.db
        .insert(nicknameHolds)
        .values({ nickname: 'unlinked', userId: null })
        .returning();
      await expect(
        t.db.update(nicknameHolds).set({ userId: member.id }).where(eq(nicknameHolds.id, hold!.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('no nickname hold names it'));
    });

    it('rejects a request without an admin only for the closure of the member it is about, as 탈퇴 (owner decision 2026-10-23)', async () => {
      const { user: open } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const aboutOpen = await createApprovalRequest(t.db, {
        kind: 'account_restriction',
        targetType: 'user',
        targetId: open.id,
        requestedBy: admin.id,
      });
      const undecided = {
        status: 'rejected' as const,
        decisionReason: '탈퇴',
        decidedAt: new Date(),
      };
      await expect(
        t.db.update(approvalRequests).set(undecided).where(eq(approvalRequests.id, aboutOpen.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('only by the closure'));
      // An approval always names its admin (the decision CHECK).
      await expect(
        t.db
          .update(approvalRequests)
          .set({ ...undecided, status: 'approved' })
          .where(eq(approvalRequests.id, aboutOpen.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'approval_requests_decision_check');

      const { member, requestIds } = await closable();
      const second = await createApprovalRequest(t.db, {
        kind: 'account_restriction',
        targetType: 'user',
        targetId: member.id,
        requestedBy: admin.id,
      });
      const closedAt = await closeInDb(member.id, requestIds).catch(() => null);
      // The second request still waited: the closure did not commit.
      expect(closedAt).toBeNull();
      const at = await closeInDb(member.id, [...requestIds, second.id]);
      // Only '탈퇴', and not before the closure.
      const [later] = await t.db
        .insert(approvalRequests)
        .values({
          kind: 'account_restriction',
          targetType: 'user',
          targetId: member.id,
          requestedBy: admin.id,
          requestReason: '요청 사유',
          requestedAt: new Date(at.getTime() - 60_000),
        })
        .returning();
      for (const set of [
        { ...undecided, decisionReason: '다른 사유', decidedAt: new Date(at.getTime() + 1) },
        { ...undecided, decidedAt: new Date(at.getTime() - 1) },
      ]) {
        await expect(
          t.db.update(approvalRequests).set(set).where(eq(approvalRequests.id, later!.id)),
        ).rejects.toSatisfy((e) => errorMessage(e).includes('only by the closure'));
      }
      const [closed] = await t.db
        .update(approvalRequests)
        .set({ ...undecided, decidedAt: new Date(at.getTime() + 1) })
        .where(eq(approvalRequests.id, later!.id))
        .returning();
      expect(closed).toMatchObject({ status: 'rejected', decidedBy: null, decisionReason: '탈퇴' });
    });

    it('rejects a request to change a restriction without an admin only once that restriction’s member closed (owner decision 2026-10-23)', async () => {
      const { user: open } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const { user: approver } = await createUser(t.db, { role: 'admin' });
      const lift = (actionId: string) =>
        createApprovalRequest(t.db, {
          kind: 'account_restriction_lift',
          targetType: 'moderation_action',
          targetId: actionId,
          requestedBy: admin.id,
        });
      const byClosure = (at: Date) => ({
        status: 'rejected' as const,
        decisionReason: '탈퇴',
        decidedAt: at,
      });
      // The restriction's member is open: no rejection without an admin.
      const aboutOpen = await lift(
        (await endedAccountRestriction(open.id, admin.id, approver.id)).id,
      );
      await expect(
        t.db
          .update(approvalRequests)
          .set(byClosure(new Date()))
          .where(eq(approvalRequests.id, aboutOpen.id)),
      ).rejects.toSatisfy((e) => errorMessage(e).includes('only by the closure'));
      // Its member closed: the closure's rejection of a change request (the restriction's member,
      // not the request's target) — here one asked after the closure, as nothing stops that.
      const { member, ended, requestIds } = await closable();
      const at = await closeInDb(member.id, requestIds);
      const later = await lift(ended.id);
      const [closed] = await t.db
        .update(approvalRequests)
        .set(byClosure(new Date(at.getTime() + 1)))
        .where(eq(approvalRequests.id, later.id))
        .returning();
      expect(closed).toMatchObject({ status: 'rejected', decidedBy: null, decisionReason: '탈퇴' });
      // Still not another member's: the open member's request stays waiting.
      const [still] = await t.db
        .select({ status: approvalRequests.status })
        .from(approvalRequests)
        .where(eq(approvalRequests.id, aboutOpen.id));
      expect(still).toEqual({ status: 'pending' });
    });

    it('takes a forfeiture only of the closing account’s whole balance, to 0 and naming itself (#57-16)', async () => {
      const { user: elsewhere } = await createUser(t.db);
      const bad: [string, BadForfeiture][] = [
        ['a balance left after it', { amountCoin: 4_500n }],
        ['another account named', { refId: elsewhere.id }],
      ];
      for (const [what, forfeiture] of bad) {
        const { member, requestIds } = await closable();
        await expect(
          closeInDb(member.id, requestIds, undefined, { forfeiture }),
          what,
        ).rejects.toSatisfy((e) => errorMessage(e).includes('is a forfeiture only as'));
        const [profile] = await t.db.select().from(profiles).where(eq(profiles.userId, member.id));
        expect(profile?.closedAt, what).toBeNull();
        expect(
          await t.db
            .select()
            .from(ledgerEntries)
            .where(eq(ledgerEntries.refType, 'account_closure')),
          what,
        ).toEqual([]);
      }
    });

    /**
     * One new row of each kind migration 0043 refuses for a closed account (#57-18) from the
     * writers that take no lock the closure holds — a watch, a search, a 본인확인 record, a code
     * send, a password-reset token — for `userId`, on a market of its own.
     */
    const lateRows = {
      market_watches_open_account: async (userId: string) =>
        createWatch(t.db, { userId, marketId: (await createMarket(t.db)).id }),
      market_searches_open_account: (userId: string) =>
        createSearch(t.db, { userId, query: '늦은 검색' }),
      phone_verifications_open_account: (userId: string) =>
        createPhoneVerification(t.db, { userId }),
      phone_verification_codes_open_account: (userId: string) =>
        t.db.insert(phoneVerificationCodes).values({
          id: randomUUID(),
          userId,
          phone: '01012345678',
          realName: '김늦음',
          codeHash: randomUUID(),
          expiresAt: new Date(Date.now() + 180_000),
        }),
      verification_open_account: (userId: string) =>
        t.db.insert(verification).values({
          id: randomUUID(),
          identifier: `reset-password:${randomUUID()}`,
          value: userId,
          expiresAt: new Date(Date.now() + 60_000),
        }),
      // #151 (migration 0082): a market-detail visit, as `recordMarketVisit` inserts it.
      market_visits_open_account: async (userId: string) =>
        t.db.execute(
          sql`INSERT INTO market_visits (user_id, market_id)
              VALUES (${userId}, ${(await createMarket(t.db)).id})`,
        ),
    };
    const lateTriggers = Object.keys(lateRows) as (keyof typeof lateRows)[];

    it('refuses a closed account a new watch, search, 본인확인 record, code send or password reset, and takes them for an open one', async () => {
      const { member, requestIds } = await closable();
      await closeInDb(member.id, requestIds);
      const { user: open } = await createUser(t.db);
      for (const trigger of lateTriggers) {
        await expect(lateRows[trigger](member.id), trigger).rejects.toSatisfy(
          (e) => sqlState(e) === '23000' && sqlConstraint(e) === trigger,
        );
        await lateRows[trigger](open.id);
      }
      // better-auth's other rows name no account and are not looked at.
      await t.db.insert(verification).values({
        id: randomUUID(),
        identifier: `email-verification:${randomUUID()}`,
        value: member.id,
        expiresAt: new Date(Date.now() + 60_000),
      });
    });

    it('orders those rows with a closure in flight: refused after it, deleted by it before (no row kept, no closure refused)', async () => {
      // Written after the closure took the profile: waits for its commit, then is refused.
      for (const trigger of lateTriggers) {
        const { member, requestIds } = await closable();
        const written = gate();
        const release = gate();
        const closing = closeInDb(member.id, requestIds, undefined, {
          hold: { written: written.open, release: release.opened },
        });
        await written.opened;
        let doneAt: number | undefined;
        const late = lateRows[trigger](member.id).finally(() => (doneAt = Date.now()));
        await pause(150);
        const waited = doneAt === undefined;
        release.open();
        const [closed, refused] = await Promise.allSettled([closing, late]);
        expect(closed.status, trigger).toBe('fulfilled');
        expect(
          refused.status === 'rejected' && sqlConstraint(refused.reason) === trigger,
          trigger,
        ).toBe(true);
        expect(waited, trigger).toBe(true);
      }
      // Written first, still open: the closure waits for it, then deletes the row and commits.
      for (const trigger of [
        'market_watches_open_account',
        'market_searches_open_account',
      ] as const) {
        const { member, requestIds } = await closable();
        const inserted = gate();
        const end = gate();
        const early = t.db.transaction(async (tx) => {
          if (trigger === 'market_watches_open_account') {
            await tx
              .insert(marketWatches)
              .values({ userId: member.id, marketId: (await createMarket(t.db)).id });
          } else {
            await tx.insert(marketSearches).values({ userId: member.id, query: '먼저 한 검색' });
          }
          inserted.open();
          await end.opened;
        });
        await inserted.opened;
        let closedAt: number | undefined;
        const closing = closeInDb(member.id, requestIds).finally(() => (closedAt = Date.now()));
        await pause(150);
        const held = closedAt === undefined;
        end.open();
        await early;
        await closing;
        expect(held, trigger).toBe(true);
        const table = trigger === 'market_watches_open_account' ? marketWatches : marketSearches;
        expect(await t.db.select().from(table).where(eq(table.userId, member.id)), trigger).toEqual(
          [],
        );
      }
    });
  });

  describe('the retention (migration 0044, #184)', () => {
    const EMPTY_DOCUMENT = { type: 'doc' as const, content: [] };

    /** `retention_delete_approval_requests(ids)` as buddha_app calls it: how many it deleted. */
    async function deleteRequests(ids: string[]): Promise<number> {
      const { rows } = await t.db.execute<{ deleted: number }>(
        sql`SELECT retention_delete_approval_requests(ARRAY[${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )}]::uuid[]) AS deleted`,
      );
      return rows[0]!.deleted;
    }

    /**
     * A change of `action` (#139) asked by `admin` and rejected by `approver`, written as
     * AccountRestrictionService writes one: the restriction's member and id in the payload.
     */
    function rejectedChange(
      kind: string,
      action: { id: string; userId: string },
      admin: { id: string },
      approver: { id: string },
    ) {
      return createApprovalRequest(t.db, {
        kind,
        targetType: 'moderation_action',
        targetId: action.id,
        payload: { userId: action.userId, actionId: action.id },
        requestedBy: admin.id,
        decision: { status: 'rejected', by: approver.id },
      });
    }

    it('empties a deleted post in place, not one neither deleted nor hidden, and keeps it empty', async () => {
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db);
      const deletedAt = new Date(Date.now() - 60_000);
      const post = await createPost(t.db, {
        marketId: market.id,
        authorId: author.id,
        title: '지운 글',
        deletedAt,
      });
      const live = await createPost(t.db, { marketId: market.id, authorId: author.id });
      const purge = { title: null, body: EMPTY_DOCUMENT, bodyText: '', imageIds: [] };
      // Not before the deletion, not a post never deleted nor hidden, not with content left.
      await expect(
        t.db
          .update(posts)
          .set({ ...purge, purgedAt: new Date(deletedAt.getTime() - 1) })
          .where(eq(posts.id, post.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'posts_purged_check');
      await expect(
        t.db
          .update(posts)
          .set({ ...purge, purgedAt: new Date() })
          .where(eq(posts.id, live.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'posts_purged_check');
      await expect(
        t.db
          .update(posts)
          .set({ ...purge, title: '남은 제목', purgedAt: new Date() })
          .where(eq(posts.id, post.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'posts_purged_check');
      const purgedAt = new Date();
      await t.db
        .update(posts)
        .set({ ...purge, purgedAt })
        .where(eq(posts.id, post.id));
      // Emptied for good: the time stays and the content with it (the CHECK); the rest of the row
      // is the API's as before (an operator may still hide it).
      await expect(
        t.db.update(posts).set({ purgedAt: null }).where(eq(posts.id, post.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      await expect(
        t.db.update(posts).set({ bodyText: '되살린 글' }).where(eq(posts.id, post.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'posts_purged_check');
      await t.db.update(posts).set({ hiddenAt: new Date() }).where(eq(posts.id, post.id));
      const [row] = await t.db.select().from(posts).where(eq(posts.id, post.id));
      expect(row).toMatchObject({ title: null, body: EMPTY_DOCUMENT, purgedAt, deletedAt });
    });

    it('empties a hidden post or comment in place too, not before its hiding, and keeps one not deleted hidden (owner decision 2026-10-24 3)', async () => {
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db);
      const hiddenAt = new Date(Date.now() - 60_000);
      const post = await createPost(t.db, {
        marketId: market.id,
        authorId: author.id,
        title: '숨긴 글',
        hiddenAt,
      });
      const purge = { title: null, body: EMPTY_DOCUMENT, bodyText: '', imageIds: [] };
      await expect(
        t.db
          .update(posts)
          .set({ ...purge, purgedAt: new Date(hiddenAt.getTime() - 1) })
          .where(eq(posts.id, post.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'posts_purged_check');
      const purgedAt = new Date();
      await t.db
        .update(posts)
        .set({ ...purge, purgedAt })
        .where(eq(posts.id, post.id));
      // Hidden for good: nothing shows an emptied post the author did not delete.
      await expect(
        t.db.update(posts).set({ hiddenAt: null }).where(eq(posts.id, post.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'posts_purged_check');
      // A deleted one emptied may still be shown again by its hiding's cancellation (it shows as
      // deleted): the deletion covers it.
      const deleted = await createPost(t.db, {
        marketId: market.id,
        authorId: author.id,
        hiddenAt,
        deletedAt: hiddenAt,
      });
      await t.db
        .update(posts)
        .set({ ...purge, purgedAt })
        .where(eq(posts.id, deleted.id));
      await t.db.update(posts).set({ hiddenAt: null }).where(eq(posts.id, deleted.id));

      const comment = await createComment(t.db, {
        postId: (await createPost(t.db, { marketId: market.id, authorId: author.id })).id,
        authorId: author.id,
        hiddenAt,
      });
      await expect(
        t.db
          .update(postComments)
          .set({ body: '', purgedAt: new Date(hiddenAt.getTime() - 1) })
          .where(eq(postComments.id, comment.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'post_comments_purged_check');
      await t.db
        .update(postComments)
        .set({ body: '', purgedAt })
        .where(eq(postComments.id, comment.id));
      await expect(
        t.db.update(postComments).set({ hiddenAt: null }).where(eq(postComments.id, comment.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'post_comments_purged_check');
      const [row] = await t.db.select().from(posts).where(eq(posts.id, post.id));
      expect(row).toMatchObject({ title: null, purgedAt, hiddenAt, deletedAt: null });
    });

    it('lets a comment have no text only once it is emptied (a deleted one here; a hidden one above), and keeps it so', async () => {
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db);
      const post = await createPost(t.db, { marketId: market.id, authorId: author.id });
      const deleted = await createComment(t.db, {
        postId: post.id,
        authorId: author.id,
        deletedAt: new Date(Date.now() - 60_000),
      });
      const live = await createComment(t.db, { postId: post.id, authorId: author.id });
      await expect(
        t.db.update(postComments).set({ body: '' }).where(eq(postComments.id, deleted.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'post_comments_body_check');
      await expect(
        t.db
          .update(postComments)
          .set({ body: '', purgedAt: new Date() })
          .where(eq(postComments.id, live.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'post_comments_purged_check');
      await expect(
        t.db
          .update(postComments)
          .set({ purgedAt: new Date() })
          .where(eq(postComments.id, deleted.id)),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'post_comments_purged_check');
      await t.db
        .update(postComments)
        .set({ body: '', purgedAt: new Date() })
        .where(eq(postComments.id, deleted.id));
      await expect(
        t.db
          .update(postComments)
          .set({ purgedAt: new Date(Date.now() + 60_000) })
          .where(eq(postComments.id, deleted.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
    });

    it('keeps an emptied row so with a trigger that leaves a comment’s update the lock it was: no BEFORE row trigger, which would count the generated key `is_reply` as updated and lock the row FOR UPDATE against another write’s foreign key check (ADR-0083 7-13, ADR-0087 7-27)', async () => {
      // Only AFTER UPDATE OF purged_at on the two tables: a BEFORE row trigger on UPDATE makes
      // PostgreSQL recompute every stored generated column and count it as updated.
      const { rows: triggers } = await t.db.execute<{
        table: string;
        name: string;
        def: string;
      }>(sql`
        SELECT c.relname AS "table", tg.tgname AS name, pg_get_triggerdef(tg.oid) AS def
        FROM pg_trigger tg JOIN pg_class c ON c.oid = tg.tgrelid
        WHERE c.relname IN ('posts', 'post_comments') AND NOT tg.tgisinternal
          AND tg.tgname LIKE '%keep_purged'
        ORDER BY 1`);
      expect(triggers.map(({ table, name }) => [table, name])).toEqual([
        ['post_comments', 'post_comments_keep_purged'],
        ['posts', 'posts_keep_purged'],
      ]);
      for (const { def } of triggers) expect(def).toContain('AFTER UPDATE OF purged_at ON');
      const { rows: before } = await t.db.execute<{ name: string }>(sql`
        SELECT tg.tgname AS name FROM pg_trigger tg
        WHERE tg.tgrelid = 'post_comments'::regclass AND NOT tg.tgisinternal
          AND (tg.tgtype & 1) = 1 AND (tg.tgtype & 2) = 2 AND (tg.tgtype & 16) = 16`);
      expect(before).toEqual([]);

      // A write in flight names the comment and its post (a link flag's foreign key checks, FOR KEY
      // SHARE): an edit, a hiding and an emptying of either wait for nothing.
      const { user: author } = await createUser(t.db);
      const market = await createMarket(t.db);
      const post = await createPost(t.db, {
        marketId: market.id,
        authorId: author.id,
        deletedAt: new Date(Date.now() - 60_000),
      });
      const comment = await createComment(t.db, {
        postId: (await createPost(t.db, { marketId: market.id, authorId: author.id })).id,
        authorId: author.id,
        deletedAt: new Date(Date.now() - 60_000),
      });
      const holder = await t.db.$client.connect();
      const writer = await t.db.$client.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(
          `INSERT INTO link_flags (url, reason, post_id) VALUES ('https://example.com/held', 'many_accounts', $1)`,
          [post.id],
        );
        await holder.query(
          `INSERT INTO link_flags (url, reason, comment_id) VALUES ('https://example.com/held', 'many_accounts', $1)`,
          [comment.id],
        );
        await writer.query(`SET lock_timeout = '2s'`);
        await writer.query(`UPDATE post_comments SET edited_at = now() WHERE id = $1`, [
          comment.id,
        ]);
        await writer.query(`UPDATE post_comments SET hidden_at = now() WHERE id = $1`, [
          comment.id,
        ]);
        await writer.query(`UPDATE post_comments SET body = '', purged_at = now() WHERE id = $1`, [
          comment.id,
        ]);
        await writer.query(
          `UPDATE posts SET title = NULL, body = '{"type":"doc","content":[]}', body_text = '', image_ids = '{}', purged_at = now() WHERE id = $1`,
          [post.id],
        );
        await holder.query('COMMIT');
      } finally {
        await holder.query('ROLLBACK').catch(() => undefined);
        await writer.query('RESET lock_timeout').catch(() => undefined);
        holder.release();
        writer.release();
      }
      expect(await t.db.select().from(linkFlags)).toHaveLength(2);
    });

    it('keeps the purge records append-only and to the kinds, counts, periods and outcomes there are', async () => {
      const ranAt = new Date();
      const [row] = await t.db
        .insert(retentionPurges)
        .values({ kind: 'consent_records', count: 0, periodDays: 30, ranAt })
        .returning();
      await expect(
        t.db.update(retentionPurges).set({ count: 1 }).where(eq(retentionPurges.id, row!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db.delete(retentionPurges).where(eq(retentionPurges.id, row!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      // `done` unless written otherwise; a failure (owner decision 2026-10-24 14) deleted nothing.
      expect(row!.outcome).toBe('done');
      const [failure] = await t.db
        .insert(retentionPurges)
        .values({ kind: 'reports', count: 0, periodDays: 30, ranAt, outcome: 'failed' })
        .returning();
      expect(failure!.outcome).toBe('failed');
      // Migration 0082 (#151): the visit records' kind, last.
      const [visits] = await t.db
        .insert(retentionPurges)
        .values({ kind: 'market_visits', count: 2, periodDays: 90, ranAt })
        .returning();
      expect(visits).toMatchObject({ kind: 'market_visits', outcome: 'done' });
      // Migration 0084 (#339, ADR-0181): the expired sessions' kind, last, and the index its
      // batches select by.
      const [sessions] = await t.db
        .insert(retentionPurges)
        .values({ kind: 'expired_sessions', count: 3, periodDays: 30, ranAt })
        .returning();
      expect(sessions).toMatchObject({ kind: 'expired_sessions', outcome: 'done' });
      const { rows: sessionIndexes } = await t.db.execute<{ definition: string }>(sql`
        SELECT indexdef AS definition FROM pg_indexes
        WHERE tablename = 'session' AND indexname = 'session_expires_at_idx'`);
      expect(sessionIndexes.map((row) => row.definition)).toEqual([
        'CREATE INDEX session_expires_at_idx ON public.session USING btree (expires_at)',
      ]);
      for (const [values, constraint] of [
        [{ kind: 'ledger_entries', count: 1, periodDays: 1 }, 'retention_purges_kind_check'],
        [{ kind: 'reports', count: -1, periodDays: 1 }, 'retention_purges_count_check'],
        [{ kind: 'reports', count: 1, periodDays: 0 }, 'retention_purges_period_days_check'],
        [
          { kind: 'reports', count: 1, periodDays: 1, outcome: 'failed' },
          'retention_purges_outcome_check',
        ],
        [
          { kind: 'reports', count: 0, periodDays: 1, outcome: 'skipped' },
          'retention_purges_outcome_check',
        ],
      ] as const) {
        await expect(
          t.db.insert(retentionPurges).values({ ...values, ranAt }),
          constraint,
        ).rejects.toSatisfy((e) => sqlConstraint(e) === constraint);
      }
    });

    it('deletes through retention_delete_approval_requests only the finished account restriction requests about a closed member that nothing names', async () => {
      const { user: member } = await createUser(t.db);
      const { user: live } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const { user: approver } = await createUser(t.db, { role: 'admin' });
      const rejected = (targetId: string, kind = 'account_restriction') =>
        createApprovalRequest(t.db, {
          kind,
          targetType: 'user',
          targetId,
          requestedBy: admin.id,
          decision: { status: 'rejected', by: approver.id },
        });
      const ofMember = await rejected(member.id);
      const ofLive = await rejected(live.id);
      const otherKind = await rejected(member.id, 'admin_grant');
      const pending = await createApprovalRequest(t.db, {
        kind: 'account_restriction',
        targetType: 'user',
        targetId: member.id,
        requestedBy: admin.id,
      });
      // A restriction on the member names its approval.
      const action = await createModerationAction(t.db, {
        userId: member.id,
        createdBy: admin.id,
        type: 'account_restriction',
        approvedBy: approver.id,
        endsAt: new Date(Date.now() - 1_000),
        createdAt: new Date(Date.now() - 2_000),
      });
      // A live member's restriction, standing.
      const liveAction = await createModerationAction(t.db, {
        userId: live.id,
        createdBy: admin.id,
        type: 'account_restriction',
        approvedBy: approver.id,
        endsAt: new Date(Date.now() + 86_400_000),
      });
      // Changes asked about each restriction and rejected, nothing naming them: the closed
      // member's goes, the live member's stays though its restriction still stands.
      const liftOfMember = await rejectedChange(
        'account_restriction_lift',
        action,
        admin,
        approver,
      );
      const shortenOfLive = await rejectedChange(
        'account_restriction_shorten',
        liveAction,
        admin,
        approver,
      );
      // The closure rejects the pending request ('탈퇴').
      await closeAccount(t.db, member.id);
      const ids = [
        ofMember.id,
        ofLive.id,
        otherKind.id,
        pending.id,
        action.approvalId!,
        liftOfMember.id,
        shortenOfLive.id,
      ];
      // The member's three finished requests no action names: the rejected one, the closure's and
      // the rejected lift.
      expect(await deleteRequests(ids)).toBe(3);
      const left = (await t.db.select({ id: approvalRequests.id }).from(approvalRequests)).map(
        (row) => row.id,
      );
      expect(left.sort()).toEqual(
        [
          ofLive.id,
          otherKind.id,
          action.approvalId!,
          liveAction.approvalId!,
          shortenOfLive.id,
        ].sort(),
      );
      // buddha_app still deletes no request itself.
      await expect(
        t.db.delete(approvalRequests).where(eq(approvalRequests.id, ofLive.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
    });

    it('reads the member of a change request from its frozen payload, not from the restriction it names: a live member’s stay once that restriction is deleted', async () => {
      const { user: member } = await createUser(t.db);
      const { user: live } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const { user: approver } = await createUser(t.db, { role: 'admin' });
      // A cancelled restriction each, with its apply and cancel approvals and a rejected lift.
      const restriction = (userId: string) =>
        createModerationAction(t.db, {
          userId,
          createdBy: admin.id,
          type: 'account_restriction',
          approvedBy: approver.id,
          endsAt: new Date(Date.now() + 86_400_000),
          createdAt: new Date(Date.now() - 2_000),
          cancelled: { at: new Date(), by: admin.id, reason: '취소', approvedBy: approver.id },
        });
      const closedAction = await restriction(member.id);
      const liveAction = await restriction(live.id);
      const closedLift = await rejectedChange(
        'account_restriction_lift',
        closedAction,
        admin,
        approver,
      );
      const liveLift = await rejectedChange(
        'account_restriction_lift',
        liveAction,
        admin,
        approver,
      );
      // A change that names no member: never deleted.
      const anonymous = await createApprovalRequest(t.db, {
        kind: 'account_restriction_shorten',
        targetType: 'moderation_action',
        targetId: closedAction.id,
        requestedBy: admin.id,
        decision: { status: 'rejected', by: approver.id },
      });
      await closeAccount(t.db, member.id);
      // The closed member's restriction goes as the worker deletes it; the live member's is deleted
      // straight by a buddha_app connection (it holds DELETE of the table), which #184 never does.
      for (const id of [closedAction.id, liveAction.id]) {
        await t.db.delete(restrictionEndChanges).where(eq(restrictionEndChanges.actionId, id));
        await t.db.delete(moderationActions).where(eq(moderationActions.id, id));
      }
      const livesRequests = [liveAction.approvalId!, liveAction.cancelApprovalId!, liveLift.id];
      const closedRequests = [
        closedAction.approvalId!,
        closedAction.cancelApprovalId!,
        closedLift.id,
      ];
      expect(await deleteRequests([...livesRequests, ...closedRequests, anonymous.id])).toBe(3);
      const left = (await t.db.select({ id: approvalRequests.id }).from(approvalRequests)).map(
        (row) => row.id,
      );
      expect(left.sort()).toEqual([...livesRequests, anonymous.id].sort());
      // The live member's alone, after its restriction is gone: still nothing.
      expect(await deleteRequests(livesRequests)).toBe(0);
    });
  });

  describe('the direct AMM is gone (migration 0017, #125)', () => {
    it('has dropped its market columns, the slippage guards and market_mechanism', async () => {
      const { rows } = await t.db.execute<{ table: string; column: string }>(sql`
        SELECT table_name AS "table", column_name AS "column" FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (table_name, column_name) IN (('markets', 'liquidity_b'), ('markets', 'q_yes'),
            ('markets', 'q_no'), ('markets', 'initial_prob_bp'), ('markets', 'reserve_p'),
            ('markets', 'mechanism'), ('orders', 'max_cost_p'), ('orders', 'min_proceeds_p'),
            ('orders', 'type'), ('fills', 'price_avg_bp'), ('fills', 'counterparty_type'),
            ('fills', 'order_id'), ('fills', 'counterparty_order_id'))`);
      expect(rows).toEqual([]);
      // The market order type and the counterparty type went with #119's reshape (0062).
      const types = await t.db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM pg_type
            WHERE typname IN ('market_mechanism', 'order_type', 'counterparty_type')`,
      );
      expect(types.rows[0]?.n).toBe(0);
    });

    it('labels the recreated enums exactly like their shared tuples', async () => {
      async function labels(type: string): Promise<string[]> {
        const { rows } = await t.db.execute<{ label: string }>(sql`
          SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type ty ON ty.oid = e.enumtypid
          WHERE ty.typname = ${type} ORDER BY e.enumsortorder`);
        return rows.map((r) => r.label);
      }
      expect(await labels('ledger_entry_type')).toEqual([...LEDGER_ENTRY_TYPES]);
      expect(await labels('price_tick_trigger')).toEqual([...PRICE_TICK_TRIGGERS]);
      // #119 (migration 0062): the six states rebuilt in order, the reasons and the fill kinds.
      expect(await labels('order_status')).toEqual([...ORDER_STATUSES]);
      expect(await labels('order_reject_reason')).toEqual([...ORDER_REJECT_REASONS]);
      expect(await labels('order_cancel_reason')).toEqual([...ORDER_CANCEL_REASONS]);
      expect(await labels('fill_kind')).toEqual([...FILL_KINDS]);
    });

    it('requires a fill to name the two orders it matched (#119: orders-schema.test.ts)', async () => {
      const market = await createMarket(t.db);
      const fill = await createFill(t.db, { marketId: market.id, amountCoin: 52n });
      expect(fill).toMatchObject({ qty: 1, priceCoin: 52, yesPriceCoin: 52, amountCoin: 52n });
      const { incomingOrderId: _incoming, ...noOrder } = fill;
      await expect(
        t.db.insert(fills).values({ ...noOrder, id: undefined, incomingOrderId: randomUUID() }),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'fills_check');
    });
  });

  describe('Coin names (migration 0018, #192)', () => {
    /** Columns (`table.column`), constraints and indexes of schema `public`. */
    async function names(): Promise<string[]> {
      const { rows } = await t.db.execute<{ name: string }>(sql`
        SELECT table_name || '.' || column_name AS name FROM information_schema.columns
          WHERE table_schema = 'public'
        UNION ALL SELECT conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace
        UNION ALL SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`);
      return rows.map((r) => r.name);
    }

    it('leaves no column, constraint or index named after P', async () => {
      // `p_yes_bp` is a probability in basis points, not an amount, and keeps its name.
      const pNamed = (await names()).filter((name) =>
        /(^|[._])p(_|$)/.test(name.replaceAll('p_yes_bp', '')),
      );
      expect(pNamed).toEqual([]);
    });

    it('renamed every amount column with its CHECK constraints and index', async () => {
      const coinNamed = (await names()).filter((name) => /_coin(_|$)/.test(name)).sort();
      expect(coinNamed).toEqual(
        [
          'treasury_issuances.amount_coin',
          'market_maker_allocations.amount_coin',
          'market_maker_recalls.amount_coin',
          'market_maker_reservations.reserved_worst_loss_coin',
          'beta_risk_daily.max_held_loss_coin',
          'beta_risk_daily.max_reserved_loss_coin',
          'market_maker_loss_budget_events.budget_coin',
          'market_maker_loss_budget_events.realized_coin',
          'market_maker_loss_budget_events.reserved_coin',
          'market_maker_controls.additional_coin',
          'market_maker_controls_coin_check',
          'market_maker_open_attempts.required_coin',
          'market_maker_open_attempts.available_coin',
          'market_maker_open_attempts_coin_check',
          'market_liquidity_versions.budget_coin',
          'market_liquidity_versions.max_loss_coin',
          'market_liquidity_versions_coin_check',
          'liquidity_preset_versions.budget_coin',
          'liquidity_preset_versions.max_loss_coin',
          'liquidity_preset_coin_check',
          'balances.available_coin',
          'balances.locked_coin',
          'balances_available_coin_check',
          'balances_locked_coin_check',
          // #116 (migration 0060): the account's total as its ledger says.
          'balances.ledger_coin',
          'balances_ledger_coin_check',
          'charge_packages.amount_coin',
          'charge_packages_amount_coin_check',
          'coupon_redemptions.amount_coin',
          'coupons.amount_coin',
          'coupons_amount_coin_check',
          'fills.amount_coin',
          'fills.fee_coin',
          'fills_amount_coin_check',
          'fills_fee_coin_check',
          // #119 (migration 0062): a fill's price in the incoming contract and its YES price.
          'fills.price_coin',
          'fills.yes_price_coin',
          'fills_price_coin_check',
          'fills_yes_price_coin_check',
          // #124 (migration 0076): what a member's sale realised on a trade fill.
          'fill_realizations.proceeds_coin',
          'fill_realizations.cost_released_coin',
          'fill_realizations.realized_pnl_coin',
          'fill_realizations_proceeds_coin_check',
          'fill_realizations_cost_released_coin_check',
          'fill_realizations_realized_pnl_coin_check',
          // #116 (migration 0060): one positive amount per event, and each side's total after it.
          'ledger_entries.amount_coin',
          'ledger_entries.from_balance_after_coin',
          'ledger_entries.to_balance_after_coin',
          'ledger_entries_amount_coin_check',
          'markets.volume_coin',
          // `markets_status_volume_coin_id_idx` went with the volume order (migration 0024,
          // ADR-0065); #132 brings both back.
          'markets_volume_coin_check',
          // #119 (migration 0062): a budget order's budget, what it filled and what it gave back.
          'orders.budget_coin',
          'orders.filled_amount_coin',
          'orders.unspent_coin',
          'orders_budget_coin_check',
          'payments.amount_coin',
          'payments_amount_coin_check',
          'positions.cost_basis_coin',
          'positions.realized_pnl_coin',
          'positions_cost_basis_coin_check',
          'position_settlements.cost_basis_coin',
          'reconciliation_corrections.amount_coin',
          'reconciliation_corrections.balance_delta_coin',
          'reconciliation_corrections.balance_before_coin',
          'reconciliation_corrections.balance_after_coin',
          'reconciliation_corrections.ledger_before_coin',
          'reconciliation_corrections.ledger_after_coin',
          'reconciliation_corrections.locked_coin',
          'position_settlements.payout_coin',
          'position_settlements.payout_per_contract_coin',
          'position_settlements.realized_pnl_before_coin',
          'position_settlements.settlement_pnl_coin',
          // The start grant (migration 0031, #70): coined that way from the start.
          'start_grants.amount_coin',
          'start_grants_amount_coin_check',
          // The re-grant (migration 0077, #74): what it gave and the available Coin it found.
          'regrants.amount_coin',
          'regrants.available_before_coin',
          'regrants_amount_coin_check',
          'regrants_available_before_coin_check',
          // The 판정 오류 보상 (migration 0081, #144): what the correction owes the account.
          'judgement_compensations.amount_coin',
        ].sort(),
      );
    });
  });

  describe('judgement and settlement steps (migration 0016, ADR-0046)', () => {
    it('labels market_status like MARKET_STATUSES, the eleven statuses of #174, in order', async () => {
      const { rows } = await t.db.execute<{ label: string }>(sql`
        SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type ty ON ty.oid = e.enumtypid
        WHERE ty.typname = 'market_status' ORDER BY e.enumsortorder`);
      expect(rows.map((r) => r.label)).toEqual([...MARKET_STATUSES]);
    });

    it('stores the result type apart from the contract side, and no voiding time (#174)', async () => {
      const labels = async (type: string) => {
        const { rows } = await t.db.execute<{ label: string }>(sql`
          SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type ty ON ty.oid = e.enumtypid
          WHERE ty.typname = ${type} ORDER BY e.enumsortorder`);
        return rows.map((r) => r.label);
      };
      expect(await labels('market_result')).toEqual([...MARKET_RESULTS]);
      expect(await labels('outcome')).toEqual([...OUTCOMES]);
      const { rows } = await t.db.execute<{ column: string; type: string }>(sql`
        SELECT column_name AS "column", udt_name AS "type" FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'markets'
          AND column_name IN ('resolved_result', 'voided_at')`);
      expect(rows).toEqual([{ column: 'resolved_result', type: 'market_result' }]);
      // A contract side is never VOID; a market's result can be.
      const market = await createMarket(t.db, { status: 'provisional', resolvedResult: 'VOID' });
      expect(market.resolvedResult).toBe('VOID');
      await expect(t.db.execute(sql`SELECT 'VOID'::outcome`)).rejects.toSatisfy(
        (e) => sqlState(e) === '22P02',
      );
    });

    it('ties the status change of a market event together (a from needs a different to)', async () => {
      const market = await createMarket(t.db);
      const insert = (fromStatus: 'open' | null, toStatus: 'open' | 'closed' | null) =>
        t.db
          .insert(marketEvents)
          .values({ marketId: market.id, type: 'closed', fromStatus, toStatus });
      await insert('open', 'closed');
      await insert(null, 'open');
      await insert(null, null);
      for (const [from, to] of [
        ['open', null],
        ['open', 'open'],
      ] as const) {
        await expect(insert(from, to)).rejects.toSatisfy((e) => sqlState(e) === '23514');
      }
    });

    it('has dropped disputes, its type and markets.dispute_until (O-8)', async () => {
      const { rows } = await t.db.execute<{
        disputes: string | null;
        disputeStatus: number;
        disputeUntil: number;
      }>(sql`
        SELECT to_regclass('public.disputes')::text AS "disputes",
          (SELECT count(*)::int FROM pg_type WHERE typname = 'dispute_status') AS "disputeStatus",
          (SELECT count(*)::int FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'markets'
              AND column_name = 'dispute_until') AS "disputeUntil"`);
      expect(rows[0]).toEqual({ disputes: null, disputeStatus: 0, disputeUntil: 0 });
    });

    it('createMarket writes the steps a confirmed, settling or settled market has, and no others', async () => {
      const settledAt = new Date('2026-10-01T03:00:00.000Z');
      const resolved = await createMarket(t.db, { status: 'resolved', resolvedResult: 'YES' });
      const settling = await createMarket(t.db, { status: 'settling', resolvedResult: 'NO' });
      const provisional = await createMarket(t.db, {
        status: 'provisional',
        resolvedResult: 'YES',
      });
      const settled = await createMarket(t.db, {
        status: 'settled',
        resolvedResult: 'NO',
        settledAt,
      });
      const bare = await createMarket(t.db, { status: 'resolved', settlementSteps: false });
      const open = await createMarket(t.db);
      const rows = await t.db.select().from(marketSettlementSteps);
      const of = (marketId: string) => rows.filter((r) => r.marketId === marketId);
      expect(of(resolved.id)).toEqual([
        expect.objectContaining({
          step: 'coin',
          status: 'pending',
          attempts: 0,
          completedAt: null,
          lastError: null,
        }),
      ]);
      expect(of(settled.id)).toEqual([
        expect.objectContaining({
          step: 'coin',
          status: 'done',
          attempts: 1,
          completedAt: settledAt,
        }),
      ]);
      expect(of(settling.id)).toEqual([
        expect.objectContaining({ step: 'coin', status: 'pending', attempts: 0 }),
      ]);
      expect(of(bare.id)).toEqual([]);
      expect(of(open.id)).toEqual([]);
      expect(of(provisional.id)).toEqual([]);
    });

    it('keeps one row per (market, step) and ties done to completed_at', async () => {
      const market = await createMarket(t.db, { status: 'resolved', settlementSteps: false });
      await createSettlementStep(t.db, { marketId: market.id });
      await expect(createSettlementStep(t.db, { marketId: market.id })).rejects.toSatisfy(
        (e) => sqlState(e) === '23505',
      );
      const other = await createMarket(t.db, { status: 'resolved', settlementSteps: false });
      // done without a completion instant, or a completion instant on a step not done: 23514.
      await expect(
        createSettlementStep(t.db, { marketId: other.id, status: 'done' }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23514');
      await expect(
        createSettlementStep(t.db, {
          marketId: other.id,
          status: 'failed',
          completedAt: new Date(),
        }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23514');
      await expect(
        createSettlementStep(t.db, { marketId: other.id, attempts: -1 }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23514');
      // The worker updates the row in place: not append-only.
      await t.db
        .update(marketSettlementSteps)
        .set({ status: 'failed', attempts: 1, lastError: 'boom' })
        .where(eq(marketSettlementSteps.marketId, market.id));
      const [row] = await t.db
        .select()
        .from(marketSettlementSteps)
        .where(eq(marketSettlementSteps.marketId, market.id));
      expect(row).toMatchObject({ status: 'failed', attempts: 1, lastError: 'boom' });
    });
  });

  it('rejects out-of-range prices via CHECK but takes no price at all', async () => {
    const market = await createMarket(t.db);
    for (const lastPrice of [0, 100]) {
      await expect(
        t.db.update(markets).set({ lastPrice }).where(eq(markets.id, market.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23514');
    }
    const [priced] = await t.db
      .update(markets)
      .set({ lastPrice: 52, lastFillAt: new Date() })
      .where(eq(markets.id, market.id))
      .returning();
    expect(priced!.lastPrice).toBe(52);
    const [cleared] = await t.db
      .update(markets)
      .set({ lastPrice: null, lastFillAt: null })
      .where(eq(markets.id, market.id))
      .returning();
    expect(cleared!.lastPrice).toBeNull();
  });

  it('keeps the 시장가격 and its 갱신시각 together (markets_last_fill_at_check, #121)', async () => {
    const market = await createMarket(t.db);
    // One without the other is refused, either way round.
    for (const set of [{ lastPrice: 52 }, { lastFillAt: new Date() }]) {
      await expect(
        t.db.update(markets).set(set).where(eq(markets.id, market.id)),
        JSON.stringify(set),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'markets_last_fill_at_check',
      );
    }
    const at = new Date('2026-11-07T01:02:03.456Z');
    const [both] = await t.db
      .update(markets)
      .set({ lastPrice: 52, lastFillAt: at })
      .where(eq(markets.id, market.id))
      .returning();
    expect(both).toMatchObject({ lastPrice: 52, lastFillAt: at });
    await expect(
      t.db.update(markets).set({ lastFillAt: null }).where(eq(markets.id, market.id)),
    ).rejects.toSatisfy((e) => sqlState(e) === '23514');
  });

  it('createMarket accepts a last price and statistics overrides', async () => {
    const market = await createMarket(t.db, {
      lastPrice: 37,
      volumeCoin: 12_345n,
      tradeCount: 7,
      traderCount: 3,
    });
    expect(market.lastPrice).toBe(37);
    // The pair CHECK: the time of the last fill comes with its price (the clock by default).
    expect(market.lastFillAt).toBeInstanceOf(Date);
    expect(market.volumeCoin).toBe(12_345n);
    expect(market.tradeCount).toBe(7);
    expect(market.traderCount).toBe(3);
    const at = new Date('2026-11-01T00:00:00.000Z');
    expect((await createMarket(t.db, { lastPrice: 60, lastFillAt: at })).lastFillAt).toEqual(at);
    for (const lastPrice of [0, 100, 52.5]) {
      await expect(createMarket(t.db, { lastPrice }), String(lastPrice)).rejects.toThrow(
        RangeError,
      );
    }
  });

  it('createPosition inserts a holdings row and nothing else', async () => {
    const { user: u } = await createUser(t.db);
    const market = await createMarket(t.db);
    const row = await createPosition(t.db, {
      userId: u.id,
      marketId: market.id,
      outcome: 'YES',
      qty: 10,
      costBasisCoin: 550n,
    });
    expect(row).toMatchObject({
      qty: 10,
      lockedQty: 0,
      costBasisCoin: 550n,
      realizedPnlCoin: 0n,
      settled: false,
    });
    expect(await t.db.select().from(positions)).toHaveLength(1);
    // No ledger entry at all: the trigger grants nothing (migration 0031), and neither does this.
    expect(await ledgerOf(t.db, u.id)).toEqual([]);
  });

  it('positions.locked_qty is 0 by default and never below 0 or above qty (migration 0061)', async () => {
    // #118 (ADR-0110): the contracts live sell orders hold. A trade fill takes qty and locked_qty
    // down together; settlement's qty-0 UPDATE fails on a row still locked.
    const { user: u } = await createUser(t.db);
    const market = await createMarket(t.db);
    const where = and(
      eq(positions.userId, u.id),
      eq(positions.marketId, market.id),
      eq(positions.outcome, 'NO'),
    );
    await t.db
      .insert(positions)
      .values({ userId: u.id, marketId: market.id, outcome: 'NO', qty: 4 });
    expect((await t.db.select().from(positions).where(where))[0]).toMatchObject({ lockedQty: 0 });
    for (const set of [{ lockedQty: -1 }, { lockedQty: 5 }, { lockedQty: 3, qty: 2 }]) {
      await expect(
        t.db.update(positions).set(set).where(where),
        JSON.stringify(set),
      ).rejects.toSatisfy((e) => sqlConstraint(e) === 'positions_locked_qty_check');
    }
    await t.db.update(positions).set({ lockedQty: 4 }).where(where);
    await expect(t.db.update(positions).set({ qty: 0 }).where(where)).rejects.toSatisfy(
      (e) => sqlConstraint(e) === 'positions_locked_qty_check',
    );
    await t.db.update(positions).set({ qty: 1, lockedQty: 1 }).where(where);
  });

  it('positions.version starts at 1 and every ORM update bumps it (migration 0010)', async () => {
    // The ordering key of a user:position event: $onUpdate puts the bump into the SET list
    // of any db.update() that does not set it, so no writer can forget it.
    const { user: u } = await createUser(t.db);
    const market = await createMarket(t.db);
    const row = await createPosition(t.db, {
      userId: u.id,
      marketId: market.id,
      outcome: 'YES',
      qty: 10,
      costBasisCoin: 550n,
    });
    expect(row.version).toBe(1);
    const where = and(
      eq(positions.userId, u.id),
      eq(positions.marketId, market.id),
      eq(positions.outcome, 'YES'),
    );
    const [once] = await t.db.update(positions).set({ qty: 11 }).where(where).returning();
    expect(once!.version).toBe(2);
    const [twice] = await t.db.update(positions).set({ settled: true }).where(where).returning();
    expect(twice!.version).toBe(3);
  });

  it('orders: an idempotency key is unique per user, not across users (migration 0009)', async () => {
    const { user: a } = await createUser(t.db);
    const { user: b } = await createUser(t.db);
    const market = await createMarket(t.db);
    // The request id of an order (#119): a rejected order keeps it as a filled one does.
    await createOrder(t.db, { marketId: market.id, userId: a.id, requestId: 'client-key' });
    // Client-minted keys collide across accounts; that must not block the second user.
    await createOrder(t.db, {
      marketId: market.id,
      userId: b.id,
      requestId: 'client-key',
      timeInForce: 'ioc',
    });
    expect(await t.db.select().from(orders)).toHaveLength(2);
    await expect(
      createOrder(t.db, { marketId: market.id, userId: a.id, requestId: 'client-key' }),
    ).rejects.toSatisfy(
      (e) =>
        sqlState(e) === '23505' && sqlConstraint(e) === 'orders_user_id_idempotency_key_unique',
    );
  });

  describe('PG payment columns and events (migrations 0014, 0015)', () => {
    const payment = (userId: string, overrides: Partial<typeof payments.$inferInsert> = {}) => ({
      userId,
      amountCoin: 10_000n,
      priceKrw: 9_700,
      provider: 'mock',
      idempotencyKey: `key-${randomUUID()}`,
      ...overrides,
    });

    it('stores the new statuses and leaves the PG columns null until they are known', async () => {
      const { user: u } = await createUser(t.db);
      const [row] = await t.db.insert(payments).values(payment(u.id)).returning();
      expect(row).toMatchObject({
        status: 'pending',
        method: null,
        approvedAt: null,
        refundedAt: null,
        resultMessage: null,
      });
      // 0014's values are usable once the migration run has committed.
      for (const status of ['cancelled', 'refunding', 'refunded'] as const) {
        const [updated] = await t.db
          .update(payments)
          .set({ status })
          .where(eq(payments.id, row!.id))
          .returning();
        expect(updated!.status).toBe(status);
      }
    });

    it('lets a PG transaction id name one payment only, and any number have none', async () => {
      const { user: u } = await createUser(t.db);
      // Pending rows have no reference yet: the index is partial, so they never collide.
      await t.db.insert(payments).values([payment(u.id), payment(u.id)]);
      await t.db.insert(payments).values(payment(u.id, { providerRef: 'T0001' }));
      // The same id under another provider is another transaction.
      await t.db.insert(payments).values(payment(u.id, { provider: 'acme', providerRef: 'T0001' }));
      await expect(
        t.db.insert(payments).values(payment(u.id, { providerRef: 'T0001' })),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23505' && sqlConstraint(e) === 'payments_provider_provider_ref_unique',
      );
    });

    it('records payment events with an empty payload by default and keeps their payment', async () => {
      const { user: u } = await createUser(t.db);
      const [row] = await t.db.insert(payments).values(payment(u.id)).returning();
      const [event] = await t.db
        .insert(paymentEvents)
        .values({ paymentId: row!.id, type: 'return' })
        .returning();
      expect(event).toMatchObject({ type: 'return', resultCode: null, payload: {} });
      // ON DELETE RESTRICT: a payment with a PG history cannot disappear under it (23503).
      await expect(t.db.delete(payments).where(eq(payments.id, row!.id))).rejects.toSatisfy(
        (e) => sqlState(e) === '23503',
      );
    });

    it('keeps one verification per account and one account per number (#183, ADR-0070)', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      expect(await isPhoneVerified(t.db, a.id)).toBe(false);
      const row = await createPhoneVerification(t.db, { userId: a.id, phone: '01012345678' });
      expect(row).toMatchObject({ userId: a.id, phone: '01012345678', realName: '홍길동' });
      expect(await isPhoneVerified(t.db, a.id)).toBe(true);
      expect(await isPhoneVerified(t.db, b.id)).toBe(false);
      expect(await isPhoneVerified(t.db, 'no-such-account')).toBe(false);
      // A second row for the account, and the number for another account: both refused.
      await expect(
        t.db
          .insert(phoneVerifications)
          .values({ userId: a.id, phone: '01099998888', realName: '김철수' }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23505');
      await expect(
        t.db
          .insert(phoneVerifications)
          .values({ userId: b.id, phone: '01012345678', realName: '김철수' }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23505' && sqlConstraint(e) === 'phone_verifications_phone_unique',
      );
      // Only the digits phoneSchema yields: another spelling of the number is not another number.
      for (const phone of ['010-999-88', '0212345678', '01512345678', '0101234567x']) {
        await expect(
          t.db.insert(phoneVerifications).values({ userId: b.id, phone, realName: '김철수' }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'phone_verifications_phone_check',
        );
      }
    });

    it('keeps the codes sent, their counts and their account (#183, ADR-0070)', async () => {
      const { user: u } = await createUser(t.db);
      const code = (values: Partial<typeof phoneVerificationCodes.$inferInsert> = {}) => ({
        id: randomUUID(),
        userId: u.id,
        phone: '01012345678',
        realName: '홍길동',
        codeHash: 'a'.repeat(64),
        expiresAt: new Date(Date.now() + 180_000),
        ...values,
      });
      const [row] = await t.db.insert(phoneVerificationCodes).values(code()).returning();
      // A send is `unknown` until the provider takes it (migration 0030).
      expect(row).toMatchObject({
        attempts: 0,
        consumedAt: null,
        clientIp: null,
        sendOutcome: 'unknown',
      });
      expect(row!.sentAt.getTime()).toBeLessThan(row!.expiresAt.getTime());
      // The client address is an inet (migration 0029): one spelling of an address, so the
      // per-address limit counts `2001:DB8:0::1` and `2001:db8::1` as the address they are.
      const [addressed] = await t.db
        .insert(phoneVerificationCodes)
        .values(code({ clientIp: '2001:DB8:0:0::1' }))
        .returning();
      expect(addressed!.clientIp).toBe('2001:db8::1');
      await expect(
        t.db.insert(phoneVerificationCodes).values(code({ clientIp: 'not-an-address' })),
      ).rejects.toSatisfy((e) => sqlState(e) === '22P02');
      await expect(
        t.db.insert(phoneVerificationCodes).values(code({ attempts: -1 })),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' && sqlConstraint(e) === 'phone_verification_codes_attempts_check',
      );
      await expect(
        t.db
          .insert(phoneVerificationCodes)
          .values(code({ sentAt: new Date(), expiresAt: new Date(Date.now() - 1_000) })),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' && sqlConstraint(e) === 'phone_verification_codes_expiry_check',
      );
      // What the provider said: taken, or not yet known. A refused send is not a row here.
      const [accepted] = await t.db
        .update(phoneVerificationCodes)
        .set({ sendOutcome: 'accepted' })
        .where(eq(phoneVerificationCodes.id, row!.id))
        .returning();
      expect(accepted!.sendOutcome).toBe('accepted');
      await expect(
        t.db.execute(
          sql`UPDATE phone_verification_codes SET send_outcome = 'refused' WHERE id = ${row!.id}`,
        ),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23514' &&
          sqlConstraint(e) === 'phone_verification_codes_send_outcome_check',
      );
    });

    it('keeps a refused send’s time alone, never changed (#183, migration 0030)', async () => {
      const attemptedAt = new Date(Date.now() - 60_000);
      const [row] = await t.db
        .insert(phoneVerificationRefusedSends)
        .values({ attemptedAt })
        .returning();
      // The time and an id: no account, number, name or address to keep.
      expect(Object.keys(row!).sort()).toEqual(['attemptedAt', 'id']);
      expect(row!.attemptedAt.getTime()).toBe(attemptedAt.getTime());
      await expect(
        t.db
          .update(phoneVerificationRefusedSends)
          .set({ attemptedAt: new Date() })
          .where(eq(phoneVerificationRefusedSends.id, row!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      // Deleted by the API once older than the week the status reads.
      await t.db
        .delete(phoneVerificationRefusedSends)
        .where(eq(phoneVerificationRefusedSends.id, row!.id));
      expect(await t.db.select().from(phoneVerificationRefusedSends)).toEqual([]);
    });
  });

  it('$onUpdate refreshes updated_at through the ORM', async () => {
    const { profile } = await createUser(t.db);
    await new Promise((r) => setTimeout(r, 5));
    const [updated] = await t.db
      .update(profiles)
      .set({ nickname: '새닉네임' })
      .where(eq(profiles.userId, profile.userId))
      .returning();
    expect(updated!.updatedAt.getTime()).toBeGreaterThan(profile.updatedAt.getTime());
  });

  describe('market proposals (migration 0046, #77)', () => {
    it('labels its enums like PROPOSAL_STATUSES and PROPOSAL_REJECTION_REASONS', async () => {
      async function labels(type: string): Promise<string[]> {
        const { rows } = await t.db.execute<{ label: string }>(sql`
          SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type ty ON ty.oid = e.enumtypid
          WHERE ty.typname = ${type} ORDER BY e.enumsortorder`);
        return rows.map((r) => r.label);
      }
      expect(await labels('market_proposal_status')).toEqual([...PROPOSAL_STATUSES]);
      expect(await labels('market_proposal_rejection_reason')).toEqual([
        ...PROPOSAL_REJECTION_REASONS,
      ]);
    });

    it('stores a proposal submitted, with its number hash and the form as sent, and resolves it', async () => {
      const { user: u } = await createUser(t.db);
      const category = await createCategory(t.db);
      const hash = randomPhoneHash();
      const row = await createProposal(t.db, {
        userId: u.id,
        phoneHash: hash,
        question: '질문',
        deadline: '2031-02-03',
        background: '배경',
        categoryId: category.id,
      });
      expect(row).toMatchObject({
        userId: u.id,
        phoneHash: hash,
        question: '질문',
        deadline: '2031-02-03',
        background: '배경',
        categoryId: category.id,
        status: 'submitted',
        reviewStartedAt: null,
        decidedAt: null,
        retractedAt: null,
      });
      const found = await t.db.query.marketProposals.findFirst({
        where: eq(marketProposals.id, row.id),
        with: { user: true, category: true },
      });
      expect(found?.user.id).toBe(u.id);
      expect(found?.category?.id).toBe(category.id);
    });

    it('inserts a proposal submitted only, and never a blank or oversized field', async () => {
      const { user: u } = await createUser(t.db);
      const values = {
        userId: u.id,
        phoneHash: randomPhoneHash(),
        question: '질문',
        deadline: '2031-02-03',
        yesCondition: 'YES 조건',
        expectedSources: '출처',
      };
      await expect(
        t.db.insert(marketProposals).values({ ...values, status: 'reviewing' }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23514');
      for (const blank of [{ question: '  ' }, { yesCondition: '' }, { background: ' ' }]) {
        await expect(
          t.db.insert(marketProposals).values({ ...values, ...blank }),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'market_proposals_text_check',
        );
      }
      await expect(
        t.db.insert(marketProposals).values({ ...values, question: '가'.repeat(101) }),
      ).rejects.toSatisfy((e) => sqlState(e) === '22001');
      // A hash is 64 lower-case hex characters, never a number in clear.
      await expect(
        t.db.insert(marketProposals).values({ ...values, phoneHash: '01012345678' }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'market_proposals_phone_hash_check',
      );
    });

    it('moves along the owner’s steps only, and never out of a final status', async () => {
      const { user: u } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const at = new Date();
      const update = (id: string, values: Partial<typeof marketProposals.$inferInsert>) =>
        t.db.update(marketProposals).set(values).where(eq(marketProposals.id, id));
      const refused = (e: unknown) => sqlState(e) === '23514';

      // 접수 → 채택 skips the review.
      const submitted = await createProposal(t.db, { userId: u.id });
      await expect(
        update(submitted.id, {
          status: 'adopted',
          reviewStartedAt: at,
          reviewStartedBy: admin.id,
          decidedAt: at,
          decidedBy: admin.id,
        }),
      ).rejects.toSatisfy(refused);
      // 접수 → 반려 directly records no review start.
      await expect(
        update(submitted.id, {
          status: 'rejected',
          reviewStartedAt: at,
          reviewStartedBy: admin.id,
          decidedAt: at,
          decidedBy: admin.id,
          rejectionReason: 'other',
          rejectionExplanation: '설명',
        }),
      ).rejects.toSatisfy(refused);
      // 검토 → 철회: the proposer retracts while 접수 only.
      const reviewing = await createProposal(t.db, { userId: u.id, status: 'reviewing' });
      await expect(
        update(reviewing.id, { status: 'retracted', retractedAt: at }),
      ).rejects.toSatisfy(refused);
      // 검토 → 접수 goes back.
      await expect(
        update(reviewing.id, { status: 'submitted', reviewStartedAt: null, reviewStartedBy: null }),
      ).rejects.toSatisfy(refused);
      // A decision keeps the review start it came after.
      await expect(
        update(reviewing.id, {
          status: 'rejected',
          reviewStartedBy: u.id,
          decidedAt: at,
          decidedBy: admin.id,
          rejectionReason: 'other',
          rejectionExplanation: '설명',
        }),
      ).rejects.toSatisfy(refused);

      // 채택, 반려 and 철회 are final.
      const adopted = await createProposal(t.db, {
        userId: u.id,
        status: 'adopted',
        adminId: admin.id,
      });
      const rejected = await createProposal(t.db, {
        userId: u.id,
        status: 'rejected',
        rejectUnreviewed: true,
        adminId: admin.id,
      });
      expect(rejected.reviewStartedAt).toBeNull();
      const retracted = await createProposal(t.db, { userId: u.id, status: 'retracted' });
      for (const final of [adopted, rejected, retracted]) {
        for (const status of PROPOSAL_STATUSES.filter((s) => s !== final.status)) {
          await expect(update(final.id, { status })).rejects.toSatisfy(refused);
        }
      }
      // Nor does a decision change in place.
      await expect(update(adopted.id, { adoptionMemo: '다른 메모' })).rejects.toSatisfy(refused);
      await expect(update(rejected.id, { rejectionExplanation: '다른 설명' })).rejects.toSatisfy(
        refused,
      );
    });

    it('never edits what was submitted, and changes only the internal memo without a move', async () => {
      const { user: u } = await createUser(t.db);
      const row = await createProposal(t.db, { userId: u.id, status: 'adopted' });
      for (const values of [
        { question: '다른 질문' },
        { deadline: '2040-01-01' },
        { yesCondition: '다른 조건' },
        { expectedSources: '다른 출처' },
        { background: '다른 배경' },
        { phoneHash: randomPhoneHash() },
        { categoryId: (await createCategory(t.db)).id },
      ]) {
        await expect(
          t.db.update(marketProposals).set(values).where(eq(marketProposals.id, row.id)),
        ).rejects.toSatisfy((e) => sqlState(e) === '23514');
      }
      const [memo] = await t.db
        .update(marketProposals)
        .set({ internalMemo: '내부 메모' })
        .where(eq(marketProposals.id, row.id))
        .returning();
      expect(memo?.internalMemo).toBe('내부 메모');
    });

    it('lets a 채택 with no market take one later, once, with who and when — and nothing else (owner decision 2026-10-19)', async () => {
      const { user: u } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const market = await createMarket(t.db, { createdBy: admin.id });
      const another = await createMarket(t.db, { createdBy: admin.id });
      const at = new Date();
      const update = (id: string, values: Partial<typeof marketProposals.$inferInsert>) =>
        t.db.update(marketProposals).set(values).where(eq(marketProposals.id, id)).returning();
      const refused = (e: unknown) => sqlState(e) === '23514';
      const linkTo = (marketId: string) => ({
        marketId,
        marketLinkedAt: at,
        marketLinkedBy: admin.id,
      });

      const adopted = await createProposal(t.db, {
        userId: u.id,
        status: 'adopted',
        adminId: admin.id,
      });
      // A market alone, or who and when apart, is no link.
      await expect(update(adopted.id, { marketId: market.id })).rejects.toSatisfy(refused);
      await expect(
        update(adopted.id, { marketId: market.id, marketLinkedAt: at }),
      ).rejects.toSatisfy(refused);
      await expect(
        update(adopted.id, { marketLinkedAt: at, marketLinkedBy: admin.id }),
      ).rejects.toSatisfy(refused);
      // The one change: the market with who and when; the status and the decision stay.
      const [linked] = await update(adopted.id, linkTo(market.id));
      expect(linked).toMatchObject({
        status: 'adopted',
        marketId: market.id,
        marketLinkedAt: at,
        marketLinkedBy: admin.id,
        decidedAt: adopted.decidedAt,
      });
      // Once: never another market, never none again, never another who or when.
      await expect(update(adopted.id, linkTo(another.id))).rejects.toSatisfy(refused);
      await expect(
        update(adopted.id, { marketId: null, marketLinkedAt: null, marketLinkedBy: null }),
      ).rejects.toSatisfy(refused);
      await expect(
        update(adopted.id, { marketLinkedAt: new Date(at.getTime() + 1_000) }),
      ).rejects.toSatisfy(refused);
      // A 채택 that came with its market: never replaced, and no link recorded on it.
      const withMarket = await createProposal(t.db, {
        userId: u.id,
        status: 'adopted',
        adminId: admin.id,
        marketId: market.id,
      });
      expect(withMarket.marketLinkedAt).toBeNull();
      await expect(update(withMarket.id, linkTo(another.id))).rejects.toSatisfy(refused);
      await expect(
        update(withMarket.id, { marketLinkedAt: at, marketLinkedBy: admin.id }),
      ).rejects.toSatisfy(refused);
      // No other status takes a market without its move, and no move records a link.
      for (const status of ['submitted', 'reviewing', 'rejected', 'retracted'] as const) {
        const row = await createProposal(t.db, { userId: u.id, status, adminId: admin.id });
        await expect(update(row.id, linkTo(market.id))).rejects.toSatisfy(refused);
      }
      const reviewing = await createProposal(t.db, {
        userId: u.id,
        status: 'reviewing',
        adminId: admin.id,
      });
      await expect(
        update(reviewing.id, {
          status: 'adopted',
          decidedAt: at,
          decidedBy: admin.id,
          ...linkTo(market.id),
        }),
      ).rejects.toSatisfy(refused);
    });

    it('ties each status to its columns: a reason and explanation for 반려, a market only for 중복 and 채택', async () => {
      const { user: u } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const market = await createMarket(t.db, { createdBy: admin.id });
      const at = new Date();
      const rejectWith = async (values: Partial<typeof marketProposals.$inferInsert>) => {
        const row = await createProposal(t.db, { userId: u.id });
        return t.db
          .update(marketProposals)
          .set({ status: 'rejected', decidedAt: at, decidedBy: admin.id, ...values })
          .where(eq(marketProposals.id, row.id));
      };
      const check = (name: string) => (e: unknown) =>
        sqlState(e) === '23514' && sqlConstraint(e) === name;
      await expect(rejectWith({ rejectionExplanation: '설명' })).rejects.toSatisfy(
        check('market_proposals_rejection_check'),
      );
      await expect(rejectWith({ rejectionReason: 'other' })).rejects.toSatisfy(
        check('market_proposals_rejection_check'),
      );
      await expect(
        rejectWith({ rejectionReason: 'other', rejectionExplanation: ' ' }),
      ).rejects.toSatisfy(check('market_proposals_rejection_check'));
      // 중복 names the existing market; nothing else does.
      await expect(
        rejectWith({ rejectionReason: 'duplicate', rejectionExplanation: '설명' }),
      ).rejects.toSatisfy(check('market_proposals_rejection_check'));
      await expect(
        rejectWith({
          rejectionReason: 'other',
          rejectionExplanation: '설명',
          duplicateMarketId: market.id,
        }),
      ).rejects.toSatisfy(check('market_proposals_rejection_check'));
      await rejectWith({
        rejectionReason: 'duplicate',
        rejectionExplanation: '설명',
        duplicateMarketId: market.id,
      });
      // Only 채택 carries a memo or a market.
      const reviewing = await createProposal(t.db, { userId: u.id, status: 'reviewing' });
      await expect(
        t.db
          .update(marketProposals)
          .set({
            status: 'rejected',
            decidedAt: at,
            decidedBy: admin.id,
            rejectionReason: 'other',
            rejectionExplanation: '설명',
            marketId: market.id,
          })
          .where(eq(marketProposals.id, reviewing.id)),
      ).rejects.toSatisfy(check('market_proposals_adoption_check'));
      const adopted = await createProposal(t.db, {
        userId: u.id,
        status: 'adopted',
        adoptionMemo: '메모',
        marketId: market.id,
      });
      const found = await t.db.query.marketProposals.findFirst({
        where: eq(marketProposals.id, adopted.id),
        with: { market: true },
      });
      expect(found?.market?.id).toBe(market.id);
    });

    it('keeps a proposal through its account and its market: both RESTRICT', async () => {
      const { user: u } = await createUser(t.db);
      const market = await createMarket(t.db);
      await createProposal(t.db, { userId: u.id, status: 'adopted', marketId: market.id });
      expect(await deleteActions(t.db, 'market_proposals_user_id_user_id_fk')).toEqual({
        market_proposals_user_id_user_id_fk: 'r',
      });
    });
  });

  describe('timestamptz precision (migration 0005)', () => {
    it('round-trips a shared now() through a JS Date, which every keyset cursor relies on', async () => {
      // One statement, so all three rows carry a single transaction `now()`. While the columns
      // kept microseconds, the Date read back here was strictly older than the stored value,
      // and a cursor built from it skipped the whole group — page 2 of a listing came back
      // empty (@buddha/shared encodeKeyset compares `created_at < cursor OR = cursor AND ...`).
      await t.db
        .insert(auditFailures)
        .values([1, 2, 3].map((n) => ({ kind: 'ledger_balance_mismatch', payload: { n } })));

      const rows = await t.db.select().from(auditFailures);
      expect(rows).toHaveLength(3);
      const stamp = rows[0]!.createdAt;
      expect(rows.map((row) => row.createdAt.getTime())).toEqual([
        stamp.getTime(),
        stamp.getTime(),
        stamp.getTime(),
      ]);

      // The Date is an exact representation, so the rows still match the timestamp they
      // reported — and no row is stranded between `stamp` and its true stored value.
      const matched = await t.db
        .select()
        .from(auditFailures)
        .where(eq(auditFailures.createdAt, stamp));
      expect(matched).toHaveLength(3);
      const older = await t.db
        .select()
        .from(auditFailures)
        .where(lt(auditFailures.createdAt, stamp));
      expect(older).toHaveLength(0);
    });
  });

  describe('release settings (migration 0020, #170)', () => {
    const key = 'test.period_hours';
    type State = { status: 'undecided' | 'proposal' | 'test' | 'approved'; value: unknown };

    /** Instants 1 ms apart at least, like the API's: an UPDATE must move `updated_at` forward. */
    let last = 0;
    function nextInstant(): Date {
      last = Math.max(Date.now(), last + 1);
      return new Date(last);
    }

    /**
     * The change the API makes: its admin_actions record and the row, in one transaction, at
     * `record.at` for the record and `rowAt` for the row (both a fresh instant by default). The
     * record's `before` is the state the row holds when the change starts — undecided with no
     * value when there is no row — unless `record.before` replaces it; `record.payloadKey`
     * replaces the key the payload names (the one the change log shows), and `record.reason` the
     * reason (left out of the payload when undefined).
     */
    async function change(
      adminId: string,
      after: State,
      record: {
        adminId?: string;
        after?: State;
        before?: unknown;
        at?: Date;
        payloadKey?: string;
        reason?: unknown;
      } = {},
      rowAt?: Date,
    ) {
      const at = rowAt ?? nextInstant();
      await t.db.transaction(async (tx) => {
        const [current] = await tx
          .select({ status: releaseSettings.status, value: storedReleaseSettingValue })
          .from(releaseSettings)
          .where(eq(releaseSettings.key, key));
        const before: State = {
          status: current?.status ?? 'undecided',
          value: current?.value ?? null,
        };
        await tx.insert(adminActions).values({
          adminId: record.adminId ?? adminId,
          type: 'release_setting_change',
          targetType: 'release_setting',
          targetId: key,
          payload: {
            key: record.payloadKey ?? key,
            before: 'before' in record ? record.before : before,
            after: record.after ?? after,
            reason: 'reason' in record ? record.reason : '시험',
          },
          createdAt: record.at ?? at,
        });
        await tx
          .insert(releaseSettings)
          .values({ key, ...after, updatedAt: at, updatedBy: adminId })
          .onConflictDoUpdate({
            target: releaseSettings.key,
            set: { ...after, updatedAt: at, updatedBy: adminId },
          });
      });
    }

    it('labels release_setting_status like RELEASE_SETTING_STATUSES', async () => {
      const { rows } = await t.db.execute<{ label: string }>(sql`
        SELECT unnest(enum_range(NULL::release_setting_status))::text AS label`);
      expect(rows.map((row) => row.label)).toEqual([...RELEASE_SETTING_STATUSES]);
    });

    it('stores a change made with its record, and every later one', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      await change(admin.id, { status: 'test', value: 48 });
      await change(admin.id, { status: 'approved', value: { from: 1, to: 2 } });
      await change(admin.id, { status: 'undecided', value: null });
      // From a stored undecided row (its record's `before` is undecided with no value), and from
      // a string that is JSON text (the record keeps the string, not what it spells).
      await change(admin.id, { status: 'proposal', value: '"24"' });
      await change(admin.id, { status: 'test', value: 24 });
      const rows = await t.db.select().from(releaseSettings);
      expect(rows).toMatchObject([{ key, status: 'test', value: 24, updatedBy: admin.id }]);
      // Each record's `before` is the previous one's `after`.
      const records = await t.db
        .select({ payload: adminActions.payload })
        .from(adminActions)
        .orderBy(adminActions.createdAt);
      expect(records.map((r) => (r.payload as { before: unknown }).before)).toEqual([
        { status: 'undecided', value: null },
        { status: 'test', value: 48 },
        { status: 'approved', value: { from: 1, to: 2 } },
        { status: 'undecided', value: null },
        { status: 'proposal', value: '"24"' },
      ]);
    });

    it('refuses, at commit, a write whose record is missing or tells another story', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const { user: other } = await createUser(t.db, { role: 'admin' });
      // No record at all: a bare INSERT, and a bare UPDATE (moving the instant on) of a row that
      // has one.
      await expect(
        t.db.insert(releaseSettings).values({
          key,
          status: 'test',
          value: 48,
          updatedAt: nextInstant(),
          updatedBy: admin.id,
        }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      await change(admin.id, { status: 'test', value: 48 });
      await expect(
        t.db
          .update(releaseSettings)
          .set({ value: 72, updatedAt: nextInstant() })
          .where(eq(releaseSettings.key, key)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      // A record of another value, another actor or another instant, or one that targets this
      // key but names another in its payload (the key the change log would show).
      for (const record of [
        { after: { status: 'test', value: 24 } as State },
        { after: { status: 'approved', value: 72 } as State },
        { adminId: other.id },
        { at: nextInstant() },
        { payloadKey: 'test.other_hours' },
      ]) {
        await expect(change(admin.id, { status: 'test', value: 72 }, record)).rejects.toSatisfy(
          (e) => sqlState(e) === '23000',
        );
      }
      // Each refused transaction rolled back whole: the first change and its record only.
      expect(await t.db.select().from(releaseSettings)).toMatchObject([
        { status: 'test', value: 48 },
      ]);
      expect(await t.db.select().from(adminActions)).toHaveLength(1);
    });

    it('refuses, at commit, a record whose `before` is not the state the write replaced', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      // A first write (INSERT) replaces the implicit undecided state: any other `before` — a
      // decided one, undecided with a value, a value left out, no `before` at all — is refused.
      for (const before of [
        { status: 'test', value: 48 },
        { status: 'undecided', value: 48 },
        { status: 'undecided' },
        undefined,
      ]) {
        await expect(change(admin.id, { status: 'test', value: 48 }, { before })).rejects.toSatisfy(
          (e) => sqlState(e) === '23000',
        );
      }
      expect(await t.db.select().from(releaseSettings)).toEqual([]);
      expect(await t.db.select().from(adminActions)).toEqual([]);

      await change(admin.id, { status: 'test', value: 48 });
      // An UPDATE replaces the old row's status and value: the undecided state a first write
      // records, another status, another value or none are all refused.
      for (const before of [
        { status: 'undecided', value: null },
        { status: 'approved', value: 48 },
        { status: 'test', value: 24 },
        { status: 'test', value: '48' },
        { status: 'test' },
        undefined,
      ]) {
        await expect(
          change(admin.id, { status: 'approved', value: 72 }, { before }),
        ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      }
      // Each refused transaction rolled back whole: the first change and its record only.
      expect(await t.db.select().from(releaseSettings)).toMatchObject([
        { status: 'test', value: 48 },
      ]);
      expect(await t.db.select().from(adminActions)).toHaveLength(1);

      // The true `before` passes, compared as JSON (key order aside).
      await change(admin.id, { status: 'approved', value: { from: 1, to: 2.5 } });
      await change(
        admin.id,
        { status: 'undecided', value: null },
        { before: { value: { to: 2.5, from: 1 }, status: 'approved' } },
      );
      expect(await t.db.select().from(releaseSettings)).toMatchObject([
        { status: 'undecided', value: null },
      ]);
      // From a stored undecided row too, only the undecided state with no value passes.
      await expect(
        change(admin.id, { status: 'test', value: 24 }, { before: { status: 'undecided' } }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      await change(admin.id, { status: 'test', value: 24 });
      expect(await t.db.select().from(adminActions)).toHaveLength(4);
    });

    it('refuses, at commit, a record whose reason the API would not take', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      // The API's reason: a string of 1 to 500 characters once trimmed, trimmed as JavaScript
      // does and counted in code points as zod does. Left out, not a string, blank — in any white
      // space JavaScript trims — or longer is refused, at a first write and at an UPDATE alike.
      const refused: unknown[] = [
        undefined,
        null,
        42,
        true,
        ['시험'],
        { text: '시험' },
        '',
        '   ',
        '\t\n\u000b\f\r\u00a0\u1680\u2000\u200a\u2028\u2029\u202f\u205f\u3000\ufeff',
        'x'.repeat(501),
        ` ${'x'.repeat(501)} `,
        '😀'.repeat(501),
      ];
      for (const reason of refused) {
        expect(releaseSettingChangeBodySchema.shape.reason.safeParse(reason).success).toBe(false);
        await expect(change(admin.id, { status: 'test', value: 48 }, { reason })).rejects.toSatisfy(
          (e) => sqlState(e) === '23000',
        );
      }
      expect(await t.db.select().from(releaseSettings)).toEqual([]);
      expect(await t.db.select().from(adminActions)).toEqual([]);

      await change(admin.id, { status: 'test', value: 48 });
      for (const reason of refused) {
        await expect(change(admin.id, { status: 'test', value: 72 }, { reason })).rejects.toSatisfy(
          (e) => sqlState(e) === '23000',
        );
      }
      expect(await t.db.select().from(releaseSettings)).toMatchObject([
        { status: 'test', value: 48 },
      ]);
      expect(await t.db.select().from(adminActions)).toHaveLength(1);

      // What the API takes passes, white space around it aside, and every record reads as the
      // change log expects. A character past U+FFFF is one (two UTF-16 units, four bytes).
      const accepted = ['x', 'x'.repeat(500), `\u3000 ${'x'.repeat(500)}\n\t`, '😀'.repeat(500)];
      for (const [i, reason] of accepted.entries()) {
        expect(releaseSettingChangeBodySchema.shape.reason.safeParse(reason).success).toBe(true);
        await change(admin.id, { status: 'proposal', value: i }, { reason });
      }
      const records = await t.db
        .select({ payload: adminActions.payload })
        .from(adminActions)
        .orderBy(adminActions.createdAt);
      expect(records).toHaveLength(1 + accepted.length);
      for (const { payload } of records) {
        expect(releaseSettingChangePayloadSchema.safeParse(payload).success).toBe(true);
      }
    });

    it('refuses, at commit, a record whose payload key is not the key as a string', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      // A key that spells a JSON literal (the key pattern allows `true`) is met by its string
      // only: the change log reads the payload key as a string.
      const literal = 'true';
      const write = (payloadKey: unknown) =>
        t.db.transaction(async (tx) => {
          const at = nextInstant();
          const after: State = { status: 'test', value: 48 };
          await tx.insert(adminActions).values({
            adminId: admin.id,
            type: 'release_setting_change',
            targetType: 'release_setting',
            targetId: literal,
            payload: {
              key: payloadKey,
              before: { status: 'undecided', value: null },
              after,
              reason: '시험',
            },
            createdAt: at,
          });
          await tx
            .insert(releaseSettings)
            .values({ key: literal, ...after, updatedAt: at, updatedBy: admin.id });
        });
      await expect(write(true)).rejects.toSatisfy((e) => sqlState(e) === '23000');
      expect(await t.db.select().from(adminActions)).toEqual([]);
      await write(literal);
      expect(await t.db.select().from(releaseSettings)).toMatchObject([
        { key: literal, status: 'test', value: 48 },
      ]);
      expect(await t.db.select().from(adminActions)).toHaveLength(1);
    });

    it('refuses an UPDATE that does not move the instant forward: no record is replayed', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const first = nextInstant();
      await change(admin.id, { status: 'test', value: 48 }, {}, first);
      const second = nextInstant();
      await change(admin.id, { status: 'undecided', value: null }, {}, second);
      // Back on an undecided row, the first change's record matches putting its state back in
      // all but the instant — the state it replaced, its new state, actor and key — and is
      // refused; so is rewriting the current state at its own instant.
      for (const [state, at] of [
        [{ status: 'test', value: 48 }, first],
        [{ status: 'undecided', value: null }, second],
      ] as const) {
        await expect(
          t.db
            .update(releaseSettings)
            .set({ ...state, updatedAt: at, updatedBy: admin.id })
            .where(eq(releaseSettings.key, key)),
        ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      }
      // A fresh change with its own record, written at an earlier instant than the row's: refused.
      await expect(
        change(admin.id, { status: 'proposal', value: 24 }, {}, new Date(first.getTime() - 1)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      expect(await t.db.select().from(releaseSettings)).toMatchObject([
        { status: 'undecided', value: null, updatedAt: second },
      ]);
      expect(await t.db.select().from(adminActions)).toHaveLength(2);
    });

    it('refuses an UPDATE that renames a key, even with the record of the new one', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      await change(admin.id, { status: 'test', value: 48 });
      // Everything the record check looks at matches the renamed row; only the key moved.
      const renamed = 'test.other_hours';
      const at = nextInstant();
      const after: State = { status: 'approved', value: 72 };
      await expect(
        t.db.transaction(async (tx) => {
          await tx.insert(adminActions).values({
            adminId: admin.id,
            type: 'release_setting_change',
            targetType: 'release_setting',
            targetId: renamed,
            payload: {
              key: renamed,
              before: { status: 'test', value: 48 },
              after,
              reason: '시험',
            },
            createdAt: at,
          });
          await tx
            .update(releaseSettings)
            .set({ key: renamed, ...after, updatedAt: at, updatedBy: admin.id })
            .where(eq(releaseSettings.key, key));
        }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      // The key keeps its row (it does not fall back to undecided), and no record was added.
      expect(await t.db.select().from(releaseSettings)).toMatchObject([
        { key, status: 'test', value: 48 },
      ]);
      expect(await t.db.select().from(adminActions)).toHaveLength(1);
    });

    it('ties the value to the status: none while undecided, never JSON null', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      for (const state of [
        { status: 'undecided', value: 24 },
        { status: 'approved', value: null },
        { status: 'proposal', value: sql`'null'::jsonb` },
      ] as const) {
        await expect(
          t.db.insert(releaseSettings).values({
            key,
            status: state.status,
            value: state.value,
            updatedAt: new Date(),
            updatedBy: admin.id,
          }),
        ).rejects.toSatisfy(
          (e) =>
            sqlState(e) === '23514' && sqlConstraint(e) === 'release_settings_value_status_check',
        );
      }
    });

    it('cannot DELETE a setting', async () => {
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      await change(admin.id, { status: 'test', value: 48 });
      await expect(
        t.db.delete(releaseSettings).where(eq(releaseSettings.key, key)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
    });
  });

  describe('approval requests (migration 0021, #171)', () => {
    async function request(requestedBy: string, kind = 'test_kind') {
      const [row] = await t.db
        .insert(approvalRequests)
        .values({
          kind,
          targetType: 'market',
          targetId: randomUUID(),
          payload: { note: '시험' },
          requestedBy,
          requestReason: '요청 사유',
          requestedAt: new Date(),
        })
        .returning();
      return row!;
    }
    const decision = (decidedBy: string, status: 'approved' | 'rejected' = 'approved') => ({
      status,
      decidedBy,
      decisionReason: '결정 사유',
      decidedAt: new Date(),
    });

    it('labels approval_status like APPROVAL_STATUSES', async () => {
      const { rows } = await t.db.execute<{ label: string }>(sql`
        SELECT unnest(enum_range(NULL::approval_status))::text AS label`);
      expect(rows.map((row) => row.label)).toEqual([...APPROVAL_STATUSES]);
    });

    it('takes one decision by another account, with its decider, reason and instant', async () => {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const row = await request(requester.id);
      expect(row).toMatchObject({ status: 'pending', decidedBy: null, decidedAt: null });
      await t.db
        .update(approvalRequests)
        .set(decision(decider.id))
        .where(eq(approvalRequests.id, row.id));
      const [decided] = await t.db.select().from(approvalRequests);
      expect(decided).toMatchObject({ status: 'approved', decidedBy: decider.id });
    });

    it('refuses a decision by the requester, whoever writes it', async () => {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const row = await request(requester.id);
      for (const status of ['approved', 'rejected'] as const) {
        await expect(
          t.db
            .update(approvalRequests)
            .set(decision(requester.id, status))
            .where(eq(approvalRequests.id, row.id)),
        ).rejects.toSatisfy(
          (e) =>
            sqlState(e) === '23514' &&
            sqlConstraint(e) === 'approval_requests_decider_not_requester_check',
        );
      }
      // Not even inserted decided (the INSERT trigger refuses any decided row first).
      await expect(
        t.db.insert(approvalRequests).values({
          kind: 'test_kind',
          requestedBy: requester.id,
          requestReason: '요청 사유',
          requestedAt: new Date(),
          ...decision(requester.id),
        }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
    });

    /**
     * The decision CHECK requires a second admin for each kind below. The only exceptions
     * are market review (0088, ADR-0219) and immediate maker operations (0121, 0123).
     * Keep ONE_ADMIN_APPROVAL_KINDS, the CHECK and each consumer's own guards in sync.
     * In particular, `market_maker_control` still requires two admins for all actions.
     * The separate `market_maker_operation` covers stop, resume and settings changes.
     */
    const TWO_ADMIN_KINDS = [
      'test_kind',
      ...Object.values(ACCOUNT_RESTRICTION_APPROVAL_KINDS),
      MARKET_SUPPLEMENT_APPROVAL_KIND,
      MARKET_PAUSE_DECISION_APPROVAL_KIND,
      MARKET_JUDGEMENT_APPROVAL_KIND,
      MARKET_CANCEL_APPROVAL_KIND,
      MARKET_JUDGEMENT_INCIDENT_APPROVAL_KIND,
      MARKET_JUDGEMENT_COMPENSATION_APPROVAL_KIND,
      TREASURY_ISSUE_APPROVAL_KIND,
      MARKET_MAKER_CONTROL_KIND,
      RECONCILIATION_RECOVERY_APPROVAL_KIND,
      RECONCILIATION_CORRECTION_APPROVAL_KIND,
      'fill_classification',
      RELEASE_SETTING_CHANGE_APPROVAL_KIND,
      SIGNUP_ALLOWLIST_CLEAR_APPROVAL_KIND,
    ];

    it('limits requester decisions to reviews and immediate bot operations (0088, 0121)', async () => {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      // A review submitter may approve or reject. An immediate bot operation also needs
      // the execution row in the same transaction, covered by the maker control tests.
      expect(ONE_ADMIN_APPROVAL_KINDS).toEqual([
        MARKET_REVIEW_APPROVAL_KIND,
        MARKET_MAKER_OPERATION_KIND,
      ]);
      for (const status of ['approved', 'rejected'] as const) {
        const row = await request(requester.id, MARKET_REVIEW_APPROVAL_KIND);
        const [decided] = await t.db
          .update(approvalRequests)
          .set(decision(requester.id, status))
          .where(eq(approvalRequests.id, row.id))
          .returning();
        expect(decided).toMatchObject({
          status,
          requestedBy: requester.id,
          decidedBy: requester.id,
        });
      }
      // Every listed two-person kind rejects a requester's approval or rejection.
      expect(TWO_ADMIN_KINDS).not.toContain(MARKET_REVIEW_APPROVAL_KIND);
      for (const kind of TWO_ADMIN_KINDS) {
        const row = await request(requester.id, kind);
        for (const status of ['approved', 'rejected'] as const) {
          await expect(
            t.db
              .update(approvalRequests)
              .set(decision(requester.id, status))
              .where(eq(approvalRequests.id, row.id)),
            kind,
          ).rejects.toSatisfy(
            (e) =>
              sqlState(e) === '23514' &&
              sqlConstraint(e) === 'approval_requests_decider_not_requester_check',
          );
        }
      }
      // The CHECK names exactly ONE_ADMIN_APPROVAL_KINDS, as the schema declares it.
      const { rows } = await t.db.execute<{ def: string }>(sql`
        SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'approval_requests_decider_not_requester_check'`);
      const names = [...rows[0]!.def.matchAll(/'([^']+)'/g)].map((m) => m[1]);
      expect(names).toEqual(ONE_ADMIN_APPROVAL_KINDS);
      expect(rows[0]!.def).toContain('decided_by IS DISTINCT FROM requested_by');
    });

    it('inserts a request pending with no decision only, whoever writes it', async () => {
      // A decided row by another account satisfies every CHECK: inserting one would skip the
      // pending phase, and with it ApprovalService's check that the decider is an admin now.
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const base = {
        kind: 'test_kind',
        requestedBy: requester.id,
        requestReason: '요청 사유',
        requestedAt: new Date(),
      };
      for (const values of [
        { ...base, ...decision(decider.id, 'approved') },
        { ...base, ...decision(decider.id, 'rejected') },
        // Pending with a decision column set: refused before the CHECK would be.
        { ...base, decidedBy: decider.id },
        { ...base, decisionReason: '결정 사유' },
        { ...base, decidedAt: new Date() },
      ]) {
        await expect(
          t.db.insert(approvalRequests).values(values),
          JSON.stringify(Object.keys(values)),
        ).rejects.toSatisfy(
          (e) =>
            sqlState(e) === '23000' &&
            errorMessage(e).includes('must be inserted pending, with no decision'),
        );
      }
      expect(await t.db.select().from(approvalRequests)).toEqual([]);
      // Pending, given explicitly or by the default, is a request.
      await t.db.insert(approvalRequests).values({ ...base, status: 'pending' });
      await t.db.insert(approvalRequests).values(base);
      expect(await t.db.select().from(approvalRequests)).toHaveLength(2);
    });

    it('ties the decision columns to the status and requires non-blank reasons', async () => {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const row = await request(requester.id);
      for (const set of [
        { status: 'approved' as const },
        { decidedBy: decider.id },
        { ...decision(decider.id), decisionReason: null },
        { ...decision(decider.id), decidedAt: null },
        { ...decision(decider.id), status: 'pending' as const },
      ]) {
        await expect(
          t.db.update(approvalRequests).set(set).where(eq(approvalRequests.id, row.id)),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'approval_requests_decision_check',
        );
      }
      await expect(
        t.db
          .update(approvalRequests)
          .set({ ...decision(decider.id), decisionReason: '  ' })
          .where(eq(approvalRequests.id, row.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'approval_requests_reasons_check',
      );
      await expect(
        t.db.insert(approvalRequests).values({
          kind: 'test_kind',
          requestedBy: requester.id,
          requestReason: ' ',
          requestedAt: new Date(),
        }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'approval_requests_reasons_check',
      );
    });

    it('never changes what was requested, nor a decided request', async () => {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const { user: other } = await createUser(t.db, { role: 'admin' });
      const row = await request(requester.id);
      for (const set of [
        { kind: 'other_kind' },
        { targetId: randomUUID() },
        { payload: { note: '바꿈' } },
        { requestedBy: other.id },
        { requestReason: '다른 사유' },
        { requestedAt: new Date(0) },
      ]) {
        await expect(
          t.db.update(approvalRequests).set(set).where(eq(approvalRequests.id, row.id)),
        ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      }
      await t.db
        .update(approvalRequests)
        .set(decision(decider.id, 'rejected'))
        .where(eq(approvalRequests.id, row.id));
      // Decided once: another decision, another decider or back to pending are all refused.
      for (const set of [
        decision(decider.id, 'approved'),
        decision(other.id, 'rejected'),
        { status: 'pending' as const, decidedBy: null, decisionReason: null, decidedAt: null },
      ]) {
        await expect(
          t.db.update(approvalRequests).set(set).where(eq(approvalRequests.id, row.id)),
        ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      }
      expect(await t.db.select().from(approvalRequests)).toMatchObject([
        { status: 'rejected', decidedBy: decider.id, decisionReason: '결정 사유' },
      ]);
    });

    it('takes a retraction: retracted at its instant with no decision, and never changed after (migration 0042, #139)', async () => {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const row = await request(requester.id);
      const retraction = { status: 'retracted' as const, retractedAt: new Date() };
      // The retraction's instant comes with it and only with it, and no decision with it.
      for (const set of [
        { status: 'retracted' as const },
        { retractedAt: new Date() },
        { ...retraction, decidedBy: decider.id },
        { ...retraction, ...decision(decider.id) },
        { ...decision(decider.id), retractedAt: new Date() },
      ]) {
        await expect(
          t.db.update(approvalRequests).set(set).where(eq(approvalRequests.id, row.id)),
          JSON.stringify(Object.keys(set)),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'approval_requests_decision_check',
        );
      }
      // Never inserted retracted, nor pending with a retraction's instant.
      const base = {
        kind: 'test_kind',
        requestedBy: requester.id,
        requestReason: '요청 사유',
        requestedAt: new Date(),
      };
      await expect(
        t.db.insert(approvalRequests).values({ ...base, ...retraction }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      await expect(
        t.db.insert(approvalRequests).values({ ...base, retractedAt: new Date() }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'approval_requests_decision_check',
      );
      await t.db.update(approvalRequests).set(retraction).where(eq(approvalRequests.id, row.id));
      // Closed: no decision, no second retraction, not back to pending.
      for (const set of [
        { ...decision(decider.id), retractedAt: null },
        decision(decider.id, 'rejected'),
        { retractedAt: new Date() },
        { status: 'pending' as const, retractedAt: null },
      ]) {
        await expect(
          t.db.update(approvalRequests).set(set).where(eq(approvalRequests.id, row.id)),
        ).rejects.toSatisfy((e) => sqlState(e) === '23000');
      }
      expect(await t.db.select().from(approvalRequests)).toMatchObject([
        { status: 'retracted', decidedBy: null, decisionReason: null, decidedAt: null },
      ]);
      // A decided request is not retracted either.
      const decided = await request(requester.id);
      await t.db
        .update(approvalRequests)
        .set(decision(decider.id))
        .where(eq(approvalRequests.id, decided.id));
      await expect(
        t.db
          .update(approvalRequests)
          .set({ ...retraction, decidedBy: null, decisionReason: null, decidedAt: null })
          .where(eq(approvalRequests.id, decided.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '23000');
    });

    it('refuses a decision by an account that is not an admin as it decides, whoever writes it', async () => {
      // buddha_app keeps UPDATE: a write past ApprovalService must not make a member's (or a
      // revoked admin's) approval look like another admin's.
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: member } = await createUser(t.db);
      const { user: revoked } = await createUser(t.db, { role: 'admin' });
      await t.db.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, revoked.id));
      const row = await request(requester.id);
      for (const decider of [member.id, revoked.id]) {
        for (const status of ['approved', 'rejected'] as const) {
          await expect(
            t.db
              .update(approvalRequests)
              .set(decision(decider, status))
              .where(eq(approvalRequests.id, row.id)),
            `${decider} ${status}`,
          ).rejects.toSatisfy(
            (e) =>
              sqlState(e) === '23000' && errorMessage(e).includes('must be decided by an admin'),
          );
        }
      }
      expect(await t.db.select().from(approvalRequests)).toEqual([row]);
      // An admin's decision still goes through.
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      await t.db
        .update(approvalRequests)
        .set(decision(decider.id))
        .where(eq(approvalRequests.id, row.id));
      expect(await t.db.select().from(approvalRequests)).toMatchObject([
        { status: 'approved', decidedBy: decider.id },
      ]);
    });

    it('reads the decider under the admin-roles lock, taken before the request row', async () => {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const { user: decider } = await createUser(t.db, { role: 'admin' });
      const row = await request(requester.id);
      // A revoke of the decider in flight: it holds the admin-roles lock exclusively and has
      // written the role, not committed yet.
      let revoked!: () => void;
      const revoking = new Promise<void>((resolve) => (revoked = resolve));
      let commit!: () => void;
      const committing = new Promise<void>((resolve) => (commit = resolve));
      const revoke = t.db.transaction(async (tx) => {
        await lockAdminRoles(tx, 'exclusive');
        await tx.update(profiles).set({ role: 'user' }).where(eq(profiles.userId, decider.id));
        revoked();
        await committing;
      });
      await revoking;

      let settled = false;
      const deciding = t.db
        .update(approvalRequests)
        .set(decision(decider.id))
        .where(eq(approvalRequests.id, row.id))
        .then(
          () => undefined,
          (error: unknown) => error,
        )
        .finally(() => (settled = true));
      try {
        // The direct UPDATE waits on the role lock rather than reading the role the revoke has
        // not committed yet…
        let waiting = false;
        for (let attempt = 0; attempt < 250 && !waiting && !settled; attempt++) {
          const { rows } = await t.db.execute<{ waiting: number }>(sql`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid()
              AND wait_event_type = 'Lock' AND wait_event = 'advisory'
              AND query ILIKE '%approval_requests%'`);
          waiting = (rows[0]?.waiting ?? 0) > 0;
          if (!waiting) await new Promise((resolve) => setTimeout(resolve, 20));
        }
        expect(waiting).toBe(true);
        // …and holds no lock on the request row meanwhile: the lock comes first, as in
        // ApprovalService, so a decision through the service is not blocked behind it.
        await t.db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT id FROM approval_requests WHERE id = ${row.id} FOR UPDATE NOWAIT`,
          );
        });
      } finally {
        commit();
        await revoke;
      }
      // Once the revoke commits, the decider is a member and the decision is refused.
      const error = await deciding;
      expect(sqlState(error)).toBe('23000');
      expect(errorMessage(error)).toContain('must be decided by an admin');
      expect(await t.db.select().from(approvalRequests)).toEqual([row]);
    });

    it('cannot DELETE a request', async () => {
      const { user: requester } = await createUser(t.db, { role: 'admin' });
      const row = await request(requester.id);
      await expect(
        t.db.delete(approvalRequests).where(eq(approvalRequests.id, row.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
    });
  });

  describe('start grants (migration 0031, #70, ADR-0071)', () => {
    const amountOf = (amount: bigint | null) => () => Promise.resolve(amount);
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const entriesOf = (userId: string) => ledgerOf(t.db, userId);

    async function numbersOf(grantId: string) {
      return t.db
        .select()
        .from(startGrantNumbers)
        .where(eq(startGrantNumbers.grantId, grantId))
        .orderBy(startGrantNumbers.createdAt, startGrantNumbers.source);
    }

    /** `recordStartGrant` in a transaction of its own, for an account with a 본인확인 record. */
    async function record(userId: string, phoneHash: string) {
      await createPhoneVerification(t.db, { userId }).catch(() => undefined);
      return t.db.transaction((tx) => recordStartGrant(tx, userId, phoneHash));
    }

    /** An operator's record of another number for the account's grant (docs/OPERATIONS.md). */
    async function recordOperatorNumber(grantId: string, phoneHash: string) {
      const [row] = await t.db
        .insert(startGrantNumbers)
        .values({ grantId, phoneHash, source: 'operator' })
        .returning();
      return row!;
    }

    it('records one grant per account, holding its number; a number counts for one grant', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      const hash = randomPhoneHash();
      const first = await record(a.id, hash);
      expect(first.outcome).toBe('recorded');
      if (first.outcome !== 'recorded') throw new Error('not recorded');
      const [grant] = await t.db.select().from(startGrants);
      expect(grant).toMatchObject({
        id: first.grantId,
        userId: a.id,
        amountCoin: null,
        ledgerEntryId: null,
        grantedAt: null,
        cancelledAt: null,
      });
      expect(await numbersOf(first.grantId)).toEqual([
        expect.objectContaining({ phoneHash: hash, source: 'grant', releasedAt: null }),
      ]);
      // Again for the same account, with another number now (an operator changed it): its grant.
      expect(await record(a.id, randomPhoneHash())).toEqual({
        outcome: 'existing',
        grantId: first.grantId,
      });
      // The same number for another account (a re-signup after a withdrawal): nothing recorded.
      expect(await record(b.id, hash)).toEqual({ outcome: 'number_already_used' });
      expect(await t.db.select().from(startGrants)).toEqual([grant]);
      expect(await t.db.select().from(startGrantNumbers)).toHaveLength(1);
    });

    it('holds the rules in the constraints: per account, per live number, per grant', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      const hash = randomPhoneHash();
      const grant = await createStartGrant(t.db, { userId: a.id, phoneHash: hash });
      const other = await createStartGrant(t.db, { userId: b.id });
      const violates =
        (constraint: string, state = '23505') =>
        (e: unknown) =>
          sqlState(e) === state && sqlConstraint(e) === constraint;
      // A second grant for the account.
      await expect(
        t.db.transaction(async (tx) => {
          const [row] = await tx.insert(startGrants).values({ userId: a.id }).returning();
          await tx
            .insert(startGrantNumbers)
            .values({ grantId: row!.id, phoneHash: randomPhoneHash(), source: 'grant' });
        }),
      ).rejects.toSatisfy(violates('start_grants_user_id_unique'));
      // The number held by another grant, whatever the source.
      for (const source of ['operator', 'grant'] as const) {
        await expect(
          t.db.insert(startGrantNumbers).values({ grantId: other.id, phoneHash: hash, source }),
        ).rejects.toSatisfy(violates('start_grant_numbers_phone_hash_live_idx'));
      }
      // A second number of the grant's own kind; the same number twice for one grant.
      await expect(
        t.db
          .insert(startGrantNumbers)
          .values({ grantId: grant.id, phoneHash: randomPhoneHash(), source: 'grant' }),
      ).rejects.toSatisfy(violates('start_grant_numbers_grant_id_source_grant_idx'));
      await expect(
        t.db
          .insert(startGrantNumbers)
          .values({ grantId: grant.id, phoneHash: hash, source: 'operator' }),
      ).rejects.toSatisfy(violates('start_grant_numbers_grant_id_phone_hash_pk'));
      // A hash is 64 lower-case hex characters, never a number in clear; a source is one of two.
      for (const phoneHash of ['01012345678', 'A'.repeat(64), 'a'.repeat(63)]) {
        await expect(
          t.db
            .insert(startGrantNumbers)
            .values({ grantId: grant.id, phoneHash, source: 'operator' }),
        ).rejects.toSatisfy(violates('start_grant_numbers_phone_hash_check', '23514'));
      }
      await expect(
        t.db.execute(
          sql`INSERT INTO start_grant_numbers (phone_hash, grant_id, source) VALUES (${randomPhoneHash()}, ${grant.id}, 'member')`,
        ),
      ).rejects.toSatisfy(violates('start_grant_numbers_source_check', '23514'));
      // A grant recorded without its number is refused when its transaction commits.
      const { user: c } = await createUser(t.db);
      await expect(t.db.insert(startGrants).values({ userId: c.id })).rejects.toSatisfy(
        (e) => sqlState(e) === '23000' && /recorded without its number/.test(errorMessage(e)),
      );
      expect(await t.db.select().from(startGrants).where(eq(startGrants.userId, c.id))).toEqual([]);
    });

    it('records an operator number beside the grant: both count, and the grant is still one', async () => {
      const { user: a } = await createUser(t.db);
      const first = randomPhoneHash();
      const second = randomPhoneHash();
      const grant = await createStartGrant(t.db, {
        userId: a.id,
        phoneHash: first,
        amountCoin: 100n,
      });
      await recordOperatorNumber(grant.id, second);
      expect((await numbersOf(grant.id)).map((n) => [n.phoneHash, n.source])).toEqual([
        [first, 'grant'],
        [second, 'operator'],
      ]);
      // A later account on either number gets nothing; the account has one grant and one entry.
      for (const hash of [first, second]) {
        const { user: later } = await createUser(t.db);
        expect(await record(later.id, hash)).toEqual({ outcome: 'number_already_used' });
      }
      expect(await t.db.select().from(startGrants)).toEqual([grant]);
      expect((await entriesOf(a.id)).map((e) => e.type)).toEqual(['START_GRANT']);
    });

    it('records once when calls for one account, or for one number, come at the same time', async () => {
      const { user: a } = await createUser(t.db);
      await createPhoneVerification(t.db, { userId: a.id });
      const hash = randomPhoneHash();
      const same = await Promise.all(
        Array.from({ length: 4 }, () => t.db.transaction((tx) => recordStartGrant(tx, a.id, hash))),
      );
      expect(same.map((r) => r.outcome).sort()).toEqual([
        'existing',
        'existing',
        'existing',
        'recorded',
      ]);
      // Four accounts on one number at once (the constraint, not phone_verifications, decides).
      const accounts = await Promise.all(
        Array.from({ length: 4 }, async () => (await createUser(t.db)).user.id),
      );
      const shared = randomPhoneHash();
      const racing = await Promise.all(
        accounts.map((id) => t.db.transaction((tx) => recordStartGrant(tx, id, shared))),
      );
      expect(racing.map((r) => r.outcome).sort()).toEqual([
        'number_already_used',
        'number_already_used',
        'number_already_used',
        'recorded',
      ]);
      expect(await t.db.select().from(startGrants)).toHaveLength(2);
      expect(await t.db.select().from(startGrantNumbers)).toHaveLength(2);
    });

    it('pays a grant once: the balance, one START_GRANT entry and the row together', async () => {
      const { user: u } = await createUser(t.db);
      const grant = await createStartGrant(t.db, { userId: u.id });
      const first = await t.db.transaction((tx) => payStartGrant(tx, grant.id, amountOf(10_000n)));
      expect(first.outcome).toBe('granted');
      if (first.outcome !== 'granted') throw new Error('not granted');
      // A mint into the account's own ledger account (ADR-0107 결정 5), keyed by the grant.
      expect(first.ledgerEntry).toMatchObject({
        type: 'START_GRANT',
        amountCoin: 10_000n,
        fromAccountId: null,
        toAccountId: first.balance.accountId,
        toBalanceAfterCoin: 10_000n,
        marketId: null,
        refType: 'start_grant',
        refId: grant.id,
        idempotencyKey: grant.id,
        memo: null,
      });
      expect(first.balance.userId).toBe(u.id);
      expect(first.grant).toMatchObject({
        amountCoin: 10_000n,
        ledgerEntryId: first.ledgerEntry.id,
        grantedAt: first.ledgerEntry.createdAt,
        cancelledAt: null,
      });
      expect(first.balance.availableCoin).toBe(10_000n);
      // Again, with another amount: paid already, nothing written, the amount it got stays.
      const again = await t.db.transaction((tx) => payStartGrant(tx, grant.id, amountOf(5_000n)));
      expect(again).toEqual({ outcome: 'already_granted', grant: first.grant });
      expect((await entriesOf(u.id)).map((e) => [e.type, e.amountCoin])).toEqual([
        ['START_GRANT', 10_000n],
      ]);
    });

    it('leaves a grant pending while the amount is undecided, then pays the value set later', async () => {
      const { user: u } = await createUser(t.db);
      const grant = await createStartGrant(t.db, { userId: u.id });
      const waiting = await t.db.transaction((tx) => payStartGrant(tx, grant.id, amountOf(null)));
      expect(waiting).toEqual({ outcome: 'pending', grant });
      expect(await entriesOf(u.id)).toEqual([]);
      expect(await pendingStartGrantIds(t.db, 10)).toEqual([grant.id]);
      const paid = await t.db.transaction((tx) => payStartGrant(tx, grant.id, amountOf(3_000n)));
      expect(paid.outcome).toBe('granted');
      expect(await pendingStartGrantIds(t.db, 10)).toEqual([]);
    });

    it('pays once when two transactions pay one grant at the same time', async () => {
      const { user: u } = await createUser(t.db);
      const grant = await createStartGrant(t.db, { userId: u.id });
      const outcomes = await Promise.all(
        Array.from({ length: 4 }, () =>
          t.db.transaction((tx) => payStartGrant(tx, grant.id, amountOf(10_000n))),
        ),
      );
      expect(outcomes.map((o) => o.outcome).sort()).toEqual([
        'already_granted',
        'already_granted',
        'already_granted',
        'granted',
      ]);
      expect((await entriesOf(u.id)).map((e) => e.type)).toEqual(['START_GRANT']);
      const [balance] = await t.db.select().from(balances).where(eq(balances.userId, u.id));
      expect(balance!.availableCoin).toBe(10_000n);
    });

    it('lists pending grants oldest first, up to the limit, and no paid or cancelled one', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const { user: u } = await createUser(t.db);
        ids.push((await createStartGrant(t.db, { userId: u.id })).id);
      }
      const { user: paid } = await createUser(t.db);
      await createStartGrant(t.db, { userId: paid.id, amountCoin: 100n });
      const { user: withdrew } = await createUser(t.db);
      await createStartGrant(t.db, { userId: withdrew.id });
      await t.db.transaction((tx) => cancelStartGrant(tx, withdrew.id));
      expect(await pendingStartGrantIds(t.db, 10)).toEqual(ids);
      expect(await pendingStartGrantIds(t.db, 2)).toEqual(ids.slice(0, 2));
    });

    /** A START_GRANT-like event for `userId`, recorded through the write API (#116). */
    async function grantEntry(userId: string, overrides: Partial<LedgerEntryInput> = {}) {
      const done = await t.db.transaction((tx) =>
        recordLedgerEntry(tx, {
          type: 'START_GRANT',
          amountCoin: 100n,
          from: null,
          to: { kind: 'user', userId },
          refType: 'start_grant',
          refId: randomUUID(),
          idempotencyKey: randomUUID(),
          ...overrides,
        }),
      );
      return done.entry;
    }

    it('records a grant pending only, and pays it through the CHECKs: all three columns, a positive amount', async () => {
      const { user: u } = await createUser(t.db);
      // Another account's paid grant's entry: an entry id to name.
      await createUser(t.db, { balanceCoin: 100n });
      const [entry] = await t.db.select().from(ledgerEntries);
      // Inserted with anything paid or cancelled: refused by migration 0031's insert trigger,
      // before the CHECKs (a BEFORE ROW trigger runs first) — a payment is the checked UPDATE.
      const insertRefused = (e: unknown) =>
        sqlState(e) === '23000' && /must be inserted pending/.test(errorMessage(e));
      for (const values of [
        { amountCoin: 100n },
        { grantedAt: new Date() },
        { ledgerEntryId: entry!.id },
        { cancelledAt: new Date() },
        { amountCoin: 100n, grantedAt: new Date() },
        { amountCoin: 0n, grantedAt: new Date(), ledgerEntryId: entry!.id },
      ]) {
        await expect(
          t.db.insert(startGrants).values({ userId: u.id, ...values }),
        ).rejects.toSatisfy(insertRefused);
      }
      // The CHECKs, on the one way to pay: an UPDATE of the pending row.
      const pending = await createStartGrant(t.db, { userId: u.id });
      for (const set of [{ amountCoin: 100n }, { ledgerEntryId: entry!.id }]) {
        await expect(
          t.db.update(startGrants).set(set).where(eq(startGrants.id, pending.id)),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'start_grants_paid_check',
        );
      }
      // The amount's own CHECK, on the pending row: CHECKs run in name order, so it answers before
      // `start_grants_paid_check`, and the trigger looks for an entry only once `granted_at` is
      // set.
      for (const amountCoin of [0n, -5n]) {
        await expect(
          t.db.update(startGrants).set({ amountCoin }).where(eq(startGrants.id, pending.id)),
        ).rejects.toSatisfy(
          (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'start_grants_amount_coin_check',
        );
      }
      // A zero payment: no entry of 0 exists to pay it with (#116: an event moves a positive
      // amount), and the grant's trigger finds none — the amount's CHECK stands behind both.
      await expect(
        t.db.insert(ledgerEntries).values({
          type: 'START_GRANT',
          amountCoin: 0n,
          toAccountId: entry!.toAccountId,
          toBalanceAfterCoin: 100n,
          refType: 'start_grant',
          refId: pending.id,
          idempotencyKey: randomUUID(),
        }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'ledger_entries_amount_coin_check',
      );
      await expect(
        t.db
          .update(startGrants)
          .set({ amountCoin: 0n, ledgerEntryId: entry!.id, grantedAt: new Date() })
          .where(eq(startGrants.id, pending.id)),
      ).rejects.toSatisfy((e) => /is paid only by its own START_GRANT/.test(errorMessage(e)));
      // Paid and cancelled at once, by an entry that would pay it: the settled CHECK.
      const own = await grantEntry(u.id, { refId: pending.id });
      await expect(
        t.db
          .update(startGrants)
          .set({
            amountCoin: 100n,
            ledgerEntryId: own.id,
            grantedAt: new Date(),
            cancelledAt: new Date(),
          })
          .where(eq(startGrants.id, pending.id)),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23514' && sqlConstraint(e) === 'start_grants_settled_check',
      );
    });

    it('never takes a grant inserted paid, not even with an entry that would pay it', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db, { balanceCoin: 100n });
      const refused = (e: unknown) =>
        sqlState(e) === '23000' && /must be inserted pending/.test(errorMessage(e));
      // B's own START_GRANT of the same amount: the grant would say A got Coin B holds, and the
      // number would count as paid with no entry of A's — for good, as the app cannot fix it.
      const [adjust] = await entriesOf(b.id);
      await expect(
        t.db.insert(startGrants).values({
          userId: a.id,
          amountCoin: 100n,
          ledgerEntryId: adjust!.id,
          grantedAt: new Date(),
        }),
      ).rejects.toSatisfy(refused);
      // A's own START_GRANT entry naming the row to be: still refused, the row starts pending.
      const id = randomUUID();
      const own = await grantEntry(a.id, { refId: id });
      await expect(
        t.db.insert(startGrants).values({
          id,
          userId: a.id,
          amountCoin: 100n,
          ledgerEntryId: own.id,
          grantedAt: new Date(),
        }),
      ).rejects.toSatisfy(refused);
      expect(await t.db.select().from(startGrants).where(eq(startGrants.userId, a.id))).toEqual([]);
    });

    it('never rewrites a record, nor pays it with an entry that is not its own START_GRANT', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      const pending = await createStartGrant(t.db, { userId: a.id });
      const another = await createStartGrant(t.db, { userId: b.id, amountCoin: 700n });
      // Each refusal is matched by its own message, so a case cannot pass on another check's.
      const identityRefused = (e: unknown) =>
        sqlState(e) === '23000' &&
        /its account and recording time never change/.test(errorMessage(e));
      const notItsOwn = (e: unknown) =>
        sqlState(e) === '23000' && /is paid only by its own START_GRANT/.test(errorMessage(e));
      const paidRefused = (e: unknown) =>
        sqlState(e) === '23000' &&
        /was paid at .*: a paid grant never changes/.test(errorMessage(e));
      // The account and the time it was recorded never change.
      for (const set of [{ userId: b.id }, { createdAt: new Date(0) }]) {
        await expect(
          t.db.update(startGrants).set(set).where(eq(startGrants.id, pending.id)),
        ).rejects.toSatisfy(identityRefused);
      }

      // Paid by an entry that is this grant's own START_GRANT in every field but one: each
      // condition of the trigger's check, on its own (ledger_entry_id is UNIQUE, so one entry each).
      const entry = (values: Partial<LedgerEntryInput>) =>
        grantEntry(a.id, { amountCoin: 700n, refId: pending.id, ...values });
      const payWith = (ledgerEntryId: number) =>
        t.db
          .update(startGrants)
          .set({ amountCoin: 700n, ledgerEntryId, grantedAt: new Date() })
          .where(eq(startGrants.id, pending.id));
      const [adjust] = await entriesOf(b.id);
      const oneFieldOff: Partial<LedgerEntryInput>[] = [
        { to: { kind: 'user', userId: b.id } }, // another account's: A would get Coin B holds
        { type: 'DEPOSIT' }, // not a start grant (a mint into A's account all the same)
        { refType: 'payment' }, // pointing at something else
        { refId: another.id }, // another grant's
        { amountCoin: 50n }, // another amount
      ];
      for (const values of oneFieldOff) {
        await expect(payWith((await entry(values)).id)).rejects.toSatisfy(notItsOwn);
      }
      await expect(payWith(adjust!.id)).rejects.toSatisfy(notItsOwn);
      // The entry named is the one checked: with A's own START_GRANT entry in the ledger, naming
      // B's START_GRANT of the same amount is still refused…
      const own = await entry({});
      await expect(payWith(adjust!.id)).rejects.toSatisfy(notItsOwn);
      // …and naming its own pays it (the check is not blind).
      await payWith(own.id);

      // A paid grant never changes again: not back to pending (the next run would pay it a second
      // START_GRANT entry), not to another entry that passes every other check, not another
      // amount, and it is never cancelled (its numbers stay used).
      await expect(
        t.db
          .update(startGrants)
          .set({ amountCoin: null, ledgerEntryId: null, grantedAt: null })
          .where(eq(startGrants.id, pending.id)),
      ).rejects.toSatisfy(paidRefused);
      await expect(payWith((await entry({})).id)).rejects.toSatisfy(paidRefused);
      await expect(
        t.db.update(startGrants).set({ amountCoin: 200n }).where(eq(startGrants.id, pending.id)),
      ).rejects.toSatisfy(paidRefused);
      await expect(
        t.db
          .update(startGrants)
          .set({ amountCoin: null, ledgerEntryId: null, grantedAt: null, cancelledAt: new Date() })
          .where(eq(startGrants.id, pending.id)),
      ).rejects.toSatisfy(paidRefused);
      // No row is ever deleted by the app, pending or paid, nor any number.
      for (const id of [another.id, pending.id]) {
        await expect(t.db.delete(startGrants).where(eq(startGrants.id, id))).rejects.toSatisfy(
          (e) => sqlState(e) === '42501',
        );
        await expect(
          t.db.delete(startGrantNumbers).where(eq(startGrantNumbers.grantId, id)),
        ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      }
    });

    it('cancels a waiting grant and frees its numbers: the next account on the number is granted', async () => {
      const { user: a } = await createUser(t.db);
      const own = randomPhoneHash();
      const recorded = randomPhoneHash();
      const grant = await createStartGrant(t.db, { userId: a.id, phoneHash: own });
      await recordOperatorNumber(grant.id, recorded);
      // The withdrawal (#140): the 본인확인 record goes and the waiting grant is cancelled, in one
      // transaction.
      const result = await t.db.transaction(async (tx) => {
        await tx.delete(phoneVerifications).where(eq(phoneVerifications.userId, a.id));
        return cancelStartGrant(tx, a.id);
      });
      expect(result.outcome).toBe('cancelled');
      if (result.outcome !== 'cancelled') throw new Error('not cancelled');
      expect(result.grant).toMatchObject({ id: grant.id, cancelledAt: expect.any(Date) as Date });
      expect(result.grant.grantedAt).toBeNull();
      // Every number it held is released at the cancellation's instant, and kept as history.
      expect(result.released.map((n) => [n.phoneHash, n.releasedAt])).toEqual([
        [own, result.grant.cancelledAt],
        [recorded, result.grant.cancelledAt],
      ]);
      expect(await numbersOf(grant.id)).toEqual(result.released);
      // Never paid now, by any payer, whatever the amount; not pending any more.
      const paid = await t.db.transaction((tx) => payStartGrant(tx, grant.id, amountOf(10_000n)));
      expect(paid).toEqual({ outcome: 'cancelled', grant: result.grant });
      expect(await pendingStartGrantIds(t.db, 10)).toEqual([]);
      expect(await entriesOf(a.id)).toEqual([]);
      // Again: nothing more.
      expect(await t.db.transaction((tx) => cancelStartGrant(tx, a.id))).toEqual({
        outcome: 'already_cancelled',
        grant: result.grant,
      });

      // The next account that verifies either number records its own grant, and is paid.
      for (const hash of [own, recorded]) {
        const { user: next } = await createUser(t.db);
        const again = await record(next.id, hash);
        expect(again.outcome).toBe('recorded');
        if (again.outcome !== 'recorded') throw new Error('not recorded');
        const pay = await t.db.transaction((tx) =>
          payStartGrant(tx, again.grantId, amountOf(10_000n)),
        );
        expect(pay.outcome).toBe('granted');
        expect((await entriesOf(next.id)).map((e) => [e.type, e.amountCoin])).toEqual([
          ['START_GRANT', 10_000n],
        ]);
      }
      // The cancelled grant stays, with its released numbers.
      expect(await t.db.select().from(startGrants).where(eq(startGrants.id, grant.id))).toEqual([
        result.grant,
      ]);
    });

    it('cancels nothing that was paid, nor an account with no grant; a cancelled grant never changes', async () => {
      const { user: paid } = await createUser(t.db);
      const hash = randomPhoneHash();
      const grant = await createStartGrant(t.db, {
        userId: paid.id,
        phoneHash: hash,
        amountCoin: 100n,
      });
      expect(await t.db.transaction((tx) => cancelStartGrant(tx, paid.id))).toEqual({
        outcome: 'granted',
        grant,
      });
      // Still paid, its number still used: the next account on it gets nothing.
      expect(await t.db.select().from(startGrants)).toEqual([grant]);
      const { user: next } = await createUser(t.db);
      expect(await record(next.id, hash)).toEqual({ outcome: 'number_already_used' });
      const { user: none } = await createUser(t.db);
      expect(await t.db.transaction((tx) => cancelStartGrant(tx, none.id))).toEqual({
        outcome: 'none',
      });

      // A cancelled grant: not paid, not back to pending, its time never moved.
      const { user: gone } = await createUser(t.db);
      const waiting = await createStartGrant(t.db, { userId: gone.id });
      await t.db.transaction((tx) => cancelStartGrant(tx, gone.id));
      const cancelledRefused = (e: unknown) =>
        sqlState(e) === '23000' &&
        /was cancelled at .*: a cancelled grant never changes/.test(errorMessage(e));
      for (const set of [{ cancelledAt: null }, { cancelledAt: new Date(0) }]) {
        await expect(
          t.db.update(startGrants).set(set).where(eq(startGrants.id, waiting.id)),
        ).rejects.toSatisfy(cancelledRefused);
      }
    });

    it('keeps a number record to its release by its own grant’s cancellation', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      const grant = await createStartGrant(t.db, { userId: a.id });
      const [number] = await numbersOf(grant.id);
      const where = and(
        eq(startGrantNumbers.grantId, grant.id),
        eq(startGrantNumbers.phoneHash, number!.phoneHash),
      );
      const other = await createStartGrant(t.db, { userId: b.id });
      const fixed = (e: unknown) =>
        sqlState(e) === '23000' &&
        /its number, grant, source and recording time never change/.test(errorMessage(e));
      for (const set of [
        { phoneHash: randomPhoneHash() },
        { grantId: other.id },
        { source: 'operator' as const },
        { createdAt: new Date(0) },
      ]) {
        await expect(t.db.update(startGrantNumbers).set(set).where(where)).rejects.toSatisfy(fixed);
      }
      // Released only by the grant's cancellation, never by hand while the grant stands.
      await expect(
        t.db.update(startGrantNumbers).set({ releasedAt: new Date() }).where(where),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23000' &&
          /released only by the grant's cancellation/.test(errorMessage(e)),
      );
      // Inserted held only.
      await expect(
        t.db.insert(startGrantNumbers).values({
          grantId: grant.id,
          phoneHash: randomPhoneHash(),
          source: 'operator',
          releasedAt: new Date(),
        }),
      ).rejects.toSatisfy(
        (e) => sqlState(e) === '23000' && /must be inserted held/.test(errorMessage(e)),
      );
      // A cancelled grant records no number, and its released rows never change again.
      await t.db.transaction((tx) => cancelStartGrant(tx, a.id));
      await expect(recordOperatorNumber(grant.id, randomPhoneHash())).rejects.toSatisfy(
        (e) => sqlState(e) === '23000' && /it records no number/.test(errorMessage(e)),
      );
      await expect(
        t.db.update(startGrantNumbers).set({ releasedAt: null }).where(where),
      ).rejects.toSatisfy(
        (e) =>
          sqlState(e) === '23000' &&
          /was released at .*: a released number never changes/.test(errorMessage(e)),
      );
    });

    it('cancels or pays, never both, when a withdrawal and a payment meet', async () => {
      // The withdrawal first: the payment waits on the 본인확인 record, then finds it cancelled.
      const { user: a } = await createUser(t.db);
      const first = await createStartGrant(t.db, { userId: a.id });
      let resume!: () => void;
      const held = new Promise<void>((resolve) => (resume = resolve));
      let entered!: () => void;
      const inside = new Promise<void>((resolve) => (entered = resolve));
      const withdrawal = t.db.transaction(async (tx) => {
        expect((await cancelStartGrant(tx, a.id)).outcome).toBe('cancelled');
        await tx.delete(phoneVerifications).where(eq(phoneVerifications.userId, a.id));
        entered();
        await held;
      });
      await inside;
      let paidAt: number | undefined;
      const payment = t.db
        .transaction((tx) => payStartGrant(tx, first.id, amountOf(10_000n)))
        .finally(() => (paidAt = Date.now()));
      await pause(150);
      expect(paidAt).toBeUndefined();
      resume();
      await withdrawal;
      expect((await payment).outcome).toBe('cancelled');
      expect(await entriesOf(a.id)).toEqual([]);

      // The payment first: the withdrawal's cancellation waits, then finds it paid.
      const { user: b } = await createUser(t.db);
      const second = await createStartGrant(t.db, { userId: b.id });
      let release!: () => void;
      const paying = new Promise<void>((resolve) => (release = resolve));
      let paid!: () => void;
      const didPay = new Promise<void>((resolve) => (paid = resolve));
      const payer = t.db.transaction(async (tx) => {
        expect((await payStartGrant(tx, second.id, amountOf(10_000n))).outcome).toBe('granted');
        paid();
        await paying;
      });
      await didPay;
      let cancelledAt: number | undefined;
      const cancel = t.db
        .transaction((tx) => cancelStartGrant(tx, b.id))
        .finally(() => (cancelledAt = Date.now()));
      await pause(150);
      expect(cancelledAt).toBeUndefined();
      release();
      await payer;
      expect((await cancel).outcome).toBe('granted');
      expect((await entriesOf(b.id)).map((e) => e.type)).toEqual(['START_GRANT']);

      // Two withdrawals' cancellations of one grant: one cancels.
      const { user: c } = await createUser(t.db);
      await createStartGrant(t.db, { userId: c.id });
      const both = await Promise.all([
        t.db.transaction((tx) => cancelStartGrant(tx, c.id)),
        t.db.transaction((tx) => cancelStartGrant(tx, c.id)),
      ]);
      expect(both.map((r) => r.outcome).sort()).toEqual(['already_cancelled', 'cancelled']);
    });

    /** A gate one transaction waits at until the test opens it. */
    function gate() {
      let open!: () => void;
      const opened = new Promise<void>((resolve) => (open = resolve));
      return { open, opened };
    }

    /**
     * How each of two meeting transactions ended: 'ok', or the SQLSTATE it failed with — 40P01 is
     * Postgres breaking a deadlock by aborting one of them (after deadlock_timeout, 1s).
     */
    async function endings(...steps: Promise<unknown>[]): Promise<string[]> {
      const settled = await Promise.allSettled(steps);
      return settled.map((r) =>
        r.status === 'fulfilled' ? 'ok' : (sqlState(r.reason) ?? errorMessage(r.reason)),
      );
    }

    it('takes the 본인확인 record before the grant, so a withdrawal and a payment never deadlock', async () => {
      // A withdrawal that cancels, then deletes the record (as #140 may, and the API tests do): the
      // payment waits on the record the cancellation holds. Were the cancellation not to take the
      // record first, the payment would hold it (KEY SHARE) waiting on the grant, and the
      // withdrawal's DELETE would wait on the payment: a deadlock.
      const { user: a } = await createUser(t.db);
      const first = await createStartGrant(t.db, { userId: a.id });
      const cancelled = gate();
      const deleteRecord = gate();
      const withdrawal = t.db.transaction(async (tx) => {
        expect((await cancelStartGrant(tx, a.id)).outcome).toBe('cancelled');
        cancelled.open();
        await deleteRecord.opened;
        await tx.delete(phoneVerifications).where(eq(phoneVerifications.userId, a.id));
      });
      await cancelled.opened;
      let paidAt: number | undefined;
      const payment = t.db
        .transaction((tx) => payStartGrant(tx, first.id, amountOf(10_000n)))
        .finally(() => (paidAt = Date.now()));
      await pause(150);
      const waited = paidAt === undefined;
      deleteRecord.open();
      expect(await endings(withdrawal, payment)).toEqual(['ok', 'ok']);
      expect(waited).toBe(true);
      expect((await payment).outcome).toBe('cancelled');
      expect(await entriesOf(a.id)).toEqual([]);

      // A withdrawal that takes the record before anything else: the payment waits on the record,
      // not on the grant. Were the payment to lock the grant first (the first commit's order), the
      // cancellation would wait on the grant while the payment waits on the record: a deadlock.
      const { user: b } = await createUser(t.db);
      const second = await createStartGrant(t.db, { userId: b.id });
      const locked = gate();
      const cancel = gate();
      const withdrawing = t.db.transaction(async (tx) => {
        await tx
          .select({ held: sql`1` })
          .from(phoneVerifications)
          .where(eq(phoneVerifications.userId, b.id))
          .for('update');
        locked.open();
        await cancel.opened;
        expect((await cancelStartGrant(tx, b.id)).outcome).toBe('cancelled');
        await tx.delete(phoneVerifications).where(eq(phoneVerifications.userId, b.id));
      });
      await locked.opened;
      let payingDoneAt: number | undefined;
      const paying = t.db
        .transaction((tx) => payStartGrant(tx, second.id, amountOf(10_000n)))
        .finally(() => (payingDoneAt = Date.now()));
      await pause(150);
      const blocked = payingDoneAt === undefined;
      cancel.open();
      expect(await endings(withdrawing, paying)).toEqual(['ok', 'ok']);
      expect(blocked).toBe(true);
      expect((await paying).outcome).toBe('cancelled');
      expect(await entriesOf(b.id)).toEqual([]);
    });

    it('orders an operator number and a cancellation of its grant: refused after, released if before', async () => {
      // An insert of its own (not OPERATOR_PHONE_CHANGE_SQL, whose UPDATE of the 본인확인 record
      // waits for the cancellation there already): the start_held trigger reads the grant FOR
      // SHARE, so it waits for the cancellation's commit and then sees it. Without that it would
      // read the grant as pending, and the release, which cannot see the uncommitted row, would
      // leave a live number on a cancelled grant — held for good (answer 2 frees it).
      const { user: a } = await createUser(t.db);
      const grant = await createStartGrant(t.db, { userId: a.id });
      const cancelled = gate();
      const commit = gate();
      const withdrawal = t.db.transaction(async (tx) => {
        expect((await cancelStartGrant(tx, a.id)).outcome).toBe('cancelled');
        cancelled.open();
        await commit.opened;
      });
      await cancelled.opened;
      const late = randomPhoneHash();
      let insertedAt: number | undefined;
      const inserting = recordOperatorNumber(grant.id, late).finally(
        () => (insertedAt = Date.now()),
      );
      await pause(150);
      const waited = insertedAt === undefined;
      commit.open();
      const [ended, refused] = await Promise.allSettled([withdrawal, inserting]);
      expect(ended.status).toBe('fulfilled');
      expect(refused.status).toBe('rejected');
      expect(
        refused.status === 'rejected' &&
          sqlState(refused.reason) === '23000' &&
          /it records no number/.test(errorMessage(refused.reason)),
      ).toBe(true);
      expect(waited).toBe(true);
      expect((await numbersOf(grant.id)).map((n) => [n.source, n.releasedAt !== null])).toEqual([
        ['grant', true],
      ]);

      // The operator's insert first, still open: the cancellation waits for it, then releases it
      // with the grant's own number, at the same instant.
      const { user: b } = await createUser(t.db);
      const other = await createStartGrant(t.db, { userId: b.id });
      const early = randomPhoneHash();
      const inserted = gate();
      const end = gate();
      const operator = t.db.transaction(async (tx) => {
        await tx
          .insert(startGrantNumbers)
          .values({ grantId: other.id, phoneHash: early, source: 'operator' });
        inserted.open();
        await end.opened;
      });
      await inserted.opened;
      let cancelledAt: number | undefined;
      const cancelling = t.db
        .transaction((tx) => cancelStartGrant(tx, b.id))
        .finally(() => (cancelledAt = Date.now()));
      await pause(150);
      const held = cancelledAt === undefined;
      end.open();
      expect(await endings(operator, cancelling)).toEqual(['ok', 'ok']);
      expect(held).toBe(true);
      const result = await cancelling;
      if (result.outcome !== 'cancelled') throw new Error(`not cancelled: ${result.outcome}`);
      expect(result.released.map((n) => [n.source, n.phoneHash, n.releasedAt])).toEqual([
        ['grant', expect.any(String), result.grant.cancelledAt],
        ['operator', early, result.grant.cancelledAt],
      ]);
      expect(
        await t.db
          .select()
          .from(startGrantNumbers)
          .where(and(eq(startGrantNumbers.phoneHash, early), isNull(startGrantNumbers.releasedAt))),
      ).toEqual([]);
    });

    it('frees a number to one new account, and only once the cancellation commits', async () => {
      /**
       * A withdrawal that cancels the grant holding `hash` and waits before it ends, with
       * `accounts` recording their grants on that number meanwhile: they wait on the number's
       * row until the withdrawal commits or rolls back (the live UNIQUE decides, not a read).
       */
      async function meet(hash: string, end: 'commit' | 'rollback', accounts: string[]) {
        const [owner] = await t.db
          .select({ userId: startGrants.userId })
          .from(startGrants)
          .innerJoin(startGrantNumbers, eq(startGrantNumbers.grantId, startGrants.id))
          .where(and(eq(startGrantNumbers.phoneHash, hash), isNull(startGrantNumbers.releasedAt)));
        let resume!: () => void;
        const held = new Promise<void>((resolve) => (resume = resolve));
        let entered!: () => void;
        const inside = new Promise<void>((resolve) => (entered = resolve));
        const rolledBack = new Error('the withdrawal failed');
        const withdrawal = t.db
          .transaction(async (tx) => {
            expect((await cancelStartGrant(tx, owner!.userId)).outcome).toBe('cancelled');
            entered();
            await held;
            if (end === 'rollback') throw rolledBack;
          })
          .catch((error: unknown) => {
            if (error !== rolledBack) throw error;
          });
        await inside;
        let recordedAt: number | undefined;
        const racing = Promise.all(
          accounts.map((id) => t.db.transaction((tx) => recordStartGrant(tx, id, hash))),
        ).finally(() => (recordedAt = Date.now()));
        await pause(150);
        expect(recordedAt).toBeUndefined();
        resume();
        await withdrawal;
        return (await racing).map((r) => r.outcome).sort();
      }
      const newAccounts = async (n: number) => {
        const ids: string[] = [];
        for (let i = 0; i < n; i += 1) {
          const { user } = await createUser(t.db);
          await createPhoneVerification(t.db, { userId: user.id });
          ids.push(user.id);
        }
        return ids;
      };

      // Committed: of three accounts on the number at once, one records its grant.
      const { user: a } = await createUser(t.db);
      const freed = randomPhoneHash();
      await createStartGrant(t.db, { userId: a.id, phoneHash: freed });
      expect(await meet(freed, 'commit', await newAccounts(3))).toEqual([
        'number_already_used',
        'number_already_used',
        'recorded',
      ]);
      const live = await t.db
        .select({ grantId: startGrantNumbers.grantId })
        .from(startGrantNumbers)
        .where(and(eq(startGrantNumbers.phoneHash, freed), isNull(startGrantNumbers.releasedAt)));
      expect(live).toHaveLength(1);

      // Rolled back: the grant still waits and holds the number, so the account gets nothing.
      const { user: b } = await createUser(t.db);
      const kept = randomPhoneHash();
      const grant = await createStartGrant(t.db, { userId: b.id, phoneHash: kept });
      expect(await meet(kept, 'rollback', await newAccounts(1))).toEqual(['number_already_used']);
      expect(await t.db.select().from(startGrants).where(eq(startGrants.id, grant.id))).toEqual([
        grant,
      ]);
      expect((await numbersOf(grant.id)).map((n) => n.releasedAt)).toEqual([null]);
    });

    it('pays nothing to a grant whose account lost its 본인확인 record by hand, and scans past it', async () => {
      const { user: gone } = await createUser(t.db);
      const { user: kept } = await createUser(t.db);
      const left = await createStartGrant(t.db, { userId: gone.id });
      const waiting = await createStartGrant(t.db, { userId: kept.id });
      // The record deleted with no cancellation (not a withdrawal, which cancels too).
      await t.db.delete(phoneVerifications).where(eq(phoneVerifications.userId, gone.id));
      // Out of the scan, though it is the oldest: it would sort first for good otherwise.
      expect(await pendingStartGrantIds(t.db, 1)).toEqual([waiting.id]);
      const result = await t.db.transaction((tx) => payStartGrant(tx, left.id, amountOf(10_000n)));
      expect(result).toEqual({ outcome: 'unverified', grant: left });
      expect(await entriesOf(gone.id)).toEqual([]);
      const [balance] = await t.db.select().from(balances).where(eq(balances.userId, gone.id));
      expect(balance!.availableCoin).toBe(0n);
      // Still pending, still holding its number.
      expect(await t.db.select().from(startGrants).where(eq(startGrants.id, left.id))).toEqual([
        left,
      ]);
      expect((await numbersOf(left.id)).map((n) => n.releasedAt)).toEqual([null]);
    });

    it('holds the 본인확인 record while it pays, so a withdrawal cannot delete it meanwhile', async () => {
      const { user: u } = await createUser(t.db);
      const grant = await createStartGrant(t.db, { userId: u.id });
      await t.db.transaction(async (tx) => {
        expect((await payStartGrant(tx, grant.id, amountOf(100n))).outcome).toBe('granted');
        await expect(
          t.db.transaction(async (other) => {
            await other.execute(sql`SET LOCAL lock_timeout = '200ms'`);
            await other.delete(phoneVerifications).where(eq(phoneVerifications.userId, u.id));
          }),
        ).rejects.toSatisfy((e) => sqlState(e) === '55P03');
        // The member's own edit of the real name is not held up (FOR KEY SHARE, not FOR SHARE).
        await t.db.transaction(async (other) => {
          await other.execute(sql`SET LOCAL lock_timeout = '200ms'`);
          await other
            .update(phoneVerifications)
            .set({ realName: '김철수' })
            .where(eq(phoneVerifications.userId, u.id));
        });
      });
    });

    it('keeps the record of a number when the number itself is deleted (#140, #57-18)', async () => {
      const { user: u } = await createUser(t.db);
      await createPhoneVerification(t.db, { userId: u.id, phone: '01055556666' });
      const grant = await createStartGrant(t.db, { userId: u.id, amountCoin: 100n });
      const numbers = await numbersOf(grant.id);
      // What a withdrawal will do to the number (#140): delete the verification row.
      await t.db.delete(phoneVerifications).where(eq(phoneVerifications.userId, u.id));
      expect(await t.db.select().from(startGrants)).toEqual([grant]);
      expect(await numbersOf(grant.id)).toEqual(numbers);
    });

    it('says whether ANOTHER account’s grant holds a number, never the asking account’s own', async () => {
      const { user: a } = await createUser(t.db);
      const { user: b } = await createUser(t.db);
      const { user: c } = await createUser(t.db);
      const hash = randomPhoneHash();
      // Nobody's grant holds it yet.
      expect(await startGrantHoldsNumber(t.db, hash, a.id)).toBe(false);
      await createStartGrant(t.db, { userId: a.id, phoneHash: hash });
      // A's own grant is not "the number went elsewhere" (a `GET /me` overlapping A's nickname
      // step can meet it, ADR-0072); to every other account it is.
      expect(await startGrantHoldsNumber(t.db, hash, a.id)).toBe(false);
      expect(await startGrantHoldsNumber(t.db, hash, b.id)).toBe(true);
      // Another number's grant says nothing of this one.
      await createStartGrant(t.db, { userId: c.id });
      expect(await startGrantHoldsNumber(t.db, randomPhoneHash(), b.id)).toBe(false);
      // A's grant cancelled while it waited (its withdrawal, owner decision 2026-10-18): the number
      // is released, free for the next account, and held by nobody's grant.
      await t.db.transaction((tx) => cancelStartGrant(tx, a.id));
      expect(await startGrantHoldsNumber(t.db, hash, b.id)).toBe(false);
    });
  });

  describe('notifications (migration 0078, #53)', () => {
    /** The refusal a guard raises: its SQLSTATE, the constraint it names and its message. */
    async function refusedBy(write: Promise<unknown>) {
      const error = await write.then(
        () => undefined,
        (caught: unknown) => caught,
      );
      return {
        state: sqlState(error),
        constraint: sqlConstraint(error),
        message: errorMessage(error),
      };
    }

    /** A notification row as a raw writer would insert it: the shape the database holds. */
    const raw = (
      userId: string,
      slug: string,
      change: Partial<typeof notifications.$inferInsert> = {},
    ): typeof notifications.$inferInsert => ({
      userId,
      type: 'test_notice',
      category: 'market',
      params: { label: 'x' },
      target: { kind: 'market', slug },
      occurredAt: new Date(),
      ...change,
    });

    const inboxOf = async (userId: string) =>
      t.db.select().from(notificationInboxes).where(eq(notificationInboxes.userId, userId));

    /** A member with one notification and its key, and the notification's row. */
    async function notified() {
      const { user: member } = await createUser(t.db);
      const market = await createMarket(t.db);
      const outcome = await createTestNotification(t.db, { userId: member.id, slug: market.slug });
      if (outcome.kind !== 'created') throw new Error(`expected created, got ${outcome.kind}`);
      const [row] = await t.db.select().from(notifications).where(eq(notifications.id, outcome.id));
      return { member, market, row: row! };
    }

    /** Runs `work` as the migration role (the table owner), whose writes only the triggers hold. */
    async function asOwner<T>(work: (owner: ReturnType<typeof createDb>) => Promise<T>) {
      const owner = createDb(testDbUrls()!.migrateUrl, { max: 1 });
      try {
        return await work(owner);
      } finally {
        await closeDb(owner);
      }
    }

    it('makes every person’s account with its inbox, and the 운영 마켓메이커 with none (53-5)', async () => {
      const { user: member } = await createUser(t.db);
      const { user: admin } = await createUser(t.db, { role: 'admin' });
      const marketMaker = await createMarketMakerAccount(t.db);
      // Every category on (#56, 52-21 '처음엔 켜짐'): the off-list starts empty.
      expect(await inboxOf(member.id)).toEqual([
        { userId: member.id, createdAt: expect.any(Date) as unknown, categoriesOff: [] },
      ]);
      expect(await inboxOf(admin.id)).toHaveLength(1);
      expect(await inboxOf(marketMaker)).toEqual([]);
      // The trigger opens it with the profile, in the account's own transaction.
      const [profile] = await t.db.select().from(profiles).where(eq(profiles.userId, member.id));
      expect((await inboxOf(member.id))[0]!.createdAt.getTime()).toBe(profile!.createdAt.getTime());
    });

    it('refuses a closed account an inbox and takes one for an open account without one (53-5)', async () => {
      const { user: closed } = await createUser(t.db);
      await closeAccount(t.db, closed.id);
      expect(await inboxOf(closed.id)).toEqual([]);
      expect(
        await refusedBy(t.db.insert(notificationInboxes).values({ userId: closed.id })),
      ).toMatchObject({
        state: '23000',
        constraint: 'notification_inboxes_open_account',
        message: expect.stringContaining('notification_inboxes takes no row of it') as unknown,
      });
      const { user: open } = await createUser(t.db);
      await t.db.delete(notificationInboxes).where(eq(notificationInboxes.userId, open.id));
      await t.db.insert(notificationInboxes).values({ userId: open.id });
      expect(await inboxOf(open.id)).toHaveLength(1);
      // An account that is not there meets the foreign key.
      expect(
        await refusal(t.db.insert(notificationInboxes).values({ userId: 'no-such-account' })),
      ).toEqual({ state: '23503', constraint: 'notification_inboxes_user_id_user_id_fk' });
      // A notification needs the inbox: none for the closed account, whoever writes.
      const market = await createMarket(t.db);
      expect(await refusal(t.db.insert(notifications).values(raw(closed.id, market.slug)))).toEqual(
        {
          state: '23503',
          constraint: 'notifications_user_id_notification_inboxes_user_id_fk',
        },
      );
    });

    it('holds a notification and a key to their shapes (the CHECKs)', async () => {
      const { member, market, row } = await notified();
      const bad: [Partial<typeof notifications.$inferInsert>, string][] = [
        [{ type: 'Bad-Type' }, 'notifications_type_check'],
        [{ type: 'a' }, 'notifications_type_check'],
        [{ type: '1st_type' }, 'notifications_type_check'],
        [{ category: 'email' }, 'notifications_category_check'],
        [{ params: ['x'] as never }, 'notifications_params_check'],
        [{ params: 'x' as never }, 'notifications_params_check'],
        [{ target: { slug: market.slug } as never }, 'notifications_target_check'],
        [{ target: { kind: 1, slug: market.slug } as never }, 'notifications_target_check'],
        [{ target: [] as never }, 'notifications_target_check'],
        [{ mergeKey: 'has space' }, 'notifications_merge_key_check'],
        [{ mergeKey: '' }, 'notifications_merge_key_check'],
        [{ eventCount: 0 }, 'notifications_event_count_check'],
      ];
      for (const [change, constraint] of bad) {
        expect(
          await refusal(t.db.insert(notifications).values(raw(member.id, market.slug, change))),
          JSON.stringify(change),
        ).toEqual({ state: '23514', constraint });
      }
      // A type the shape takes, though no list holds it: the write path holds the list.
      await t.db.insert(notifications).values(raw(member.id, market.slug, { type: 'any_shape_9' }));
      const key = { userId: member.id, type: row.type, eventKey: 'e-2', notificationId: row.id };
      for (const [change, constraint] of [
        [{ type: 'Bad' }, 'notification_keys_type_check'],
        [{ eventKey: 'has space' }, 'notification_keys_event_key_check'],
        [{ eventKey: 'x/y' }, 'notification_keys_event_key_check'],
      ] as const) {
        expect(
          await refusal(t.db.insert(notificationKeys).values({ ...key, ...change })),
          JSON.stringify(change),
        ).toEqual({ state: '23514', constraint });
      }
      // One key per member, type and event (53-4).
      const [first] = await t.db
        .select()
        .from(notificationKeys)
        .where(eq(notificationKeys.notificationId, row.id));
      expect(await refusal(t.db.insert(notificationKeys).values(first!))).toEqual({
        state: '23505',
        constraint: 'notification_keys_user_id_type_event_key_pk',
      });
    });

    it('keeps a key to its notification’s account and type, and cascades inbox → notifications → keys', async () => {
      const { member, market, row } = await notified();
      const { user: other } = await createUser(t.db);
      for (const change of [{ userId: other.id }, { type: 'test_merged_notice' }]) {
        expect(
          await refusal(
            t.db.insert(notificationKeys).values({
              userId: member.id,
              type: row.type,
              eventKey: 'mismatch',
              notificationId: row.id,
              ...change,
            }),
          ),
          JSON.stringify(change),
        ).toEqual({ state: '23503', constraint: 'notification_keys_notification_fk' });
      }
      expect(
        await deleteActions(
          t.db,
          'notification_inboxes_user_id_user_id_fk',
          'notifications_user_id_notification_inboxes_user_id_fk',
          'notification_keys_notification_fk',
        ),
      ).toEqual({
        notification_inboxes_user_id_user_id_fk: 'c',
        notifications_user_id_notification_inboxes_user_id_fk: 'c',
        notification_keys_notification_fk: 'c',
      });
      // A notification deleted (the retention) takes its keys; the inbox (the closure) takes all.
      await createTestNotification(t.db, { userId: member.id, slug: market.slug });
      await t.db.delete(notifications).where(eq(notifications.id, row.id));
      expect(
        await t.db
          .select()
          .from(notificationKeys)
          .where(eq(notificationKeys.notificationId, row.id)),
      ).toEqual([]);
      expect(
        await t.db.select().from(notificationKeys).where(eq(notificationKeys.userId, member.id)),
      ).toHaveLength(1);
      await t.db.delete(notificationInboxes).where(eq(notificationInboxes.userId, member.id));
      expect(
        await t.db.select().from(notifications).where(eq(notifications.userId, member.id)),
      ).toEqual([]);
      expect(
        await t.db.select().from(notificationKeys).where(eq(notificationKeys.userId, member.id)),
      ).toEqual([]);
    });

    it('holds one unread merge target per account, type and merge key; a read one is none', async () => {
      const { user: member } = await createUser(t.db);
      const market = await createMarket(t.db);
      const target = raw(member.id, market.slug, { type: 'test_merged_notice', mergeKey: 'o-1' });
      const [first] = await t.db.insert(notifications).values(target).returning();
      expect(await refusal(t.db.insert(notifications).values(target))).toEqual({
        state: '23505',
        constraint: 'notifications_merge_target_uidx',
      });
      // Another key, another type, or no key at all is another row.
      await t.db.insert(notifications).values({ ...target, mergeKey: 'o-2' });
      await t.db.insert(notifications).values({ ...target, type: 'other_type' });
      await t.db.insert(notifications).values({ ...target, mergeKey: null });
      await t.db.insert(notifications).values({ ...target, mergeKey: null });
      // Once read, the next one of the key is a new unread row.
      await t.db
        .update(notifications)
        .set({ readAt: new Date() })
        .where(eq(notifications.id, first!.id));
      await t.db.insert(notifications).values(target);
    });

    describe('notifications_kept', () => {
      /** Updates notification `id` as buddha_app. */
      const update = (id: string, set: Partial<typeof notifications.$inferInsert>) =>
        t.db.update(notifications).set(set).where(eq(notifications.id, id));
      const kept = (message: string) => ({
        state: '23000',
        constraint: 'notifications_kept',
        message: expect.stringContaining(message) as unknown,
      });

      it('passes an unread merge — params, one more event, a later time — and a first read', async () => {
        const { row } = await notified();
        const later = new Date(row.occurredAt.getTime() + 60_000);
        await update(row.id, {
          params: { label: 'merged' },
          eventCount: sql`${notifications.eventCount} + 1` as never,
          occurredAt: later,
        });
        // The same time again, and a merge and a read in one statement, pass too.
        await update(row.id, { occurredAt: later, params: { label: 'merged twice' } });
        const readAt = new Date();
        await update(row.id, { params: { label: 'read' }, readAt });
        const [now] = await t.db.select().from(notifications).where(eq(notifications.id, row.id));
        expect(now).toMatchObject({
          params: { label: 'read' },
          eventCount: 2,
          occurredAt: later,
          readAt,
        });
      });

      it('keeps the first read: never back to unread, never moved (AC 5)', async () => {
        const { row } = await notified();
        const readAt = new Date();
        await update(row.id, { readAt });
        expect(await refusedBy(update(row.id, { readAt: null }))).toEqual(
          kept('its first read is kept'),
        );
        expect(
          await refusedBy(update(row.id, { readAt: new Date(readAt.getTime() + 1_000) })),
        ).toEqual(kept('its first read is kept'));
        // The same read time again changes nothing and passes.
        await update(row.id, { readAt });
      });

      it('takes no merged event into a read notification (52-6)', async () => {
        const { row } = await notified();
        await update(row.id, { readAt: new Date() });
        for (const set of [
          { params: { label: 'late' } },
          { eventCount: 2 },
          { occurredAt: new Date(row.occurredAt.getTime() + 1_000) },
        ]) {
          expect(await refusedBy(update(row.id, set)), JSON.stringify(set)).toEqual(
            kept('only an unread one takes a merged event'),
          );
        }
      });

      it('never lowers the event count', async () => {
        const { row } = await notified();
        await update(row.id, { eventCount: 3 });
        expect(await refusedBy(update(row.id, { eventCount: 2 }))).toEqual(
          kept('its event count never goes down'),
        );
      });

      it('never moves the 발생 시각 back (134-2)', async () => {
        const { row } = await notified();
        expect(
          await refusedBy(update(row.id, { occurredAt: new Date(row.occurredAt.getTime() - 1) })),
        ).toEqual(kept('its occurrence time never goes back'));
      });

      it('changes no other column, whoever writes: buddha_app has no privilege, the owner meets the trigger', async () => {
        const { member, row } = await notified();
        const { user: other } = await createUser(t.db);
        const changes: Partial<typeof notifications.$inferInsert>[] = [
          { id: randomUUID() },
          { userId: other.id },
          { type: 'other_type' },
          { category: 'trade' },
          { target: { kind: 'market', slug: 'another-market' } },
          { mergeKey: 'o-1' },
          { createdAt: new Date(row.createdAt.getTime() + 1) },
        ];
        for (const set of changes) {
          expect(
            (await refusal(update(row.id, set))).state,
            `buddha_app ${JSON.stringify(set)}`,
          ).toBe('42501');
        }
        await asOwner(async (owner) => {
          for (const set of changes) {
            expect(
              await refusedBy(
                owner.update(notifications).set(set).where(eq(notifications.id, row.id)),
              ),
              `owner ${JSON.stringify(set)}`,
            ).toEqual(kept('never change'));
          }
        });
        expect(
          (await t.db.select().from(notifications).where(eq(notifications.userId, member.id)))[0],
        ).toEqual(row);
      });
    });

    it('holds the 수신 설정 to the categories, no null among them (#56, migration 0079)', async () => {
      const { user: member } = await createUser(t.db);
      const where = eq(notificationInboxes.userId, member.id);
      const set = (value: SQL) =>
        t.db.update(notificationInboxes).set({ categoriesOff: value }).where(where);
      // Every subset of the four is a setting (52-21: each can be off, none is locked; #146's
      // 가격 변동 since migration 0085).
      for (let mask = 0; mask < 1 << NOTIFICATION_CATEGORIES.length; mask++) {
        const off = NOTIFICATION_CATEGORIES.filter((_, bit) => (mask & (1 << bit)) !== 0);
        await t.db.update(notificationInboxes).set({ categoriesOff: off }).where(where);
        expect((await inboxOf(member.id))[0]!.categoriesOff, off.join()).toEqual(off);
      }
      // No channel (#56 AC 9), no null, no unknown word.
      for (const bad of [
        sql`ARRAY['email']::text[]`,
        sql`ARRAY['push']::text[]`,
        sql`ARRAY['trade', 'email']::text[]`,
        sql`ARRAY['price', 'push']::text[]`,
        sql`ARRAY[NULL]::text[]`,
        sql`ARRAY['market', NULL]::text[]`,
        sql`ARRAY['TRADE']::text[]`,
      ]) {
        expect(await refusal(set(bad))).toEqual({
          state: '23514',
          constraint: 'notification_inboxes_categories_off_check',
        });
      }
      expect((await refusal(set(sql`NULL`))).state).toBe('23502');
    });

    it('lets buddha_app change four columns of a notification and no key, and lock an inbox', async () => {
      const { rows } = await t.db.execute<{ table: string; privilege: string }>(sql`
        SELECT table_name AS "table", privilege_type AS privilege
        FROM information_schema.role_table_grants
        WHERE grantee = 'buddha_app' AND table_schema = 'public'
          AND table_name IN ('notification_inboxes', 'notifications', 'notification_keys')
        ORDER BY 1, 2`);
      const privs = (table: string) =>
        rows.filter((row) => row.table === table).map((row) => row.privilege);
      // The inbox: its 수신 설정 only, since migration 0079 (#56).
      expect(privs('notification_inboxes')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('notifications')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('notification_keys')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      const updatable = async (table: string) =>
        (
          await t.db.execute<{ column: string }>(sql`
            SELECT column_name AS "column" FROM information_schema.column_privileges
            WHERE grantee = 'buddha_app' AND table_schema = 'public' AND table_name = ${table}
              AND privilege_type = 'UPDATE'
            ORDER BY 1`)
        ).rows.map((row) => row.column);
      expect(await updatable('notifications')).toEqual([
        'event_count',
        'occurred_at',
        'params',
        'read_at',
      ]);
      expect(await updatable('notification_inboxes')).toEqual(['categories_off']);
      const { rows: inboxColumns } = await t.db.execute<{ column: string; held: boolean }>(sql`
        SELECT c AS "column",
          has_column_privilege('buddha_app', 'notification_inboxes', c, 'UPDATE') AS held
        FROM unnest(ARRAY['user_id', 'created_at', 'categories_off']) AS c`);
      expect(inboxColumns).toEqual([
        { column: 'user_id', held: false },
        { column: 'created_at', held: false },
        { column: 'categories_off', held: true },
      ]);
      const { member, row } = await notified();
      const [key] = await t.db
        .select()
        .from(notificationKeys)
        .where(eq(notificationKeys.notificationId, row.id));
      expect(
        (
          await refusal(
            t.db
              .update(notificationKeys)
              .set({ eventKey: 'moved' })
              .where(eq(notificationKeys.eventKey, key!.eventKey)),
          )
        ).state,
      ).toBe('42501');
      // No app write moves an inbox to another account or another creation (#56, 0079).
      const inbox = eq(notificationInboxes.userId, member.id);
      expect(
        (await refusal(t.db.update(notificationInboxes).set({ userId: 'moved' }).where(inbox)))
          .state,
      ).toBe('42501');
      expect(
        (
          await refusal(
            t.db.update(notificationInboxes).set({ createdAt: new Date() }).where(inbox),
          )
        ).state,
      ).toBe('42501');
      // The writers' gate (FOR KEY SHARE) and the closure's (FOR UPDATE) both take an inbox.
      await t.db.transaction(async (tx) => {
        for (const lock of ['FOR KEY SHARE', 'FOR UPDATE'] as const) {
          const { rows: locked } = await tx.execute(
            sql`SELECT user_id FROM notification_inboxes WHERE user_id = ${member.id} ${sql.raw(lock)}`,
          );
          expect(locked, lock).toHaveLength(1);
        }
        // And a merge locks a notification row (its column grants are enough).
        const { rows: target } = await tx.execute(
          sql`SELECT id FROM notifications WHERE id = ${row.id} FOR UPDATE`,
        );
        expect(target).toHaveLength(1);
      });
    });
  });

  describe('market_judgement_incidents (migration 0080, #144)', () => {
    it('adds the table with its keys, CHECKs, references and triggers', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'market_judgement_incidents'
        ORDER BY ordinal_position`);
      const instant = 'timestamp with time zone';
      expect(columns).toEqual([
        { column: 'id', type: 'uuid', nullable: 'NO', default: 'gen_random_uuid()' },
        { column: 'market_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'applied_txid', type: 'text', nullable: 'NO', default: null },
        { column: 'judgement_version', type: 'integer', nullable: 'NO', default: null },
        { column: 'original_result', type: 'USER-DEFINED', nullable: 'NO', default: null },
        { column: 'corrected_result', type: 'USER-DEFINED', nullable: 'NO', default: null },
        { column: 'description', type: 'text', nullable: 'NO', default: null },
        { column: 'evidence_links', type: 'ARRAY', nullable: 'NO', default: null },
        { column: 'evidence_collected_at', type: instant, nullable: 'NO', default: null },
        { column: 'approval_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'registered_by', type: 'text', nullable: 'NO', default: null },
        { column: 'paid_registered_by', type: 'text', nullable: 'NO', default: null },
        { column: 'confirmed_by', type: 'text', nullable: 'NO', default: null },
        { column: 'registered_at', type: instant, nullable: 'NO', default: null },
        { column: 'confirmed_at', type: instant, nullable: 'NO', default: null },
      ]);
      const { rows: constraints } = await t.db.execute<{
        name: string;
        type: string;
        action: string;
      }>(sql`
        SELECT conname AS name, contype AS type, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'market_judgement_incidents'::regclass ORDER BY conname`);
      // Every reference RESTRICTs (`r`); one incident per market (144-14) and per request.
      expect(constraints).toEqual([
        {
          name: 'market_judgement_incidents_approval_id_approval_requests_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'market_judgement_incidents_approval_id_unique', type: 'u', action: ' ' },
        { name: 'market_judgement_incidents_confirmed_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'market_judgement_incidents_confirmer_check', type: 'c', action: ' ' },
        { name: 'market_judgement_incidents_evidence_check', type: 'c', action: ' ' },
        { name: 'market_judgement_incidents_judgement_fk', type: 'f', action: 'r' },
        { name: 'market_judgement_incidents_market_id_markets_id_fk', type: 'f', action: 'r' },
        { name: 'market_judgement_incidents_market_id_unique', type: 'u', action: ' ' },
        {
          name: 'market_judgement_incidents_paid_registered_by_user_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'market_judgement_incidents_pkey', type: 'p', action: ' ' },
        {
          name: 'market_judgement_incidents_registered_by_user_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'market_judgement_incidents_result_check', type: 'c', action: ' ' },
      ]);
      const { rows: triggers } = await t.db.execute<{ table: string; name: string }>(sql`
        SELECT tgrelid::regclass::text AS "table", tgname AS name FROM pg_trigger
        WHERE NOT tgisinternal AND (tgrelid = 'market_judgement_incidents'::regclass
          OR tgname LIKE 'approval_requests_incident_%')
        ORDER BY 1, 2`);
      expect(triggers).toEqual([
        { table: 'approval_requests', name: 'approval_requests_incident_record' },
        { table: 'approval_requests', name: 'approval_requests_incident_registrant' },
        { table: 'market_judgement_incidents', name: 'automation_actor_guard' },
        { table: 'market_judgement_incidents', name: 'market_judgement_incidents_check' },
        { table: 'market_judgement_incidents', name: 'market_judgement_incidents_keep_record' },
      ]);
      // The completeness check runs at COMMIT (deferred), the rest at the statement.
      const { rows: deferred } = await t.db.execute<{ name: string; deferred: boolean }>(sql`
        SELECT tgname AS name, tginitdeferred AS deferred FROM pg_trigger
        WHERE tgname = 'approval_requests_incident_record'`);
      expect(deferred).toEqual([{ name: 'approval_requests_incident_record', deferred: true }]);
    });
  });

  describe('judgement_compensations (migration 0081, #144)', () => {
    it('adds the table with its keys, CHECKs, references and triggers', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
          column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'judgement_compensations'
        ORDER BY ordinal_position`);
      const instant = 'timestamp with time zone';
      expect(columns).toEqual([
        { column: 'id', type: 'uuid', nullable: 'NO', default: 'gen_random_uuid()' },
        { column: 'incident_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'market_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'user_id', type: 'text', nullable: 'NO', default: null },
        { column: 'approval_id', type: 'uuid', nullable: 'NO', default: null },
        { column: 'amount_coin', type: 'bigint', nullable: 'NO', default: null },
        { column: 'outcome', type: 'character varying', nullable: 'NO', default: null },
        { column: 'ledger_entry_id', type: 'bigint', nullable: 'YES', default: null },
        { column: 'user_reason', type: 'text', nullable: 'NO', default: null },
        { column: 'requested_by', type: 'text', nullable: 'NO', default: null },
        { column: 'approved_by', type: 'text', nullable: 'NO', default: null },
        { column: 'applied_txid', type: 'text', nullable: 'NO', default: null },
        { column: 'created_at', type: instant, nullable: 'NO', default: null },
      ]);
      const { rows: constraints } = await t.db.execute<{
        name: string;
        type: string;
        action: string;
      }>(sql`
        SELECT conname AS name, contype AS type, confdeltype AS action FROM pg_constraint
        WHERE conrelid = 'judgement_compensations'::regclass ORDER BY conname`);
      // Every reference RESTRICTs (`r`); once per account per incident (144-2), one entry per row.
      expect(constraints).toEqual([
        { name: 'judgement_compensations_amount_check', type: 'c', action: ' ' },
        {
          name: 'judgement_compensations_approval_id_approval_requests_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'judgement_compensations_approved_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'judgement_compensations_approver_check', type: 'c', action: ' ' },
        { name: 'judgement_compensations_incident_fk', type: 'f', action: 'r' },
        { name: 'judgement_compensations_incident_id_user_id_unique', type: 'u', action: ' ' },
        {
          name: 'judgement_compensations_ledger_entry_id_ledger_entries_id_fk',
          type: 'f',
          action: 'r',
        },
        { name: 'judgement_compensations_ledger_entry_id_unique', type: 'u', action: ' ' },
        { name: 'judgement_compensations_market_id_markets_id_fk', type: 'f', action: 'r' },
        { name: 'judgement_compensations_outcome_check', type: 'c', action: ' ' },
        { name: 'judgement_compensations_pkey', type: 'p', action: ' ' },
        { name: 'judgement_compensations_requested_by_user_id_fk', type: 'f', action: 'r' },
        { name: 'judgement_compensations_user_id_user_id_fk', type: 'f', action: 'r' },
        { name: 'judgement_compensations_user_reason_check', type: 'c', action: ' ' },
      ]);
      const { rows: indexes } = await t.db.execute<{ name: string }>(sql`
        SELECT indexname AS name FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'judgement_compensations' ORDER BY 1`);
      expect(indexes.map((row) => row.name)).toEqual([
        'judgement_compensations_approval_id_idx',
        'judgement_compensations_incident_id_user_id_unique',
        'judgement_compensations_ledger_entry_id_unique',
        'judgement_compensations_market_id_user_id_idx',
        'judgement_compensations_pkey',
      ]);
      const { rows: triggers } = await t.db.execute<{
        table: string;
        name: string;
        deferred: boolean;
      }>(sql`
        SELECT tgrelid::regclass::text AS "table", tgname AS name, tginitdeferred AS deferred
        FROM pg_trigger
        WHERE NOT tgisinternal AND (tgrelid = 'judgement_compensations'::regclass
          OR tgname LIKE 'approval_requests_compensation_%'
          OR tgname = 'ledger_entries_judgement_compensation_record')
        ORDER BY 1, 2`);
      // The completeness checks run at COMMIT (deferred), the rest at the statement.
      expect(triggers).toEqual([
        {
          table: 'approval_requests',
          name: 'approval_requests_compensation_record',
          deferred: true,
        },
        {
          table: 'approval_requests',
          name: 'approval_requests_compensation_registrant',
          deferred: false,
        },
        {
          table: 'judgement_compensations',
          name: 'automation_actor_guard',
          deferred: false,
        },
        {
          table: 'judgement_compensations',
          name: 'judgement_compensations_check',
          deferred: false,
        },
        {
          table: 'judgement_compensations',
          name: 'judgement_compensations_keep_record',
          deferred: false,
        },
        {
          table: 'judgement_compensations',
          name: 'judgement_compensations_own_entry',
          deferred: false,
        },
        {
          table: 'ledger_entries',
          name: 'ledger_entries_judgement_compensation_record',
          deferred: true,
        },
      ]);
      // The amount's SQL function reads with a fixed search path, as every guard does.
      const { rows: functions } = await t.db.execute<{ name: string; config: string[] | null }>(sql`
        SELECT proname AS name, proconfig AS config FROM pg_proc
        WHERE proname = 'judgement_compensation_owed'`);
      expect(functions).toEqual([
        {
          name: 'judgement_compensation_owed',
          config: ['search_path=pg_catalog, public, pg_temp'],
        },
      ]);
    });
  });

  describe('market visits (migration 0082, #151)', () => {
    it('keeps an account, a market and a Korean date, nothing else, with the date the database’s', async () => {
      const { rows: columns } = await t.db.execute<{
        column: string;
        type: string;
        nullable: string;
        default: string | null;
      }>(sql`
        SELECT column_name AS "column", data_type AS type, is_nullable AS nullable,
               column_default AS "default"
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'market_visits'
        ORDER BY ordinal_position`);
      expect(columns).toEqual([
        { column: 'user_id', type: 'text', nullable: 'NO', default: null },
        { column: 'market_id', type: 'uuid', nullable: 'NO', default: null },
        {
          column: 'visit_date',
          type: 'date',
          nullable: 'NO',
          default: "((now() AT TIME ZONE 'Asia/Seoul'::text))::date",
        },
      ]);
      const { rows: keys } = await t.db.execute<{ name: string; definition: string }>(sql`
        SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'market_visits'::regclass AND contype = 'p'`);
      expect(keys).toEqual([
        {
          name: 'market_visits_user_id_market_id_visit_date_pk',
          definition: 'PRIMARY KEY (user_id, market_id, visit_date)',
        },
      ]);
      // Kept past a closure, like the watch history: neither key cascades.
      expect(
        await deleteActions(
          t.db,
          'market_visits_user_id_user_id_fk',
          'market_visits_market_id_markets_id_fk',
        ),
      ).toEqual({
        market_visits_user_id_user_id_fk: 'r',
        market_visits_market_id_markets_id_fk: 'r',
      });
      const { rows: triggers } = await t.db.execute<{ name: string; definition: string }>(sql`
        SELECT tgname AS name, pg_get_triggerdef(oid) AS definition FROM pg_trigger
        WHERE tgrelid = 'market_visits'::regclass AND NOT tgisinternal ORDER BY tgname`);
      expect(triggers.map((row) => row.name)).toEqual([
        'market_visits_human_account',
        'market_visits_open_account',
      ]);
      expect(triggers[0]!.definition).toContain("refuse_operating_account_rows('user_id')");
      expect(triggers[1]!.definition).toContain('refuse_closed_account_rows()');
      // The default is the Korean date of the database clock (ADR-0063).
      const { user: member } = await createUser(t.db);
      const market = await createMarket(t.db);
      await t.db.execute(
        sql`INSERT INTO market_visits (user_id, market_id) VALUES (${member.id}, ${market.id})`,
      );
      const { rows: today } = await t.db.execute<{ date: string }>(
        sql`SELECT to_char((now() AT TIME ZONE 'Asia/Seoul')::date, 'YYYY-MM-DD') AS date`,
      );
      expect(await readVisits(t.db)).toEqual([
        { userId: member.id, marketId: market.id, date: today[0]!.date },
      ]);
      // The day's repeat is the primary key's (95-4).
      expect(
        await refusal(
          t.db.execute(
            sql`INSERT INTO market_visits (user_id, market_id) VALUES (${member.id}, ${market.id})`,
          ),
        ),
      ).toEqual({ state: '23505', constraint: 'market_visits_user_id_market_id_visit_date_pk' });
    });

    it('lets buddha_app insert a visit’s account and market only, read and delete; the start read only', async () => {
      const { rows } = await t.db.execute<{ table: string; privilege: string }>(sql`
        SELECT table_name AS "table", privilege_type AS privilege
        FROM information_schema.role_table_grants
        WHERE grantee = 'buddha_app' AND table_schema = 'public'
          AND table_name IN ('market_visits', 'market_visit_collection')
        ORDER BY 1, 2`);
      const privs = (table: string) =>
        rows.filter((row) => row.table === table).map((row) => row.privilege);
      expect(privs('market_visits')).toEqual(['DELETE', 'SELECT']);
      expect(privs('market_visit_collection')).toEqual(['SELECT']);
      const { rows: insertable } = await t.db.execute<{ column: string }>(sql`
        SELECT column_name AS "column" FROM information_schema.column_privileges
        WHERE grantee = 'buddha_app' AND table_schema = 'public' AND table_name = 'market_visits'
          AND privilege_type = 'INSERT'
        ORDER BY 1`);
      expect(insertable.map((row) => row.column)).toEqual(['market_id', 'user_id']);
      const { rows: held } = await t.db.execute<{
        column: string;
        insert: boolean;
        update: boolean;
      }>(
        sql`SELECT c AS "column",
              has_column_privilege('buddha_app', 'market_visits', c, 'INSERT') AS insert,
              has_column_privilege('buddha_app', 'market_visits', c, 'UPDATE') AS update
            FROM unnest(ARRAY['user_id', 'market_id', 'visit_date']) AS c`,
      );
      expect(held).toEqual([
        { column: 'user_id', insert: true, update: false },
        { column: 'market_id', insert: true, update: false },
        { column: 'visit_date', insert: false, update: false },
      ]);
      // An owner-written row of any date is what the app role may read and delete.
      const { user: member } = await createUser(t.db);
      const market = await createMarket(t.db);
      await createVisit(t.asOwner, { userId: member.id, marketId: market.id, date: '2026-01-05' });
      expect(await readVisits(t.db)).toEqual([
        { userId: member.id, marketId: market.id, date: '2026-01-05' },
      ]);
      await t.db.execute(sql`DELETE FROM market_visits WHERE visit_date <= DATE '2026-01-05'`);
      expect(await readVisits(t.db)).toEqual([]);
    });
  });

  describe('buddha_app privileges (PLAN 6.4)', () => {
    it('can INSERT and SELECT ledger_entries but not UPDATE or DELETE', async () => {
      await createUser(t.db, { balanceCoin: 500n });
      const rows = await t.db.select().from(ledgerEntries).orderBy(ledgerEntries.id);
      // The factory's 500 Coin, its start grant (the trigger writes no entry since migration 0031).
      expect(rows.map((row) => row.type)).toEqual(['START_GRANT']);
      await expect(
        t.db.update(ledgerEntries).set({ memo: 'x' }).where(eq(ledgerEntries.id, rows[0]!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db.delete(ledgerEntries).where(eq(ledgerEntries.id, rows[0]!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
    });

    it('cannot UPDATE/DELETE market_events, admin_actions or payment_events, can on other tables', async () => {
      const { rows } = await t.db.execute<{ table: string; privilege: string }>(sql`
        SELECT table_name AS "table", privilege_type AS privilege
        FROM information_schema.role_table_grants
        WHERE grantee = 'buddha_app' AND table_schema = 'public'
          AND table_name IN ('ledger_entries', 'market_events', 'admin_actions', 'payment_events',
            'balances', 'ledger_accounts', 'payments', 'phone_verifications', 'phone_verification_codes',
            'phone_verification_refused_sends',
            'market_settlement_steps', 'release_settings', 'liquidity_preset_versions',
            'approval_requests', 'market_watches', 'market_watch_events', 'market_searches',
            'market_search_terms', 'market_links', 'consent_records', 'nickname_holds',
            'profile_interest_categories', 'post_likes', 'comment_likes',
            'write_limit_events', 'link_uses', 'link_flags', 'retention_purges',
            'themes', 'theme_markets', 'theme_notices', 'tags', 'market_tags', 'categories',
            'market_sources', 'market_rule_versions', 'market_judgement_delays', 'orders',
            'fills', 'fill_realizations', 'regrants', 'market_judgement_incidents',
            'judgement_compensations', 'signup_allowlist', 'market_news', 'market_recommendations',
            'market_validation_runs', 'allowed_sources', 'interest_keywords')
        ORDER BY 1, 2`);
      const grants = Object.groupBy(rows, (r) => r.table);
      const privs = (table: string) => grants[table]?.map((r) => r.privilege).sort() ?? [];
      expect(privs('ledger_entries')).toEqual(['INSERT', 'SELECT']);
      expect(privs('market_events')).toEqual(['INSERT', 'SELECT']);
      expect(privs('admin_actions')).toEqual(['INSERT', 'SELECT']);
      // Migration 0015: the PG exchange log is append-only too.
      expect(privs('payment_events')).toEqual(['INSERT', 'SELECT']);
      // Migration 0060 (#116): a ledger account is never changed or removed, and a balance row is
      // opened by its trigger and never removed; its amounts are updated by column only.
      expect(privs('ledger_accounts')).toEqual(['INSERT', 'SELECT']);
      expect(privs('balances')).toEqual(['SELECT']);
      // Migration 0062 (#119): an order is updated in place while it rests and never removed; a
      // fill is a permanent fact.
      expect(privs('orders')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
      expect(privs('fills')).toEqual(['INSERT', 'SELECT']);
      // Migration 0076 (#124): what a sale realised is a permanent fact like its fill.
      expect(privs('fill_realizations')).toEqual(['INSERT', 'SELECT']);
      // Migration 0077 (#74): a re-grant given is a permanent fact like its REGRANT entry.
      expect(privs('regrants')).toEqual(['INSERT', 'SELECT']);
      // Migration 0080 (#144): a confirmed 판정 오류 사건 is a permanent fact.
      expect(privs('market_judgement_incidents')).toEqual(['INSERT', 'SELECT']);
      // Migration 0081 (#144): a 판정 오류 보상 is a permanent fact like its entry.
      expect(privs('judgement_compensations')).toEqual(['INSERT', 'SELECT']);
      // Migration 0083 (#330): a 가입 허용 목록 entry is added and removed, never changed.
      expect(privs('signup_allowlist')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('payments')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0028 (#183): the real name changes in place and the row goes with the account;
      // a code's wrong entries, its use and what the provider said (0030) are written in place,
      // and a send the provider refused is deleted (the rest are 본인확인 기록, #184's to delete).
      expect(privs('phone_verifications')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      expect(privs('phone_verification_codes')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0030: a refused send's time is written and deleted after a week, never changed.
      expect(privs('phone_verification_refused_sends')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      // Migration 0016: the worker updates a step's row in place.
      expect(privs('market_settlement_steps')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0020: a release setting is changed, never removed.
      expect(privs('release_settings')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
      // Migration 0021: a two-person request is decided in place, never removed.
      expect(privs('approval_requests')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
      // Migration 0023 (#89): an unwatch deletes the current row; the history is append-only.
      // Migration 0085 (#146): of a watch, only its price-alert switch is updated (a column grant).
      expect(privs('market_watches')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('market_watch_events')).toEqual(['INSERT', 'SELECT']);
      // Migration 0025 (#15): the member deletes a recorded search, one term or all of them; and
      // migration 0026 took UPDATE away — a recorded search is never changed in place, which is
      // what keeps market_search_terms exact. The term rows are written by the triggers, as
      // buddha_app, upsert included.
      expect(privs('market_searches')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('market_search_terms')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0027 (#65): an unlink deletes the pair's row; the history is admin_actions.
      expect(privs('market_links')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0086 (#82): a news item is edited in place and a delete removes
      // the row; the history is admin_actions (82-6).
      expect(privs('market_news')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0114 (#455): the current placement can change or be removed.
      // Its history stays in the append-only admin_actions table.
      expect(privs('liquidity_preset_versions')).toEqual(['INSERT', 'SELECT']);
      expect(privs('market_recommendations')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0092 (#402): a stored validation run is a fact of the review, as its event.
      expect(privs('market_validation_runs')).toEqual(['INSERT', 'SELECT']);
      // Migration 0098 (#434): an allowed source or keyword is turned off, never removed, and
      // its domain or text never changes — UPDATE of the columns an edit or a switch writes only.
      expect(privs('allowed_sources')).toEqual(['INSERT', 'SELECT']);
      expect(privs('interest_keywords')).toEqual(['INSERT', 'SELECT']);
      const { rows: collectionColumns } = await t.db.execute<{ table: string; column: string }>(sql`
        SELECT table_name AS "table", column_name AS "column"
        FROM information_schema.column_privileges
        WHERE grantee = 'buddha_app' AND table_schema = 'public' AND privilege_type = 'UPDATE'
          AND table_name IN ('allowed_sources', 'interest_keywords')
        ORDER BY 1, 2`);
      expect(collectionColumns).toEqual([
        ...[
          'category_id',
          'enabled',
          'expected_interval_minutes',
          'feed_url',
          'kind',
          'method',
          'name',
          'night_collection',
          'updated_at',
          'updated_by',
        ].map((column) => ({ table: 'allowed_sources', column })),
        ...['category_id', 'enabled', 'updated_at', 'updated_by'].map((column) => ({
          table: 'interest_keywords',
          column,
        })),
      ]);
      // Migration 0032 (#58): a consent record is never rewritten, and goes only after its
      // retention period (#184); holds and interest picks are written and removed freely.
      expect(privs('consent_records')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('nickname_holds')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      expect(privs('profile_interest_categories')).toEqual([
        'DELETE',
        'INSERT',
        'SELECT',
        'UPDATE',
      ]);
      // Migration 0035 (#49): a like is inserted and an unlike deletes it, never rewritten.
      expect(privs('post_likes')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('comment_likes')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      // Migration 0041 (#187): a counted write and a link use are inserted and purged after a day
      // (or moved to a new number by deleting and inserting them again), never rewritten; a
      // review-list entry is inserted, marked once — its `review_action_id` only, a column grant —
      // and deleted after its retention period (owner decision 2026-10-22).
      expect(privs('write_limit_events')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('link_uses')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      expect(privs('link_flags')).toEqual(['DELETE', 'INSERT', 'SELECT']);
      const { rows: columns } = await t.db.execute<{ column: string; privilege: string }>(sql`
        SELECT column_name AS "column", privilege_type AS privilege
        FROM information_schema.column_privileges
        WHERE grantee = 'buddha_app' AND table_schema = 'public' AND table_name = 'link_flags'
          AND privilege_type = 'UPDATE'`);
      expect(columns).toEqual([{ column: 'review_action_id', privilege: 'UPDATE' }]);
      // Migration 0044 (#184): the purge records are operational records, kept with no period.
      expect(privs('retention_purges')).toEqual(['INSERT', 'SELECT']);
      // Migration 0045 (#81): a theme is unpublished and a notice hidden, in place, never
      // deleted; a market taken out of a theme deletes its row (the history is admin_actions).
      expect(privs('themes')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
      expect(privs('theme_notices')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
      expect(privs('theme_markets')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0049 (#17): a tag is made by a market entry and never renamed or deleted; an
      // edit of a market's tags deletes and inserts its links. The API hides a category in place
      // and never deletes one, but no migration takes DELETE away: RESTRICT keeps one in use.
      expect(privs('tags')).toEqual(['INSERT', 'SELECT']);
      expect(privs('market_tags')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      expect(privs('categories')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0050 (#23): an edit of a market's sources deletes and inserts them, as its tags.
      expect(privs('market_sources')).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
      // Migration 0053 (#80): a rule version is a permanent fact, written once and kept.
      expect(privs('market_rule_versions')).toEqual(['INSERT', 'SELECT']);
      // Migration 0058 (#142): a 판정 지연 기록 too — a change is a new record, none withdrawn.
      expect(privs('market_judgement_delays')).toEqual(['INSERT', 'SELECT']);
    });

    it('holds a watch’s price-alert switch: NOT NULL, off by default, the one column buddha_app may update (#146, migration 0085)', async () => {
      const { user: u } = await createUser(t.db);
      const market = await createMarket(t.db);
      const { watch } = await createWatch(t.db, { userId: u.id, marketId: market.id });
      // 146-2: every new watch starts off.
      expect(watch.priceAlert).toBe(false);
      const { rows: columns } = await t.db.execute<{ column: string; privilege: string }>(sql`
        SELECT column_name AS "column", privilege_type AS privilege
        FROM information_schema.column_privileges
        WHERE grantee = 'buddha_app' AND table_schema = 'public' AND table_name = 'market_watches'
          AND privilege_type = 'UPDATE'`);
      expect(columns).toEqual([{ column: 'price_alert', privilege: 'UPDATE' }]);
      const mine = and(eq(marketWatches.userId, u.id), eq(marketWatches.marketId, market.id));
      await t.db.update(marketWatches).set({ priceAlert: true }).where(mine);
      expect((await t.db.select().from(marketWatches).where(mine))[0]).toEqual({
        ...watch,
        priceAlert: true,
      });
      await expect(
        t.db
          .update(marketWatches)
          .set({ priceAlert: null as never })
          .where(mine),
      ).rejects.toSatisfy((e) => sqlState(e) === '23502');
      const other = await createMarket(t.db);
      for (const set of [
        { watchedAt: new Date() },
        { userId: 'moved' },
        { marketId: other.id },
      ] as const) {
        await expect(
          t.db.update(marketWatches).set(set).where(mine),
          JSON.stringify(Object.keys(set)),
        ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      }
      // The row lock the closure's delete and a key-share reader would take is still allowed.
      await t.db.transaction(async (tx) => {
        const { rows } = await tx.execute(
          sql`SELECT user_id FROM market_watches WHERE user_id = ${u.id} FOR UPDATE`,
        );
        expect(rows).toHaveLength(1);
      });
    });

    it('cannot UPDATE or DELETE a watch event, and refuses an action outside the list (#95)', async () => {
      const { user: u } = await createUser(t.db);
      const market = await createMarket(t.db);
      const { watch, event } = await createWatch(t.db, { userId: u.id, marketId: market.id });
      // The factory's pair shares one instant, as the API's transaction does.
      expect(event.createdAt.getTime()).toBe(watch.watchedAt.getTime());
      await expect(
        t.db
          .update(marketWatchEvents)
          .set({ action: 'unwatch' })
          .where(eq(marketWatchEvents.id, event.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db.delete(marketWatchEvents).where(eq(marketWatchEvents.id, event.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db
          .insert(marketWatchEvents)
          .values({ userId: u.id, marketId: market.id, action: 'favorite' }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23514');
      // The current row goes with an unwatch, and a second row for one pair is refused.
      await expect(
        t.db.insert(marketWatches).values({ userId: u.id, marketId: market.id }),
      ).rejects.toSatisfy((e) => sqlState(e) === '23505');
      await t.db
        .delete(marketWatches)
        .where(and(eq(marketWatches.userId, u.id), eq(marketWatches.marketId, market.id)));
      expect(await t.db.select().from(marketWatches)).toEqual([]);
      expect(await t.db.select().from(marketWatchEvents)).toEqual([event]);
    });

    it('cannot UPDATE or DELETE a payment event', async () => {
      const { user: u } = await createUser(t.db);
      const [row] = await t.db
        .insert(payments)
        .values({
          userId: u.id,
          amountCoin: 10_000n,
          priceKrw: 9_700,
          provider: 'mock',
          idempotencyKey: 'append-only',
        })
        .returning();
      const [event] = await t.db
        .insert(paymentEvents)
        .values({ paymentId: row!.id, type: 'notify', resultCode: '3001' })
        .returning();
      await expect(
        t.db.update(paymentEvents).set({ resultCode: 'x' }).where(eq(paymentEvents.id, event!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
      await expect(
        t.db.delete(paymentEvents).where(eq(paymentEvents.id, event!.id)),
      ).rejects.toSatisfy((e) => sqlState(e) === '42501');
    });

    it('cannot create tables', async () => {
      await expect(t.db.execute(sql`CREATE TABLE should_fail (id int)`)).rejects.toSatisfy(
        (e) => sqlState(e) === '42501',
      );
    });
  });
});
