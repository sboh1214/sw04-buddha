CREATE TABLE "market_maker_trial_observations" (
	"trial_id" bigint PRIMARY KEY NOT NULL,
	"first_order_id" uuid NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"deadline" timestamp (3) with time zone NOT NULL,
	"window_seconds" integer NOT NULL,
	"min_qty" integer NOT NULL,
	"bias_bp" integer NOT NULL,
	"passed_at" timestamp (3) with time zone,
	"total_qty" bigint NOT NULL,
	"net_qty" bigint NOT NULL,
	"observed_through_fill_id" bigint,
	"expansion_action_id" uuid,
	"expansion_generation" bigint,
	"expansion_control_generation" bigint,
	CONSTRAINT "market_maker_trial_window_check" CHECK ("market_maker_trial_observations"."window_seconds">0 AND "market_maker_trial_observations"."min_qty">0 AND "market_maker_trial_observations"."bias_bp" BETWEEN 0 AND 10000
    AND "market_maker_trial_observations"."deadline"="market_maker_trial_observations"."started_at" + "market_maker_trial_observations"."window_seconds" * interval '1 second'
    AND "market_maker_trial_observations"."total_qty">=abs("market_maker_trial_observations"."net_qty") AND ("market_maker_trial_observations"."total_qty"-"market_maker_trial_observations"."net_qty")%2=0
    AND ("market_maker_trial_observations"."passed_at" IS NULL OR ("market_maker_trial_observations"."passed_at" >= "market_maker_trial_observations"."started_at" AND "market_maker_trial_observations"."passed_at"<"market_maker_trial_observations"."deadline"
      AND "market_maker_trial_observations"."total_qty">="market_maker_trial_observations"."min_qty" AND abs("market_maker_trial_observations"."net_qty")::numeric*10000<="market_maker_trial_observations"."total_qty"::numeric*"market_maker_trial_observations"."bias_bp"))
    AND (("market_maker_trial_observations"."expansion_action_id" IS NULL AND "market_maker_trial_observations"."expansion_generation" IS NULL AND "market_maker_trial_observations"."expansion_control_generation" IS NULL)
      OR ("market_maker_trial_observations"."expansion_action_id" IS NOT NULL AND "market_maker_trial_observations"."passed_at" IS NOT NULL AND "market_maker_trial_observations"."expansion_generation" IS NOT NULL AND "market_maker_trial_observations"."expansion_control_generation" IS NOT NULL)))
);
--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" DROP CONSTRAINT "market_maker_protection_transition_check";--> statement-breakpoint
ALTER TABLE "market_maker_trial_observations" ADD CONSTRAINT "market_maker_trial_observations_trial_id_market_maker_protection_events_id_fk" FOREIGN KEY ("trial_id") REFERENCES "public"."market_maker_protection_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_trial_observations" ADD CONSTRAINT "market_maker_trial_observations_first_order_id_orders_id_fk" FOREIGN KEY ("first_order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_trial_observations" ADD CONSTRAINT "market_maker_trial_observations_expansion_action_id_admin_actions_id_fk" FOREIGN KEY ("expansion_action_id") REFERENCES "public"."admin_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_maker_trial_deadline_idx" ON "market_maker_trial_observations" USING btree ("deadline") WHERE "market_maker_trial_observations"."passed_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_trial_expansion_idx" ON "market_maker_trial_observations" USING btree ("expansion_action_id");--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_transition_check" CHECK ((
        "market_maker_protection_events"."state"='protected' AND "market_maker_protection_events"."reason" IN ('directional_flow','cumulative_risk','trial_timeout','trial_exhausted')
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
CREATE OR REPLACE FUNCTION market_maker_trial_fault_count(mid uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT r.control_generation-1
    - (SELECT count(*) FROM market_maker_controls c WHERE c.market_id=mid)
    - (SELECT count(*) FROM market_maker_protection_events t WHERE t.market_id=mid AND t.state='trial')
    - (SELECT count(*) FROM market_maker_trial_observations ob JOIN market_maker_protection_events t
       ON t.id=ob.trial_id WHERE t.market_id=mid AND ob.expansion_action_id IS NOT NULL)
    + (SELECT count(*) FROM market_pauses p WHERE p.market_id=mid AND p.reason='ledger_failure')
    + (SELECT count(*) FROM reconciliation_holds h LEFT JOIN reconciliation_results a ON a.id=h.failure_result_id
       WHERE h.market_id=mid AND (h.legacy_pause_id IS NOT NULL OR a.facts->>'status' IN ('open','paused')))
    FROM market_maker_runtime r WHERE r.market_id=mid
$$;
--> statement-breakpoint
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
    -- #421. Expansion fences pending work the same way as a trial approval.
    IF NEW.desired_enabled AND OLD.desired_enabled AND NEW.state='waiting' AND NEW.reason IS NULL
      AND NEW.completed_generation=OLD.completed_generation
      AND NEW.control_generation=OLD.control_generation+1 AND NEW.generation=OLD.generation+1
      AND (NEW.last_attempt_at,NEW.last_success_at,NEW.last_failure_at,NEW.last_error,NEW.consecutive_failures,NEW.last_config_version)
          IS NOT DISTINCT FROM (OLD.last_attempt_at,OLD.last_success_at,OLD.last_failure_at,OLD.last_error,OLD.consecutive_failures,OLD.last_config_version)
      AND EXISTS(SELECT 1 FROM market_maker_trial_observations ob
        JOIN market_maker_protection_events t ON t.id=ob.trial_id JOIN admin_actions a ON a.id=ob.expansion_action_id
        WHERE t.market_id=NEW.market_id AND ob.expansion_control_generation=NEW.control_generation
        AND ob.expansion_generation=NEW.generation AND a.created_at=NEW.updated_at
        AND market_maker_control_current_write(ob.xmin) AND market_maker_control_current_write(a.xmin)) THEN
      RETURN NEW;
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
REVOKE DELETE ON market_maker_trial_observations FROM buddha_app;
--> statement-breakpoint
-- xmin changes on every fill. Stamp the top-level transaction once,
-- only for a potential first maker intake, and never on a resting update.
ALTER TABLE orders ADD COLUMN trial_insert_txid text;
--> statement-breakpoint
CREATE FUNCTION orders_mark_trial_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  keys text[]:=ARRAY['market_maker.trial_bias_bp','market_maker.trial_min_qty',
    'market_maker.trial_window_seconds'];
  k text;
  intake_at timestamptz(3);
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.trial_insert_txid IS DISTINCT FROM OLD.trial_insert_txid THEN
      RAISE EXCEPTION 'trial insertion evidence is immutable' USING ERRCODE='check_violation';
    END IF;
  -- An identity override must not put a first quote or a later intake
  -- ahead of the sequence that ordinary order placement will use.
  ELSIF NEW.arrival_seq<1 OR NEW.arrival_seq>coalesce(pg_sequence_last_value(
    'public.orders_arrival_seq_seq'::regclass),0) THEN
    RAISE EXCEPTION 'order arrival must use an issued sequence value' USING ERRCODE='check_violation';
  ELSIF NEW.trial_insert_txid IS NOT NULL THEN
    RAISE EXCEPTION 'trial insertion evidence is assigned at intake' USING ERRCODE='check_violation';
  ELSIF (NEW.status IN ('open','partially_filled') OR NEW.filled_qty>0) AND EXISTS(
    SELECT 1 FROM ledger_accounts a
    JOIN LATERAL (SELECT e.id,e.state FROM market_maker_protection_events e
      WHERE e.market_id=a.market_id ORDER BY e.id DESC LIMIT 1) t ON t.state='trial'
    WHERE a.market_id=NEW.market_id AND a.owner_id=NEW.user_id AND a.kind='market_maker_funds'
      AND NOT EXISTS(SELECT 1 FROM market_maker_trial_observations ob WHERE ob.trial_id=t.id)
      AND market_maker_trial_incident(NEW.market_id) IS NULL
  ) THEN
    -- Sample before any waits. A caller must not be able to supply a
    -- future time and wait for the clock to catch up before observation.
    intake_at:=clock_timestamp();
    -- Match pinTrialCriteria, including keys not yet configured. Take
    -- the market first for direct writes as well as the normal intake.
    PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
    FOREACH k IN ARRAY keys LOOP
      PERFORM pg_advisory_xact_lock_shared(hashtext('release_setting:'||k));
    END LOOP;
    PERFORM key FROM release_settings WHERE key=ANY(keys) ORDER BY key FOR SHARE;
    IF (SELECT count(*) FROM release_settings WHERE status<>'undecided' AND key=ANY(keys))=3 THEN
      IF NEW.created_at IS NULL OR NEW.created_at<date_trunc('milliseconds',transaction_timestamp())
        OR NEW.created_at>intake_at THEN
        RAISE EXCEPTION 'invalid first trial quote timestamp' USING ERRCODE='check_violation';
      END IF;
      NEW.trial_insert_txid:=pg_current_xact_id()::text;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER orders_mark_trial_insert BEFORE INSERT OR UPDATE OF trial_insert_txid ON orders
 FOR EACH ROW EXECUTE FUNCTION orders_mark_trial_insert();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_mark_trial_insert() FROM PUBLIC,buddha_app;
--> statement-breakpoint
-- Record the first successful intake before posting another trial quote.
-- Otherwise two eligible INSERTs in one transaction could choose the later
-- one as the start. Check by order identity even if that intake itself
-- triggered protection and the incident has already changed at commit.
CREATE FUNCTION orders_confirm_trial_observation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM market_maker_protection_events t
      JOIN market_maker_trial_observations o ON o.trial_id=t.id
      WHERE t.market_id=NEW.market_id AND t.state='trial' AND o.first_order_id=NEW.id) THEN
    RAISE EXCEPTION 'first eligible maker order requires its own trial observation' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_confirm_trial_observation AFTER INSERT ON orders
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.trial_insert_txid IS NOT NULL)
 EXECUTE FUNCTION orders_confirm_trial_observation();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_confirm_trial_observation() FROM PUBLIC,buddha_app;
--> statement-breakpoint
-- Lock in the same order as the decision path, including keys whose
-- initial setting has not committed and rows that are still undecided.
CREATE FUNCTION market_maker_trial_lock_protection() RETURNS text[]
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  keys text[]:=ARRAY['market_maker.protection_bias_bp','market_maker.protection_hold_seconds',
    'market_maker.protection_loss_coin','market_maker.protection_min_qty','market_maker.protection_window_seconds'];
  k text;
BEGIN
  FOREACH k IN ARRAY keys LOOP
    PERFORM pg_advisory_xact_lock_shared(hashtext('release_setting:'||k));
  END LOOP;
  PERFORM key FROM release_settings WHERE key=ANY(keys) ORDER BY key FOR SHARE;
  RETURN keys;
END;
$$;
--> statement-breakpoint
-- The default now() and a caller's timestamp can both precede lock waits.
-- Stamp this one audit type after the market and protection inputs are stable.
-- The writer and both expansion checks use this exact decision instant.
CREATE FUNCTION market_maker_trial_expansion_clock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE decided_at timestamptz(3);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.target_id::uuid::text));
  PERFORM market_maker_trial_lock_protection();
  decided_at:=clock_timestamp();
  IF NEW.created_at IS NULL OR NEW.created_at<transaction_timestamp()::timestamptz(3)
     OR NEW.created_at>decided_at THEN
    RAISE EXCEPTION 'invalid expansion audit timestamp' USING ERRCODE='check_violation';
  END IF;
  NEW.created_at:=decided_at;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER admin_actions_expansion_clock BEFORE INSERT ON admin_actions
 FOR EACH ROW WHEN (NEW.type='market_maker_trial_expand')
 EXECUTE FUNCTION market_maker_trial_expansion_clock();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_expansion_clock() FROM PUBLIC,buddha_app;
--> statement-breakpoint
-- The protection tick can lag. Evaluate both signals at the same instant
-- as the approval, before its loss timer is cleared.
CREATE FUNCTION market_maker_trial_signal_pending(mid uuid, decided_at timestamptz,
    preserve_timer boolean DEFAULT false) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  keys text[]:=market_maker_trial_lock_protection();
  policy record; total numeric; net numeric; loss numeric;
BEGIN
  WITH limits AS MATERIALIZED (
    SELECT key,CASE WHEN jsonb_typeof(value)='number' THEN value::numeric END AS n,updated_at
    FROM release_settings WHERE key=ANY(keys) AND status<>'undecided'
  ) SELECT max(n) FILTER(WHERE key=keys[1]) AS bias_bp,
      max(n) FILTER(WHERE key=keys[2]) AS hold_seconds,
      max(n) FILTER(WHERE key=keys[3]) AS loss_coin,
      max(n) FILTER(WHERE key=keys[4]) AS min_qty,
      max(n) FILTER(WHERE key=keys[5]) AS window_seconds,
      max(updated_at) FILTER(WHERE key=keys[2]) AS hold_at,
      max(updated_at) FILTER(WHERE key=keys[3]) AS loss_at
    INTO policy FROM limits;

  IF NOT preserve_timer AND policy.window_seconds IS NOT NULL AND policy.min_qty IS NOT NULL AND policy.bias_bp IS NOT NULL THEN
    SELECT sum(f.qty),sum(CASE WHEN ((f.outcome='YES')=(f.side='buy'))=(f.incoming_account_type='market_maker')
      THEN f.qty ELSE -f.qty END) INTO total,net
    FROM fills f WHERE f.market_id=mid AND f.created_at>decided_at-policy.window_seconds*interval '1 second'
      AND f.created_at<=decided_at AND (f.incoming_account_type='market_maker' OR f.resting_account_type='market_maker');
    IF total>=policy.min_qty AND abs(net)*10000>=total*policy.bias_bp THEN RETURN true; END IF;
  END IF;

  IF EXISTS(SELECT 1 FROM market_maker_loss_windows w WHERE w.market_id=mid
    AND w.loss_setting_at=policy.loss_at AND w.hold_setting_at=policy.hold_at
    AND (preserve_timer OR w.above_since+policy.hold_seconds*interval '1 second'<=decided_at)) THEN
    -- Holdings only. VOID pays 50 on each side, so its payout cannot
    -- fall below 100 times the smaller of the two unsettled quantities.
    SELECT coalesce((
      SELECT sum(CASE WHEN e.from_account_id=v.id AND e.to_account_id=f.id
                        AND e.type IN ('BOT_ALLOCATION','RECONCILIATION_CORRECTION') THEN e.amount_coin::numeric
                      WHEN e.to_account_id=v.id AND e.from_account_id=f.id
                        AND e.type IN ('BOT_RECALL','RECONCILIATION_CORRECTION') THEN -e.amount_coin::numeric
                      ELSE 0 END)
      FROM ledger_entries e JOIN ledger_accounts v ON v.kind='treasury'
      WHERE e.market_id=mid AND e.type IN ('BOT_ALLOCATION','BOT_RECALL','RECONCILIATION_CORRECTION')
    ),0)-b.ledger_coin-100::numeric*(
      SELECT least(coalesce(max(p.qty) FILTER(WHERE p.outcome='YES'),0),
                   coalesce(max(p.qty) FILTER(WHERE p.outcome='NO'),0))
      FROM positions p WHERE p.market_id=mid AND p.user_id=f.owner_id AND NOT p.settled
    ) INTO STRICT loss
    FROM ledger_accounts f JOIN balances b ON b.account_id=f.id
    WHERE f.market_id=mid AND f.kind='market_maker_funds';
    IF loss>=policy.loss_coin THEN RETURN true; END IF;
  END IF;
  RETURN false;
END;
$$;
--> statement-breakpoint
-- A passed trial keeps its current timer until the expansion has been
-- checked. Dropping below the threshold, changing the policy or entering
-- protection may still end it. A reset must not postpone its deadline.
CREATE FUNCTION market_maker_trial_keep_loss_timer() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.market_id=OLD.market_id AND NEW.loss_setting_at=OLD.loss_setting_at
    AND NEW.hold_setting_at=OLD.hold_setting_at AND NEW.above_since<=OLD.above_since THEN
    RETURN NEW;
  END IF;
  IF EXISTS(SELECT 1 FROM (SELECT id FROM market_maker_protection_events
        WHERE market_id=OLD.market_id ORDER BY id DESC LIMIT 1) t
      JOIN market_maker_trial_observations o ON o.trial_id=t.id
      WHERE o.passed_at IS NOT NULL AND o.expansion_action_id IS NULL)
    AND market_maker_trial_incident(OLD.market_id) IS NULL
    AND market_maker_trial_signal_pending(OLD.market_id,clock_timestamp(),true) THEN
    RAISE EXCEPTION 'loss timer must survive until the expansion decision' USING ERRCODE='check_violation';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER market_maker_trial_keep_loss_timer BEFORE DELETE OR UPDATE ON market_maker_loss_windows
 FOR EACH ROW EXECUTE FUNCTION market_maker_trial_keep_loss_timer();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_keep_loss_timer() FROM PUBLIC,buddha_app;
--> statement-breakpoint
-- Freeze the first posted order and its policy. A pass must agree with
-- actual fills of this episode, including a fill of the very first order.
CREATE FUNCTION market_maker_trial_observation_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t market_maker_protection_events%ROWTYPE; r market_maker_runtime%ROWTYPE;
        first_seq bigint; total bigint; net bigint; latest timestamptz;
BEGIN
  SELECT * INTO STRICT t FROM market_maker_protection_events WHERE id=NEW.trial_id;
  PERFORM pg_advisory_xact_lock(hashtext(t.market_id::text));
  SELECT * INTO STRICT r FROM market_maker_runtime WHERE market_id=t.market_id;
  IF t.state<>'trial' OR NOT r.desired_enabled OR
     EXISTS(SELECT 1 FROM market_maker_protection_events e WHERE e.market_id=t.market_id AND e.id>t.id)
     OR market_maker_trial_incident(t.market_id) IS NOT NULL THEN
    RAISE EXCEPTION 'observation requires an active trial' USING ERRCODE='check_violation';
  END IF;
  IF (TG_OP='INSERT' AND NEW.observed_through_fill_id IS NOT NULL)
    OR (TG_OP='UPDATE' AND NEW.observed_through_fill_id IS DISTINCT FROM OLD.observed_through_fill_id) THEN
    RAISE EXCEPTION 'trial fill coverage is assigned by the observation guard' USING ERRCODE='check_violation';
  END IF;
  IF TG_OP='INSERT' THEN
    IF NEW.expansion_action_id IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM orders o JOIN ledger_accounts a ON a.market_id=o.market_id AND a.owner_id=o.user_id
      WHERE o.id=NEW.first_order_id AND o.market_id=t.market_id AND a.kind='market_maker_funds'
      AND o.created_at=NEW.started_at AND o.created_at>=t.created_at AND o.trial_insert_txid=pg_current_xact_id()::text
      AND (o.status IN ('open','partially_filled') OR o.filled_qty>0)
    -- FOR SHARE cannot prevent a writer from changing its own locked
    -- settings. Only a committed policy may begin an observation.
    ) OR (SELECT count(*) FROM release_settings WHERE status<>'undecided'
        AND NOT market_maker_control_current_write(xmin)
        AND ((key='market_maker.trial_window_seconds' AND value=to_jsonb(NEW.window_seconds))
          OR (key='market_maker.trial_min_qty' AND value=to_jsonb(NEW.min_qty))
          OR (key='market_maker.trial_bias_bp' AND value=to_jsonb(NEW.bias_bp))))<>3 THEN
      RAISE EXCEPTION 'trial requires a fresh maker order and decided observation criteria' USING ERRCODE='check_violation';
    END IF;
  ELSE
    IF (NEW.trial_id,NEW.first_order_id,NEW.started_at,NEW.deadline,NEW.window_seconds,NEW.min_qty,NEW.bias_bp)
      IS DISTINCT FROM (OLD.trial_id,OLD.first_order_id,OLD.started_at,OLD.deadline,OLD.window_seconds,OLD.min_qty,OLD.bias_bp)
      OR OLD.expansion_action_id IS NOT NULL OR NEW.total_qty<OLD.total_qty THEN
      RAISE EXCEPTION 'trial window is fixed' USING ERRCODE='check_violation';
    END IF;
    IF OLD.passed_at IS NOT NULL THEN
      -- A qualifying fill and the human decision must be separate
      -- transactions, including when a savepoint has already been released.
      IF market_maker_control_current_write(OLD.xmin)
        OR (NEW.passed_at,NEW.total_qty,NEW.net_qty) IS DISTINCT FROM (OLD.passed_at,OLD.total_qty,OLD.net_qty)
        OR NEW.expansion_control_generation IS DISTINCT FROM r.control_generation+1
        OR NEW.expansion_generation IS DISTINCT FROM r.generation+1
        OR NOT market_maker_control_assets_valid(t.market_id) OR market_maker_control_held(t.market_id)
        OR NOT market_maker_trial_stages_ready() OR r.state='error' OR NOT EXISTS (
          SELECT 1 FROM admin_actions a JOIN profiles p ON p.user_id=a.admin_id JOIN markets m ON m.id=t.market_id
          WHERE a.id=NEW.expansion_action_id AND market_maker_control_current_write(a.xmin)
          AND a.type='market_maker_trial_expand' AND a.target_type='market' AND a.target_id=t.market_id::text
          AND m.status='open' AND m.close_at>clock_timestamp() AND p.role='admin' AND p.closed_at IS NULL
          AND a.payload->>'trialId'=t.id::text AND a.payload->>'baseVersion'=m.current_liquidity_version::text
          AND a.payload->>'baseControlGeneration'=r.control_generation::text
          AND a.created_at>=OLD.passed_at AND a.created_at>=r.updated_at
          AND a.created_at>=transaction_timestamp()::timestamptz(3)
          AND a.created_at<=clock_timestamp()::timestamptz(3)
          AND NOT market_maker_trial_signal_pending(t.market_id,a.created_at)
          AND jsonb_typeof(a.payload->'reason')='string' AND length(btrim(a.payload->>'reason')) BETWEEN 1 AND 500
          AND a.payload->>'reason' ~ '[^[:space:]]'
        ) THEN
        RAISE EXCEPTION 'expansion requires an observed pass and fresh approval' USING ERRCODE='check_violation';
      END IF;
      RETURN NEW;
    ELSIF NEW.expansion_action_id IS NOT NULL THEN
      RAISE EXCEPTION 'approval must follow a pass' USING ERRCODE='check_violation';
    END IF;
  END IF;
  SELECT arrival_seq INTO STRICT first_seq FROM orders WHERE id=NEW.first_order_id;
  SELECT coalesce(sum(f.qty),0),coalesce(sum(CASE WHEN
      ((f.outcome='YES')=(f.side='buy'))=(f.incoming_account_type='market_maker')
       THEN f.qty ELSE -f.qty END),0),max(f.created_at),max(f.id)
    INTO total,net,latest,NEW.observed_through_fill_id FROM fills f JOIN orders o ON o.id=f.incoming_order_id
    WHERE f.market_id=t.market_id AND f.id>t.trial_after_fill_id AND o.arrival_seq>=first_seq
      AND f.created_at>=NEW.started_at AND f.created_at<NEW.deadline
      AND (f.incoming_account_type='market_maker' OR f.resting_account_type='market_maker');
  IF (NEW.total_qty,NEW.net_qty) IS DISTINCT FROM (total,net)
    OR NEW.passed_at IS DISTINCT FROM (CASE WHEN total>=NEW.min_qty AND abs(net)::numeric*10000<=total::numeric*NEW.bias_bp
      THEN latest ELSE NULL END) THEN
    RAISE EXCEPTION 'trial observation must agree with its actual fills' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER market_maker_trial_observation_guard BEFORE INSERT OR UPDATE ON market_maker_trial_observations
 FOR EACH ROW EXECUTE FUNCTION market_maker_trial_observation_guard();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_observation_guard() FROM PUBLIC,buddha_app;
--> statement-breakpoint
-- The WHEN condition runs as each new fill is inserted, before an intake
-- records its observation or changes protection. Check evidence *before*
-- time filtering. Only incoming orders advance the intake cursor: a new
-- order may still take a partial fill of an old resting order.
CREATE FUNCTION market_maker_trial_fill_eligible(mid uuid, fid bigint, incoming uuid, filled_at timestamptz)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE t market_maker_protection_events; w market_maker_trial_observations;
        intake orders; prior bigint; prior_seq bigint; first_seq bigint;
BEGIN
  -- The next trial also inherits the maximum maker fill id from fills
  -- outside any observation window. Check before testing trial state.
  IF fid<1 OR fid>coalesce(pg_sequence_last_value('public.fills_id_seq'::regclass),0) THEN
    RAISE EXCEPTION 'maker fill must use an issued sequence value' USING ERRCODE='check_violation';
  END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext(mid::text)) THEN
    RAISE EXCEPTION 'market busy during trial fill' USING ERRCODE='lock_not_available';
  END IF;
  SELECT * INTO t FROM market_maker_protection_events WHERE market_id=mid ORDER BY id DESC LIMIT 1;
  IF NOT FOUND OR t.state<>'trial' THEN RETURN false; END IF;
  SELECT * INTO w FROM market_maker_trial_observations WHERE trial_id=t.id;
  IF w.expansion_action_id IS NOT NULL THEN RETURN false; END IF;

  SELECT * INTO STRICT intake FROM orders WHERE id=incoming;
  IF filled_at IS DISTINCT FROM intake.created_at THEN
    RAISE EXCEPTION 'trial fill must use the incoming order timestamp' USING ERRCODE='check_violation';
  END IF;
  -- Indexed tail lookup, excluding this row. A caller-supplied id may
  -- never insert a fill behind the trial cursor or the last intake. Same
  -- intake fills are legal only until its complete batch is observed.
  SELECT f.id,o.arrival_seq INTO prior,prior_seq FROM fills f JOIN orders o ON o.id=f.incoming_order_id
    WHERE f.market_id=mid AND f.id>t.trial_after_fill_id AND f.id<>fid
      AND (f.incoming_account_type='market_maker' OR f.resting_account_type='market_maker')
    ORDER BY f.id DESC LIMIT 1;
  IF fid<=t.trial_after_fill_id OR fid<=prior THEN
    RAISE EXCEPTION 'trial maker fill ids must increase' USING ERRCODE='check_violation';
  END IF;
  IF intake.arrival_seq<prior_seq THEN
    RAISE EXCEPTION 'trial maker fills must follow intake order' USING ERRCODE='check_violation';
  END IF;
  -- The first quote can match multiple orders before the observation
  -- INSERT. Its deferred order check and the observation guard cover them.
  IF w.trial_id IS NULL THEN RETURN false; END IF;
  SELECT arrival_seq INTO STRICT first_seq FROM orders WHERE id=w.first_order_id;
  IF intake.arrival_seq<=first_seq
     OR (intake.arrival_seq=prior_seq AND prior=w.observed_through_fill_id) THEN
    RAISE EXCEPTION 'trial intake already observed' USING ERRCODE='check_violation';
  END IF;
  IF w.passed_at IS NOT NULL OR filled_at<w.started_at OR filled_at>=w.deadline THEN
    RETURN false;
  END IF;
  RETURN market_maker_trial_incident(mid) IS NULL;
END;
$$;
--> statement-breakpoint
-- One exact aggregate in the observation guard supplies the coverage
-- watermark for the whole intake. Later intakes in the same transaction
-- may already be trading under a latched pass or renewed protection.
-- Do not scan the fill history again for each deferred event.
CREATE FUNCTION fills_confirm_trial_observation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM (SELECT id FROM market_maker_protection_events
      WHERE market_id=NEW.market_id AND state='trial' AND trial_after_fill_id<NEW.id
      ORDER BY id DESC LIMIT 1) t
    JOIN market_maker_trial_observations w ON w.trial_id=t.id
    WHERE market_maker_control_current_write(w.xmin) AND w.observed_through_fill_id>=NEW.id
  ) THEN
    RAISE EXCEPTION 'trial fill requires an updated observation' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER fills_confirm_trial_observation AFTER INSERT ON fills
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (
   (NEW.incoming_account_type='market_maker' OR NEW.resting_account_type='market_maker')
   AND market_maker_trial_fill_eligible(NEW.market_id,NEW.id,NEW.incoming_order_id,NEW.created_at))
 EXECUTE FUNCTION fills_confirm_trial_observation();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION fills_confirm_trial_observation() FROM PUBLIC,buddha_app;
--> statement-breakpoint
CREATE FUNCTION market_maker_trial_expansion_applied() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM market_maker_runtime r JOIN market_maker_protection_events t ON t.market_id=r.market_id
  JOIN admin_actions a ON a.id=NEW.expansion_action_id JOIN markets m ON m.id=t.market_id
  JOIN profiles p ON p.user_id=a.admin_id
  WHERE t.id=NEW.trial_id AND r.desired_enabled AND r.state='waiting'
   AND m.status='open' AND m.close_at>a.created_at AND p.role='admin' AND p.closed_at IS NULL
   AND a.payload->>'baseVersion'=m.current_liquidity_version::text
   AND NOT market_maker_control_held(t.market_id) AND market_maker_control_assets_valid(t.market_id)
   AND market_maker_trial_stages_ready()
   AND NOT market_maker_trial_signal_pending(t.market_id,a.created_at)
   AND NOT EXISTS(SELECT 1 FROM market_maker_loss_windows w WHERE w.market_id=t.market_id)
   AND r.control_generation=NEW.expansion_control_generation AND r.generation=NEW.expansion_generation
   AND r.updated_at=a.created_at AND market_maker_control_current_write(r.xmin)) THEN
   RAISE EXCEPTION 'trial expansion must advance runtime' USING ERRCODE='check_violation';
 END IF;
 RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER market_maker_trial_expansion_applied AFTER UPDATE ON market_maker_trial_observations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.expansion_action_id IS NOT NULL)
 EXECUTE FUNCTION market_maker_trial_expansion_applied();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_trial_expansion_applied() FROM PUBLIC,buddha_app;
