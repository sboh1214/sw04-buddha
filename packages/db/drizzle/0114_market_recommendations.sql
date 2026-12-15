CREATE TABLE "market_recommendations" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"slot" integer,
	"status_event_id" bigint,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "market_recommendations_id_unique" UNIQUE("id"),
	CONSTRAINT "market_recommendations_slot_unique" UNIQUE("slot"),
	CONSTRAINT "market_recommendations_slot_check" CHECK ("market_recommendations"."slot" BETWEEN 1 AND 3),
	CONSTRAINT "market_recommendations_duration_check" CHECK ("market_recommendations"."expires_at" - "market_recommendations"."starts_at" BETWEEN interval '1 hour' AND interval '72 hours')
);
--> statement-breakpoint
ALTER TABLE "market_recommendations" ADD CONSTRAINT "market_recommendations_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_recommendations" ADD CONSTRAINT "market_recommendations_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- The draft-only account cannot author a public recommendation (ADR-0241).
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON market_recommendations
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');
