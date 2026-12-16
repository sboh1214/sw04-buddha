ALTER TABLE "market_maker_protection_events" DROP CONSTRAINT "market_maker_protection_events_state_check";--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" DROP CONSTRAINT "market_maker_protection_events_reason_check";--> statement-breakpoint
DROP INDEX "market_maker_protection_events_market_unique";--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD COLUMN "trial_cap" integer;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD COLUMN "trial_action_id" uuid;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD COLUMN "trial_after_fill_id" bigint;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD COLUMN "trial_start_imbalance" integer;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD COLUMN "trial_fault_count" bigint;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD COLUMN "trial_generation" bigint;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_events_trial_action_id_admin_actions_id_fk" FOREIGN KEY ("trial_action_id") REFERENCES "public"."admin_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_maker_protection_market_idx" ON "market_maker_protection_events" USING btree ("market_id","id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_protection_trial_action_unique" ON "market_maker_protection_events" USING btree ("trial_action_id");--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD CONSTRAINT "market_liquidity_versions_trial_cap_check" CHECK ("market_liquidity_versions"."trial_cap" IS NULL OR ("market_liquidity_versions"."m15_rules" AND "market_liquidity_versions"."trial_cap" BETWEEN 1 AND 1000000));--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_transition_check" CHECK ((
        "market_maker_protection_events"."state"='protected' AND "market_maker_protection_events"."reason" IN ('directional_flow','cumulative_risk')
        AND "market_maker_protection_events"."trial_action_id" IS NULL AND "market_maker_protection_events"."trial_after_fill_id" IS NULL
        AND "market_maker_protection_events"."trial_start_imbalance" IS NULL AND "market_maker_protection_events"."trial_fault_count" IS NULL
        AND "market_maker_protection_events"."trial_generation" IS NULL
      ) OR (
        "market_maker_protection_events"."state"='trial' AND "market_maker_protection_events"."reason"='trial_approved' AND "market_maker_protection_events"."trial_action_id" IS NOT NULL
        AND "market_maker_protection_events"."trial_after_fill_id" IS NOT NULL AND "market_maker_protection_events"."trial_after_fill_id">=0
        AND "market_maker_protection_events"."trial_start_imbalance" IS NOT NULL
        AND "market_maker_protection_events"."trial_fault_count" IS NOT NULL AND "market_maker_protection_events"."trial_fault_count">=0
        AND "market_maker_protection_events"."trial_generation" IS NOT NULL AND "market_maker_protection_events"."trial_generation">=2
      ));
--> statement-breakpoint
-- 0099 plus immutable trial capacity on every control version.
CREATE OR REPLACE FUNCTION market_liquidity_versions_check_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE m markets%ROWTYPE; cur market_liquidity_versions%ROWTYPE;
BEGIN
  -- The application has these already. Direct INSERT writers must use the same order.
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  SELECT * INTO m FROM markets WHERE id = NEW.market_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'liquidity market does not exist' USING ERRCODE = 'foreign_key_violation';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE user_id = NEW.created_by AND role = 'admin') THEN
    RAISE EXCEPTION 'liquidity version requires a current admin' USING ERRCODE = 'check_violation';
  END IF;
  IF m.status='open' AND EXISTS(SELECT 1 FROM market_maker_controls c WHERE c.market_id=m.id
    AND c.applied_txid=pg_current_xact_id()::text AND c.action IN ('settings','increase')
    AND c.before_version=m.current_liquidity_version AND c.after_version=NEW.version
    AND c.approved_by=NEW.created_by AND c.performed_at=NEW.created_at) THEN
    SELECT * INTO cur FROM market_liquidity_versions v
      WHERE v.market_id = m.id AND v.version = m.current_liquidity_version;
    IF NEW.m15_rules IS DISTINCT FROM cur.m15_rules THEN
      RAISE EXCEPTION 'a control version keeps the market''s M15 rules marker'
        USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.trial_cap IS DISTINCT FROM cur.trial_cap THEN
      RAISE EXCEPTION 'a control version keeps the trial cap' USING ERRCODE='check_violation';
    END IF;
    IF NEW.supply_increase_cap IS DISTINCT FROM cur.supply_increase_cap
       OR NEW.supply_decrease_cap IS DISTINCT FROM cur.supply_decrease_cap THEN
      RAISE EXCEPTION 'a control version keeps the market''s supply caps'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF m.status NOT IN ('draft', 'review') OR m.opened_liquidity_version IS NOT NULL
     OR NEW.version <> COALESCE(m.current_liquidity_version, 0) + 1 THEN
    RAISE EXCEPTION 'liquidity version requires the next version of a draft or a market in review'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- #420. Only actual stops increment the generation without a control or
-- an approved trial. Pause and hold records are permanent. Counting both
-- parts of one failure is safe: only an increase since approval matters.
CREATE FUNCTION market_maker_trial_fault_count(mid uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT r.control_generation-1
    - (SELECT count(*) FROM market_maker_controls c WHERE c.market_id=mid)
    - (SELECT count(*) FROM market_maker_protection_events t WHERE t.market_id=mid AND t.state='trial')
    + (SELECT count(*) FROM market_pauses p WHERE p.market_id=mid AND p.reason='ledger_failure')
    + (SELECT count(*) FROM reconciliation_holds h LEFT JOIN reconciliation_results a ON a.id=h.failure_result_id
       WHERE h.market_id=mid AND (h.legacy_pause_id IS NOT NULL OR a.facts->>'status' IN ('open','paused')))
    FROM market_maker_runtime r WHERE r.market_id=mid
$$;
--> statement-breakpoint
-- One opaque identity for a particular stop. Version and control generation
-- are compared separately. A stale or repeated decision cannot renew capacity.
CREATE FUNCTION market_maker_trial_incident(mid uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE last_event market_maker_protection_events%ROWTYPE;
        faults bigint := market_maker_trial_fault_count(mid);
BEGIN
  SELECT * INTO last_event FROM market_maker_protection_events
    WHERE market_id=mid ORDER BY id DESC LIMIT 1;
  IF last_event.state='protected' OR faults>coalesce(last_event.trial_fault_count,0) THEN
    RETURN encode(sha256(convert_to(mid::text || '/' || coalesce(last_event.id,0)::text
      || '/' || faults::text,'UTF8')),'hex');
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- #420. The same three mandatory integer stages as resume (0073).
-- Pin existing rows in key order. Missing/undecided values never qualify.
CREATE FUNCTION market_maker_trial_stages_ready() RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
  WITH stages AS MATERIALIZED (
    SELECT key, CASE WHEN jsonb_typeof(value)='number' THEN value::numeric END AS bp
    FROM release_settings
    WHERE key IN ('market_maker.reduce_at_bp','market_maker.halt_at_bp','market_maker.reduce_ratio_bp')
    ORDER BY key FOR SHARE
  )
  SELECT EXISTS (
    SELECT 1 FROM stages a, stages h, stages q
    WHERE a.key='market_maker.reduce_at_bp' AND h.key='market_maker.halt_at_bp'
      AND q.key='market_maker.reduce_ratio_bp'
      AND a.bp=trunc(a.bp) AND h.bp=trunc(h.bp) AND q.bp=trunc(q.bp)
      AND a.bp BETWEEN 0 AND 10000 AND h.bp BETWEEN a.bp AND 10000 AND q.bp BETWEEN 0 AND 5000
  )
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION market_maker_protection_events_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior market_maker_protection_events%ROWTYPE; r market_maker_runtime%ROWTYPE;
        v market_liquidity_versions%ROWTYPE; k text; started integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  IF NEW.state='trial' THEN
    PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
    IF NOT market_maker_trial_stages_ready() THEN
      RAISE EXCEPTION 'trial requires complete valid risk stages' USING ERRCODE='check_violation';
    END IF;
  END IF;
  SELECT * INTO prior FROM market_maker_protection_events
    WHERE market_id=NEW.market_id ORDER BY id DESC LIMIT 1;
  SELECT * INTO r FROM market_maker_runtime WHERE market_id=NEW.market_id;
  SELECT ver.* INTO v FROM markets m JOIN market_liquidity_versions ver
    ON ver.market_id=m.id AND ver.version=m.current_liquidity_version
    WHERE m.id=NEW.market_id AND m.status='open' AND m.close_at>clock_timestamp()
      AND ver.m15_rules AND ver.version=NEW.liquidity_version FOR UPDATE OF m;
  IF NOT FOUND OR r.market_id IS NULL OR market_maker_control_held(NEW.market_id)
     OR NEW.id<1 OR NEW.id<=prior.id OR NEW.id>coalesce(pg_sequence_last_value(
       'public.market_maker_protection_events_id_seq'::regclass),0) THEN
    RAISE EXCEPTION 'protection requires an open M15 market at the current version and control generation'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.state='protected' THEN
    IF r.control_generation<>NEW.control_generation OR NOT r.desired_enabled THEN
      RAISE EXCEPTION 'inactive or stale protection' USING ERRCODE='check_violation';
    END IF;
    IF prior.state='protected' THEN
      RAISE EXCEPTION 'already protected' USING ERRCODE='unique_violation';
    END IF;
    RETURN NEW;
  END IF;
  k:=market_maker_trial_incident(NEW.market_id);
  SELECT coalesce(sum(CASE WHEN p.outcome='NO' THEN p.qty ELSE -p.qty END),0) INTO started
    FROM positions p JOIN ledger_accounts f ON f.market_id=p.market_id AND f.owner_id=p.user_id
    WHERE p.market_id=NEW.market_id AND f.kind='market_maker_funds' AND NOT p.settled;
  IF k IS NULL OR v.trial_cap IS NULL OR NEW.state<>'trial' OR r.state='error'
     OR NEW.created_at<r.updated_at OR NEW.created_at<prior.created_at
     OR NEW.created_at>clock_timestamp()::timestamptz(3)
     OR NEW.control_generation IS DISTINCT FROM r.control_generation+1
     OR NEW.trial_generation IS DISTINCT FROM r.generation+1
     OR NEW.trial_start_imbalance IS DISTINCT FROM started
     OR NEW.trial_fault_count IS DISTINCT FROM market_maker_trial_fault_count(NEW.market_id)
     OR NEW.trial_after_fill_id IS DISTINCT FROM
       (SELECT coalesce(max(id),0) FROM fills WHERE market_id=NEW.market_id
        AND (incoming_account_type='market_maker' OR resting_account_type='market_maker'))
     OR NOT market_maker_control_assets_valid(NEW.market_id)
     OR EXISTS (SELECT 1 FROM orders o JOIN ledger_accounts f ON f.market_id=o.market_id AND f.owner_id=o.user_id
         WHERE o.market_id=NEW.market_id AND f.kind='market_maker_funds' AND o.status IN ('open','partially_filled'))
     OR NOT EXISTS (
       SELECT 1 FROM admin_actions a JOIN profiles p ON p.user_id=a.admin_id
       WHERE a.id=NEW.trial_action_id AND market_maker_control_current_write(a.xmin)
         AND p.role='admin' AND p.closed_at IS NULL AND a.type='market_maker_trial_approve'
         AND a.target_type='market' AND a.target_id=NEW.market_id::text AND a.created_at=NEW.created_at
         AND a.payload->>'incidentKey'=k AND a.payload->>'baseVersion'=v.version::text
         AND a.payload->>'baseControlGeneration'=r.control_generation::text
         AND a.payload->>'limitQty'=v.trial_cap::text
         AND jsonb_typeof(a.payload->'reason')='string' AND length(btrim(a.payload->>'reason')) BETWEEN 1 AND 500
         AND a.payload->>'reason' ~ '[^[:space:]]')
  THEN
    RAISE EXCEPTION 'trial needs current incident, healthy assets and a new admin decision'
      USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- A prior two-admin request, including one made before this migration,
-- cannot bypass a required trial on a marked market.
CREATE FUNCTION market_maker_prevent_trial_bypass() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  IF EXISTS (SELECT 1 FROM market_liquidity_versions v WHERE v.market_id=NEW.market_id
             AND v.version=NEW.before_version AND v.m15_rules)
     AND market_maker_trial_incident(NEW.market_id) IS NOT NULL THEN
    RAISE EXCEPTION 'trial required' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER market_maker_prevent_trial_bypass BEFORE INSERT ON market_maker_controls
 FOR EACH ROW WHEN (NEW.action='resume') EXECUTE FUNCTION market_maker_prevent_trial_bypass();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_prevent_trial_bypass() FROM PUBLIC, buddha_app;
--> statement-breakpoint
-- Preserve 0073 for every existing operation.
CREATE OR REPLACE FUNCTION market_maker_runtime_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'market maker runtime is retained' USING ERRCODE='check_violation'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  IF TG_OP='INSERT' THEN
    IF NOT NEW.desired_enabled OR NEW.control_generation<>1 OR NEW.generation<>1 OR NEW.completed_generation<>0 OR NEW.state<>'waiting'
      OR NEW.reason IS NOT NULL OR NEW.consecutive_failures<>0 OR NEW.last_attempt_at IS NOT NULL
      OR NEW.last_success_at IS NOT NULL OR NEW.last_failure_at IS NOT NULL OR NEW.last_error IS NOT NULL
      OR NOT EXISTS(SELECT 1 FROM market_maker_allocations a WHERE a.market_id=NEW.market_id
        AND a.applied_txid=pg_current_xact_id()::text AND a.liquidity_version=NEW.last_config_version
        AND a.created_at=NEW.created_at AND a.created_at=NEW.updated_at) THEN
      RAISE EXCEPTION 'runtime starts only with its fresh initial allocation' USING ERRCODE='check_violation';
    END IF;
  ELSE
    IF NEW.market_id<>OLD.market_id OR NEW.created_at<>OLD.created_at
      OR NEW.generation<OLD.generation OR NEW.generation>OLD.generation+1
      OR NEW.completed_generation<OLD.completed_generation THEN
      RAISE EXCEPTION 'runtime identity is fixed; generations only advance' USING ERRCODE='check_violation';
    END IF;
    -- #420. Only the trial recorded in this transaction can reactivate
    -- a stopped runtime or fence work of the previous control generation.
    IF NEW.desired_enabled AND NEW.state='waiting' AND NEW.reason IS NULL
      AND NEW.completed_generation=OLD.completed_generation
      AND NEW.control_generation=OLD.control_generation+1 AND NEW.generation=OLD.generation+1
      AND (NEW.last_attempt_at,NEW.last_success_at,NEW.last_failure_at,NEW.last_error,NEW.consecutive_failures,NEW.last_config_version)
          IS NOT DISTINCT FROM (OLD.last_attempt_at,OLD.last_success_at,OLD.last_failure_at,OLD.last_error,OLD.consecutive_failures,OLD.last_config_version)
      AND EXISTS(SELECT 1 FROM market_maker_protection_events t WHERE t.market_id=NEW.market_id
        AND t.state='trial' AND t.control_generation=NEW.control_generation AND t.trial_generation=NEW.generation
        AND t.created_at=NEW.updated_at AND market_maker_control_current_write(t.xmin)) THEN
      RETURN NEW;
    END IF;
    IF EXISTS(SELECT 1 FROM market_maker_controls c WHERE c.market_id=NEW.market_id
      AND c.applied_txid=pg_current_xact_id()::text AND c.before_control_generation=OLD.control_generation
      AND c.after_control_generation=NEW.control_generation AND c.before_generation=OLD.generation
      AND c.after_generation=NEW.generation AND c.before_desired_enabled=OLD.desired_enabled
      AND c.after_desired_enabled=NEW.desired_enabled AND c.performed_at=NEW.updated_at
      AND NEW.completed_generation=OLD.completed_generation
      AND NEW.state=CASE WHEN NEW.desired_enabled THEN 'waiting' ELSE 'stopped' END
      AND NEW.reason IS NOT DISTINCT FROM CASE WHEN c.action='stop' THEN 'operator_stopped' WHEN NEW.desired_enabled THEN NULL ELSE OLD.reason END
      AND (NEW.last_attempt_at,NEW.last_success_at,NEW.last_failure_at,NEW.last_error,NEW.consecutive_failures,NEW.last_config_version)
        IS NOT DISTINCT FROM (OLD.last_attempt_at,OLD.last_success_at,OLD.last_failure_at,OLD.last_error,OLD.consecutive_failures,OLD.last_config_version)) THEN RETURN NEW; END IF;
    IF NEW.desired_enabled IS DISTINCT FROM OLD.desired_enabled
      OR NEW.control_generation IS DISTINCT FROM OLD.control_generation THEN
      -- Only a fresh exhausted failure may disable this bot. No raw resume path: #130 binds
      -- that operation to another administrator's current, versioned approval.
      IF NOT OLD.desired_enabled OR NEW.desired_enabled
        OR NEW.control_generation<>OLD.control_generation+1 OR NEW.generation<>OLD.generation+1
        OR NEW.completed_generation<>OLD.completed_generation
        OR NEW.state<>'stopped' OR NEW.reason IS DISTINCT FROM 'retry_exhausted'
        OR NOT EXISTS(SELECT 1 FROM market_maker_runs r WHERE r.market_id=NEW.market_id
          AND r.control_generation=OLD.control_generation
          AND r.generation>OLD.completed_generation AND r.generation<=OLD.generation
          AND r.outcome='error' AND r.reason='retry_exhausted'
          AND r.applied_txid=pg_current_xact_id()::text
          AND r.finished_at=NEW.updated_at AND r.error=NEW.last_error) THEN
        RAISE EXCEPTION 'runtime control needs a fresh exhausted failure or an approved control' USING ERRCODE='check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION market_maker_trial_applied() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  -- Like 0073, reject a conflicting later statement in this transaction.
  -- The event guard already checked the live clock at the decision.
  IF NOT EXISTS (SELECT 1 FROM markets m WHERE m.id=NEW.market_id
       AND m.status='open' AND m.close_at>NEW.created_at AND m.opened_liquidity_version IS NOT NULL
       AND m.current_liquidity_version=NEW.liquidity_version)
    OR NOT EXISTS (SELECT 1 FROM admin_actions a JOIN profiles p ON p.user_id=a.admin_id
       WHERE a.id=NEW.trial_action_id AND p.role='admin' AND p.closed_at IS NULL)
    OR market_maker_control_held(NEW.market_id)
    OR market_maker_control_assets_valid(NEW.market_id) IS NOT TRUE
    OR NOT market_maker_trial_stages_ready() THEN
    RAISE EXCEPTION 'trial requires an eligible market, administrator and stages at commit' USING ERRCODE='check_violation';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM market_maker_runtime r WHERE r.market_id=NEW.market_id
      AND r.desired_enabled AND r.generation=NEW.trial_generation
      AND r.control_generation=NEW.control_generation AND r.updated_at=NEW.created_at
      AND r.state='waiting' AND r.reason IS NULL AND market_maker_control_current_write(r.xmin))
    OR EXISTS(SELECT 1 FROM market_maker_loss_windows WHERE market_id=NEW.market_id) THEN
    RAISE EXCEPTION 'trial must advance the runtime and reset the loss observation' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER market_maker_trial_applied AFTER INSERT ON market_maker_protection_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='trial')
  EXECUTE FUNCTION market_maker_trial_applied();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_applied() FROM PUBLIC, buddha_app;
--> statement-breakpoint
CREATE INDEX "fills_maker_market_id_id_idx" ON "fills" USING btree ("market_id","id") WHERE "fills"."incoming_account_type" = 'market_maker' OR "fills"."resting_account_type" = 'market_maker';
--> statement-breakpoint
CREATE INDEX "reconciliation_holds_market_id_idx" ON "reconciliation_holds" USING btree ("market_id") WHERE "reconciliation_holds"."market_id" IS NOT NULL;
