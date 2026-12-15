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
--> statement-breakpoint
-- The decision and its evidence must be NEW in this transaction. A reference
-- to an unrelated action (or reusing a previous increase) cannot lift a stop.
CREATE FUNCTION market_maker_loss_budget_event_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE prior market_maker_loss_budget_events%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('buddha:market-maker-reservations'));
  SELECT * INTO prior FROM market_maker_loss_budget_events
    WHERE id <> NEW.id ORDER BY id DESC LIMIT 1;
  IF prior.id >= NEW.id OR coalesce(prior.stopped, false) = NEW.stopped THEN
    RAISE EXCEPTION 'invalid loss budget transition' USING ERRCODE = '23514';
  END IF;
  IF NEW.stopped THEN
    IF NOT EXISTS (
      SELECT 1 FROM admin_alerts a
      WHERE a.id = NEW.alert_id AND a.type = 'market_maker_loss_budget'
        AND a.urgency = 'urgent' AND a.xmin = pg_current_xact_id()::xid
        AND a.params @> jsonb_build_object('budgetCoin', NEW.budget_coin::text,
          'realizedCoin', NEW.realized_coin::text, 'reservedCoin', NEW.reserved_coin::text)
    ) THEN
      RAISE EXCEPTION 'loss budget stop needs its alert' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.budget_coin <= prior.budget_coin OR NOT EXISTS (
    SELECT 1 FROM admin_actions a JOIN release_settings s ON s.key = a.target_id
    WHERE a.id = NEW.change_id AND a.type = 'release_setting_change'
      AND a.target_type = 'release_setting' AND s.key = 'market_maker.loss_budget_coin'
      AND a.xmin = pg_current_xact_id()::xid AND s.xmin = a.xmin
      AND s.updated_by = a.admin_id AND a.created_at = s.updated_at
      AND s.value = to_jsonb(NEW.budget_coin) AND a.payload ->> 'key' = s.key
      AND a.payload -> 'after' = jsonb_build_object('status', s.status::text, 'value', s.value)
      AND jsonb_typeof(a.payload #> '{before,value}') = 'number'
      AND (a.payload #>> '{before,value}')::numeric < NEW.budget_coin
  ) THEN
    RAISE EXCEPTION 'loss budget release needs a new audited increase' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER market_maker_loss_budget_event_guard
  AFTER INSERT ON market_maker_loss_budget_events
  FOR EACH ROW EXECUTE FUNCTION market_maker_loss_budget_event_guard();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_loss_budget_event_guard() FROM PUBLIC, buddha_app;
