-- Community guards: search terms, comment counts, reports, moderation actions, link flags, 시장
-- 제안 and notifications. See 0002_account_guards.sql for what holds in every guard file.

-- A new search upserts its term. A newer one (by searched_at, then id: the order `DISTINCT ON
-- (query) ... ORDER BY searched_at DESC, id DESC` picks by) moves the term to it. An older one,
-- which only a test factory or a script writes, leaves it.
CREATE FUNCTION market_searches_keep_term() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "market_search_terms" ("user_id", "query", "search_id", "searched_at")
  VALUES (NEW."user_id", NEW."query", NEW."id", NEW."searched_at")
  ON CONFLICT ("user_id", "query") DO UPDATE
    SET "search_id" = EXCLUDED."search_id", "searched_at" = EXCLUDED."searched_at"
    WHERE (EXCLUDED."searched_at", EXCLUDED."search_id")
        > ("market_search_terms"."searched_at", "market_search_terms"."search_id");
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_searches_keep_term
  AFTER INSERT ON "market_searches"
  FOR EACH ROW EXECUTE FUNCTION market_searches_keep_term();--> statement-breakpoint
-- A term whose newest search was deleted points at the newest one it has left, and goes when it
-- has none. The API only ever deletes every search of a term or of an account; this keeps any
-- other delete exact too. The `search_id` foreign key CASCADEs the term row away as well, so
-- the result does not depend on which of the two fires first.
CREATE FUNCTION market_searches_restore_terms() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "market_search_terms" AS t USING gone WHERE t."search_id" = gone."id";
  INSERT INTO "market_search_terms" ("user_id", "query", "search_id", "searched_at")
  SELECT DISTINCT ON (s."user_id", s."query") s."user_id", s."query", s."id", s."searched_at"
  FROM "market_searches" AS s
  JOIN (SELECT DISTINCT "user_id", "query" FROM gone) AS g USING ("user_id", "query")
  ORDER BY s."user_id", s."query", s."searched_at" DESC, s."id" DESC
  ON CONFLICT ("user_id", "query") DO NOTHING;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_searches_restore_terms
  AFTER DELETE ON "market_searches"
  REFERENCING OLD TABLE AS gone
  FOR EACH STATEMENT EXECUTE FUNCTION market_searches_restore_terms();--> statement-breakpoint
-- A post's comment count (ADR-0074) is the number of its comments neither deleted nor hidden,
-- 대댓글 included, also under a deleted or hidden 댓글. It moves here, in the transaction of the
-- statement that takes a comment into or out of view or to another post. The first comment of a
-- post inserts its row, and concurrent writers of one post queue on that row until they commit,
-- so no count is lost. A comment leaving a post that has no row is refused, as that is a count
-- gone wrong.
-- SECURITY DEFINER, as the table's owner: buddha_app reads the counts and writes them through
-- this trigger only.
CREATE FUNCTION post_comment_counts_follow() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  was_counted boolean := false;
  is_counted boolean := false;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    was_counted := OLD.deleted_at IS NULL AND OLD.hidden_at IS NULL;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    is_counted := NEW.deleted_at IS NULL AND NEW.hidden_at IS NULL;
  END IF;
  IF was_counted AND is_counted AND OLD.post_id = NEW.post_id THEN
    RETURN NULL;
  END IF;
  IF was_counted THEN
    UPDATE public.post_comment_counts SET count = count - 1 WHERE post_id = OLD.post_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'post %: comment % leaves a comment count that was never kept', OLD.post_id,
        OLD.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF is_counted THEN
    INSERT INTO public.post_comment_counts AS counted (post_id, count) VALUES (NEW.post_id, 1)
    ON CONFLICT (post_id) DO UPDATE SET count = counted.count + 1;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER post_comments_keep_count
  AFTER INSERT OR UPDATE OF post_id, deleted_at, hidden_at OR DELETE ON "post_comments"
  FOR EACH ROW EXECUTE FUNCTION post_comment_counts_follow();--> statement-breakpoint
-- TRUNCATE fires no row trigger, so emptying the comments empties their counts too, as the
-- owner.
CREATE FUNCTION post_comment_counts_clear() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.post_comment_counts;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER post_comments_clear_counts
  AFTER TRUNCATE ON "post_comments"
  FOR EACH STATEMENT EXECUTE FUNCTION post_comment_counts_clear();--> statement-breakpoint
-- A report is the record of what a member sent and of how it was processed. What was sent never
-- changes, and the processing is written once, pending to actioned or dismissed. A DELETE is
-- the retention's.
-- One other change is taken, in the operator's change of a member's number only
-- (docs/OPERATIONS.md, OPERATOR_PHONE_CHANGE_SQL, ADR-0081): `reporter_phone_hash` alone moves
-- to the new number's hash, so that the same person is still counted once. That transaction
-- names the hash (`phone_change.new_hash`, its SET LOCAL), and only a report of the account it
-- changes (`phone_change.user_id`) moves, or one of a withdrawn account on the old number
-- (`phone_change.old_hash`). The API sets none of those. `IS NOT TRUE` reads a missing setting
-- (NULL) as no.
CREATE FUNCTION reports_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reporter_phone_hash IS DISTINCT FROM OLD.reporter_phone_hash THEN
    IF (NEW.reporter_phone_hash = current_setting('phone_change.new_hash', true)
        AND (OLD.reporter_id = current_setting('phone_change.user_id', true)
          OR (OLD.reporter_phone_hash = current_setting('phone_change.old_hash', true)
            AND NOT EXISTS (SELECT 1 FROM phone_verifications pv
              WHERE pv.user_id = OLD.reporter_id)))) IS NOT TRUE THEN
      RAISE EXCEPTION 'report % keeps the number it was sent with, but for the operator''s number change', OLD.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (NEW.id, NEW.target_type, NEW.post_id, NEW.comment_id, NEW.reported_user_id,
        NEW.reporter_id, NEW.reason, NEW.description, NEW.created_at, NEW.status,
        NEW.resolved_at, NEW.resolved_by, NEW.action_id, NEW.dismissal_reason)
       IS DISTINCT FROM
       (OLD.id, OLD.target_type, OLD.post_id, OLD.comment_id, OLD.reported_user_id,
        OLD.reporter_id, OLD.reason, OLD.description, OLD.created_at, OLD.status,
        OLD.resolved_at, OLD.resolved_by, OLD.action_id, OLD.dismissal_reason) THEN
      RAISE EXCEPTION 'report % changes its number''s hash alone', OLD.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'report % was processed (%) and cannot change', OLD.id, OLD.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.target_type, NEW.post_id, NEW.comment_id, NEW.reported_user_id, NEW.reporter_id,
      NEW.reason, NEW.description, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.target_type, OLD.post_id, OLD.comment_id, OLD.reported_user_id, OLD.reporter_id,
      OLD.reason, OLD.description, OLD.created_at) THEN
    RAISE EXCEPTION 'report % cannot change what was reported', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER reports_keep_record
  BEFORE UPDATE ON "reports"
  FOR EACH ROW EXECUTE FUNCTION reports_keep_record();--> statement-breakpoint
-- An action is the record the member and operators read. After it only two things are written:
-- - its cancellation, once;
-- - a restriction's end, brought forward while it stands (감경, 조기 해제): never back, never to 무기한,
--   never once it ended, never to before now (in milliseconds, as the column keeps) and never
--   together with a cancellation. Each such change is a `restriction_end_changes` row of the
--   same transaction: the triggers below hold it for an account restriction, the service for a
--   writing restriction.
-- A DELETE is the retention's.
CREATE FUNCTION moderation_actions_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'moderation action % was cancelled and cannot change', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.type, NEW.user_id, NEW.post_id, NEW.comment_id, NEW.reason, NEW.note, NEW.memo,
      NEW.request_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.type, OLD.user_id, OLD.post_id, OLD.comment_id, OLD.reason, OLD.note, OLD.memo,
      OLD.request_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'moderation action % cannot change what was done', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.ends_at IS DISTINCT FROM OLD.ends_at THEN
    IF OLD.type NOT IN ('writing_restriction', 'account_restriction')
       OR NEW.ends_at IS NULL
       OR NEW.ends_at < date_trunc('milliseconds', now())
       OR (OLD.ends_at IS NOT NULL AND (NEW.ends_at >= OLD.ends_at OR OLD.ends_at <= now()))
       OR NEW.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'moderation action % only brings a standing restriction''s end forward', OLD.id
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER moderation_actions_keep_record
  BEFORE UPDATE ON "moderation_actions"
  FOR EACH ROW EXECUTE FUNCTION moderation_actions_keep_record();--> statement-breakpoint
-- An account restriction's end moves only with its change row: at the commit it is the end its
-- latest change gave, the earliest of them, as each change brings it forward.
CREATE FUNCTION moderation_actions_account_end_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (SELECT ends_at FROM moderation_actions WHERE id = NEW.id)
     IS DISTINCT FROM
     (SELECT min(ends_at) FROM restriction_end_changes WHERE action_id = NEW.id) THEN
    RAISE EXCEPTION 'account restriction % changes its end only with its change record', NEW.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER moderation_actions_account_end_changed
  AFTER UPDATE OF "ends_at" ON "moderation_actions"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.type = 'account_restriction' AND OLD.ends_at IS DISTINCT FROM NEW.ends_at)
  EXECUTE FUNCTION moderation_actions_account_end_changed();--> statement-breakpoint
-- Nobody eases a restriction on themselves, as `moderation_actions_not_own_check` holds for
-- giving and cancelling one.
CREATE FUNCTION restriction_end_changes_not_own() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM moderation_actions
              WHERE id = NEW.action_id AND user_id = NEW.created_by) THEN
    RAISE EXCEPTION 'restriction % is not changed by the member it is on', NEW.action_id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER restriction_end_changes_not_own
  BEFORE INSERT ON "restriction_end_changes"
  FOR EACH ROW EXECUTE FUNCTION restriction_end_changes_not_own();--> statement-breakpoint
-- An entry is marked once. The mark names the operator's admin_actions row (who, when, what
-- came of it), and a second mark would leave that row saying it covered an entry another
-- covers.
CREATE FUNCTION link_flags_review_once() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.review_action_id IS NOT NULL THEN
    RAISE EXCEPTION 'link flag % is marked already: its mark never changes', OLD.id
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER link_flags_review_once
  BEFORE UPDATE ON "link_flags"
  FOR EACH ROW EXECUTE FUNCTION link_flags_review_once();--> statement-breakpoint
-- What was submitted never changes, and the status moves only along PROPOSAL_TRANSITIONS
-- (@buddha/shared, ADR-0069). A proposal is inserted 접수 (`submitted`). A move keeps the earlier
-- moves' columns, a 반려 straight from 접수 records no review start, and 채택, 반려 and 철회 move
-- nowhere. Without a move only the operators' internal memo changes, and a 채택 with no market
-- takes one, once, with who and when (`market_linked_*`, `canLinkProposalMarket`). The table's
-- CHECKs say which columns each status fills.
-- The number's hash changes only in the operator's change of the proposer's number, as
-- reports_keep_record takes it for reports (ADR-0089): to the new hash that transaction names,
-- of a proposal of the account it names or of one under the old hash whose proposer has no 본인확인
-- record left. Which proposals move is the procedure's.
CREATE FUNCTION market_proposals_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'submitted' THEN
      RAISE EXCEPTION 'a market proposal starts submitted, not %', NEW.status
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.phone_hash IS DISTINCT FROM OLD.phone_hash THEN
    IF (NEW.phone_hash = current_setting('phone_change.new_hash', true)
        AND (OLD.user_id = current_setting('phone_change.user_id', true)
          OR (OLD.phone_hash = current_setting('phone_change.old_hash', true)
            AND NOT EXISTS (SELECT 1 FROM phone_verifications pv
              WHERE pv.user_id = OLD.user_id)))) IS NOT TRUE THEN
      RAISE EXCEPTION 'market proposal % keeps the number it was submitted with, but for the operator''s number change', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF (to_jsonb(NEW) - 'phone_hash') IS DISTINCT FROM (to_jsonb(OLD) - 'phone_hash') THEN
      RAISE EXCEPTION 'market proposal % changes its number''s hash alone', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.user_id, NEW.question, NEW.deadline, NEW.yes_condition, NEW.expected_sources,
      NEW.background, NEW.category_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.question, OLD.deadline, OLD.yes_condition, OLD.expected_sources,
      OLD.background, OLD.category_id, OLD.created_at) THEN
    RAISE EXCEPTION 'market proposal %: what was submitted never changes', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = OLD.status THEN
    IF (NEW.review_started_at, NEW.review_started_by, NEW.decided_at, NEW.decided_by,
        NEW.retracted_at, NEW.rejection_reason, NEW.rejection_explanation,
        NEW.duplicate_market_id, NEW.adoption_memo)
       IS DISTINCT FROM
       (OLD.review_started_at, OLD.review_started_by, OLD.decided_at, OLD.decided_by,
        OLD.retracted_at, OLD.rejection_reason, OLD.rejection_explanation,
        OLD.duplicate_market_id, OLD.adoption_memo) THEN
      RAISE EXCEPTION 'market proposal %: a review or a decision is written only by its move', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    IF (NEW.market_id, NEW.market_linked_at, NEW.market_linked_by)
       IS DISTINCT FROM (OLD.market_id, OLD.market_linked_at, OLD.market_linked_by)
       AND NOT (OLD.status = 'adopted' AND OLD.market_id IS NULL
                AND NEW.market_id IS NOT NULL AND NEW.market_linked_at IS NOT NULL) THEN
      RAISE EXCEPTION 'market proposal %: a market is linked later only to an adoption with none, once', OLD.id
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD.status = 'submitted' AND NEW.status IN ('reviewing', 'rejected', 'retracted'))
       OR (OLD.status = 'reviewing' AND NEW.status IN ('adopted', 'rejected'))) THEN
    RAISE EXCEPTION 'market proposal %: no move from % to %', OLD.id, OLD.status, NEW.status
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.review_started_at, NEW.review_started_by)
     IS DISTINCT FROM (OLD.review_started_at, OLD.review_started_by)
     AND NEW.status <> 'reviewing' THEN
    RAISE EXCEPTION 'market proposal %: only the move to reviewing records a review start', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.market_linked_at IS NOT NULL OR NEW.market_linked_by IS NOT NULL THEN
    RAISE EXCEPTION 'market proposal %: only a later link of an adoption records a link', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER market_proposals_keep_record
  BEFORE INSERT OR UPDATE ON "market_proposals"
  FOR EACH ROW EXECUTE FUNCTION market_proposals_keep_record();--> statement-breakpoint
-- A notification's account, type, category, target, merge key and creation never change. Its
-- first read is kept, a read one takes no merged event (the next event makes a new
-- notification), its event count never goes down and its 발생 시각 never back (#53).
CREATE FUNCTION notifications_kept() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.type <> OLD.type
     OR NEW.category <> OLD.category OR NEW.target <> OLD.target
     OR NEW.merge_key IS DISTINCT FROM OLD.merge_key OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'notification %: its account, type, category, target, merge key and creation never change',
      OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF OLD.read_at IS NOT NULL AND NEW.read_at IS DISTINCT FROM OLD.read_at THEN
    RAISE EXCEPTION 'notification % was read at %: its first read is kept', OLD.id, OLD.read_at
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF OLD.read_at IS NOT NULL AND (NEW.params <> OLD.params OR NEW.event_count <> OLD.event_count
                                  OR NEW.occurred_at <> OLD.occurred_at) THEN
    RAISE EXCEPTION 'notification % was read: only an unread one takes a merged event', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.event_count < OLD.event_count THEN
    RAISE EXCEPTION 'notification %: its event count never goes down', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.occurred_at < OLD.occurred_at THEN
    RAISE EXCEPTION 'notification %: its occurrence time never goes back', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER notifications_kept
  BEFORE UPDATE ON "notifications"
  FOR EACH ROW EXECUTE FUNCTION notifications_kept();
