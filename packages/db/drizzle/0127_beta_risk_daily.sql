CREATE TABLE "beta_risk_daily" (
	"day" date PRIMARY KEY NOT NULL,
	"observations" integer NOT NULL,
	"missed" integer NOT NULL,
	"max_held_loss_coin" numeric(38, 0),
	"max_reserved_loss_coin" numeric(38, 0),
	CONSTRAINT "beta_risk_daily_samples_check" CHECK ("beta_risk_daily"."observations" >= 0 AND "beta_risk_daily"."missed" >= 0 AND
      ("beta_risk_daily"."observations" > 0 OR "beta_risk_daily"."missed" > 0)),
	CONSTRAINT "beta_risk_daily_peaks_check" CHECK (
      ("beta_risk_daily"."observations" = 0 AND "beta_risk_daily"."max_held_loss_coin" IS NULL AND "beta_risk_daily"."max_reserved_loss_coin" IS NULL)
      OR ("beta_risk_daily"."observations" > 0 AND "beta_risk_daily"."max_held_loss_coin" IS NOT NULL AND "beta_risk_daily"."max_reserved_loss_coin" IS NOT NULL
        AND "beta_risk_daily"."max_held_loss_coin" >= 0 AND "beta_risk_daily"."max_reserved_loss_coin" >= "beta_risk_daily"."max_held_loss_coin"
        AND "beta_risk_daily"."max_reserved_loss_coin" <> 'NaN'::numeric))
);
--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD COLUMN "unposted_order_id" uuid;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_events_unposted_order_id_orders_id_fk" FOREIGN KEY ("unposted_order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_protection_unposted_unique" ON "market_maker_protection_events" USING btree ("unposted_order_id") WHERE "market_maker_protection_events"."unposted_order_id" IS NOT NULL;
--> statement-breakpoint
-- Only a protection transition withdrawing its incoming remainder carries
-- evidence. Separate DB clock reads and savepoints make post-hoc time or
-- xmin equality between the order and fills unsafe. No historical backfill.
CREATE FUNCTION market_maker_unposted_check() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.state<>'protected' OR NOT EXISTS (
    SELECT 1 FROM orders o
    WHERE o.id=NEW.unposted_order_id AND o.market_id=NEW.market_id
      AND o.maker_strategy IS NOT NULL AND o.time_in_force='gtc'
      AND o.renewed_at IS NULL AND market_maker_control_current_write(o.xmin)
      AND ((o.status='cancelled' AND o.cancel_reason='by_owner') OR o.status='expired')
      AND NOT EXISTS (SELECT 1 FROM fills f WHERE f.resting_order_id=o.id)
      AND o.filled_qty=coalesce((SELECT sum(f.qty) FROM fills f
        WHERE f.incoming_order_id=o.id AND market_maker_control_current_write(f.xmin)),0)
  ) THEN
    RAISE EXCEPTION 'unposted quote requires this intake and its protection withdrawal'
      USING ERRCODE='check_violation', CONSTRAINT=TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER market_maker_unposted_check BEFORE INSERT ON market_maker_protection_events
  FOR EACH ROW WHEN (NEW.unposted_order_id IS NOT NULL) EXECUTE FUNCTION market_maker_unposted_check();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_unposted_check() FROM PUBLIC, buddha_app;
