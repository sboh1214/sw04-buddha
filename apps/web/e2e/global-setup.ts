import { type FullConfig, request } from '@playwright/test';
import {
  awaitOwnStartGrant,
  ensureCategoryTree,
  ensureDisputeWindow,
  ensureOrderSettings,
  ensureRegrantSettings,
  ensureStartCoin,
  signInFirstSeedAdmin,
  signInSecondSeedAdmin,
} from './helpers';
import {
  type MarketMakerE2eProfile,
  marketMakerE2eProfile,
  prepareMarketMakerTestProfile,
} from './market-maker-setup';
import { seedOpeningFixture } from './seed-opening-fixture';

/**
 * The suite's global setup (playwright.config.ts `globalSetup`): runs once per invocation — per
 * CI shard, per local `--project` run — after the web servers answer and before any test.
 *
 * It gives the release setting `market.dispute_window` a value while it is 미정 (#152, ADR-0103):
 * a first judgement can be neither registered nor approved without one (ADR-0093 decision 1 #173
 * item 5: the deadline is fixed from the value as the 잠정 결과 is published; a 판정 정정's reads
 * none — it takes the first one's length, #176), and migrations and the seed never write a value
 * (docs/SETTINGS.md), so every fresh e2e database starts 미정. The first seed admin — the `admin`
 * fixture's account, signed in and onboarded as that fixture does — asks for 1분 as a 시험값 with its
 * reason and the second seed admin approves it (`ensureDisputeWindow`; 미정 → a value is two
 * admins', #331, ADR-0175): the shortest window, which the specs that wait for the worker's
 * confirmation wait out (settlement.spec.ts, themes.spec.ts, dispute.spec.ts, correction.spec.ts).
 * A value already there is left as it is — a run before this one entered it, or a developer
 * entered another on their database, and a spec skips its wait when that one is long
 * (`skipUnlessResolvable`).
 *
 * It gives `grant.start_coin` a value the same way (#116, ADR-0109): no admin adjusts a balance any
 * more (ADR-0107 결정 2 #73 7항), and the owner chose that "e2e는 시험 DB의 시작 지급 설정값으로 Coin을
 * 받는다". While it is 미정 the first seed admin enters 1,000,000 Coin (`START_GRANT_MAX_COIN`) as a
 * 시험값 (`ensureStartCoin`), so every account a spec signs up is paid its start Coin at the
 * nickname step. The seed admins' own grants, made by the sign-ins above on a fresh database
 * before the amount was entered, wait for the worker (`start_grant.pay`), and the setup waits for
 * those payments (`awaitOwnStartGrant`) so neither lands under a spec that holds an admin's balance
 * still (market.spec.ts AC 1). A value already there is left as it is, and the specs read the one
 * in force (`startCoinValue`).
 *
 * The re-grant's six settings (#74, ADR-0155; owner answer 2026-11-21 12: 'e2e는 시험값을 넣는다')
 * the same way, right after the start Coin (`ensureRegrantSettings`): the 소진 기준액 10,000 Coin
 * under the start Coin in force, so a fresh account is not exhausted and no other spec's wallet
 * card turns on, 50,000 Coin a re-grant, no 대기기간, three in 30 days and 500,000 Coin in all.
 * Values already there are left as they are; regrant.spec.ts reads the ones in force.
 *
 * And the order intake's three settings (#119, ADR-0112; ADR-0107 결정 3: the test environment opens
 * it with test values): `order.accepting` true, `order.rate_limit` 20 a minute and
 * `order.price_protection_ticks` 5 — the width before any spec submits a market for review, which
 * needs one and copies it (`ensureOrderSettings`; the rate limit from 미정 is one admin's, the other
 * two the second seed admin approves). Values already there are left as they are.
 *
 * #129 also needs actual treasury issuance and all three MM stage settings. The default profile
 * uses 0/0/0 test thresholds so initially flat makers add no risk-raising quotes to pre-existing
 * regression scenarios, while every market still receives its real approved allocation. A separate
 * quotes profile verifies live posting; a separate treasury profile leaves the vault unfunded for
 * the insufficient-funds scenario. All three invocations are required (e2e/README.md). Existing
 * conflicting stage values fail setup instead of being overwritten. These are test fixtures only.
 *
 * It enters no retention period (`retention.*`), `retention.notifications` (#53, ADR-0157)
 * included: an approved value would have the worker's daily purge delete what the specs wrote —
 * notifications.spec.ts' rows among them — so each stays as the database holds it, 미정 on a fresh
 * one (release-settings.spec.ts reads them as they are).
 *
 * And a category tree of the run's own (`ensureCategoryTree`): a top-level category with a
 * sub-category, which the seed's five have none of since ADR-0231 (#408), for the specs that pick
 * a category at either level. Made once, through the admin API; a later run finds it.
 *
 * Before any test, so no spec writes a setting while another reads it:
 * release-settings.spec.ts reads the whole list once and holds the screen to it. The values stay
 * in the database for the runs after this one (README '테스트').
 */
export default async function globalSetup(config: FullConfig): Promise<void> {
  const profile = marketMakerE2eProfile(config.metadata.marketMakerProfile);
  // Even signing in can complete onboarding. Wait for the fixture to validate both URLs
  // and confirm current_database() and current_user before making any API requests.
  const fixture = await seedOpeningFixture();
  try {
    await prepareAdminSettings(config, profile);
    // One dated source for ruleItemsFor's default link, without a network collection (#437).
    await fixture.seedEvidence();
  } finally {
    await fixture.close();
  }
}

async function prepareAdminSettings(config: FullConfig, profile: MarketMakerE2eProfile) {
  const context = await request.newContext({ baseURL: config.projects[0]?.use.baseURL });
  const approver = await request.newContext({ baseURL: config.projects[0]?.use.baseURL });
  try {
    // Both seed admins first: every value below but the order rate limit is one admin's request
    // and the other's approval (#331, ADR-0175).
    await signInFirstSeedAdmin(context);
    await signInSecondSeedAdmin(approver);
    const admins = { requester: context, approver };
    await ensureDisputeWindow(admins);
    await ensureRegrantSettings(admins, await ensureStartCoin(admins));
    await ensureOrderSettings(admins);
    await ensureCategoryTree(context);
    await awaitOwnStartGrant(context);
    await awaitOwnStartGrant(approver);
    await prepareMarketMakerTestProfile(context, approver, profile);
  } finally {
    await approver.dispose();
    await context.dispose();
  }
}
