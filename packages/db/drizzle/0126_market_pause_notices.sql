CREATE TABLE "market_pause_notices" (
	"pause_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"note" text NOT NULL,
	"confirmed_at" timestamp (3) with time zone NOT NULL,
	"next_notice_at" timestamp (3) with time zone NOT NULL,
	"admin_id" text NOT NULL,
	CONSTRAINT "market_pause_notices_pause_id_revision_pk" PRIMARY KEY("pause_id","revision"),
	CONSTRAINT "market_pause_notices_revision_check" CHECK ("market_pause_notices"."revision">0),
	CONSTRAINT "market_pause_notices_note_check" CHECK (btrim("market_pause_notices"."note") <> '' AND char_length("market_pause_notices"."note") <= 500),
	CONSTRAINT "market_pause_notices_time_check" CHECK ("market_pause_notices"."next_notice_at">"market_pause_notices"."confirmed_at")
);
--> statement-breakpoint
ALTER TABLE "market_pause_notices" ADD CONSTRAINT "market_pause_notices_pause_id_market_pauses_id_fk" FOREIGN KEY ("pause_id") REFERENCES "public"."market_pauses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pause_notices" ADD CONSTRAINT "market_pause_notices_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON market_pause_notices FROM buddha_app;
--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF admin_id ON market_pause_notices
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');
--> statement-breakpoint
-- Older APIs can still create a pause with no notice during rollout. Never
-- publish a stored private note as a side effect of adding the first notice.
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
$$;
--> statement-breakpoint
CREATE TRIGGER guard_market_pause_notice BEFORE INSERT OR UPDATE OR DELETE ON market_pause_notices
  FOR EACH ROW EXECUTE FUNCTION guard_market_pause_notice();
--> statement-breakpoint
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
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER check_market_pause_notice_action AFTER INSERT ON market_pause_notices
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_market_pause_notice_action();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION guard_market_pause_notice(), check_market_pause_notice_action() FROM PUBLIC, buddha_app;
