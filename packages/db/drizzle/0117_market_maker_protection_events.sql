-- #417. An empty history keeps every existing market on its current policy.
-- No automatic entry or backfill. The only transition here is into protection,
-- so one row per market also prevents duplicate entry under concurrent writes.
CREATE TABLE "market_maker_protection_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"market_id" uuid NOT NULL,
	"state" varchar(24) NOT NULL,
	"reason" varchar(24) NOT NULL,
	"liquidity_version" integer NOT NULL,
	"control_generation" bigint NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_maker_protection_events_state_check" CHECK ("market_maker_protection_events"."state" = 'protected'),
	CONSTRAINT "market_maker_protection_events_reason_check" CHECK ("market_maker_protection_events"."reason" IN ('directional_flow', 'cumulative_risk')),
	CONSTRAINT "market_maker_protection_events_generation_check" CHECK ("market_maker_protection_events"."control_generation" >= 1)
);
--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_events_runtime_fk" FOREIGN KEY ("market_id") REFERENCES "public"."market_maker_runtime"("market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_events_version_fk" FOREIGN KEY ("market_id","liquidity_version") REFERENCES "public"."market_liquidity_versions"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_protection_events_market_unique" ON "market_maker_protection_events" USING btree ("market_id");
--> statement-breakpoint
REVOKE UPDATE, DELETE ON TABLE market_maker_protection_events FROM buddha_app;
--> statement-breakpoint
-- Guard the observed control and liquidity version only at entry. Later
-- controls, closing and recall must leave this historical evidence intact.
-- As with 0099, direct inserts serialize on the same lock as application writes.
CREATE FUNCTION market_maker_protection_events_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  PERFORM 1
    FROM markets m
    JOIN market_maker_runtime r ON r.market_id = m.id
    JOIN market_liquidity_versions v ON v.market_id = m.id AND v.version = m.current_liquidity_version
    WHERE m.id = NEW.market_id AND m.status = 'open' AND v.m15_rules AND r.desired_enabled
      AND m.close_at > clock_timestamp()
      AND NOT EXISTS (SELECT 1 FROM reconciliation_holds h WHERE h.market_id = m.id AND h.recovered_at IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM market_pauses p
        WHERE p.market_id = m.id AND p.reason = 'ledger_failure'
          AND (p.ended_at IS NULL OR p.end_kind = 'closed_at_close')
          AND NOT EXISTS (SELECT 1 FROM reconciliation_recoveries rc WHERE rc.legacy_pause_id = p.id))
      AND v.version = NEW.liquidity_version AND r.control_generation = NEW.control_generation
    FOR UPDATE OF m;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'protection requires an open M15 market at the current version and control generation'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER market_maker_protection_events_guard BEFORE INSERT ON market_maker_protection_events
FOR EACH ROW EXECUTE FUNCTION market_maker_protection_events_guard();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_protection_events_guard() FROM PUBLIC, buddha_app;
