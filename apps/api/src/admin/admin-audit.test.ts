/**
 * PLAN M6 "보안: … 관리자 라우트 감사 로그 완전성 확인".
 *
 * The individual suites already prove that each admin write leaves the RIGHT `admin_actions`
 * row — `charge-package.controller.test` and `coupon.controller.test` for the catalogue,
 * `admin-markets.controller.test` and `admin-markets-lifecycle.controller.test` for the market
 * transitions, `admin-markets-review.controller.test` for the market review (#78),
 * `admin-seed-opening.controller.test` for the seed markets' bulk prepare and approval (ADR-0213),
 * `admin-markets-supplement.controller.test` for the rule supplements (#80),
 * `admin-markets-liquidity.controller.test` for custom preset versions (#427),
 * `admin-market-pauses.controller.test` for the pauses and their next paths (#114),
 * `admin-market-judgements.controller.test` for the judgements (#152),
 * `admin-market-judgement-delays.controller.test` for the judgement delay records (#142),
 * `admin-market-judgement-incidents.controller.test` for the judgement incidents (#144),
 * `admin-market-judgement-compensations.controller.test` for their compensations (#144),
 * `related-markets.controller.test` for the links between markets,
 * `market-news.controller.test` for the news items' adds, edits and deletes (#82),
 * `moderation.controller.test` for the moderation actions and the dismissals of reports (#50),
 * `restrictions.controller.test` for the writing restrictions and their shortenings and lifts
 * (#185),
 * `admin-themes.controller.test` for the themes, their markets and notices,
 * `admin-categories.controller.test` for the categories' creation, renames, order and hiding,
 * and their 자동 생성 허용 and 범위 설명 (#407),
 * `admin-proposals.controller.test` for the review of market proposals,
 * `release-settings.controller.test` and `release-setting-approvals.controller.test` for the
 * release settings, their change requests and decisions (#331),
 * `admin-accounts.controller.test` for the admin grants and revokes,
 * `notices.controller.test` for the notices' writes, pins and unpins,
 * `signup-allowlist.controller.test` for the signup allowlist's adds, removals and clears (#330) and
 * `link-review.test` for the marks on the repeated-link review list. What none of them can
 * prove is COMPLETENESS: they assert about routes that exist, so an admin write added tomorrow
 * with no audit row would break nothing.
 *
 * This closes that. It discovers every admin route from the module graph — not from a list
 * maintained here — and requires each state-changing one to name the `ADMIN_ACTION_TYPES` value
 * it writes. A new admin mutation fails this test until someone writes down what it records,
 * and a `ADMIN_ACTION_TYPES` value that no route produces fails it too, so the enum cannot
 * drift into fiction either — unless it is RETIRED: written by a route that is gone, and kept so
 * the rows it left still parse and render.
 *
 * Static, and deliberately: it reads route metadata, so it needs no Postgres, no Redis and no
 * file lock, and it runs in every environment.
 */
import { ADMIN_ACTION_TYPES, type AdminActionType } from '@buddha/shared';
import { describe, expect, it } from 'vitest';
import { discoverRoutes, isAdminPath } from '../test/routes.js';

/**
 * What each state-changing admin route appends to `admin_actions`.
 *
 * A route may appear here only if the service behind it inserts that row IN THE SAME
 * TRANSACTION as the effect — an audit row that can commit without its effect, or the other way
 * round, is worse than none. Check the `tx.insert(adminActions)` call or the database trigger
 * that inserts the audit (custom preset revisions in 0125). A route with several outcomes names
 * them all: a release setting change is applied at once or asked for another admin's approval
 * (#331, ADR-0175).
 */
const AUDITED: Readonly<Record<string, AdminActionType | readonly AdminActionType[]>> = {
  'POST /admin/liquidity-presets': 'liquidity_preset_change',
  'POST /admin/market-makers/stop-all': ['market_maker_stop_all', 'release_setting_change'],
  'POST /admin/markets/:marketId/market-maker/settings': [
    'market_maker_control_request',
    'market_maker_control_approve',
  ],
  'POST /admin/markets/:marketId/market-maker/switch': [
    'market_maker_control_request',
    'market_maker_control_approve',
  ],
  'POST /admin/markets/:marketId/market-maker/trial': 'market_maker_trial_approve',
  'POST /admin/markets/:marketId/market-maker/trial/expand': 'market_maker_trial_expand',
  'POST /admin/markets/:marketId/market-maker/control-requests': 'market_maker_control_request',
  'POST /admin/markets/:marketId/market-maker/control-requests/:requestId/approve':
    'market_maker_control_approve',
  'POST /admin/markets/:marketId/market-maker/control-requests/:requestId/reject':
    'market_maker_control_reject',
  'POST /admin/markets/:marketId/market-maker/control-requests/:requestId/retract':
    'market_maker_control_retract',
  'POST /admin/fills/:fillId/classification-requests': 'fill_classification_request',
  'POST /admin/fills/:fillId/classification-requests/:requestId/approve':
    'fill_classification_approve',
  'POST /admin/fills/:fillId/classification-requests/:requestId/reject':
    'fill_classification_reject',
  'POST /admin/fills/:fillId/classification-requests/:requestId/retract':
    'fill_classification_retract',
  'POST /admin/treasury/issue-requests': 'treasury_issue_request',
  'POST /admin/treasury/issue-requests/:id/approve': 'treasury_issue_approve',
  'POST /admin/treasury/issue-requests/:id/reject': 'treasury_issue_reject',
  'POST /admin/treasury/issue-requests/:id/retract': 'treasury_issue_retract',
  'POST /admin/reconciliation/results/:resultId/correction-requests':
    'reconciliation_correction_request',
  'POST /admin/reconciliation/results/:resultId/correction-requests/:requestId/approve':
    'reconciliation_correction_approve',
  'POST /admin/reconciliation/results/:resultId/correction-requests/:requestId/reject':
    'reconciliation_correction_reject',
  'POST /admin/reconciliation/results/:resultId/correction-requests/:requestId/retract':
    'reconciliation_correction_retract',
  'POST /admin/reconciliation/run': 'reconciliation_run',
  'POST /admin/reconciliation/holds/:holdId/recovery-requests': 'reconciliation_recovery_request',
  'POST /admin/reconciliation/holds/:holdId/recovery-requests/:requestId/approve':
    'reconciliation_recovery_approve',
  'POST /admin/reconciliation/holds/:holdId/recovery-requests/:requestId/reject':
    'reconciliation_recovery_reject',
  'POST /admin/reconciliation/holds/:holdId/recovery-requests/:requestId/retract':
    'reconciliation_recovery_retract',
  'POST /admin/charge-packages': 'charge_package_create',
  'PATCH /admin/charge-packages/:id': 'charge_package_update',
  'DELETE /admin/charge-packages/:id': 'charge_package_delete',
  'POST /admin/coupons': 'coupon_create',
  'PATCH /admin/coupons/:id': 'coupon_update',
  'POST /admin/markets': 'market_create',
  'POST /admin/markets/:id/conflicts': 'market_conflict_declare',
  'PATCH /admin/markets/:id': 'market_update',
  'POST /admin/markets/:id/liquidity-settings': 'market_update',
  'POST /admin/markets/:id/semantic-review': 'market_semantic_review',
  'POST /admin/markets/:id/draft-generation': ['market_draft_discard', 'market_draft_request'],
  // #78: the review's writes, each with the market's own review event.
  'POST /admin/markets/:id/submit': ['market_submit', 'theme_market_link'],
  'POST /admin/markets/:id/approve': 'market_approve',
  'POST /admin/markets/:id/reject': 'market_reject',
  'POST /admin/markets/:id/revert': 'market_revert',
  'POST /admin/markets/:id/reschedule': 'market_reschedule',
  // ADR-0213: the seed markets' bulk opening writes the single routes' records, per market in its
  // own transaction — the prepare a revert (a seed 개장 예정 market's alone, not a seed draft's,
  // ADR-0227), two edits (the scheduled open and liquidity version 1) and the submission, each
  // with `bulkBatchId` (as the `market_review` request's payload); the
  // approval the single approval's, which names the batch only through its review request
  // (`approvalId`).
  'POST /admin/seed-opening/prepare': ['market_revert', 'market_update', 'market_submit'],
  'POST /admin/seed-opening/batches/:batchId/approve': 'market_approve',
  // #119: one admin changes an open or paused market's 가격 보호 폭, with the market's own event
  // (`price_protection_changed`).
  'POST /admin/markets/:id/price-protection': 'market_price_protection_change',
  'POST /admin/markets/:id/assigned-admin': 'market_assigned_admin_change',
  // #406: the '결과 선공개 의심' hold and its release, each with the market's own event.
  'POST /admin/markets/:id/known-result-hold': 'market_known_result_hold_set',
  'POST /admin/markets/:id/known-result-hold/release': 'market_known_result_hold_release',
  // #80: a rule supplement is a request, then another admin's decision or its requester's
  // retraction; only the approval also writes the market's event.
  'POST /admin/markets/:id/supplements': 'market_supplement_request',
  'POST /admin/markets/:id/supplements/:requestId/approve': 'market_supplement_approve',
  'POST /admin/markets/:id/supplements/:requestId/reject': 'market_supplement_reject',
  'POST /admin/markets/:id/supplements/:requestId/retract': 'market_supplement_retract',
  // #114: one admin pauses (with the market's `paused` event); the next path is a request, then
  // another admin's decision or its requester's retraction, and only the approval also writes the
  // market's event (`resumed` or `closed`).
  'POST /admin/markets/:id/pause': 'market_pause',
  'POST /admin/markets/:id/pause-notices': 'market_pause_notice',
  'POST /admin/markets/:id/pause-decisions': 'market_pause_decision_request',
  'POST /admin/markets/:id/pause-decisions/:requestId/approve': 'market_pause_decision_approve',
  'POST /admin/markets/:id/pause-decisions/:requestId/reject': 'market_pause_decision_reject',
  'POST /admin/markets/:id/pause-decisions/:requestId/retract': 'market_pause_decision_retract',
  'POST /admin/markets/:id/cancel-requests': 'market_cancel_request',
  'POST /admin/markets/:id/cancel-requests/:requestId/approve': 'market_cancel_approve',
  'POST /admin/markets/:id/cancel-requests/:requestId/reject': 'market_cancel_reject',
  'POST /admin/markets/:id/cancel-requests/:requestId/retract': 'market_cancel_retract',
  // #152: a judgement is a registration, then another admin's decision or its registrant's
  // retraction; only the approval also writes the market's event (`provisional`).
  'POST /admin/markets/:id/judgements': 'market_judgement_request',
  'POST /admin/markets/:id/judgements/:requestId/approve': 'market_judgement_approve',
  'POST /admin/markets/:id/judgements/:requestId/reject': 'market_judgement_reject',
  'POST /admin/markets/:id/judgements/:requestId/retract': 'market_judgement_retract',
  // #144 (ADR-0165): a 판정 오류 사건 is a registration, then another admin's 오류 확인 or 기각 or its
  // registrant's retraction; only the confirmation also writes the incident row — no market event.
  'POST /admin/markets/:id/judgement-incidents': 'market_judgement_incident_register',
  'POST /admin/markets/:id/judgement-incidents/:requestId/confirm':
    'market_judgement_incident_confirm',
  'POST /admin/markets/:id/judgement-incidents/:requestId/dismiss':
    'market_judgement_incident_dismiss',
  'POST /admin/markets/:id/judgement-incidents/:requestId/retract':
    'market_judgement_incident_retract',
  // #144 part 2 (ADR-0166): a 판정 오류 보상 is a request, then another admin's approval — which
  // pays in the same transaction — or 반려, or its requester's retraction; no market event.
  'POST /admin/markets/:id/judgement-compensations': 'market_judgement_compensation_request',
  'POST /admin/markets/:id/judgement-compensations/:requestId/approve':
    'market_judgement_compensation_approve',
  'POST /admin/markets/:id/judgement-compensations/:requestId/reject':
    'market_judgement_compensation_reject',
  'POST /admin/markets/:id/judgement-compensations/:requestId/retract':
    'market_judgement_compensation_retract',
  // #175: a 판정 이의 is decided by one admin, not an approval request; neither decision writes a
  // market event (the member's submission and 철회 are no admin route and write none).
  'POST /admin/markets/:id/disputes/:disputeId/dismiss': 'market_dispute_dismiss',
  'POST /admin/markets/:id/disputes/:disputeId/accept': 'market_dispute_accept',
  // #142: a 판정 지연 기록 is one admin's, not an approval request, with the market's own event
  // (`judgement_delay_recorded`); there is no edit or withdrawal route.
  'POST /admin/markets/:id/judgement-delays': 'market_delay_record',
  // #145 (ADR-0163; 145-7): one admin's 정산 다시 시도 of a settling market. Its `settled` row
  // commits in the payout's transaction, before the shared core; its `failed` row commits with
  // the failure record — the step's attempt and error, which IS a failed attempt's effect — in
  // that record's own transaction, never alone. A refused click (not settling) writes nothing.
  'POST /admin/markets/:id/settlement-retries': 'market_settlement_retry',
  'POST /admin/operations/today': 'operations_daily_check',
  'POST /admin/markets/:id/related': 'market_link',
  'DELETE /admin/markets/:id/related/:relatedMarketId': 'market_unlink',
  'PUT /admin/market-recommendations/:marketId': 'market_recommendation_change',
  // #82 (ADR-0184; 82-6): one admin's 관련 소식 add, edit and delete — the actor and the time, no
  // reason or approval. An edit that changes nothing, and every refusal, write no row.
  'POST /admin/markets/:id/news': 'market_news_create',
  'PATCH /admin/markets/:id/news/:newsId': 'market_news_update',
  'DELETE /admin/markets/:id/news/:newsId': 'market_news_delete',
  'POST /admin/themes': 'theme_create',
  'PATCH /admin/themes/:id': 'theme_update',
  'POST /admin/themes/:id/publish': 'theme_publish',
  'POST /admin/themes/:id/unpublish': 'theme_unpublish',
  'POST /admin/themes/:id/markets': 'theme_market_link',
  // Taking a market out of its representative theme records that too (#409, ADR-0230).
  'DELETE /admin/themes/:id/markets/:marketId': [
    'theme_market_unlink',
    'theme_market_representative',
  ],
  'POST /admin/themes/:id/notices': 'theme_notice_create',
  'PATCH /admin/themes/:id/notices/:noticeId': 'theme_notice_update',
  'POST /admin/themes/:id/notices/:noticeId/hide': 'theme_notice_hide',
  'POST /admin/themes/:id/notices/:noticeId/show': 'theme_notice_show',
  'PUT /admin/themes/:id/markets/:marketId/representative': 'theme_market_representative',
  'PUT /admin/themes/featured': 'theme_featured_order',
  'POST /admin/categories': 'category_create',
  'PATCH /admin/categories/:id': 'category_rename',
  'PUT /admin/categories/order': 'category_reorder',
  'POST /admin/categories/:id/hide': 'category_hide',
  'POST /admin/categories/:id/show': 'category_show',
  // #407 (ADR-0229): on or off, by the value sent.
  'PUT /admin/categories/:id/auto-generation': [
    'category_auto_generation_allow',
    'category_auto_generation_disallow',
  ],
  'PUT /admin/categories/:id/scope-description': 'category_scope_update',
  // #434 (ADR-0233): 허용 출처 and 관심 키워드 — added, changed, and turned on or off by the value.
  'POST /admin/sources': 'allowed_source_create',
  'PUT /admin/sources/:id': 'allowed_source_update',
  'PUT /admin/sources/:id/enabled': ['allowed_source_enable', 'allowed_source_disable'],
  'POST /admin/interest-keywords': 'interest_keyword_create',
  'PUT /admin/interest-keywords/:id/category': 'interest_keyword_update',
  'PUT /admin/interest-keywords/:id/enabled': [
    'interest_keyword_enable',
    'interest_keyword_disable',
  ],
  'POST /admin/calendar': 'calendar_event_create',
  'PUT /admin/calendar/:id': 'calendar_event_update',
  'DELETE /admin/calendar/:id': 'calendar_event_cancel',
  'POST /admin/series-plans': 'series_plan_request',
  'POST /admin/series-plans/inputs': 'series_input_decide',
  'POST /admin/series-plans/ideas/:id/dismiss': 'series_idea_dismiss',
  'POST /admin/series': 'series_create',
  'POST /admin/series/:id/state': 'series_state',
  'PUT /admin/series/:id/rule': 'series_rule',
  'POST /admin/series/:id/occurrences': 'series_occurrence',
  'PUT /admin/series/:id/occurrences/:occurrenceId': 'series_occurrence',
  'POST /admin/series/:id/occurrences/:occurrenceId/calendar-review': 'series_calendar_review',
  'POST /admin/series/:id/occurrences/:occurrenceId/draft': [
    'series_draft',
    'market_create',
    'theme_market_link',
  ],
  'POST /admin/series/:id/occurrences/:occurrenceId/review': [
    'series_change_review',
    'market_update',
  ],
  'POST /admin/issues/:id/promote': 'issue_promote',
  'PUT /admin/draft-reviews/:id': 'draft_reviewer_change',
  'PUT /admin/issues/:id/stage': 'issue_stage_set',
  'POST /admin/issues/urgent': 'issue_urgent_request',
  'POST /admin/issues/:id/dismiss': 'issue_question_dismiss',
  'PUT /admin/issues/feeds/:sourceId': ['source_article_approve', 'source_article_revoke'],
  'POST /admin/payments/:id/refund': 'payment_refund',
  // #331 (ADR-0175): one admin's change is written at once; a two-admin one is a request, then
  // another admin's approval — which writes the change, by the approver, in the same transaction
  // — or 반려, or its requester's retraction.
  'PATCH /admin/release-settings/:key': [
    'release_setting_change',
    'release_setting_change_request',
  ],
  'POST /admin/release-settings/change-requests/:requestId/approve': 'release_setting_change',
  'POST /admin/release-settings/change-requests/:requestId/reject': 'release_setting_change_reject',
  'POST /admin/release-settings/change-requests/:requestId/retract':
    'release_setting_change_retract',
  'POST /admin/admins': 'admin_grant',
  'POST /admin/admins/:userId/revoke': 'admin_revoke',
  'POST /admin/notices': 'notice_create',
  'PUT /admin/notices/:noticeId': 'notice_update',
  'POST /admin/notices/:noticeId/pin': 'notice_pin',
  'POST /admin/notices/:noticeId/unpin': 'notice_unpin',
  'POST /admin/moderation/posts/:postId/hide': 'moderation_post_hide',
  'POST /admin/moderation/comments/:commentId/hide': 'moderation_comment_hide',
  'POST /admin/moderation/users/:userId/warn': 'moderation_warning',
  'POST /admin/moderation/users/:userId/nickname-reset': 'moderation_nickname_reset',
  'POST /admin/moderation/users/:userId/bio-clear': 'moderation_bio_clear',
  'POST /admin/moderation/users/:userId/image-remove': 'moderation_image_remove',
  'POST /admin/moderation/actions/:actionId/cancel': 'moderation_cancel',
  'POST /admin/reports/dismiss': 'report_dismiss',
  'POST /admin/moderation/users/:userId/writing-restriction': 'moderation_writing_restriction',
  'POST /admin/moderation/actions/:actionId/shorten': 'moderation_restriction_shorten',
  'POST /admin/moderation/actions/:actionId/lift': 'moderation_restriction_lift',
  'POST /admin/link-flags/reviews': 'link_flag_review',
  // #139: every account restriction step is a request, then another admin's decision.
  'POST /admin/moderation/users/:userId/account-restriction': 'account_restriction_request',
  'POST /admin/moderation/actions/:actionId/account-restriction/shorten':
    'account_restriction_shorten_request',
  'POST /admin/moderation/actions/:actionId/account-restriction/lift':
    'account_restriction_lift_request',
  'POST /admin/moderation/actions/:actionId/account-restriction/cancel':
    'account_restriction_cancel_request',
  'POST /admin/moderation/account-restriction-requests/:requestId/approve':
    'account_restriction_approve',
  'POST /admin/moderation/account-restriction-requests/:requestId/reject':
    'account_restriction_reject',
  // Owner decision 2026-10-23: the one who asked may retract a request before its decision.
  'POST /admin/moderation/account-restriction-requests/:requestId/retract':
    'account_restriction_retract',
  'POST /admin/proposals/:id/review': 'proposal_review',
  'POST /admin/proposals/:id/adopt': 'proposal_adopt',
  'POST /admin/proposals/:id/market': 'proposal_link',
  'PUT /admin/proposals/:id/internal-memo': 'proposal_memo',
  'POST /admin/proposals/:id/reject': 'proposal_reject',
  // #330 (ADR-0174): one admin adds numbers to the 가입 허용 목록 or removes one (330-1); emptying
  // it is a request, then another admin's approval — which deletes every entry in the same
  // transaction — or 반려, or its requester's retraction (330-2).
  'POST /admin/signup-allowlist': 'signup_allowlist_add',
  'POST /admin/signup-allowlist/remove': 'signup_allowlist_remove',
  'POST /admin/signup-allowlist/clear-requests': 'signup_allowlist_clear_request',
  'POST /admin/signup-allowlist/clear-requests/:requestId/approve':
    'signup_allowlist_clear_approve',
  'POST /admin/signup-allowlist/clear-requests/:requestId/reject': 'signup_allowlist_clear_reject',
  'POST /admin/signup-allowlist/clear-requests/:requestId/retract':
    'signup_allowlist_clear_retract',
};

/**
 * ADMIN_ACTION_TYPES no route writes any more, each with the route that did. The type stays in
 * the enum because deployed `admin_actions` rows carry it and the audit log must still read them;
 * no route may name it again (the AUDITED map above refuses it below).
 */
const RETIRED: Readonly<Partial<Record<AdminActionType, string>>> = {
  // The interim draft → open, `POST /admin/markets/:id/open`, gone with #21 (ADR-0100): a market
  // opens from SCHEDULED alone, recorded by its `opened` event.
  market_open: 'POST /admin/markets/:id/open',
  // The interim one-admin open → closed, `POST /admin/markets/:id/close`, gone with #114
  // (ADR-0102): a market closes at its close, or early from PAUSED by another admin's approval.
  market_close: 'POST /admin/markets/:id/close',
  // The interim one-admin closed → resolved, `POST /admin/markets/:id/resolve`, gone with #152
  // (ADR-0103): a judgement is registered by one admin and approved by another (PROVISIONAL), and
  // the worker confirms it at its dispute deadline.
  market_resolve: 'POST /admin/markets/:id/resolve',
};

const adminRoutes = discoverRoutes().filter((route) => isAdminPath(route.path));
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

describe('admin audit log completeness', () => {
  it('finds the admin surface at all', () => {
    // A guard on the discovery itself: if the walk broke, every assertion below would pass
    // vacuously and this test would go on reporting success while checking nothing.
    expect(adminRoutes.length).toBeGreaterThanOrEqual(15);
    expect(adminRoutes.map((route) => route.key)).toContain(
      'POST /admin/markets/:id/judgements/:requestId/approve',
    );
  });

  it('records an admin_actions row for every state-changing admin route', () => {
    const unaudited = adminRoutes
      .filter((route) => !SAFE_METHODS.has(route.method))
      .filter((route) => AUDITED[route.key] === undefined)
      .map((route) => route.key);
    expect(unaudited).toEqual([]);
  });

  it('leaves read-only admin routes unaudited, on purpose', () => {
    // PLAN 6.2/12 specify an ACTION log, not an access log. Logging reads would multiply the
    // writes of a list route by its page count and record nothing that changed; if the owner
    // ever wants admin reads recorded, that is a new ADMIN_ACTION_TYPES value and a decision
    // about write amplification, not an oversight to fix quietly.
    const audited = adminRoutes
      .filter((route) => SAFE_METHODS.has(route.method))
      .filter((route) => AUDITED[route.key] !== undefined);
    expect(audited).toEqual([]);
  });

  it('uses every active audit type, sharing records only across the declared routes', () => {
    const used = Object.values(AUDITED).flat();
    const retired = Object.keys(RETIRED) as AdminActionType[];
    // Every type is produced by some route: a value nothing writes is a value a reader of the
    // enum would look for in the audit log and never find — unless it is retired, which only
    // history carries.
    expect([...new Set(used), ...retired].sort()).toEqual([...ADMIN_ACTION_TYPES].sort());
    // Every edit makes its admin one of the review's editors — the bulk prepare's too, which
    // makes its preparer an editor (ADR-0213): a record shown with the review (ADR-0219), not an
    // exclusion (the seed prepare's `no_approver` read them until ADR-0227). Keep their
    // shared type explicit, so another accidentally duplicated audit mapping still fails this
    // inventory.
    const routesOf = (audited: AdminActionType) =>
      Object.entries(AUDITED)
        .filter(([, type]) => ([] as AdminActionType[]).concat(type).includes(audited))
        .map(([route]) => route)
        .sort();
    expect(routesOf('market_update')).toEqual([
      'PATCH /admin/markets/:id',
      'POST /admin/markets/:id/liquidity-settings',
      'POST /admin/seed-opening/prepare',
      'POST /admin/series/:id/occurrences/:occurrenceId/review',
    ]);
    // Series drafts share the market and theme paths. Bulk opening shares the review writes.
    const shared: Partial<Record<AdminActionType, readonly string[]>> = {
      market_maker_control_request: [
        'POST /admin/markets/:marketId/market-maker/control-requests',
        'POST /admin/markets/:marketId/market-maker/settings',
        'POST /admin/markets/:marketId/market-maker/switch',
      ],
      market_maker_control_approve: [
        'POST /admin/markets/:marketId/market-maker/control-requests/:requestId/approve',
        'POST /admin/markets/:marketId/market-maker/settings',
        'POST /admin/markets/:marketId/market-maker/switch',
      ],
      series_occurrence: [
        'POST /admin/series/:id/occurrences',
        'PUT /admin/series/:id/occurrences/:occurrenceId',
      ],
      market_create: [
        'POST /admin/markets',
        'POST /admin/series/:id/occurrences/:occurrenceId/draft',
      ],
      theme_market_link: [
        'POST /admin/themes/:id/markets',
        'POST /admin/markets/:id/submit',
        'POST /admin/series/:id/occurrences/:occurrenceId/draft',
      ],
      market_revert: ['POST /admin/markets/:id/revert', 'POST /admin/seed-opening/prepare'],
      market_submit: ['POST /admin/markets/:id/submit', 'POST /admin/seed-opening/prepare'],
      market_approve: [
        'POST /admin/markets/:id/approve',
        'POST /admin/seed-opening/batches/:batchId/approve',
      ],
    };
    for (const [type, routes] of Object.entries(shared) as [AdminActionType, string[]][]) {
      expect(routesOf(type)).toEqual([...routes].sort());
    }
    // A one-admin release setting change and an approved two-admin one write the same record —
    // the one migration 0020's trigger requires of every write (#331, ADR-0175).
    const changes = Object.entries(AUDITED).filter(([, type]) =>
      ([] as AdminActionType[]).concat(type).includes('release_setting_change'),
    );
    expect(changes.map(([route]) => route).sort()).toEqual([
      'PATCH /admin/release-settings/:key',
      'POST /admin/market-makers/stop-all',
      'POST /admin/release-settings/change-requests/:requestId/approve',
    ]);
    // A market's representative theme is set by its route and cleared by taking the market out of
    // that theme, which records it beside the unlink (#409, ADR-0230).
    expect(
      Object.entries(AUDITED)
        .filter(([, type]) =>
          ([] as AdminActionType[]).concat(type).includes('theme_market_representative'),
        )
        .map(([route]) => route)
        .sort(),
    ).toEqual([
      'DELETE /admin/themes/:id/markets/:marketId',
      'PUT /admin/themes/:id/markets/:marketId/representative',
    ]);
    const others = used.filter(
      (type) =>
        type !== 'market_update' &&
        type !== 'release_setting_change' &&
        type !== 'theme_market_representative' &&
        shared[type] === undefined,
    );
    expect(new Set(others).size).toBe(others.length);
    expect(used.filter((type) => retired.includes(type))).toEqual([]);
  });

  it('serves no route a retired type was written by', () => {
    const keys = new Set(adminRoutes.map((route) => route.key));
    expect(Object.values(RETIRED).filter((key) => keys.has(key))).toEqual([]);
  });

  it('audits nothing outside /admin', () => {
    const keys = new Set(adminRoutes.map((route) => route.key));
    expect(Object.keys(AUDITED).filter((key) => !keys.has(key))).toEqual([]);
  });
});
