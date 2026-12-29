-- Automation guards: Claude runs, the 일정 assignments, the draft-only automation account,
-- article approvals, issue drafts, urgent requests and series plans. See
-- 0002_account_guards.sql for what holds in every guard file.

CREATE FUNCTION claude_runs_finish_once() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.status <> 'running' OR NEW.status NOT IN ('succeeded', 'invalid_response', 'provider_error') THEN
    RAISE EXCEPTION 'only a pending Claude call can finish'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER claude_runs_finish_once BEFORE UPDATE ON "claude_runs"
  FOR EACH ROW EXECUTE FUNCTION claude_runs_finish_once();--> statement-breakpoint
-- The service takes this shared lock before its event lock. The role is rechecked here too,
-- without an old assignment ever preventing a later revocation.
CREATE FUNCTION calendar_check_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Make link-only removals conflict even at REPEATABLE READ. A row lock alone
    -- leaves the second snapshot able to see the other, already removed assignee.
    -- Keep the revision chosen by the service and recorded in its audit entry.
    UPDATE calendar_events SET updated_at = updated_at WHERE id = OLD.event_id;
    RETURN OLD;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
  -- At REPEATABLE READ the snapshot can predate a completed revocation even
  -- after taking the advisory lock. A locking read rejects that stale snapshot.
  PERFORM 1 FROM profiles WHERE user_id = NEW.admin_id AND role = 'admin' AND closed_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a calendar assignee must be a current admin'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER calendar_assignment_check BEFORE INSERT OR DELETE ON calendar_event_admins
  FOR EACH ROW EXECUTE FUNCTION calendar_check_assignment();--> statement-breakpoint
-- Replacing a set may temporarily leave it empty. The final state is checked at commit.
CREATE FUNCTION calendar_require_assignee() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE event uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN event := OLD.event_id;
  ELSE event := NEW.id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM calendar_event_admins WHERE event_id = event) THEN
    RAISE EXCEPTION 'a calendar event needs at least one assignment'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER calendar_event_requires_admin AFTER INSERT ON calendar_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION calendar_require_assignee();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER calendar_assignment_required AFTER DELETE ON calendar_event_admins
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION calendar_require_assignee();--> statement-breakpoint
-- The automation account has an address without credentials on the reserved domain. A draft
-- author cannot take a member's address, verify its address or discard its identity.
CREATE FUNCTION guard_automation_identity() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.account_type::text = 'automation' AND
    (NEW.email <> 'draft-author@noemail.buddha.local' OR NEW.email_verified
      OR (TG_OP = 'UPDATE' AND NEW.id IS DISTINCT FROM OLD.id)) THEN
    RAISE EXCEPTION 'the draft author requires its reserved unverified identity'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER user_automation_identity BEFORE INSERT OR UPDATE ON "user"
  FOR EACH ROW EXECUTE FUNCTION guard_automation_identity();--> statement-breakpoint
-- Uses the singleton index instead of an account lookup per holder on hot writes. The market
-- maker passes here. Human-only rows are guarded separately.
CREATE FUNCTION automation_account_id() RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT id FROM "user"
  WHERE account_type NOT IN ('member', 'market_maker') AND account_type::text = 'automation'
$$;--> statement-breakpoint
CREATE FUNCTION refuse_automation_holder() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  author text := automation_account_id();
  column_name text;
BEGIN
  IF author IS NOT NULL THEN
    FOREACH column_name IN ARRAY TG_ARGV LOOP
      IF (to_jsonb(NEW) ->> column_name) = author THEN
        RAISE EXCEPTION 'the draft author cannot own a row of %', TG_TABLE_NAME
          USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
      END IF;
    END LOOP;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_no_automation BEFORE INSERT OR UPDATE OF user_id ON orders
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER positions_no_automation BEFORE INSERT OR UPDATE OF user_id ON positions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER position_settlements_no_automation BEFORE INSERT OR UPDATE OF user_id ON position_settlements
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER ledger_accounts_no_automation BEFORE INSERT OR UPDATE OF owner_id ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('owner_id');--> statement-breakpoint
CREATE TRIGGER fills_no_automation BEFORE INSERT OR UPDATE OF incoming_owner_id, resting_owner_id ON fills
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('incoming_owner_id', 'resting_owner_id');--> statement-breakpoint
-- A foreign key to a real decision does not verify the actor named on the separate permanent
-- record. So every table that names an actor checks its own columns, also a pause that holds
-- ledger writes.
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF user_id, review_started_by, decided_by, market_linked_by ON market_proposals
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id', 'review_started_by', 'decided_by', 'market_linked_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF reporter_id, resolved_by ON reports
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('reporter_id', 'resolved_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON coupons
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON market_links
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF cancelled_by, created_by ON moderation_actions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('cancelled_by', 'created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON restriction_end_changes
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
-- Checks both actors on the whole link.
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE ON theme_markets
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by', 'representative_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON theme_notices
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON themes
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON market_news
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF updated_by ON allowed_sources
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('updated_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF updated_by ON interest_keywords
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('updated_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF updated_by ON calendar_events
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('updated_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF paused_by, ended_by ON market_pauses
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('paused_by', 'ended_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF approved_by, registered_by ON market_judgements
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('approved_by', 'registered_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by, requested_by ON market_rule_versions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by', 'requested_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF decided_by, user_id ON market_disputes
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('decided_by', 'user_id');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF recorded_by ON market_judgement_delays
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('recorded_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF confirmed_by, registered_by ON market_judgement_incidents
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('confirmed_by', 'registered_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF user_id ON market_conflict_declarations
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF ran_by ON market_validation_runs
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('ran_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON market_liquidity_versions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF requested_by, approved_by ON market_maker_controls
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('requested_by', 'approved_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF approved_by, requested_by ON reconciliation_corrections
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('approved_by', 'requested_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF recovered_by ON reconciliation_recoveries
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('recovered_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF actor_id ON reconciliation_results
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('actor_id');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF issued_by ON treasury_issuances
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('issued_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF performed_by ON fill_classifications
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('performed_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF approved_by, requested_by ON judgement_compensations
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('approved_by', 'requested_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF updated_by ON release_settings
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('updated_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF user_id ON payments
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF user_id ON coupon_redemptions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF user_id ON phone_verification_codes
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF user_id ON phone_verifications
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF user_id ON balances
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('user_id');--> statement-breakpoint
CREATE TRIGGER source_article_approvals_no_automation BEFORE INSERT OR UPDATE OF approved_by ON source_article_approvals
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('approved_by');--> statement-breakpoint
CREATE TRIGGER issue_promotions_no_automation BEFORE INSERT OR UPDATE OF admin_id ON issue_promotions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');--> statement-breakpoint
CREATE TRIGGER market_semantic_reviews_no_automation BEFORE INSERT OR UPDATE OF requested_by ON market_semantic_reviews
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('requested_by');--> statement-breakpoint
CREATE TRIGGER issue_stage_decisions_no_automation BEFORE INSERT OR UPDATE OF admin_id ON issue_stage_decisions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');--> statement-breakpoint
CREATE TRIGGER issue_question_dismissals_no_automation BEFORE INSERT OR UPDATE OF admin_id ON issue_question_dismissals
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');--> statement-breakpoint
CREATE TRIGGER urgent_issue_requests_no_automation BEFORE INSERT OR UPDATE OF admin_id ON urgent_issue_requests
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');--> statement-breakpoint
CREATE TRIGGER draft_reviews_no_automation BEFORE INSERT OR UPDATE OF reviewer_id ON draft_reviews
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('reviewer_id');--> statement-breakpoint
CREATE TRIGGER series_no_automation BEFORE INSERT OR UPDATE OF created_by, updated_by ON series
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by','updated_by');--> statement-breakpoint
CREATE TRIGGER series_rule_version_no_automation BEFORE INSERT OR UPDATE OF created_by ON series_rule_versions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER series_occurrence_no_automation BEFORE INSERT OR UPDATE OF created_by ON series_occurrences
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER series_plan_no_automation BEFORE INSERT ON series_plans
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('requested_by');--> statement-breakpoint
CREATE TRIGGER series_idea_no_automation BEFORE INSERT OR UPDATE OF decided_by ON series_ideas
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('decided_by');--> statement-breakpoint
CREATE TRIGGER series_input_no_automation BEFORE INSERT ON series_plan_approvals
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('approved_by');--> statement-breakpoint
-- The draft-only account cannot author a public recommendation (ADR-0241).
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON market_recommendations
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON liquidity_preset_versions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF admin_id ON market_pause_notices
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');--> statement-breakpoint
-- market_events is append-only for the app. The automation account can only record the creation
-- of its own new draft. It cannot act on another market, even one created by an admin.
CREATE FUNCTION guard_automation_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.actor_id IS NOT NULL AND NEW.actor_id = automation_account_id() THEN
    IF NEW.type <> 'created' OR NEW.from_status IS NOT NULL
       OR NEW.to_status IS DISTINCT FROM 'draft'
       OR NOT EXISTS (SELECT FROM markets WHERE id = NEW.market_id AND created_by = NEW.actor_id
                       AND status = 'draft' AND status_event_id IS NULL FOR UPDATE)
       OR EXISTS (SELECT FROM market_events WHERE market_id = NEW.market_id AND type = 'created') THEN
      RAISE EXCEPTION 'the draft author may only create its own draft'
        USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_events_automation BEFORE INSERT OR UPDATE ON market_events
  FOR EACH ROW EXECUTE FUNCTION guard_automation_event();--> statement-breakpoint
-- An author is attribution, not the actor of every later decision. A draft stays private until
-- a real admin submits and approves it. transitionMarket inserts its event first, and only a
-- new matching event can move this market's status.
CREATE FUNCTION guard_automation_market() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  author text := automation_account_id();
  ev market_events%ROWTYPE;
BEGIN
  IF author IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.created_by IS DISTINCT FROM OLD.created_by AND
     author IN (OLD.created_by, NEW.created_by) THEN
    RAISE EXCEPTION 'the draft author cannot be changed'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.created_by <> author THEN RETURN NEW; END IF;

  IF NEW.status IN ('draft', 'review', 'scheduled') AND
     (NEW.open_at IS NOT NULL OR NEW.rule_version IS NOT NULL
      OR NEW.resolved_result IS NOT NULL OR NEW.resolved_at IS NOT NULL
      OR NEW.settled_at IS NOT NULL OR NEW.judgement_version IS NOT NULL) THEN
    RAISE EXCEPTION 'an unpublished draft cannot already be opened or judged'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.status_event_id IS NOT NULL THEN
      RAISE EXCEPTION 'the draft author can only insert a draft'
        USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = OLD.status AND NEW.status_event_id IS NOT DISTINCT FROM OLD.status_event_id THEN
    RETURN NEW;
  END IF;

  SELECT * INTO ev FROM market_events WHERE id = NEW.status_event_id AND market_id = NEW.id;
  IF NOT FOUND OR ev.id <= COALESCE(OLD.status_event_id, 0) THEN
    RAISE EXCEPTION 'an automatic draft transition needs a fresh event for the same market'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'draft' AND OLD.status_event_id IS NULL
    AND ev.type = 'created' AND ev.actor_id = author AND ev.from_status IS NULL AND ev.to_status = 'draft' THEN
    RETURN NEW;
  END IF;
  IF ev.actor_id IS NULL THEN
    IF NOT (OLD.status = 'open' AND NEW.status = 'paused' AND ev.type = 'paused'
            AND ev.payload->>'reason' IS NOT DISTINCT FROM 'ledger_failure')
       AND (OLD.status, NEW.status, ev.type) NOT IN (
       ('scheduled', 'open', 'opened'), ('open', 'closed', 'closed'), ('paused', 'closed', 'closed'),
       ('open', 'cancelled', 'cancelled'), ('paused', 'cancelled', 'cancelled'),
       ('provisional', 'resolved', 'resolved'), ('resolved', 'settling', 'settling'),
       ('settling', 'settled', 'finalized')) THEN
      RAISE EXCEPTION 'this market change needs an admin'
        USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
    END IF;
  ELSIF NOT EXISTS (SELECT FROM profiles WHERE user_id = ev.actor_id AND role = 'admin'
                    AND closed_at IS NULL FOR SHARE) THEN
    RAISE EXCEPTION 'only an admin can act on a generated market'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  -- A judgement correction updates the ordering key without changing status.
  IF OLD.status = 'provisional' AND NEW.status = 'provisional' AND ev.type = 'judgement_corrected'
     AND ev.from_status IS NULL AND ev.to_status IS NULL THEN RETURN NEW; END IF;
  IF OLD.status_event_id IS NULL OR ev.from_status IS DISTINCT FROM OLD.status
    OR ev.to_status IS DISTINCT FROM NEW.status
    OR (OLD.status = 'draft' AND (NEW.status <> 'review' OR ev.type <> 'submitted'))
    OR (NEW.status = 'review' AND OLD.status NOT IN ('draft', 'scheduled'))
    OR (OLD.status = 'scheduled' AND NEW.status = 'review' AND (
      ev.type <> 'approval_released' OR ev.payload->>'releasedApprovalId' IS DISTINCT FROM
        (SELECT payload->>'approvalId' FROM market_events WHERE id = OLD.status_event_id)))
    OR (OLD.status = 'review' AND NEW.status NOT IN ('draft', 'scheduled'))
    OR (NEW.status = 'scheduled' AND (OLD.status <> 'review' OR ev.type <> 'approved')) THEN
    RAISE EXCEPTION 'a generated draft cannot bypass review'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.status IN ('review', 'scheduled') AND NOT EXISTS (
    SELECT FROM approval_requests a WHERE a.id::text = ev.payload->>'approvalId'
      AND a.kind = 'market_review' AND a.target_type = 'market' AND a.target_id = NEW.id::text
      AND ((NEW.status = 'review' AND a.requested_by = ev.actor_id AND a.status = 'pending'
          AND a.requested_at = ev.created_at)
        OR (NEW.status = 'scheduled' AND a.decided_by = ev.actor_id AND a.status = 'approved'
          AND a.id::text = (SELECT payload->>'approvalId' FROM market_events WHERE id = OLD.status_event_id)))
  ) THEN
    RAISE EXCEPTION 'a generated draft needs its matching review request'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.status = 'draft' AND NOT EXISTS (
    SELECT FROM approval_requests a JOIN market_events previous ON previous.id = OLD.status_event_id
    WHERE a.kind = 'market_review' AND a.target_type = 'market' AND a.target_id = NEW.id::text
      AND a.id::text = previous.payload->>'approvalId' AND a.id::text = ev.payload->>'approvalId'
      AND ((OLD.status = 'scheduled' AND ev.type = 'reverted' AND a.status = 'approved')
        OR (OLD.status = 'review' AND (
          (ev.type IN ('reverted','rejected') AND a.status = 'rejected'
            AND a.decided_by = ev.actor_id AND a.decided_at = ev.created_at)
          OR (ev.type = 'reverted' AND a.status = 'retracted'
            AND a.requested_by = ev.actor_id AND a.retracted_at = ev.created_at))))
  ) THEN
    RAISE EXCEPTION 'the review must end before the market returns to draft'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER markets_automation BEFORE INSERT OR UPDATE OF created_by, status, status_event_id,
  open_at, rule_version, resolved_result, resolved_at, settled_at, judgement_version ON markets
  FOR EACH ROW EXECUTE FUNCTION guard_automation_market();--> statement-breakpoint
-- An approved draft's content stays as reviewed until approval_released, the transition that
-- precedes the edit in the same transaction. Rescheduling is separate.
CREATE FUNCTION guard_automation_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.created_by = automation_account_id() AND
     (NEW.title, NEW.description, NEW.background_links, NEW.yes_explanation, NEW.no_explanation,
      NEW.yes_condition, NEW.no_condition, NEW.event_deadline, NEW.fallback_condition,
      NEW.judgement_as_of, NEW.long_delay_days, NEW.delay_handling, NEW.close_at,
      NEW.scheduled_announcement_at, NEW.scheduled_judgement_at, NEW.judgement_time_zone,
      NEW.current_liquidity_version, NEW.content_version)
     IS DISTINCT FROM
     (OLD.title, OLD.description, OLD.background_links, OLD.yes_explanation, OLD.no_explanation,
      OLD.yes_condition, OLD.no_condition, OLD.event_deadline, OLD.fallback_condition,
      OLD.judgement_as_of, OLD.long_delay_days, OLD.delay_handling, OLD.close_at,
      OLD.scheduled_announcement_at, OLD.scheduled_judgement_at, OLD.judgement_time_zone,
      OLD.current_liquidity_version, OLD.content_version) THEN
    RAISE EXCEPTION 'release approval before editing generated content'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER markets_automation_approval BEFORE UPDATE ON markets
  FOR EACH ROW WHEN (OLD.status = 'scheduled' OR NEW.status = 'scheduled')
  EXECUTE FUNCTION guard_automation_approval();--> statement-breakpoint
CREATE FUNCTION guard_automation_sources() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  current_status market_status;
BEGIN
  FOR current_status IN SELECT status FROM markets
    WHERE id IN (OLD.market_id, NEW.market_id) AND created_by = automation_account_id()
    ORDER BY id FOR SHARE
  LOOP
    IF current_status = 'scheduled' THEN
      RAISE EXCEPTION 'release approval before editing generated sources'
        USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_sources_automation BEFORE INSERT OR UPDATE OR DELETE ON market_sources
  FOR EACH ROW EXECUTE FUNCTION guard_automation_sources();--> statement-breakpoint
-- Even a change followed immediately by a restore requires another explicit review.
CREATE FUNCTION invalidate_article_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM public.source_article_approvals WHERE source_id = OLD.id;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER allowed_sources_revoke_article_approval
AFTER UPDATE ON allowed_sources FOR EACH ROW
WHEN (OLD.* IS DISTINCT FROM NEW.*)
EXECUTE FUNCTION invalidate_article_approval();--> statement-breakpoint
-- A second write in the same millisecond must invalidate the first reviewer's snapshot.
CREATE FUNCTION advance_source_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.updated_at := GREATEST(NEW.updated_at, OLD.updated_at + interval '1 millisecond');
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER allowed_sources_advance_revision BEFORE UPDATE ON allowed_sources
FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION advance_source_revision();--> statement-breakpoint
CREATE FUNCTION issue_draft_keep_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.market_id IS NOT NULL AND
      (NEW.market_id, NEW.generated_at, NEW.theme_suggestion, NEW.draft_checks)
        IS DISTINCT FROM (OLD.market_id, OLD.generated_at, OLD.theme_suggestion, OLD.draft_checks) THEN
    RAISE EXCEPTION 'issue draft origin is immutable' USING ERRCODE = '23514';
  END IF;
  -- A failed replacement returns to discarded on the same content version.
  -- Reject delayed replays, and never consume evidence older than a request.
  -- Submission deliberately writes active even for an active draft. A
  -- reversion after review must invalidate an earlier discard confirmation.
  IF OLD.lifecycle IS NOT NULL THEN
    NEW.lifecycle_revision := OLD.lifecycle_revision + 1;
    IF NEW.lifecycle IS DISTINCT FROM OLD.lifecycle THEN
      NEW.requested_at := CASE WHEN NEW.lifecycle = 'requested' THEN clock_timestamp() ELSE NULL END;
    END IF;
  END IF;
  RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER issue_draft_keep_origin BEFORE UPDATE ON "issue_draft_runs"
  FOR EACH ROW EXECUTE FUNCTION issue_draft_keep_origin();--> statement-breakpoint
-- Queued to claimed to finished, or queued to failed without dispatch. A cleared input is never
-- restored, a claim never reset and a terminal receipt never revised.
CREATE FUNCTION guard_urgent_issue_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.finished_at IS NOT NULL OR NEW.input IS NOT NULL
    OR (OLD.claimed_at IS NOT NULL AND (NEW.claimed_at IS DISTINCT FROM OLD.claimed_at OR NEW.finished_at IS NULL)) THEN
    RAISE EXCEPTION 'invalid urgent request transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER urgent_issue_transition BEFORE UPDATE ON urgent_issue_requests
  FOR EACH ROW EXECUTE FUNCTION guard_urgent_issue_request();--> statement-breakpoint
-- Even a change followed by a restoration invalidates consent.
CREATE FUNCTION revoke_series_plan_input() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE series_plan_approvals SET revoked_at=clock_timestamp()
    WHERE kind=TG_ARGV[0] AND target_id=OLD.id AND revoked_at IS NULL;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER theme_input_changed AFTER UPDATE OF name, updated_at ON themes
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.updated_at IS DISTINCT FROM NEW.updated_at)
  EXECUTE FUNCTION revoke_series_plan_input('theme');--> statement-breakpoint
CREATE TRIGGER calendar_input_changed AFTER UPDATE ON calendar_events
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.updated_at IS DISTINCT FROM NEW.updated_at
    OR OLD.starts_at IS DISTINCT FROM NEW.starts_at OR OLD.ends_at IS DISTINCT FROM NEW.ends_at
    OR OLD.cancelled_at IS DISTINCT FROM NEW.cancelled_at OR OLD.category_id IS DISTINCT FROM NEW.category_id)
  EXECUTE FUNCTION revoke_series_plan_input('event');
