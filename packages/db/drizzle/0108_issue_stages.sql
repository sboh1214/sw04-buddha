CREATE TABLE "issue_question_candidates" (
	"issue_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"basis" varchar(16) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_question_candidates_issue_id_market_id_pk" PRIMARY KEY("issue_id","market_id"),
	CONSTRAINT "issue_question_candidate_basis_check" CHECK ("issue_question_candidates"."basis" IN ('classification','title','condition'))
);
--> statement-breakpoint
CREATE TABLE "issue_stage_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sequence" bigserial NOT NULL,
	"issue_id" uuid NOT NULL,
	"reports" integer NOT NULL,
	"stage" varchar(16) NOT NULL,
	"result_known" boolean NOT NULL,
	"admin_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_stage_decision_check" CHECK ("issue_stage_decisions"."reports" > 0 AND length(btrim("issue_stage_decisions"."reason")) > 0
    AND "issue_stage_decisions"."stage" IN ('reported','considering','announced','effective'))
);
--> statement-breakpoint
ALTER TABLE "claude_runs" DROP CONSTRAINT "claude_runs_article_receipt_check";--> statement-breakpoint
ALTER TABLE "claude_runs" ADD COLUMN "article_stage" varchar(16);--> statement-breakpoint
ALTER TABLE "claude_runs" ADD COLUMN "article_result_known" boolean;--> statement-breakpoint
ALTER TABLE "claude_runs" ADD COLUMN "same_question_market_id" uuid;--> statement-breakpoint
ALTER TABLE "issue_question_candidates" ADD CONSTRAINT "issue_question_candidates_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question_candidates" ADD CONSTRAINT "issue_question_candidates_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_stage_decisions" ADD CONSTRAINT "issue_stage_decisions_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_stage_decisions" ADD CONSTRAINT "issue_stage_decisions_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_stage_latest_idx" ON "issue_stage_decisions" USING btree ("issue_id","sequence");--> statement-breakpoint
ALTER TABLE "claude_runs" ADD CONSTRAINT "claude_runs_article_stage_check" CHECK (CASE WHEN "claude_runs"."prompt_version" = 'article-v2' AND "claude_runs"."status" = 'succeeded'
        THEN "claude_runs"."article_stage" IS NOT NULL AND "claude_runs"."article_stage" IN ('reported','considering','announced','effective','unclear')
          AND "claude_runs"."article_result_known" IS NOT NULL
        ELSE "claude_runs"."article_stage" IS NULL AND "claude_runs"."article_result_known" IS NULL AND "claude_runs"."same_question_market_id" IS NULL END);--> statement-breakpoint
ALTER TABLE "claude_runs" ADD CONSTRAINT "claude_runs_article_receipt_check" CHECK (CASE WHEN "claude_runs"."prompt_version" IN ('article-v1','article-v2') AND "claude_runs"."status" = 'succeeded'
        THEN "claude_runs"."kind" = 'classification' AND "claude_runs"."article_approval_id" IS NOT NULL
        ELSE "claude_runs"."article_approval_id" IS NULL AND "claude_runs"."matched_issue_id" IS NULL AND "claude_runs"."matched_market_id" IS NULL END);
--> statement-breakpoint
-- #442. Only settlement may complete an article receipt. The finish-once
-- trigger, the task-specific constraints and existing grants still apply.
GRANT UPDATE ("article_stage", "article_result_known", "same_question_market_id")
  ON TABLE "claude_runs" TO buddha_app;
--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE "issue_question_candidates", "issue_stage_decisions" FROM buddha_app;
--> statement-breakpoint
CREATE TRIGGER issue_stage_decisions_no_automation BEFORE INSERT OR UPDATE OF admin_id ON issue_stage_decisions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');
