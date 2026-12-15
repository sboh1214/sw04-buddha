CREATE TABLE "series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"category_id" integer NOT NULL,
	"theme_id" uuid NOT NULL,
	"source_id" integer NOT NULL,
	"state" varchar(10) DEFAULT 'draft' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"rule_version" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_state_check" CHECK ("series"."state" in ('draft','active','paused','ended') AND "series"."revision">0 AND "series"."rule_version">0 AND length(btrim("series"."name"))>0)
);
--> statement-breakpoint
CREATE TABLE "series_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series_id" uuid NOT NULL,
	"rule_version" integer NOT NULL,
	"calendar_event_id" uuid NOT NULL,
	"calendar_updated_at" timestamp (3) with time zone NOT NULL,
	"target_start" date NOT NULL,
	"target_end" date NOT NULL,
	"scheduled_open_at" timestamp (3) with time zone NOT NULL,
	"close_at" timestamp (3) with time zone NOT NULL,
	"event_deadline" timestamp (3) with time zone NOT NULL,
	"scheduled_announcement_at" timestamp (3) with time zone,
	"scheduled_judgement_at" timestamp (3) with time zone NOT NULL,
	"market_id" uuid,
	"pending_rule_version" integer,
	"pending_content_version" integer,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_occurrence_period_unique" UNIQUE("series_id","target_start","target_end"),
	CONSTRAINT "series_occurrence_market_unique" UNIQUE("market_id"),
	CONSTRAINT "series_occurrence_dates_check" CHECK ("series_occurrences"."target_start"<="series_occurrences"."target_end" AND "series_occurrences"."scheduled_open_at"<"series_occurrences"."close_at" AND "series_occurrences"."close_at"<="series_occurrences"."scheduled_judgement_at"),
	CONSTRAINT "series_occurrence_pending_check" CHECK (("series_occurrences"."pending_rule_version" IS NULL)=("series_occurrences"."pending_content_version" IS NULL)
    AND ("series_occurrences"."pending_rule_version" IS NULL OR ("series_occurrences"."market_id" IS NOT NULL AND "series_occurrences"."pending_rule_version">"series_occurrences"."rule_version" AND "series_occurrences"."pending_content_version">0)))
);
--> statement-breakpoint
CREATE TABLE "series_rule_versions" (
	"series_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"rule" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_rule_versions_series_id_version_pk" PRIMARY KEY("series_id","version"),
	CONSTRAINT "series_rule_check" CHECK ("series_rule_versions"."version">0 AND jsonb_typeof("series_rule_versions"."rule")='object')
);
--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_theme_id_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."themes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrences_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrences_calendar_event_id_calendar_events_id_fk" FOREIGN KEY ("calendar_event_id") REFERENCES "public"."calendar_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrences_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrences_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrence_version_fk" FOREIGN KEY ("series_id","rule_version") REFERENCES "public"."series_rule_versions"("series_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrence_pending_fk" FOREIGN KEY ("series_id","pending_rule_version") REFERENCES "public"."series_rule_versions"("series_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_rule_versions" ADD CONSTRAINT "series_rule_versions_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_rule_versions" ADD CONSTRAINT "series_rule_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "series_theme_idx" ON "series" USING btree ("theme_id","id");--> statement-breakpoint
CREATE INDEX "series_occurrence_open_idx" ON "series_occurrences" USING btree ("scheduled_open_at","id");--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series, series_rule_versions, series_occurrences FROM buddha_app;
--> statement-breakpoint
GRANT UPDATE (state, revision, rule_version, updated_by, updated_at) ON TABLE series TO buddha_app;
--> statement-breakpoint
GRANT UPDATE (rule_version, calendar_event_id, calendar_updated_at, target_start, target_end, scheduled_open_at, close_at, event_deadline, scheduled_announcement_at, scheduled_judgement_at, market_id, pending_rule_version, pending_content_version, updated_at) ON TABLE series_occurrences TO buddha_app;
--> statement-breakpoint
CREATE TRIGGER series_no_automation BEFORE INSERT OR UPDATE OF created_by, updated_by ON series
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by','updated_by');
--> statement-breakpoint
CREATE TRIGGER series_rule_version_no_automation BEFORE INSERT OR UPDATE OF created_by ON series_rule_versions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');
--> statement-breakpoint
CREATE TRIGGER series_occurrence_no_automation BEFORE INSERT OR UPDATE OF created_by ON series_occurrences
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');
