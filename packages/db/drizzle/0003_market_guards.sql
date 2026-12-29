-- Market guards: rules, sources, pauses, judgements, disputes, delays, conflicts, 판정 오류 사건 and
-- their compensations, the 내용 버전 and the 담당 관리자. See 0002_account_guards.sql for what holds in
-- every guard file.

-- A rule version stays as it was made: the public history shows each version and the judgement
-- follows the last (#80, #172).
CREATE FUNCTION market_rule_versions_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'rule version % of market % is a permanent record and takes no %', OLD.version,
    OLD.market_id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_rule_versions_keep_record
  BEFORE UPDATE OR DELETE ON "market_rule_versions"
  FOR EACH ROW EXECUTE FUNCTION market_rule_versions_keep_record();--> statement-breakpoint
-- Once a market has a rule version, its version items and rule_version change only in a
-- transaction that names the market in the setting `buddha.rule_supplement` (transaction-local:
-- `allowRuleSupplement` in packages/db). That is a supplement's approval, which writes the new
-- text, the next version and its row together (#80). A write of the same value is no change. A
-- market with no version, a draft up to SCHEDULED, is not held, and the open gives it its
-- first. BEFORE UPDATE OF those columns only, so a write of any other never calls it.
CREATE FUNCTION markets_keep_rule_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.rule_version IS NOT NULL
     AND (NEW.title, NEW.description, NEW.background_links, NEW.yes_explanation,
          NEW.no_explanation, NEW.yes_condition, NEW.no_condition, NEW.event_deadline,
          NEW.fallback_condition, NEW.judgement_as_of, NEW.long_delay_days, NEW.delay_handling,
          NEW.scheduled_open_at, NEW.close_at, NEW.scheduled_announcement_at,
          NEW.scheduled_judgement_at, NEW.judgement_time_zone, NEW.rule_version)
         IS DISTINCT FROM
         (OLD.title, OLD.description, OLD.background_links, OLD.yes_explanation,
          OLD.no_explanation, OLD.yes_condition, OLD.no_condition, OLD.event_deadline,
          OLD.fallback_condition, OLD.judgement_as_of, OLD.long_delay_days, OLD.delay_handling,
          OLD.scheduled_open_at, OLD.close_at, OLD.scheduled_announcement_at,
          OLD.scheduled_judgement_at, OLD.judgement_time_zone, OLD.rule_version)
     AND current_setting('buddha.rule_supplement', true) IS DISTINCT FROM OLD.id::text THEN
    RAISE EXCEPTION
      'market % is at rule version %: its rules change by an approved supplement only',
      OLD.id, OLD.rule_version
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER markets_keep_rule_version
  BEFORE UPDATE OF "title", "description", "background_links", "yes_explanation",
    "no_explanation", "yes_condition", "no_condition", "event_deadline", "fallback_condition",
    "judgement_as_of", "long_delay_days", "delay_handling", "scheduled_open_at", "close_at",
    "scheduled_announcement_at", "scheduled_judgement_at", "judgement_time_zone", "rule_version"
  ON "markets"
  FOR EACH ROW EXECUTE FUNCTION markets_keep_rule_version();--> statement-breakpoint
-- The same for a market's sources, which are rows of their own: an INSERT, UPDATE or DELETE of
-- one, for a market with a rule version, needs the setting naming that market. The market is
-- read FOR SHARE, so a write racing the open or an approval waits for its COMMIT and then reads
-- the version it wrote. An UPDATE that changes nothing is no change.
CREATE FUNCTION market_sources_keep_rule_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  targets uuid[];
  target uuid;
  held integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    targets := ARRAY[NEW.market_id];
  ELSIF TG_OP = 'DELETE' THEN
    targets := ARRAY[OLD.market_id];
  ELSIF NEW IS NOT DISTINCT FROM OLD THEN
    RETURN NEW;
  ELSE
    targets := ARRAY[OLD.market_id, NEW.market_id];
  END IF;
  FOREACH target IN ARRAY targets LOOP
    SELECT rule_version INTO held FROM markets WHERE id = target FOR SHARE;
    IF held IS NOT NULL
       AND current_setting('buddha.rule_supplement', true) IS DISTINCT FROM target::text THEN
      RAISE EXCEPTION
        'market % is at rule version %: its sources change by an approved supplement only',
        target, held
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_sources_keep_rule_version
  BEFORE INSERT OR UPDATE OR DELETE ON "market_sources"
  FOR EACH ROW EXECUTE FUNCTION market_sources_keep_rule_version();--> statement-breakpoint
-- A pause is a permanent record: the judging record shows its reason and when it began and
-- ended (#173, #24). The one UPDATE it takes ends a lasting pause, setting the end columns and
-- the review result once.
CREATE FUNCTION market_pauses_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pause % of market % is a permanent record and takes no DELETE', OLD.id,
      OLD.market_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL THEN
    RAISE EXCEPTION 'pause % of market % changes only once, by its end', OLD.id, OLD.market_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.market_id, NEW.reason, NEW.note, NEW.result_published_at, NEW.paused_at,
      NEW.paused_by, NEW.pause_event_id)
     IS DISTINCT FROM
     (OLD.id, OLD.market_id, OLD.reason, OLD.note, OLD.result_published_at, OLD.paused_at,
      OLD.paused_by, OLD.pause_event_id) THEN
    RAISE EXCEPTION 'pause % of market % keeps what its pause recorded', OLD.id, OLD.market_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_pauses_keep_record
  BEFORE UPDATE OR DELETE ON "market_pauses"
  FOR EACH ROW EXECUTE FUNCTION market_pauses_keep_record();--> statement-breakpoint
-- A judgement stays as it was approved: its deadline is fixed when the provisional result is
-- published (#173), the public judging record shows what was judged and on what evidence (#24),
-- and a correction is a new version (#176).
CREATE FUNCTION market_judgements_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'judgement % of market % is a permanent record and takes no %', OLD.version,
    OLD.market_id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_judgements_keep_record
  BEFORE UPDATE OR DELETE ON "market_judgements"
  FOR EACH ROW EXECUTE FUNCTION market_judgements_keep_record();--> statement-breakpoint
-- A 판정 이의 is a permanent record. An UPDATE is one of two things:
-- - a change of status, with what the submission recorded unchanged: a pending dispute to
--   dismissed, accepted, retracted or closed_by_correction, or an accepted one back to pending when
--   the correction registered for it is rejected or retracted (never one the retention emptied);
-- - the retention's, once and only of an ended dispute: `purged_at` set, the links and the
--   reason emptied, every other column as it was.
-- Which disputes a correction closes or reopens is @buddha/db's, in the transaction that moves
-- the version or decides the request: a trigger cannot see the order of those writes.
CREATE FUNCTION market_disputes_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'dispute % of market % is a permanent record and takes no DELETE', OLD.id,
      OLD.market_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL THEN
    IF NEW.links <> '{}' OR NEW.reason <> ''
       OR (NEW.id, NEW.market_id, NEW.judgement_version, NEW.user_id, NEW.status,
           NEW.submitted_at, NEW.decided_by, NEW.decided_at, NEW.decision_reason,
           NEW.retracted_at, NEW.closed_at)
          IS DISTINCT FROM
          (OLD.id, OLD.market_id, OLD.judgement_version, OLD.user_id, OLD.status,
           OLD.submitted_at, OLD.decided_by, OLD.decided_at, OLD.decision_reason,
           OLD.retracted_at, OLD.closed_at) THEN
      RAISE EXCEPTION 'dispute % of market % is emptied by its retention alone: its links and its reason, nothing else',
        OLD.id, OLD.market_id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.purged_at IS DISTINCT FROM OLD.purged_at
     OR NOT ((OLD.status = 'pending'
              AND NEW.status IN ('dismissed', 'accepted', 'retracted', 'closed_by_correction'))
             OR (OLD.status = 'accepted' AND NEW.status = 'pending' AND OLD.purged_at IS NULL)) THEN
    RAISE EXCEPTION 'dispute % of market % moves only from pending to dismissed, accepted, retracted or closed_by_correction, or from accepted back to pending',
      OLD.id, OLD.market_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.market_id, NEW.judgement_version, NEW.user_id, NEW.links, NEW.reason,
      NEW.submitted_at)
     IS DISTINCT FROM
     (OLD.id, OLD.market_id, OLD.judgement_version, OLD.user_id, OLD.links, OLD.reason,
      OLD.submitted_at) THEN
    RAISE EXCEPTION 'dispute % of market % keeps what its submission recorded', OLD.id,
      OLD.market_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_disputes_keep_record
  BEFORE UPDATE OR DELETE ON "market_disputes"
  FOR EACH ROW EXECUTE FUNCTION market_disputes_keep_record();--> statement-breakpoint
-- A 판정 지연 기록 stays as it was written (#142): a change is a new record, none is withdrawn, and
-- the earlier ones stay as its history.
CREATE FUNCTION market_judgement_delays_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'judgement delay % of market % is a permanent record and takes no %', OLD.id,
    OLD.market_id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_judgement_delays_keep_record
  BEFORE UPDATE OR DELETE ON "market_judgement_delays"
  FOR EACH ROW EXECUTE FUNCTION market_judgement_delays_keep_record();--> statement-breakpoint
CREATE FUNCTION market_conflict_declarations_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP<>'INSERT' THEN
    RAISE EXCEPTION 'a market conflict declaration is permanent' USING ERRCODE='integrity_constraint_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
  IF NOT EXISTS (SELECT 1 FROM profiles p WHERE p.user_id=NEW.user_id AND p.role='admin')
    OR NOT EXISTS (SELECT 1 FROM admin_actions a WHERE a.id=NEW.admin_action_id
      AND a.admin_id=NEW.user_id AND a.type='market_conflict_declare'
      AND a.target_type='market' AND a.target_id=NEW.market_id::text
      AND a.created_at=NEW.declared_at AND a.payload->>'reason'=NEW.reason) THEN
    RAISE EXCEPTION 'a declaration needs its current administrator and matching audit record' USING ERRCODE='integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_conflict_declarations_check BEFORE INSERT OR UPDATE OR DELETE ON market_conflict_declarations
FOR EACH ROW EXECUTE FUNCTION market_conflict_declarations_check();--> statement-breakpoint
CREATE FUNCTION orders_refuse_revoked_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE revoked_at timestamptz;
market_created_at timestamptz;
owner_role text;
BEGIN
  -- Match the intake's profile lock: a role change cannot race this INSERT's eligibility.
  SELECT role INTO owner_role FROM profiles WHERE user_id=NEW.user_id FOR SHARE;
  -- The older BEFORE INSERT admin guard can have read 'user' before this lock waited for a
  -- grant. Re-check the row obtained after that wait, including rejected-order inserts.
  IF owner_role='admin' THEN
    RAISE EXCEPTION 'account % holds the admin role: it takes no order',NEW.user_id
      USING ERRCODE='integrity_constraint_violation',CONSTRAINT=TG_NAME;
  END IF;
  SELECT created_at INTO revoked_at FROM admin_actions
    WHERE type='admin_revoke' AND target_type='user' AND target_id=NEW.user_id
    ORDER BY created_at DESC,id DESC LIMIT 1;
  IF revoked_at IS NOT NULL AND NEW.status<>'rejected' THEN
    SELECT created_at INTO market_created_at FROM markets WHERE id=NEW.market_id;
    IF market_created_at<=revoked_at THEN
      RAISE EXCEPTION 'account % cannot trade a market created before or at its admin revocation',NEW.user_id
        USING ERRCODE='integrity_constraint_violation',CONSTRAINT=TG_NAME;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_refuse_revoked_owner BEFORE INSERT ON orders
FOR EACH ROW EXECUTE FUNCTION orders_refuse_revoked_owner();--> statement-breakpoint
CREATE FUNCTION market_judgement_incidents_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'judgement incident % is a permanent record and takes no %', OLD.id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_judgement_incidents_keep_record
  BEFORE UPDATE OR DELETE ON "market_judgement_incidents"
  FOR EACH ROW EXECUTE FUNCTION market_judgement_incidents_keep_record();--> statement-breakpoint
-- A 판정 오류 사건 is its approved request's, on its paid market:
-- - it is written by the transaction that confirms it (`applied_txid`);
-- - the market is SETTLED, as 오류 확인 comes only after the payout (#144), and the row names its
--   current judgement version and its result as the original;
-- - the request is an approved `market_judgement_incident` of this market. Its requester and
--   requested_at are the row's registrant and registered_at, its decider and decided_at the
--   confirmer and confirmed_at, its reason the description, and its frozen payload the version,
--   the two results and the evidence.
-- Neither admin's role is checked: the approval engine holds the decider's, and a registrant
-- who has lost the role since would otherwise turn a confirmation into an integrity error.
CREATE FUNCTION market_judgement_incidents_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  m markets%ROWTYPE;
  approval approval_requests%ROWTYPE;
  evidence jsonb;
BEGIN
  IF NEW.applied_txid IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'judgement incident % is written by the transaction that confirms it', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  SELECT * INTO m FROM markets WHERE id = NEW.market_id;
  IF m.id IS NULL OR m.status::text <> 'settled' THEN
    RAISE EXCEPTION 'judgement incident % is confirmed on a settled market alone', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF m.judgement_version IS DISTINCT FROM NEW.judgement_version
    OR m.resolved_result IS DISTINCT FROM NEW.original_result THEN
    RAISE EXCEPTION 'judgement incident % names the market''s paid version and its result', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  SELECT * INTO approval FROM approval_requests WHERE id = NEW.approval_id;
  IF approval.id IS NULL OR approval.kind <> 'market_judgement_incident'
    OR approval.status::text <> 'approved'
    OR approval.target_type IS DISTINCT FROM 'market'
    OR approval.target_id IS DISTINCT FROM NEW.market_id::text
    OR approval.requested_by IS DISTINCT FROM NEW.registered_by
    OR approval.requested_at IS DISTINCT FROM NEW.registered_at
    OR approval.decided_by IS DISTINCT FROM NEW.confirmed_by
    OR approval.decided_at IS DISTINCT FROM NEW.confirmed_at
    OR approval.request_reason IS DISTINCT FROM NEW.description THEN
    RAISE EXCEPTION 'judgement incident % needs its approved market_judgement_incident request', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  evidence := approval.payload -> 'evidence';
  IF jsonb_typeof(evidence -> 'links') IS DISTINCT FROM 'array'
    OR jsonb_typeof(evidence -> 'collectedAt') IS DISTINCT FROM 'string' THEN
    RAISE EXCEPTION 'judgement incident % is the registration its request froze', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF approval.payload ->> 'judgementVersion' IS DISTINCT FROM NEW.judgement_version::text
    OR approval.payload ->> 'originalResult' IS DISTINCT FROM NEW.original_result::text
    OR approval.payload ->> 'correctedResult' IS DISTINCT FROM NEW.corrected_result::text
    OR ARRAY(SELECT jsonb_array_elements_text(evidence -> 'links')) IS DISTINCT FROM NEW.evidence_links
    OR (evidence ->> 'collectedAt')::timestamp (3) with time zone
      IS DISTINCT FROM NEW.evidence_collected_at THEN
    RAISE EXCEPTION 'judgement incident % is the registration its request froze', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_judgement_incidents_check
  BEFORE INSERT ON "market_judgement_incidents"
  FOR EACH ROW EXECUTE FUNCTION market_judgement_incidents_check();--> statement-breakpoint
-- An approved incident request commits only with its incident, written by the deciding
-- transaction: 오류 확인 and its permanent record are one fact. Deferred: the row is written after
-- the decision.
CREATE FUNCTION approval_requests_incident_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM market_judgement_incidents i
    WHERE i.approval_id = NEW.id AND i.applied_txid = pg_current_xact_id()::text
  ) THEN
    RAISE EXCEPTION 'judgement incident request % is approved only with its incident, written by the same transaction', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER approval_requests_incident_record
  AFTER UPDATE ON "approval_requests"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.kind = 'market_judgement_incident' AND OLD.status::text = 'pending'
    AND NEW.status::text = 'approved')
  EXECUTE FUNCTION approval_requests_incident_record();--> statement-breakpoint
-- What a correction owes one account in one market (#144): what the corrected result would have
-- paid on its settlement records, YES and NO together, less what they paid. It is negative when
-- the paid result over-paid the account, and 0 with no record. The per-contract payout is the
-- CASE of `position_settlements_payout_check` with the corrected result in place of the paid
-- one. `judgementCompensationOwed` in @buddha/shared is the same rule, and the db tests hold
-- the two equal.
CREATE FUNCTION judgement_compensation_owed(p_market uuid, p_corrected market_result, p_user text)
RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT coalesce(sum(ps.qty::bigint * CASE WHEN p_corrected = 'VOID' THEN 50 WHEN p_corrected::text = ps.outcome::text THEN 100 ELSE 0 END - ps.payout_coin), 0)::bigint
  FROM position_settlements ps
  WHERE ps.market_id = p_market AND ps.user_id = p_user;
$$;--> statement-breakpoint
CREATE FUNCTION judgement_compensations_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'judgement compensation % is a permanent record and takes no %', OLD.id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER judgement_compensations_keep_record
  BEFORE UPDATE OR DELETE ON "judgement_compensations"
  FOR EACH ROW EXECUTE FUNCTION judgement_compensations_keep_record();--> statement-breakpoint
-- A 판정 오류 보상 is its approved request's:
-- - it is written by the transaction that approves the request (`applied_txid`);
-- - the request is an approved `market_judgement_compensation` of this market. Its requester,
--   decider and decided_at are the row's, and its frozen payload names this incident, this
--   account with this amount and this members' reason;
-- - the incident is confirmed on this market and its corrected result is the payload's;
-- - the account is a person's, the amount is what its settlement records owe it now
--   (`judgement_compensation_owed`), and the row is `closed` ('탈퇴로 지급 못 함') exactly when the
--   account is. Its profile is read FOR KEY SHARE, so a closure in flight is waited for, and an
--   account without a profile is no open one;
-- - the market is not ledger-held (as `ledgerHeldMarketSql` in @buddha/db reads it), since the
--   amount is computed from its settlement records.
-- Neither admin's role is checked, as for an incident. Fires before
-- `judgement_compensations_own_entry` (by name).
CREATE FUNCTION judgement_compensations_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  approval approval_requests%ROWTYPE;
  incident market_judgement_incidents%ROWTYPE;
  closed boolean;
BEGIN
  IF NEW.applied_txid IS DISTINCT FROM pg_current_xact_id()::text THEN
    RAISE EXCEPTION 'judgement compensation % is written by the transaction that approves it', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  SELECT * INTO approval FROM approval_requests WHERE id = NEW.approval_id;
  IF approval.id IS NULL OR approval.kind <> 'market_judgement_compensation'
    OR approval.status::text <> 'approved'
    OR approval.target_type IS DISTINCT FROM 'market'
    OR approval.target_id IS DISTINCT FROM NEW.market_id::text
    OR approval.requested_by IS DISTINCT FROM NEW.requested_by
    OR approval.decided_by IS DISTINCT FROM NEW.approved_by
    OR approval.decided_at IS DISTINCT FROM NEW.created_at
    OR approval.payload ->> 'incidentId' IS DISTINCT FROM NEW.incident_id::text
    OR approval.payload ->> 'userReason' IS DISTINCT FROM NEW.user_reason
    OR jsonb_typeof(approval.payload -> 'recipients') IS DISTINCT FROM 'array'
    OR NOT (approval.payload -> 'recipients') @> jsonb_build_array(jsonb_build_object(
      'userId', NEW.user_id, 'amountCoin', NEW.amount_coin::text)) THEN
    RAISE EXCEPTION 'judgement compensation % needs its approved market_judgement_compensation request listing it', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  SELECT * INTO incident FROM market_judgement_incidents WHERE id = NEW.incident_id;
  IF incident.id IS NULL OR incident.market_id IS DISTINCT FROM NEW.market_id
    OR approval.payload ->> 'correctedResult' IS DISTINCT FROM incident.corrected_result::text THEN
    RAISE EXCEPTION 'judgement compensation % names its market''s confirmed incident', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NOT is_human_account(NEW.user_id) THEN
    RAISE EXCEPTION 'account % is not a person''s: it takes no judgement compensation', NEW.user_id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.amount_coin IS DISTINCT FROM
      judgement_compensation_owed(NEW.market_id, incident.corrected_result, NEW.user_id) THEN
    RAISE EXCEPTION 'judgement compensation % is not what the settlement records owe its account', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  SELECT p.closed_at IS NOT NULL INTO closed FROM profiles p
    WHERE p.user_id = NEW.user_id FOR KEY SHARE;
  IF (NEW.outcome = 'closed') IS DISTINCT FROM coalesce(closed, true) THEN
    RAISE EXCEPTION 'judgement compensation % is closed exactly when its account is', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF EXISTS (SELECT 1 FROM reconciliation_holds h
      WHERE h.market_id = NEW.market_id AND h.recovered_at IS NULL)
    OR EXISTS (SELECT 1 FROM market_pauses p
      WHERE p.market_id = NEW.market_id AND p.reason = 'ledger_failure'
        AND (p.ended_at IS NULL OR p.end_kind = 'closed_at_close')
        AND NOT EXISTS (SELECT 1 FROM reconciliation_recoveries r WHERE r.pause_id = p.id)) THEN
    RAISE EXCEPTION 'judgement compensation % waits while its market is ledger-held', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER judgement_compensations_check
  BEFORE INSERT ON "judgement_compensations"
  FOR EACH ROW EXECUTE FUNCTION judgement_compensations_check();--> statement-breakpoint
-- A `paid` row is its own JUDGEMENT_COMPENSATION entry's. The entry it names refers to this
-- row, is keyed by the request and the account (`ledgerKeys.judgementCompensation`), mints this
-- amount into this account's user ledger account, names this market and carries this row's
-- instant. So no row can claim another account's, market's or type's entry, and the UNIQUE
-- `ledger_entry_id` lets an entry back one row only. A `closed` row names none (the outcome
-- CHECK).
CREATE FUNCTION judgement_compensations_own_entry() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.outcome = 'paid' AND NOT EXISTS (
    SELECT 1 FROM ledger_entries e
    JOIN ledger_accounts a ON a.id = e.to_account_id
    WHERE e.id = NEW.ledger_entry_id
      AND e.type::text = 'JUDGEMENT_COMPENSATION'
      AND e.ref_type = 'judgement_compensation'
      AND e.ref_id = NEW.id::text
      AND e.idempotency_key = NEW.approval_id::text || ':' || NEW.user_id
      AND e.amount_coin = NEW.amount_coin
      AND e.from_account_id IS NULL
      AND a.kind = 'user'
      AND a.owner_id = NEW.user_id
      AND e.market_id = NEW.market_id
      AND e.created_at = NEW.created_at
  ) THEN
    RAISE EXCEPTION 'judgement compensation % is paid only with its own JUDGEMENT_COMPENSATION ledger entry', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER judgement_compensations_own_entry
  BEFORE INSERT ON "judgement_compensations"
  FOR EACH ROW EXECUTE FUNCTION judgement_compensations_own_entry();--> statement-breakpoint
-- And a JUDGEMENT_COMPENSATION entry commits only with its row, the one it refers to: no Coin
-- is compensated without an approved request's record of it. Deferred: the row names the
-- entry's id, so it is inserted after it.
CREATE FUNCTION ledger_entries_judgement_compensation_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT (NEW.type::text = 'JUDGEMENT_COMPENSATION' AND NEW.ref_type = 'judgement_compensation'
    AND EXISTS (
      SELECT 1 FROM judgement_compensations c
      WHERE c.ledger_entry_id = NEW.id AND c.id::text = NEW.ref_id
    )) THEN
    RAISE EXCEPTION 'ledger entry % is a judgement compensation only as its judgement_compensations row''s own', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_judgement_compensation_record
  AFTER INSERT ON "ledger_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.type::text = 'JUDGEMENT_COMPENSATION' OR NEW.ref_type = 'judgement_compensation')
  EXECUTE FUNCTION ledger_entries_judgement_compensation_record();--> statement-breakpoint
-- An approved compensation request commits only with one row per listed account, all written by
-- the deciding transaction and their amounts summing to its frozen total, `paid` and `closed`
-- alike. A missing, extra or later row refuses the whole approval. Each row's own trigger has
-- put it on the list with its amount and UNIQUE (incident_id, user_id) keeps an account once,
-- so the count and the sum close the list.
CREATE FUNCTION approval_requests_compensation_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  rows_written bigint;
  total numeric;
  later bigint;
BEGIN
  SELECT count(*), coalesce(sum(c.amount_coin), 0),
    count(*) FILTER (WHERE c.applied_txid IS DISTINCT FROM pg_current_xact_id()::text)
    INTO rows_written, total, later
    FROM judgement_compensations c WHERE c.approval_id = NEW.id;
  IF jsonb_typeof(NEW.payload -> 'recipients') IS DISTINCT FROM 'array'
    OR rows_written IS DISTINCT FROM (CASE WHEN jsonb_typeof(NEW.payload -> 'recipients') = 'array'
      THEN jsonb_array_length(NEW.payload -> 'recipients')::bigint END)
    OR total::text IS DISTINCT FROM NEW.payload ->> 'totalCoin'
    OR later <> 0 THEN
    RAISE EXCEPTION 'judgement compensation request % is approved only with a record of each listed account, written by the same transaction', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER approval_requests_compensation_record
  AFTER UPDATE ON "approval_requests"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.kind = 'market_judgement_compensation' AND OLD.status::text = 'pending'
    AND NEW.status::text = 'approved')
  EXECUTE FUNCTION approval_requests_compensation_record();--> statement-breakpoint
-- The 내용 버전 goes one up per edit, on a draft or a market in REVIEW only (ADR-0226). A SCHEDULED
-- market is never edited in place: the API first releases its approval, SCHEDULED to REVIEW, in
-- the edit's transaction. A write of the same value is no change.
CREATE FUNCTION markets_keep_content_version() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.content_version IS DISTINCT FROM OLD.content_version
     AND (OLD.status NOT IN ('draft', 'review')
          OR NEW.content_version <> OLD.content_version + 1) THEN
    RAISE EXCEPTION
      'market % is a % at content version %: the version goes one up, on a draft or in review only',
      OLD.id, OLD.status, OLD.content_version
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER markets_keep_content_version
  BEFORE UPDATE OF "content_version" ON "markets"
  FOR EACH ROW EXECUTE FUNCTION markets_keep_content_version();--> statement-breakpoint
-- A 담당 관리자 holds the admin role when named (ADR-0222). A write of the same value, or of null,
-- names nobody, so a role lost afterwards leaves the market as it is. The search path is fixed
-- and the table named by its schema, so a session's temporary `profiles` cannot stand in for
-- the real one.
CREATE FUNCTION markets_assigned_admin_is_admin() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE user_id = NEW.assigned_admin_id AND role = 'admin' AND closed_at IS NULL
  ) THEN
    RAISE EXCEPTION
      'market % names % as its assigned admin: not an admin account',
      NEW.id, NEW.assigned_admin_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER markets_assigned_admin_is_admin_insert
  BEFORE INSERT ON "markets"
  FOR EACH ROW WHEN (NEW.assigned_admin_id IS NOT NULL)
  EXECUTE FUNCTION markets_assigned_admin_is_admin();--> statement-breakpoint
CREATE TRIGGER markets_assigned_admin_is_admin_update
  BEFORE UPDATE OF "assigned_admin_id" ON "markets"
  FOR EACH ROW WHEN (NEW.assigned_admin_id IS NOT NULL
    AND NEW.assigned_admin_id IS DISTINCT FROM OLD.assigned_admin_id)
  EXECUTE FUNCTION markets_assigned_admin_is_admin();--> statement-breakpoint
-- A pause's notices are append-only: the next revision of a lasting pause's notice, by a
-- current admin, confirmed no earlier than the one before (the first: than the pause) and not
-- in the future.
CREATE FUNCTION guard_market_pause_notice() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  started timestamptz;
  prior market_pause_notices%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'pause notices are append-only' USING ERRCODE='23514';
  END IF;
  SELECT paused_at INTO started FROM market_pauses
    WHERE id=NEW.pause_id AND ended_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NOT EXISTS (
    SELECT 1 FROM profiles WHERE user_id=NEW.admin_id AND role='admin' AND closed_at IS NULL FOR SHARE
  ) THEN
    RAISE EXCEPTION 'pause or administrator no longer active' USING ERRCODE='23514';
  END IF;
  SELECT * INTO prior FROM market_pause_notices
    WHERE pause_id=NEW.pause_id ORDER BY revision DESC LIMIT 1;
  IF NEW.revision<>coalesce(prior.revision,0)+1 OR NEW.confirmed_at<coalesce(prior.confirmed_at,started)
     OR NEW.confirmed_at>clock_timestamp()::timestamptz(3) THEN
    RAISE EXCEPTION 'invalid pause notice sequence' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER guard_market_pause_notice BEFORE INSERT OR UPDATE OR DELETE ON market_pause_notices
  FOR EACH ROW EXECUTE FUNCTION guard_market_pause_notice();--> statement-breakpoint
CREATE FUNCTION check_market_pause_notice_action() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM market_pauses p JOIN admin_actions a
      ON a.target_type='market' AND a.target_id=p.market_id::text
     AND a.admin_id=NEW.admin_id AND a.created_at=NEW.confirmed_at
     AND a.payload->>'pauseId'=p.id::text AND a.payload->>'note'=NEW.note
     AND (a.payload->>'nextNoticeAt')::timestamptz=NEW.next_notice_at
    WHERE p.id=NEW.pause_id AND market_maker_control_current_write(a.xmin) AND (
      (a.type='market_pause' AND NEW.revision=1 AND p.paused_by=NEW.admin_id
       AND p.paused_at=NEW.confirmed_at AND p.note=NEW.note
       AND market_maker_control_current_write(p.xmin))
      OR (a.type='market_pause_notice' AND a.payload->>'revision'=NEW.revision::text)
    )
  ) THEN
    RAISE EXCEPTION 'missing matching pause notice action' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_market_pause_notice_action AFTER INSERT ON market_pause_notices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_market_pause_notice_action();
