CREATE TABLE "draft_reviews" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"entered_at" timestamp (3) with time zone NOT NULL,
	"urgent_at" timestamp (3) with time zone,
	"reviewer_id" text,
	"started_at" timestamp (3) with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"next_alert_at" timestamp (3) with time zone,
	"initial_alert_id" uuid,
	"reminder_alert_id" uuid,
	CONSTRAINT "draft_review_state_check" CHECK ("draft_reviews"."revision" >= 0
  AND ("draft_reviews"."started_at" IS NOT NULL OR "draft_reviews"."reviewer_id" IS NULL)
  AND ("draft_reviews"."urgent_at" IS NOT NULL OR ("draft_reviews"."next_alert_at" IS NULL AND "draft_reviews"."initial_alert_id" IS NULL))
  AND ("draft_reviews"."reminder_alert_id" IS NULL OR ("draft_reviews"."initial_alert_id" IS NOT NULL AND "draft_reviews"."next_alert_at" IS NULL)))
);
--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_run_id_issue_draft_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."issue_draft_runs"("run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_reviewer_id_user_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_initial_alert_id_admin_alerts_id_fk" FOREIGN KEY ("initial_alert_id") REFERENCES "public"."admin_alerts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_reminder_alert_id_admin_alerts_id_fk" FOREIGN KEY ("reminder_alert_id") REFERENCES "public"."admin_alerts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "draft_reviews_due_idx" ON "draft_reviews" USING btree ("next_alert_at","run_id") WHERE "draft_reviews"."next_alert_at" is not null;--> statement-breakpoint
CREATE INDEX "draft_reviews_entry_idx" ON "draft_reviews" USING btree ("entered_at","run_id");--> statement-breakpoint
-- Acquire references to admin_alerts before locking its deliveries, as enqueueAdminAlert does.
ALTER TABLE "admin_alert_deliveries" DROP CONSTRAINT "admin_alert_deliveries_reason_check";--> statement-breakpoint
ALTER TABLE "admin_alert_deliveries" ADD CONSTRAINT "admin_alert_deliveries_reason_check" CHECK (("admin_alert_deliveries"."status" = 'not_sent') = ("admin_alert_deliveries"."reason" IS NOT NULL) AND ("admin_alert_deliveries"."reason" IS NULL OR "admin_alert_deliveries"."reason" IN ('channel_off', 'not_admin', 'no_consent', 'no_contact', 'sms_daily_limit', 'review_closed')));--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE draft_reviews FROM buddha_app;
--> statement-breakpoint
GRANT UPDATE (urgent_at, reviewer_id, started_at, revision, next_alert_at, initial_alert_id, reminder_alert_id)
  ON TABLE draft_reviews TO buddha_app;
--> statement-breakpoint
CREATE TRIGGER draft_reviews_no_automation BEFORE INSERT OR UPDATE OF reviewer_id ON draft_reviews
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('reviewer_id');
