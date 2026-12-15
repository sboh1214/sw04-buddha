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
ALTER TABLE "orders" ADD COLUMN "maker_quote_insert_txid" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "maker_quote_unposted" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
-- A single maker cycle can withdraw several new levels inside a savepoint.
-- Use the epoch-aware top-level xid at INSERT. The cancellation's xmin alone
-- also matches older, genuinely posted quotes withdrawn in that transaction.
-- Existing rows keep NULL/false. No timestamp comparison or historical rewrite.
CREATE FUNCTION orders_track_quote_intake() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.maker_quote_insert_txid IS NOT NULL OR NEW.maker_quote_unposted THEN
      RAISE EXCEPTION 'quote evidence is assigned at intake' USING ERRCODE='check_violation';
    END IF;
    -- Trigger name sorts after orders_stamp_maker_strategy (0124).
    IF NEW.maker_strategy IS NOT NULL THEN
      NEW.maker_quote_insert_txid:=pg_current_xact_id()::text;
    END IF;
  ELSIF NEW.maker_quote_insert_txid IS DISTINCT FROM OLD.maker_quote_insert_txid
     OR NEW.maker_quote_unposted IS DISTINCT FROM OLD.maker_quote_unposted THEN
    RAISE EXCEPTION 'quote evidence is immutable' USING ERRCODE='check_violation';
  ELSIF OLD.maker_quote_insert_txid=pg_current_xact_id()::text THEN
    NEW.maker_quote_unposted:=true;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER orders_track_quote_intake BEFORE INSERT ON orders
  FOR EACH ROW WHEN (NEW.maker_quote_insert_txid IS NOT NULL OR NEW.maker_quote_unposted
    OR (NEW.time_in_force='gtc' AND NEW.status IN ('open','partially_filled')))
  EXECUTE FUNCTION orders_track_quote_intake();
--> statement-breakpoint
CREATE TRIGGER orders_track_quote_exit BEFORE UPDATE OF status,maker_quote_insert_txid,maker_quote_unposted ON orders
  FOR EACH ROW WHEN (NEW.maker_quote_insert_txid IS DISTINCT FROM OLD.maker_quote_insert_txid
    OR NEW.maker_quote_unposted IS DISTINCT FROM OLD.maker_quote_unposted
    OR (OLD.maker_quote_insert_txid IS NOT NULL AND NEW.status IN ('cancelled','expired')))
  EXECUTE FUNCTION orders_track_quote_intake();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION orders_track_quote_intake() FROM PUBLIC, buddha_app;
