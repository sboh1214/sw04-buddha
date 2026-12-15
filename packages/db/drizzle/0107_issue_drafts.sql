CREATE TABLE "issue_draft_runs" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"issue_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"observed_at" timestamp (3) with time zone NOT NULL,
	"retry_of" uuid,
	"market_id" uuid,
	"generated_at" timestamp (3) with time zone,
	"pending_tags" text[],
	"theme_suggestion" text,
	"draft_checks" jsonb,
	"lifecycle_revision" integer DEFAULT 0 NOT NULL,
	"requested_at" timestamp (3) with time zone,
	"lifecycle" varchar(16),
	CONSTRAINT "issue_draft_market_key" UNIQUE("market_id"),
	CONSTRAINT "issue_draft_content_check" CHECK (
     ("issue_draft_runs"."market_id" IS NOT NULL) = ("issue_draft_runs"."generated_at" IS NOT NULL)
     AND ("issue_draft_runs"."market_id" IS NOT NULL) = ("issue_draft_runs"."lifecycle" IS NOT NULL)
     AND ("issue_draft_runs"."market_id" IS NOT NULL) = ("issue_draft_runs"."draft_checks" IS NOT NULL)
     AND ("issue_draft_runs"."lifecycle" IS NULL OR "issue_draft_runs"."lifecycle" IN ('active','rejected','discarded','requested','replaced'))
     AND "issue_draft_runs"."lifecycle_revision" >= 0
     AND ("issue_draft_runs"."lifecycle" IS NOT DISTINCT FROM 'requested') = ("issue_draft_runs"."requested_at" IS NOT NULL)
     AND ("issue_draft_runs"."pending_tags" IS NULL OR ("issue_draft_runs"."market_id" IS NOT NULL AND cardinality("issue_draft_runs"."pending_tags") <= 5))
     AND ("issue_draft_runs"."theme_suggestion" IS NULL OR "issue_draft_runs"."market_id" IS NOT NULL)
     AND ("issue_draft_runs"."draft_checks" IS NULL OR jsonb_typeof("issue_draft_runs"."draft_checks")='array'))
);
--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_run_id_claude_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."claude_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_item_id_collected_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_retry_of_markets_id_fk" FOREIGN KEY ("retry_of") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "issue_draft_current_idx" ON "issue_draft_runs" USING btree ("issue_id") WHERE "issue_draft_runs"."market_id" is not null and "issue_draft_runs"."lifecycle" <> 'replaced';--> statement-breakpoint
CREATE INDEX "issue_draft_issue_idx" ON "issue_draft_runs" USING btree ("issue_id","generated_at");--> statement-breakpoint
CREATE INDEX "issue_draft_created_idx" ON "issue_draft_runs" USING btree ("generated_at");
--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE "issue_draft_runs" FROM buddha_app;
--> statement-breakpoint
GRANT UPDATE ("market_id", "generated_at", "pending_tags", "theme_suggestion", "draft_checks", "lifecycle")
  ON TABLE "issue_draft_runs" TO buddha_app;
--> statement-breakpoint
CREATE FUNCTION issue_draft_keep_origin() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.market_id IS NOT NULL AND
      (NEW.market_id, NEW.generated_at, NEW.theme_suggestion, NEW.draft_checks)
        IS DISTINCT FROM (OLD.market_id, OLD.generated_at, OLD.theme_suggestion, OLD.draft_checks) THEN
    RAISE EXCEPTION 'issue draft origin is immutable' USING ERRCODE = '23514';
  END IF;
  -- A failed replacement returns to discarded on the same content version.
  -- Reject delayed replays, and never consume evidence older than a request.
  -- Submission deliberately writes active even for an active draft. A
  -- reversion after review must invalidate an earlier discard confirmation.
  IF OLD.lifecycle IS NOT NULL THEN
    NEW.lifecycle_revision := OLD.lifecycle_revision + 1;
    IF NEW.lifecycle IS DISTINCT FROM OLD.lifecycle THEN
      NEW.requested_at := CASE WHEN NEW.lifecycle = 'requested' THEN clock_timestamp() ELSE NULL END;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE TRIGGER issue_draft_keep_origin BEFORE UPDATE ON "issue_draft_runs"
  FOR EACH ROW EXECUTE FUNCTION issue_draft_keep_origin();
