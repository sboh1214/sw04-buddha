CREATE TABLE "market_maker_loss_windows" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"above_since" timestamp (3) with time zone NOT NULL,
	"loss_setting_at" timestamp (3) with time zone NOT NULL,
	"hold_setting_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "market_maker_loss_windows" ADD CONSTRAINT "market_maker_loss_windows_market_id_market_maker_runtime_market_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."market_maker_runtime"("market_id") ON DELETE restrict ON UPDATE no action;