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
 * `release-settings.controller.test` for the release settings,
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
 * drift into fiction either.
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
 * that inserts the audit (`record_liquidity_preset_change` for custom preset revisions). A route
 * that writes several names them all.
 */
const AUDITED: Readonly<Record<string, AdminActionType | readonly AdminActionType[]>> = {
  'POST /admin/liquidity-presets': 'liquidity_preset_change',
  'POST /admin/market-makers/stop-all': ['market_maker_stop_all', 'release_setting_change'],
  'POST /admin/market-makers/resume-all': ['market_maker_resume_all', 'release_setting_change'],
  'POST /admin/markets/:marketId/market-maker/settings': 'market_maker_control',
  'POST /admin/markets/:marketId/market-maker/switch': 'market_maker_control',
  'POST /admin/markets/:marketId/market-maker/increase': 'market_maker_control',
  'POST /admin/markets/:marketId/market-maker/trial': 'market_maker_trial_approve',
  'POST /admin/markets/:marketId/market-maker/trial/expand': 'market_maker_trial_expand',
  'POST /admin/fills/:fillId/classifications': 'fill_classification',
  'POST /admin/treasury/issuances': 'treasury_issue',
  'POST /admin/reconciliation/results/:resultId/correction-requests':
    'reconciliation_correction_request',
  'POST /admin/reconciliation/results/:resultId/correction-requests/:requestId/approve':
    'reconciliation_correction_approve',
  'POST /admin/reconciliation/results/:resultId/correction-requests/:requestId/reject':
    'reconciliation_correction_reject',
  'POST /admin/reconciliation/results/:resultId/correction-requests/:requestId/retract':
    'reconciliation_correction_retract',
  'POST /admin/reconciliation/run': 'reconciliation_run',
  'POST /admin/reconciliation/holds/:holdId/recover': 'reconciliation_recovery',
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
  // own transaction — the prepare two edits (the scheduled open and liquidity version 1) and the
  // submission, each with `bulkBatchId` (as the `market_review` request's payload); the
  // approval the single approval's, which names the batch only through its review request
  // (`approvalId`).
  'POST /admin/seed-opening/prepare': ['market_update', 'market_submit'],
  'POST /admin/seed-opening/batches/:batchId/approve': 'market_approve',
  // #119: one admin changes an open or paused market's 가격 보호 폭, with the market's own event
  // (`price_protection_changed`).
  'POST /admin/markets/:id/price-protection': 'market_price_protection_change',
  'POST /admin/markets/:id/assigned-admin': 'market_assigned_admin_change',
  // #406: the '결과 선공개 의심' hold and its release, each with the market's own event.
  'POST /admin/markets/:id/known-result-hold': 'market_known_result_hold_set',
  'POST /admin/markets/:id/known-result-hold/release': 'market_known_result_hold_release',
  // #80: a rule supplement is a request, then an admin's decision or its requester's
  // retraction; only the approval also writes the market's event.
  'POST /admin/markets/:id/supplements': 'market_supplement_request',
  'POST /admin/markets/:id/supplements/:requestId/approve': 'market_supplement_approve',
  'POST /admin/markets/:id/supplements/:requestId/reject': 'market_supplement_reject',
  'POST /admin/markets/:id/supplements/:requestId/retract': 'market_supplement_retract',
  // #114: one admin pauses (with the market's `paused` event) and one takes the next path (with its
  // `resumed`, `closed` or `cancelled` event); one cancels a scheduled market (`cancelled`).
  'POST /admin/markets/:id/pause': 'market_pause',
  'POST /admin/markets/:id/pause-notices': 'market_pause_notice',
  'POST /admin/markets/:id/pause-decisions': 'market_pause_decision',
  'POST /admin/markets/:id/cancel': 'market_cancel',
  // #152: a judgement is a registration, then an admin's decision or its registrant's
  // retraction; only the approval also writes the market's event (`provisional`).
  'POST /admin/markets/:id/judgements': 'market_judgement_request',
  'POST /admin/markets/:id/judgements/:requestId/approve': 'market_judgement_approve',
  'POST /admin/markets/:id/judgements/:requestId/reject': 'market_judgement_reject',
  'POST /admin/markets/:id/judgements/:requestId/retract': 'market_judgement_retract',
  // #144 (ADR-0165): a 판정 오류 사건 is a registration, then an admin's 오류 확인 or 기각 or its
  // registrant's retraction; only the confirmation also writes the incident row — no market event.
  'POST /admin/markets/:id/judgement-incidents': 'market_judgement_incident_register',
  'POST /admin/markets/:id/judgement-incidents/:requestId/confirm':
    'market_judgement_incident_confirm',
  'POST /admin/markets/:id/judgement-incidents/:requestId/dismiss':
    'market_judgement_incident_dismiss',
  'POST /admin/markets/:id/judgement-incidents/:requestId/retract':
    'market_judgement_incident_retract',
  // #144 part 2 (ADR-0166): a 판정 오류 보상 is a request, then an admin's approval — which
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
  'POST /admin/issues/:id/draft-retry': 'issue_draft_retry',
  'PUT /admin/issues/feeds/:sourceId': ['source_article_approve', 'source_article_revoke'],
  'POST /admin/payments/:id/refund': 'payment_refund',
  'PATCH /admin/release-settings/:key': 'release_setting_change',
  'POST /admin/release-settings/launch-values': 'release_setting_change',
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
  'POST /admin/moderation/users/:userId/account-restriction': 'moderation_account_restriction',
  'POST /admin/proposals/:id/review': 'proposal_review',
  'POST /admin/proposals/:id/adopt': 'proposal_adopt',
  'POST /admin/proposals/:id/market': 'proposal_link',
  'PUT /admin/proposals/:id/internal-memo': 'proposal_memo',
  'POST /admin/proposals/:id/reject': 'proposal_reject',
  // #330 (ADR-0174): the 가입 허용 목록.
  'POST /admin/signup-allowlist': 'signup_allowlist_add',
  'POST /admin/signup-allowlist/remove': 'signup_allowlist_remove',
  'POST /admin/signup-allowlist/clear': 'signup_allowlist_clear',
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

  it('uses every audit type, sharing records only across the declared routes', () => {
    const used = Object.values(AUDITED).flat();
    // Every type is produced by some route: a value nothing writes is a value a reader of the
    // enum would look for in the audit log and never find.
    expect([...new Set(used)].sort()).toEqual([...ADMIN_ACTION_TYPES].sort());
    // Every edit makes its admin one of the review's editors — the bulk prepare's too, which
    // makes its preparer an editor (ADR-0213): a record shown with the review (ADR-0219), not an
    // exclusion. Keep their shared type explicit, so another accidentally duplicated audit mapping
    // still fails this inventory.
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
      market_maker_control: [
        'POST /admin/markets/:marketId/market-maker/increase',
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
      market_submit: ['POST /admin/markets/:id/submit', 'POST /admin/seed-opening/prepare'],
      market_approve: [
        'POST /admin/markets/:id/approve',
        'POST /admin/seed-opening/batches/:batchId/approve',
      ],
    };
    for (const [type, routes] of Object.entries(shared) as [AdminActionType, string[]][]) {
      expect(routesOf(type)).toEqual([...routes].sort());
    }
    // Every write of a release setting leaves the record `release_settings_change_recorded`
    // requires.
    const changes = Object.entries(AUDITED).filter(([, type]) =>
      ([] as AdminActionType[]).concat(type).includes('release_setting_change'),
    );
    expect(changes.map(([route]) => route).sort()).toEqual([
      'PATCH /admin/release-settings/:key',
      'POST /admin/market-makers/resume-all',
      'POST /admin/market-makers/stop-all',
      'POST /admin/release-settings/launch-values',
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
  });

  it('audits nothing outside /admin', () => {
    const keys = new Set(adminRoutes.map((route) => route.key));
    expect(Object.keys(AUDITED).filter((key) => !keys.has(key))).toEqual([]);
  });
});
