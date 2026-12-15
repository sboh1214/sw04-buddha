CREATE TABLE "market_maker_renewal_checks" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"applied_txid" text NOT NULL,
	"first_arrival_seq" bigint NOT NULL,
	"deadline" timestamp (3) with time zone NOT NULL,
	"pending" integer NOT NULL,
	CONSTRAINT "market_maker_renewal_checks_pending_check" CHECK ("market_maker_renewal_checks"."pending" >= 0)
);
--> statement-breakpoint
ALTER TABLE "market_maker_renewal_checks" ADD CONSTRAINT "market_maker_renewal_checks_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_maker_renewal_checks_txid_idx" ON "market_maker_renewal_checks" USING btree ("applied_txid");
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON TABLE market_maker_renewal_checks FROM buddha_app;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "renewed_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "market_maker_runtime" ADD COLUMN "normal_due_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_renewal_check" CHECK ("orders"."renewed_at" IS NULL OR ("orders"."expires_at" IS NOT NULL AND isfinite("orders"."renewed_at")
        AND "orders"."renewed_at" > "orders"."created_at" AND "orders"."renewed_at" < "orders"."expires_at"));--> statement-breakpoint
ALTER TABLE "market_maker_runtime" ADD CONSTRAINT "market_maker_runtime_due_check" CHECK ("market_maker_runtime"."normal_due_at" IS NULL OR isfinite("market_maker_runtime"."normal_due_at"));
--> statement-breakpoint
-- #425. Preserve 0100's insert policy. Only renewal moves a deadline,
-- and only the deadline and its own anchor travel together.
CREATE OR REPLACE FUNCTION orders_check_expiry() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  anchor timestamptz;
  lifetime numeric;
  cadence numeric;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.renewed_at IS NOT NULL OR (NEW.expires_at IS NOT NULL AND (
        NEW.status NOT IN ('open','partially_filled')
        OR NOT EXISTS (SELECT 1 FROM "user" WHERE id=NEW.user_id AND account_type='market_maker')
        OR NOT EXISTS (SELECT 1 FROM markets m JOIN market_liquidity_versions v
          ON v.market_id=m.id AND v.version=m.current_liquidity_version
          WHERE m.id=NEW.market_id AND v.m15_rules))) THEN
      RAISE EXCEPTION 'only a resting market maker order on an M15 market takes a deadline'
        USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.expires_at,NEW.renewed_at) IS NOT DISTINCT FROM (OLD.expires_at,OLD.renewed_at) THEN
    RETURN NEW;
  END IF;
  IF OLD.status NOT IN ('open','partially_filled') OR OLD.time_in_force<>'gtc'
    OR OLD.expires_at IS NULL OR NEW.expires_at IS NULL OR NEW.renewed_at IS NULL
    OR NEW.expires_at<=OLD.expires_at OR NEW.renewed_at>=OLD.expires_at
    OR (to_jsonb(NEW)-ARRAY['renewed_at','expires_at'])
       IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['renewed_at','expires_at']) THEN
    RAISE EXCEPTION 'only the deadline of a live timed order may be extended'
      USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
  END IF;
  -- The domain writer already owns both locks. Never wait on one behind
  -- a direct order-row lock held in the opposite order.
  IF NOT pg_try_advisory_xact_lock_shared(hashtext('buddha:bot_supply'),1)
     OR NOT pg_try_advisory_xact_lock(hashtext(OLD.market_id::text)) THEN
    RAISE EXCEPTION 'market busy during renewal' USING ERRCODE='lock_not_available';
  END IF;
  anchor:=coalesce(OLD.renewed_at,OLD.created_at);
  lifetime:=extract(epoch FROM OLD.expires_at-anchor);
  SELECT CASE WHEN jsonb_typeof(r.value)='number' THEN r.value::numeric END INTO cadence
    FROM release_settings r, release_settings t, release_settings i
    WHERE r.key='realtime.bot_order_renew_seconds' AND r.status='approved'
      AND t.key='realtime.bot_order_ttl_seconds' AND t.status='approved' AND t.value=to_jsonb(lifetime)
      AND i.key='order.accepting' AND i.value='true'::jsonb FOR SHARE;
  IF cadence IS NULL OR cadence<>trunc(cadence) OR cadence<1 OR cadence>=lifetime
    OR lifetime<>trunc(lifetime) OR lifetime>2147483647
    OR NEW.renewed_at<anchor+cadence*interval '1 second'
    OR NEW.expires_at-NEW.renewed_at<>OLD.expires_at-anchor
    OR NEW.renewed_at>clock_timestamp()::timestamptz(3) THEN
    RAISE EXCEPTION 'renewal requires approved timing, an unchanged duration and a due order'
      USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER orders_check_expiry ON orders;
--> statement-breakpoint
CREATE TRIGGER orders_check_expiry BEFORE INSERT OR UPDATE OF expires_at,renewed_at ON orders
FOR EACH ROW EXECUTE FUNCTION orders_check_expiry();
--> statement-breakpoint
-- 0062's terms and terminal checks stay intact. A deadline-only renewal
-- is the one permitted open-to-open update.
CREATE OR REPLACE FUNCTION orders_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'order % is a permanent record and takes no DELETE', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF OLD.status NOT IN ('open', 'partially_filled') THEN
    RAISE EXCEPTION 'order % ended as %: an ended order never changes', OLD.id, OLD.status
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF (NEW.id, NEW.user_id, NEW.market_id, NEW.outcome, NEW.side, NEW.time_in_force,
      NEW.limit_price, NEW.protected_limit_price, NEW.reference_price, NEW.protection_ticks,
      NEW.qty, NEW.budget_coin, NEW.unspent_coin, NEW.reject_reason, NEW.idempotency_key,
      NEW.arrival_seq, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.market_id, OLD.outcome, OLD.side, OLD.time_in_force,
      OLD.limit_price, OLD.protected_limit_price, OLD.reference_price, OLD.protection_ticks,
      OLD.qty, OLD.budget_coin, OLD.unspent_coin, OLD.reject_reason, OLD.idempotency_key,
      OLD.arrival_seq, OLD.created_at) THEN
    RAISE EXCEPTION 'order %: its terms never change', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.filled_qty < OLD.filled_qty OR NEW.filled_amount_coin < OLD.filled_amount_coin THEN
    RAISE EXCEPTION 'order %: what it filled never goes down', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.status NOT IN ('partially_filled', 'filled', 'cancelled', 'expired')
    AND NOT (NEW.status='open' AND NEW.expires_at IS DISTINCT FROM OLD.expires_at) THEN
    RAISE EXCEPTION 'order % moves from % to %: a resting order only moves forward', OLD.id,
      OLD.status, NEW.status
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- #425. Collect each original deadline after orders_check_expiry has
-- acquired the market lock. No GUC can spoof a pending check or discard
-- an earlier deadline. Keep just the latest transaction per market.
CREATE FUNCTION orders_collect_renewal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO market_maker_renewal_checks AS c (market_id,applied_txid,first_arrival_seq,deadline,pending)
    VALUES (OLD.market_id,pg_current_xact_id()::text,OLD.arrival_seq,OLD.expires_at,1)
    ON CONFLICT (market_id) DO UPDATE SET
      applied_txid=excluded.applied_txid,
      first_arrival_seq=CASE WHEN c.applied_txid=excluded.applied_txid
        THEN least(c.first_arrival_seq,excluded.first_arrival_seq) ELSE excluded.first_arrival_seq END,
      deadline=CASE WHEN c.applied_txid=excluded.applied_txid THEN least(c.deadline,excluded.deadline)
                    ELSE excluded.deadline END,
      pending=CASE WHEN c.applied_txid=excluded.applied_txid THEN c.pending+1 ELSE 1 END;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_collect_renewal() FROM PUBLIC,buddha_app;
--> statement-breakpoint
CREATE TRIGGER orders_collect_renewal BEFORE UPDATE OF expires_at ON orders
  FOR EACH ROW WHEN (NEW.expires_at IS DISTINCT FROM OLD.expires_at)
  EXECUTE FUNCTION orders_collect_renewal();
--> statement-breakpoint
-- Validate each owner and reconcile the market once, at explicit commit.
-- Do not let an early SET CONSTRAINTS drain the queue and leave an open
-- transaction that can sit past the original deadline.
CREATE FUNCTION orders_confirm_renewal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  closes timestamptz;
  trial_deadline timestamptz;
  first_renewed bigint;
  first_observed bigint;
  trial_keys text[]:=ARRAY['market_maker.trial_bias_bp','market_maker.trial_min_qty',
    'market_maker.trial_window_seconds'];
  k text;
  sampled_at timestamptz(3);
  flow_span interval;
  flow_deadline timestamptz;
  loss_deadline timestamptz;
  earliest timestamptz;
  remaining integer;
BEGIN
  UPDATE market_maker_renewal_checks c SET pending=c.pending-1
    WHERE c.market_id=NEW.market_id AND c.applied_txid=pg_current_xact_id()::text
      AND c.pending>0 AND EXISTS (SELECT 1 FROM ledger_accounts f WHERE f.market_id=NEW.market_id
                                AND f.kind='market_maker_funds' AND f.owner_id=NEW.user_id)
    RETURNING c.pending,c.first_arrival_seq INTO remaining,first_renewed;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'missing renewal check or mismatched maker'
      USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
  END IF;
  IF remaining>0 THEN RETURN NULL; END IF;
  SELECT m.close_at INTO closes
    FROM markets m JOIN market_liquidity_versions v ON v.market_id=m.id AND v.version=m.current_liquidity_version
    JOIN market_maker_runtime r ON r.market_id=m.id
    JOIN ledger_accounts f ON f.market_id=m.id AND f.kind='market_maker_funds'
    JOIN "user" u ON u.id=f.owner_id
    WHERE m.id=NEW.market_id AND u.id=NEW.user_id AND u.account_type='market_maker'
      AND m.status='open' AND v.m15_rules AND r.last_config_version=v.version
      AND r.desired_enabled AND r.state='ready' AND r.completed_generation=r.generation
      AND r.normal_due_at IS NULL AND r.last_error IS NULL AND r.consecutive_failures=0;
  IF closes IS NULL OR market_maker_control_held(NEW.market_id)
     OR market_maker_trial_incident(NEW.market_id) IS NOT NULL
     OR NOT market_maker_trial_stages_ready()
     OR market_maker_control_assets_valid(NEW.market_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'renewal requires a healthy current maker on a trading M15 market'
      USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
  END IF;
  -- The first eligible arrival is fixed through a passed but unexpanded
  -- trial too. Compare the whole batch by sequence, even on same-ms orders.
  SELECT CASE WHEN w.passed_at IS NULL THEN w.deadline END,o.arrival_seq
    INTO trial_deadline,first_observed FROM
    (SELECT id,state FROM market_maker_protection_events WHERE market_id=NEW.market_id ORDER BY id DESC LIMIT 1) e
    LEFT JOIN market_maker_trial_observations w ON w.trial_id=e.id
    LEFT JOIN orders o ON o.id=w.first_order_id
    WHERE e.state='trial' AND w.expansion_action_id IS NULL;
  IF FOUND THEN
    IF first_observed IS NULL THEN
      -- Match pinTrialCriteria before protection locks. Newly configured
      -- observation needs a fresh intake, never renewal of an old order.
      FOREACH k IN ARRAY trial_keys LOOP
        PERFORM pg_advisory_xact_lock_shared(hashtext('release_setting:'||k));
      END LOOP;
      PERFORM key FROM release_settings WHERE key=ANY(trial_keys) ORDER BY key FOR SHARE;
      IF (SELECT count(*) FROM release_settings WHERE status<>'undecided' AND key=ANY(trial_keys))=3 THEN
        RAISE EXCEPTION 'renewal requires a first observed quote'
          USING ERRCODE='check_violation', CONSTRAINT='orders_renewal_unobserved';
      END IF;
    ELSIF first_renewed<first_observed THEN
      RAISE EXCEPTION 'renewal predates the first observed quote'
        USING ERRCODE='check_violation', CONSTRAINT='orders_renewal_unobserved';
    END IF;
  END IF;
  -- Pin these inputs before sampling. All clocks below use this same
  -- instant so boundary crossings during either aggregation are caught.
  PERFORM market_maker_trial_lock_protection();
  sampled_at:=clock_timestamp();
  IF market_maker_trial_signal_pending(NEW.market_id,sampled_at) THEN
    RAISE EXCEPTION 'renewal blocked by pending protection'
      USING ERRCODE='check_violation', CONSTRAINT='orders_renewal_signal_pending';
  END IF;
  -- The maker flow over (sampled_at - window, sampled_at] can change
  -- when the oldest fill leaves or a future-dated fill enters. Two index
  -- probes suffice, without computing directional totals a second time.
  SELECT max(value::numeric) FILTER (WHERE key='market_maker.protection_window_seconds') * interval '1 second'
    INTO flow_span FROM release_settings
    WHERE key IN ('market_maker.protection_window_seconds','market_maker.protection_min_qty','market_maker.protection_bias_bp')
      AND status<>'undecided' AND jsonb_typeof(value)='number'
    HAVING count(*)=3;
  IF flow_span IS NOT NULL THEN
    SELECT least(
      (SELECT f.created_at+flow_span FROM fills f
        WHERE f.market_id=NEW.market_id AND f.created_at>sampled_at-flow_span AND f.created_at<=sampled_at
          AND (f.incoming_account_type='market_maker' OR f.resting_account_type='market_maker')
        ORDER BY f.created_at LIMIT 1),
      (SELECT f.created_at FROM fills f
        WHERE f.market_id=NEW.market_id AND f.created_at>sampled_at
          AND (f.incoming_account_type='market_maker' OR f.resting_account_type='market_maker')
        ORDER BY f.created_at LIMIT 1))
      INTO flow_deadline;
  END IF;
  -- The aggregation above can itself cross a loss deadline. With the
  -- policy pinned, preserve_timer checks the same live window and actual
  -- holdings without first requiring the timer to have matured.
  IF EXISTS (SELECT 1 FROM market_maker_loss_windows WHERE market_id=NEW.market_id)
     AND market_maker_trial_signal_pending(NEW.market_id,sampled_at,true) THEN
    SELECT w.above_since + s.value::numeric * interval '1 second'
      INTO STRICT loss_deadline FROM market_maker_loss_windows w
      JOIN release_settings s ON s.key='market_maker.protection_hold_seconds'
        AND s.updated_at=w.hold_setting_at
      WHERE w.market_id=NEW.market_id;
  END IF;
  -- Later markets in the same transaction must still meet every earlier
  -- market's limits, including protection deadlines.
  UPDATE market_maker_renewal_checks SET deadline=least(closes,trial_deadline,flow_deadline,loss_deadline)
    WHERE market_id=NEW.market_id AND deadline>least(closes,trial_deadline,flow_deadline,loss_deadline);
  SELECT min(deadline) INTO earliest FROM market_maker_renewal_checks
    WHERE applied_txid=pg_current_xact_id()::text;
  -- Read the clock after all checks, including any waits in the signal check.
  IF earliest IS NULL OR clock_timestamp()::timestamptz(3)>=earliest THEN
    RAISE EXCEPTION 'renewal missed its deadline' USING ERRCODE='check_violation', CONSTRAINT='orders_renewal_elapsed';
  END IF;
  -- The supported writer uses a separate, bare COMMIT command (Drizzle
  -- transaction). Match it in full, never a substring or a client GUC.
  -- Reject implicit autocommit, multi-statement strings and early flushes.
  IF current_query() IS NULL OR current_query() !~* '^[[:space:]]*commit[[:space:]]*;?[[:space:]]*$' THEN
    RAISE EXCEPTION 'renewals require a separate explicit commit'
      USING ERRCODE='check_violation', CONSTRAINT='orders_renewal_commit';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_confirm_renewal AFTER UPDATE OF expires_at ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.expires_at IS DISTINCT FROM OLD.expires_at)
  EXECUTE FUNCTION orders_confirm_renewal();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_confirm_renewal() FROM PUBLIC,buddha_app;
--> statement-breakpoint
-- 0072. A renewal changes no supply fact. Only genuine intake, fill or
-- end writes should schedule observations, including explicit flushes.
DROP TRIGGER orders_mark_market_maker_supply_pending ON orders;
--> statement-breakpoint
CREATE TRIGGER orders_mark_market_maker_supply_pending AFTER INSERT OR UPDATE OF status,filled_qty ON orders
FOR EACH ROW EXECUTE FUNCTION market_maker_supply_mark_pending();
--> statement-breakpoint
DROP TRIGGER orders_observe_market_maker_supply ON orders;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_observe_market_maker_supply AFTER INSERT OR UPDATE OF status,filled_qty ON orders
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION market_maker_supply_observe();
