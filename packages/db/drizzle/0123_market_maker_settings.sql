ALTER TABLE "market_maker_controls" DROP CONSTRAINT "market_maker_controls_admin_check";--> statement-breakpoint
ALTER TABLE "market_maker_controls" ADD CONSTRAINT "market_maker_controls_admin_check" CHECK ("market_maker_controls"."action" IN ('stop','resume','settings') OR "market_maker_controls"."requested_by" <> "market_maker_controls"."approved_by");
--> statement-breakpoint
-- #426. Keep 0121's deferred approval and immediate request links. A
-- single administrator can change settings, never transfer treasury funds.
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
    OR (a.kind='market_maker_operation' AND (NEW.action NOT IN ('stop','resume','settings') OR NEW.requested_by<>NEW.approved_by
       OR a.request_reason !~ '[^[:space:]]' OR a.decision_reason IS DISTINCT FROM a.request_reason))
    OR NEW.applied_txid IS DISTINCT FROM pg_current_xact_id()::text
    OR NOT market_maker_control_current_write(a_xid)
    OR (SELECT count(*) FROM profiles WHERE user_id IN (NEW.requested_by,NEW.approved_by) AND role='admin' AND closed_at IS NULL)<>(CASE WHEN a.kind='market_maker_operation' THEN 1 ELSE 2 END)
    OR r.market_id IS NULL OR v.version IS NULL OR m.opened_liquidity_version IS NULL
    OR (m.status<>'open' AND NOT (NEW.action IN ('stop','settings') AND m.status='paused'))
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
  IF NEW.action IN ('settings','increase') THEN
    -- Reconcile after cancelling the old quotes. An observation from a
    -- prior transaction or one with live bids or asks is stale. The ledger
    -- position distinguishes a prior audit from a same-millisecond transfer.
    SELECT id INTO funds FROM ledger_accounts WHERE kind='market_maker_funds' AND market_id=m.id;
    IF NOT EXISTS (
      SELECT 1 FROM (
        SELECT q.*, q.xmin AS xid FROM reconciliation_results q
        WHERE q.target_key='market:'||m.id::text ORDER BY q.id DESC LIMIT 1
      ) audit WHERE audit.passed AND audit.scope='market' AND audit.market_id=m.id
        AND audit.source='manual' AND audit.actor_id=NEW.approved_by
        AND audit.checked_at BETWEEN a.decided_at AND NEW.performed_at
        AND market_maker_control_current_write(audit.xid)
        AND audit.facts->>'liveMakerOrders'='0'
        AND (NEW.action<>'increase' OR audit.ledger_cursor<NEW.ledger_entry_id)
        AND audit.facts->'accounts' @> jsonb_build_array(jsonb_build_object(
          'kind','market_maker_funds','accountId',funds::text,'lockedCoin','0','expectedLockedCoin','0'))
    ) OR EXISTS (
      SELECT 1 FROM orders o JOIN ledger_accounts f ON f.id=funds AND f.owner_id=o.user_id
      WHERE o.market_id=m.id AND o.status IN ('open','partially_filled')
    ) OR EXISTS (
      SELECT 1 FROM positions pos JOIN ledger_accounts f ON f.id=funds AND f.owner_id=pos.user_id
      WHERE pos.market_id=m.id AND pos.locked_qty<>0
    ) THEN
      RAISE EXCEPTION 'control version requires cancelled maker orders and a fresh passing reconciliation'
        USING ERRCODE='check_violation';
    END IF;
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
  oldv market_liquidity_versions%ROWTYPE; a approval_requests%ROWTYPE; c jsonb; settings jsonb; expected jsonb;
  sensitivity_changed boolean; volume_changed boolean;
BEGIN
  SELECT * INTO r FROM market_maker_runtime WHERE market_id=NEW.market_id;
  SELECT * INTO m FROM markets WHERE id=NEW.market_id;
  SELECT * INTO v FROM market_liquidity_versions WHERE market_id=m.id AND version=NEW.after_version;
  SELECT * INTO oldv FROM market_liquidity_versions WHERE market_id=m.id AND version=NEW.before_version;
  SELECT * INTO a FROM approval_requests WHERE id=NEW.approval_id;
  c:=a.payload->'change';
  IF (SELECT count(*) FROM profiles WHERE user_id IN (NEW.requested_by,NEW.approved_by) AND role='admin' AND closed_at IS NULL)<>(CASE WHEN a.kind='market_maker_operation' THEN 1 ELSE 2 END)
    OR (m.status<>'open' AND NOT (NEW.action IN ('stop','settings') AND m.status='paused'))
    OR r.control_generation IS DISTINCT FROM NEW.after_control_generation OR r.generation<NEW.after_generation
    OR r.desired_enabled IS DISTINCT FROM NEW.after_desired_enabled OR m.current_liquidity_version IS DISTINCT FROM NEW.after_version
    OR m.opened_liquidity_version IS NULL OR market_maker_control_held(m.id)
    OR NOT market_maker_control_assets_valid(m.id) OR v.version IS NULL
    OR (NEW.action IN ('settings','increase') AND
      (v.created_by<>NEW.approved_by OR v.created_at<>NEW.performed_at OR v.reason<>a.decision_reason
        OR v.m15_rules IS DISTINCT FROM oldv.m15_rules
        OR EXISTS (SELECT 1 FROM orders o JOIN ledger_accounts f ON f.market_id=m.id
          AND f.kind='market_maker_funds' AND f.owner_id=o.user_id
          WHERE o.market_id=m.id AND o.status IN ('open','partially_filled'))
        OR EXISTS (SELECT 1 FROM positions pos JOIN ledger_accounts f ON f.market_id=m.id
          AND f.kind='market_maker_funds' AND f.owner_id=pos.user_id
          WHERE pos.market_id=m.id AND pos.locked_qty<>0))) THEN
    RAISE EXCEPTION 'control approval, runtime, configuration and assets must commit together' USING ERRCODE='check_violation';
  END IF;
  -- Compare to the immutable version itself, including unchanged values.
  -- No null cap removes a limit. Only a matched pair can set supply caps.
  IF NEW.action IN ('settings','increase') THEN
    volume_changed := (v.max_loss_coin,v.levels,v.quantity,v.safety_ticks,
                       v.supply_increase_cap,v.supply_decrease_cap,v.trial_cap)
      IS DISTINCT FROM (oldv.max_loss_coin,oldv.levels,oldv.quantity,oldv.safety_ticks,
                        oldv.supply_increase_cap,oldv.supply_decrease_cap,oldv.trial_cap);
    sensitivity_changed := v.b IS DISTINCT FROM oldv.b;
    IF NEW.action='increase' THEN
      IF sensitivity_changed OR volume_changed OR v.budget_coin<>oldv.budget_coin+NEW.additional_coin THEN
        RAISE EXCEPTION 'a treasury increase changes only the budget' USING ERRCODE='check_violation';
      END IF;
    ELSE
      settings := c->'settings';
      expected := jsonb_build_object('maxLossCoin',v.max_loss_coin::text,'levels',v.levels,
                                     'quantity',v.quantity,'safetyTicks',v.safety_ticks);
      IF a.kind='market_maker_operation' THEN
        IF settings ? 'b' THEN expected := expected || jsonb_build_object('b',v.b); END IF;
        IF settings ? 'supplyIncreaseCap' AND v.supply_increase_cap IS NOT NULL THEN
          expected := expected || jsonb_build_object('supplyIncreaseCap',v.supply_increase_cap,
                                                      'supplyDecreaseCap',v.supply_decrease_cap);
        END IF;
        IF settings ? 'trialCap' AND v.trial_cap IS NOT NULL THEN
          expected := expected || jsonb_build_object('trialCap',v.trial_cap);
        END IF;
      END IF;
      IF c IS DISTINCT FROM jsonb_build_object('action','settings','settings',expected)
        OR v.budget_coin<>oldv.budget_coin OR sensitivity_changed=volume_changed
        OR (sensitivity_changed AND (m.status<>'paused' OR NOT (expected ? 'b')))
        OR (NOT (expected ? 'supplyIncreaseCap') AND (v.supply_increase_cap,v.supply_decrease_cap)
            IS DISTINCT FROM (oldv.supply_increase_cap,oldv.supply_decrease_cap))
        OR (NOT (expected ? 'trialCap') AND v.trial_cap IS DISTINCT FROM oldv.trial_cap) THEN
        RAISE EXCEPTION 'settings require exactly one authorized group and paused sensitivity changes'
          USING ERRCODE='check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Extend 0119 only for a market whose status is kept through the control.
-- The deferred control guard matches every field against the approval.
CREATE OR REPLACE FUNCTION market_liquidity_versions_check_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE m markets%ROWTYPE; cur market_liquidity_versions%ROWTYPE; approved jsonb;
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
  IF EXISTS(SELECT 1 FROM market_maker_controls c WHERE c.market_id=m.id
    AND (m.status='open' OR (m.status='paused' AND c.action='settings'))
    AND c.applied_txid=pg_current_xact_id()::text AND c.action IN ('settings','increase')
    AND c.before_version=m.current_liquidity_version AND c.after_version=NEW.version
    AND c.approved_by=NEW.created_by AND c.performed_at=NEW.created_at) THEN
    SELECT * INTO cur FROM market_liquidity_versions v
      WHERE v.market_id = m.id AND v.version = m.current_liquidity_version;
    IF NEW.m15_rules IS DISTINCT FROM cur.m15_rules THEN
      RAISE EXCEPTION 'a control version keeps the market''s M15 rules marker'
        USING ERRCODE = 'check_violation';
    END IF;
    SELECT a.payload->'change'->'settings' INTO approved
      FROM market_maker_controls c JOIN approval_requests a ON a.id=c.approval_id
      WHERE c.market_id=m.id AND c.applied_txid=pg_current_xact_id()::text
        AND c.after_version=NEW.version AND c.action='settings' AND a.kind='market_maker_operation';
    IF NEW.trial_cap IS DISTINCT FROM cur.trial_cap AND
       (NEW.trial_cap IS NULL OR approved->'trialCap' IS DISTINCT FROM to_jsonb(NEW.trial_cap)) THEN
      RAISE EXCEPTION 'a control version keeps the trial cap unless approved' USING ERRCODE='check_violation';
    END IF;
    IF (NEW.supply_increase_cap,NEW.supply_decrease_cap)
      IS DISTINCT FROM (cur.supply_increase_cap,cur.supply_decrease_cap)
      AND (NEW.supply_increase_cap IS NULL OR NEW.supply_decrease_cap IS NULL
        OR approved->'supplyIncreaseCap' IS DISTINCT FROM to_jsonb(NEW.supply_increase_cap)
        OR approved->'supplyDecreaseCap' IS DISTINCT FROM to_jsonb(NEW.supply_decrease_cap)) THEN
      RAISE EXCEPTION 'a control version keeps the market''s supply caps unless approved'
        USING ERRCODE='check_violation';
    END IF;
    IF NEW.b IS DISTINCT FROM cur.b AND m.status<>'paused' THEN
      RAISE EXCEPTION 'a sensitivity change requires paused trading' USING ERRCODE='check_violation';
    END IF;
    -- Signed trial fill history still depends on the last approved cap after
    -- a new protection event. Only expansion ends the latest trial's bound.
    IF NEW.trial_cap IS DISTINCT FROM cur.trial_cap AND EXISTS (
      SELECT 1 FROM (
        SELECT t.id FROM market_maker_protection_events t
        WHERE t.market_id=m.id AND t.state='trial' ORDER BY t.id DESC LIMIT 1
      ) latest LEFT JOIN market_maker_trial_observations o ON o.trial_id=latest.id
      WHERE o.expansion_action_id IS NULL
    ) THEN
      RAISE EXCEPTION 'an unexpanded trial keeps its approved cap' USING ERRCODE='check_violation';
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
-- Keep 0093's pre-open and opened version rules. While paused, only an
-- approved settings operation can advance the current version.
CREATE OR REPLACE FUNCTION markets_keep_liquidity_versions() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.current_liquidity_version IS NOT NULL OR NEW.opened_liquidity_version IS NOT NULL THEN
      RAISE EXCEPTION 'a new market has no liquidity version yet' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.current_liquidity_version IS DISTINCT FROM OLD.current_liquidity_version THEN
    IF NOT (NEW.status=OLD.status AND EXISTS(
      SELECT 1 FROM market_maker_controls c WHERE c.market_id=NEW.id
        AND (OLD.status='open' OR (OLD.status='paused' AND c.action='settings'))
        AND c.applied_txid=pg_current_xact_id()::text AND c.action IN ('settings','increase')
        AND c.before_version=OLD.current_liquidity_version AND c.after_version=NEW.current_liquidity_version
        AND EXISTS(SELECT 1 FROM market_liquidity_versions v WHERE v.market_id=NEW.id AND v.version=c.after_version)))
      AND (OLD.status NOT IN ('draft', 'review') OR NEW.status IS DISTINCT FROM OLD.status
       OR OLD.opened_liquidity_version IS NOT NULL
       OR NEW.current_liquidity_version IS NULL
       OR NEW.current_liquidity_version <> COALESCE(OLD.current_liquidity_version, 0) + 1
       OR NOT EXISTS (SELECT 1 FROM market_liquidity_versions v
                      WHERE v.market_id = NEW.id AND v.version = NEW.current_liquidity_version)) THEN
      RAISE EXCEPTION 'current liquidity changes only to the next recorded version of a draft or a market in review'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF NEW.opened_liquidity_version IS DISTINCT FROM OLD.opened_liquidity_version THEN
    IF OLD.opened_liquidity_version IS NOT NULL OR OLD.status <> 'scheduled' OR NEW.status <> 'open'
       OR NEW.opened_liquidity_version IS NULL
       OR NEW.opened_liquidity_version IS DISTINCT FROM NEW.current_liquidity_version
       OR NOT EXISTS (SELECT 1 FROM market_liquidity_versions v
                      WHERE v.market_id = NEW.id AND v.version = NEW.opened_liquidity_version) THEN
      RAISE EXCEPTION 'opened liquidity is fixed once at the scheduled open'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status = 'scheduled' AND NEW.status = 'open'
     AND (NEW.opened_liquidity_version IS NULL
          OR NEW.opened_liquidity_version IS DISTINCT FROM NEW.current_liquidity_version) THEN
    RAISE EXCEPTION 'scheduled open requires its current liquidity version'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
