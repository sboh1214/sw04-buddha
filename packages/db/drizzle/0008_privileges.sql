-- Privileges of buddha_app and PUBLIC. docker/postgres/init/01-roles.sql grants buddha_app
-- SELECT, INSERT, UPDATE and DELETE on every table and EXECUTE on every function by default
-- privileges. Here each table that is a permanent record, or that a trigger alone writes, loses
-- what the app must not do, and a GRANT after a REVOKE gives back the columns the app may
-- change. PostgreSQL gives PUBLIC EXECUTE on a new function, so a guard function that nobody
-- may call loses that too. A new table that needs less than the default adds its own REVOKE
-- under its domain.

-- Accounts: admin actions, approvals, settings, consents, start grants, restrictions, limits.
REVOKE UPDATE, DELETE ON TABLE admin_actions FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE approval_requests FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE consent_records FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE payment_events FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE phone_verification_refused_sends FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE profile_item_removals FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE release_settings FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE restriction_end_changes FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE retention_purges FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE signup_allowlist FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE start_grant_numbers FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE start_grants FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE write_limit_events FROM buddha_app;--> statement-breakpoint
-- Markets: events, watches, rules, pauses, judgements, disputes, tags, themes.
REVOKE UPDATE, DELETE ON TABLE judgement_compensations FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_conflict_declarations FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE market_disputes FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_events FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_judgement_delays FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_judgement_incidents FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_judgements FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_pause_notices FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE market_pauses FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_rule_versions FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE market_searches FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_validation_runs FROM buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE ON TABLE market_visits FROM buddha_app;--> statement-breakpoint
GRANT INSERT (market_id, user_id) ON TABLE market_visits TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_watch_events FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE market_watches FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (price_alert) ON TABLE market_watches TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE tags FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE theme_notices FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE themes FROM buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION check_market_pause_notice_action() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION guard_market_pause_notice() FROM PUBLIC, buddha_app;--> statement-breakpoint
-- Ledger: accounts, entries, orders, fills, settlements, reconciliation, re-grants.
REVOKE INSERT, UPDATE, DELETE ON TABLE balances FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (available_coin, ledger_coin, locked_coin, updated_at) ON TABLE balances TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE fill_classifications FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE fill_realizations FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE fills FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE ledger_accounts FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE ledger_entries FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE orders FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE position_settlements FROM buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE reconciliation_corrections FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE reconciliation_holds FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE reconciliation_recoveries FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE reconciliation_results FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE regrants FROM buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION apply_reconciliation_correction(uuid, text, text) FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ledger_accounts_open_balance() FROM PUBLIC, buddha_app;--> statement-breakpoint
-- Market maker: liquidity, treasury, runs, controls, trials, renewals, the watch.
REVOKE UPDATE, DELETE ON TABLE liquidity_preset_versions FROM buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE maker_watch_evidence FROM buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE maker_watch_position_revisions FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_liquidity_versions FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_maker_allocations FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_maker_controls FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_maker_loss_budget_events FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE market_maker_open_attempts FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_maker_protection_events FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_maker_recalls FROM buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE market_maker_renewal_checks FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE market_maker_reservations FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_maker_runs FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE market_maker_runtime FROM buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE market_maker_supply_intervals FROM buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE market_maker_supply_pending FROM buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE market_maker_supply_states FROM buddha_app;--> statement-breakpoint
REVOKE DELETE ON TABLE market_maker_trial_observations FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE treasury_issuances FROM buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION approval_market_maker_control_link() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION fills_confirm_trial_observation() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION ledger_entries_market_maker_binding() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION liquidity_preset_audit_guard() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION liquidity_preset_audit_payload(public.liquidity_preset_versions) FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION liquidity_preset_guard() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION liquidity_preset_trim(text) FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION liquidity_standard_values() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_fill() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_payout() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_position_change() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_strategy() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_void_binding() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_liquidity_preset_check() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_liquidity_preset_pin() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_liquidity_versions_check_insert() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_liquidity_versions_check_link() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_liquidity_versions_keep_record() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_allocation_open_link() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_allocations_check_insert() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_controls_check_insert() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_controls_check_link() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_keep_record() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_loss_budget_event_guard() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_loss_release_commit() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_prevent_trial_bypass() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_protection_events_guard() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_reservations_invalidate() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_runtime_guard() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_supply_keep_committed_interval() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_supply_mark_pending() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_supply_observe() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_applied() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_expansion_applied() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_expansion_clock() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_keep_loss_timer() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_observation_guard() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION markets_keep_liquidity_versions() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_collect_renewal() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_confirm_renewal() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_confirm_trial_observation() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_mark_trial_insert() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_track_quote_intake() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION record_liquidity_preset_change() FROM PUBLIC, buddha_app;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION record_liquidity_standard() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION sync_liquidity_standard() FROM PUBLIC;--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION treasury_issuances_check_insert() FROM PUBLIC;--> statement-breakpoint
-- Community and notifications: posts, comments, likes, links, notices, alerts.
REVOKE UPDATE, DELETE ON TABLE admin_alert_deliveries FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (attempts, claimed_at, finished_at, next_attempt_at, reason, status) ON TABLE admin_alert_deliveries TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE admin_alerts FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE comment_likes FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE link_flags FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (review_action_id) ON TABLE link_flags TO buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE link_uses FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE notice_revisions FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE notification_inboxes FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (categories_off) ON TABLE notification_inboxes TO buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE notification_keys FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE notifications FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (event_count, occurred_at, params, read_at) ON TABLE notifications TO buddha_app;--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE post_comment_counts FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE post_comment_revisions FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE post_likes FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE post_revisions FROM buddha_app;--> statement-breakpoint
-- Automation: sources, collection, the calendar, Claude runs, issues, drafts, series.
REVOKE UPDATE, DELETE ON TABLE allowed_sources FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (category_id, enabled, expected_interval_minutes, feed_url, kind, name, night_collection, updated_at, updated_by) ON TABLE allowed_sources TO buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE calendar_event_admins FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE calendar_event_sources FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE calendar_events FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (cancelled_at, category_id, ends_at, keywords, memo, respond_from, starts_at, title, updated_at, updated_by) ON TABLE calendar_events TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE claude_outages FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (ended_at, failed_at, retry_at, wait_minutes) ON TABLE claude_outages TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE claude_runs FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (article_approval_id, article_result_known, article_stage, cost_usd_e_7, failure, finished_at, input_tokens, matched_issue_id, matched_market_id, output_tokens, result, same_question_market_id, semantic_warnings, status) ON TABLE claude_runs TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE collected_items FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE collection_observations FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE collection_runs FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE draft_reviews FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (initial_alert_id, next_alert_at, reminder_alert_id, reviewer_id, revision, started_at, urgent_at) ON TABLE draft_reviews TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE interest_keywords FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (category_id, enabled, updated_at, updated_by) ON TABLE interest_keywords TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_draft_match_blocks FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_draft_runs FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (draft_checks, generated_at, lifecycle, market_id, pending_tags, retry_requested_at, theme_suggestion) ON TABLE issue_draft_runs TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_evidence FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_groups FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_promotions FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_question_candidates FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_question_dismissals FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_stage_decisions FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_semantic_reviews FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (revision, rule_version, state, updated_at, updated_by) ON TABLE series TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_ideas FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (decided_by, dismissed_at, series_id) ON TABLE series_ideas TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_occurrences FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (calendar_change, calendar_event_id, calendar_updated_at, close_at, draft_failed_at, draft_failure, event_deadline, market_id, pending_content_version, pending_rule_version, reviewed_calendar_at, rule_version, scheduled_announcement_at, scheduled_judgement_at, scheduled_open_at, target_end, target_start, updated_at) ON TABLE series_occurrences TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_plan_approvals FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (revoked_at) ON TABLE series_plan_approvals TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_plan_inputs FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_plans FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_rule_versions FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_schedule_results FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_schedule_runs FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (failed, finished_at, skipped) ON TABLE series_schedule_runs TO buddha_app;--> statement-breakpoint
REVOKE UPDATE ON TABLE source_article_approvals FROM buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE urgent_issue_requests FROM buddha_app;--> statement-breakpoint
GRANT UPDATE (claimed_at, deferred_item_id, finished_at, input, reason) ON TABLE urgent_issue_requests TO buddha_app;--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE urgent_issue_results FROM buddha_app;
