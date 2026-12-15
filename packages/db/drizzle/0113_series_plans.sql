-- The previous API still edits themes, events and series during rollout.
-- Acquire all parent/trigger locks at once or release them before retrying.
DO $$
BEGIN
  FOR attempt IN 1..100 LOOP
    BEGIN
      LOCK TABLE "user", categories, series, themes, calendar_events IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 100 THEN RAISE; END IF;
    END;
    PERFORM pg_sleep(0.05);
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE TABLE "series_ideas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"suggestion" jsonb NOT NULL,
	"dismissed_at" timestamp (3) with time zone,
	"series_id" uuid,
	"decided_by" text,
	CONSTRAINT "series_ideas_seriesId_unique" UNIQUE("series_id"),
	CONSTRAINT "series_idea_decision_check" CHECK (num_nonnulls("series_ideas"."dismissed_at","series_ideas"."series_id")=CASE WHEN "series_ideas"."decided_by" IS NULL THEN 0 ELSE 1 END)
);
--> statement-breakpoint
CREATE TABLE "series_plan_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(5) NOT NULL,
	"target_id" uuid NOT NULL,
	"title" text NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"starts_at" timestamp (3) with time zone,
	"ends_at" timestamp (3) with time zone,
	"approved_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	CONSTRAINT "series_plan_approval_kind_check" CHECK (length(btrim("series_plan_approvals"."title"))>0 AND (
    ("series_plan_approvals"."kind"='theme' AND "series_plan_approvals"."starts_at" IS NULL AND "series_plan_approvals"."ends_at" IS NULL)
    OR ("series_plan_approvals"."kind"='event' AND "series_plan_approvals"."starts_at" IS NOT NULL AND "series_plan_approvals"."ends_at" IS NOT NULL AND "series_plan_approvals"."ends_at">"series_plan_approvals"."starts_at")
  ))
);
--> statement-breakpoint
CREATE TABLE "series_plan_inputs" (
	"plan_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	CONSTRAINT "series_plan_inputs_plan_id_approval_id_pk" PRIMARY KEY("plan_id","approval_id")
);
--> statement-breakpoint
CREATE TABLE "series_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scheduled_at" timestamp (3) with time zone,
	"until" timestamp (3) with time zone NOT NULL,
	"schedule" jsonb,
	"requested_by" text,
	"request_id" uuid,
	"theme_id" uuid,
	"theme_approval_id" uuid,
	"theme_name" varchar(100),
	"category_id" integer,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_plans_scheduledAt_unique" UNIQUE("scheduled_at"),
	CONSTRAINT "series_plan_request_unique" UNIQUE("requested_by","request_id"),
	CONSTRAINT "series_plan_kind_check" CHECK ((
    "series_plans"."scheduled_at" IS NOT NULL AND "series_plans"."theme_approval_id" IS NULL AND "series_plans"."until"="series_plans"."scheduled_at" + interval '336 hours'
    AND "series_plans"."schedule" IS NOT NULL AND "series_plans"."requested_by" IS NULL AND "series_plans"."request_id" IS NULL
    AND "series_plans"."theme_id" IS NULL AND "series_plans"."theme_name" IS NULL AND "series_plans"."category_id" IS NULL
  ) OR (
    "series_plans"."scheduled_at" IS NULL AND "series_plans"."theme_approval_id" IS NOT NULL AND "series_plans"."schedule" IS NULL AND "series_plans"."requested_by" IS NOT NULL
    AND "series_plans"."request_id" IS NOT NULL AND "series_plans"."theme_id" IS NOT NULL AND "series_plans"."theme_name" IS NOT NULL
    AND "series_plans"."category_id" IS NOT NULL AND "series_plans"."until">"series_plans"."created_at"
  ))
);
--> statement-breakpoint
ALTER TABLE "series_ideas" ADD CONSTRAINT "series_ideas_plan_id_series_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."series_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_ideas" ADD CONSTRAINT "series_ideas_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_ideas" ADD CONSTRAINT "series_ideas_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plan_approvals" ADD CONSTRAINT "series_plan_approvals_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plan_inputs" ADD CONSTRAINT "series_plan_inputs_plan_id_series_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."series_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plan_inputs" ADD CONSTRAINT "series_plan_inputs_approval_id_series_plan_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."series_plan_approvals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plans" ADD CONSTRAINT "series_plans_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plans" ADD CONSTRAINT "series_plans_theme_id_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."themes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plans" ADD CONSTRAINT "series_plans_theme_approval_id_series_plan_approvals_id_fk" FOREIGN KEY ("theme_approval_id") REFERENCES "public"."series_plan_approvals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plans" ADD CONSTRAINT "series_plans_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "series_idea_plan_idx" ON "series_ideas" USING btree ("plan_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "series_plan_active_input_idx" ON "series_plan_approvals" USING btree ("kind","target_id") WHERE "series_plan_approvals"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "series_plan_created_idx" ON "series_plans" USING btree ("created_at","id");
--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_plans, series_ideas, series_plan_inputs, series_plan_approvals FROM buddha_app;
--> statement-breakpoint
GRANT UPDATE (dismissed_at, series_id, decided_by) ON TABLE series_ideas TO buddha_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at) ON TABLE series_plan_approvals TO buddha_app;
--> statement-breakpoint
CREATE TRIGGER series_plan_no_automation BEFORE INSERT ON series_plans
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('requested_by');
--> statement-breakpoint
CREATE TRIGGER series_idea_no_automation BEFORE INSERT OR UPDATE OF decided_by ON series_ideas
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('decided_by');
--> statement-breakpoint
CREATE TRIGGER series_input_no_automation BEFORE INSERT ON series_plan_approvals
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('approved_by');
--> statement-breakpoint
-- Even a change followed by a restoration invalidates consent. No backfill.
CREATE FUNCTION revoke_series_plan_input() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE series_plan_approvals SET revoked_at=clock_timestamp()
    WHERE kind=TG_ARGV[0] AND target_id=OLD.id AND revoked_at IS NULL;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER theme_input_changed AFTER UPDATE OF name, updated_at ON themes
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.updated_at IS DISTINCT FROM NEW.updated_at)
  EXECUTE FUNCTION revoke_series_plan_input('theme');
--> statement-breakpoint
CREATE TRIGGER calendar_input_changed AFTER UPDATE ON calendar_events
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.updated_at IS DISTINCT FROM NEW.updated_at
    OR OLD.starts_at IS DISTINCT FROM NEW.starts_at OR OLD.ends_at IS DISTINCT FROM NEW.ends_at
    OR OLD.cancelled_at IS DISTINCT FROM NEW.cancelled_at OR OLD.category_id IS DISTINCT FROM NEW.category_id)
  EXECUTE FUNCTION revoke_series_plan_input('event');
