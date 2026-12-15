CREATE TABLE "issue_evidence" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"issue_id" uuid NOT NULL,
	"category_id" integer,
	"market_id" uuid,
	"calendar_event_id" uuid,
	"calendar_match_key" varchar(64),
	"wire" text,
	"classification" varchar(32) NOT NULL,
	"run_id" uuid,
	"approval_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_evidence_run_key" UNIQUE("run_id"),
	CONSTRAINT "issue_evidence_classification_check" CHECK ("issue_evidence"."classification" IN ('classified', 'skipped_no_body', 'skipped_unapproved', 'skipped_incomplete', 'skipped_disabled', 'skipped_no_categories', 'skipped_budget', 'skipped_invalid', 'failed', 'pending')
    AND ("issue_evidence"."classification" <> 'classified' OR ("issue_evidence"."run_id" IS NOT NULL AND "issue_evidence"."approval_id" IS NOT NULL)))
);
--> statement-breakpoint
CREATE TABLE "issue_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_item_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_groups_lead_key" UNIQUE("lead_item_id")
);
--> statement-breakpoint
CREATE TABLE "issue_promotions" (
	"issue_id" uuid PRIMARY KEY NOT NULL,
	"admin_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_promotions_reason_check" CHECK (length(btrim("issue_promotions"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "source_article_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" integer NOT NULL,
	"feed_url" varchar(500) NOT NULL,
	"source_updated_at" timestamp (3) with time zone NOT NULL,
	"approved_by" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_article_approvals_source_key" UNIQUE("source_id"),
	CONSTRAINT "source_article_approvals_review_check" CHECK ("source_article_approvals"."feed_url" ~* '^https://' AND length(btrim("source_article_approvals"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "claude_runs" ADD COLUMN "article_approval_id" uuid;--> statement-breakpoint
ALTER TABLE "claude_runs" ADD COLUMN "matched_issue_id" uuid;--> statement-breakpoint
ALTER TABLE "claude_runs" ADD COLUMN "matched_market_id" uuid;--> statement-breakpoint
ALTER TABLE "collected_items" ADD COLUMN "wire" text;--> statement-breakpoint
ALTER TABLE "collected_items" ADD COLUMN "source_category_id" integer;--> statement-breakpoint
ALTER TABLE "collected_items" ADD COLUMN "title_fingerprint" varchar(64);--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_item_id_collected_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_calendar_event_id_calendar_events_id_fk" FOREIGN KEY ("calendar_event_id") REFERENCES "public"."calendar_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_run_id_claude_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."claude_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_groups" ADD CONSTRAINT "issue_groups_lead_item_id_collected_items_id_fk" FOREIGN KEY ("lead_item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_promotions" ADD CONSTRAINT "issue_promotions_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_promotions" ADD CONSTRAINT "issue_promotions_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_article_approvals" ADD CONSTRAINT "source_article_approvals_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_article_approvals" ADD CONSTRAINT "source_article_approvals_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "issue_evidence_group_idx" ON "issue_evidence" USING btree ("issue_id","item_id");--> statement-breakpoint
CREATE INDEX "collected_items_published_idx" ON "collected_items" USING btree ("published_at");--> statement-breakpoint
ALTER TABLE "claude_runs" ADD CONSTRAINT "claude_runs_article_receipt_check" CHECK (CASE WHEN "claude_runs"."prompt_version" = 'article-v1' AND "claude_runs"."status" = 'succeeded'
        THEN "claude_runs"."kind" = 'classification' AND "claude_runs"."article_approval_id" IS NOT NULL
        ELSE "claude_runs"."article_approval_id" IS NULL AND "claude_runs"."matched_issue_id" IS NULL AND "claude_runs"."matched_market_id" IS NULL END);
--> statement-breakpoint
-- #439. Revocation removes a current permission, never the admin audit event.
REVOKE UPDATE ON TABLE "source_article_approvals" FROM buddha_app;
--> statement-breakpoint
REVOKE DELETE, UPDATE ON TABLE "issue_groups", "issue_evidence", "issue_promotions" FROM buddha_app;
--> statement-breakpoint
-- Even a change followed immediately by a restore requires another explicit review.
CREATE FUNCTION invalidate_article_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM public.source_article_approvals WHERE source_id = OLD.id;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER allowed_sources_revoke_article_approval
AFTER UPDATE ON allowed_sources FOR EACH ROW
WHEN (OLD.* IS DISTINCT FROM NEW.*)
EXECUTE FUNCTION invalidate_article_approval();
--> statement-breakpoint
-- A second write in the same millisecond must invalidate the first reviewer's snapshot.
CREATE FUNCTION advance_source_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  NEW.updated_at := GREATEST(NEW.updated_at, OLD.updated_at + interval '1 millisecond');
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER allowed_sources_advance_revision BEFORE UPDATE ON allowed_sources
FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION advance_source_revision();
--> statement-breakpoint
GRANT UPDATE ("article_approval_id", "matched_issue_id", "matched_market_id") ON TABLE "claude_runs" TO buddha_app;
--> statement-breakpoint
CREATE TRIGGER source_article_approvals_no_automation BEFORE INSERT OR UPDATE OF approved_by ON source_article_approvals
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('approved_by');
--> statement-breakpoint
CREATE TRIGGER issue_promotions_no_automation BEFORE INSERT OR UPDATE OF admin_id ON issue_promotions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('admin_id');
