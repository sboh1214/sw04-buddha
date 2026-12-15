ALTER TABLE "approval_requests" DROP CONSTRAINT "approval_requests_decider_not_requester_check";--> statement-breakpoint
ALTER TABLE "market_maker_controls" DROP CONSTRAINT "market_maker_controls_admin_check";--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decider_not_requester_check" CHECK ("approval_requests"."kind" IN ('market_review','market_maker_operation') OR "approval_requests"."decided_by" IS DISTINCT FROM "approval_requests"."requested_by");--> statement-breakpoint
ALTER TABLE "market_maker_controls" ADD CONSTRAINT "market_maker_controls_admin_check" CHECK ("market_maker_controls"."action" IN ('stop','resume') OR "market_maker_controls"."requested_by" <> "market_maker_controls"."approved_by");
--> statement-breakpoint
-- #422. The original two-admin kind and treasury checks are unchanged.
CREATE OR REPLACE FUNCTION market_maker_controls_check_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a approval_requests%ROWTYPE; m markets%ROWTYPE; r market_maker_runtime%ROWTYPE;
  v market_liquidity_versions%ROWTYPE; e ledger_entries%ROWTYPE; p jsonb; c jsonb; d jsonb;
  treasury bigint; funds bigint; b jsonb; a_xid xid; e_xid xid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
  SELECT * INTO m FROM markets WHERE id=NEW.market_id;
  SELECT * INTO r FROM market_maker_runtime WHERE market_id=m.id;
  SELECT * INTO v FROM market_liquidity_versions WHERE market_id=m.id AND version=m.current_liquidity_version;
  SELECT * INTO a FROM approval_requests WHERE id=NEW.approval_id;
  SELECT xmin INTO a_xid FROM approval_requests WHERE id=a.id;
  p:=a.payload; c:=p->'change';
  IF a.id IS NULL OR a.kind NOT IN ('market_maker_control','market_maker_operation') OR a.target_type IS DISTINCT FROM 'market'
    OR a.target_id IS DISTINCT FROM m.id::text OR a.status<>'approved' OR a.decided_at IS NULL
    OR a.requested_by IS DISTINCT FROM NEW.requested_by OR a.decided_by IS DISTINCT FROM NEW.approved_by
    OR (a.kind='market_maker_control' AND NEW.requested_by=NEW.approved_by)
    OR (a.kind='market_maker_operation' AND (NEW.action NOT IN ('stop','resume') OR NEW.requested_by<>NEW.approved_by
       OR a.request_reason !~ '[^[:space:]]' OR a.decision_reason IS DISTINCT FROM a.request_reason))
    OR NEW.applied_txid IS DISTINCT FROM pg_current_xact_id()::text
    OR NOT market_maker_control_current_write(a_xid)
    OR (SELECT count(*) FROM profiles WHERE user_id IN (NEW.requested_by,NEW.approved_by) AND role='admin' AND closed_at IS NULL)<>(CASE WHEN a.kind='market_maker_operation' THEN 1 ELSE 2 END)
    OR r.market_id IS NULL OR v.version IS NULL OR m.opened_liquidity_version IS NULL
    OR (m.status<>'open' AND NOT (NEW.action='stop' AND m.status='paused'))
    OR m.close_at<=clock_timestamp() OR market_maker_control_held(m.id)
    OR NOT market_maker_control_assets_valid(m.id)
    OR NEW.action IS DISTINCT FROM c->>'action'
    OR NEW.before_version IS DISTINCT FROM v.version OR NEW.before_version::text IS DISTINCT FROM p->>'baseVersion'
    OR NEW.before_control_generation IS DISTINCT FROM r.control_generation OR NEW.before_control_generation::text IS DISTINCT FROM p->>'baseControlGeneration'
    OR NEW.before_generation IS DISTINCT FROM r.generation
    OR NEW.before_desired_enabled IS DISTINCT FROM r.desired_enabled
    OR p->'beforeDesiredEnabled' IS DISTINCT FROM to_jsonb(r.desired_enabled)
    OR p->'beforeConfig' IS DISTINCT FROM jsonb_build_object('budgetCoin',v.budget_coin::text,
      'maxLossCoin',v.max_loss_coin::text,'b',v.b,'levels',v.levels,'quantity',v.quantity,'safetyTicks',v.safety_ticks)
    OR NEW.after_desired_enabled IS DISTINCT FROM (CASE NEW.action WHEN 'stop' THEN false WHEN 'resume' THEN true ELSE r.desired_enabled END)
    OR (NEW.action='stop' AND NOT r.desired_enabled) OR (NEW.action='resume' AND r.desired_enabled)
    OR NEW.performed_at<a.decided_at THEN
    RAISE EXCEPTION 'control requires current authorized approval, exact generation and healthy market' USING ERRCODE='check_violation';
  END IF;
  IF NEW.action='resume' AND NOT EXISTS (
    SELECT 1 FROM release_settings stage_a,release_settings h,release_settings q
    WHERE stage_a.key='market_maker.reduce_at_bp' AND h.key='market_maker.halt_at_bp'
      AND q.key='market_maker.reduce_ratio_bp'
      AND jsonb_typeof(stage_a.value)='number' AND jsonb_typeof(h.value)='number' AND jsonb_typeof(q.value)='number'
      AND (stage_a.value::text)::numeric=trunc((stage_a.value::text)::numeric)
      AND (h.value::text)::numeric=trunc((h.value::text)::numeric)
      AND (q.value::text)::numeric=trunc((q.value::text)::numeric)
      AND (stage_a.value::text)::numeric BETWEEN 0 AND 10000
      AND (h.value::text)::numeric BETWEEN (stage_a.value::text)::numeric AND 10000
      AND (q.value::text)::numeric BETWEEN 0 AND 5000
  ) THEN RAISE EXCEPTION 'resume requires complete valid risk stages' USING ERRCODE='check_violation'; END IF;
  IF NEW.action='stop' AND EXISTS(SELECT 1 FROM orders WHERE market_id=m.id AND user_id=(SELECT owner_id FROM ledger_accounts WHERE market_id=m.id AND kind='market_maker_funds') AND status IN ('open','partially_filled')) THEN
    RAISE EXCEPTION 'stop must cancel all maker orders in its transaction' USING ERRCODE='check_violation';
  END IF;
  IF NEW.action='increase' THEN
    d:=p->'demandSnapshot';
    IF NEW.additional_coin::text IS DISTINCT FROM c->>'additionalCoin'
      OR v.budget_coin::numeric+NEW.additional_coin>1000000000000000
      OR d IS NULL OR jsonb_typeof(d)<>'object'
      OR d->>'from' IS DISTINCT FROM c->'demand'->>'from' OR d->>'to' IS DISTINCT FROM c->'demand'->>'to'
      OR (d->>'from')::timestamptz>=(d->>'to')::timestamptz OR (d->>'to')::timestamptz>(d->>'capturedAt')::timestamptz
      OR (d->>'capturedAt')::timestamptz>a.requested_at
      OR coalesce(length(btrim(c->'demand'->>'independentParticipants')),0) NOT BETWEEN 1 AND 500
      OR coalesce(length(btrim(c->'demand'->>'bidirectionalTrading')),0) NOT BETWEEN 1 AND 500
      OR coalesce(length(btrim(c->'demand'->>'actualDemand')),0) NOT BETWEEN 1 AND 500
      OR d IS DISTINCT FROM market_maker_demand_snapshot(m.id,(d->>'from')::timestamptz,(d->>'to')::timestamptz,(d->>'capturedAt')::timestamptz,(d->>'lastFillId')::bigint) THEN
      RAISE EXCEPTION 'budget increase needs its fixed amount and server evidence' USING ERRCODE='check_violation';
    END IF;
    SELECT id INTO treasury FROM ledger_accounts WHERE kind='treasury';
    SELECT id INTO funds FROM ledger_accounts WHERE kind='market_maker_funds' AND market_id=m.id;
    SELECT * INTO e FROM ledger_entries WHERE id=NEW.ledger_entry_id;
    SELECT xmin INTO e_xid FROM ledger_entries WHERE id=e.id;
    b:=reconciliation_correction_book(treasury);
    IF e.id IS NULL OR e.type<>'BOT_ALLOCATION' OR e.amount_coin<>NEW.additional_coin
      OR e.from_account_id IS DISTINCT FROM treasury OR e.to_account_id IS DISTINCT FROM funds
      OR e.market_id IS DISTINCT FROM m.id OR e.ref_type<>'approval_request' OR e.ref_id<>a.id::text
      OR e.idempotency_key<>a.id::text OR e.created_at<>NEW.performed_at
      OR NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='transactionid' AND transactionid=e_xid AND mode='ExclusiveLock' AND granted)
      OR b IS NULL OR b->>'available' IS NULL OR b->>'locked'<>'0'
      OR b->>'available' IS DISTINCT FROM b->>'ledger' OR b->>'ledger' IS DISTINCT FROM b->>'sum'
      OR b->>'ledger' IS DISTINCT FROM b->>'last' THEN
      RAISE EXCEPTION 'budget increase needs the exact same-transaction treasury transfer' USING ERRCODE='check_violation';
    END IF;
  ELSIF p->'demandSnapshot' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'only budget increase has demand evidence' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION market_maker_controls_check_link() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r market_maker_runtime%ROWTYPE; m markets%ROWTYPE; v market_liquidity_versions%ROWTYPE;
  oldv market_liquidity_versions%ROWTYPE; a approval_requests%ROWTYPE; c jsonb;
BEGIN
  SELECT * INTO r FROM market_maker_runtime WHERE market_id=NEW.market_id;
  SELECT * INTO m FROM markets WHERE id=NEW.market_id;
  SELECT * INTO v FROM market_liquidity_versions WHERE market_id=m.id AND version=NEW.after_version;
  SELECT * INTO oldv FROM market_liquidity_versions WHERE market_id=m.id AND version=NEW.before_version;
  SELECT * INTO a FROM approval_requests WHERE id=NEW.approval_id;
  c:=a.payload->'change';
  IF (SELECT count(*) FROM profiles WHERE user_id IN (NEW.requested_by,NEW.approved_by) AND role='admin' AND closed_at IS NULL)<>(CASE WHEN a.kind='market_maker_operation' THEN 1 ELSE 2 END)
    OR (m.status<>'open' AND NOT (NEW.action='stop' AND m.status='paused'))
    OR r.control_generation IS DISTINCT FROM NEW.after_control_generation OR r.generation<NEW.after_generation
    OR r.desired_enabled IS DISTINCT FROM NEW.after_desired_enabled OR m.current_liquidity_version IS DISTINCT FROM NEW.after_version
    OR m.opened_liquidity_version IS NULL OR market_maker_control_held(m.id)
    OR NOT market_maker_control_assets_valid(m.id) OR v.version IS NULL
    OR (NEW.action IN ('settings','increase') AND (v.created_by<>NEW.approved_by OR v.created_at<>NEW.performed_at OR v.reason<>a.decision_reason OR v.b<>oldv.b))
    OR (NEW.action='settings' AND (v.budget_coin<>oldv.budget_coin OR v.max_loss_coin::text IS DISTINCT FROM c->'settings'->>'maxLossCoin'
      OR v.levels::text IS DISTINCT FROM c->'settings'->>'levels' OR v.quantity::text IS DISTINCT FROM c->'settings'->>'quantity'
      OR v.safety_ticks::text IS DISTINCT FROM c->'settings'->>'safetyTicks'
      OR (v.max_loss_coin,v.levels,v.quantity,v.safety_ticks) IS NOT DISTINCT FROM (oldv.max_loss_coin,oldv.levels,oldv.quantity,oldv.safety_ticks)))
    OR (NEW.action='increase' AND (v.budget_coin<>oldv.budget_coin+NEW.additional_coin
      OR (v.max_loss_coin,v.levels,v.quantity,v.safety_ticks) IS DISTINCT FROM (oldv.max_loss_coin,oldv.levels,oldv.quantity,oldv.safety_ticks))) THEN
    RAISE EXCEPTION 'control approval, runtime, configuration and assets must commit together' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER approval_market_maker_operation_link AFTER UPDATE ON approval_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.kind='market_maker_operation' AND NEW.status='approved')
  EXECUTE FUNCTION approval_market_maker_control_link();
--> statement-breakpoint
-- The decision UPDATE has its own xmin. Also require execution in the
-- original INSERT transaction so an immediate switch can never wait pending.
CREATE CONSTRAINT TRIGGER approval_market_maker_operation_insert_link AFTER INSERT ON approval_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.kind='market_maker_operation')
  EXECUTE FUNCTION approval_market_maker_control_link();
