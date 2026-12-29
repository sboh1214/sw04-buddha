-- Account guards: the rows a new account is made with, release settings, approval requests,
-- start grants, nicknames, restrictions, closure and the operating accounts.
--
-- In every guard file: a rule holds whoever writes (buddha_app, buddha_migrate, a script). A
-- trigger function runs as the invoker unless it says SECURITY DEFINER. TRUNCATE, which the
-- wipe (wipe.ts) uses, fires no row trigger. Where a function fixes its search path, pg_temp
-- comes last: a session's pg_temp is otherwise searched first for a relation, and PUBLIC may
-- create temporary tables.

-- A person's account is made with its profile, its user ledger account (whose `balances` row
-- `ledger_accounts_open_balance` opens at 0) and its notification inbox, all in the transaction
-- that inserts the user row. It has to live here: every sign-up path goes through this INSERT,
-- and better-auth's after-create hook runs after the commit (ADR-0019). If it raises, the user
-- row is rolled back too and better-auth answers FAILED_TO_CREATE_USER.
-- The auto nickname is 'user_' + four characters (ADR-0052). Each candidate is locked and
-- skipped while held, a taken one is retried, ten at most. No Coin is granted (ADR-0069): the
-- start Coin comes from start_grants. An operating account gets none of these rows; the 운영
-- 마켓메이커's Coin is in each market's 마켓메이커 자금 (ADR-0107 결정 2).
CREATE FUNCTION create_profile_for_user() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  -- 32 unambiguous upper-case letters and digits (no 0/O/1/I): 32^4 = 1,048,576 suffixes.
  alphabet CONSTANT text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  candidate text;
  i integer;
  attempt integer := 0;
BEGIN
  IF NOT is_human_account_type(NEW.account_type) THEN
    RETURN NEW;
  END IF;
  LOOP
    attempt := attempt + 1;
    candidate := 'user_';
    FOR i IN 1..4 LOOP
      candidate := candidate || substr(alphabet, 1 + floor(random() * 32)::integer, 1);
    END LOOP;
    PERFORM lock_nickname(candidate);
    IF NOT nickname_held(candidate, NEW.id) THEN
      BEGIN
        INSERT INTO profiles (user_id, nickname) VALUES (NEW.id, candidate);
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        IF attempt >= 10 THEN RAISE; END IF;
      END;
    END IF;
    IF attempt >= 10 THEN
      RAISE EXCEPTION 'no free auto nickname for % after % candidates', NEW.id, attempt
        USING ERRCODE = 'unique_violation';
    END IF;
  END LOOP;
  INSERT INTO ledger_accounts (kind, owner_id) VALUES ('user', NEW.id);
  INSERT INTO notification_inboxes (user_id) VALUES (NEW.id);
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER user_after_insert
  AFTER INSERT ON "user"
  FOR EACH ROW EXECUTE FUNCTION create_profile_for_user();--> statement-breakpoint
-- A release setting's value never changes without its record. The transaction must hold the
-- matching `release_setting_change` admin action: the key as target and as payload `key`, the
-- actor, the instant, the new state as payload `after`, the replaced one as `before` (for an
-- INSERT the value in force without a row, or undecided with no value) and a `reason` of 1 to
-- RELEASE_SETTING_REASON_MAX_LENGTH (500) characters, trimmed as JavaScript does and counted in
-- code points as zod does. So the change log, which reads each record as
-- releaseSettingChangePayloadSchema (@buddha/shared), can never misreport or fail on one.
-- Deferred: the two INSERTs come in either order.
-- An UPDATE keeps the key, as a rename would leave the registered key undecided and split its
-- history, and moves updated_at forward, so that no older record can be replayed.
CREATE FUNCTION release_settings_require_change_record() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  -- A key with no row is undecided, and the record of its first write says so.
  replaced jsonb := '{"status": "undecided", "value": null}'::jsonb;
  -- Except these, which hold a value as approved from the start: `inForceUnset` in
  -- RELEASE_SETTINGS (@buddha/shared). release-settings.test.ts compares the two.
  in_force constant jsonb := '{"claude.enabled": true, "claude.model": "claude-opus-5-5",
    "claude.daily_usd": 5, "claude.monthly_usd": 150, "claude.daily_draft_limit": 10}'::jsonb;
  -- What JavaScript's String.prototype.trim strips (its white space and line terminators), as
  -- the API's reason schema trims (z.string().trim()) before it counts.
  js_trimmed constant text := E'\t\n\u000b\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005'
    || E'\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    replaced := jsonb_build_object('status', OLD.status::text, 'value', OLD.value);
  ELSIF in_force ? NEW.key::text THEN
    replaced := jsonb_build_object('status', 'approved', 'value', in_force -> NEW.key::text);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.key <> OLD.key THEN
    RAISE EXCEPTION 'release setting % cannot be renamed to %: a key is never changed or removed',
      OLD.key, NEW.key
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.updated_at <= OLD.updated_at THEN
    RAISE EXCEPTION 'release setting % was written at %, not after its last change at %',
      NEW.key, NEW.updated_at, OLD.updated_at
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM admin_actions a
           CROSS JOIN LATERAL (
             SELECT btrim(a.payload ->> 'reason', js_trimmed) AS trimmed
           ) reason
     WHERE a.type = 'release_setting_change'
       AND a.created_at = NEW.updated_at
       AND a.target_type = 'release_setting'
       AND a.target_id = NEW.key
       -- As JSON: a string, so a key that spells a JSON literal (`true`) is not met by one.
       AND a.payload -> 'key' = to_jsonb(NEW.key::text)
       AND a.admin_id = NEW.updated_by
       AND a.payload -> 'after' = jsonb_build_object('status', NEW.status::text, 'value', NEW.value)
       AND a.payload -> 'before' = replaced
       AND jsonb_typeof(a.payload -> 'reason') = 'string'
       -- char_length counts code points, as zod's min and max do on a string.
       AND char_length(reason.trimmed) BETWEEN 1 AND 500
  ) THEN
    RAISE EXCEPTION 'release setting % was written without its release_setting_change record', NEW.key
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER release_settings_change_recorded
  AFTER INSERT OR UPDATE ON "release_settings"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION release_settings_require_change_record();--> statement-breakpoint
-- A request is written once and decided once, by an admin: its request columns never change,
-- and a decided row never changes at all. The CHECKs tie the decision columns to the status.
-- The decider's profile is read under the
-- shared admin-roles lock (the statement trigger below) and FOR SHARE, so neither a grant or
-- revoke nor a role write that skips the lock can change it before the decision commits. A null
-- decider is left to the CHECKs.
CREATE FUNCTION approval_requests_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'approval request % was decided (%) and cannot change', OLD.id, OLD.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.kind, NEW.target_type, NEW.target_id, NEW.payload, NEW.requested_by,
      NEW.request_reason, NEW.requested_at)
     IS DISTINCT FROM
     (OLD.id, OLD.kind, OLD.target_type, OLD.target_id, OLD.payload, OLD.requested_by,
      OLD.request_reason, OLD.requested_at) THEN
    RAISE EXCEPTION 'approval request % cannot change what was requested', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> 'pending' AND NEW.decided_by IS NOT NULL THEN
    PERFORM FROM "profiles" WHERE "user_id" = NEW.decided_by AND "role" = 'admin' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'approval request % must be decided by an admin, and % is not one',
        OLD.id, NEW.decided_by
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER approval_requests_keep_record
  BEFORE UPDATE ON "approval_requests"
  FOR EACH ROW EXECUTE FUNCTION approval_requests_keep_record();--> statement-breakpoint
-- Every UPDATE of a request takes the admin-roles lock shared (the key of lockAdminRoles in
-- packages/db tx-helpers.ts) before it locks any row. That is ApprovalService's order, so the
-- two cannot deadlock, and a grant or revoke in flight is waited for.
CREATE FUNCTION approval_requests_lock_admin_roles() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER approval_requests_lock_admin_roles
  BEFORE UPDATE ON "approval_requests"
  FOR EACH STATEMENT EXECUTE FUNCTION approval_requests_lock_admin_roles();--> statement-breakpoint
-- A request starts pending, with no decision. The CHECKs would accept a row inserted decided
-- already, but a decision must come as the one UPDATE that `approval_requests_keep_record`
-- checks.
CREATE FUNCTION approval_requests_start_pending() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status <> 'pending' OR NEW.decided_by IS NOT NULL OR NEW.decision_reason IS NOT NULL
     OR NEW.decided_at IS NOT NULL THEN
    RAISE EXCEPTION 'approval request % must be inserted pending, with no decision', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER approval_requests_start_pending
  BEFORE INSERT ON "approval_requests"
  FOR EACH ROW EXECUTE FUNCTION approval_requests_start_pending();--> statement-breakpoint
-- A grant is recorded pending, with nothing paid or cancelled. A row inserted paid would skip
-- the ledger check of `start_grants_keep_record`, and one inserted cancelled would bar the
-- account from ever being granted (one row per account).
CREATE FUNCTION start_grants_start_pending() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.amount_coin IS NOT NULL OR NEW.ledger_entry_id IS NOT NULL
     OR NEW.granted_at IS NOT NULL OR NEW.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'start grant % must be inserted pending, with nothing paid or cancelled', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER start_grants_start_pending
  BEFORE INSERT ON "start_grants"
  FOR EACH ROW EXECUTE FUNCTION start_grants_start_pending();--> statement-breakpoint
-- The only changes a grant takes are pending to granted, and pending to cancelled when the
-- account withdraws while its grant still waits (cancelStartGrant). The account and the
-- recording time never change, and neither does a paid or cancelled grant. A grant is paid only
-- by its own START_GRANT entry: a mint of the same amount into its account's user ledger
-- account, referring to the grant. Paid and cancelled at once is refused by the settled CHECK.
CREATE FUNCTION start_grants_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'start grant %: its account and recording time never change', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.granted_at IS NOT NULL THEN
    RAISE EXCEPTION 'start grant % was paid at %: a paid grant never changes', OLD.id,
      OLD.granted_at
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'start grant % was cancelled at %: a cancelled grant never changes', OLD.id,
      OLD.cancelled_at
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.granted_at IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.to_account_id
    WHERE e.id = NEW.ledger_entry_id
      AND e.from_account_id IS NULL
      AND a.kind = 'user'
      AND a.owner_id = NEW.user_id
      AND e.type = 'START_GRANT'
      AND e.amount_coin = NEW.amount_coin
      AND e.ref_type = 'start_grant'
      AND e.ref_id = NEW.id::text
  ) THEN
    RAISE EXCEPTION 'start grant % is paid only by its own START_GRANT ledger entry', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER start_grants_keep_record
  BEFORE UPDATE ON "start_grants"
  FOR EACH ROW EXECUTE FUNCTION start_grants_keep_record();--> statement-breakpoint
-- A cancelled grant frees every number it held at the instant of the cancellation: nothing was
-- paid, so the next account that verifies the number can get the start Coin. The rows stay,
-- released, as history.
CREATE FUNCTION start_grants_release_numbers() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE start_grant_numbers SET released_at = NEW.cancelled_at
  WHERE grant_id = NEW.id AND released_at IS NULL;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER start_grants_release_numbers
  AFTER UPDATE OF cancelled_at ON "start_grants"
  FOR EACH ROW WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL)
  EXECUTE FUNCTION start_grants_release_numbers();--> statement-breakpoint
-- A grant holds its own number, the 'grant' row of start_grant_numbers, by the end of the
-- transaction that records it. Without it the number would not count as having received the
-- start Coin. Deferred: the two inserts come in either order.
CREATE FUNCTION start_grants_hold_number() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM start_grant_numbers n WHERE n.grant_id = NEW.id AND n.source = 'grant'
  ) THEN
    RAISE EXCEPTION 'start grant % was recorded without its number', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER start_grants_hold_number
  AFTER INSERT ON "start_grants"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION start_grants_hold_number();--> statement-breakpoint
-- A number is recorded held, never released already, and never for a cancelled grant, whose
-- numbers are free. It is the grant's own or one an operator adds later (docs/OPERATIONS.md).
-- FOR SHARE on the grant: a cancellation in flight is waited for, and a later one releases this
-- row with the rest.
CREATE FUNCTION start_grant_numbers_start_held() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cancelled timestamptz;
BEGIN
  IF NEW.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'a number of start grant % must be inserted held, not released', NEW.grant_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT g.cancelled_at INTO cancelled FROM start_grants g WHERE g.id = NEW.grant_id FOR SHARE;
  IF cancelled IS NOT NULL THEN
    RAISE EXCEPTION 'start grant % was cancelled at %: it records no number', NEW.grant_id,
      cancelled
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER start_grant_numbers_start_held
  BEFORE INSERT ON "start_grant_numbers"
  FOR EACH ROW EXECUTE FUNCTION start_grant_numbers_start_held();--> statement-breakpoint
-- The only change a number's row takes is its release, at the instant of its grant's
-- cancellation. The number, the grant, the source and the recording time never change, nor does
-- a released row.
CREATE FUNCTION start_grant_numbers_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  cancelled timestamptz;
BEGIN
  IF NEW.phone_hash <> OLD.phone_hash OR NEW.grant_id <> OLD.grant_id
     OR NEW.source <> OLD.source OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a number of start grant %: its number, grant, source and recording time never change',
      OLD.grant_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.released_at IS NOT NULL THEN
    RAISE EXCEPTION 'a number of start grant % was released at %: a released number never changes',
      OLD.grant_id, OLD.released_at
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.released_at IS NOT NULL THEN
    SELECT g.cancelled_at INTO cancelled FROM start_grants g WHERE g.id = NEW.grant_id;
    IF cancelled IS NULL OR NEW.released_at <> cancelled THEN
      RAISE EXCEPTION 'a number of start grant % is released only by the grant''s cancellation',
        OLD.grant_id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER start_grant_numbers_keep_record
  BEFORE UPDATE ON "start_grant_numbers"
  FOR EACH ROW EXECUTE FUNCTION start_grant_numbers_keep_record();--> statement-breakpoint
-- The one lock on a nickname, ignoring case, held to the commit by everything that takes or
-- gives one up: a change locks both nicknames (in key order), the auto nickname's generator
-- each candidate. So no nickname is taken while another transaction is recording its hold. The
-- two-key form keeps it apart from the single-key advisory locks (markets, admin roles).
CREATE FUNCTION lock_nickname(nickname text) RETURNS void
LANGUAGE sql AS $$
  SELECT pg_advisory_xact_lock(hashtext('buddha:nickname'), hashtext(lower(nickname)));
$$;--> statement-breakpoint
-- Whether `candidate` is held from `for_user` (#57): another account, or one that has
-- withdrawn, gave it up less than 30 days ago (NICKNAME_HOLD_DAYS in @buddha/shared), ignoring
-- case. Read under lock_nickname(candidate) by whoever is about to take it.
CREATE FUNCTION nickname_held(candidate text, for_user text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM nickname_holds h
     WHERE lower(h.nickname) = lower(candidate)
       AND h.released_at > now() - interval '30 days'
       AND h.user_id IS DISTINCT FROM for_user
  );
$$;--> statement-breakpoint
-- A profile is created open, and a closed one never changes again: there is no restoration
-- (#57). Closing is one UPDATE that sets closed_at and empties the nickname, the 소개 and the
-- image together (profiles_closed_check).
CREATE FUNCTION profiles_keep_closed() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'profile % must be created open', NEW.user_id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'account % was closed at %: its profile never changes again', OLD.user_id,
      OLD.closed_at
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER profiles_keep_closed
  BEFORE INSERT OR UPDATE ON "profiles"
  FOR EACH ROW EXECUTE FUNCTION profiles_keep_closed();--> statement-breakpoint
-- At the commit that closes an account, nothing that identifies it is left (#57, #37):
-- - no session, sign-in method or password-reset token (which would give it a password again);
-- - no verified number (the code-send records stay, ADR-0070), watchlist, search history,
--   interest category, notification inbox, time zone or nickname hold naming it;
-- - every watch ended by an unwatch event, as the watch history is kept for metrics (ADR-0064);
-- - 0 Coin, in its buckets and in its ledger's total: an account whose balance has left its
--   ledger closes only after a 대사 정정 (ADR-0086);
-- - the placeholder address `closed_<id>@` + NO_EMAIL_DOMAIN of @buddha/shared
--   (`closedAccountEmail`), an empty name and no photo, so the real address is free for a new
--   sign-up.
-- Deferred: the closure deletes and writes in any order. The ledger, orders, fills, positions,
-- watch events, consent records, posts, comments, likes, reports and actions are kept.
CREATE FUNCTION profiles_closed_completely() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  kept text;
BEGIN
  SELECT CASE
    WHEN EXISTS (SELECT FROM "session" WHERE "user_id" = NEW.user_id) THEN 'a session'
    WHEN EXISTS (SELECT FROM "account" WHERE "user_id" = NEW.user_id) THEN 'a sign-in method'
    WHEN EXISTS (SELECT FROM "verification"
                  WHERE "identifier" LIKE 'reset-password:%' AND "value" = NEW.user_id)
      THEN 'a password reset'
    WHEN EXISTS (SELECT FROM "phone_verifications" WHERE "user_id" = NEW.user_id)
      THEN 'its verified number'
    WHEN EXISTS (SELECT FROM "market_watches" WHERE "user_id" = NEW.user_id) THEN 'its watchlist'
    WHEN EXISTS (SELECT FROM "market_searches" WHERE "user_id" = NEW.user_id)
      THEN 'its search history'
    WHEN EXISTS (SELECT FROM "notification_inboxes" WHERE "user_id" = NEW.user_id)
      THEN 'its notifications'
    WHEN EXISTS (SELECT FROM "profile_interest_categories" WHERE "user_id" = NEW.user_id)
      THEN 'its interest categories'
    WHEN EXISTS (SELECT FROM "nickname_holds" WHERE "user_id" = NEW.user_id)
      THEN 'a nickname hold of its own'
    WHEN NEW.time_zone IS NOT NULL THEN 'its time zone'
    WHEN EXISTS (SELECT FROM "market_watch_events" e
                  WHERE e."user_id" = NEW.user_id AND e."action" = 'watch'
                    AND NOT EXISTS (SELECT FROM "market_watch_events" l
                                     WHERE l."user_id" = e."user_id"
                                       AND l."market_id" = e."market_id" AND l."id" > e."id"))
      THEN 'a watch with no unwatch event'
    WHEN EXISTS (SELECT FROM "balances"
                  WHERE "user_id" = NEW.user_id
                    AND ("available_coin" <> 0 OR "locked_coin" <> 0 OR "ledger_coin" <> 0))
      THEN 'Coin'
    WHEN NOT EXISTS (SELECT FROM "user"
                      WHERE "id" = NEW.user_id
                        AND "email" = 'closed_' || NEW.user_id || '@noemail.buddha.local'
                        AND "name" = '' AND "image" IS NULL)
      THEN 'its address, name or photo'
  END INTO kept;
  IF kept IS NOT NULL THEN
    RAISE EXCEPTION 'account % was closed keeping %', NEW.user_id, kept
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER profiles_closed_completely
  AFTER UPDATE OF "closed_at" ON "profiles"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD.closed_at IS NULL AND NEW.closed_at IS NOT NULL)
  EXECUTE FUNCTION profiles_closed_completely();--> statement-breakpoint
-- A closed account cannot sign in (#140): it takes no session and no sign-in method, even from
-- a password-reset link sent before the closure. The profile row FOR KEY SHARE waits for a
-- closure in flight, which holds it FOR UPDATE, so a racing sign-in leaves no session behind
-- it.
CREATE FUNCTION refuse_closed_account_sign_in() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  closed timestamptz;
BEGIN
  SELECT "closed_at" INTO closed FROM "profiles" WHERE "user_id" = NEW.user_id FOR KEY SHARE;
  IF closed IS NOT NULL THEN
    RAISE EXCEPTION 'account % was closed at %: it signs in no more', NEW.user_id, closed
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER session_refuse_closed_account
  BEFORE INSERT ON "session"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_sign_in();--> statement-breakpoint
CREATE TRIGGER account_refuse_closed_account
  BEFORE INSERT ON "account"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_sign_in();--> statement-breakpoint
-- Nor does a closed account take a new row of what the closure deletes, from the writers that
-- take no lock the closure holds: a request that passed SessionGuard just before the closure
-- committed reaches its insert after it. The profile row FOR KEY SHARE waits for a closure in
-- flight, so a row written first is removed by the closure's delete, and a later one finds the
-- account closed. Raised with the trigger's name as the constraint, which the API answers as a
-- session that ended (UNAUTHENTICATED).
CREATE FUNCTION refuse_closed_account_rows() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  closed timestamptz;
BEGIN
  SELECT "closed_at" INTO closed FROM "profiles" WHERE "user_id" = NEW.user_id FOR KEY SHARE;
  IF closed IS NOT NULL THEN
    RAISE EXCEPTION 'account % was closed at %: % takes no row of it', NEW.user_id, closed,
      TG_TABLE_NAME
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_watches_open_account
  BEFORE INSERT ON "market_watches"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_rows();--> statement-breakpoint
CREATE TRIGGER market_searches_open_account
  BEFORE INSERT ON "market_searches"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_rows();--> statement-breakpoint
CREATE TRIGGER phone_verifications_open_account
  BEFORE INSERT ON "phone_verifications"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_rows();--> statement-breakpoint
CREATE TRIGGER phone_verification_codes_open_account
  BEFORE INSERT ON "phone_verification_codes"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_rows();--> statement-breakpoint
-- A re-grant too. The ledger refuses its entry as well (`ledger_entries_closed_account`), but
-- only at COMMIT; this answers first.
CREATE TRIGGER regrants_open_account
  BEFORE INSERT ON "regrants"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_rows();--> statement-breakpoint
-- An inbox too: it is inserted with its account only, never under a market lock. Not on
-- `notifications`, where the profile lock would deadlock a writer holding a market lock with a
-- closure (the profile, then the account's orders): `createNotifications` skips an account
-- whose inbox is gone or locked.
CREATE TRIGGER notification_inboxes_open_account
  BEFORE INSERT ON "notification_inboxes"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_rows();--> statement-breakpoint
CREATE TRIGGER market_visits_open_account
  BEFORE INSERT ON "market_visits"
  FOR EACH ROW EXECUTE FUNCTION refuse_closed_account_rows();--> statement-breakpoint
-- The same for better-auth's password-reset token, whose value is the account id
-- (`reset-password:<token>`). The other `verification` rows name no account and are not looked
-- at.
CREATE FUNCTION refuse_closed_account_password_reset() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  closed timestamptz;
BEGIN
  SELECT "closed_at" INTO closed FROM "profiles" WHERE "user_id" = NEW.value FOR KEY SHARE;
  IF closed IS NOT NULL THEN
    RAISE EXCEPTION 'account % was closed at %: no password reset names it', NEW.value, closed
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER verification_open_account
  BEFORE INSERT ON "verification"
  FOR EACH ROW WHEN (NEW.identifier LIKE 'reset-password:%')
  EXECUTE FUNCTION refuse_closed_account_password_reset();--> statement-breakpoint
-- A forfeiture ('탈퇴 소멸', #57) is the closing account's own burn of its whole balance:
-- CLOSURE_FORFEIT exactly when it refers to the account itself (ref `account_closure`), leaving
-- its total at 0. After the closure nothing is written to or from its user ledger account: no
-- fill, payout or grant. Deferred: an entry racing the closure is checked against the closure's
-- commit, and the closure writes its forfeiture before it marks the profile.
CREATE FUNCTION ledger_entries_closed_account() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  from_owner text;
  from_closed timestamptz;
  to_owner text;
  to_closed timestamptz;
BEGIN
  SELECT a.owner_id, p.closed_at INTO from_owner, from_closed
    FROM ledger_accounts a LEFT JOIN profiles p ON p.user_id = a.owner_id
   WHERE a.id = NEW.from_account_id AND a.kind = 'user';
  SELECT a.owner_id, p.closed_at INTO to_owner, to_closed
    FROM ledger_accounts a LEFT JOIN profiles p ON p.user_id = a.owner_id
   WHERE a.id = NEW.to_account_id AND a.kind = 'user';
  IF NEW.type::text = 'CLOSURE_FORFEIT' OR NEW.ref_type = 'account_closure' THEN
    IF NOT coalesce(NEW.type::text = 'CLOSURE_FORFEIT' AND NEW.ref_type = 'account_closure'
                    AND NEW.ref_id = from_owner AND NEW.to_account_id IS NULL
                    AND NEW.from_balance_after_coin = 0 AND from_closed IS NOT NULL, false) THEN
      RAISE EXCEPTION 'ledger entry % is a forfeiture only as the closing account''s own, of its whole balance',
        NEW.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF from_closed IS NOT NULL OR to_closed IS NOT NULL THEN
    RAISE EXCEPTION 'account % was closed at %: its ledger takes no entry after the closure',
      CASE WHEN from_closed IS NOT NULL THEN from_owner ELSE to_owner END,
      coalesce(from_closed, to_closed)
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_closed_account
  AFTER INSERT ON "ledger_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_entries_closed_account();--> statement-breakpoint
-- A nickname hold never names a closed account: the nickname a closure gives up is held without
-- a link to the account (#57), and no hold is handed to it afterwards, as an operator's
-- cancellation of a nickname reset could (ADR-0081). FOR KEY SHARE waits for a closure in
-- flight.
CREATE FUNCTION nickname_holds_open_account() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  closed timestamptz;
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    SELECT "closed_at" INTO closed FROM "profiles" WHERE "user_id" = NEW.user_id FOR KEY SHARE;
    IF closed IS NOT NULL THEN
      RAISE EXCEPTION 'account % was closed at %: no nickname hold names it', NEW.user_id, closed
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER nickname_holds_open_account
  BEFORE INSERT OR UPDATE OF "user_id" ON "nickname_holds"
  FOR EACH ROW EXECUTE FUNCTION nickname_holds_open_account();--> statement-breakpoint
-- Content emptied after its retention period stays emptied (#184): purged_at, once set, never
-- changes, and the CHECKs keep the content empty while it is set. The other columns still
-- change, as an operator may hide a deleted post.
-- AFTER UPDATE OF purged_at, not BEFORE UPDATE: a BEFORE row trigger makes PostgreSQL recompute
-- every stored generated column and count it as updated. post_comments.is_reply is part of a
-- unique key its replies reference, so every UPDATE of a comment would lock the row as FOR
-- UPDATE does and deadlock with the foreign key checks naming it (ADR-0087).
CREATE FUNCTION keep_purged() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.purged_at IS NOT NULL AND NEW.purged_at IS DISTINCT FROM OLD.purged_at THEN
    RAISE EXCEPTION '% % was emptied at % after its retention period and stays so', TG_TABLE_NAME,
      OLD.id, OLD.purged_at
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER posts_keep_purged
  AFTER UPDATE OF "purged_at" ON "posts"
  FOR EACH ROW EXECUTE FUNCTION keep_purged();--> statement-breakpoint
CREATE TRIGGER post_comments_keep_purged
  AFTER UPDATE OF "purged_at" ON "post_comments"
  FOR EACH ROW EXECUTE FUNCTION keep_purged();--> statement-breakpoint
-- Whether an account is a person's (사람 계정), by its type, and by its id below.
-- `isHumanAccountType` in @buddha/shared is the same rule, and the schema test keeps the two
-- equal. IMMUTABLE, so that the planner inlines it into a join over "user". An unknown or NULL
-- account id is not a person's: so are the treasury and the collateral, whose ledger accounts
-- have no owner.
CREATE FUNCTION is_human_account_type(kind account_type) RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT kind = 'member';
$$;--> statement-breakpoint
CREATE FUNCTION is_human_account(account_id text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM "user" u WHERE u.id = account_id AND is_human_account_type(u.account_type)
  );
$$;--> statement-breakpoint
-- An account's type is fixed when the account is made (ADR-0107 결정 4). A write of the same type
-- passes.
CREATE FUNCTION user_keep_account_type() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'account % is % from its creation: its type takes no change to %', OLD.id,
    OLD.account_type, NEW.account_type
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER user_keep_account_type
  BEFORE UPDATE ON "user"
  FOR EACH ROW WHEN (NEW.account_type IS DISTINCT FROM OLD.account_type)
  EXECUTE FUNCTION user_keep_account_type();--> statement-breakpoint
-- An operating account never takes a row of what a person has (ADR-0107 결정 2): a profile, a
-- login method (a session, a sign-in method, a password-reset token), a start grant, or public
-- activity (글, 댓글, 좋아요, 신고, 시장 제안). The API reaches none of these for it, and this keeps a
-- later code path from doing so. The trigger's argument names the owner column, and the refusal
-- carries the trigger's name as its constraint. An unknown account passes to its foreign key.
-- No lock is needed, as the type never changes. The other tables an account writes (consents,
-- 본인확인, watches, searches, media, disputes) are reached only through a session.
CREATE FUNCTION refuse_operating_account_rows() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  holder text := to_jsonb(NEW) ->> TG_ARGV[0];
  kind account_type;
BEGIN
  SELECT u.account_type INTO kind FROM "user" u WHERE u.id = holder;
  IF FOUND AND NOT is_human_account_type(kind) THEN
    RAISE EXCEPTION 'account % is an operating account (#115): % takes no row of it', holder,
      TG_TABLE_NAME
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER profiles_human_account
  BEFORE INSERT ON "profiles"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER session_human_account
  BEFORE INSERT ON "session"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER account_human_account
  BEFORE INSERT ON "account"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER verification_human_account
  BEFORE INSERT ON "verification"
  FOR EACH ROW WHEN (NEW.identifier LIKE 'reset-password:%')
  EXECUTE FUNCTION refuse_operating_account_rows('value');--> statement-breakpoint
CREATE TRIGGER start_grants_human_account
  BEFORE INSERT ON "start_grants"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER posts_human_account
  BEFORE INSERT ON "posts"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('author_id');--> statement-breakpoint
CREATE TRIGGER post_comments_human_account
  BEFORE INSERT ON "post_comments"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('author_id');--> statement-breakpoint
CREATE TRIGGER post_likes_human_account
  BEFORE INSERT ON "post_likes"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER comment_likes_human_account
  BEFORE INSERT ON "comment_likes"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER reports_human_account
  BEFORE INSERT ON "reports"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('reporter_id');--> statement-breakpoint
CREATE TRIGGER market_proposals_human_account
  BEFORE INSERT ON "market_proposals"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
-- Nor a re-grant, as it has no start grant.
CREATE TRIGGER regrants_human_account
  BEFORE INSERT ON "regrants"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
-- A notification and its inbox are a person's: a member's or an admin's (#53).
CREATE TRIGGER notification_inboxes_human_account
  BEFORE INSERT ON "notification_inboxes"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER notifications_human_account
  BEFORE INSERT ON "notifications"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
-- A visit is a person's (#151). Leaving the admins out is the writer's (`recordMarketVisit`),
-- not a trigger's.
CREATE TRIGGER market_visits_human_account
  BEFORE INSERT ON "market_visits"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
-- Nor can an UPDATE hand a person's row over to an operating account, and none requests,
-- decides or records what an admin does (ADR-0241).
CREATE TRIGGER account_human_reassignment BEFORE UPDATE OF user_id ON account
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER session_human_reassignment BEFORE UPDATE OF user_id ON "session"
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER profiles_human_reassignment BEFORE UPDATE OF user_id ON profiles
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('user_id');--> statement-breakpoint
CREATE TRIGGER verification_human_reassignment BEFORE UPDATE OF identifier, value ON verification
  FOR EACH ROW WHEN (NEW.identifier LIKE 'reset-password:%')
  EXECUTE FUNCTION refuse_operating_account_rows('value');--> statement-breakpoint
CREATE TRIGGER approval_requests_human_requester BEFORE INSERT OR UPDATE OF requested_by ON approval_requests
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('requested_by');--> statement-breakpoint
CREATE TRIGGER approval_requests_human_decider BEFORE INSERT OR UPDATE OF decided_by ON approval_requests
  FOR EACH ROW WHEN (NEW.decided_by IS NOT NULL) EXECUTE FUNCTION refuse_operating_account_rows('decided_by');--> statement-breakpoint
CREATE TRIGGER admin_actions_human_actor BEFORE INSERT OR UPDATE OF admin_id ON admin_actions
  FOR EACH ROW EXECUTE FUNCTION refuse_operating_account_rows('admin_id');
