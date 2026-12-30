-- Ledger guards: the entries, the ledger accounts and their balances, orders and fills,
-- settlement records, 대사 (reconciliation), fill classifications and realizations, and
-- re-grants. See 0002_account_guards.sql for what holds in every guard file.

-- Which ledger accounts each entry type moves Coin between: the SQL copy of LEDGER_ENTRY_RULES'
-- pairs (@buddha/shared ledger.ts), '-' standing for a mint's from-side or a burn's to-side.
-- Pairs, not a product of the sides' kinds: a correction takes no user's Coin and a pair's burn
-- returns to the bot's funds only. ledger.test.ts (@buddha/db) keeps the two equal for every
-- type and pair.
CREATE FUNCTION ledger_entry_direction_allowed(entry_type text, from_kind text, to_kind text)
RETURNS boolean
LANGUAGE sql IMMUTABLE AS $$
  SELECT (entry_type, coalesce(from_kind, '-'), coalesce(to_kind, '-')) IN (VALUES
    ('START_GRANT', '-', 'user'),
    ('TREASURY_MINT', '-', 'treasury'),
    ('BOT_ALLOCATION', 'treasury', 'market_maker_funds'),
    ('BOT_RECALL', 'market_maker_funds', 'treasury'),
    ('PAIR_MINT_COLLATERAL', 'user', 'market_collateral'),
    ('PAIR_MINT_COLLATERAL', 'market_maker_funds', 'market_collateral'),
    ('PAIR_BURN_RETURN', 'market_collateral', 'market_maker_funds'),
    ('TRADE_FILL', 'user', 'user'),
    ('TRADE_FILL', 'user', 'market_maker_funds'),
    ('TRADE_FILL', 'market_maker_funds', 'user'),
    ('SETTLEMENT_PAYOUT', 'market_collateral', 'user'),
    ('SETTLEMENT_PAYOUT', 'market_collateral', 'market_maker_funds'),
    ('CLOSURE_FORFEIT', 'user', '-'),
    ('RECONCILIATION_CORRECTION', 'treasury', 'user'),
    ('RECONCILIATION_CORRECTION', 'treasury', 'market_collateral'),
    ('RECONCILIATION_CORRECTION', 'market_collateral', 'treasury'),
    ('RECONCILIATION_CORRECTION', 'treasury', 'market_maker_funds'),
    ('RECONCILIATION_CORRECTION', 'market_maker_funds', 'treasury'),
    ('DEPOSIT', '-', 'user'),
    ('BONUS', '-', 'user'),
    ('PAYMENT_CANCEL', 'user', '-'),
    ('PAYMENT_CANCEL_REVERSAL', '-', 'user'),
    ('REGRANT', '-', 'user'),
    ('JUDGEMENT_COMPENSATION', '-', 'user')
  );
$$;--> statement-breakpoint
-- A ledger account's total after its latest entry, or 0 before its first: what its `balances`
-- row must carry as `ledger_coin`. The latest by id, one probe of each side's (account, id)
-- index, as `ledger_entries_check` keeps one account's ids in commit order. Never by
-- `created_at`, which follows the wall clock: a clock stepped back would make an older entry
-- the latest and refuse every write on the account until it caught up. The table is named with
-- its schema, so that a session's temporary table cannot answer the guards below.
CREATE FUNCTION ledger_account_last_after(of_account bigint) RETURNS bigint
LANGUAGE sql STABLE AS $$
  SELECT coalesce((
    SELECT latest.after FROM (
      (SELECT e.id, e.from_balance_after_coin AS after FROM public.ledger_entries e
        WHERE e.from_account_id = of_account ORDER BY e.id DESC LIMIT 1)
      UNION ALL
      (SELECT e.id, e.to_balance_after_coin AS after FROM public.ledger_entries e
        WHERE e.to_account_id = of_account ORDER BY e.id DESC LIMIT 1)
    ) latest
    ORDER BY latest.id DESC
    LIMIT 1
  ), 0);
$$;--> statement-breakpoint
-- An entry is one its type allows (`recordLedgerEntry` checks the same first):
-- - its (from, to) pair is `ledger_entry_direction_allowed`'s;
-- - its market: a market's account (the collateral, a 마켓메이커 자금) names the entry's own market.
--   With neither, only a fill between two people and a 판정 오류 보상 name one, and must
--   (LEDGER_ENTRY_RULES `market: 'required'`);
-- - each side's total after it continues that account's chain, so an account's latest entry
--   always says its ledger total.
-- The chain is read with both accounts' balance rows locked (FOR UPDATE, ascending) to the
-- commit, so no two entries chain from one total. The id is past each account's latest and no
-- greater than the sequence has handed out: buddha_app may name an id, and one below the latest
-- would hide its entry from the COMMIT check, one far ahead would make every later entry look
-- older than it.
CREATE FUNCTION ledger_entries_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  from_kind text;
  from_market uuid;
  to_kind text;
  to_market uuid;
  latest_id bigint;
BEGIN
  IF NEW.from_account_id IS NOT NULL THEN
    SELECT a.kind::text, a.market_id INTO from_kind, from_market
      FROM ledger_accounts a WHERE a.id = NEW.from_account_id;
  END IF;
  IF NEW.to_account_id IS NOT NULL THEN
    SELECT a.kind::text, a.market_id INTO to_kind, to_market
      FROM ledger_accounts a WHERE a.id = NEW.to_account_id;
  END IF;
  IF NOT ledger_entry_direction_allowed(NEW.type::text, from_kind, to_kind) THEN
    RAISE EXCEPTION 'a % event does not move Coin from % to %', NEW.type,
      coalesce(from_kind, 'a mint'), coalesce(to_kind, 'a burn')
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF (from_market IS NOT NULL AND from_market IS DISTINCT FROM NEW.market_id)
     OR (to_market IS NOT NULL AND to_market IS DISTINCT FROM NEW.market_id)
     OR (from_market IS NULL AND to_market IS NULL
         AND (NEW.market_id IS NOT NULL)
             <> (NEW.type::text IN ('TRADE_FILL', 'JUDGEMENT_COMPENSATION'))) THEN
    RAISE EXCEPTION 'a % event names the market of its accounts, and only then a market', NEW.type
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  PERFORM 1 FROM balances b
   WHERE b.account_id IN (NEW.from_account_id, NEW.to_account_id)
   ORDER BY b.account_id
     FOR UPDATE;
  SELECT max(latest.id) INTO latest_id FROM (
    (SELECT e.id FROM ledger_entries e WHERE e.from_account_id = NEW.from_account_id
      ORDER BY e.id DESC LIMIT 1)
    UNION ALL
    (SELECT e.id FROM ledger_entries e WHERE e.to_account_id = NEW.from_account_id
      ORDER BY e.id DESC LIMIT 1)
    UNION ALL
    (SELECT e.id FROM ledger_entries e WHERE e.from_account_id = NEW.to_account_id
      ORDER BY e.id DESC LIMIT 1)
    UNION ALL
    (SELECT e.id FROM ledger_entries e WHERE e.to_account_id = NEW.to_account_id
      ORDER BY e.id DESC LIMIT 1)
  ) latest;
  IF NEW.id <= coalesce(latest_id, 0)
     OR NEW.id > coalesce(pg_sequence_last_value('public.ledger_entries_id_seq'::regclass), 0) THEN
    RAISE EXCEPTION 'a % event takes an id after its accounts'' latest events, from the sequence',
      NEW.type
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF (NEW.from_account_id IS NOT NULL AND NEW.from_balance_after_coin
        IS DISTINCT FROM ledger_account_last_after(NEW.from_account_id) - NEW.amount_coin)
     OR (NEW.to_account_id IS NOT NULL AND NEW.to_balance_after_coin
        IS DISTINCT FROM ledger_account_last_after(NEW.to_account_id) + NEW.amount_coin) THEN
    RAISE EXCEPTION 'a % event does not continue its accounts'' totals', NEW.type
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER ledger_entries_check
  BEFORE INSERT ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION ledger_entries_check();--> statement-breakpoint
-- An entry is a permanent fact (PLAN 5.6). A mistake is answered by another entry, a 대사 정정
-- (#93), never by an edit.
CREATE FUNCTION ledger_entries_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger entry % is a permanent record and takes no %', OLD.id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER ledger_entries_keep_record
  BEFORE UPDATE OR DELETE ON "ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION ledger_entries_keep_record();--> statement-breakpoint
-- A ledger account never changes or goes, as its entries name it. A `user` one belongs to a
-- person (`is_human_account`: admins and closed accounts too), and a 마켓메이커 자금 to the operating
-- account, never a person (ADR-0107 결정 2). The shape CHECK holds the rest.
CREATE FUNCTION ledger_accounts_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'ledger account % is a permanent record and takes no %', OLD.id, TG_OP
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.kind = 'user' AND NOT is_human_account(NEW.owner_id) THEN
    RAISE EXCEPTION 'account % is not a person''s: it has no user ledger account', NEW.owner_id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.kind = 'market_maker_funds' AND is_human_account(NEW.owner_id) THEN
    RAISE EXCEPTION 'account % is a person''s: it holds no 마켓메이커 자금', NEW.owner_id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER ledger_accounts_check
  BEFORE INSERT OR UPDATE OR DELETE ON "ledger_accounts"
  FOR EACH ROW EXECUTE FUNCTION ledger_accounts_check();--> statement-breakpoint
-- Every ledger account is born with its `balances` row at 0, a person's with the owner copied.
-- No row comes to be otherwise: buddha_app may not INSERT or DELETE one, and updates the
-- amounts and `updated_at` only, so the owner's copy never drifts. SECURITY DEFINER, as the
-- table's owner, and nobody may EXECUTE it: Postgres checks that only at CREATE TRIGGER, so
-- this trigger fires while buddha_app cannot attach the function to a table of its own.
CREATE FUNCTION ledger_accounts_open_balance() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  INSERT INTO public.balances (account_id, user_id)
  VALUES (NEW.id, CASE WHEN NEW.kind = 'user' THEN NEW.owner_id END);
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TRIGGER ledger_accounts_open_balance
  AFTER INSERT ON "ledger_accounts"
  FOR EACH ROW EXECUTE FUNCTION ledger_accounts_open_balance();--> statement-breakpoint
-- A balance moves only with its ledger (#116). Every entry moves `ledger_coin`, the account's
-- total as its ledger says, together with the bucket that pays or takes, so no UPDATE changes
-- the gap (available + locked) − ledger_coin. An order's lock moves Coin between the buckets of
-- one account with no entry, and passes. Not deferred: a writer moves both in one UPDATE.
-- The gap is 0 unless an owner-level write with the triggers off, or a dump restored without
-- them, made one. Such an account keeps its gap and still takes its entries: a mismatch refuses
-- its new orders only (#93), and a 대사 정정 closes it. But a `ledger_coin` that itself left the
-- ledger takes no entry at all until an admin resets the copy (docs/OPERATIONS.md '사본이 어긋났을
-- 때', ADR-0109).
CREATE FUNCTION balances_keep_ledger_gap() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF (NEW.available_coin+NEW.locked_coin)-NEW.ledger_coin IS DISTINCT FROM
    (OLD.available_coin+OLD.locked_coin)-OLD.ledger_coin AND NOT EXISTS (
    SELECT 1 FROM reconciliation_corrections c WHERE c.account_id=NEW.account_id
      AND c.applied_txid=pg_current_xact_id()::text AND c.mode IN ('restore_actual','replenish_ledger')
      AND c.balance_before_coin=OLD.available_coin+OLD.locked_coin
      AND c.balance_after_coin=NEW.available_coin+NEW.locked_coin
      AND c.ledger_before_coin=OLD.ledger_coin AND c.ledger_after_coin=NEW.ledger_coin
      AND c.locked_coin=OLD.locked_coin AND NEW.locked_coin=OLD.locked_coin
  ) THEN
    RAISE EXCEPTION 'ledger account % moves its total apart from its ledger''s (% Coin, ledger %)',
      NEW.account_id,NEW.available_coin+NEW.locked_coin,NEW.ledger_coin
      USING ERRCODE='integrity_constraint_violation',CONSTRAINT=TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER balances_keep_ledger_gap
  BEFORE UPDATE ON "balances"
  FOR EACH ROW EXECUTE FUNCTION balances_keep_ledger_gap();--> statement-breakpoint
-- No ledger total changes without its entry, and no entry without its change: at COMMIT each
-- ledger account the transaction touched carries in `ledger_coin` the total its latest entry
-- says (`ledger_account_last_after`). Deferred: the row and the entry are written in either
-- order, and the row's last state is read. Never the balance's own total, or an account whose
-- balance has left its ledger could take no entry, a payout included.
CREATE FUNCTION ledger_balances_agree() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  accounts bigint[];
  account bigint;
  carried bigint;
BEGIN
  IF TG_TABLE_NAME = 'balances' THEN
    accounts := ARRAY[NEW.account_id];
  ELSE
    accounts := array_remove(ARRAY[NEW.from_account_id, NEW.to_account_id], NULL);
  END IF;
  FOREACH account IN ARRAY accounts LOOP
    SELECT b.ledger_coin INTO carried FROM balances b WHERE b.account_id = account;
    IF carried IS DISTINCT FROM ledger_account_last_after(account) THEN
      RAISE EXCEPTION 'ledger account % carries % Coin as its ledger total, but its ledger says %',
        account, carried, ledger_account_last_after(account)
        USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER balances_follow_ledger
  AFTER UPDATE ON "balances"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD.ledger_coin IS DISTINCT FROM NEW.ledger_coin)
  EXECUTE FUNCTION ledger_balances_agree();--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_follow_balances
  AFTER INSERT ON "ledger_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ledger_balances_agree();--> statement-breakpoint
-- An order is a permanent record (#119). The intake inserts it in its final state. While it
-- rests, its fills, a cancel or the expiry update it in place: its terms and a budget order's
-- outcome never change, the filled contracts and Coin never go down, the status only moves
-- forward, and an ended order never changes again. An open order stays open only when its
-- deadline moves (`orders_check_expiry`). With the CHECKs, the row and its fills are the
-- order's history, so there is no events table.
CREATE FUNCTION orders_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'order % is a permanent record and takes no DELETE', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF OLD.status NOT IN ('open', 'partially_filled') THEN
    RAISE EXCEPTION 'order % ended as %: an ended order never changes', OLD.id, OLD.status
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF (NEW.id, NEW.user_id, NEW.market_id, NEW.outcome, NEW.side, NEW.time_in_force,
      NEW.limit_price, NEW.protected_limit_price, NEW.reference_price, NEW.protection_ticks,
      NEW.qty, NEW.budget_coin, NEW.unspent_coin, NEW.reject_reason, NEW.idempotency_key,
      NEW.arrival_seq, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.market_id, OLD.outcome, OLD.side, OLD.time_in_force,
      OLD.limit_price, OLD.protected_limit_price, OLD.reference_price, OLD.protection_ticks,
      OLD.qty, OLD.budget_coin, OLD.unspent_coin, OLD.reject_reason, OLD.idempotency_key,
      OLD.arrival_seq, OLD.created_at) THEN
    RAISE EXCEPTION 'order %: its terms never change', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.filled_qty < OLD.filled_qty OR NEW.filled_amount_coin < OLD.filled_amount_coin THEN
    RAISE EXCEPTION 'order %: what it filled never goes down', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.status NOT IN ('partially_filled', 'filled', 'cancelled', 'expired')
    AND NOT (NEW.status='open' AND NEW.expires_at IS DISTINCT FROM OLD.expires_at) THEN
    RAISE EXCEPTION 'order % moves from % to %: a resting order only moves forward', OLD.id,
      OLD.status, NEW.status
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_keep_record
  BEFORE UPDATE OR DELETE ON "orders"
  FOR EACH ROW EXECUTE FUNCTION orders_keep_record();--> statement-breakpoint
-- An account that holds the admin role takes no order, in any market (ADR-0107 결정 5). The
-- intake refuses it before anything is written; this refuses any other writer. The 운영 마켓메이커 has
-- no profile and passes, and an order placed before the account became an admin stays (#143
-- ends it).
CREATE FUNCTION orders_refuse_admin_owner() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM profiles p WHERE p.user_id = NEW.user_id AND p.role = 'admin') THEN
    RAISE EXCEPTION 'account % holds the admin role: it takes no order', NEW.user_id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER orders_refuse_admin_owner
  BEFORE INSERT ON "orders"
  FOR EACH ROW EXECUTE FUNCTION orders_refuse_admin_owner();--> statement-breakpoint
-- A fill is one match its two orders allow (ADR-0111):
-- - both orders are of its market and owned by its two owners, whose account types it copies as
--   they are;
-- - its contract is the incoming order's, at a price within that order's protected limit;
-- - the resting order is a live GTC order that arrived first, still has the quantity and has
--   not reached its deadline (exclusive) at the fill's own instant;
-- - a trade meets the same outcome on the other side at the resting price, a pair mint the
--   other outcome's buy at the payout minus it;
-- - the two owners are not one self-trade group. Two accounts that are not a person's are one
--   (`is_human_account_type`), and `fills_orders_check` holds that the owners differ.
-- Every writer of either table holds the market's lock (`lockMarket`), so neither order changes
-- under it. The orders' own fill totals are the writer's.
CREATE FUNCTION fills_check() RETURNS trigger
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
$$;--> statement-breakpoint
CREATE TRIGGER fills_check
  BEFORE INSERT ON "fills"
  FOR EACH ROW EXECUTE FUNCTION fills_check();--> statement-breakpoint
-- A fill is a permanent fact: every recorded fill is valid (#177).
CREATE FUNCTION fills_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'fill % is a permanent record and takes no %', OLD.id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER fills_keep_record
  BEFORE UPDATE OR DELETE ON "fills"
  FOR EACH ROW EXECUTE FUNCTION fills_keep_record();--> statement-breakpoint
-- A fill's entries are its own (ADR-0110). A TRADE_FILL or PAIR_MINT_COLLATERAL refers to an
-- existing fill (ref `fill`, its key the id, or the id and the leg's outcome) of its kind and
-- market, and moves that fill's Coin between its owners' holders, a person's user ledger
-- account or the 운영 마켓메이커's funds of that market: a trade the buyer's price × qty to the
-- seller, a pair mint each buyer's leg price × qty into the market's collateral. With the
-- unique key per type, each fill moves its Coin once. Fires after `ledger_entries_check` (by
-- name), which first refuses a wrong pair, market or total.
CREATE FUNCTION ledger_entries_fill_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  f fills%ROWTYPE;
  from_kind text;
  from_owner text;
  from_market uuid;
  to_kind text;
  to_owner text;
  to_market uuid;
  payer text;
  payee text;
  leg text;
  amount bigint;
BEGIN
  IF NEW.ref_type = 'fill' AND NEW.ref_id ~ '^[1-9][0-9]{0,17}$' THEN
    SELECT * INTO f FROM fills x WHERE x.id = NEW.ref_id::bigint;
  END IF;
  IF f.id IS NULL THEN
    RAISE EXCEPTION 'a % event refers to the fill it records', NEW.type
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  SELECT a.kind::text, a.owner_id, a.market_id INTO from_kind, from_owner, from_market
    FROM ledger_accounts a WHERE a.id = NEW.from_account_id;
  SELECT a.kind::text, a.owner_id, a.market_id INTO to_kind, to_owner, to_market
    FROM ledger_accounts a WHERE a.id = NEW.to_account_id;
  IF NEW.type::text = 'TRADE_FILL' THEN
    payer := CASE f.side WHEN 'buy' THEN f.incoming_owner_id ELSE f.resting_owner_id END;
    payee := CASE f.side WHEN 'buy' THEN f.resting_owner_id ELSE f.incoming_owner_id END;
    IF coalesce(f.kind <> 'trade' OR NEW.market_id IS DISTINCT FROM f.market_id
       OR NEW.idempotency_key <> f.id::text OR NEW.amount_coin <> f.amount_coin
       OR from_owner IS DISTINCT FROM payer OR to_owner IS DISTINCT FROM payee
       OR NOT (from_kind = 'user' OR (from_kind = 'market_maker_funds' AND from_market = f.market_id))
       OR NOT (to_kind = 'user' OR (to_kind = 'market_maker_funds' AND to_market = f.market_id)),
       true) THEN
      RAISE EXCEPTION 'a TRADE_FILL moves fill %''s amount from its buyer to its seller', f.id
        USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
    END IF;
  ELSE
    leg := substr(NEW.idempotency_key, length(f.id::text) + 2);
    payer := CASE WHEN (leg = 'YES') = (f.outcome = 'YES') THEN f.incoming_owner_id
                  ELSE f.resting_owner_id END;
    amount := CASE leg WHEN 'YES' THEN f.yes_price_coin ELSE 100 - f.yes_price_coin END
              * f.qty::bigint;
    IF coalesce(f.kind <> 'pair_mint' OR leg NOT IN ('YES', 'NO')
       OR NEW.idempotency_key <> f.id::text || ':' || leg OR NEW.amount_coin <> amount
       OR from_owner IS DISTINCT FROM payer
       OR NOT (from_kind = 'user' OR (from_kind = 'market_maker_funds' AND from_market = f.market_id))
       OR to_kind IS DISTINCT FROM 'market_collateral' OR to_market IS DISTINCT FROM f.market_id,
       true) THEN
      RAISE EXCEPTION 'a PAIR_MINT_COLLATERAL moves one buyer''s leg of fill % into its collateral',
        f.id
        USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER ledger_entries_fill_binding
  BEFORE INSERT ON "ledger_entries"
  FOR EACH ROW
  WHEN (NEW.type IN ('TRADE_FILL', 'PAIR_MINT_COLLATERAL'))
  EXECUTE FUNCTION ledger_entries_fill_binding();--> statement-breakpoint
-- A market's 가격 보호 폭 is fixed from its review on (ADR-0093, ADR-0107 결정 1). It changes while
-- the market is a draft, up to the submission that fills it in the UPDATE to REVIEW, and after
-- the open only by the after-open change of an OPEN or PAUSED market, which keeps the status.
-- It is never cleared, and a 반려 or a 되돌리기 keeps it.
CREATE FUNCTION markets_price_protection_fixed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.price_protection_ticks IS DISTINCT FROM OLD.price_protection_ticks
     AND (NEW.price_protection_ticks IS NULL
          OR NOT (OLD.status = 'draft'
                  OR (OLD.status IN ('open', 'paused') AND NEW.status = OLD.status))) THEN
    RAISE EXCEPTION 'market %''s price protection width is fixed from its review on', OLD.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER markets_price_protection_fixed
  BEFORE UPDATE OF price_protection_ticks ON "markets"
  FOR EACH ROW EXECUTE FUNCTION markets_price_protection_fixed();--> statement-breakpoint
-- A settlement record is inserted while the holding it closes still exists, and the holding
-- retires in the same commit (`position_settlements_retired`).
CREATE FUNCTION position_settlements_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  m markets%ROWTYPE;
  p positions%ROWTYPE;
  j market_judgements%ROWTYPE;
  e ledger_entries%ROWTYPE;
  source ledger_accounts%ROWTYPE;
  recipient ledger_accounts%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  SELECT * INTO m FROM markets WHERE id = NEW.market_id;
  SELECT * INTO p FROM positions
    WHERE market_id = NEW.market_id AND user_id = NEW.user_id AND outcome = NEW.outcome
    FOR UPDATE;
  IF m.id IS NULL OR m.status <> 'settling' OR m.resolved_result IS DISTINCT FROM NEW.result
     OR m.judgement_version IS DISTINCT FROM NEW.judgement_version
     OR m.rule_version IS DISTINCT FROM NEW.rule_version
     OR p.user_id IS NULL OR p.settled OR p.locked_qty <> 0
     OR p.qty <> NEW.qty OR p.cost_basis_coin <> NEW.cost_basis_coin
     OR p.realized_pnl_coin <> NEW.realized_pnl_before_coin THEN
    RAISE EXCEPTION 'settlement record must snapshot its live holding and final judgement'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  SELECT * INTO j FROM market_judgements
    WHERE market_id = NEW.market_id AND version = NEW.judgement_version;
  IF j.market_id IS NULL OR j.result IS DISTINCT FROM NEW.result
     OR j.rule_version IS DISTINCT FROM NEW.rule_version THEN
    RAISE EXCEPTION 'settlement record must follow its approved judgement'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF is_human_account(NEW.user_id) AND NOT EXISTS (
    SELECT 1 FROM profiles WHERE user_id = NEW.user_id AND closed_at IS NULL
  ) THEN
    RAISE EXCEPTION 'a closed account cannot hold a contract to settle'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  IF NEW.ledger_entry_id IS NOT NULL THEN
    SELECT * INTO e FROM ledger_entries WHERE id = NEW.ledger_entry_id;
    SELECT * INTO source FROM ledger_accounts WHERE id = e.from_account_id;
    SELECT * INTO recipient FROM ledger_accounts WHERE id = e.to_account_id;
    IF e.id IS NULL OR e.type <> 'SETTLEMENT_PAYOUT'
       OR e.market_id IS DISTINCT FROM NEW.market_id OR e.ref_type <> 'market'
       OR e.ref_id <> NEW.market_id::text OR e.amount_coin <> NEW.payout_coin
       OR e.created_at <> NEW.settled_at
       OR e.idempotency_key <> NEW.market_id::text || ':' ||
         NEW.judgement_version::text || ':' || NEW.user_id || ':' || NEW.outcome::text
       OR source.kind IS DISTINCT FROM 'market_collateral'
       OR source.market_id IS DISTINCT FROM NEW.market_id
       OR recipient.owner_id IS DISTINCT FROM NEW.user_id
       OR NOT (recipient.kind = 'user' OR
         (recipient.kind = 'market_maker_funds' AND recipient.market_id = NEW.market_id)) THEN
      RAISE EXCEPTION 'settlement record must name its exact payout ledger entry'
        USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER position_settlements_check
  BEFORE INSERT ON "position_settlements"
  FOR EACH ROW EXECUTE FUNCTION position_settlements_check();--> statement-breakpoint
CREATE FUNCTION position_settlements_retired() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM positions p
    WHERE p.market_id = NEW.market_id AND p.user_id = NEW.user_id AND p.outcome = NEW.outcome
      AND p.settled AND p.qty = 0 AND p.cost_basis_coin = 0 AND p.locked_qty = 0
      AND p.realized_pnl_coin = NEW.realized_pnl_before_coin + NEW.settlement_pnl_coin
  ) THEN
    RAISE EXCEPTION 'settlement record must retire its holding in the same transaction'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER position_settlements_retired
  AFTER INSERT ON "position_settlements" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION position_settlements_retired();--> statement-breakpoint
CREATE FUNCTION position_settlements_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'settlement of % % on market % is permanent and takes no %',
    OLD.user_id, OLD.outcome, OLD.market_id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER position_settlements_keep_record
  BEFORE UPDATE OR DELETE ON "position_settlements"
  FOR EACH ROW EXECUTE FUNCTION position_settlements_keep_record();--> statement-breakpoint
CREATE FUNCTION reconciliation_keep_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is a permanent reconciliation record', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END;
$$;--> statement-breakpoint
CREATE TRIGGER reconciliation_results_keep_record BEFORE UPDATE OR DELETE ON reconciliation_results
FOR EACH ROW EXECUTE FUNCTION reconciliation_keep_record();--> statement-breakpoint
CREATE TRIGGER reconciliation_recoveries_keep_record BEFORE UPDATE OR DELETE ON reconciliation_recoveries
FOR EACH ROW EXECUTE FUNCTION reconciliation_keep_record();--> statement-breakpoint
CREATE TRIGGER reconciliation_corrections_keep_record BEFORE UPDATE OR DELETE ON reconciliation_corrections
FOR EACH ROW EXECUTE FUNCTION reconciliation_keep_record();--> statement-breakpoint
CREATE FUNCTION reconciliation_holds_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE observation reconciliation_results%ROWTYPE;
BEGIN
  IF TG_OP='DELETE' THEN
    RAISE EXCEPTION 'a reconciliation hold is permanent' USING ERRCODE='integrity_constraint_violation';
  END IF;
  IF NEW.market_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('reconciliation:user'),hashtext(NEW.user_id));
  END IF;
  IF NEW.target_key IS DISTINCT FROM (CASE WHEN NEW.scope='market' THEN 'market:'||NEW.market_id::text ELSE 'user:'||NEW.user_id END) THEN
    RAISE EXCEPTION 'hold target does not match its key' USING ERRCODE='integrity_constraint_violation';
  END IF;
  IF TG_OP='UPDATE' THEN
    IF OLD.recovered_at IS NOT NULL OR
       (NEW.id,NEW.scope,NEW.target_key,NEW.market_id,NEW.user_id,NEW.started_at)
         IS DISTINCT FROM (OLD.id,OLD.scope,OLD.target_key,OLD.market_id,OLD.user_id,OLD.started_at) OR
       (OLD.pause_id IS NOT NULL AND NEW.pause_id IS DISTINCT FROM OLD.pause_id) THEN
      RAISE EXCEPTION 'a hold changes only for new failure evidence or approved recovery' USING ERRCODE='integrity_constraint_violation';
    END IF;
    IF NEW.recovered_at IS NOT NULL THEN
      IF (NEW.failure_result_id,NEW.pause_id) IS DISTINCT FROM (OLD.failure_result_id,OLD.pause_id)
        OR NOT EXISTS (SELECT 1 FROM reconciliation_recoveries r WHERE r.hold_id=NEW.id AND r.recovered_at=NEW.recovered_at) THEN
        RAISE EXCEPTION 'a hold ends only with its approved recovery' USING ERRCODE='integrity_constraint_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.failure_result_id IS DISTINCT FROM OLD.failure_result_id
      AND coalesce(NEW.failure_result_id,0)<=coalesce(OLD.failure_result_id,0) THEN
      RAISE EXCEPTION 'a hold cannot forget failure evidence' USING ERRCODE='integrity_constraint_violation';
    END IF;
  ELSIF NEW.recovered_at IS NOT NULL THEN
    RAISE EXCEPTION 'a new hold starts active' USING ERRCODE='integrity_constraint_violation';
  END IF;
  IF NEW.failure_result_id IS NOT NULL THEN
    SELECT * INTO observation FROM reconciliation_results WHERE id=NEW.failure_result_id;
    IF NOT FOUND OR observation.passed OR observation.target_key<>NEW.target_key THEN
      RAISE EXCEPTION 'a hold must name a failed observation of its target' USING ERRCODE='integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.pause_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM market_pauses p WHERE p.id=NEW.pause_id AND p.market_id=NEW.market_id
      AND p.reason='ledger_failure' AND (p.ended_at IS NULL OR p.end_kind='closed_at_close')
      AND NOT EXISTS (SELECT 1 FROM reconciliation_recoveries r WHERE r.pause_id=p.id)) THEN
    RAISE EXCEPTION 'a hold names an unrecovered ledger pause' USING ERRCODE='integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER reconciliation_holds_check BEFORE INSERT OR UPDATE OR DELETE ON reconciliation_holds
FOR EACH ROW EXECUTE FUNCTION reconciliation_holds_check();--> statement-breakpoint
CREATE FUNCTION reconciliation_recoveries_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE held reconciliation_holds%ROWTYPE;
observation reconciliation_results%ROWTYPE;
approval approval_requests%ROWTYPE;
evidence jsonb;
BEGIN
  SELECT * INTO held FROM reconciliation_holds WHERE id=NEW.hold_id FOR UPDATE;
  SELECT * INTO observation FROM reconciliation_results WHERE id=NEW.result_id;
  SELECT * INTO approval FROM approval_requests WHERE id=NEW.approval_id;
  IF held.id IS NULL OR held.recovered_at IS NOT NULL OR observation.id IS NULL OR NOT observation.passed
    OR observation.target_key<>held.target_key OR observation.source<>'recovery'
    OR observation.actor_id IS DISTINCT FROM NEW.recovered_by
    OR observation.id IS DISTINCT FROM (SELECT max(id) FROM reconciliation_results WHERE target_key=held.target_key)
    OR observation.checked_at<held.started_at OR NEW.recovered_at<observation.checked_at
    OR NEW.pause_id IS DISTINCT FROM held.pause_id
    OR approval.status IS DISTINCT FROM 'approved' OR approval.decided_by IS DISTINCT FROM NEW.recovered_by THEN
    RAISE EXCEPTION 'recovery needs its active hold, latest fresh pass and approval' USING ERRCODE='integrity_constraint_violation';
  END IF;
  IF approval.kind='market_pause_decision' THEN
    IF held.market_id IS NULL OR approval.target_type IS DISTINCT FROM 'market' OR approval.target_id IS DISTINCT FROM held.market_id::text THEN
      RAISE EXCEPTION 'pause recovery approval target mismatch' USING ERRCODE='integrity_constraint_violation';
    END IF;
    evidence:=approval.payload->'recovery';
  ELSIF approval.kind='reconciliation_recovery' THEN
    IF approval.target_type IS DISTINCT FROM 'reconciliation_hold' OR approval.target_id IS DISTINCT FROM held.id::text THEN
      RAISE EXCEPTION 'recovery approval target mismatch' USING ERRCODE='integrity_constraint_violation';
    END IF;
    evidence:=approval.payload;
  ELSE
    RAISE EXCEPTION 'approval kind cannot recover a hold' USING ERRCODE='integrity_constraint_violation';
  END IF;
  IF evidence->>'holdId' IS DISTINCT FROM held.id::text OR NOT (evidence ? 'failureResultId')
    OR evidence->>'failureResultId' IS DISTINCT FROM held.failure_result_id::text THEN
    RAISE EXCEPTION 'recovery approval evidence is stale' USING ERRCODE='integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER reconciliation_recoveries_check BEFORE INSERT ON reconciliation_recoveries
FOR EACH ROW EXECUTE FUNCTION reconciliation_recoveries_check();--> statement-breakpoint
CREATE FUNCTION reconciliation_recovery_completed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM reconciliation_holds h WHERE h.id=NEW.hold_id AND h.recovered_at=NEW.recovered_at) THEN
    RAISE EXCEPTION 'recovery and hold completion must commit together' USING ERRCODE='integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER reconciliation_recovery_completed AFTER INSERT ON reconciliation_recoveries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reconciliation_recovery_completed();--> statement-breakpoint
-- The books a 대사 정정 is decided on. These read helpers have no side effects:
-- `apply_reconciliation_correction` is the only writer of reconciliation_corrections, and no
-- setting, temporary object or caller-supplied amount can authorize a correction (#93).
CREATE FUNCTION reconciliation_correction_book(of_account bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'accountId', a.id::text, 'accountKind', a.kind::text,
    'userId', CASE WHEN a.kind='user' THEN a.owner_id END, 'marketId',a.market_id,
    'available',b.available_coin::text,'locked',b.locked_coin::text,'ledger',b.ledger_coin::text,
    'sum',(SELECT coalesce(sum(CASE WHEN e.to_account_id=a.id THEN e.amount_coin ELSE -e.amount_coin END),0)::text
      FROM ledger_entries e WHERE e.from_account_id=a.id OR e.to_account_id=a.id),
    'last',ledger_account_last_after(a.id)::text,
    'cursor',greatest(
      (SELECT coalesce(max(id),0) FROM ledger_entries e WHERE e.from_account_id=a.id OR e.to_account_id=a.id),
      (SELECT coalesce(max(event_id),0) FROM reconciliation_corrections c WHERE c.account_id=a.id))::text,
    'expectedLocked',(SELECT coalesce(sum(o.protected_limit_price::bigint*(o.qty-o.filled_qty)),0)::text
      FROM orders o WHERE o.status IN ('open','partially_filled') AND o.side='buy'
        AND ((a.kind='user' AND o.user_id=a.owner_id)
          OR (a.kind='market_maker_funds' AND o.market_id=a.market_id AND o.user_id=a.owner_id))))
  FROM ledger_accounts a LEFT JOIN balances b ON b.account_id=a.id WHERE a.id=of_account
$$;--> statement-breakpoint
-- NULL when a Coin correction would hide a contract, lock or settlement defect. It mirrors the
-- settlement's claim checks, but leaves the collateral's Coin amount to the correction.
CREATE FUNCTION reconciliation_correction_obligation(of_market uuid) RETURNS bigint
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE m markets%ROWTYPE; collateral bigint; principal bigint; y bigint; n bigint;
owed bigint; paid bigint; settling boolean;
BEGIN
  SELECT * INTO m FROM markets WHERE id=of_market;
  IF m.id IS NULL THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM positions WHERE market_id=m.id AND qty=0 AND cost_basis_coin<>0) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM positions p LEFT JOIN profiles pr ON pr.user_id=p.user_id
    WHERE p.market_id=m.id AND p.qty>0 AND is_human_account(p.user_id)
      AND (pr.user_id IS NULL OR pr.closed_at IS NOT NULL)) THEN RETURN NULL; END IF;
  settling := m.status IN ('settling','settled');
  IF settling AND m.resolved_result IS NULL THEN RETURN NULL; END IF;
  SELECT id INTO collateral FROM ledger_accounts WHERE kind='market_collateral' AND market_id=m.id;
  IF EXISTS (SELECT 1 FROM orders o WHERE o.market_id=m.id AND o.status IN ('open','partially_filled')
    AND NOT is_human_account(o.user_id)) AND NOT EXISTS
    (SELECT 1 FROM ledger_accounts WHERE market_id=m.id AND kind='market_maker_funds') THEN RETURN NULL; END IF;
  IF EXISTS (
    WITH expected AS (SELECT user_id,outcome,sum(qty-filled_qty) AS qty FROM orders
      WHERE market_id=m.id AND status IN ('open','partially_filled') AND side='sell' GROUP BY user_id,outcome)
    SELECT 1 FROM (SELECT * FROM positions WHERE market_id=m.id) p FULL JOIN expected e
      ON p.user_id=e.user_id AND p.outcome=e.outcome WHERE coalesce(p.locked_qty,0)<>coalesce(e.qty,0)
  ) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM positions WHERE market_id=m.id AND settled AND (qty<>0 OR cost_basis_coin<>0 OR locked_qty<>0))
    OR (m.status='settled' AND EXISTS (SELECT 1 FROM positions WHERE market_id=m.id AND NOT settled))
    OR (m.status='settled' AND EXISTS (SELECT 1 FROM orders WHERE market_id=m.id AND status IN ('open','partially_filled')))
    THEN RETURN NULL; END IF;
  IF NOT settling AND (EXISTS (SELECT 1 FROM position_settlements WHERE market_id=m.id)
    OR EXISTS (SELECT 1 FROM ledger_entries WHERE market_id=m.id AND type='SETTLEMENT_PAYOUT')) THEN RETURN NULL; END IF;
  IF settling AND NOT EXISTS (SELECT 1 FROM market_judgements j
    WHERE j.market_id=m.id AND j.version=m.judgement_version AND j.result=m.resolved_result
      AND j.rule_version IS NOT DISTINCT FROM m.rule_version) THEN RETURN NULL; END IF;
  IF settling AND EXISTS (
    SELECT 1 FROM position_settlements s LEFT JOIN positions p
      ON p.market_id=s.market_id AND p.user_id=s.user_id AND p.outcome=s.outcome
    LEFT JOIN ledger_entries e ON e.id=s.ledger_entry_id
    LEFT JOIN ledger_accounts recipient ON recipient.id=e.to_account_id
    WHERE s.market_id=m.id AND (p.user_id IS NULL OR NOT p.settled OR p.qty<>0 OR p.locked_qty<>0 OR p.cost_basis_coin<>0
      OR s.judgement_version IS DISTINCT FROM m.judgement_version OR s.rule_version IS DISTINCT FROM m.rule_version
      OR s.result<>m.resolved_result OR s.qty<=0 OR s.cost_basis_coin<0
      OR s.payout_per_contract_coin<>CASE WHEN m.resolved_result='VOID' THEN 50 WHEN m.resolved_result::text=s.outcome::text THEN 100 ELSE 0 END
      OR s.payout_coin<>s.qty::bigint*s.payout_per_contract_coin
      OR s.settlement_pnl_coin<>s.payout_coin-s.cost_basis_coin
      OR p.realized_pnl_coin<>s.realized_pnl_before_coin+s.settlement_pnl_coin
      OR (s.payout_coin=0 AND s.ledger_entry_id IS NOT NULL)
      OR (s.payout_coin>0 AND (e.id IS NULL OR e.type<>'SETTLEMENT_PAYOUT' OR e.amount_coin<>s.payout_coin
        OR e.from_account_id IS DISTINCT FROM collateral OR e.market_id IS DISTINCT FROM m.id
        OR e.ref_type<>'market' OR e.ref_id<>m.id::text OR e.created_at<>s.settled_at
        OR e.idempotency_key<>m.id::text||':'||s.judgement_version::text||':'||s.user_id||':'||s.outcome::text
        OR recipient.owner_id IS DISTINCT FROM s.user_id
        OR NOT ((recipient.kind='user' AND is_human_account(s.user_id))
          OR (recipient.kind='market_maker_funds' AND recipient.market_id=m.id AND NOT is_human_account(s.user_id))))))
  ) THEN RETURN NULL; END IF;
  IF settling AND EXISTS (SELECT 1 FROM ledger_entries e WHERE e.market_id=m.id AND e.type='SETTLEMENT_PAYOUT'
    AND NOT EXISTS (SELECT 1 FROM position_settlements s WHERE s.market_id=m.id AND s.ledger_entry_id=e.id)) THEN RETURN NULL; END IF;
  SELECT coalesce(sum(CASE WHEN outcome='YES' THEN qty ELSE 0 END),0),
    coalesce(sum(CASE WHEN outcome='NO' THEN qty ELSE 0 END),0) INTO y,n FROM (
    SELECT outcome,qty FROM positions WHERE market_id=m.id AND NOT settled
    UNION ALL SELECT outcome,qty FROM position_settlements WHERE market_id=m.id) claims;
  SELECT coalesce(sum(CASE WHEN type='PAIR_MINT_COLLATERAL' THEN amount_coin
    WHEN type='PAIR_BURN_RETURN' THEN -amount_coin ELSE 0 END),0) INTO principal FROM ledger_entries WHERE market_id=m.id;
  IF y<>n OR principal<>y*100 THEN RETURN NULL; END IF;
  IF NOT settling THEN RETURN y*100; END IF;
  SELECT coalesce(sum(qty::bigint*CASE WHEN m.resolved_result='VOID' THEN 50
    WHEN m.resolved_result::text=outcome::text THEN 100 ELSE 0 END),0) INTO owed
    FROM positions WHERE market_id=m.id AND NOT settled;
  SELECT coalesce(sum(payout_coin),0) INTO paid FROM position_settlements WHERE market_id=m.id;
  IF owed+paid<>principal THEN RETURN NULL; END IF;
  RETURN owed;
END;
$$;--> statement-breakpoint
CREATE FUNCTION reconciliation_correction_candidates(of_result bigint) RETURNS SETOF jsonb
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r reconciliation_results%ROWTYPE; a ledger_accounts%ROWTYPE; b jsonb; original jsonb;
held uuid; obligation bigint; actual bigint; carried bigint; gap bigint; original_gap bigint;
amount bigint; delta bigint; mode text; snapshot jsonb; scope_books jsonb;
BEGIN
  SELECT * INTO r FROM reconciliation_results WHERE id=of_result;
  IF r.id IS NULL OR r.passed OR r.scope='supply' OR NOT EXISTS
    (SELECT 1 FROM audit_failures f WHERE f.kind=r.scope||'_reconciliation_mismatch' AND f.payload->>'resultId'=r.id::text)
    THEN RETURN; END IF;
  SELECT id INTO held FROM reconciliation_holds WHERE target_key=r.target_key AND recovered_at IS NULL;
  IF (r.market_id IS NOT NULL OR r.user_id IS NOT NULL) AND held IS NULL THEN RETURN; END IF;
  -- A later generation is a different incident even if its numbers happen to be identical.
  IF held IS NOT NULL AND (SELECT started_at FROM reconciliation_holds WHERE id=held)>r.checked_at THEN RETURN; END IF;
  IF r.market_id IS NOT NULL THEN
    obligation:=reconciliation_correction_obligation(r.market_id);
    IF obligation IS NULL THEN RETURN; END IF;
    SELECT jsonb_agg(reconciliation_correction_book(id) ORDER BY id) INTO scope_books
      FROM ledger_accounts WHERE market_id=r.market_id;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(scope_books,'[]')) x
      WHERE x->>'available' IS NULL OR x->>'ledger' IS DISTINCT FROM x->>'sum'
        OR x->>'last' IS DISTINCT FROM x->>'sum' OR x->>'locked' IS DISTINCT FROM x->>'expectedLocked') THEN RETURN; END IF;
    snapshot:=jsonb_build_object('accounts',scope_books,'obligation',obligation::text,
      'market',(SELECT jsonb_build_object('status',status,'result',resolved_result,'judgementVersion',judgement_version,'ruleVersion',rule_version)
        FROM markets WHERE id=r.market_id),
      'positions',(SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY user_id,outcome),'[]') FROM positions p WHERE market_id=r.market_id),
      'records',(SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY user_id,outcome),'[]') FROM position_settlements s WHERE market_id=r.market_id),
      'orders',(SELECT coalesce(jsonb_agg(jsonb_build_array(id,status,side,qty,filled_qty,protected_limit_price) ORDER BY id),'[]')
        FROM orders WHERE market_id=r.market_id AND status IN ('open','partially_filled')));
  END IF;
  FOR a IN SELECT * FROM ledger_accounts WHERE (r.market_id IS NOT NULL AND market_id=r.market_id)
    OR (r.market_id IS NULL AND id=r.account_id) ORDER BY id LOOP
    b:=reconciliation_correction_book(a.id);
    IF b->>'available' IS NULL OR b->>'ledger' IS DISTINCT FROM b->>'sum' OR b->>'last' IS DISTINCT FROM b->>'sum'
      OR b->>'locked' IS DISTINCT FROM b->>'expectedLocked'
      OR (a.kind='user' AND NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=a.owner_id AND closed_at IS NULL)) THEN CONTINUE; END IF;
    IF r.market_id IS NOT NULL THEN
      SELECT x INTO original FROM jsonb_array_elements(r.facts->'accounts') x WHERE x->>'accountId'=a.id::text;
    ELSE original:=r.facts; END IF;
    IF original IS NULL OR original->>'accountId' IS DISTINCT FROM a.id::text THEN CONTINUE; END IF;
    actual:=(b->>'available')::bigint+(b->>'locked')::bigint; carried:=(b->>'ledger')::bigint; gap:=actual-carried;
    original_gap:=(original->>'availableCoin')::bigint+(original->>'lockedCoin')::bigint-(original->>'ledgerSumCoin')::bigint;
    IF original->>'ledgerCoin' IS DISTINCT FROM original->>'ledgerSumCoin' THEN CONTINUE; END IF;
    mode:=NULL; amount:=0; delta:=0;
    IF gap<0 AND gap=original_gap THEN mode:='restore_actual'; amount:=-gap; delta:=amount;
    ELSIF gap>0 AND gap=original_gap AND a.kind<>'treasury' THEN mode:='replenish_ledger'; amount:=gap;
    ELSIF gap=0 AND a.kind='market_collateral' AND actual<>obligation
      AND r.facts->>'requiredCollateralCoin'=obligation::text AND original_gap=0
      AND (original->>'availableCoin')::bigint+(original->>'lockedCoin')::bigint=actual THEN
      amount:=abs(obligation-actual); delta:=obligation-actual;
      mode:=CASE WHEN delta>0 THEN 'fund_collateral' ELSE 'return_collateral' END;
    END IF;
    IF mode IS NULL OR amount<=0 THEN CONTINUE; END IF;
    RETURN NEXT jsonb_build_object('accountId',a.id::text,'accountKind',a.kind::text,
      'userId',CASE WHEN a.kind='user' THEN a.owner_id END,'marketId',a.market_id,'holdId',held,
      'mode',mode,'amountCoin',amount::text,'balanceDeltaCoin',delta::text,
      'balanceBeforeCoin',actual::text,'balanceAfterCoin',(actual+delta)::text,
      'ledgerBeforeCoin',carried::text,'ledgerAfterCoin',(CASE WHEN mode='restore_actual' THEN carried
        WHEN mode='replenish_ledger' THEN carried+amount ELSE carried+delta END)::text,
      'snapshotKey',md5(jsonb_build_object('target',b,'scope',snapshot,'holdId',held)::text));
  END LOOP;
END;
$$;--> statement-breakpoint
-- The TypeScript request and decision path takes the same locks in the same order, before the
-- approval rows.
CREATE FUNCTION lock_reconciliation_correction(of_result bigint, of_account bigint) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE r reconciliation_results%ROWTYPE; a ledger_accounts%ROWTYPE;
BEGIN
  SELECT * INTO r FROM reconciliation_results WHERE id=of_result;
  SELECT * INTO a FROM ledger_accounts WHERE id=of_account;
  IF r.id IS NULL OR a.id IS NULL OR NOT ((r.market_id IS NOT NULL AND a.market_id=r.market_id)
    OR (r.market_id IS NULL AND r.account_id=a.id)) THEN
    RAISE EXCEPTION 'reconciliation_correction:not_found'; END IF;
  IF a.market_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtext(a.market_id::text));
    PERFORM 1 FROM markets WHERE id=a.market_id FOR UPDATE;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
  IF a.kind='user' THEN
    PERFORM pg_advisory_xact_lock(hashtext('reconciliation:user'),hashtext(a.owner_id));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('reconciliation:account'),hashtext(a.id::text));
  END IF;
  INSERT INTO ledger_accounts(kind) VALUES ('treasury') ON CONFLICT DO NOTHING;
  PERFORM 1 FROM balances b JOIN ledger_accounts la ON la.id=b.account_id
    WHERE la.id=a.id OR la.kind='treasury' OR (a.market_id IS NOT NULL AND la.market_id=a.market_id)
    ORDER BY b.account_id FOR UPDATE OF b;
END;
$$;--> statement-breakpoint
CREATE FUNCTION apply_reconciliation_correction(of_approval uuid, requester text, approver text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE approval approval_requests%ROWTYPE; c jsonb; old_record reconciliation_corrections%ROWTYPE;
r reconciliation_results%ROWTYPE; target ledger_accounts%ROWTYPE; t balances%ROWTYPE; b balances%ROWTYPE;
treasury bigint; amount bigint; delta bigint; ledger_after bigint; mode text; eid bigint; record_id uuid;
failure bigint; at timestamptz; from_id bigint; to_id bigint; from_after bigint; to_after bigint;
BEGIN
  SELECT * INTO approval FROM approval_requests WHERE id=of_approval;
  IF approval.id IS NULL THEN RAISE EXCEPTION 'reconciliation_correction:not_found'; END IF;
  PERFORM lock_reconciliation_correction((approval.payload->>'failureResultId')::bigint,
    (approval.payload->'candidate'->>'accountId')::bigint);
  SELECT * INTO approval FROM approval_requests WHERE id=of_approval FOR UPDATE;
  IF approval.kind<>'reconciliation_correction' OR approval.status<>'approved'
    OR approval.requested_by IS DISTINCT FROM requester OR approval.decided_by IS DISTINCT FROM approver
    OR NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=requester AND role='admin' AND closed_at IS NULL)
    OR NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=approver AND role='admin' AND closed_at IS NULL)
    OR approval.target_type IS DISTINCT FROM 'ledger_account'
    OR approval.target_id IS DISTINCT FROM approval.payload->'candidate'->>'accountId' THEN
    RAISE EXCEPTION 'reconciliation_correction:approval'; END IF;
  SELECT * INTO old_record FROM reconciliation_corrections WHERE approval_id=approval.id;
  IF old_record.id IS NOT NULL THEN RETURN jsonb_build_object('id',old_record.id,'recorded',false); END IF;
  SELECT * INTO r FROM reconciliation_results WHERE id=(approval.payload->>'failureResultId')::bigint;
  SELECT candidate INTO c FROM reconciliation_correction_candidates(r.id) candidate
    WHERE candidate=approval.payload->'candidate';
  IF c IS NULL THEN RAISE EXCEPTION 'reconciliation_correction:stale'; END IF;
  SELECT * INTO target FROM ledger_accounts WHERE id=(c->>'accountId')::bigint;
  SELECT * INTO b FROM balances WHERE account_id=target.id;
  SELECT id INTO treasury FROM ledger_accounts WHERE kind='treasury';
  SELECT * INTO t FROM balances WHERE account_id=treasury;
  mode:=c->>'mode'; amount:=(c->>'amountCoin')::bigint; delta:=(c->>'balanceDeltaCoin')::bigint;
  ledger_after:=(c->>'ledgerAfterCoin')::bigint;
  IF (target.kind='user' AND (approval.payload->>'userReason' IS NULL OR length(btrim(approval.payload->>'userReason')) NOT BETWEEN 1 AND 500))
    OR (target.kind<>'user' AND approval.payload->>'userReason' IS NOT NULL) THEN
    RAISE EXCEPTION 'reconciliation_correction:approval'; END IF;
  IF mode<>'restore_actual' THEN
    IF t.account_id IS NULL OR t.locked_coin<>0 OR t.available_coin<>t.ledger_coin
      OR t.ledger_coin<>ledger_account_last_after(treasury)
      OR t.ledger_coin<>(reconciliation_correction_book(treasury)->>'sum')::bigint THEN
      RAISE EXCEPTION 'reconciliation_correction:unsupported'; END IF;
    IF mode IN ('replenish_ledger','fund_collateral') AND t.available_coin<amount THEN
      RAISE EXCEPTION 'reconciliation_correction:insufficient_treasury'; END IF;
    IF mode='return_collateral' AND (b.available_coin<amount OR b.ledger_coin<amount) THEN
      RAISE EXCEPTION 'reconciliation_correction:stale'; END IF;
  END IF;
  SELECT id INTO failure FROM audit_failures WHERE kind=r.scope||'_reconciliation_mismatch'
    AND payload->>'resultId'=r.id::text ORDER BY id LIMIT 1;
  at:=clock_timestamp(); eid:=nextval('public.ledger_entries_id_seq'); record_id:=gen_random_uuid();
  IF mode<>'restore_actual' THEN
    from_id:=CASE WHEN mode='return_collateral' THEN target.id ELSE treasury END;
    to_id:=CASE WHEN mode='return_collateral' THEN treasury ELSE target.id END;
    from_after:=CASE WHEN mode='return_collateral' THEN ledger_after ELSE t.ledger_coin-amount END;
    to_after:=CASE WHEN mode='return_collateral' THEN t.ledger_coin+amount ELSE ledger_after END;
    INSERT INTO ledger_entries(id,type,amount_coin,from_account_id,to_account_id,from_balance_after_coin,to_balance_after_coin,
      market_id,ref_type,ref_id,idempotency_key,created_at)
    VALUES(eid,'RECONCILIATION_CORRECTION',amount,from_id,to_id,from_after,to_after,target.market_id,
      'audit_failure',failure::text,approval.id::text,at);
  END IF;
  INSERT INTO reconciliation_corrections(id,event_id,ledger_entry_id,approval_id,failure_result_id,audit_failure_id,
    hold_id,account_id,user_id,mode,amount_coin,balance_delta_coin,balance_before_coin,balance_after_coin,
    ledger_before_coin,ledger_after_coin,locked_coin,candidate,user_reason,requested_by,approved_by,applied_txid,created_at)
    VALUES(record_id,eid,CASE WHEN mode='restore_actual' THEN NULL ELSE eid END,approval.id,r.id,failure,
      (c->>'holdId')::uuid,target.id,CASE WHEN target.kind='user' THEN target.owner_id END,mode,amount,delta,
      (c->>'balanceBeforeCoin')::bigint,(c->>'balanceAfterCoin')::bigint,b.ledger_coin,ledger_after,b.locked_coin,
      c,approval.payload->>'userReason',requester,approver,pg_current_xact_id()::text,at);
  UPDATE balances SET available_coin=available_coin+delta,ledger_coin=ledger_after,updated_at=at WHERE account_id=target.id;
  IF mode<>'restore_actual' THEN
    UPDATE balances SET available_coin=available_coin+CASE WHEN mode='return_collateral' THEN amount ELSE -amount END,
      ledger_coin=ledger_coin+CASE WHEN mode='return_collateral' THEN amount ELSE -amount END,updated_at=at WHERE account_id=treasury;
  END IF;
  RETURN jsonb_build_object('id',record_id,'recorded',true);
END;
$$;--> statement-breakpoint
-- Nobody else can record a correction transfer, not even through recordLedgerEntry: only the
-- guarded function inserts the matching permanent record. Deferred: both rows must exist.
CREATE FUNCTION ledger_entries_reconciliation_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE c reconciliation_corrections%ROWTYPE; treasury bigint;
BEGIN
  SELECT * INTO c FROM reconciliation_corrections WHERE ledger_entry_id=NEW.id;
  SELECT id INTO treasury FROM ledger_accounts WHERE kind='treasury';
  IF c.id IS NULL OR c.applied_txid<>pg_current_xact_id()::text OR c.event_id<>NEW.id
    OR NEW.amount_coin<>c.amount_coin OR NEW.ref_type<>'audit_failure' OR NEW.ref_id<>c.audit_failure_id::text
    OR NEW.idempotency_key<>c.approval_id::text OR NEW.created_at<>c.created_at
    OR NEW.from_account_id IS DISTINCT FROM (CASE WHEN c.mode='return_collateral' THEN c.account_id ELSE treasury END)
    OR NEW.to_account_id IS DISTINCT FROM (CASE WHEN c.mode='return_collateral' THEN treasury ELSE c.account_id END) THEN
    RAISE EXCEPTION 'correction ledger entry needs its exact approved correction record'
      USING ERRCODE='integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_reconciliation_binding AFTER INSERT ON ledger_entries
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.type='RECONCILIATION_CORRECTION')
EXECUTE FUNCTION ledger_entries_reconciliation_binding();--> statement-breakpoint
-- A correction that restores a balance consumes a ledger sequence id without a ledger row, and
-- later entries of that account must still pass it. `ledger_entries_check` already holds both
-- balances.
CREATE FUNCTION ledger_entries_restore_cursor() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM reconciliation_corrections c
    WHERE c.account_id IN (NEW.from_account_id,NEW.to_account_id) AND c.event_id>=NEW.id) THEN
    RAISE EXCEPTION 'ledger entry must follow the approved correction cursor'
      USING ERRCODE='integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER ledger_entries_restore_cursor BEFORE INSERT ON ledger_entries
FOR EACH ROW EXECUTE FUNCTION ledger_entries_restore_cursor();--> statement-breakpoint
-- A fill classification is a permanent decision (#132): only the participant and ranking views
-- change with it. This one says whether a row was written by the current transaction.
CREATE FUNCTION fill_classification_current_write(row_xid xid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE top_xid numeric:=pg_current_xact_id()::text::numeric; full_xid numeric;
BEGIN
  full_xid:=top_xid+mod(row_xid::text::numeric-mod(top_xid,4294967296)+4294967296,4294967296);
  RETURN pg_xact_status(full_xid::text::xid8)='in progress';
EXCEPTION WHEN invalid_parameter_value OR numeric_value_out_of_range THEN RETURN false;
END $$;--> statement-breakpoint
CREATE FUNCTION fill_classification_is_excluded(target bigint, cutoff bigint DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT coalesce((SELECT action='mark' FROM fill_classifications
   WHERE fill_id=target AND revision<=coalesce(cutoff,(SELECT coalesce(max(revision),0) FROM fill_classifications))
   ORDER BY revision DESC LIMIT 1),false)
$$;--> statement-breakpoint
CREATE FUNCTION fill_classification_participants(target uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
 SELECT count(DISTINCT participant.id)::integer FROM fills f
 CROSS JOIN LATERAL (VALUES
   (f.incoming_owner_id,is_human_account_type(f.incoming_account_type)),
   (f.resting_owner_id,is_human_account_type(f.resting_account_type))
 ) participant(id,human)
 WHERE f.market_id=target AND participant.human AND NOT fill_classification_is_excluded(f.id)
$$;--> statement-breakpoint
CREATE FUNCTION fill_classification_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE a approval_requests%ROWTYPE; axid xid; f fills%ROWTYPE; prior fill_classifications%ROWTYPE;
 current_revision bigint; current_stats bigint;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
 PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
 SELECT * INTO f FROM fills WHERE id=NEW.fill_id;
 IF NOT FOUND OR f.market_id<>NEW.market_id THEN RAISE EXCEPTION 'classification fill identity'; END IF;
 PERFORM pg_advisory_xact_lock(hashtext('buddha:fill_classifications'),1);
 SELECT coalesce(max(revision),0)+1 INTO current_revision FROM fill_classifications;
 IF current_revision IS NULL OR current_revision<>NEW.revision THEN RAISE EXCEPTION 'classification clock binding'; END IF;
 SELECT * INTO a FROM approval_requests WHERE id=NEW.approval_id FOR UPDATE;
 SELECT xmin INTO axid FROM approval_requests WHERE id=NEW.approval_id;
 IF a.id IS NULL OR a.kind<>'fill_classification' OR a.target_type IS DISTINCT FROM 'fill'
   OR a.target_id IS DISTINCT FROM NEW.fill_id::text OR a.status<>'approved'
   OR a.requested_by IS DISTINCT FROM NEW.performed_by OR a.decided_by IS DISTINCT FROM NEW.performed_by
   OR NOT fill_classification_current_write(axid)
   OR NEW.applied_txid<>pg_current_xact_id()::text
   OR a.payload IS DISTINCT FROM jsonb_build_object('fillId',NEW.fill_id::text,'marketId',NEW.market_id::text,
     'action',NEW.action,'baseRevision',NEW.base_revision::text)
 THEN RAISE EXCEPTION 'classification approved request binding'; END IF;
 IF NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=NEW.performed_by AND role='admin' AND closed_at IS NULL)
 THEN RAISE EXCEPTION 'classification current administrator'; END IF;
 SELECT * INTO prior FROM fill_classifications WHERE fill_id=NEW.fill_id ORDER BY revision DESC LIMIT 1;
 IF NEW.base_revision<>coalesce(prior.revision,0) OR (NEW.action='mark')=coalesce(prior.action='mark',false)
 THEN RAISE EXCEPTION 'classification stale or unchanged'; END IF;
 SELECT stats_revision INTO current_stats FROM markets WHERE id=NEW.market_id;
 IF current_stats IS DISTINCT FROM NEW.before_stats_revision THEN RAISE EXCEPTION 'classification stats binding'; END IF;
 RETURN NEW;
END $$;--> statement-breakpoint
CREATE TRIGGER fill_classifications_insert_guard BEFORE INSERT ON fill_classifications
 FOR EACH ROW EXECUTE FUNCTION fill_classification_insert_guard();--> statement-breakpoint
CREATE FUNCTION fill_classifications_keep_record() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN RAISE EXCEPTION 'fill classifications are immutable'; END $$;--> statement-breakpoint
CREATE TRIGGER fill_classifications_keep_record BEFORE UPDATE OR DELETE ON fill_classifications
 FOR EACH ROW EXECUTE FUNCTION fill_classifications_keep_record();--> statement-breakpoint
CREATE FUNCTION fill_classifications_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m markets%ROWTYPE;
BEGIN
 IF TG_TABLE_NAME='fill_classifications' THEN
   SELECT * INTO m FROM markets WHERE id=NEW.market_id;
   IF m.trader_count<>fill_classification_participants(NEW.market_id) OR m.stats_revision<NEW.after_stats_revision
   THEN RAISE EXCEPTION 'classification requires participant projection'; END IF;
   IF NOT EXISTS (SELECT 1 FROM profiles WHERE user_id=NEW.performed_by AND role='admin' AND closed_at IS NULL)
   THEN RAISE EXCEPTION 'classification administrator changed before commit'; END IF;
 END IF;
 RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER fill_classifications_complete AFTER INSERT ON fill_classifications
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fill_classifications_complete();--> statement-breakpoint
CREATE FUNCTION fill_classification_approval_complete() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
 IF NEW.kind='fill_classification' AND NEW.status='approved' AND NOT EXISTS(
   SELECT 1 FROM fill_classifications c WHERE c.approval_id=NEW.id AND c.applied_txid=pg_current_xact_id()::text
 ) THEN RAISE EXCEPTION 'approved classification requires immutable decision'; END IF;
 RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER fill_classification_approval_complete AFTER UPDATE ON approval_requests
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION fill_classification_approval_complete();--> statement-breakpoint
-- Queue a classified market's projection again when its statistics change after an explicit
-- constraint flush. An ordinary intake only reads the latest indexed decision and recounts no
-- fills.
CREATE FUNCTION fill_classification_market_stats_complete() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE latest fill_classifications%ROWTYPE; current_market markets%ROWTYPE;
BEGIN
 SELECT * INTO latest FROM fill_classifications WHERE market_id=NEW.id ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND OR latest.applied_txid<>pg_current_xact_id()::text THEN RETURN NULL; END IF;
 SELECT * INTO current_market FROM markets WHERE id=NEW.id;
 IF current_market.trader_count<>fill_classification_participants(NEW.id)
    OR current_market.stats_revision<latest.after_stats_revision
 THEN RAISE EXCEPTION 'classification requires participant projection'; END IF;
 RETURN NULL;
END $$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER fill_classification_market_stats_complete
 AFTER UPDATE OF trader_count,stats_revision ON markets DEFERRABLE INITIALLY DEFERRED
 FOR EACH ROW WHEN(OLD.trader_count IS DISTINCT FROM NEW.trader_count OR OLD.stats_revision IS DISTINCT FROM NEW.stats_revision)
 EXECUTE FUNCTION fill_classification_market_stats_complete();--> statement-breakpoint
-- A record is bound to its fill when it is written (ADR-0143): a trade fill, as a pair mint
-- sells nothing; its net proceeds the fill's amount less its fee; and a member on the selling
-- side, the incoming owner of a sell or the resting owner of a buy. The 운영 마켓메이커's sales are
-- not recorded: its pair burns move cost and realised P&L without a fill, so its rows would not
-- add up to its position. Read by primary key, as a fill never changes.
CREATE FUNCTION fill_realizations_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  f fills%ROWTYPE;
BEGIN
  SELECT * INTO f FROM fills WHERE id = NEW.fill_id;
  IF f.id IS NULL OR f.kind <> 'trade'
     OR NEW.proceeds_coin <> f.amount_coin - f.fee_coin
     OR (CASE WHEN f.side = 'sell' THEN f.incoming_account_type ELSE f.resting_account_type END)
        <> 'member' THEN
    RAISE EXCEPTION 'a fill realization records a member''s sale on a trade fill, net of its fee'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER fill_realizations_check
  BEFORE INSERT ON "fill_realizations"
  FOR EACH ROW EXECUTE FUNCTION fill_realizations_check();--> statement-breakpoint
-- A record is a permanent fact like its fill.
CREATE FUNCTION fill_realizations_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'fill realization % is a permanent record and takes no %', OLD.fill_id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER fill_realizations_keep_record
  BEFORE UPDATE OR DELETE ON "fill_realizations"
  FOR EACH ROW EXECUTE FUNCTION fill_realizations_keep_record();--> statement-breakpoint
-- A re-grant is its own REGRANT entry's: the entry it names refers to this row, is keyed by it
-- (`ledgerKeys.regrant`) and mints this amount into this account's user ledger account at this
-- row's instant. An entry backs one row (`regrants_ledger_entry_id_unique`). Fires after
-- `regrants_human_account` and `regrants_open_account` (by name), so operating and closed
-- accounts are answered as such.
CREATE FUNCTION regrants_own_entry() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM ledger_entries e
    JOIN ledger_accounts a ON a.id = e.to_account_id
    WHERE e.id = NEW.ledger_entry_id
      AND e.type::text = 'REGRANT'
      AND e.ref_type = 'regrant'
      AND e.ref_id = NEW.id::text
      AND e.idempotency_key = NEW.id::text
      AND e.amount_coin = NEW.amount_coin
      AND e.from_account_id IS NULL
      AND a.kind = 'user'
      AND a.owner_id = NEW.user_id
      AND e.created_at = NEW.created_at
  ) THEN
    RAISE EXCEPTION 're-grant % is recorded only with its own REGRANT ledger entry', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER regrants_own_entry
  BEFORE INSERT ON "regrants"
  FOR EACH ROW EXECUTE FUNCTION regrants_own_entry();--> statement-breakpoint
-- And a REGRANT entry commits only with its row, the one it refers to: no Coin is re-granted
-- without a record of it. Deferred: the row names the entry's id, so it is inserted after it.
CREATE FUNCTION ledger_entries_regrant_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NOT (NEW.type::text = 'REGRANT' AND NEW.ref_type = 'regrant' AND EXISTS (
    SELECT 1 FROM regrants r WHERE r.ledger_entry_id = NEW.id AND r.id::text = NEW.ref_id
  )) THEN
    RAISE EXCEPTION 'ledger entry % is a re-grant only as its regrants row''s own', NEW.id
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_regrant_record
  AFTER INSERT ON "ledger_entries"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.type::text = 'REGRANT' OR NEW.ref_type = 'regrant')
  EXECUTE FUNCTION ledger_entries_regrant_record();--> statement-breakpoint
-- A re-grant is a permanent fact like its entry.
CREATE FUNCTION regrants_keep_record() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 're-grant % is a permanent record and takes no %', OLD.id, TG_OP
    USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
END;
$$;--> statement-breakpoint
CREATE TRIGGER regrants_keep_record
  BEFORE UPDATE OR DELETE ON "regrants"
  FOR EACH ROW EXECUTE FUNCTION regrants_keep_record();
