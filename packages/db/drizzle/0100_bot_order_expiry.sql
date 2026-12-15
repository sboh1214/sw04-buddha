-- #424 (M15-D6, D25, Q6). Existing orders, including the demo bots', keep NULL. No default,
-- UPDATE, lock release or backfill. Timestamp precision matches the intake and fill clocks.
ALTER TABLE "orders" ADD COLUMN "expires_at" timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_expiry_check" CHECK ("orders"."expires_at" IS NULL OR ("orders"."time_in_force" = 'gtc' AND isfinite("orders"."expires_at")
        AND "orders"."expires_at" > "orders"."created_at"));--> statement-breakpoint
-- Deadlines belong only to newly resting bot GTC orders of marked markets. The application
-- reads the approved duration for a new order. An existing deadline survives partial fills,
-- cancellations, expiry and later setting changes. In-place refresh is separate (#425).
CREATE FUNCTION orders_check_expiry() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
      RAISE EXCEPTION 'order %: an existing deadline cannot change', OLD.id
        USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
    END IF;
  ELSIF NEW.expires_at IS NOT NULL AND (
    NEW.status NOT IN ('open', 'partially_filled')
    OR NOT EXISTS (SELECT 1 FROM "user" u
                   WHERE u.id = NEW.user_id AND u.account_type = 'market_maker')
    OR NOT EXISTS (SELECT 1 FROM markets m
                   JOIN market_liquidity_versions v ON v.market_id = m.id
                     AND v.version = m.current_liquidity_version
                   WHERE m.id = NEW.market_id AND v.m15_rules)
  ) THEN
    RAISE EXCEPTION 'only a resting market maker order on an M15 market takes a deadline'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_check_expiry
  BEFORE INSERT OR UPDATE OF expires_at ON "orders"
  FOR EACH ROW EXECUTE FUNCTION orders_check_expiry();--> statement-breakpoint
-- 0062's fill guard additionally enforces the exclusive deadline at the fill's own instant,
-- after holder locks. Keep the original trigger, function privileges and order lookups.
CREATE OR REPLACE FUNCTION fills_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  incoming orders%ROWTYPE;
  resting orders%ROWTYPE;
BEGIN
  SELECT * INTO incoming FROM orders o WHERE o.id = NEW.incoming_order_id;
  SELECT * INTO resting FROM orders o WHERE o.id = NEW.resting_order_id;
  IF incoming.id IS NULL OR resting.id IS NULL
     OR incoming.market_id <> NEW.market_id OR resting.market_id <> NEW.market_id
     OR incoming.user_id <> NEW.incoming_owner_id OR resting.user_id <> NEW.resting_owner_id THEN
    RAISE EXCEPTION 'a fill names two orders of its market and their owners'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.incoming_account_type IS DISTINCT FROM
       (SELECT u.account_type FROM "user" u WHERE u.id = NEW.incoming_owner_id)
     OR NEW.resting_account_type IS DISTINCT FROM
       (SELECT u.account_type FROM "user" u WHERE u.id = NEW.resting_owner_id) THEN
    RAISE EXCEPTION 'a fill records its owners'' account types as they are'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NOT is_human_account_type(NEW.incoming_account_type)
     AND NOT is_human_account_type(NEW.resting_account_type) THEN
    RAISE EXCEPTION 'a fill never meets two accounts of one self-trade group'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF incoming.outcome <> NEW.outcome OR incoming.side <> NEW.side
     OR (NEW.side = 'buy' AND NEW.price_coin > incoming.protected_limit_price)
     OR (NEW.side = 'sell' AND NEW.price_coin < incoming.protected_limit_price) THEN
    RAISE EXCEPTION 'a fill is the incoming order''s contract within its protected limit'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF resting.status NOT IN ('open', 'partially_filled') OR resting.time_in_force <> 'gtc'
     OR (resting.expires_at IS NOT NULL AND NEW.created_at >= resting.expires_at)
     OR resting.qty - resting.filled_qty < NEW.qty
     OR resting.arrival_seq >= incoming.arrival_seq THEN
    RAISE EXCEPTION 'a fill meets a resting order that is live, arrived before and still has %',
      NEW.qty
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NOT (CASE NEW.kind
       WHEN 'trade' THEN resting.outcome = NEW.outcome AND resting.side <> NEW.side
         AND NEW.price_coin = resting.protected_limit_price
       ELSE resting.outcome <> NEW.outcome AND resting.side = 'buy'
         AND NEW.price_coin = 100 - resting.protected_limit_price
     END) THEN
    RAISE EXCEPTION 'a % fill meets the resting order its kind meets, at its price', NEW.kind
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;
