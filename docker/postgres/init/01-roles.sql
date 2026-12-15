-- Runs once, on the first start of the postgres container (empty data directory), via
-- psql -v ON_ERROR_STOP=1 as the superuser (POSTGRES_USER) connected to POSTGRES_DB.
-- :"DBNAME" is psql's built-in variable for the connected database, so this file does not
-- hard-code the database name and also serves the `test` profile container.
--
-- Roles (PLAN 6.4):
--   buddha_migrate  DDL. Owns the database (and therefore schema "public" through
--                   pg_database_owner, PG15+) and may create the "drizzle" schema that
--                   holds drizzle.__drizzle_migrations.
--   buddha_app      DML only. No CREATE anywhere. Per-table restrictions
--                   (ledger_entries, market_events, admin_actions, payment_events,
--                   market_watch_events, retention_purges, tags, market_rule_versions,
--                   market_judgements, market_judgement_delays, ledger_accounts, fills, position_settlements, reconciliation_results,
--                   reconciliation_recoveries, market_conflict_declarations, market_liquidity_versions, treasury_issuances,
--                   market_maker_allocations, market_maker_runs, market_maker_recalls, market_maker_controls, fill_classifications,
--                   fill_realizations, regrants,
--                   market_judgement_incidents, judgement_compensations,
--                   market_validation_runs): INSERT/SELECT only;
--                   reconciliation_corrections: no INSERT, UPDATE, DELETE (only its guarded function writes);
--                   market_maker_supply_pending, market_maker_supply_states,
--                   market_maker_supply_intervals: SELECT only, written by their observer triggers;
--                   balances: SELECT and UPDATE of available_coin,
--                   locked_coin, ledger_coin and updated_at only, its rows opened by a trigger;
--                   release_settings, approval_requests, start_grants, start_grant_numbers,
--                   themes, theme_notices, market_pauses, market_disputes, orders, reconciliation_holds,
--                   market_maker_runtime, market_maker_open_attempts, market_maker_reservations: no DELETE —
--                   approval_requests' retention goes through a SECURITY DEFINER function, 0044,
--                   market_disputes' empties a row in place; market_searches,
--                   phone_verification_refused_sends, consent_records, post_revisions,
--                   post_comment_revisions, post_likes, comment_likes, notice_revisions,
--                   profile_item_removals, restriction_end_changes, write_limit_events,
--                   link_uses, notification_keys: no UPDATE; link_flags: no UPDATE but of its
--                   review_action_id column; notifications: no UPDATE but of its params,
--                   event_count, occurred_at and read_at columns; notification_inboxes: no
--                   UPDATE but of its categories_off column; post_comment_counts: SELECT
--                   only, written by its trigger; market_visits: no UPDATE, INSERT of
--                   user_id and market_id only; market_visit_collection: SELECT only;
--                   signup_allowlist: no UPDATE; market_watches: no UPDATE but of its
--                   price_alert column; admin_alerts: INSERT/SELECT only;
--                   admin_alert_deliveries: no DELETE, no UPDATE but of its progress columns;
--                   allowed_sources, interest_keywords: no DELETE, no UPDATE but of the
--                   columns an edit or a switch writes;
--                   claude_runs: no DELETE, no UPDATE but of its completion columns;
--                   collected_items, collection_runs, collection_observations: no UPDATE or DELETE;
--                   calendar_events: no DELETE, UPDATE of editable fields only;
--                   calendar_event_sources and calendar_event_admins: no UPDATE;
--                   issue_groups, issue_evidence, issue_promotions: no UPDATE or DELETE;
--                   source_article_approvals: no UPDATE;
--                   market_semantic_reviews: no UPDATE or DELETE;
--                   issue_draft_runs: no DELETE, UPDATE limited to settlement, tags and lifecycle;
--                   series_schedule_runs: completion only; immutable series_schedule_results;
--                   series_plan_approvals: revocation only; immutable series_plans, series_plan_inputs; series_ideas: decision only;
--                   series, series_occurrences: no DELETE and limited UPDATE; immutable series_rule_versions;
--                   series_schedule_runs: completion only; immutable series_schedule_results;
--                   draft_reviews: no DELETE, UPDATE limited to urgency, reviewer and alerts;
--                   issue_question_candidates, issue_stage_decisions,
--                   issue_draft_match_blocks, issue_question_dismissals, urgent_issue_results: no UPDATE or DELETE;
--                   urgent_issue_requests: lifecycle columns only, no DELETE)
--                   are applied later by migrations with REVOKE
--                   (0001, 0015, 0020, 0021, 0023, 0026, 0030, 0031, 0032, 0033, 0034, 0035,
--                   0036, 0039, 0040, 0041, 0044, 0045, 0049, 0053, 0054, 0055, 0056, 0058,
--                   0060, 0062, 0064, 0065, 0066, 0067, 0069, 0070, 0072, 0073, 0075, 0076, 0077,
--                   0078, 0079, 0080, 0081, 0082, 0083, 0085, 0087, 0092, 0098, 0101, 0102, 0103, 0105, 0106, 0107, 0108, 0109, 0110, 0111, 0112, 0113, 0115),
--                   see bottom.

CREATE ROLE buddha_migrate LOGIN PASSWORD 'buddha';
CREATE ROLE buddha_app LOGIN PASSWORD 'buddha';

-- Owner of the database == pg_database_owner == owner of schema "public" (PostgreSQL 15+),
-- and the owner implicitly holds CREATE on the database (needed for CREATE SCHEMA drizzle).
ALTER DATABASE :"DBNAME" OWNER TO buddha_migrate;

-- buddha_app: connect + resolve objects in "public"; nothing else (PG15+ already revoked
-- CREATE ON SCHEMA public FROM PUBLIC, so buddha_app cannot create tables).
GRANT CONNECT ON DATABASE :"DBNAME" TO buddha_app;
GRANT USAGE ON SCHEMA public TO buddha_app;

-- Default privileges apply only to objects created by the named role (buddha_migrate),
-- i.e. everything drizzle migrations create in "public" from now on.
ALTER DEFAULT PRIVILEGES FOR ROLE buddha_migrate IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO buddha_app;
ALTER DEFAULT PRIVILEGES FOR ROLE buddha_migrate IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO buddha_app;
ALTER DEFAULT PRIVILEGES FOR ROLE buddha_migrate IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO buddha_app;
ALTER DEFAULT PRIVILEGES FOR ROLE buddha_migrate IN SCHEMA public
  GRANT USAGE ON TYPES TO buddha_app;

-- Objects that might already exist (e.g. a restored dump). No-op on a fresh database.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO buddha_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO buddha_app;

-- Later (M2+), the migration that creates the append-only tables adds, in the same
-- migration file, as buddha_migrate (table owner):
--   REVOKE UPDATE, DELETE ON TABLE ledger_entries, market_events, admin_actions FROM buddha_app;
-- and so do 0015 (payment_events: UPDATE, DELETE), 0020 (release_settings: DELETE), 0021
-- (approval_requests: DELETE), 0023 (market_watch_events: UPDATE, DELETE), 0026
-- (market_searches: UPDATE), 0030 (phone_verification_refused_sends: UPDATE), 0031
-- (start_grants, start_grant_numbers: DELETE), 0032 (consent_records: UPDATE), 0033
-- (post_revisions: UPDATE), 0034 (post_comment_revisions: UPDATE; post_comment_counts: INSERT,
-- UPDATE, DELETE — its SECURITY DEFINER trigger writes it as the owner), 0035 (post_likes,
-- comment_likes: UPDATE), 0036 (notice_revisions: UPDATE), 0039 (profile_item_removals: UPDATE),
-- 0040 (restriction_end_changes: UPDATE), 0041 (write_limit_events, link_uses, link_flags:
-- UPDATE — then GRANT UPDATE (review_action_id) ON link_flags, an operator's mark '확인함'),
-- 0044 (retention_purges: UPDATE, DELETE), 0045 (themes, theme_notices: DELETE), 0049 (tags:
-- UPDATE, DELETE — a tag is never renamed or deleted, #17), 0053 (market_rule_versions: UPDATE,
-- DELETE — a rule version is a permanent fact, #80; a trigger refuses both to every role), 0054
-- (market_pauses: DELETE — a pause is a permanent fact, #114; a trigger refuses it to every role
-- and lets an UPDATE only end a lasting pause, once), 0055 (market_judgements: UPDATE, DELETE —
-- a judgement is a permanent fact, #152; a trigger refuses both to every role), 0056
-- (market_disputes: DELETE — a 판정 이의 is a permanent fact, #175; a trigger refuses it to every
-- role and lets an UPDATE only end a pending dispute — decided, retracted or, since 0057 (#176, no
-- REVOKE of its own), closed by a correction — or send an accepted one back to pending (0057), or
-- the retention empty an ended one in place, once), 0058 (market_judgement_delays: UPDATE,
-- DELETE — a 판정 지연 기록 is a permanent fact, #142: a change is a new record, none withdrawn; a
-- trigger refuses both to every role) and 0060 (#116: ledger_accounts: UPDATE, DELETE — a ledger
-- account is never changed or removed, a trigger refuses both to every role and lets only a
-- person's account own a `user` one; balances: INSERT, UPDATE, DELETE — then GRANT UPDATE
-- (available_coin, locked_coin, ledger_coin, updated_at), its rows opened at 0 by a SECURITY
-- DEFINER trigger on ledger_accounts, its total moved only with its ledger total (ledger_coin) at
-- every UPDATE and that held to the ledger at COMMIT; ledger_entries keeps 0001's REVOKE and gains
-- a trigger that refuses UPDATE and DELETE to every role) and 0062 (#119: orders: DELETE — an order
-- is a permanent record, a trigger refuses DELETE to every role and lets an UPDATE only move a
-- resting order forward, its terms frozen; fills: UPDATE, DELETE — a fill is a permanent fact, a
-- trigger refuses both to every role).
-- 0064 (position_settlements: UPDATE, DELETE) and 0065 (reconciliation_results and
-- reconciliation_recoveries: UPDATE, DELETE; reconciliation_holds: DELETE;
-- reconciliation_corrections: INSERT, UPDATE, DELETE). Immutable evidence
-- stays permanent; only a newer failure or approved recovery may advance an active hold.
-- 0066 (market_conflict_declarations: UPDATE, DELETE): a declaration is permanent evidence.
-- 0067 (market_liquidity_versions: UPDATE, DELETE): settings versions are permanent facts.
-- 0069 (treasury_issuances, market_maker_allocations, market_maker_runs: UPDATE, DELETE;
-- market_maker_runtime, market_maker_open_attempts: DELETE): approved financial records and
-- execution observations are retained. Initial runtime is bound to the approved allocation.
-- 0070 (market_maker_recalls: UPDATE, DELETE): each terminal full return or zero completion
-- is permanent and bound to its exact same-transaction BOT_RECALL, if any.
-- 0072 (market_maker_supply_pending, market_maker_supply_states,
-- market_maker_supply_intervals: INSERT, UPDATE, DELETE): only SECURITY DEFINER
-- observation triggers coalesce pending book changes and write final observations.
-- 0073 (market_maker_controls: UPDATE, DELETE): completed two-person controls are permanent.
-- 0075 (fill_classifications: UPDATE, DELETE): approved individual fill classifications are permanent.
-- 0076 (#124: fill_realizations: UPDATE, DELETE): what a member's sale realised on a trade fill
-- is a permanent fact like its fill; a trigger refuses both to every role, and another binds a
-- row to its fill at INSERT (a trade fill, its net proceeds, a member on the selling side).
-- 0077 (#74: regrants: UPDATE, DELETE): a re-grant given is a permanent fact like its REGRANT
-- entry; a trigger refuses both to every role, and others bind a row to its own entry at INSERT
-- and refuse the 운영 마켓메이커's and a closed account's.
-- 0078 (#53: notification_keys: UPDATE; notifications: UPDATE — then GRANT UPDATE (params,
-- event_count, occurred_at, read_at), what a merge and a read write): a dedupe key is never
-- changed, and a trigger holds a notification's other columns, its first read and a read one's
-- content to every role. notification_inboxes kept the default DML until 0079: the writers and
-- the closure lock its rows, which needs UPDATE privilege on some column.
-- 0079 (#56: notification_inboxes: UPDATE — then GRANT UPDATE (categories_off), the member's
-- 수신 설정): the column grant is enough for the row locks, and no app write moves an inbox's
-- user_id (a key update the writers' gate would skip) or created_at.
-- 0080 (#144: market_judgement_incidents: UPDATE, DELETE): a confirmed 판정 오류 사건 is a
-- permanent fact; a trigger refuses both to every role, another binds a row at INSERT to its
-- SETTLED market's paid version and its approved request, and triggers on approval_requests refuse
-- the paid version's registrant as an incident's decider and an approval without its row.
-- 0081 (#144: judgement_compensations: UPDATE, DELETE): a 판정 오류 보상 paid (or recorded
-- '탈퇴로 지급 못 함') is a permanent fact like its JUDGEMENT_COMPENSATION entry; a trigger refuses
-- both to every role, others bind a row at INSERT to its approved request, its confirmed incident,
-- the amount its settlement records owe and its own entry, and triggers on approval_requests
-- refuse the paid version's registrant as an approver and an approval without its listed rows.
-- 0082 (#151: market_visits: INSERT, UPDATE — then GRANT INSERT (user_id, market_id);
-- market_visit_collection: INSERT, UPDATE, DELETE): a visit row is never changed and its Korean
-- date is always the column default, the database clock's, so no app write carries a date; it
-- keeps SELECT and DELETE (the retention purge, which takes no row lock — it cannot without
-- UPDATE). The collection's start is one row the migration writes, read only.
-- 0083 (#330: signup_allowlist: UPDATE): a 가입 허용 목록 entry — the keyed hash of a number —
-- is added and removed by one admin with a reason and emptied by another admin's approval, never
-- changed; buddha_app keeps SELECT, INSERT and DELETE.
-- 0085 (#146: market_watches: UPDATE — then GRANT UPDATE (price_alert), the watch's 가격 변동 알림
-- switch): it keeps SELECT, INSERT (a watch, ON CONFLICT DO NOTHING) and DELETE (an unwatch, the
-- closure); no app write moves a watch's user_id, market_id or watched_at, and the column grant is
-- enough for a row lock.
-- 0087 (#397: admin_alerts: UPDATE, DELETE; admin_alert_deliveries: UPDATE, DELETE — then GRANT
-- UPDATE (status, reason, attempts, next_attempt_at, claimed_at, finished_at), the API
-- dispatcher's progress): an admin alert is never changed or removed; a delivery is never removed,
-- no app write moves it to another alert, account or channel, and the column grant is enough for
-- the dispatcher's row lock (ADR-0218).
-- 0092 (#402: market_validation_runs: UPDATE, DELETE): a 자동 검증 run, stored at a draft write
-- that makes a new 내용 버전, at a review submission and at an approval, is a record — never
-- changed or removed (ADR-0224).
-- 0098 (#434: allowed_sources: DELETE, UPDATE but of name, kind, method, feed_url,
-- category_id, night_collection, expected_interval_minutes, enabled, updated_by and updated_at;
-- interest_keywords: DELETE, UPDATE but of category_id, enabled, updated_by and updated_at): an
-- allowed source or an interest keyword is turned off, never removed, and its domain or text never
-- changes — its admin records name it (ADR-0233).
-- 0101 (#432: claude_runs: DELETE, UPDATE but of status, token counts, cost, result and
-- finished_at). Only a running call may finish, once (ADR-0237).
-- 0102 (#436: collected_items, collection_runs, collection_observations: UPDATE, DELETE). First observations
-- and collection attempts are append-only (ADR-0238).
-- 0103 (#435: calendar_events: DELETE, UPDATE but of editable fields; calendar_event_admins
-- and calendar_event_sources: UPDATE). Membership is replaced as a set (ADR-0239).
-- 0105 (#439: issue_groups, issue_evidence, issue_promotions: UPDATE, DELETE;
-- source_article_approvals: UPDATE). Revocation removes an approval but keeps its audit (ADR-0244).
-- 0106 (#440: market_semantic_reviews: UPDATE, DELETE). Each authorization names one version (ADR-0245).
-- 0107 (#441: issue_draft_runs: DELETE, UPDATE except completion, tags and lifecycle). ADR-0246.
-- 0108 (#442: issue_question_candidates, issue_stage_decisions: UPDATE, DELETE). ADR-0247.
-- 0109 (#443: issue_draft_match_blocks, issue_question_dismissals, urgent_issue_results, urgent_issue_requests:
-- UPDATE, DELETE; urgent_issue_requests grants only input/claim/completion updates). ADR-0248.
-- 0110 (#444: draft_reviews: DELETE, UPDATE except urgency, reviewer and alert state). ADR-0249.
-- 0111 (#446: series, series_rule_versions, series_occurrences: DELETE, UPDATE except lifecycle,
-- schedule and occurrence change review). ADR-0251.
-- 0112 (#448: series_schedule_runs, series_schedule_results: DELETE, UPDATE except completion).
-- 0113 (#449: series_plans, series_ideas, series_plan_inputs, series_plan_approvals: DELETE, UPDATE except decisions or revocation). ADR-0254.
-- 0115 (#414: market_maker_reservations: DELETE). The cycle upserts under the market lock.
-- Only source changes discard a reservation, via the owner’s trigger.
-- Default privileges are applied at CREATE time, so a REVOKE afterwards sticks.
