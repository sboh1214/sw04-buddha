import {
  ACCOUNT_RESTRICTION_APPROVAL_KINDS,
  ADMIN_ACTION_TYPES,
  ADMIN_ALERT_CHANNELS,
  ADMIN_ALERT_DELIVERY_STATUSES,
  ADMIN_ALERT_NOT_SENT_REASONS,
  ADMIN_ALERT_URGENCIES,
  ALLOWED_SOURCE_KINDS,
  ALLOWED_SOURCE_METHODS,
  AUDIT_FAILURE_KINDS,
  CATEGORY_SLUGS,
  CONSENT_ITEMS,
  IMAGE_CONTENT_TYPES,
  LEDGER_ACCOUNT_KINDS,
  LEDGER_ENTRY_TYPES,
  LEDGER_REF_TYPES,
  LEGACY_CATEGORY_SLUGS,
  LEGACY_SUBCATEGORY_SLUGS,
  LINK_FLAG_REASONS,
  MARKET_CANCEL_APPROVAL_KIND,
  MARKET_DISPUTE_STATUSES,
  MARKET_EVENT_TYPES,
  MARKET_JUDGEMENT_APPROVAL_KIND,
  MARKET_JUDGEMENT_COMPENSATION_APPROVAL_KIND,
  MARKET_JUDGEMENT_INCIDENT_APPROVAL_KIND,
  MARKET_PAUSE_DECISION_APPROVAL_KIND,
  MARKET_PAUSE_END_KINDS,
  MARKET_PAUSE_REASONS,
  MARKET_PAUSE_REVIEW_RESULTS,
  MARKET_REVIEW_APPROVAL_KIND,
  MARKET_SUPPLEMENT_APPROVAL_KIND,
  MARKET_VALIDATION_CHECKS,
  MARKET_VALIDATION_OCCASIONS,
  MARKET_VALIDATION_RESULTS,
  MEDIA_KINDS,
  MODERATION_ACTION_TYPES,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_DEFINITIONS,
  PAYMENT_EVENT_TYPES,
  PAYMENT_PROVIDERS,
  PHONE_VERIFICATION_SEND_OUTCOMES,
  RELEASE_SETTINGS,
  RECONCILIATION_RECOVERY_APPROVAL_KIND,
  RECONCILIATION_SCOPES,
  RECONCILIATION_SOURCES,
  RESTRICTION_END_CHANGE_KINDS,
  RETENTION_PURGE_KINDS,
  RETENTION_PURGE_OUTCOMES,
  RULE_VERSION_ITEMS,
  SETTLEMENT_STEPS,
  SETTLEMENT_STEP_STATUSES,
  SIGNUP_ALLOWLIST_CLEAR_APPROVAL_KIND,
  START_GRANT_NUMBER_SOURCES,
  WATCH_EVENT_ACTIONS,
  WRITE_LIMIT_ACTIONS,
  findExcludedIdentifier,
  identifierWords,
  namesPersonalProbability,
  tokenForms,
  type NotificationDefinition,
} from '@buddha/shared';
import { is } from 'drizzle-orm';
import {
  PgTable,
  getTableConfig,
  integer,
  isPgEnum,
  pgTable,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import * as schema from './schema/index.js';

/**
 * What the plan leaves out must not come back as stored data (#113): no table, column,
 * constraint, index or enum, and no value a varchar column holds from a fixed list, names an
 * excluded feature of EXCLUDED_FEATURES (@buddha/shared) — a Forecast or a belief, a score, rank
 * or badge, an activity reward, a transfer between users, a cash withdrawal. An activity reward
 * or a transfer would most likely arrive as a ledger entry type, which is an enum value here, or
 * as a table or column of its own: named for a reward, a check-in or a transfer it fails on the
 * tokens, and named for a bonus (LIKE_BONUS, TRADE_VOLUME_BONUS, daily_bonuses,
 * bonusClaimedAt) it fails unless BONUS_NAMES lists it.
 *
 * Read from the Drizzle schema objects, the same ones drizzle-kit generates the migrations from,
 * so no database is needed.
 *
 * Paid purchase is not looked for in storage: the payment, charge package and coupon tables,
 * their ledger types and their admin action types stay while sales are closed (D9, ADR-0049) —
 * only screens and public responses must not show them.
 */

const EXPORTS: unknown[] = Object.values(schema);
const TABLES = EXPORTS.filter((value): value is PgTable => is(value, PgTable)).map((table) =>
  getTableConfig(table),
);
const ENUMS = EXPORTS.filter(isPgEnum);

/** The product's notification types (#53 none, 52-20; #134 the 거래 three), in two columns. */
const NOTIFICATION_TYPE_NAMES: readonly string[] = NOTIFICATION_DEFINITIONS.map(
  (definition: NotificationDefinition) => definition.type,
);

/**
 * The fixed value lists varchar columns hold (a Postgres enum's values come with the enum). A
 * varchar column that takes its values from a new list adds the list here. Left out:
 * `admin_actions.target_type`, the name of the target's table.
 */
const VARCHAR_VALUES: Readonly<Record<string, readonly string[]>> = {
  'ledger_entries.ref_type': LEDGER_REF_TYPES,
  'payments.provider': PAYMENT_PROVIDERS,
  'payment_events.type': PAYMENT_EVENT_TYPES,
  'market_events.type': MARKET_EVENT_TYPES,
  'market_settlement_steps.step': SETTLEMENT_STEPS,
  'market_settlement_steps.status': SETTLEMENT_STEP_STATUSES,
  'reconciliation_results.scope': RECONCILIATION_SCOPES,
  'reconciliation_results.source': RECONCILIATION_SOURCES,
  'reconciliation_holds.scope': ['market', 'account'],
  'admin_actions.type': ADMIN_ACTION_TYPES,
  'audit_failures.kind': AUDIT_FAILURE_KINDS,
  // The slugs the seed starts the tree with (ADR-0231), and the legacy tree's, which databases
  // made before it hold (the deployed site's until its reset, M15-Q6). An operator's own (#17,
  // `/admin/categories`) are typed on the admin screen, like a tag's name: no fixed list holds
  // them.
  'categories.slug': [
    ...CATEGORY_SLUGS,
    ...LEGACY_CATEGORY_SLUGS,
    ...Object.values(LEGACY_SUBCATEGORY_SLUGS).flat(),
  ],
  'release_settings.key': [...RELEASE_SETTINGS.keys()],
  'market_watch_events.action': WATCH_EVENT_ACTIONS,
  'phone_verification_codes.send_outcome': PHONE_VERIFICATION_SEND_OUTCOMES,
  'start_grant_numbers.source': START_GRANT_NUMBER_SOURCES,
  'consent_records.item': CONSENT_ITEMS,
  'media_objects.kind': MEDIA_KINDS,
  'media_objects.content_type': IMAGE_CONTENT_TYPES,
  // Generated (#141): the profile image's kind its foreign key requires, NULL without an image.
  'profiles.image_kind': MEDIA_KINDS.filter((kind) => kind === 'profile_image'),
  // #50: what an operator did to a member, held by a CHECK that a type's migration replaces —
  // #185's writing restriction did (0040), #139's account restriction (0042).
  'moderation_actions.type': MODERATION_ACTION_TYPES,
  // #185: how an operator brought a writing restriction's end forward (감경, 조기 해제).
  'restriction_end_changes.kind': RESTRICTION_END_CHANGE_KINDS,
  // #187 (ADR-0083): what a write limit counts, and why a link is on the review list.
  'write_limit_events.action': WRITE_LIMIT_ACTIONS,
  'link_flags.reason': LINK_FLAG_REASONS,
  // #171's two-person rule: each consumer's kinds — the account restriction's four (#139) the
  // first, the market review (#78), the rule supplement (#80), a paused market's next path (#114),
  // a market's judgement — a CLOSED one's (#152) and a PROVISIONAL one's correction (#176), one
  // kind — and a SCHEDULED market's cancel (#20); #130's bot control and the rest add theirs here.
  'approval_requests.kind': [
    ...Object.values(ACCOUNT_RESTRICTION_APPROVAL_KINDS),
    MARKET_REVIEW_APPROVAL_KIND,
    MARKET_SUPPLEMENT_APPROVAL_KIND,
    MARKET_PAUSE_DECISION_APPROVAL_KIND,
    MARKET_JUDGEMENT_APPROVAL_KIND,
    MARKET_CANCEL_APPROVAL_KIND,
    RECONCILIATION_RECOVERY_APPROVAL_KIND,
    // #144: a SETTLED market's judgement incident (ADR-0165) and its compensation (ADR-0166).
    MARKET_JUDGEMENT_INCIDENT_APPROVAL_KIND,
    MARKET_JUDGEMENT_COMPENSATION_APPROVAL_KIND,
    // #330: emptying the 가입 허용 목록 at public launch (ADR-0174, 330-2).
    SIGNUP_ALLOWLIST_CLEAR_APPROVAL_KIND,
  ],
  // #144 (ADR-0166): what became of a listed account at the approval — paid, or 'closed' (탈퇴로
  // 지급 못 함, 144-7; never the cash-out's `withdraw*`), held by a CHECK.
  'judgement_compensations.outcome': schema.JUDGEMENT_COMPENSATION_OUTCOMES,
  // #80: the items a rule version changed (a text[] of the version items' keys, held by a CHECK).
  'market_rule_versions.changed_items': RULE_VERSION_ITEMS,
  // #114: a pause's reason (three only, ADR-0093 #173 item 3), a `basis_change` pause's review
  // result and how a pause ended, each held by a CHECK.
  'market_pauses.reason': MARKET_PAUSE_REASONS,
  'market_pauses.review_result': MARKET_PAUSE_REVIEW_RESULTS,
  'market_pauses.end_kind': MARKET_PAUSE_END_KINDS,
  // #175: a 판정 이의's status, held by a CHECK — #176's migration 0057 added
  // 'closed_by_correction' ('retracted', never the cash-out's `withdraw*`; 'dismissed', never
  // 'review' or 'appeal').
  'market_disputes.status': MARKET_DISPUTE_STATUSES,
  // #184's purge records: the kinds a run counts (no personal content), and whether a kind was
  // done or failed (owner decision 2026-10-24 14).
  'retention_purges.kind': RETENTION_PURGE_KINDS,
  'retention_purges.outcome': RETENTION_PURGE_OUTCOMES,
  // #53 (ADR-0157): a notification's type — the product's list, which the write path holds (the
  // database holds the shape only; empty in #53, 52-20, and the 거래 three since #134, ADR-0158) — on
  // the row and on its dedupe key, and its category, held by a CHECK regenerated from the shared
  // list (52-21).
  'notifications.type': NOTIFICATION_TYPE_NAMES,
  'notifications.category': NOTIFICATION_CATEGORIES,
  'notification_keys.type': NOTIFICATION_TYPE_NAMES,
  // #56 (ADR-0162): the categories a member turned off (a text[] held by a CHECK regenerated from
  // the same list, as `market_rule_versions.changed_items` is) — no price item, no channel.
  'notification_inboxes.categories_off': NOTIFICATION_CATEGORIES,
  // #397 (ADR-0218): an admin alert's urgency, and its deliveries' channel, status and the reason
  // of a `not_sent` one, each held by a CHECK. An alert's type is a producer's name held by a
  // pattern only (no producer yet: P30, P51, P57 add theirs), as a notification's on its row.
  'admin_alerts.urgency': ADMIN_ALERT_URGENCIES,
  'admin_alert_deliveries.channel': ADMIN_ALERT_CHANNELS,
  'admin_alert_deliveries.status': ADMIN_ALERT_DELIVERY_STATUSES,
  'admin_alert_deliveries.reason': ADMIN_ALERT_NOT_SENT_REASONS,
  // #402 (ADR-0224): a stored validation run's occasion and result, each held by a CHECK; its
  // checks' codes are jsonb, MARKET_VALIDATION_CHECKS (read below).
  'market_validation_runs.occasion': MARKET_VALIDATION_OCCASIONS,
  'market_validation_runs.result': MARKET_VALIDATION_RESULTS,
  // #434 (ADR-0233): an allowed source's kind and how it is read, each held by a CHECK.
  'allowed_sources.kind': ALLOWED_SOURCE_KINDS,
  'allowed_sources.method': ALLOWED_SOURCE_METHODS,
  'collected_items.source_kind': schema.collectedItems.sourceKind.enumValues,
  'collection_runs.origin': schema.collectionRuns.origin.enumValues,
  'collection_runs.status': schema.collectionRuns.status.enumValues,
  'collection_runs.failure': schema.COLLECTION_FAILURES,
};

/**
 * The stored names that may name a bonus — a table, column, constraint, enum or stored value,
 * keyed as storageNames() places them — with why. 'bonus' is a path token of the activity reward
 * only: the coupon's BONUS ledger type is the product's own (ADR-0026), and so a bonus-named
 * stored name is held to this list instead. A new one is added here with its reason, which a
 * reviewer reads.
 */
const BONUS_NAMES: Readonly<Record<string, string>> = {
  'ledger_entry_type value BONUS':
    'the kept coupon redemption (D9, ADR-0049; ADR-0107 결정 2 #73 2항: 보존·비활성, a mint into ' +
    'the user ledger account). The start Coin has its own START_GRANT type (ADR-0069 decision 4 ' +
    '#70, ADR-0071)',
};
const BONUS_FORMS = tokenForms('bonus');

/** Every stored name, with where it is. */
function storageNames(): { where: string; name: string }[] {
  const names: { where: string; name: string }[] = [];
  for (const table of TABLES) {
    names.push({ where: 'table', name: table.name });
    for (const column of table.columns) {
      names.push({ where: `${table.name} column`, name: column.name });
    }
    const constraints = [
      ...table.indexes.map((index) => index.config.name),
      ...table.checks.map((check) => check.name),
      ...table.uniqueConstraints.map((unique) => unique.name),
      ...table.foreignKeys.map((fk) => fk.getName()),
      ...table.primaryKeys.map((pk) => pk.getName()),
    ];
    for (const name of constraints) {
      if (name !== undefined) names.push({ where: `${table.name} constraint`, name });
    }
  }
  for (const pgEnum of ENUMS) {
    names.push({ where: 'enum', name: pgEnum.enumName });
    for (const value of pgEnum.enumValues) {
      names.push({ where: `${pgEnum.enumName} value`, name: value });
    }
  }
  for (const [column, values] of Object.entries(VARCHAR_VALUES)) {
    for (const value of values) names.push({ where: `${column} value`, name: value });
  }
  return names;
}

/** A column that holds an account, constrained or not: `userId`, `user_id`, `accountId`. */
function holdsAccount(column: string): boolean {
  const words = identifierWords(column);
  return words.some(
    (word, index) => (word === 'user' || word === 'account') && words[index + 1] === 'id',
  );
}

/**
 * The tables whose rows may belong to one person: the user row itself, every table with an
 * account column (a foreign key or not), and every table that points at one of those, directly or
 * through another (a fill is its order's, a payment event its payment's, and so on down).
 */
function personalTables(tables: typeof TABLES = TABLES) {
  const personal = new Set(
    tables.filter(
      (table) => table.name === 'user' || table.columns.some((column) => holdsAccount(column.name)),
    ),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const table of tables) {
      if (personal.has(table)) continue;
      const points = table.foreignKeys.some((fk) =>
        [...personal].some(
          (owner) => owner.name === getTableConfig(fk.reference().foreignTable).name,
        ),
      );
      if (points) {
        personal.add(table);
        grew = true;
      }
    }
  }
  return [...personal];
}

describe('excluded features in stored data (#113)', () => {
  it('reads the whole schema', () => {
    const tables = TABLES.map((table) => table.name);
    expect(tables).toEqual(
      expect.arrayContaining(['user', 'orders', 'fills', 'positions', 'ledger_entries']),
    );
    expect(ENUMS.map((pgEnum) => pgEnum.enumName)).toContain('ledger_entry_type');
    // Every varchar list names a real column.
    for (const column of Object.keys(VARCHAR_VALUES)) {
      const [table, name] = column.split('.');
      const config = TABLES.find((t) => t.name === table);
      expect(
        config?.columns.some(
          (c) => c.name.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`) === name,
        ),
        column,
      ).toBe(true);
    }
  });

  it('names no excluded feature in a table, column, constraint, enum or stored value', () => {
    const hits = storageNames().flatMap(({ where, name }) =>
      findExcludedIdentifier(name, 'storage').map(
        (hit) => `${where} ${name}: ${hit.feature} '${hit.word}'`,
      ),
    );
    expect(hits).toEqual([]);
  });

  it('names a bonus in a stored name only where BONUS_NAMES says why', () => {
    const named = storageNames()
      .filter(({ name }) => identifierWords(name).some((word) => BONUS_FORMS.includes(word)))
      .map(({ where, name }) => `${where} ${name}`);
    // Every line is still needed, and nothing else names a bonus.
    expect(named.sort()).toEqual(Object.keys(BONUS_NAMES).sort());
  });

  it('orders a market’s sources by `priority`, a word that names no ranking (#23)', () => {
    // ADR-0097: 1차 출처 at 0, 대체 출처 at 1..3. `rank` is a scoring token, so a column, key or
    // CHECK named for it would fail the test above.
    const sources = TABLES.find((table) => table.name === 'market_sources');
    expect(sources?.columns.map((column) => column.name)).toEqual([
      'marketId',
      'priority',
      'name',
      'url',
    ]);
    expect(storageNames().filter(({ where }) => where === 'market_sources constraint')).toEqual(
      expect.arrayContaining([
        { where: 'market_sources constraint', name: 'market_sources_priority_check' },
        { where: 'market_sources constraint', name: 'market_sources_url_check' },
        { where: 'market_sources constraint', name: 'market_sources_not_empty_check' },
      ]),
    );
    expect(findExcludedIdentifier('rank', 'storage').map((hit) => hit.feature)).toEqual([
      'scoring',
    ]);
  });

  it('names the market times and their CHECKs explicitly, each read by the test above (#22)', () => {
    // ADR-0098, migration 0051: the scheduled times, the judgement zone and the lead-close gap
    // the submission stored beside the close, and the order CHECKs and the gap's own, under the
    // names the API's tests and the migration spell.
    const marketsTable = TABLES.find((table) => table.name === 'markets');
    expect(marketsTable?.columns.map((column) => column.name)).toEqual(
      expect.arrayContaining([
        'openAt',
        'scheduledOpenAt',
        'closeAt',
        'scheduledAnnouncementAt',
        'scheduledJudgementAt',
        'judgementTimeZone',
        'leadCloseGapMinutes',
      ]),
    );
    expect(storageNames().filter(({ where }) => where === 'markets constraint')).toEqual(
      expect.arrayContaining(
        [
          'markets_open_before_close_check',
          'markets_close_by_judgement_check',
          'markets_deadline_by_judgement_check',
          'markets_lead_close_gap_minutes_check',
        ].map((name) => ({ where: 'markets constraint', name })),
      ),
    );
  });

  it('names the market records’ index and the review’s stored values, each read above (#78)', () => {
    // ADR-0099, migration 0052: one market's admin records (the review's editors) under the name
    // the migration and the schema test spell; the review's approval kind, market event types and
    // admin action types, which the test above reads for an excluded feature.
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'admin_actions constraint', name: 'admin_actions_market_target_idx' },
        { where: 'approval_requests.kind value', name: 'market_review' },
        ...['submitted', 'approved', 'rejected', 'reverted', 'open_rescheduled'].map((name) => ({
          where: 'market_events.type value',
          name,
        })),
        ...[
          'market_submit',
          'market_approve',
          'market_reject',
          'market_revert',
          'market_reschedule',
        ].map((name) => ({ where: 'admin_actions.type value', name })),
      ]),
    );
  });

  it('names the rule versions, their CHECKs and the supplement’s stored values, each read above (#80)', () => {
    // ADR-0101, migration 0053: the table of a market's rule versions, the current version on the
    // market, their CHECKs under the names the schema test spells, and the supplement's approval
    // kind, market event type and admin action types, which the test above reads for an excluded
    // feature ('version', 'supplement', 'impact' name none).
    const versions = TABLES.find((table) => table.name === 'market_rule_versions');
    expect(versions?.columns.map((column) => column.name)).toEqual([
      'marketId',
      'version',
      'content',
      'changedItems',
      'reason',
      'settlementImpact',
      'approvalId',
      'requestedBy',
      'createdBy',
      'createdAt',
    ]);
    expect(TABLES.find((table) => table.name === 'markets')?.columns.map((c) => c.name)).toContain(
      'ruleVersion',
    );
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_rule_versions' },
        ...[
          // The primary key as the schema object names it (the migration's is snake_case).
          'market_rule_versions_marketId_version_pk',
          'market_rule_versions_version_check',
          'market_rule_versions_supplement_check',
          'market_rule_versions_reasons_check',
          'market_rule_versions_changed_items_check',
          'market_rule_versions_content_check',
        ].map((name) => ({ where: 'market_rule_versions constraint', name })),
        { where: 'markets constraint', name: 'markets_rule_version_check' },
        { where: 'approval_requests.kind value', name: 'market_supplement' },
        { where: 'market_events.type value', name: 'rules_supplemented' },
        ...[
          'market_supplement_request',
          'market_supplement_approve',
          'market_supplement_reject',
          'market_supplement_retract',
        ].map((name) => ({ where: 'admin_actions.type value', name })),
        ...RULE_VERSION_ITEMS.map((name) => ({
          where: 'market_rule_versions.changed_items value',
          name,
        })),
      ]),
    );
  });

  it('names the pauses, their CHECKs and the pause’s stored values, each read above (#114)', () => {
    // ADR-0102, migration 0054: the table of a market's pauses, its CHECKs and indexes under the
    // names the schema test spells, and the pause's approval kind, market event types and admin
    // action types, which the test above reads for an excluded feature ('pause', 'resume',
    // 'judgeable', 'early_close' name none).
    const pauses = TABLES.find((table) => table.name === 'market_pauses');
    expect(pauses?.columns.map((column) => column.name)).toEqual([
      'id',
      'marketId',
      'reason',
      'note',
      'resultPublishedAt',
      'pausedAt',
      'pausedBy',
      'pauseEventId',
      'reviewResult',
      'endKind',
      'endedAt',
      'endedBy',
      'endEventId',
      'endApprovalId',
    ]);
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_pauses' },
        ...[
          'market_pauses_reason_check',
          'market_pauses_system_actor_check',
          'market_pauses_note_check',
          'market_pauses_result_published_at_check',
          'market_pauses_review_result_check',
          'market_pauses_end_kind_check',
          'market_pauses_end_check',
          'market_pauses_review_check',
          'market_pauses_market_id_lasting_unique',
          'market_pauses_market_id_paused_at_idx',
        ].map((name) => ({ where: 'market_pauses constraint', name })),
        { where: 'approval_requests.kind value', name: 'market_pause_decision' },
        ...['paused', 'resumed'].map((name) => ({ where: 'market_events.type value', name })),
        ...[
          'market_pause',
          'market_pause_decision_request',
          'market_pause_decision_approve',
          'market_pause_decision_reject',
          'market_pause_decision_retract',
        ].map((name) => ({ where: 'admin_actions.type value', name })),
        ...MARKET_PAUSE_REASONS.map((name) => ({ where: 'market_pauses.reason value', name })),
        ...MARKET_PAUSE_REVIEW_RESULTS.map((name) => ({
          where: 'market_pauses.review_result value',
          name,
        })),
        ...MARKET_PAUSE_END_KINDS.map((name) => ({ where: 'market_pauses.end_kind value', name })),
      ]),
    );
  });

  it('names the judgements, their CHECKs and the judgement’s stored values, each read above (#152)', () => {
    // ADR-0103, migration 0055: the table of a market's approved judgements, the current version
    // and deadline on the market, the CHECKs and the scan's index under the names the schema test
    // spells, and the judgement's approval kind, market event type, admin action types and release
    // setting key, which the test above reads for an excluded feature ('judgement', 'provisional',
    // 'dispute', 'evidence', 'void' name none). Not `dispute_until`: that M5 column stays dropped
    // (schema.test.ts).
    const judgements = TABLES.find((table) => table.name === 'market_judgements');
    expect(judgements?.columns.map((column) => column.name)).toEqual([
      'marketId',
      'version',
      'result',
      'sourcePriority',
      'sourceName',
      'sourceUrl',
      'fallbackReason',
      'voidReason',
      'evidenceLinks',
      'evidenceDescription',
      'collectedAt',
      'ruleVersion',
      'eventDeadlineConfirmed',
      'disputeWindowMinutes',
      'publishedAt',
      'disputeDeadline',
      // 정정 사유 (#176, migration 0057).
      'correctionReason',
      'approvalId',
      'registeredBy',
      'approvedBy',
      'provisionalEventId',
      'createdAt',
    ]);
    const marketColumns = TABLES.find((table) => table.name === 'markets')?.columns;
    expect(marketColumns?.map((column) => column.name)).toEqual(
      expect.arrayContaining(['judgementVersion', 'disputeDeadline']),
    );
    expect(marketColumns?.map((column) => column.name)).not.toContain('disputeUntil');
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_judgements' },
        ...[
          // The primary key as the schema object names it (the migration's is snake_case).
          'market_judgements_marketId_version_pk',
          'market_judgements_version_check',
          'market_judgements_source_check',
          'market_judgements_fallback_reason_check',
          'market_judgements_void_reason_check',
          'market_judgements_evidence_check',
          'market_judgements_dispute_check',
          'market_judgements_approver_check',
        ].map((name) => ({ where: 'market_judgements constraint', name })),
        ...[
          'markets_judgement_version_check',
          'markets_provisional_check',
          'markets_provisional_dispute_deadline_idx',
        ].map((name) => ({ where: 'markets constraint', name })),
        { where: 'approval_requests.kind value', name: 'market_judgement' },
        ...['provisional', 'resolved'].map((name) => ({ where: 'market_events.type value', name })),
        ...[
          'market_judgement_request',
          'market_judgement_approve',
          'market_judgement_reject',
          'market_judgement_retract',
        ].map((name) => ({ where: 'admin_actions.type value', name })),
        { where: 'release_settings.key value', name: 'market.dispute_window' },
      ]),
    );
  });

  it('names the judgement incidents, their CHECKs and the incident’s stored values, each read above (#144)', () => {
    // ADR-0165, migration 0080: the table of a SETTLED market's confirmed judgement incident, its
    // keys and CHECKs under the names the schema test spells, and the incident's approval kind and
    // admin action types, which the test above reads for an excluded feature ('incident', 'corrected',
    // 'original', 'evidence' name none).
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_judgement_incidents' },
        ...[
          'market_judgement_incidents_result_check',
          'market_judgement_incidents_confirmer_check',
          'market_judgement_incidents_evidence_check',
        ].map((name) => ({ where: 'market_judgement_incidents constraint', name })),
        { where: 'approval_requests.kind value', name: 'market_judgement_incident' },
        ...[
          'market_judgement_incident_register',
          'market_judgement_incident_confirm',
          'market_judgement_incident_dismiss',
          'market_judgement_incident_retract',
        ].map((name) => ({ where: 'admin_actions.type value', name })),
      ]),
    );
  });

  it('names the judgement compensations, their CHECKs and the compensation’s stored values, each read above (#144)', () => {
    // ADR-0166, migration 0081: the table of a confirmed incident's compensation, its keys and
    // CHECKs under the names the schema test spells, its outcome values, the ledger type and
    // reference, and the compensation's approval kind and admin action types, which the test above
    // reads for an excluded feature ('compensation', 'judgement', 'closed', 'paid' name none —
    // never reward, bonus, withdraw or transfer).
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'judgement_compensations' },
        ...[
          'judgement_compensations_amount_check',
          'judgement_compensations_outcome_check',
          'judgement_compensations_user_reason_check',
          'judgement_compensations_approver_check',
          'judgement_compensations_incident_fk',
          'judgement_compensations_incident_id_user_id_unique',
          'judgement_compensations_market_id_user_id_idx',
          'judgement_compensations_approval_id_idx',
        ].map((name) => ({ where: 'judgement_compensations constraint', name })),
        ...['paid', 'closed'].map((name) => ({
          where: 'judgement_compensations.outcome value',
          name,
        })),
        { where: 'ledger_entry_type value', name: 'JUDGEMENT_COMPENSATION' },
        { where: 'ledger_entries.ref_type value', name: 'judgement_compensation' },
        { where: 'approval_requests.kind value', name: 'market_judgement_compensation' },
        ...[
          'market_judgement_compensation_request',
          'market_judgement_compensation_approve',
          'market_judgement_compensation_reject',
          'market_judgement_compensation_retract',
        ].map((name) => ({ where: 'admin_actions.type value', name })),
      ]),
    );
  });

  it('names the disputes, their CHECKs and the dispute’s stored values, each read above (#175)', () => {
    // ADR-0104, migration 0056: the table of the 판정 이의, the hold mirror on the market, the
    // CHECKs and indexes under the names the schema test spells, the dispute's admin action types
    // and the purge kind, which the test above reads for an excluded feature ('dispute', 'retract',
    // 'dismiss', 'hold', 'purge' name none). Not `disputes` nor `dispute_status`: those M5 names
    // stay dropped (schema.test.ts).
    const disputes = TABLES.find((table) => table.name === 'market_disputes');
    expect(disputes?.columns.map((column) => column.name)).toEqual([
      'id',
      'marketId',
      'judgementVersion',
      'userId',
      'links',
      'reason',
      'status',
      'submittedAt',
      'decidedBy',
      'decidedAt',
      'decisionReason',
      'retractedAt',
      // 정정으로 종결's instant (#176, migration 0057).
      'closedAt',
      'purgedAt',
    ]);
    expect(TABLES.map((table) => table.name)).not.toContain('disputes');
    expect(ENUMS.map((pgEnum) => pgEnum.enumName)).not.toContain('dispute_status');
    expect(TABLES.find((table) => table.name === 'markets')?.columns.map((c) => c.name)).toContain(
      'disputeHoldCount',
    );
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_disputes' },
        ...[
          'market_disputes_judgement_fk',
          'market_disputes_market_id_judgement_version_user_id_unique',
          'market_disputes_status_check',
          'market_disputes_links_check',
          'market_disputes_reason_check',
          'market_disputes_decision_check',
          'market_disputes_retracted_check',
          'market_disputes_purged_check',
          'market_disputes_holding_idx',
          'market_disputes_pending_submitted_at_idx',
          'market_disputes_ended_at_idx',
          'market_disputes_user_id_submitted_at_idx',
        ].map((name) => ({ where: 'market_disputes constraint', name })),
        ...['markets_dispute_hold_count_check', 'markets_dispute_hold_status_check'].map(
          (name) => ({ where: 'markets constraint', name }),
        ),
        ...MARKET_DISPUTE_STATUSES.map((name) => ({ where: 'market_disputes.status value', name })),
        ...['market_dispute_dismiss', 'market_dispute_accept'].map((name) => ({
          where: 'admin_actions.type value',
          name,
        })),
        { where: 'retention_purges.kind value', name: 'market_disputes' },
      ]),
    );
    // The personal table it is (a submitter's), holding no personal probability (the test below).
    expect(personalTables().map((table) => table.name)).toContain('market_disputes');
  });

  it('names the correction’s columns, CHECKs and stored values, each read above (#176)', () => {
    // ADR-0105, migration 0057: the 정정 사유 on a judgement version, the closure's instant on a
    // dispute, the correction mirror on the market and their CHECKs, the new dispute status and
    // the correction's market event type, which the test above reads for an excluded feature
    // ('correction', 'corrected', 'closed', 'pending' name none). No new approval kind or admin
    // action type: a correction is a `market_judgement` request and its four records.
    const columnsOf = (name: string) =>
      TABLES.find((table) => table.name === name)?.columns.map((column) => column.name);
    expect(columnsOf('market_judgements')).toContain('correctionReason');
    expect(columnsOf('market_disputes')).toContain('closedAt');
    expect(columnsOf('markets')).toEqual(
      expect.arrayContaining(['disputeHoldCount', 'correctionPending']),
    );
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        {
          where: 'market_judgements constraint',
          name: 'market_judgements_correction_reason_check',
        },
        { where: 'market_disputes constraint', name: 'market_disputes_closed_check' },
        { where: 'markets constraint', name: 'markets_correction_pending_status_check' },
        { where: 'market_disputes.status value', name: 'closed_by_correction' },
        { where: 'market_events.type value', name: 'judgement_corrected' },
      ]),
    );
    expect(MARKET_DISPUTE_STATUSES).toContain('closed_by_correction');
    expect(MARKET_EVENT_TYPES).toContain('judgement_corrected');
  });

  it('names the delay records, their CHECKs and the record’s stored values, each read above (#142)', () => {
    // ADR-0106, migration 0058: the table of a market's 판정 지연 기록, its CHECKs and index under
    // the names the schema test spells, and the record's market event type and admin action type,
    // which the test above reads for an excluded feature ('delay', 'review', 'recorded' name
    // none). Its status column is the `market_status` enum (no varchar list), and no word of it
    // is the cash-out's `withdraw*`: a record is never taken back (owner answer 2026-11-03 (4)).
    const delays = TABLES.find((table) => table.name === 'market_judgement_delays');
    expect(delays?.columns.map((column) => column.name)).toEqual([
      'id',
      'marketId',
      'reason',
      'nextReviewAt',
      'marketStatus',
      'judgementVersion',
      'recordedBy',
      'recordedAt',
      'eventId',
    ]);
    expect(delays?.columns.find((column) => column.name === 'marketStatus')?.getSQLType()).toBe(
      'market_status',
    );
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_judgement_delays' },
        ...[
          'market_judgement_delays_reason_check',
          'market_judgement_delays_market_status_check',
          'market_judgement_delays_judgement_version_check',
          'market_judgement_delays_next_review_at_check',
          'market_judgement_delays_market_id_event_id_idx',
        ].map((name) => ({ where: 'market_judgement_delays constraint', name })),
        { where: 'market_events.type value', name: 'judgement_delay_recorded' },
        { where: 'admin_actions.type value', name: 'market_delay_record' },
      ]),
    );
    expect(
      Object.keys(VARCHAR_VALUES).filter((key) => key.startsWith('market_judgement_delays')),
    ).toEqual([]);
    // The personal table it is (a recorder's), holding no personal probability (the test below).
    expect(personalTables().map((table) => table.name)).toContain('market_judgement_delays');
  });

  it('names the inbox, the notifications and their keys, their CHECKs and indexes, each read above (#53)', () => {
    // ADR-0157, migration 0078: three personal tables — an inbox per person's account, its
    // notifications and their dedupe keys — under the names the schema test spells, read by the
    // test above for an excluded feature ('notification', 'inbox', 'unread', 'merge' and 'kept'
    // name none; the screen's '안 읽은 수' is never stored as a 'badge', a `scoring` token).
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'notification_inboxes' },
        { where: 'table', name: 'notifications' },
        { where: 'table', name: 'notification_keys' },
        ...[
          'notifications_id_user_id_type_unique',
          'notifications_type_check',
          'notifications_category_check',
          'notifications_params_check',
          'notifications_target_check',
          'notifications_merge_key_check',
          'notifications_event_count_check',
          'notifications_user_id_occurred_at_id_idx',
          'notifications_user_id_unread_idx',
          'notifications_merge_target_uidx',
          'notifications_occurred_at_id_idx',
        ].map((name) => ({ where: 'notifications constraint', name })),
        ...[
          'notification_keys_notification_fk',
          'notification_keys_type_check',
          'notification_keys_event_key_check',
          'notification_keys_notification_id_idx',
        ].map((name) => ({ where: 'notification_keys constraint', name })),
        ...NOTIFICATION_CATEGORIES.map((name) => ({
          where: 'notifications.category value',
          name,
        })),
      ]),
    );
    const notificationsTable = TABLES.find((table) => table.name === 'notifications');
    expect(notificationsTable?.columns.map((column) => column.name)).toEqual([
      'id',
      'userId',
      'type',
      'category',
      'params',
      'target',
      'mergeKey',
      'eventCount',
      'occurredAt',
      'createdAt',
      'readAt',
    ]);
    // No stored name says 'badge', whatever the screen calls its unread count.
    expect(storageNames().filter(({ name }) => /badge/i.test(name))).toEqual([]);
    // Personal tables all three, holding no personal probability (the test below).
    expect(personalTables().map((table) => table.name)).toEqual(
      expect.arrayContaining(['notification_inboxes', 'notifications', 'notification_keys']),
    );
  });

  it('names the price-alert switch, its index, the fourth category, the type and the settings, each read above (#146)', () => {
    // ADR-0183, migration 0085: 'price' and 'alert' name no excluded feature ('pricing' is a
    // paid-purchase token; a price is the 시장가격, never a personal probability — the test below
    // reads `market_watches`, a personal table, for one).
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'market_watches column', name: 'priceAlert' },
        {
          where: 'market_watches constraint',
          name: 'market_watches_price_alert_market_id_user_id_idx',
        },
        { where: 'notifications.category value', name: 'price' },
        { where: 'notification_inboxes.categories_off value', name: 'price' },
        { where: 'notifications.type value', name: 'market_price_moved' },
        { where: 'notification_keys.type value', name: 'market_price_moved' },
        { where: 'release_settings.key value', name: 'price_alert.threshold_pp' },
        { where: 'release_settings.key value', name: 'price_alert.interval_hours' },
      ]),
    );
    expect(personalTables().map((table) => table.name)).toContain('market_watches');
  });

  it('names the visit records, their marker and their purge kind, each read above (#151)', () => {
    // ADR-0170, migration 0082: a market-detail visit is exactly the shape an attendance feature
    // would store, so its names are the plain 'visit' ones — no check-in, attendance, streak or
    // daily bonus (excluded `activity-reward` tokens, read by the test above) — and its marker
    // holds when the records began, nothing personal.
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_visits' },
        { where: 'table', name: 'market_visit_collection' },
        { where: 'market_visits constraint', name: 'market_visits_visit_date_idx' },
        { where: 'market_visit_collection constraint', name: 'market_visit_collection_id_check' },
        { where: 'retention_purges.kind value', name: 'market_visits' },
      ]),
    );
    const columnsOf = (name: string) =>
      TABLES.find((table) => table.name === name)?.columns.map((column) => column.name);
    expect(columnsOf('market_visits')).toEqual(['userId', 'marketId', 'visitDate']);
    expect(columnsOf('market_visit_collection')).toEqual(['id', 'startedAt']);
    // The visits are a person's table, holding no personal probability (the test below); the
    // marker names no account.
    const personal = personalTables().map((table) => table.name);
    expect(personal).toContain('market_visits');
    expect(personal).not.toContain('market_visit_collection');
  });

  it('names the signup allowlist, its keys and its admin action types, each read above (#330)', () => {
    // ADR-0174, migration 0083: the closed test's 가입 허용 목록 — the keyed hash of a number and
    // when it was added, nothing else (330-8, 330-10) — and what its writes record and ask.
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'signup_allowlist' },
        { where: 'signup_allowlist constraint', name: 'signup_allowlist_phone_hash_check' },
        { where: 'approval_requests.kind value', name: 'signup_allowlist_clear' },
        ...[
          'signup_allowlist_add',
          'signup_allowlist_remove',
          'signup_allowlist_clear_request',
          'signup_allowlist_clear_approve',
          'signup_allowlist_clear_reject',
          'signup_allowlist_clear_retract',
        ].map((name) => ({ where: 'admin_actions.type value', name })),
      ]),
    );
    expect(
      TABLES.find((table) => table.name === 'signup_allowlist')?.columns.map(
        (column) => column.name,
      ),
    ).toEqual(['id', 'phoneHash', 'createdAt']);
    // No account column and no key to one: an entry is a number's, not an account's.
    expect(personalTables().map((table) => table.name)).not.toContain('signup_allowlist');
  });

  it('names the market news, its CHECKs, index and admin action types, each read above (#82)', () => {
    // ADR-0184, migration 0086: a market's 관련 소식 — title, source name, source
    // address and publish time (82-5), who added it and when — and what its writes record (82-6).
    // 'news', 'source' and 'published' name no excluded feature (the test above reads each).
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_news' },
        ...[
          'market_news_market_id_published_at_idx',
          'market_news_title_check',
          'market_news_source_name_check',
          'market_news_source_url_check',
          'market_news_published_at_check',
          // The foreign keys as the schema objects name them (the migration's are snake_case).
          'market_news_marketId_markets_id_fk',
          'market_news_createdBy_user_id_fk',
        ].map((name) => ({ where: 'market_news constraint', name })),
        ...['market_news_create', 'market_news_update', 'market_news_delete'].map((name) => ({
          where: 'admin_actions.type value',
          name,
        })),
      ]),
    );
    expect(
      TABLES.find((table) => table.name === 'market_news')?.columns.map((column) => column.name),
    ).toEqual([
      'id',
      'marketId',
      'title',
      'sourceName',
      'sourceUrl',
      'publishedAt',
      'createdBy',
      'createdAt',
      'editedAt',
    ]);
    // No fixed list of values: every column is the operator's text or a time.
    expect(Object.keys(VARCHAR_VALUES).filter((key) => key.startsWith('market_news'))).toEqual([]);
    // The adding admin makes it a personal table, holding no personal probability (below).
    expect(personalTables().map((table) => table.name)).toContain('market_news');
  });

  it('names the validation runs, their CHECKs, index and stored codes, each read above (#402)', () => {
    // ADR-0224, migration 0092: the 자동 검증 기록 — a run of a market's 내용 버전 at the draft
    // write that made it, its submission or its approval, its checks (jsonb: the codes below),
    // result and 경고 무시 사유.
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'market_validation_runs' },
        ...[
          'market_validation_runs_market_id_idx',
          'market_validation_runs_content_version_check',
          'market_validation_runs_occasion_check',
          'market_validation_runs_result_check',
          'market_validation_runs_checks_check',
          'market_validation_runs_approval_result_check',
          'market_validation_runs_warning_reason_check',
          'market_validation_runs_result_unconfirmed_check',
          'market_validation_runs_marketId_markets_id_fk',
          'market_validation_runs_ranBy_user_id_fk',
        ].map((name) => ({ where: 'market_validation_runs constraint', name })),
      ]),
    );
    expect(
      TABLES.find((table) => table.name === 'market_validation_runs')?.columns.map(
        (column) => column.name,
      ),
    ).toEqual([
      'id',
      'marketId',
      'contentVersion',
      'occasion',
      'result',
      'checks',
      'warningReason',
      'resultUnconfirmedReason',
      'ranBy',
      'ranAt',
    ]);
    // The check codes a run stores in its jsonb name no excluded feature either.
    const hits = MARKET_VALIDATION_CHECKS.flatMap((code) =>
      findExcludedIdentifier(code, 'storage').map((hit) => `${code}: ${hit.feature}`),
    );
    expect(hits).toEqual([]);
    // The admin who ran it makes it a personal table, holding no personal probability (below).
    expect(personalTables().map((table) => table.name)).toContain('market_validation_runs');
  });

  it('names the market cancel’s stored values, each read above (#20)', () => {
    // ADR-0117, no migration: the SCHEDULED cancel's approval kind, the one market event type of
    // every path to CANCELLED and the cancel's admin action types — varchar values the test above
    // reads for an excluded feature ('cancel', 'cancelled' name none). A cancelling pause ends
    // with the kinds it had (`early_closed`, `closed_at_close`): no new one.
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'approval_requests.kind value', name: 'market_cancel' },
        { where: 'market_events.type value', name: 'cancelled' },
        ...[
          'market_cancel_request',
          'market_cancel_approve',
          'market_cancel_reject',
          'market_cancel_retract',
        ].map((name) => ({ where: 'admin_actions.type value', name })),
      ]),
    );
    expect(MARKET_PAUSE_END_KINDS).toEqual(['resumed', 'early_closed', 'closed_at_close']);
  });

  it('names the operator settlement retry’s stored value, read above (#145)', () => {
    // ADR-0163, no migration: `admin_actions.type` is varchar(40) with no CHECK, so 145-7's one
    // admin action type is a value the test above reads for an excluded feature.
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'admin_actions.type value', name: 'market_settlement_retry' },
      ]),
    );
  });

  it('names the account type, its values and its index, each read above (#115)', () => {
    // ADR-0108, migration 0059: better-auth's "user" row carries the type (an enum of two values,
    // no varchar list), and the partial unique index keeps one 운영 마켓메이커. The test above reads
    // each for an excluded feature ('member', 'market maker' name none).
    const users = TABLES.find((table) => table.name === 'user');
    const column = users?.columns.find((c) => c.name === 'account_type');
    expect(column?.getSQLType()).toBe('account_type');
    expect(column?.notNull).toBe(true);
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'user column', name: 'account_type' },
        { where: 'user constraint', name: 'user_market_maker_uidx' },
        { where: 'enum', name: 'account_type' },
        { where: 'account_type value', name: 'member' },
        { where: 'account_type value', name: 'market_maker' },
      ]),
    );
    expect(Object.keys(VARCHAR_VALUES).filter((key) => key.startsWith('user.'))).toEqual([]);
  });

  it('names the ledger accounts, their kinds, the events’ columns and types, each read above (#116)', () => {
    // ADR-0109, migration 0060: the ledger moves Coin between ledger accounts of four kinds, and
    // each type names its source — no `transfer`, `reward` or other excluded token (ADR-0107
    // 결정 2 #73 1항 '기획의 말과 이름'), and the 마켓메이커 자금 never as the bare account type.
    const accounts = TABLES.find((table) => table.name === 'ledger_accounts');
    expect(accounts?.columns.map((column) => column.name)).toEqual([
      'id',
      'kind',
      'ownerId',
      'marketId',
      'createdAt',
    ]);
    const entries = TABLES.find((table) => table.name === 'ledger_entries');
    expect(entries?.columns.map((column) => column.name)).toEqual([
      'id',
      'type',
      'amountCoin',
      'fromAccountId',
      'toAccountId',
      'fromBalanceAfterCoin',
      'toBalanceAfterCoin',
      'marketId',
      'refType',
      'refId',
      'idempotencyKey',
      'memo',
      'createdAt',
    ]);
    expect(storageNames()).toEqual(
      expect.arrayContaining([
        { where: 'table', name: 'ledger_accounts' },
        ...[
          'ledger_accounts_shape_check',
          'ledger_accounts_user_uidx',
          'ledger_accounts_treasury_uidx',
          'ledger_accounts_market_uidx',
        ].map((name) => ({ where: 'ledger_accounts constraint', name })),
        { where: 'enum', name: 'ledger_account_kind' },
        ...LEDGER_ACCOUNT_KINDS.map((name) => ({ where: 'ledger_account_kind value', name })),
        ...LEDGER_ENTRY_TYPES.map((name) => ({ where: 'ledger_entry_type value', name })),
        { where: 'balances column', name: 'accountId' },
        { where: 'balances column', name: 'ledgerCoin' },
      ]),
    );
    expect(storageNames()).not.toEqual(
      expect.arrayContaining([{ where: 'markets column', name: 'takerFeeBps' }]),
    );
  });

  it('passes with the payment and coupon structures kept for paid Coin (D9)', () => {
    const tables = TABLES.map((table) => table.name);
    expect(tables).toEqual(
      expect.arrayContaining([
        'payments',
        'payment_events',
        'charge_packages',
        'coupons',
        'coupon_redemptions',
      ]),
    );
    // They would name paid purchase on a screen or in a public response, where it is looked for.
    expect(findExcludedIdentifier('charge_packages', 'api').map((hit) => hit.feature)).toEqual([
      'paid-purchase',
    ]);
    expect(findExcludedIdentifier('charge_packages', 'storage')).toEqual([]);
  });

  it('knows a table of one person through another table, or by an unconstrained account', () => {
    const planted = [
      ...TABLES,
      getTableConfig(
        pgTable('fill_marks', {
          fillId: uuid('fill_id').references(() => schema.fills.id),
          probabilityBp: integer('probability_bp'),
        }),
      ),
      getTableConfig(
        pgTable('watch_notes', { ownerUserId: text('owner_user_id'), note: text('note') }),
      ),
    ];
    expect(
      personalTables(planted)
        .map((table) => table.name)
        .filter((name) => ['fill_marks', 'watch_notes'].includes(name))
        .sort(),
    ).toEqual(['fill_marks', 'watch_notes']);
    expect(personalTables().map((table) => table.name)).not.toContain('categories');
    // #124 (migration 0076): a sale's record has no account column — its fill names the seller —
    // and is one person's all the same, as the planted `fill_marks` above.
    const realizations = TABLES.find((table) => table.name === 'fill_realizations');
    expect(realizations?.columns.map((column) => column.name)).toEqual([
      'fillId',
      'proceedsCoin',
      'costReleasedCoin',
      'realizedPnlCoin',
    ]);
    expect(realizations?.columns.some((column) => holdsAccount(column.name))).toBe(false);
    expect(personalTables().map((table) => table.name)).toContain('fill_realizations');
  });

  it('keeps no buy input or fill price as a personal probability (N02 §10, N04 §5)', () => {
    const tables = personalTables();
    expect(tables.map((table) => table.name)).toEqual(
      expect.arrayContaining([
        'user',
        'profiles',
        'balances',
        'orders',
        'fills',
        'fill_realizations',
        'positions',
        'position_settlements',
        'payment_events',
      ]),
    );
    expect(holdsAccount('userId') && holdsAccount('account_id')).toBe(true);
    expect(holdsAccount('userAgent') || holdsAccount('accountIdentifier')).toBe(false);
    const hits = tables.flatMap((table) => [
      ...(namesPersonalProbability(table.name) ? [table.name] : []),
      ...table.columns
        .filter((column) => namesPersonalProbability(column.name))
        .map((column) => `${table.name}.${column.name}`),
    ]);
    expect(hits).toEqual([]);
  });
});
