CREATE TABLE "market_maker_loss_budget_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"stopped" boolean NOT NULL,
	"budget_coin" numeric(38, 0) NOT NULL,
	"realized_coin" numeric(38, 0) NOT NULL,
	"reserved_coin" numeric(38, 0) NOT NULL,
	"alert_id" uuid,
	"change_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_maker_loss_budget_events_amounts_check" CHECK ("market_maker_loss_budget_events"."budget_coin" BETWEEN 1 AND 9007199254740991 AND
          "market_maker_loss_budget_events"."realized_coin" >= 0 AND "market_maker_loss_budget_events"."realized_coin" <> 'NaN'::numeric AND
          "market_maker_loss_budget_events"."reserved_coin" >= 0 AND "market_maker_loss_budget_events"."reserved_coin" <> 'NaN'::numeric),
	CONSTRAINT "market_maker_loss_budget_events_stop_check" CHECK ("market_maker_loss_budget_events"."stopped" = ("market_maker_loss_budget_events"."realized_coin" + "market_maker_loss_budget_events"."reserved_coin" >= "market_maker_loss_budget_events"."budget_coin") AND
          "market_maker_loss_budget_events"."stopped" = ("market_maker_loss_budget_events"."alert_id" IS NOT NULL) AND
          "market_maker_loss_budget_events"."stopped" = ("market_maker_loss_budget_events"."change_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "market_maker_loss_budget_events" ADD CONSTRAINT "market_maker_loss_budget_events_alert_id_admin_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."admin_alerts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_loss_budget_events" ADD CONSTRAINT "market_maker_loss_budget_events_change_id_admin_actions_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."admin_actions"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- #415. The application can append a stop or release, never rewrite history.
REVOKE UPDATE, DELETE ON TABLE market_maker_loss_budget_events FROM buddha_app;
