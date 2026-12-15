CREATE TABLE "calendar_event_admins" (
	"event_id" uuid NOT NULL,
	"admin_id" text NOT NULL,
	CONSTRAINT "calendar_event_admins_event_id_admin_id_pk" PRIMARY KEY("event_id","admin_id")
);
--> statement-breakpoint
CREATE TABLE "calendar_event_sources" (
	"event_id" uuid NOT NULL,
	"source_id" integer NOT NULL,
	CONSTRAINT "calendar_event_sources_event_id_source_id_pk" PRIMARY KEY("event_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "calendar_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" varchar(120) NOT NULL,
	"category_id" integer NOT NULL,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"ends_at" timestamp (3) with time zone NOT NULL,
	"memo" varchar(1000) DEFAULT '' NOT NULL,
	"keywords" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp (3) with time zone,
	CONSTRAINT "calendar_events_window_check" CHECK ("calendar_events"."ends_at" > "calendar_events"."starts_at"),
	CONSTRAINT "calendar_events_title_check" CHECK (length(btrim("calendar_events"."title")) > 0),
	CONSTRAINT "calendar_events_keywords_check" CHECK (cardinality("calendar_events"."keywords") <= 30
    AND array_position("calendar_events"."keywords",NULL) IS NULL)
);
--> statement-breakpoint
ALTER TABLE "calendar_event_admins" ADD CONSTRAINT "calendar_event_admins_event_id_calendar_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."calendar_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event_admins" ADD CONSTRAINT "calendar_event_admins_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event_sources" ADD CONSTRAINT "calendar_event_sources_event_id_calendar_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."calendar_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event_sources" ADD CONSTRAINT "calendar_event_sources_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_event_admins_admin_idx" ON "calendar_event_admins" USING btree ("admin_id","event_id");--> statement-breakpoint
CREATE INDEX "calendar_event_sources_source_idx" ON "calendar_event_sources" USING btree ("source_id","event_id");--> statement-breakpoint
CREATE INDEX "calendar_events_window_idx" ON "calendar_events" USING btree ("starts_at","id") WHERE "calendar_events"."cancelled_at" IS NULL;
--> statement-breakpoint
-- #435, ADR-0239. A cancelled event keeps its identity. Membership is replaced as a set.
REVOKE DELETE, UPDATE ON TABLE "calendar_events" FROM buddha_app;
--> statement-breakpoint
GRANT UPDATE ("title", "category_id", "starts_at", "ends_at", "memo", "keywords", "updated_by", "updated_at", "cancelled_at") ON TABLE "calendar_events" TO buddha_app;
--> statement-breakpoint
REVOKE UPDATE ON TABLE "calendar_event_sources", "calendar_event_admins" FROM buddha_app;
--> statement-breakpoint
-- The service takes this shared lock before its event lock. Recheck membership here too,
-- without ever making an old assignment prevent a later revocation.
CREATE FUNCTION calendar_check_assignment() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Make link-only removals conflict even at REPEATABLE READ. A row lock alone
    -- leaves the second snapshot able to see the other, already removed assignee.
    -- Keep the revision chosen by the service and recorded in its audit entry.
    UPDATE calendar_events SET updated_at = updated_at WHERE id = OLD.event_id;
    RETURN OLD;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
  -- At REPEATABLE READ the snapshot can predate a completed revocation even
  -- after taking the advisory lock. A locking read rejects that stale snapshot.
  PERFORM 1 FROM profiles WHERE user_id = NEW.admin_id AND role = 'admin' AND closed_at IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a calendar assignee must be a current admin'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER calendar_assignment_check BEFORE INSERT OR DELETE ON calendar_event_admins
  FOR EACH ROW EXECUTE FUNCTION calendar_check_assignment();
--> statement-breakpoint
-- Replacing a set may temporarily leave it empty. Check the final state at commit.
CREATE FUNCTION calendar_require_assignee() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE event uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN event := OLD.event_id;
  ELSE event := NEW.id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM calendar_event_admins WHERE event_id = event) THEN
    RAISE EXCEPTION 'a calendar event needs at least one assignment'
      USING ERRCODE = 'check_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER calendar_event_requires_admin AFTER INSERT ON calendar_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION calendar_require_assignee();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER calendar_assignment_required AFTER DELETE ON calendar_event_admins
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION calendar_require_assignee();
