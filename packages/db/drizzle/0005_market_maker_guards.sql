-- Market maker guards: 유동성 버전 and 프리셋, the treasury, allocations, runs, recalls, the supply
-- history, controls, order deadlines, reservations, the 손실 한도, protection and trials, renewals
-- and the maker watch. See 0002_account_guards.sql for what holds in every guard file.

CREATE FUNCTION market_liquidity_versions_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'market liquidity version is a permanent record and takes no %', TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_liquidity_versions_keep_record
BEFORE UPDATE OR DELETE ON market_liquidity_versions
FOR EACH ROW EXECUTE FUNCTION market_liquidity_versions_keep_record();--> statement-breakpoint
CREATE TRIGGER liquidity_preset_immutable BEFORE UPDATE OR DELETE ON liquidity_preset_versions
  FOR EACH ROW EXECUTE FUNCTION market_liquidity_versions_keep_record();--> statement-breakpoint
-- A 유동성 버전 is added under the market's locks, by a current admin, as one of two things:
-- - the next version of a draft or a market in REVIEW;
-- - a control's (`settings`, `increase`) version of an open market, or of a paused one for
--   `settings`. `b` moves only while paused, and an unexpanded trial keeps its cap. The deferred
--   `market_maker_controls_check_link` matches every field against the control.
CREATE FUNCTION market_liquidity_versions_check_insert() RETURNS trigger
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
  IF EXISTS(SELECT 1 FROM market_maker_controls c WHERE c.market_id=m.id
    AND (m.status='open' OR (m.status='paused' AND c.action='settings'))
    AND c.applied_txid=pg_current_xact_id()::text AND c.action IN ('settings','increase')
    AND c.before_version=m.current_liquidity_version AND c.after_version=NEW.version
    AND c.approved_by=NEW.created_by AND c.performed_at=NEW.created_at) THEN
    SELECT * INTO cur FROM market_liquidity_versions v
      WHERE v.market_id = m.id AND v.version = m.current_liquidity_version;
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
$$;--> statement-breakpoint
CREATE TRIGGER market_liquidity_versions_check_insert
BEFORE INSERT ON market_liquidity_versions
FOR EACH ROW EXECUTE FUNCTION market_liquidity_versions_check_insert();--> statement-breakpoint
-- The current version moves one up on a draft or a market in REVIEW that stays in its status,
-- or by a control on an open market, or on a paused one for `settings`. The opened
-- version is set once, at the opening, to the current one.
CREATE FUNCTION markets_keep_liquidity_versions() RETURNS trigger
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
$$;--> statement-breakpoint
CREATE TRIGGER markets_keep_liquidity_versions
BEFORE INSERT OR UPDATE OF status, current_liquidity_version, opened_liquidity_version ON markets
FOR EACH ROW EXECUTE FUNCTION markets_keep_liquidity_versions();--> statement-breakpoint
-- A version and its current pointer commit together. An INSERT without the pointer may not
-- leave an unreachable immutable row that would consume the next version number forever.
CREATE FUNCTION market_liquidity_versions_check_link() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM markets m WHERE m.id = NEW.market_id
      AND m.current_liquidity_version = (
        SELECT max(v.version) FROM market_liquidity_versions v WHERE v.market_id = NEW.market_id
      )
  ) THEN
    RAISE EXCEPTION 'liquidity history and current pointer must commit together'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER market_liquidity_versions_check_link
AFTER INSERT ON market_liquidity_versions DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION market_liquidity_versions_check_link();--> statement-breakpoint
CREATE FUNCTION market_maker_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'market maker financial and execution records are immutable' USING ERRCODE='check_violation'; END;
$$;--> statement-breakpoint
CREATE TRIGGER treasury_issuances_keep_record BEFORE UPDATE OR DELETE ON treasury_issuances
FOR EACH ROW EXECUTE FUNCTION market_maker_keep_record();--> statement-breakpoint
CREATE TRIGGER market_maker_allocations_keep_record BEFORE UPDATE OR DELETE ON market_maker_allocations
FOR EACH ROW EXECUTE FUNCTION market_maker_keep_record();--> statement-breakpoint
CREATE TRIGGER market_maker_runs_keep_record BEFORE UPDATE OR DELETE ON market_maker_runs
FOR EACH ROW EXECUTE FUNCTION market_maker_keep_record();--> statement-breakpoint
CREATE TRIGGER market_maker_recalls_keep_record BEFORE UPDATE OR DELETE ON market_maker_recalls
FOR EACH ROW EXECUTE FUNCTION market_maker_keep_record();--> statement-breakpoint
CREATE TRIGGER market_maker_controls_keep_record BEFORE UPDATE OR DELETE ON market_maker_controls FOR EACH ROW EXECUTE FUNCTION market_maker_keep_record();--> statement-breakpoint
CREATE FUNCTION treasury_issuances_check_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a approval_requests%ROWTYPE; e ledger_entries%ROWTYPE; treasury bigint; ledger_xid xid;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
  SELECT * INTO a FROM approval_requests WHERE id=NEW.approval_id FOR UPDATE;
  SELECT * INTO e FROM ledger_entries WHERE id=NEW.ledger_entry_id;
  SELECT xmin INTO ledger_xid FROM ledger_entries WHERE id=NEW.ledger_entry_id;
  SELECT id INTO treasury FROM ledger_accounts WHERE kind='treasury';
  IF a.id IS NULL OR a.kind<>'treasury_issue' OR a.status<>'approved'
    OR a.target_type IS DISTINCT FROM 'treasury' OR a.target_id IS DISTINCT FROM 'treasury'
    OR a.requested_by IS DISTINCT FROM NEW.issued_by OR a.decided_by IS DISTINCT FROM NEW.issued_by
    OR NOT EXISTS(SELECT 1 FROM profiles WHERE user_id=NEW.issued_by AND role='admin' AND closed_at IS NULL)
    OR jsonb_typeof(a.payload->'amountCoin') IS DISTINCT FROM 'string'
    OR a.payload->>'amountCoin' IS DISTINCT FROM NEW.amount_coin::text
    OR NEW.applied_txid IS DISTINCT FROM pg_current_xact_id()::text
    OR NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='transactionid'
      AND transactionid=ledger_xid AND mode='ExclusiveLock' AND granted)
    OR e.id IS NULL OR e.type<>'TREASURY_MINT' OR e.amount_coin<>NEW.amount_coin
    OR e.from_account_id IS NOT NULL OR e.to_account_id IS DISTINCT FROM treasury
    OR e.market_id IS NOT NULL OR e.ref_type<>'approval_request' OR e.ref_id<>a.id::text
    OR e.idempotency_key<>a.id::text OR e.created_at<>NEW.created_at
    OR NOT EXISTS(SELECT 1 FROM balances b WHERE b.account_id=treasury AND b.locked_coin=0
      AND b.available_coin=b.ledger_coin AND b.ledger_coin=e.to_balance_after_coin
      AND b.ledger_coin=ledger_account_last_after(treasury)
      AND b.ledger_coin=(SELECT coalesce(sum(CASE WHEN le.to_account_id=treasury THEN le.amount_coin ELSE -le.amount_coin END),0)
        FROM ledger_entries le WHERE le.to_account_id=treasury OR le.from_account_id=treasury)) THEN
    RAISE EXCEPTION 'treasury issuance needs its exact current approved mint' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER treasury_issuances_check_insert BEFORE INSERT ON treasury_issuances
FOR EACH ROW EXECUTE FUNCTION treasury_issuances_check_insert();--> statement-breakpoint
-- The initial allocation of a scheduled market follows its approved review: the approval's
-- version, amount and admins.
CREATE FUNCTION market_maker_allocations_check_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a approval_requests%ROWTYPE; v market_liquidity_versions%ROWTYPE; m markets%ROWTYPE;
  ev market_events%ROWTYPE; e ledger_entries%ROWTYPE; treasury bigint; funds bigint; ledger_xid xid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  SELECT * INTO m FROM markets WHERE id=NEW.market_id;
  SELECT * INTO ev FROM market_events WHERE id=NEW.approved_event_id;
  SELECT * INTO a FROM approval_requests WHERE id=NEW.approval_id;
  SELECT * INTO v FROM market_liquidity_versions WHERE market_id=NEW.market_id AND version=NEW.liquidity_version;
  SELECT * INTO e FROM ledger_entries WHERE id=NEW.ledger_entry_id;
  SELECT xmin INTO ledger_xid FROM ledger_entries WHERE id=NEW.ledger_entry_id;
  SELECT id INTO treasury FROM ledger_accounts WHERE kind='treasury';
  SELECT id INTO funds FROM ledger_accounts WHERE kind='market_maker_funds' AND market_id=NEW.market_id;
  -- The historic approval remains valid after its admins lose their roles. It already passed
  -- current-role controls when decided; do not re-approve it at a scheduled opening.
  IF m.id IS NULL OR m.status<>'scheduled' OR m.status_event_id IS DISTINCT FROM ev.id
    OR m.current_liquidity_version IS DISTINCT FROM NEW.liquidity_version
    OR ev.id IS NULL OR ev.market_id<>m.id OR ev.type<>'approved' OR ev.from_status IS DISTINCT FROM 'review'
    OR ev.to_status IS DISTINCT FROM 'scheduled' OR ev.payload->>'approvalId' IS DISTINCT FROM a.id::text
    OR ev.actor_id IS DISTINCT FROM a.decided_by
    OR a.id IS NULL OR a.kind<>'market_review' OR a.status<>'approved' OR a.decided_at IS NULL
    OR a.target_type IS DISTINCT FROM 'market' OR a.target_id IS DISTINCT FROM m.id::text
    OR a.decided_by IS NULL
    OR v.version IS NULL OR v.created_at>a.decided_at OR v.budget_coin<>NEW.amount_coin
    OR (a.payload ? 'liquidityVersion' AND a.payload->>'liquidityVersion' IS DISTINCT FROM NEW.liquidity_version::text)
    OR NEW.applied_txid IS DISTINCT FROM pg_current_xact_id()::text
    OR NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='transactionid'
      AND transactionid=ledger_xid AND mode='ExclusiveLock' AND granted)
    OR e.id IS NULL OR e.type<>'BOT_ALLOCATION' OR e.amount_coin<>NEW.amount_coin
    OR e.from_account_id IS DISTINCT FROM treasury OR e.to_account_id IS DISTINCT FROM funds
    OR e.market_id IS DISTINCT FROM m.id OR e.ref_type<>'approval_request' OR e.ref_id<>a.id::text
    OR e.idempotency_key<>a.id::text OR e.created_at<>NEW.created_at
    OR EXISTS(SELECT 1 FROM reconciliation_holds h WHERE h.market_id=m.id AND h.recovered_at IS NULL)
    OR EXISTS(SELECT 1 FROM market_pauses p WHERE p.market_id=m.id AND p.reason='ledger_failure'
      AND (p.ended_at IS NULL OR p.end_kind='closed_at_close')
      AND NOT EXISTS(SELECT 1 FROM reconciliation_recoveries r WHERE r.pause_id=p.id))
    OR EXISTS(SELECT 1 FROM positions p JOIN ledger_accounts f ON f.id=funds
      WHERE p.market_id=m.id AND p.user_id=f.owner_id)
    OR EXISTS(SELECT 1 FROM ledger_entries le WHERE (le.from_account_id=funds OR le.to_account_id=funds) AND le.id<>e.id)
    OR NOT EXISTS(SELECT 1 FROM balances b WHERE b.account_id=funds AND b.locked_coin=0
      AND b.available_coin=NEW.amount_coin AND b.ledger_coin=NEW.amount_coin)
    OR NOT EXISTS(SELECT 1 FROM balances b WHERE b.account_id=treasury AND b.locked_coin=0
      AND b.available_coin=b.ledger_coin AND b.ledger_coin=e.from_balance_after_coin
      AND b.ledger_coin=ledger_account_last_after(treasury)
      AND b.ledger_coin=(SELECT coalesce(sum(CASE WHEN le.to_account_id=treasury THEN le.amount_coin ELSE -le.amount_coin END),0)
        FROM ledger_entries le WHERE le.to_account_id=treasury OR le.from_account_id=treasury)) THEN
    RAISE EXCEPTION 'initial allocation needs its current approved market and exact liquidity version' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_allocations_check_insert BEFORE INSERT ON market_maker_allocations
FOR EACH ROW EXECUTE FUNCTION market_maker_allocations_check_insert();--> statement-breakpoint
CREATE FUNCTION ledger_entries_market_maker_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.type='TREASURY_MINT' THEN
    IF NOT EXISTS(SELECT 1 FROM treasury_issuances i WHERE i.ledger_entry_id=NEW.id
      AND i.applied_txid=pg_current_xact_id()::text AND i.approval_id::text=NEW.ref_id
      AND i.approval_id::text=NEW.idempotency_key AND i.amount_coin=NEW.amount_coin) THEN
      RAISE EXCEPTION 'treasury mint lacks its permanent approved issuance' USING ERRCODE='check_violation';
    END IF;
  ELSE
    IF NOT EXISTS(SELECT 1 FROM market_maker_allocations i WHERE i.ledger_entry_id=NEW.id
      AND i.applied_txid=pg_current_xact_id()::text AND i.approval_id::text=NEW.ref_id
      AND i.approval_id::text=NEW.idempotency_key AND i.amount_coin=NEW.amount_coin AND i.market_id=NEW.market_id)
      AND NOT EXISTS(SELECT 1 FROM market_maker_controls c WHERE c.ledger_entry_id=NEW.id AND c.action='increase'
        AND c.applied_txid=pg_current_xact_id()::text AND c.approval_id::text=NEW.ref_id
        AND c.approval_id::text=NEW.idempotency_key AND c.additional_coin=NEW.amount_coin AND c.market_id=NEW.market_id) THEN
      RAISE EXCEPTION 'bot allocation lacks its permanent approved allocation' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_market_maker_binding AFTER INSERT ON ledger_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.type IN ('TREASURY_MINT','BOT_ALLOCATION'))
EXECUTE FUNCTION ledger_entries_market_maker_binding();--> statement-breakpoint
CREATE FUNCTION market_maker_allocation_open_link() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  -- At INSERT the market was scheduled; by COMMIT its opening and runtime must exist. Do not
  -- compare status_event_id with the earlier approval now: opening replaced that pointer.
  IF NOT EXISTS(SELECT 1 FROM markets m JOIN market_maker_runtime r ON r.market_id=m.id
    WHERE m.id=NEW.market_id AND m.opened_liquidity_version=NEW.liquidity_version
      AND m.open_at=NEW.created_at AND m.status NOT IN ('draft','review','scheduled')
      AND EXISTS(SELECT 1 FROM market_events ev WHERE ev.market_id=m.id AND ev.type='opened'
        AND ev.from_status='scheduled' AND ev.to_status='open' AND ev.created_at=NEW.created_at
        AND ev.id>NEW.approved_event_id)) THEN
    RAISE EXCEPTION 'initial allocation, runtime and scheduled opening must commit together' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER market_maker_allocation_open_link AFTER INSERT ON market_maker_allocations
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION market_maker_allocation_open_link();--> statement-breakpoint
-- A runtime row starts with its market and is never deleted. Only a control, a trial, an
-- expansion or an exhausted failure recorded in the same transaction changes whether the bot
-- may run.
CREATE FUNCTION market_maker_runtime_guard() RETURNS trigger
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
      -- Only a fresh exhausted failure may disable this bot. No raw resume path: a resume is a
      -- control, a trial or an expansion of an administrator (above).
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
        RAISE EXCEPTION 'runtime control needs a fresh exhausted failure or a recorded control' USING ERRCODE='check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_runtime_guard BEFORE INSERT OR UPDATE OR DELETE ON market_maker_runtime
FOR EACH ROW EXECUTE FUNCTION market_maker_runtime_guard();--> statement-breakpoint
-- All current books must reconcile before any Coin is transferred. Read-only, and shared by the
-- internal primitive and the raw completion guard, including a market without a 유동성 버전.
CREATE FUNCTION market_maker_recall_ready(of_market uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m markets%ROWTYPE; f ledger_accounts%ROWTYPE; treasury bigint;
BEGIN
  SELECT * INTO m FROM markets WHERE id=of_market;
  IF m.id IS NULL OR m.status NOT IN ('settled','cancelled') THEN RETURN false; END IF;
  IF m.status_event_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM market_events ev
    WHERE ev.id=m.status_event_id AND ev.market_id=m.id AND ev.type=CASE WHEN m.status='settled' THEN 'finalized' ELSE 'cancelled' END AND ev.to_status=m.status)
    THEN RETURN false; END IF;
  IF reconciliation_correction_obligation(m.id) IS DISTINCT FROM 0::bigint THEN RETURN false; END IF;
  IF EXISTS(SELECT 1 FROM orders WHERE market_id=m.id AND status IN ('open','partially_filled'))
    OR EXISTS(SELECT 1 FROM positions WHERE market_id=m.id AND (qty<>0 OR cost_basis_coin<>0 OR locked_qty<>0))
    THEN RETURN false; END IF;
  IF m.status='cancelled' AND (m.resolved_result IS NOT NULL OR EXISTS(SELECT 1 FROM fills
    WHERE market_id=m.id AND (is_human_account_type(incoming_account_type) OR is_human_account_type(resting_account_type))))
    THEN RETURN false; END IF;
  SELECT * INTO f FROM ledger_accounts WHERE kind='market_maker_funds' AND market_id=m.id;
  SELECT id INTO treasury FROM ledger_accounts WHERE kind='treasury';
  IF f.id IS NULL THEN
    IF EXISTS(SELECT 1 FROM market_maker_allocations WHERE market_id=m.id)
      OR EXISTS(SELECT 1 FROM positions WHERE market_id=m.id AND NOT is_human_account(user_id))
      OR EXISTS(SELECT 1 FROM orders WHERE market_id=m.id AND NOT is_human_account(user_id))
      THEN RETURN false; END IF;
  ELSIF treasury IS NULL OR NOT EXISTS(SELECT 1 FROM "user" u WHERE u.id=f.owner_id AND u.account_type='market_maker') THEN
    RETURN false;
  END IF;
  IF EXISTS(SELECT 1 FROM ledger_accounts a LEFT JOIN balances b ON b.account_id=a.id
    WHERE (a.market_id=m.id OR a.kind='treasury') AND
      (b.account_id IS NULL OR b.locked_coin<>0 OR b.available_coin<0 OR b.available_coin<>b.ledger_coin
       OR b.ledger_coin<>ledger_account_last_after(a.id)
       OR b.ledger_coin<>(SELECT coalesce(sum(CASE WHEN e.to_account_id=a.id THEN e.amount_coin ELSE -e.amount_coin END),0)
         FROM ledger_entries e WHERE e.to_account_id=a.id OR e.from_account_id=a.id)
       OR (a.kind='market_collateral' AND b.available_coin<>0))) THEN RETURN false; END IF;
  RETURN true;
END;
$$;--> statement-breakpoint
CREATE FUNCTION market_maker_recall_findings(of_market uuid) RETURNS SETOF text
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r market_maker_recalls%ROWTYPE; m markets%ROWTYPE; f bigint; treasury bigint; e ledger_entries%ROWTYPE; c bigint;
BEGIN
  SELECT * INTO r FROM market_maker_recalls WHERE market_id=of_market;
  SELECT id INTO f FROM ledger_accounts WHERE kind='market_maker_funds' AND market_id=of_market;
  SELECT count(*) INTO c FROM ledger_entries WHERE type='BOT_RECALL' AND (market_id=of_market OR from_account_id=f);
  IF r.market_id IS NULL THEN
    IF c<>0 THEN RETURN NEXT 'recall ledger has no permanent completion'; END IF;
    RETURN;
  END IF;
  SELECT * INTO m FROM markets WHERE id=of_market;
  IF m.id IS NULL OR m.status::text<>r.terminal_status OR m.status_event_id IS DISTINCT FROM r.status_event_id
    OR m.judgement_version IS DISTINCT FROM r.judgement_version THEN RETURN NEXT 'recall terminal evidence changed'; END IF;
  IF f IS DISTINCT FROM r.funds_account_id THEN RETURN NEXT 'recall funds identity changed'; END IF;
  IF f IS NOT NULL AND NOT EXISTS(SELECT 1 FROM balances b WHERE b.account_id=f
    AND b.available_coin=0 AND b.locked_coin=0 AND b.ledger_coin=0
    AND ledger_account_last_after(f)=0
    AND (SELECT coalesce(sum(CASE WHEN le.to_account_id=f THEN le.amount_coin ELSE -le.amount_coin END),0)
      FROM ledger_entries le WHERE le.to_account_id=f OR le.from_account_id=f)=0)
    THEN RETURN NEXT 'completed recall has remaining or inconsistent funds'; END IF;
  IF r.amount_coin=0 THEN
    IF r.ledger_entry_id IS NOT NULL OR c<>0 THEN RETURN NEXT 'zero recall has a ledger transfer'; END IF;
  ELSE
    SELECT * INTO e FROM ledger_entries WHERE id=r.ledger_entry_id;
    SELECT id INTO treasury FROM ledger_accounts WHERE kind='treasury';
    IF c<>1 OR e.id IS NULL OR e.type<>'BOT_RECALL' OR e.market_id IS DISTINCT FROM r.market_id
      OR e.from_account_id IS DISTINCT FROM f OR e.to_account_id IS DISTINCT FROM treasury
      OR e.amount_coin<>r.amount_coin OR e.from_balance_after_coin<>0
      OR e.ref_type<>'market' OR e.ref_id<>r.market_id::text OR e.idempotency_key<>r.market_id::text
      OR e.created_at<>r.completed_at THEN RETURN NEXT 'recall ledger does not match its completion'; END IF;
  END IF;
END;
$$;--> statement-breakpoint
-- Takes the market lock before `ledger_entries_check`, later by name, locks any balance.
CREATE FUNCTION ledger_entries_recall_lock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.market_id IS NULL THEN RAISE EXCEPTION 'recall needs its market' USING ERRCODE='check_violation'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER ledger_entries_00_recall_lock BEFORE INSERT ON ledger_entries
FOR EACH ROW WHEN(NEW.type='BOT_RECALL') EXECUTE FUNCTION ledger_entries_recall_lock();--> statement-breakpoint
CREATE FUNCTION market_maker_recalls_check_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m markets%ROWTYPE; f bigint; e ledger_entries%ROWTYPE; ledger_xid xid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  SELECT * INTO m FROM markets WHERE id=NEW.market_id FOR UPDATE;
  PERFORM b.account_id FROM balances b JOIN ledger_accounts a ON a.id=b.account_id
    WHERE a.market_id=NEW.market_id OR a.kind='treasury' ORDER BY b.account_id FOR UPDATE OF b;
  SELECT id INTO f FROM ledger_accounts WHERE kind='market_maker_funds' AND market_id=NEW.market_id;
  IF NEW.applied_txid IS DISTINCT FROM pg_current_xact_id()::text
    OR m.status::text IS DISTINCT FROM NEW.terminal_status
    OR m.status_event_id IS DISTINCT FROM NEW.status_event_id
    OR m.judgement_version IS DISTINCT FROM NEW.judgement_version
    OR f IS DISTINCT FROM NEW.funds_account_id
    OR NOT market_maker_recall_ready(NEW.market_id)
    OR EXISTS(SELECT 1 FROM reconciliation_holds WHERE market_id=NEW.market_id AND recovered_at IS NULL)
    OR EXISTS(SELECT 1 FROM market_pauses p WHERE p.market_id=NEW.market_id AND p.reason='ledger_failure'
      AND (p.ended_at IS NULL OR p.end_kind='closed_at_close')
      AND NOT EXISTS(SELECT 1 FROM reconciliation_recoveries r WHERE r.pause_id=p.id))
    OR (f IS NOT NULL AND NOT EXISTS(SELECT 1 FROM balances WHERE account_id=f AND available_coin=0 AND locked_coin=0 AND ledger_coin=0)) THEN
    RAISE EXCEPTION 'recall completion needs reconciled terminal books and zero remaining funds' USING ERRCODE='check_violation';
  END IF;
  IF NEW.amount_coin>0 THEN
    SELECT * INTO e FROM ledger_entries WHERE id=NEW.ledger_entry_id;
    SELECT xmin INTO ledger_xid FROM ledger_entries WHERE id=NEW.ledger_entry_id;
    IF e.id IS NULL OR e.type<>'BOT_RECALL' OR e.amount_coin<>NEW.amount_coin OR e.market_id IS DISTINCT FROM NEW.market_id
      OR e.from_account_id IS DISTINCT FROM f
      OR e.to_account_id IS DISTINCT FROM (SELECT id FROM ledger_accounts WHERE kind='treasury')
      OR e.from_balance_after_coin<>0 OR e.ref_type<>'market' OR e.ref_id<>NEW.market_id::text
      OR e.idempotency_key<>NEW.market_id::text OR e.created_at<>NEW.completed_at
      OR NOT EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='transactionid'
        AND transactionid=ledger_xid AND mode='ExclusiveLock' AND granted) THEN
      RAISE EXCEPTION 'recall needs its exact full transfer in this transaction' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_recalls_check_insert BEFORE INSERT ON market_maker_recalls
FOR EACH ROW EXECUTE FUNCTION market_maker_recalls_check_insert();--> statement-breakpoint
CREATE FUNCTION market_maker_recalls_check_commit() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM market_maker_recall_findings(NEW.market_id))
    OR NOT market_maker_recall_ready(NEW.market_id)
    OR EXISTS(SELECT 1 FROM reconciliation_holds WHERE market_id=NEW.market_id AND recovered_at IS NULL)
    OR EXISTS(SELECT 1 FROM market_pauses p WHERE p.market_id=NEW.market_id AND p.reason='ledger_failure'
      AND (p.ended_at IS NULL OR p.end_kind='closed_at_close')
      AND NOT EXISTS(SELECT 1 FROM reconciliation_recoveries r WHERE r.pause_id=p.id)) THEN
    RAISE EXCEPTION 'recall completion and its full transfer must commit together' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER market_maker_recalls_check_commit AFTER INSERT ON market_maker_recalls
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION market_maker_recalls_check_commit();--> statement-breakpoint
CREATE FUNCTION ledger_entries_recall_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM market_maker_recalls r WHERE r.ledger_entry_id=NEW.id
    AND r.market_id=NEW.market_id AND r.amount_coin=NEW.amount_coin
    AND r.applied_txid=pg_current_xact_id()::text)
    OR EXISTS(SELECT 1 FROM market_maker_recall_findings(NEW.market_id)) THEN
    RAISE EXCEPTION 'recall ledger lacks its exact permanent completion' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_recall_binding AFTER INSERT ON ledger_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.type='BOT_RECALL')
EXECUTE FUNCTION ledger_entries_recall_binding();--> statement-breakpoint
-- A private pending marker is transactional: one per market until the next deferred flush. It
-- is inserted after each actual write (before the observer by trigger name), so even SET
-- CONSTRAINTS IMMEDIATE sees later writes. A rollback, to a savepoint too, also restores the
-- marker.
CREATE FUNCTION market_maker_supply_mark_pending() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE mid uuid;
BEGIN
  IF TG_TABLE_NAME='orders' THEN mid := NEW.market_id; ELSE mid := NEW.id; END IF;
  INSERT INTO market_maker_supply_pending(market_id) VALUES (mid) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER markets_mark_market_maker_supply_pending
AFTER INSERT OR UPDATE ON markets
FOR EACH ROW EXECUTE FUNCTION market_maker_supply_mark_pending();--> statement-breakpoint
CREATE TRIGGER orders_mark_market_maker_supply_pending AFTER INSERT OR UPDATE OF status,filled_qty ON orders
FOR EACH ROW EXECUTE FUNCTION market_maker_supply_mark_pending();--> statement-breakpoint
CREATE FUNCTION market_maker_supply_keep_committed_interval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  -- Only an interval created by this still-open transaction can be folded after an
  -- explicit SET CONSTRAINTS flush. A committed observation is always immutable.
  IF OLD.applied_txid <> pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'committed market-maker supply intervals are immutable' USING ERRCODE='23514';
  END IF;
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)-'ended_at') IS DISTINCT FROM (to_jsonb(OLD)-'ended_at') THEN
    RAISE EXCEPTION 'only the uncommitted supply interval end may change' USING ERRCODE='23514';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_supply_intervals_keep_record
BEFORE UPDATE OR DELETE ON market_maker_supply_intervals
FOR EACH ROW EXECUTE FUNCTION market_maker_supply_keep_committed_interval();--> statement-breakpoint
CREATE FUNCTION market_maker_supply_observe() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  mid uuid;
  previous market_maker_supply_states%ROWTYPE;
  baseline market_maker_supply_intervals%ROWTYPE;
  observed_xid text := pg_current_xact_id()::text;
  observed_at timestamptz(3);
  open_now boolean;
  closes_at timestamptz(3);
  by_buy boolean;
  bn_buy boolean;
  y_ask boolean;
  n_ask boolean;
BEGIN
  IF TG_TABLE_NAME='orders' THEN mid := NEW.market_id; ELSE mid := NEW.id; END IF;
  DELETE FROM market_maker_supply_pending WHERE market_id=mid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO previous FROM market_maker_supply_states WHERE market_id=mid FOR UPDATE;
  -- Domain writers acquire the market lock before orders/assets. Do not return just
  -- because this transaction was observed: SET CONSTRAINTS may flush before its last write.
  SELECT status='open', close_at INTO open_now, closes_at FROM markets WHERE id=mid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  observed_at := greatest(clock_timestamp(), previous.last_observed_at);
  SELECT
    coalesce(bool_or(NOT is_human_account_type(u.account_type) AND o.side='buy' AND o.outcome='YES'),false),
    coalesce(bool_or(NOT is_human_account_type(u.account_type) AND o.side='buy' AND o.outcome='NO'),false),
    coalesce(bool_or((o.side='sell' AND o.outcome='YES') OR (o.side='buy' AND o.outcome='NO')),false),
    coalesce(bool_or((o.side='sell' AND o.outcome='NO') OR (o.side='buy' AND o.outcome='YES')),false)
    INTO by_buy,bn_buy,y_ask,n_ask
    FROM orders o JOIN "user" u ON u.id=o.user_id
    WHERE o.market_id=mid AND o.status IN ('open','partially_filled')
      AND o.time_in_force='gtc' AND o.qty>o.filled_qty;
  IF previous.market_id IS NULL THEN
    INSERT INTO market_maker_supply_states
      (market_id,first_observed_at,first_observed_txid,started_at,last_observed_at,last_observed_txid,
       is_open,close_at,bot_yes_buy,bot_no_buy,yes_ask,no_ask)
    VALUES (mid,observed_at,observed_xid,observed_at,observed_at,observed_xid,
            open_now,closes_at,by_buy,bn_buy,y_ask,n_ask);
    RETURN NULL;
  END IF;
  IF ROW(previous.is_open,previous.close_at,previous.bot_yes_buy,previous.bot_no_buy,previous.yes_ask,previous.no_ask)
     IS NOT DISTINCT FROM ROW(open_now,closes_at,by_buy,bn_buy,y_ask,n_ask) THEN
    -- The ordinary deferred queue can contain many events for this same final book.
    -- Keep one observation; a later event still compares its actual final state.
    IF previous.last_observed_txid=observed_xid THEN RETURN NULL; END IF;
  ELSIF previous.first_observed_txid=observed_xid THEN
    -- No state from this market has committed yet: keep only the final first observation.
    previous.first_observed_at := observed_at;
    previous.started_at := observed_at;
  ELSE
    SELECT * INTO baseline FROM market_maker_supply_intervals
      WHERE market_id=mid AND applied_txid=observed_xid;
    IF baseline.id IS NULL THEN
      INSERT INTO market_maker_supply_intervals
        (market_id,started_at,ended_at,applied_txid,is_open,close_at,bot_yes_buy,bot_no_buy,yes_ask,no_ask)
      VALUES (mid,previous.started_at,observed_at,observed_xid,previous.is_open,previous.close_at,
              previous.bot_yes_buy,previous.bot_no_buy,previous.yes_ask,previous.no_ask);
      previous.started_at := observed_at;
    ELSIF ROW(baseline.is_open,baseline.close_at,baseline.bot_yes_buy,baseline.bot_no_buy,baseline.yes_ask,baseline.no_ask)
       IS NOT DISTINCT FROM ROW(open_now,closes_at,by_buy,bn_buy,y_ask,n_ask) THEN
      -- Returning to the committed state means no supply transition occurred in this TX.
      DELETE FROM market_maker_supply_intervals WHERE id=baseline.id;
      previous.started_at := baseline.started_at;
    ELSE
      -- Fold only this TX's intermediate transition into its final observed state.
      UPDATE market_maker_supply_intervals SET ended_at=observed_at WHERE id=baseline.id;
      previous.started_at := observed_at;
    END IF;
  END IF;
  UPDATE market_maker_supply_states SET first_observed_at=previous.first_observed_at,
    started_at=previous.started_at,last_observed_at=observed_at,last_observed_txid=observed_xid,
    is_open=open_now,close_at=closes_at,bot_yes_buy=by_buy,bot_no_buy=bn_buy,yes_ask=y_ask,no_ask=n_ask
    WHERE market_id=mid;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER markets_observe_market_maker_supply
AFTER INSERT OR UPDATE ON markets DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION market_maker_supply_observe();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_observe_market_maker_supply AFTER INSERT OR UPDATE OF status,filled_qty ON orders
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION market_maker_supply_observe();--> statement-breakpoint
-- The demand a budget increase records with its reasons.
CREATE FUNCTION market_maker_demand_snapshot(market uuid, period_from timestamptz,
  period_to timestamptz, captured timestamptz, cursor_id bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
WITH cutoff AS (SELECT coalesce(cursor_id,(SELECT coalesce(max(id),0) FROM fills WHERE market_id=market)) AS id),
selected AS (SELECT f.* FROM fills f,cutoff c WHERE f.market_id=market AND f.id<=c.id
  AND f.created_at>=period_from AND f.created_at<period_to),
legs AS (
  SELECT incoming_owner_id AS owner,side::text AS side,qty,amount_coin AS coin
  FROM selected WHERE is_human_account_type(incoming_account_type)
  UNION ALL
  SELECT resting_owner_id,CASE WHEN kind='pair_mint' THEN 'buy' WHEN side='buy' THEN 'sell' ELSE 'buy' END,
    qty,CASE WHEN kind='pair_mint' THEN (100-price_coin)::bigint*qty ELSE amount_coin END
  FROM selected WHERE is_human_account_type(resting_account_type)
)
SELECT jsonb_build_object(
  'from',to_char(period_from AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'to',to_char(period_to AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'capturedAt',to_char(captured AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'lastFillId',(SELECT id::text FROM cutoff), 'fillCount',count(*)::text,
  'humanInvolvedFillCount',count(*) FILTER(WHERE is_human_account_type(incoming_account_type) OR is_human_account_type(resting_account_type))::text,
  'humanHumanFillCount',count(*) FILTER(WHERE is_human_account_type(incoming_account_type) AND is_human_account_type(resting_account_type))::text,
  'humanMakerFillCount',count(*) FILTER(WHERE is_human_account_type(incoming_account_type)<>is_human_account_type(resting_account_type))::text,
  'distinctHumanAccounts',(SELECT count(DISTINCT owner)::text FROM legs),
  'humanBuyQty',(SELECT coalesce(sum(qty) FILTER(WHERE side='buy'),0)::text FROM legs),
  'humanBuyCoin',(SELECT coalesce(sum(coin) FILTER(WHERE side='buy'),0)::text FROM legs),
  'humanSellQty',(SELECT coalesce(sum(qty) FILTER(WHERE side='sell'),0)::text FROM legs),
  'humanSellCoin',(SELECT coalesce(sum(coin) FILTER(WHERE side='sell'),0)::text FROM legs),
  'firstFillAt',to_char(min(created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  'lastFillAt',to_char(max(created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) FROM selected
$$;--> statement-breakpoint
-- Approved capital still occupying a slot: each market's initial allocation and its increases,
-- until its recall completes.
CREATE FUNCTION market_maker_funding(OUT funded bigint, OUT allocated numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT count(*),coalesce(sum(a.amount_coin+coalesce((SELECT sum(c.additional_coin)
      FROM market_maker_controls c WHERE c.market_id=a.market_id),0)),0)
    FROM market_maker_allocations a
    WHERE NOT EXISTS (SELECT 1 FROM market_maker_recalls r WHERE r.market_id=a.market_id)
$$;--> statement-breakpoint
CREATE FUNCTION market_maker_control_assets_valid(market uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE f ledger_accounts%ROWTYPE; c ledger_accounts%ROWTYPE; b jsonb; obligation bigint;
BEGIN
  SELECT * INTO f FROM ledger_accounts WHERE market_id=market AND kind='market_maker_funds';
  IF f.id IS NULL OR is_human_account(f.owner_id) OR NOT EXISTS(SELECT 1 FROM "user" WHERE id=f.owner_id AND account_type='market_maker') THEN RETURN false; END IF;
  b:=reconciliation_correction_book(f.id);
  IF b->>'available' IS NULL OR (b->>'available')::bigint+(b->>'locked')::bigint<>(b->>'ledger')::bigint
    OR b->>'ledger' IS DISTINCT FROM b->>'sum' OR b->>'ledger' IS DISTINCT FROM b->>'last'
    OR b->>'locked' IS DISTINCT FROM b->>'expectedLocked' THEN RETURN false; END IF;
  obligation:=reconciliation_correction_obligation(market);
  IF obligation IS NULL THEN RETURN false; END IF;
  SELECT * INTO c FROM ledger_accounts WHERE market_id=market AND kind='market_collateral';
  IF c.id IS NULL THEN RETURN obligation=0; END IF;
  b:=reconciliation_correction_book(c.id);
  RETURN b->>'available' IS NOT NULL AND (b->>'available')::bigint=obligation AND b->>'locked'='0'
    AND b->>'available'=b->>'ledger' AND b->>'ledger'=b->>'sum' AND b->>'ledger'=b->>'last';
END;
$$;--> statement-breakpoint
CREATE FUNCTION market_maker_control_held(market uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT EXISTS(SELECT 1 FROM reconciliation_holds h WHERE h.market_id=market AND h.recovered_at IS NULL)
    OR EXISTS(SELECT 1 FROM market_pauses p WHERE p.market_id=market AND p.reason='ledger_failure'
      AND (p.ended_at IS NULL OR p.end_kind='closed_at_close')
      AND NOT EXISTS(SELECT 1 FROM reconciliation_recoveries r WHERE r.pause_id=p.id))
$$;--> statement-breakpoint
-- Whether a row was written by the current transaction. A visible row cannot belong to another
-- uncommitted transaction. RELEASE SAVEPOINT removes a subtransaction's pg_locks entry, so its
-- full XID status is used instead of that lock. Subtransactions are allocated after the
-- top-level XID, including a possible 32-bit wrap.
CREATE FUNCTION market_maker_control_current_write(row_xid xid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE top_xid numeric:=pg_current_xact_id()::text::numeric; full_xid numeric;
BEGIN
  full_xid:=top_xid+mod(row_xid::text::numeric-mod(top_xid,4294967296)+4294967296,4294967296);
  RETURN pg_xact_status(full_xid::text::xid8)='in progress';
EXCEPTION WHEN invalid_parameter_value OR numeric_value_out_of_range THEN RETURN false;
END;
$$;--> statement-breakpoint
-- A control is its approval's, applied in the transaction that decides it: one admin asks for
-- and approves a stop, a resume, a settings change or a budget increase with one reason. An
-- increase also needs its demand evidence and its exact transfer from the treasury.
CREATE FUNCTION market_maker_controls_check_insert() RETURNS trigger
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
  IF a.id IS NULL OR a.kind<>'market_maker_operation' OR a.target_type IS DISTINCT FROM 'market'
    OR a.target_id IS DISTINCT FROM m.id::text OR a.status<>'approved' OR a.decided_at IS NULL
    OR a.requested_by IS DISTINCT FROM NEW.requested_by OR a.decided_by IS DISTINCT FROM NEW.approved_by
    OR a.request_reason !~ '[^[:space:]]' OR a.decision_reason IS DISTINCT FROM a.request_reason
    OR NEW.applied_txid IS DISTINCT FROM pg_current_xact_id()::text
    OR NOT market_maker_control_current_write(a_xid)
    OR NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=NEW.approved_by AND role='admin' AND closed_at IS NULL)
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
      'maxLossCoin',v.max_loss_coin::text,'b',v.b,'quantity',v.quantity,'safetyTicks',v.safety_ticks)
    OR NEW.after_desired_enabled IS DISTINCT FROM (CASE NEW.action WHEN 'stop' THEN false WHEN 'resume' THEN true ELSE r.desired_enabled END)
    OR (NEW.action='stop' AND NOT r.desired_enabled) OR (NEW.action='resume' AND r.desired_enabled)
    OR NEW.performed_at<a.decided_at THEN
    RAISE EXCEPTION 'control requires current authorized approval, exact generation and healthy market' USING ERRCODE='check_violation';
  END IF;
  IF NEW.action IN ('resume','increase') AND NOT market_maker_settings_ready() THEN
    RAISE EXCEPTION 'a resume or an increase requires every bot setting' USING ERRCODE='check_violation';
  END IF;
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
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_controls_check_insert BEFORE INSERT ON market_maker_controls FOR EACH ROW EXECUTE FUNCTION market_maker_controls_check_insert();--> statement-breakpoint
CREATE FUNCTION market_maker_controls_check_link() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE r market_maker_runtime%ROWTYPE; m markets%ROWTYPE; v market_liquidity_versions%ROWTYPE;
  oldv market_liquidity_versions%ROWTYPE; a approval_requests%ROWTYPE; c jsonb;
  sensitivity_changed boolean; volume_changed boolean;
BEGIN
  SELECT * INTO r FROM market_maker_runtime WHERE market_id=NEW.market_id;
  SELECT * INTO m FROM markets WHERE id=NEW.market_id;
  SELECT * INTO v FROM market_liquidity_versions WHERE market_id=m.id AND version=NEW.after_version;
  SELECT * INTO oldv FROM market_liquidity_versions WHERE market_id=m.id AND version=NEW.before_version;
  SELECT * INTO a FROM approval_requests WHERE id=NEW.approval_id;
  c:=a.payload->'change';
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=NEW.approved_by AND role='admin' AND closed_at IS NULL)
    OR (m.status<>'open' AND NOT (NEW.action IN ('stop','settings') AND m.status='paused'))
    OR r.control_generation IS DISTINCT FROM NEW.after_control_generation OR r.generation<NEW.after_generation
    OR r.desired_enabled IS DISTINCT FROM NEW.after_desired_enabled OR m.current_liquidity_version IS DISTINCT FROM NEW.after_version
    OR m.opened_liquidity_version IS NULL OR market_maker_control_held(m.id)
    OR NOT market_maker_control_assets_valid(m.id) OR v.version IS NULL
    OR (NEW.action IN ('settings','increase') AND
      (v.created_by<>NEW.approved_by OR v.created_at<>NEW.performed_at OR v.reason<>a.decision_reason
        OR EXISTS (SELECT 1 FROM orders o JOIN ledger_accounts f ON f.market_id=m.id
          AND f.kind='market_maker_funds' AND f.owner_id=o.user_id
          WHERE o.market_id=m.id AND o.status IN ('open','partially_filled'))
        OR EXISTS (SELECT 1 FROM positions pos JOIN ledger_accounts f ON f.market_id=m.id
          AND f.kind='market_maker_funds' AND f.owner_id=pos.user_id
          WHERE pos.market_id=m.id AND pos.locked_qty<>0))) THEN
    RAISE EXCEPTION 'control approval, runtime, configuration and assets must commit together' USING ERRCODE='check_violation';
  END IF;
  -- Compare to the immutable version itself, including unchanged values.
  IF NEW.action IN ('settings','increase') THEN
    volume_changed := (v.max_loss_coin,v.quantity,v.safety_ticks,
                       v.supply_increase_cap,v.supply_decrease_cap,v.trial_cap)
      IS DISTINCT FROM (oldv.max_loss_coin,oldv.quantity,oldv.safety_ticks,
                        oldv.supply_increase_cap,oldv.supply_decrease_cap,oldv.trial_cap);
    sensitivity_changed := v.b IS DISTINCT FROM oldv.b;
    IF NEW.action='increase' THEN
      IF sensitivity_changed OR volume_changed OR v.budget_coin<>oldv.budget_coin+NEW.additional_coin THEN
        RAISE EXCEPTION 'a treasury increase changes only the budget' USING ERRCODE='check_violation';
      END IF;
    ELSE
      IF c IS DISTINCT FROM jsonb_build_object('action','settings','settings',jsonb_build_object(
          'b',v.b,'maxLossCoin',v.max_loss_coin::text,'quantity',v.quantity,'safetyTicks',v.safety_ticks,
          'supplyIncreaseCap',v.supply_increase_cap,'supplyDecreaseCap',v.supply_decrease_cap,
          'trialCap',v.trial_cap))
        OR v.budget_coin<>oldv.budget_coin OR sensitivity_changed=volume_changed
        OR (sensitivity_changed AND m.status<>'paused') THEN
        RAISE EXCEPTION 'settings require exactly one authorized group and paused sensitivity changes'
          USING ERRCODE='check_violation';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER market_maker_controls_check_link AFTER INSERT ON market_maker_controls DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION market_maker_controls_check_link();--> statement-breakpoint
CREATE FUNCTION approval_market_maker_control_link() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM market_maker_controls WHERE approval_id=NEW.id AND applied_txid=pg_current_xact_id()::text) THEN
    RAISE EXCEPTION 'approved control must execute atomically' USING ERRCODE='check_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER approval_market_maker_operation_link AFTER UPDATE ON approval_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.kind='market_maker_operation' AND NEW.status='approved')
  EXECUTE FUNCTION approval_market_maker_control_link();--> statement-breakpoint
-- The decision UPDATE has its own xmin. The execution is also required in the original INSERT's
-- transaction, so an operation can never wait pending.
CREATE CONSTRAINT TRIGGER approval_market_maker_operation_insert_link AFTER INSERT ON approval_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN(NEW.kind='market_maker_operation')
  EXECUTE FUNCTION approval_market_maker_control_link();--> statement-breakpoint
-- A deadline belongs only to a newly resting bot GTC order, for the decided duration
-- (`expires_at`). It survives partial fills, a cancel, the expiry and
-- later setting changes. Only a renewal moves it, and only together with its own anchor
-- `renewed_at` (#425).
CREATE FUNCTION orders_check_expiry() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  anchor timestamptz;
  lifetime numeric;
  cadence numeric;
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.renewed_at IS NOT NULL OR (NEW.expires_at IS NOT NULL AND (
        NEW.status NOT IN ('open','partially_filled')
        OR NOT EXISTS (SELECT 1 FROM "user" WHERE id=NEW.user_id AND account_type='market_maker'))) THEN
      RAISE EXCEPTION 'only a resting market maker order takes a deadline'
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
    WHERE r.key='realtime.bot_order_renew_seconds' AND r.status<>'undecided'
      AND t.key='realtime.bot_order_ttl_seconds' AND t.status<>'undecided' AND t.value=to_jsonb(lifetime)
      AND i.key='order.accepting' AND i.value='true'::jsonb FOR SHARE;
  IF cadence IS NULL OR cadence<>trunc(cadence) OR cadence<1 OR cadence>=lifetime
    OR lifetime<>trunc(lifetime) OR lifetime>2147483647
    OR NEW.renewed_at<anchor+cadence*interval '1 second'
    OR NEW.expires_at-NEW.renewed_at<>OLD.expires_at-anchor
    OR NEW.renewed_at>clock_timestamp()::timestamptz(3) THEN
    RAISE EXCEPTION 'renewal requires decided timing, an unchanged duration and a due order'
      USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_check_expiry BEFORE INSERT OR UPDATE OF expires_at,renewed_at ON orders
FOR EACH ROW EXECUTE FUNCTION orders_check_expiry();--> statement-breakpoint
CREATE FUNCTION market_maker_reservations_invalidate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'balances' THEN
    DELETE FROM market_maker_reservations r USING ledger_accounts f
      WHERE f.id = NEW.account_id AND f.kind = 'market_maker_funds'
        AND r.market_id = f.market_id;
  ELSIF TG_TABLE_NAME = 'ledger_entries' THEN
    -- A treasury correction for another account does not move bot capital.
    DELETE FROM market_maker_reservations r USING ledger_accounts f
      WHERE r.market_id = NEW.market_id AND f.market_id = r.market_id
        AND f.kind = 'market_maker_funds' AND f.id IN (NEW.from_account_id, NEW.to_account_id);
  ELSIF TG_TABLE_NAME = 'market_maker_recalls' THEN
    -- A terminal zero recall has no balance movement or ledger entry.
    DELETE FROM market_maker_reservations WHERE market_id = NEW.market_id;
  ELSE
    -- The fund owner is the only order or position holder affecting this
    -- market's reservation. Orders have immutable keys. A position may move
    -- or disappear, in which case its previous owner matters as well.
    IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND
        (NEW.market_id, NEW.user_id) IS DISTINCT FROM (OLD.market_id, OLD.user_id)) THEN
      DELETE FROM market_maker_reservations r USING ledger_accounts f
        WHERE r.market_id = OLD.market_id AND f.market_id = r.market_id
          AND f.kind = 'market_maker_funds' AND f.owner_id = OLD.user_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      DELETE FROM market_maker_reservations r USING ledger_accounts f
        WHERE r.market_id = NEW.market_id AND f.market_id = r.market_id
          AND f.kind = 'market_maker_funds' AND f.owner_id = NEW.user_id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
-- A fully filled or rejected order never rests. A fill changes the assets.
CREATE TRIGGER orders_reservation_insert AFTER INSERT ON orders
  FOR EACH ROW WHEN (NEW.status IN ('open', 'partially_filled'))
  EXECUTE FUNCTION market_maker_reservations_invalidate();--> statement-breakpoint
CREATE TRIGGER orders_reservation_update AFTER UPDATE OF status, filled_qty ON orders
  FOR EACH ROW WHEN (OLD.status <> NEW.status OR OLD.filled_qty <> NEW.filled_qty)
  EXECUTE FUNCTION market_maker_reservations_invalidate();--> statement-breakpoint
CREATE TRIGGER positions_reservation_change
  AFTER INSERT OR UPDATE OF user_id, market_id, outcome, qty, locked_qty, settled OR DELETE ON positions
  FOR EACH ROW EXECUTE FUNCTION market_maker_reservations_invalidate();--> statement-breakpoint
-- Only a person's balance has a user_id. Those are skipped before entering PL/pgSQL.
CREATE TRIGGER balances_reservation_change
  AFTER UPDATE OF available_coin, locked_coin, ledger_coin ON balances
  FOR EACH ROW WHEN (NEW.user_id IS NULL AND
    (OLD.available_coin, OLD.locked_coin, OLD.ledger_coin)
      IS DISTINCT FROM (NEW.available_coin, NEW.locked_coin, NEW.ledger_coin))
  EXECUTE FUNCTION market_maker_reservations_invalidate();--> statement-breakpoint
-- Both initial allocations and increases record BOT_ALLOCATION.
CREATE TRIGGER ledger_entries_reservation_capital AFTER INSERT ON ledger_entries
  FOR EACH ROW WHEN (NEW.type IN ('BOT_ALLOCATION', 'BOT_RECALL', 'RECONCILIATION_CORRECTION'))
  EXECUTE FUNCTION market_maker_reservations_invalidate();--> statement-breakpoint
CREATE TRIGGER market_maker_recalls_reservation_end AFTER INSERT ON market_maker_recalls
  FOR EACH ROW EXECUTE FUNCTION market_maker_reservations_invalidate();--> statement-breakpoint
-- The decision and its evidence must be new in this transaction. A reference to an unrelated
-- action, or to a previous increase, cannot lift a stop.
CREATE FUNCTION market_maker_loss_budget_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE prior market_maker_loss_budget_events%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('release_setting:market_maker.loss_budget_coin'));
  PERFORM pg_advisory_xact_lock(hashtext('buddha:market-maker-reservations'));
  SELECT * INTO prior FROM market_maker_loss_budget_events
    WHERE id <> NEW.id ORDER BY id DESC LIMIT 1;
  IF NEW.id < 1 OR NEW.id > coalesce(pg_sequence_last_value(
      'public.market_maker_loss_budget_events_id_seq'::regclass), 0)
    OR prior.id >= NEW.id OR coalesce(prior.stopped, false) = NEW.stopped THEN
    RAISE EXCEPTION 'invalid loss budget transition' USING ERRCODE = '23514';
  END IF;
  IF NEW.stopped THEN
    IF NOT EXISTS (SELECT 1 FROM release_settings s
      WHERE s.key = 'market_maker.loss_budget_coin' AND s.status <> 'undecided'
        AND s.value = to_jsonb(NEW.budget_coin)) THEN
      RAISE EXCEPTION 'loss budget stop needs the effective budget' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM admin_alerts a
      WHERE a.id = NEW.alert_id AND a.type = 'market_maker_loss_budget'
        AND a.urgency = 'urgent' AND market_maker_control_current_write(a.xmin)
        AND a.params @> jsonb_build_object('budgetCoin', NEW.budget_coin::text,
          'realizedCoin', NEW.realized_coin::text, 'reservedCoin', NEW.reserved_coin::text)
    ) THEN
      RAISE EXCEPTION 'loss budget stop needs its alert' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.budget_coin <= prior.budget_coin OR NOT EXISTS (
    SELECT 1 FROM admin_actions a JOIN release_settings s ON s.key = a.target_id
    WHERE a.id = NEW.change_id AND a.type = 'release_setting_change'
      AND a.target_type = 'release_setting' AND s.key = 'market_maker.loss_budget_coin'
      AND market_maker_control_current_write(a.xmin) AND market_maker_control_current_write(s.xmin)
      AND s.updated_by = a.admin_id AND a.created_at = s.updated_at
      AND s.value = to_jsonb(NEW.budget_coin) AND a.payload ->> 'key' = s.key
      AND a.payload -> 'after' = jsonb_build_object('status', s.status::text, 'value', s.value)
      AND jsonb_typeof(a.payload #> '{before,value}') = 'number'
      AND (a.payload #>> '{before,value}')::numeric < NEW.budget_coin
  ) THEN
    RAISE EXCEPTION 'loss budget release needs a new audited increase' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_loss_budget_event_guard
  AFTER INSERT ON market_maker_loss_budget_events
  FOR EACH ROW EXECUTE FUNCTION market_maker_loss_budget_event_guard();--> statement-breakpoint
-- Only a new stop takes the exclusive side of this commit barrier, before it re-reads the
-- aggregate. A cancellation or a payout never joins the growth queue: it shares the barrier at
-- COMMIT, after its local writes and any growth decision, so independent reductions always
-- proceed together. A buyer releases Coin, a seller positions, and the Coin settlement step can
-- replace a reservation with a smaller realized loss even at zero payout.
CREATE FUNCTION market_maker_loss_release_commit() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'balances' THEN
    IF NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE id = NEW.account_id
                   AND kind = 'market_maker_funds') THEN RETURN NULL; END IF;
  ELSIF TG_TABLE_NAME = 'positions' THEN
    IF NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE market_id = OLD.market_id
                   AND kind = 'market_maker_funds' AND owner_id = OLD.user_id)
      THEN RETURN NULL; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:market-maker-loss-stop'));
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER loss_budget_funds_commit AFTER UPDATE ON balances
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.user_id IS NULL AND
    (OLD.available_coin, OLD.locked_coin, OLD.ledger_coin) IS DISTINCT FROM
    (NEW.available_coin, NEW.locked_coin, NEW.ledger_coin))
  EXECUTE FUNCTION market_maker_loss_release_commit();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER loss_budget_positions_commit AFTER UPDATE OR DELETE ON positions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION market_maker_loss_release_commit();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER loss_budget_settlement_commit AFTER INSERT OR UPDATE ON market_settlement_steps
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.step = 'coin' AND NEW.status = 'done')
  EXECUTE FUNCTION market_maker_loss_release_commit();--> statement-breakpoint
-- The observed control and liquidity version are checked only at entry. Later controls, the
-- close and the recall leave this evidence intact. A direct INSERT serializes on the market's
-- lock as application writes do.
CREATE FUNCTION market_maker_protection_events_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE prior market_maker_protection_events%ROWTYPE; r market_maker_runtime%ROWTYPE;
        v market_liquidity_versions%ROWTYPE; k text; started integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  IF NEW.state='protected' AND NEW.signal->>'kind' IS DISTINCT FROM (CASE NEW.reason
      WHEN 'directional_flow' THEN 'flow' WHEN 'cumulative_risk' THEN 'loss' ELSE 'trial' END) THEN
    RAISE EXCEPTION 'protection records the signal of its own reason' USING ERRCODE='check_violation';
  END IF;
  IF NEW.state='trial' THEN
    PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
    IF NOT market_maker_settings_ready() THEN
      RAISE EXCEPTION 'trial requires every bot setting' USING ERRCODE='check_violation';
    END IF;
  END IF;
  SELECT * INTO prior FROM market_maker_protection_events
    WHERE market_id=NEW.market_id ORDER BY id DESC LIMIT 1;
  SELECT * INTO r FROM market_maker_runtime WHERE market_id=NEW.market_id;
  SELECT ver.* INTO v FROM markets m JOIN market_liquidity_versions ver
    ON ver.market_id=m.id AND ver.version=m.current_liquidity_version
    WHERE m.id=NEW.market_id AND m.status='open' AND m.close_at>clock_timestamp()
      AND ver.version=NEW.liquidity_version FOR UPDATE OF m;
  IF NOT FOUND OR r.market_id IS NULL OR market_maker_control_held(NEW.market_id)
     OR NEW.id<1 OR NEW.id<=prior.id OR NEW.id>coalesce(pg_sequence_last_value(
       'public.market_maker_protection_events_id_seq'::regclass),0) THEN
    RAISE EXCEPTION 'protection requires an open market at the current version and control generation'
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
  IF k IS NULL OR NEW.state<>'trial' OR r.state='error'
     OR NEW.created_at<r.updated_at OR NEW.created_at<prior.created_at
     OR NEW.created_at>clock_timestamp()::timestamptz(3)
     OR NEW.control_generation IS DISTINCT FROM r.control_generation+1
     OR NEW.trial_generation IS DISTINCT FROM r.generation+1
     OR NEW.trial_start_imbalance IS DISTINCT FROM started
     OR NEW.trial_fault_count IS DISTINCT FROM market_maker_trial_fault_count(NEW.market_id)
     OR NEW.trial_after_fill_id IS DISTINCT FROM
       (SELECT coalesce(max(id),0) FROM fills WHERE market_id=NEW.market_id
        AND resting_account_type='market_maker')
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
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_protection_events_guard BEFORE INSERT ON market_maker_protection_events
FOR EACH ROW EXECUTE FUNCTION market_maker_protection_events_guard();--> statement-breakpoint
-- Only an actual stop raises the control generation without a control, a trial or an expansion.
-- Pause and hold records are permanent. Counting both parts of one failure is safe: only an
-- increase since the approval matters.
CREATE FUNCTION market_maker_trial_fault_count(mid uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT r.control_generation-1
    - (SELECT count(*) FROM market_maker_controls c WHERE c.market_id=mid)
    - (SELECT count(*) FROM market_maker_protection_events t WHERE t.market_id=mid AND t.state='trial')
    - (SELECT count(*) FROM market_maker_trial_observations ob JOIN market_maker_protection_events t
       ON t.id=ob.trial_id WHERE t.market_id=mid AND ob.expansion_action_id IS NOT NULL)
    + (SELECT count(*) FROM market_pauses p WHERE p.market_id=mid AND p.reason='ledger_failure')
    + (SELECT count(*) FROM reconciliation_holds h LEFT JOIN reconciliation_results a ON a.id=h.failure_result_id
       WHERE h.market_id=mid AND (h.pause_id IS NOT NULL OR a.facts->>'status' IN ('open','paused')))
    FROM market_maker_runtime r WHERE r.market_id=mid
$$;--> statement-breakpoint
-- One opaque identity for a particular stop. The version and the control generation are
-- compared separately. A stale or repeated decision cannot renew capacity.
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
$$;--> statement-breakpoint
-- Every value a bot needs (`MARKET_MAKER_REQUIRED_SETTINGS` of @buddha/shared), decided and in
-- order, the stages within their ranges. Locked in key order, a key with no row yet included, so
-- that a value read here stays until the commit. A missing or undecided value never qualifies.
CREATE FUNCTION market_maker_settings_ready() RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  keys text[]:=ARRAY['market_maker.halt_at_bp','market_maker.loss_budget_coin',
    'market_maker.max_allocated_coin','market_maker.max_funded_markets','market_maker.max_reserved_loss_coin',
    'market_maker.protection_bias_bp','market_maker.protection_hold_seconds','market_maker.protection_loss_coin',
    'market_maker.protection_min_qty','market_maker.protection_window_seconds','market_maker.reduce_at_bp',
    'market_maker.reduce_ratio_bp','market_maker.trial_bias_bp','market_maker.trial_min_qty',
    'market_maker.trial_window_seconds','realtime.bot_order_renew_seconds','realtime.bot_order_ttl_seconds',
    'realtime.recalc_batch_ms'];
  k text; ready boolean;
BEGIN
  FOREACH k IN ARRAY keys LOOP
    PERFORM pg_advisory_xact_lock_shared(hashtext('release_setting:'||k));
  END LOOP;
  PERFORM key FROM release_settings WHERE key=ANY(keys) ORDER BY key FOR SHARE;
  WITH v AS MATERIALIZED (
    SELECT key,value::numeric AS n FROM release_settings
    WHERE key=ANY(keys) AND status<>'undecided' AND jsonb_typeof(value)='number'
  ) SELECT count(*)=cardinality(keys) AND bool_and(n=trunc(n) AND n>=0)
      AND max(n) FILTER(WHERE key='market_maker.reduce_at_bp')<=max(n) FILTER(WHERE key='market_maker.halt_at_bp')
      AND max(n) FILTER(WHERE key='market_maker.halt_at_bp')<=10000
      AND max(n) FILTER(WHERE key='market_maker.reduce_ratio_bp')<=5000
      AND max(n) FILTER(WHERE key='realtime.bot_order_renew_seconds')<max(n) FILTER(WHERE key='realtime.bot_order_ttl_seconds')
    INTO ready FROM v;
  RETURN ready IS TRUE;
END;
$$;--> statement-breakpoint
-- A `resume` control cannot stand in for the trial that a stopped market needs.
CREATE FUNCTION market_maker_prevent_trial_bypass() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  IF market_maker_trial_incident(NEW.market_id) IS NOT NULL THEN
    RAISE EXCEPTION 'trial required' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_prevent_trial_bypass BEFORE INSERT ON market_maker_controls
 FOR EACH ROW WHEN (NEW.action='resume') EXECUTE FUNCTION market_maker_prevent_trial_bypass();--> statement-breakpoint
CREATE FUNCTION market_maker_trial_applied() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  -- As for a control, reject a conflicting later statement in this transaction.
  -- The event guard already checked the live clock at the decision.
  IF NOT EXISTS (SELECT 1 FROM markets m WHERE m.id=NEW.market_id
       AND m.status='open' AND m.close_at>NEW.created_at AND m.opened_liquidity_version IS NOT NULL
       AND m.current_liquidity_version=NEW.liquidity_version)
    OR NOT EXISTS (SELECT 1 FROM admin_actions a JOIN profiles p ON p.user_id=a.admin_id
       WHERE a.id=NEW.trial_action_id AND p.role='admin' AND p.closed_at IS NULL)
    OR market_maker_control_held(NEW.market_id)
    OR market_maker_control_assets_valid(NEW.market_id) IS NOT TRUE
    OR NOT market_maker_settings_ready() THEN
    RAISE EXCEPTION 'trial requires an eligible market, administrator and settings at commit' USING ERRCODE='check_violation';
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
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER market_maker_trial_applied AFTER INSERT ON market_maker_protection_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.state='trial')
  EXECUTE FUNCTION market_maker_trial_applied();--> statement-breakpoint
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
  -- An identity override must not put a first quote or a later intake ahead of the sequence that
  -- ordinary order placement uses.
  ELSIF NEW.arrival_seq<1 OR NEW.arrival_seq>coalesce(pg_sequence_last_value(
    'public.orders_arrival_seq_seq'::regclass),0) THEN
    RAISE EXCEPTION 'order arrival must use an issued sequence value' USING ERRCODE='check_violation';
  ELSIF NEW.trial_insert_txid IS NOT NULL THEN
    RAISE EXCEPTION 'trial insertion evidence is assigned at intake' USING ERRCODE='check_violation';
  ELSIF NEW.status IN ('open','partially_filled') AND EXISTS(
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
    -- Match pinTrialCriteria. Take the market first for direct writes
    -- as well as the normal intake.
    PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
    FOREACH k IN ARRAY keys LOOP
      PERFORM pg_advisory_xact_lock_shared(hashtext('release_setting:'||k));
    END LOOP;
    PERFORM key FROM release_settings WHERE key=ANY(keys) ORDER BY key FOR SHARE;
    IF (SELECT count(*) FROM release_settings WHERE status<>'undecided' AND key=ANY(keys))<>3 THEN
      RAISE EXCEPTION 'a trial quote requires its observation criteria' USING ERRCODE='check_violation';
    END IF;
    IF NEW.created_at IS NULL OR NEW.created_at<date_trunc('milliseconds',transaction_timestamp())
      OR NEW.created_at>intake_at THEN
      RAISE EXCEPTION 'invalid first trial quote timestamp' USING ERRCODE='check_violation';
    END IF;
    NEW.trial_insert_txid:=pg_current_xact_id()::text;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_mark_trial_insert BEFORE INSERT OR UPDATE OF trial_insert_txid ON orders
 FOR EACH ROW EXECUTE FUNCTION orders_mark_trial_insert();--> statement-breakpoint
-- The first successful intake is recorded before another trial quote is posted. Otherwise two
-- eligible INSERTs in one transaction could choose the later one as the start. Checked by order
-- identity, even if that intake itself triggered protection and the incident has changed by the
-- commit.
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
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_confirm_trial_observation AFTER INSERT ON orders
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.trial_insert_txid IS NOT NULL)
 EXECUTE FUNCTION orders_confirm_trial_observation();--> statement-breakpoint
-- Locks in the same order as the decision path, including keys whose initial setting has not
-- committed and rows that are still undecided.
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
$$;--> statement-breakpoint
-- The default now() and a caller's timestamp can both precede lock waits. This one audit type
-- is stamped after the market and protection inputs are stable. The writer and both expansion
-- checks use this exact decision instant.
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
$$;--> statement-breakpoint
CREATE TRIGGER admin_actions_expansion_clock BEFORE INSERT ON admin_actions
 FOR EACH ROW WHEN (NEW.type='market_maker_trial_expand')
 EXECUTE FUNCTION market_maker_trial_expansion_clock();--> statement-breakpoint
-- The protection tick can lag. Both signals are evaluated at the same instant as the approval,
-- before its loss timer is cleared.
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

  IF NOT preserve_timer THEN
    -- The member's incoming order fixes the direction: a YES sale or a NO purchase leaves the
    -- resting bot longer in YES.
    SELECT sum(f.qty),sum(CASE WHEN (f.outcome='YES')=(f.side='buy') THEN -f.qty ELSE f.qty END) INTO total,net
    FROM fills f WHERE f.market_id=mid AND f.created_at>decided_at-policy.window_seconds*interval '1 second'
      AND f.created_at<=decided_at AND f.resting_account_type='market_maker';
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
$$;--> statement-breakpoint
-- A passed trial keeps its current timer until the expansion has been checked. Dropping below
-- the threshold, changing the policy or entering protection may still end it. A reset must not
-- postpone its deadline.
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
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_trial_keep_loss_timer BEFORE DELETE OR UPDATE ON market_maker_loss_windows
 FOR EACH ROW EXECUTE FUNCTION market_maker_trial_keep_loss_timer();--> statement-breakpoint
-- The first posted order and its policy are frozen. A pass must agree with the actual fills of
-- this episode.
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
      AND o.status IN ('open','partially_filled')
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
        OR NOT market_maker_settings_ready() OR r.state='error' OR NOT EXISTS (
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
  SELECT coalesce(sum(f.qty),0),coalesce(sum(CASE WHEN (f.outcome='YES')=(f.side='buy')
       THEN -f.qty ELSE f.qty END),0),max(f.created_at),max(f.id)
    INTO total,net,latest,NEW.observed_through_fill_id FROM fills f JOIN orders o ON o.id=f.incoming_order_id
    WHERE f.market_id=t.market_id AND f.id>t.trial_after_fill_id AND o.arrival_seq>=first_seq
      AND f.created_at>=NEW.started_at AND f.created_at<NEW.deadline
      AND f.resting_account_type='market_maker';
  IF (NEW.total_qty,NEW.net_qty) IS DISTINCT FROM (total,net)
    OR NEW.passed_at IS DISTINCT FROM (CASE WHEN total>=NEW.min_qty AND abs(net)::numeric*10000<=total::numeric*NEW.bias_bp
      THEN latest ELSE NULL END) THEN
    RAISE EXCEPTION 'trial observation must agree with its actual fills' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_maker_trial_observation_guard BEFORE INSERT OR UPDATE ON market_maker_trial_observations
 FOR EACH ROW EXECUTE FUNCTION market_maker_trial_observation_guard();--> statement-breakpoint
-- The trigger's WHEN condition calls this as each new fill is inserted, before an intake
-- records its observation or changes protection. The evidence is checked before the time
-- filter. Only incoming orders advance the intake cursor: a new order may still take a partial
-- fill of an old resting order.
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
      AND f.resting_account_type='market_maker'
    ORDER BY f.id DESC LIMIT 1;
  IF fid<=t.trial_after_fill_id OR fid<=prior THEN
    RAISE EXCEPTION 'trial maker fill ids must increase' USING ERRCODE='check_violation';
  END IF;
  IF intake.arrival_seq<prior_seq THEN
    RAISE EXCEPTION 'trial maker fills must follow intake order' USING ERRCODE='check_violation';
  END IF;
  IF w.trial_id IS NULL THEN
    -- With an open incident the bot only reduces its position, and those quotes start no
    -- observation. A member may still fill them.
    IF market_maker_trial_incident(mid) IS NOT NULL THEN RETURN false; END IF;
    RAISE EXCEPTION 'a trial fill needs an observed first quote' USING ERRCODE='check_violation';
  END IF;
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
$$;--> statement-breakpoint
-- One exact aggregate in the observation guard supplies the coverage watermark for the whole
-- intake. Later intakes in the same transaction may already be trading under a latched pass or
-- renewed protection. The fill history is not scanned again for each deferred event.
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
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER fills_confirm_trial_observation AFTER INSERT ON fills
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (
   NEW.resting_account_type='market_maker'
   AND market_maker_trial_fill_eligible(NEW.market_id,NEW.id,NEW.incoming_order_id,NEW.created_at))
 EXECUTE FUNCTION fills_confirm_trial_observation();--> statement-breakpoint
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
   AND market_maker_settings_ready()
   AND NOT market_maker_trial_signal_pending(t.market_id,a.created_at)
   AND NOT EXISTS(SELECT 1 FROM market_maker_loss_windows w WHERE w.market_id=t.market_id)
   AND r.control_generation=NEW.expansion_control_generation AND r.generation=NEW.expansion_generation
   AND r.updated_at=a.created_at AND market_maker_control_current_write(r.xmin)) THEN
   RAISE EXCEPTION 'trial expansion must advance runtime' USING ERRCODE='check_violation';
 END IF;
 RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER market_maker_trial_expansion_applied AFTER UPDATE ON market_maker_trial_observations
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.expansion_action_id IS NOT NULL)
 EXECUTE FUNCTION market_maker_trial_expansion_applied();--> statement-breakpoint
-- Collects each original deadline after orders_check_expiry has taken the market lock, only for
-- the latest transaction per market. As a table row and not a setting, a pending check cannot
-- be spoofed nor an earlier deadline discarded.
CREATE FUNCTION orders_collect_renewal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO market_maker_renewal_checks AS c (market_id,applied_txid,deadline,pending)
    VALUES (OLD.market_id,pg_current_xact_id()::text,OLD.expires_at,1)
    ON CONFLICT (market_id) DO UPDATE SET
      applied_txid=excluded.applied_txid,
      deadline=CASE WHEN c.applied_txid=excluded.applied_txid THEN least(c.deadline,excluded.deadline)
                    ELSE excluded.deadline END,
      pending=CASE WHEN c.applied_txid=excluded.applied_txid THEN c.pending+1 ELSE 1 END;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_collect_renewal BEFORE UPDATE OF expires_at ON orders
  FOR EACH ROW WHEN (NEW.expires_at IS DISTINCT FROM OLD.expires_at)
  EXECUTE FUNCTION orders_collect_renewal();--> statement-breakpoint
-- Validates each owner and reconciles the market once, at the explicit commit. An early SET
-- CONSTRAINTS must not drain the queue and leave an open transaction that can sit past the
-- original deadline.
CREATE FUNCTION orders_confirm_renewal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  closes timestamptz;
  trial_deadline timestamptz;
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
    RETURNING c.pending INTO remaining;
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
      AND m.status='open' AND r.last_config_version=v.version
      AND r.desired_enabled AND r.state='ready' AND r.completed_generation=r.generation
      AND r.normal_due_at IS NULL AND r.last_error IS NULL AND r.consecutive_failures=0;
  IF closes IS NULL OR market_maker_control_held(NEW.market_id)
     OR market_maker_trial_incident(NEW.market_id) IS NOT NULL
     OR NOT market_maker_settings_ready()
     OR market_maker_control_assets_valid(NEW.market_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'renewal requires a healthy current maker on a trading market'
      USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
  END IF;
  -- No quote outlives the observation deadline of a trial that has not passed.
  SELECT w.deadline INTO trial_deadline FROM
    (SELECT id,state FROM market_maker_protection_events WHERE market_id=NEW.market_id ORDER BY id DESC LIMIT 1) e
    JOIN market_maker_trial_observations w ON w.trial_id=e.id
    WHERE e.state='trial' AND w.expansion_action_id IS NULL AND w.passed_at IS NULL;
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
  SELECT value::numeric * interval '1 second' INTO STRICT flow_span
    FROM release_settings WHERE key='market_maker.protection_window_seconds';
  SELECT least(
    (SELECT f.created_at+flow_span FROM fills f
      WHERE f.market_id=NEW.market_id AND f.created_at>sampled_at-flow_span AND f.created_at<=sampled_at
        AND f.resting_account_type='market_maker'
      ORDER BY f.created_at LIMIT 1),
    (SELECT f.created_at FROM fills f
      WHERE f.market_id=NEW.market_id AND f.created_at>sampled_at
        AND f.resting_account_type='market_maker'
      ORDER BY f.created_at LIMIT 1))
    INTO flow_deadline;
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
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER orders_confirm_renewal AFTER UPDATE OF expires_at ON orders
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.expires_at IS DISTINCT FROM OLD.expires_at)
  EXECUTE FUNCTION orders_confirm_renewal();--> statement-breakpoint
-- One transactionally maintained revision per changed market: comparing an audit with it needs
-- no scan of historical holdings or locks. A new revision is used even after an audit in the
-- same transaction. A move dirties both books, and a DELETE still has OLD even on the final
-- row.
CREATE FUNCTION maker_watch_position_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  prior_id uuid;
  next_id uuid;
  mid uuid;
BEGIN
  IF TG_OP<>'INSERT' THEN prior_id:=OLD.market_id; END IF;
  IF TG_OP<>'DELETE' THEN next_id:=NEW.market_id; END IF;
  FOREACH mid IN ARRAY ARRAY[prior_id,nullif(next_id,prior_id)] LOOP
    IF mid IS NULL THEN CONTINUE; END IF;
    -- Application writers already hold lockMarket(s). Never wait for that
    -- lock while a direct writer holds a position or order row in reverse.
    IF NOT pg_try_advisory_xact_lock(hashtext(mid::text)) THEN
      RAISE EXCEPTION 'market busy during position change' USING ERRCODE='lock_not_available';
    END IF;
    IF TG_WHEN='AFTER' THEN
      INSERT INTO maker_watch_position_revisions AS r(market_id,revision) VALUES(mid,1)
        ON CONFLICT (market_id) DO UPDATE SET revision=r.revision+1;
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- Runs before a row-level foreign key check can wait for a market held by the audit.
CREATE TRIGGER maker_watch_position_lock BEFORE INSERT OR UPDATE OR DELETE ON positions
  FOR EACH ROW EXECUTE FUNCTION maker_watch_position_change();--> statement-breakpoint
-- ON CONFLICT DO NOTHING locks the market but has no AFTER row.
CREATE TRIGGER maker_watch_positions AFTER INSERT OR UPDATE OR DELETE ON positions
  FOR EACH ROW EXECUTE FUNCTION maker_watch_position_change();--> statement-breakpoint
-- A live sell order's expected lock can change even if a faulty writer leaves the backing
-- position untouched. `orders_keep_record` freezes its terms and id.
CREATE TRIGGER maker_watch_sell_insert AFTER INSERT ON orders
  FOR EACH ROW WHEN (NEW.side='sell' AND NEW.status IN ('open','partially_filled'))
  EXECUTE FUNCTION maker_watch_position_change();--> statement-breakpoint
CREATE TRIGGER maker_watch_sell_update AFTER UPDATE OF status,filled_qty ON orders
  FOR EACH ROW WHEN (OLD.side='sell' AND OLD.status IN ('open','partially_filled')
    AND (NEW.status<>OLD.status OR NEW.filled_qty<>OLD.filled_qty))
  EXECUTE FUNCTION maker_watch_position_change();--> statement-breakpoint
-- The server has one strategy, 'pool', the default. A new server writer must identify its pool,
-- never a user, version, cycle, quote level, side or order id. The liquidity version and the
-- generation that calculated the order have their own columns: the market's current ones unless
-- the writer names its own generation.
CREATE FUNCTION orders_stamp_maker_strategy() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE current_version integer; current_generation bigint;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW.maker_strategy,NEW.maker_liquidity_version,NEW.maker_generation)
      IS DISTINCT FROM (OLD.maker_strategy,OLD.maker_liquidity_version,OLD.maker_generation) THEN
      RAISE EXCEPTION 'maker origin is immutable'
        USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
    END IF;
    -- Normal updates already hold the market. Do not wait behind a
    -- concurrent intake while holding an order row in the opposite order.
    IF OLD.status IN ('open','partially_filled') AND NEW.status NOT IN ('open','partially_filled')
      AND (OLD.maker_strategy IS NOT NULL OR EXISTS (
        SELECT 1 FROM "user" u WHERE u.id=OLD.user_id AND u.account_type='market_maker'))
      AND NOT pg_try_advisory_xact_lock(hashtext(OLD.market_id::text)) THEN
      RAISE EXCEPTION 'market busy during maker order termination' USING ERRCODE='lock_not_available';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "user" u WHERE u.id=NEW.user_id AND u.account_type='market_maker') THEN
    NEW.maker_strategy:=coalesce(NEW.maker_strategy,'pool');
    IF NEW.maker_strategy !~ '^[a-z][a-z0-9_-]{0,63}$' THEN
      RAISE EXCEPTION 'invalid maker strategy'
        USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
    END IF;
    IF NEW.status IN ('open','partially_filled') THEN
      PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
    END IF;
    SELECT m.current_liquidity_version,r.generation INTO current_version,current_generation
      FROM markets m LEFT JOIN market_maker_runtime r ON r.market_id=m.id WHERE m.id=NEW.market_id;
    NEW.maker_liquidity_version:=coalesce(NEW.maker_liquidity_version,current_version);
    NEW.maker_generation:=coalesce(NEW.maker_generation,current_generation);
    IF NEW.maker_liquidity_version<>current_version OR NEW.maker_generation>current_generation THEN
      RAISE EXCEPTION 'a maker order names its market''s current version and a reached generation'
        USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
    END IF;
  ELSIF NEW.maker_strategy IS NOT NULL OR NEW.maker_liquidity_version IS NOT NULL
    OR NEW.maker_generation IS NOT NULL THEN
    RAISE EXCEPTION 'only maker orders have a maker origin'
      USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_stamp_maker_strategy BEFORE INSERT
  OR UPDATE OF maker_strategy,maker_liquidity_version,maker_generation,status ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_stamp_maker_strategy();--> statement-breakpoint
-- Captures the transition from one to two live origins. Even a short-lived overlap remains
-- evidence after expiry, cancellation or recovery. An AFTER INSERT sees only the rows actually
-- posted, without the ON CONFLICT skips. This statement's rows are told from earlier writes,
-- even in the same transaction, as reserved sequence values can be inserted out of order.
CREATE FUNCTION maker_watch_strategy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  observed_at timestamptz(3):=clock_timestamp();
  batch record;
  first_origin text;
  last_origin text;
  overlap_seq bigint;
BEGIN
  FOR batch IN
    SELECT DISTINCT ON (market_id,user_id) market_id,user_id,maker_strategy
    FROM posted
    WHERE maker_strategy IS NOT NULL AND status IN ('open','partially_filled')
      AND (expires_at IS NULL OR expires_at>observed_at)
    ORDER BY market_id,user_id,arrival_seq
  LOOP
    -- The single-pool path probes only the sparse other-strategy index.
    IF batch.maker_strategy='pool' AND NOT EXISTS (
      SELECT 1 FROM orders o WHERE o.market_id=batch.market_id
        AND o.status IN ('open','partially_filled') AND o.maker_strategy<>'pool'
        AND (o.expires_at IS NULL OR o.expires_at>observed_at)
    ) THEN CONTINUE; END IF;
    SELECT min(coalesce(o.maker_strategy,'pool')),max(coalesce(o.maker_strategy,'pool'))
      INTO first_origin,last_origin FROM orders o
      WHERE o.market_id=batch.market_id AND o.user_id=batch.user_id
        AND o.status IN ('open','partially_filled')
        AND (o.expires_at IS NULL OR o.expires_at>observed_at)
        AND NOT EXISTS (SELECT 1 FROM posted p WHERE p.id=o.id);
    IF first_origin IS DISTINCT FROM last_origin THEN CONTINUE; END IF;
    -- When the book was empty, the first live arrival supplies the first
    -- origin. Only the first different strategy creates a new overlap.
    SELECT min(arrival_seq) INTO overlap_seq FROM posted
      WHERE market_id=batch.market_id AND user_id=batch.user_id
        AND status IN ('open','partially_filled') AND (expires_at IS NULL OR expires_at>observed_at)
        AND maker_strategy<>coalesce(first_origin,batch.maker_strategy);
    IF overlap_seq IS NOT NULL THEN
      INSERT INTO maker_watch_evidence(market_id,kind,record_id)
        VALUES (batch.market_id,'duplicateStrategy',overlap_seq);
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER maker_watch_strategy AFTER INSERT ON orders
  REFERENCING NEW TABLE AS posted FOR EACH STATEMENT EXECUTE FUNCTION maker_watch_strategy();--> statement-breakpoint
-- The database clock of the execution (#120) precedes the persistence of the individual legs,
-- so a valid intake can finish writing after close_at. The execution is never compared with the
-- wall time at INSERT or with a later edited deadline. An actual early close leaves close_at
-- alone, so the locked state is inspected too.
CREATE FUNCTION maker_watch_fill() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM markets m WHERE m.id=NEW.market_id AND
    (NEW.created_at>=m.close_at OR m.status IN
      ('closed','provisional','resolved','settling','settled','cancelled'))) THEN
    INSERT INTO maker_watch_evidence(market_id,kind,record_id)
      VALUES (NEW.market_id,'postCloseFill',NEW.id);
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER maker_watch_fill AFTER INSERT ON fills
  FOR EACH ROW EXECUTE FUNCTION maker_watch_fill();--> statement-breakpoint
-- A market has one settlement per holder and outcome, and its recipient's ledger chain
-- serializes payouts. `position_settlements_check` binds a valid positive claim to precisely
-- market:judgement:owner:outcome. VOID rightly credits the same account twice if both claims
-- exist, even for equal amounts. Deferred until both immutable records exist: a canonical key
-- alone proves no entitlement.
CREATE FUNCTION maker_watch_payout() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  excess boolean;
BEGIN
  WITH prior AS (
    SELECT e.id,e.amount_coin FROM ledger_entries e
    WHERE e.type='SETTLEMENT_PAYOUT' AND e.market_id=NEW.market_id
      AND e.to_account_id=NEW.to_account_id AND e.id<>NEW.id
      -- Attribute one incident to each extra credit, even when two
      -- unbound credits arrive in the same transaction.
      AND (e.id<NEW.id OR NOT market_maker_control_current_write(e.xmin))
  )
  -- Recognize the valid second claim against the full set of earlier
  -- credits. An intervening excess credit is an incident only once.
  SELECT EXISTS (SELECT 1 FROM prior) AND NOT EXISTS (
    SELECT 1 FROM prior e JOIN position_settlements a ON a.ledger_entry_id=e.id
    JOIN position_settlements b ON b.market_id=a.market_id AND b.user_id=a.user_id
      AND b.outcome<>a.outcome AND b.judgement_version=a.judgement_version
    WHERE a.market_id=NEW.market_id AND b.ledger_entry_id=NEW.id
      AND a.result='VOID' AND b.result='VOID'
      AND a.qty::bigint*50=e.amount_coin AND b.qty::bigint*50=NEW.amount_coin
  ) INTO excess;
  IF excess THEN
    INSERT INTO maker_watch_evidence(market_id,kind,record_id)
      VALUES (NEW.market_id,'duplicatePayout',NEW.id);
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER maker_watch_payout AFTER INSERT ON ledger_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.type='SETTLEMENT_PAYOUT') EXECUTE FUNCTION maker_watch_payout();--> statement-breakpoint
-- VOID claims must be bound before duplicate evidence is final. If a direct writer flushes
-- constraints between its payout and its claim, that transaction fails instead of committing an
-- alert against a valid pair.
CREATE FUNCTION maker_watch_void_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM maker_watch_evidence e
    WHERE e.market_id=NEW.market_id AND e.kind='duplicatePayout'
      -- The higher credit id can already be bound when constraints flush.
      -- Either side of this recipient's pair may carry premature evidence.
      AND e.record_id IN (NEW.ledger_entry_id, (
        SELECT p.ledger_entry_id FROM position_settlements p
        WHERE p.market_id=NEW.market_id AND p.user_id=NEW.user_id
          AND p.outcome<>NEW.outcome AND p.result='VOID'
          AND p.judgement_version=NEW.judgement_version))
      AND market_maker_control_current_write(e.xmin)) THEN
    RAISE EXCEPTION 'defer maker_watch_payout until VOID claims are bound'
      USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER maker_watch_void_binding BEFORE INSERT ON position_settlements
  FOR EACH ROW WHEN (NEW.result='VOID') EXECUTE FUNCTION maker_watch_void_binding();--> statement-breakpoint
-- Retired claims are preserved in position_settlements, and only outstanding contracts need
-- collateral after a partial settlement. A judgement error on its own is not evidence of
-- missing assets.
CREATE FUNCTION maker_watch_settlement(mid uuid)
RETURNS TABLE(code text,detail text,expected numeric,actual numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  WITH market AS (
    SELECT m.status,CASE WHEN j.result=m.resolved_result THEN m.resolved_result END AS result,
      a.id AS collateral,b.available_coin,b.locked_coin,
      (SELECT coalesce(sum(CASE WHEN to_account_id=a.id THEN amount_coin ELSE -amount_coin END),0)
        FROM ledger_entries WHERE from_account_id=a.id OR to_account_id=a.id) AS ledger_sum
    FROM markets m
    LEFT JOIN market_judgements j ON j.market_id=m.id AND j.version=m.judgement_version
    LEFT JOIN ledger_accounts a ON a.market_id=m.id AND a.kind='market_collateral'
    LEFT JOIN balances b ON b.account_id=a.id
    WHERE m.id=mid AND m.status IN ('settling','settled')
  ), records AS (
    SELECT user_id,outcome,qty,payout_coin,ledger_entry_id FROM position_settlements WHERE market_id=mid
  ), holdings AS (
    -- An unbound residual remains a claim across the change to SETTLING.
    -- Once bound, only its permanent record represents that holder's claim.
    -- A nonzero retired position still has its own retired_position finding.
    SELECT p.outcome,p.qty,NULL::bigint AS payout_coin FROM positions p
    WHERE p.market_id=mid AND NOT EXISTS (
      SELECT 1 FROM records r WHERE r.user_id=p.user_id AND r.outcome=p.outcome
    )
    UNION ALL SELECT outcome,qty,payout_coin FROM records
  ), claims AS (
    SELECT coalesce(sum(qty) FILTER(WHERE outcome='YES'),0)::numeric AS yes_qty,
      coalesce(sum(qty) FILTER(WHERE outcome='NO'),0)::numeric AS no_qty,
      coalesce(sum(payout_coin),0) AS paid,
      coalesce(sum(qty::numeric * CASE WHEN m.result='VOID' THEN 50
        WHEN outcome::text=m.result::text THEN 100 ELSE 0 END)
        FILTER (WHERE payout_coin IS NULL),0) AS owed
    FROM market m CROSS JOIN holdings
  ), transfers AS (
    SELECT id,type,amount_coin FROM ledger_entries
    WHERE market_id=mid AND type IN ('PAIR_MINT_COLLATERAL','PAIR_BURN_RETURN','SETTLEMENT_PAYOUT')
  ), capital AS (
    SELECT coalesce(sum(CASE WHEN type='PAIR_MINT_COLLATERAL' THEN amount_coin
      WHEN type='PAIR_BURN_RETURN' THEN -amount_coin END),0) AS principal FROM transfers
  ), checks AS (
    SELECT v.* FROM market m CROSS JOIN claims c CROSS JOIN capital k
    CROSS JOIN LATERAL (VALUES
      -- Continue the three pre-settlement equations with the original
      -- supply (including retired claims) and subtract only bound payouts.
      -- A difference in supply is not also a new claims or chain error.
      ('pair_supply','settlement:supply',c.yes_qty,c.no_qty),
      ('pair_ledger','settlement:principal',100*c.yes_qty,k.principal),
      ('pair_collateral','settlement:remaining',100*c.yes_qty-c.paid,
        coalesce(m.available_coin,0)::numeric+coalesce(m.locked_coin,0)),
      ('pair_ledger','settlement:claims',
        CASE m.result WHEN 'YES' THEN 100*c.yes_qty WHEN 'NO' THEN 100*c.no_qty
          WHEN 'VOID' THEN 50*(c.yes_qty+c.no_qty) END, c.owed+c.paid),
      ('pair_collateral','settlement:ledger',m.ledger_sum,ledger_account_last_after(m.collateral))
    ) v(code,detail,expected,actual)
    UNION ALL
    -- Every positive settlement is bound to one immutable payout by
    -- position_settlements_check. Keep each unmatched credit distinct, even for a repeated sum.
    -- A payout can predate SETTLING. Its identity survives phase changes.
    SELECT 'pair_ledger','settlement:payout:'||coalesce(e.id,r.ledger_entry_id)::text,
      coalesce(r.payout_coin,0),coalesce(e.amount_coin,0)
    FROM (SELECT id,amount_coin FROM transfers WHERE type='SETTLEMENT_PAYOUT') e
    FULL JOIN (SELECT ledger_entry_id,payout_coin FROM records WHERE payout_coin>0) r
      ON r.ledger_entry_id=e.id
  )
  SELECT c.* FROM checks c WHERE c.expected<>c.actual
$$;--> statement-breakpoint
-- The standard preset is a view of the eight release defaults (`market_maker.default_*`) at a
-- point in time (#427). Missing and undecided values are both NULL. The supply cap pair is
-- effective only together.
CREATE FUNCTION liquidity_standard_values() RETURNS liquidity_preset_versions
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  standard liquidity_preset_versions;
  k text;
  v jsonb;
  n numeric;
BEGIN
  standard.id := '00000000-0000-4000-8000-000000000427';
  standard.name := '표준';
  standard.archived := false;
  standard.reason := '출시 설정 표준값';
  -- Validate each original scalar before casting or dropping a lone supply
  -- cap. Coin is a canonical decimal JSON string. All other fields are JSON
  -- numbers, and only b can be fractional (release-settings.ts, #170).
  FOR k,v IN SELECT key,value FROM release_settings
    WHERE status<>'undecided' AND key IN (
      'market_maker.default_budget_coin','market_maker.default_max_loss_coin','market_maker.default_b',
      'market_maker.default_quantity','market_maker.default_safety_ticks',
      'market_maker.default_supply_increase_cap','market_maker.default_supply_decrease_cap',
      'market_maker.default_trial_cap'
    )
  LOOP
    IF k IN ('market_maker.default_budget_coin','market_maker.default_max_loss_coin') THEN
      IF jsonb_typeof(v)<>'string' OR (v#>>'{}') !~ '^[1-9][0-9]{0,15}$' THEN
        RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
      END IF;
      n := (v#>>'{}')::numeric;
      IF n>1000000000000000 THEN
        RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
      END IF;
    ELSIF jsonb_typeof(v)<>'number' THEN
      RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
    ELSIF k='market_maker.default_b' THEN
      standard.b := v::double precision;
      IF standard.b<=0 OR 1.0/standard.b>='Infinity'::float8 OR 100.0*standard.b>='Infinity'::float8 THEN
        RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
      END IF;
      CONTINUE;
    ELSE
      n := v::numeric;
      IF n<>trunc(n) OR n<(CASE WHEN k='market_maker.default_safety_ticks' THEN 0 ELSE 1 END)
         OR n>(CASE WHEN k='market_maker.default_safety_ticks'
                    THEN 9007199254740991 ELSE 1000000 END) THEN
        RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
      END IF;
    END IF;
    CASE k
      WHEN 'market_maker.default_budget_coin' THEN standard.budget_coin := n;
      WHEN 'market_maker.default_max_loss_coin' THEN standard.max_loss_coin := n;
      WHEN 'market_maker.default_quantity' THEN standard.quantity := n;
      WHEN 'market_maker.default_safety_ticks' THEN standard.safety_ticks := n;
      WHEN 'market_maker.default_supply_increase_cap' THEN standard.supply_increase_cap := n;
      WHEN 'market_maker.default_supply_decrease_cap' THEN standard.supply_decrease_cap := n;
      WHEN 'market_maker.default_trial_cap' THEN standard.trial_cap := n;
    END CASE;
  END LOOP;
  IF standard.supply_increase_cap IS NULL OR standard.supply_decrease_cap IS NULL THEN
    standard.supply_increase_cap := NULL;
    standard.supply_decrease_cap := NULL;
  END IF;
  RETURN standard;
EXCEPTION WHEN numeric_value_out_of_range OR division_by_zero THEN
  RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
END;
$$;--> statement-breakpoint
-- Matches JavaScript trim() independently of LC_CTYPE, including U+FEFF.
CREATE FUNCTION liquidity_preset_trim(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT btrim($1, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
$$;--> statement-breakpoint
-- One serialized stream per preset. Direct writers must follow the same role lock and revision
-- order as the service. An archive is an immutable last revision.
CREATE FUNCTION liquidity_preset_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  prev liquidity_preset_versions;
  canonical liquidity_preset_versions;
  standard boolean := NEW.id='00000000-0000-4000-8000-000000000427';
  volume boolean;
  sensitivity boolean;
BEGIN
  IF NOT standard THEN
    PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
    IF NEW.name='표준' OR NOT EXISTS (
      SELECT 1 FROM profiles WHERE user_id=NEW.created_by AND role='admin' AND closed_at IS NULL FOR SHARE
    ) THEN
      RAISE EXCEPTION 'a custom preset requires a current admin and a custom name' USING ERRCODE='check_violation';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('buddha:liquidity_presets'),hashtext(NEW.id::text));
  SELECT * INTO prev FROM liquidity_preset_versions WHERE id=NEW.id ORDER BY version DESC LIMIT 1;
  IF NEW.version<>coalesce(prev.version,0)+1 OR prev.archived
     OR (prev.id IS NOT NULL AND prev.name<>NEW.name)
     OR (prev.id IS NULL AND NEW.archived) THEN
    RAISE EXCEPTION 'a preset requires the next active revision of the same name' USING ERRCODE='check_violation';
  END IF;
  -- liquidityPresetNameSchema normalizes before the reserved-name and uniqueness
  -- checks. Direct writers must supply NFC. PostgreSQL regular expressions lack
  -- Unicode property escapes, so spell out the same non-display character set.
  IF NEW.name IS NOT NFC NORMALIZED OR NEW.name<>liquidity_preset_trim(NEW.name)
     OR NEW.name LIKE '%  %' OR NEW.name COLLATE "C" ~ U&'[\00A0\1680\2000-\200A\202F\205F\3000]'
     OR NEW.name COLLATE "C" ~ U&'[\0001-\001F\007F-\009F\00AD\034F\0600-\0605\061C\06DD\070F\0890-\0891\08E2\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\2028-\202E\2060-\206F\2800\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFFB\+0110BD\+0110CD\+013430-\+01343F\+01BCA0-\+01BCA3\+01D159\+01D173-\+01D17A\+0E0000-\+0E0FFF]'
     OR liquidity_preset_trim(NEW.reason)='' THEN
    RAISE EXCEPTION 'a preset requires a valid name and reason' USING ERRCODE='check_violation';
  END IF;
  sensitivity := prev.b IS DISTINCT FROM NEW.b;
  volume := (prev.budget_coin,prev.max_loss_coin,prev.quantity,prev.safety_ticks,
             prev.supply_increase_cap,prev.supply_decrease_cap,prev.trial_cap) IS DISTINCT FROM
            (NEW.budget_coin,NEW.max_loss_coin,NEW.quantity,NEW.safety_ticks,
             NEW.supply_increase_cap,NEW.supply_decrease_cap,NEW.trial_cap);
  IF prev.id IS NOT NULL AND (
       NEW.archived = (sensitivity OR volume)
       OR (NOT standard AND sensitivity AND volume)
     ) THEN
    RAISE EXCEPTION 'change exactly one preset group, or archive unchanged values' USING ERRCODE='check_violation';
  END IF;
  NEW.created_at := clock_timestamp();
  IF standard THEN
    canonical := liquidity_standard_values();
    canonical.version := NEW.version;
    canonical.created_at := NEW.created_at;
    IF NEW IS DISTINCT FROM canonical THEN
      RAISE EXCEPTION 'only current release defaults can be the standard' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER liquidity_preset_guard BEFORE INSERT ON liquidity_preset_versions
  FOR EACH ROW EXECUTE FUNCTION liquidity_preset_guard();--> statement-breakpoint
-- Both versions remain immutable, so these references identify the exact settings before and
-- after.
CREATE FUNCTION liquidity_preset_audit_payload(v liquidity_preset_versions) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object(
    'action', CASE WHEN v.archived THEN 'archive' WHEN v.version=1 THEN 'create' ELSE 'revise' END,
    'name', v.name, 'previousVersion', nullif(v.version-1,0), 'version', v.version, 'reason', v.reason
  )
$$;--> statement-breakpoint
CREATE FUNCTION liquidity_preset_audit_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.target_type IS DISTINCT FROM 'liquidity_preset' OR NOT EXISTS (
    SELECT 1 FROM liquidity_preset_versions v
    WHERE v.id=NEW.target_id::uuid AND v.id::text=NEW.target_id
      AND v.version::text=NEW.payload->>'version' AND v.created_by=NEW.admin_id
      AND v.created_at=NEW.created_at AND market_maker_control_current_write(v.xmin)
      AND NEW.payload=liquidity_preset_audit_payload(v)
  ) THEN
    RAISE EXCEPTION 'a preset audit requires the matching new revision' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER liquidity_preset_audit_guard BEFORE INSERT ON admin_actions
  FOR EACH ROW WHEN (NEW.type='liquidity_preset_change') EXECUTE FUNCTION liquidity_preset_audit_guard();--> statement-breakpoint
-- AFTER INSERT leaves out conflicted writes. Standard snapshots have no creator, and their
-- source changes already have release_setting_change records.
CREATE FUNCTION record_liquidity_preset_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO admin_actions(admin_id,type,target_type,target_id,payload,created_at)
  VALUES(NEW.created_by,'liquidity_preset_change','liquidity_preset',NEW.id::text,
         liquidity_preset_audit_payload(NEW),NEW.created_at);
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER liquidity_preset_audit AFTER INSERT ON liquidity_preset_versions
  FOR EACH ROW WHEN (NEW.created_by IS NOT NULL) EXECUTE FUNCTION record_liquidity_preset_change();--> statement-breakpoint
-- Records the standard's next version when its values changed. The first save in an empty
-- database, also after a TRUNCATE, stores the standard even if there has been no decision.
CREATE FUNCTION sync_liquidity_standard() RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  next_row liquidity_preset_versions;
  prev liquidity_preset_versions;
BEGIN
  -- A lock cannot refresh a fixed snapshot. Two writers of opposite supply
  -- caps must see each other's decisions, even when neither alone changes the standard.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'standard preset synchronization requires a fresh snapshot' USING ERRCODE='40001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('buddha:liquidity_presets'),hashtext('00000000-0000-4000-8000-000000000427'));
  next_row := liquidity_standard_values();
  SELECT * INTO prev FROM liquidity_preset_versions WHERE id=next_row.id ORDER BY version DESC LIMIT 1;
  next_row.created_at := prev.created_at;
  next_row.version := prev.version;
  IF next_row IS DISTINCT FROM prev THEN
    next_row.version := coalesce(prev.version,0)+1;
    INSERT INTO liquidity_preset_versions SELECT next_row.*;
  END IF;
  RETURN next_row.version;
END;
$$;--> statement-breakpoint
CREATE FUNCTION record_liquidity_standard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.key IN (
    'market_maker.default_budget_coin','market_maker.default_max_loss_coin','market_maker.default_b',
    'market_maker.default_quantity','market_maker.default_safety_ticks',
    'market_maker.default_supply_increase_cap','market_maker.default_supply_decrease_cap',
    'market_maker.default_trial_cap'
  ) THEN
    PERFORM pg_advisory_xact_lock(hashtext('buddha:liquidity_presets'),hashtext('00000000-0000-4000-8000-000000000427'));
    IF TG_WHEN='AFTER' OR NOT EXISTS (
      SELECT 1 FROM liquidity_preset_versions WHERE id='00000000-0000-4000-8000-000000000427'
    ) THEN
      PERFORM sync_liquidity_standard();
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- BEFORE serializes decisions on different keys, and captures v1 after a reset. AFTER records
-- only an effective change, including a withdrawal: one version for one statement, however many
-- keys it sets.
CREATE TRIGGER liquidity_standard_before BEFORE INSERT OR UPDATE ON release_settings
  FOR EACH ROW EXECUTE FUNCTION record_liquidity_standard();--> statement-breakpoint
CREATE TRIGGER liquidity_standard_after AFTER INSERT OR UPDATE ON release_settings
  FOR EACH ROW EXECUTE FUNCTION record_liquidity_standard();--> statement-breakpoint
-- Runs after market_liquidity_versions_check_insert (by name) took the market and role locks. A
-- live control cannot change the pin.
CREATE FUNCTION market_liquidity_preset_pin() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM markets m JOIN market_liquidity_versions cur
      ON cur.market_id=m.id AND cur.version=m.current_liquidity_version
    WHERE m.id=NEW.market_id AND (m.opened_liquidity_version IS NOT NULL OR m.status IN ('open','paused'))
      AND (NEW.preset_id,NEW.preset_version) IS DISTINCT FROM (cur.preset_id,cur.preset_version)
  ) THEN
    RAISE EXCEPTION 'a live control keeps its original preset version' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_liquidity_versions_pin BEFORE INSERT ON market_liquidity_versions
  FOR EACH ROW EXECUTE FUNCTION market_liquidity_preset_pin();--> statement-breakpoint
-- Checked after the ordinary column constraints. A deviation in the five core terms uses this
-- version's mandatory reason. The caps are copied exactly before the opening. A live control may
-- change them later.
CREATE FUNCTION market_liquidity_preset_check() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE latest liquidity_preset_versions;
BEGIN
  IF EXISTS(SELECT 1 FROM markets WHERE id=NEW.market_id AND status IN ('draft','review')) THEN
    -- The advisory lock cannot refresh a fixed transaction snapshot. It
    -- must be possible to see an archive committed while we were waiting.
    IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
      RAISE EXCEPTION 'draft preset selection requires a fresh snapshot' USING ERRCODE='40001';
    END IF;
    PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:liquidity_presets'),hashtext(NEW.preset_id::text));
    SELECT * INTO latest FROM liquidity_preset_versions WHERE id=NEW.preset_id ORDER BY version DESC LIMIT 1;
    IF NOT FOUND OR latest.archived OR NEW.preset_version<>latest.version THEN
      RAISE EXCEPTION 'select the latest active preset version' USING ERRCODE='check_violation';
    END IF;
    IF (NEW.supply_increase_cap,NEW.supply_decrease_cap,NEW.trial_cap)
          IS DISTINCT FROM (latest.supply_increase_cap,latest.supply_decrease_cap,latest.trial_cap) THEN
      RAISE EXCEPTION 'a version copies the selected preset caps' USING ERRCODE='check_violation';
    END IF;
    IF liquidity_preset_trim(NEW.reason)='' THEN
      RAISE EXCEPTION 'liquidity version requires a reason' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_liquidity_versions_check_preset AFTER INSERT ON market_liquidity_versions
  FOR EACH ROW EXECUTE FUNCTION market_liquidity_preset_check();--> statement-breakpoint
-- A single maker cycle can withdraw several new levels inside a savepoint. The epoch-aware
-- top-level xid at INSERT tells those apart: the cancellation's xmin alone also matches older,
-- genuinely posted quotes withdrawn in that transaction.
CREATE FUNCTION orders_track_quote_intake() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.maker_quote_insert_txid IS NOT NULL OR NEW.maker_quote_unposted THEN
      RAISE EXCEPTION 'quote evidence is assigned at intake' USING ERRCODE='check_violation';
    END IF;
    -- Trigger name sorts after orders_stamp_maker_strategy.
    IF NEW.maker_strategy IS NOT NULL THEN
      NEW.maker_quote_insert_txid:=pg_current_xact_id()::text;
    END IF;
  ELSIF NEW.maker_quote_insert_txid IS DISTINCT FROM OLD.maker_quote_insert_txid
     OR NEW.maker_quote_unposted IS DISTINCT FROM OLD.maker_quote_unposted THEN
    RAISE EXCEPTION 'quote evidence is immutable' USING ERRCODE='check_violation';
  ELSIF OLD.maker_quote_insert_txid=pg_current_xact_id()::text THEN
    NEW.maker_quote_unposted:=true;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_track_quote_intake BEFORE INSERT ON orders
  FOR EACH ROW WHEN (NEW.maker_quote_insert_txid IS NOT NULL OR NEW.maker_quote_unposted
    OR (NEW.time_in_force='gtc' AND NEW.status IN ('open','partially_filled')))
  EXECUTE FUNCTION orders_track_quote_intake();--> statement-breakpoint
CREATE TRIGGER orders_track_quote_exit BEFORE UPDATE OF status,maker_quote_insert_txid,maker_quote_unposted ON orders
  FOR EACH ROW WHEN (NEW.maker_quote_insert_txid IS DISTINCT FROM OLD.maker_quote_insert_txid
    OR NEW.maker_quote_unposted IS DISTINCT FROM OLD.maker_quote_unposted
    OR (OLD.maker_quote_insert_txid IS NOT NULL AND NEW.status IN ('cancelled','expired')))
  EXECUTE FUNCTION orders_track_quote_intake();
