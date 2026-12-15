-- Acquire both locks before the previous API can write a market and
-- then read the occurrence behind this migration. Release both on retry.
DO $$
BEGIN
  FOR attempt IN 1..100 LOOP
    BEGIN
      LOCK TABLE markets IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE series_occurrences IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 100 THEN RAISE; END IF;
    END;
    PERFORM pg_sleep(0.05);
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE TABLE "series_schedule_results" (
	"run_id" uuid NOT NULL,
	"occurrence_id" uuid NOT NULL,
	"calendar_updated_at" timestamp (3) with time zone NOT NULL,
	"market_id" uuid,
	"checks" jsonb,
	"calendar_change" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_schedule_results_run_id_occurrence_id_pk" PRIMARY KEY("run_id","occurrence_id"),
	CONSTRAINT "series_schedule_market_unique" UNIQUE("market_id"),
	CONSTRAINT "series_schedule_result_check" CHECK (("series_schedule_results"."market_id" IS NULL)=("series_schedule_results"."checks" IS NULL) AND
          ("series_schedule_results"."market_id" IS NULL)=("series_schedule_results"."calendar_change" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "series_schedule_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scheduled_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	"skipped" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "series_schedule_counts_check" CHECK ("series_schedule_runs"."skipped">=0 AND "series_schedule_runs"."failed">=0)
);
--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD COLUMN "calendar_change" jsonb;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD COLUMN "reviewed_calendar_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "series_schedule_results" ADD CONSTRAINT "series_schedule_results_run_id_series_schedule_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."series_schedule_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_schedule_results" ADD CONSTRAINT "series_schedule_results_occurrence_id_series_occurrences_id_fk" FOREIGN KEY ("occurrence_id") REFERENCES "public"."series_occurrences"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_schedule_results" ADD CONSTRAINT "series_schedule_results_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "series_schedule_occurrence_idx" ON "series_schedule_results" USING btree ("occurrence_id");--> statement-breakpoint
CREATE INDEX "series_schedule_slot_idx" ON "series_schedule_runs" USING btree ("scheduled_at","id");
--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE series_schedule_results, series_schedule_runs FROM buddha_app;
--> statement-breakpoint
GRANT UPDATE (finished_at, skipped, failed) ON TABLE series_schedule_runs TO buddha_app;
--> statement-breakpoint
GRANT UPDATE (calendar_change, reviewed_calendar_at) ON TABLE series_occurrences TO buddha_app;
