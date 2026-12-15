CREATE TABLE "issue_draft_match_blocks" (
	"run_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	CONSTRAINT "issue_draft_match_blocks_run_id_market_id_pk" PRIMARY KEY("run_id","market_id")
);
--> statement-breakpoint
CREATE TABLE "issue_question_dismissals" (
	"issue_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"admin_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_question_dismissals_issue_id_market_id_pk" PRIMARY KEY("issue_id","market_id"),
	CONSTRAINT "issue_question_dismissal_reason_check" CHECK (length(btrim("issue_question_dismissals"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "urgent_issue_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_id" text NOT NULL,
	"kind" varchar(8) NOT NULL,
	"input" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone,
	"deferred_item_id" uuid,
	"reason" varchar(32),
	CONSTRAINT "urgent_issue_request_check" CHECK ("urgent_issue_requests"."kind" IN ('link','keyword')
    AND ("urgent_issue_requests"."input" IS NOT NULL) = ("urgent_issue_requests"."claimed_at" IS NULL AND "urgent_issue_requests"."finished_at" IS NULL)
    AND ("urgent_issue_requests"."input" IS NULL OR length(btrim("urgent_issue_requests"."input")) BETWEEN 1 AND 500)
    AND ("urgent_issue_requests"."reason" IS NULL OR "urgent_issue_requests"."finished_at" IS NOT NULL)
    AND ("urgent_issue_requests"."deferred_item_id" IS NULL OR ("urgent_issue_requests"."kind" = 'link' AND "urgent_issue_requests"."reason" IS NOT DISTINCT FROM 'archive_pending'))
    AND ("urgent_issue_requests"."finished_at" IS NULL OR "urgent_issue_requests"."claimed_at" IS NOT NULL OR "urgent_issue_requests"."reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "urgent_issue_results" (
	"request_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"generated_market_id" uuid,
	"reason" varchar(32),
	CONSTRAINT "urgent_issue_results_request_id_issue_id_pk" PRIMARY KEY("request_id","issue_id"),
	CONSTRAINT "urgent_issue_outcome_check" CHECK (("urgent_issue_results"."generated_market_id" IS NULL) <> ("urgent_issue_results"."reason" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "issue_draft_match_blocks" ADD CONSTRAINT "issue_draft_match_blocks_run_id_issue_draft_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."issue_draft_runs"("run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_match_blocks" ADD CONSTRAINT "issue_draft_match_candidate_fk" FOREIGN KEY ("issue_id","market_id") REFERENCES "public"."issue_question_candidates"("issue_id","market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question_dismissals" ADD CONSTRAINT "issue_question_dismissals_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question_dismissals" ADD CONSTRAINT "issue_question_dismissal_candidate_fk" FOREIGN KEY ("issue_id","market_id") REFERENCES "public"."issue_question_candidates"("issue_id","market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_requests" ADD CONSTRAINT "urgent_issue_requests_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_requests" ADD CONSTRAINT "urgent_issue_requests_deferred_item_id_collected_items_id_fk" FOREIGN KEY ("deferred_item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_results" ADD CONSTRAINT "urgent_issue_results_request_id_urgent_issue_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."urgent_issue_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_results" ADD CONSTRAINT "urgent_issue_results_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_results" ADD CONSTRAINT "urgent_issue_results_generated_market_id_markets_id_fk" FOREIGN KEY ("generated_market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "urgent_issue_admin_idx" ON "urgent_issue_requests" USING btree ("admin_id","created_at");--> statement-breakpoint
CREATE INDEX "urgent_issue_deferred_idx" ON "urgent_issue_requests" USING btree ("deferred_item_id") WHERE "urgent_issue_requests"."deferred_item_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "urgent_issue_expiry_idx" ON "urgent_issue_requests" USING btree ("created_at") WHERE "urgent_issue_requests"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX "urgent_issue_results_issue_idx" ON "urgent_issue_results" USING btree ("issue_id");--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE issue_draft_match_blocks, issue_question_dismissals, urgent_issue_results, urgent_issue_requests FROM buddha_app;
--> statement-breakpoint
GRANT UPDATE (input, claimed_at, finished_at, deferred_item_id, reason) ON TABLE urgent_issue_requests TO buddha_app;
--> statement-breakpoint
CREATE TRIGGER issue_question_dismissals_no_automation BEFORE INSERT OR UPDATE OF admin_id ON issue_question_dismissals
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');
--> statement-breakpoint
CREATE TRIGGER urgent_issue_requests_no_automation BEFORE INSERT OR UPDATE OF admin_id ON urgent_issue_requests
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');
--> statement-breakpoint
-- Queued -> claimed -> finished, or queued -> failed without dispatch.
-- Do not restore a cleared input, reset a claim or revise a terminal receipt.
CREATE FUNCTION guard_urgent_issue_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.finished_at IS NOT NULL OR NEW.input IS NOT NULL
    OR (OLD.claimed_at IS NOT NULL AND (NEW.claimed_at IS DISTINCT FROM OLD.claimed_at OR NEW.finished_at IS NULL)) THEN
    RAISE EXCEPTION 'invalid urgent request transition' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER urgent_issue_transition BEFORE UPDATE ON urgent_issue_requests
  FOR EACH ROW EXECUTE FUNCTION guard_urgent_issue_request();
