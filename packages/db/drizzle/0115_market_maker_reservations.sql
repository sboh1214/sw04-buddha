CREATE TABLE "market_maker_reservations" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"reserved_worst_loss_coin" numeric(38, 0) NOT NULL,
	CONSTRAINT "market_maker_reservations_loss_check" CHECK ("market_maker_reservations"."reserved_worst_loss_coin" >= 0 AND "market_maker_reservations"."reserved_worst_loss_coin" <> 'NaN'::numeric)
);
--> statement-breakpoint
ALTER TABLE "market_maker_reservations" ADD CONSTRAINT "market_maker_reservations_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- #414. No backfill: a missing reservation is read from its source assets and
-- live orders. The cycle upserts the final value under the market lock. Discard
-- the old value immediately on a source change, never in a deferred trigger
-- that could erase the cycle's replacement at commit.
REVOKE DELETE ON TABLE market_maker_reservations FROM buddha_app;
--> statement-breakpoint
CREATE FUNCTION market_maker_reservations_invalidate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_TABLE_NAME = 'balances' THEN
    DELETE FROM market_maker_reservations r USING ledger_accounts f
      WHERE f.id = NEW.account_id AND f.kind = 'market_maker_funds'
        AND r.market_id = f.market_id;
  ELSIF TG_TABLE_NAME = 'ledger_entries' THEN
    -- A treasury correction for another account does not move bot capital.
    DELETE FROM market_maker_reservations r USING ledger_accounts f
      WHERE r.market_id = NEW.market_id AND f.market_id = r.market_id
        AND f.kind = 'market_maker_funds' AND f.id IN (NEW.from_account_id, NEW.to_account_id);
  ELSIF TG_TABLE_NAME = 'market_maker_recalls' THEN
    -- A terminal zero recall has no balance movement or ledger entry.
    DELETE FROM market_maker_reservations WHERE market_id = NEW.market_id;
  ELSE
    -- The fund owner is the only order or position holder affecting this
    -- market's reservation. Orders have immutable keys. A position may move
    -- or disappear, in which case its previous owner matters as well.
    IF TG_OP = 'DELETE' OR (TG_OP = 'UPDATE' AND
        (NEW.market_id, NEW.user_id) IS DISTINCT FROM (OLD.market_id, OLD.user_id)) THEN
      DELETE FROM market_maker_reservations r USING ledger_accounts f
        WHERE r.market_id = OLD.market_id AND f.market_id = r.market_id
          AND f.kind = 'market_maker_funds' AND f.owner_id = OLD.user_id;
    END IF;
    IF TG_OP <> 'DELETE' THEN
      DELETE FROM market_maker_reservations r USING ledger_accounts f
        WHERE r.market_id = NEW.market_id AND f.market_id = r.market_id
          AND f.kind = 'market_maker_funds' AND f.owner_id = NEW.user_id;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION market_maker_reservations_invalidate() FROM PUBLIC, buddha_app;
--> statement-breakpoint
-- A fully filled or rejected order never rests. A fill changes the assets.
CREATE TRIGGER orders_reservation_insert AFTER INSERT ON orders
  FOR EACH ROW WHEN (NEW.status IN ('open', 'partially_filled'))
  EXECUTE FUNCTION market_maker_reservations_invalidate();
--> statement-breakpoint
CREATE TRIGGER orders_reservation_update AFTER UPDATE OF status, filled_qty ON orders
  FOR EACH ROW WHEN (OLD.status <> NEW.status OR OLD.filled_qty <> NEW.filled_qty)
  EXECUTE FUNCTION market_maker_reservations_invalidate();
--> statement-breakpoint
CREATE TRIGGER positions_reservation_change
  AFTER INSERT OR UPDATE OF user_id, market_id, outcome, qty, locked_qty, settled OR DELETE ON positions
  FOR EACH ROW EXECUTE FUNCTION market_maker_reservations_invalidate();
--> statement-breakpoint
-- 0060 gives only personal balances a user_id. Skip them before entering PL/pgSQL.
CREATE TRIGGER balances_reservation_change
  AFTER UPDATE OF available_coin, locked_coin, ledger_coin ON balances
  FOR EACH ROW WHEN (NEW.user_id IS NULL AND
    (OLD.available_coin, OLD.locked_coin, OLD.ledger_coin)
      IS DISTINCT FROM (NEW.available_coin, NEW.locked_coin, NEW.ledger_coin))
  EXECUTE FUNCTION market_maker_reservations_invalidate();
--> statement-breakpoint
-- Both initial allocations and increases record BOT_ALLOCATION.
CREATE TRIGGER ledger_entries_reservation_capital AFTER INSERT ON ledger_entries
  FOR EACH ROW WHEN (NEW.type IN ('BOT_ALLOCATION', 'BOT_RECALL', 'RECONCILIATION_CORRECTION'))
  EXECUTE FUNCTION market_maker_reservations_invalidate();
--> statement-breakpoint
CREATE TRIGGER market_maker_recalls_reservation_end AFTER INSERT ON market_maker_recalls
  FOR EACH ROW EXECUTE FUNCTION market_maker_reservations_invalidate();
