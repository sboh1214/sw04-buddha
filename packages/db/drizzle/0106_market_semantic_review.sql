CREATE TABLE "market_semantic_reviews" (
	"run_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"content_version" integer NOT NULL,
	"request_id" uuid,
	"requested_by" text NOT NULL,
	"requested_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_semantic_reviews_version_check" CHECK ("market_semantic_reviews"."content_version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "market_validation_runs" ADD COLUMN "result_unconfirmed_reason" text;--> statement-breakpoint
ALTER TABLE "claude_runs" ADD COLUMN "semantic_warnings" varchar(32)[];--> statement-breakpoint
ALTER TABLE "market_semantic_reviews" ADD CONSTRAINT "market_semantic_reviews_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_semantic_reviews" ADD CONSTRAINT "market_semantic_reviews_request_id_approval_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_semantic_reviews" ADD CONSTRAINT "market_semantic_reviews_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_semantic_reviews_version_idx" ON "market_semantic_reviews" USING btree ("market_id","content_version","requested_at");--> statement-breakpoint
ALTER TABLE "market_validation_runs" ADD CONSTRAINT "market_validation_runs_result_unconfirmed_check" CHECK (("market_validation_runs"."result_unconfirmed_reason" IS NOT NULL) = ("market_validation_runs"."occasion" = 'approval' AND "market_validation_runs"."checks" @> '[{"check":"claudeResultKnown","passed":false}]'::jsonb)
        AND ("market_validation_runs"."result_unconfirmed_reason" IS NULL OR btrim("market_validation_runs"."result_unconfirmed_reason") <> ''));--> statement-breakpoint
ALTER TABLE "claude_runs" ADD CONSTRAINT "claude_runs_semantic_review_check" CHECK (CASE WHEN "claude_runs"."prompt_version" = 'semantic-v1' AND "claude_runs"."status" = 'succeeded'
        THEN "claude_runs"."kind" = 'validation' AND "claude_runs"."trigger" = 'manual'
          AND "claude_runs"."result" = '{"categoryIds":[]}'::jsonb
          AND "claude_runs"."semantic_warnings" IS NOT NULL AND cardinality("claude_runs"."semantic_warnings") <= 3
          AND "claude_runs"."semantic_warnings" <@ ARRAY['claudeTitleMismatch','claudeAllegationAsFact','claudeResultKnown']::varchar[]
        ELSE "claude_runs"."semantic_warnings" IS NULL END);
--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE "market_semantic_reviews" FROM buddha_app;
--> statement-breakpoint
GRANT UPDATE ("semantic_warnings") ON TABLE "claude_runs" TO buddha_app;
--> statement-breakpoint
CREATE TRIGGER market_semantic_reviews_no_automation BEFORE INSERT OR UPDATE OF requested_by ON market_semantic_reviews
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('requested_by');
