-- Acquire the live-table locks together, before the first ALTER. Old
-- reconciliation and order paths can visit orders and pauses in either
-- order. A failed attempt releases its entire set before retrying.
DO $$
BEGIN
  FOR attempt IN 1..100 LOOP
    BEGIN
      LOCK TABLE orders, market_pauses IN ACCESS EXCLUSIVE MODE NOWAIT;
      -- A market row locker may read pauses after locking the row. Exclude
      -- it before the baseline's FK checks can wait on that same row.
      LOCK TABLE markets IN EXCLUSIVE MODE NOWAIT;
      LOCK TABLE positions, fills, ledger_entries, position_settlements
        IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt=100 THEN RAISE; END IF;
    END;
    PERFORM pg_sleep(0.05);
  END LOOP;
END;
$$;
--> statement-breakpoint
ALTER TABLE market_pauses DROP CONSTRAINT market_pauses_system_actor_check;
--> statement-breakpoint
ALTER TABLE market_pauses ADD CONSTRAINT market_pauses_system_actor_check CHECK (
  paused_by IS NOT NULL OR (reason='ledger_failure' AND note IN ('담보·원장 대사에서 불일치가 확인되어 거래를 일시 중단했습니다.', '거래 기록에 확인이 필요한 사항이 있어 거래를 일시 중단했습니다.'))
);
--> statement-breakpoint
CREATE TABLE "maker_watch_baseline" (
	"market_id" uuid NOT NULL,
	"code" text NOT NULL,
	"detail" text NOT NULL,
	"delta" text NOT NULL,
	"last_result_id" bigint NOT NULL,
	CONSTRAINT "maker_watch_baseline_market_id_code_detail_pk" PRIMARY KEY("market_id","code","detail")
);
--> statement-breakpoint
CREATE TABLE "maker_watch_evidence" (
	"market_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"record_id" bigint NOT NULL,
	CONSTRAINT "maker_watch_evidence_market_id_kind_record_id_pk" PRIMARY KEY("market_id","kind","record_id"),
	CONSTRAINT "maker_watch_evidence_kind" CHECK ("maker_watch_evidence"."kind" IN ('postCloseFill','duplicatePayout','duplicateStrategy'))
);
--> statement-breakpoint
CREATE TABLE "maker_watch_position_revisions" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"revision" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "maker_watch_position_revisions" ADD CONSTRAINT "maker_watch_position_revisions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "maker_strategy" text;--> statement-breakpoint
ALTER TABLE "maker_watch_baseline" ADD CONSTRAINT "maker_watch_baseline_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maker_watch_evidence" ADD CONSTRAINT "maker_watch_evidence_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ledger_entries_market_payout_idx" ON "ledger_entries" USING btree ("market_id","to_account_id","id") WHERE "ledger_entries"."type"='SETTLEMENT_PAYOUT';--> statement-breakpoint
CREATE INDEX "orders_other_strategy_live_idx" ON "orders" USING btree ("market_id") WHERE "orders"."status" IN ('open', 'partially_filled') AND "orders"."maker_strategy" <> 'pool';
--> statement-breakpoint
-- #423. The DDL transaction is the boundary, never a producer's created_at.
-- The application reads the evidence but cannot edit, add or clear it.
REVOKE INSERT, UPDATE, DELETE ON TABLE maker_watch_baseline, maker_watch_evidence, maker_watch_position_revisions FROM buddha_app;
--> statement-breakpoint
-- One transactionally maintained revision per changed market. Comparing an
-- audit with this revision needs no scan of historical holdings or locks.
-- Use a new revision even after an audit in the same transaction. A move
-- dirties both books, and DELETE still has OLD even on the final row.
CREATE FUNCTION maker_watch_position_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  prior_id uuid;
  next_id uuid;
  mid uuid;
BEGIN
  IF TG_OP<>'INSERT' THEN prior_id:=OLD.market_id; END IF;
  IF TG_OP<>'DELETE' THEN next_id:=NEW.market_id; END IF;
  FOREACH mid IN ARRAY ARRAY[prior_id,nullif(next_id,prior_id)] LOOP
    IF mid IS NULL THEN CONTINUE; END IF;
    -- Application writers already hold lockMarket(s). Never wait for that
    -- lock while a direct writer holds a position or order row in reverse.
    IF NOT pg_try_advisory_xact_lock(hashtext(mid::text)) THEN
      RAISE EXCEPTION 'market busy during position change' USING ERRCODE='lock_not_available';
    END IF;
    IF TG_WHEN='AFTER' THEN
      INSERT INTO maker_watch_position_revisions AS r(market_id,revision) VALUES(mid,1)
        ON CONFLICT (market_id) DO UPDATE SET revision=r.revision+1;
    END IF;
  END LOOP;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_position_change() FROM PUBLIC, buddha_app;
--> statement-breakpoint
-- Run before row-level FK checks can wait for a market held by the audit.
CREATE TRIGGER maker_watch_position_lock BEFORE INSERT OR UPDATE OR DELETE ON positions
  FOR EACH ROW EXECUTE FUNCTION maker_watch_position_change();
--> statement-breakpoint
-- ON CONFLICT DO NOTHING locks the market but has no AFTER row.
CREATE TRIGGER maker_watch_positions AFTER INSERT OR UPDATE OR DELETE ON positions
  FOR EACH ROW EXECUTE FUNCTION maker_watch_position_change();
--> statement-breakpoint
-- A live sell order's expected lock can change even if a faulty writer
-- leaves the backing position untouched. 0062 freezes its terms and id.
CREATE TRIGGER maker_watch_sell_insert AFTER INSERT ON orders
  FOR EACH ROW WHEN (NEW.side='sell' AND NEW.status IN ('open','partially_filled'))
  EXECUTE FUNCTION maker_watch_position_change();
--> statement-breakpoint
CREATE TRIGGER maker_watch_sell_update AFTER UPDATE OF status,filled_qty ON orders
  FOR EACH ROW WHEN (OLD.side='sell' AND OLD.status IN ('open','partially_filled')
    AND (NEW.status<>OLD.status OR NEW.filled_qty<>OLD.filled_qty))
  EXECUTE FUNCTION maker_watch_position_change();
--> statement-breakpoint
-- Today's server has one strategy. A new server writer must identify its
-- pool, never a user, version, cycle, quote level, side or order id. Pre-0124
-- maker orders have no stamp and are read as the same default pool.
CREATE FUNCTION orders_stamp_maker_strategy() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF TG_OP='UPDATE' THEN
    IF NEW.maker_strategy IS DISTINCT FROM OLD.maker_strategy THEN
      RAISE EXCEPTION 'maker strategy is immutable'
        USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
    END IF;
    -- Normal updates already hold the market. Do not wait behind a
    -- concurrent intake while holding an order row in the opposite order.
    IF OLD.status IN ('open','partially_filled') AND NEW.status NOT IN ('open','partially_filled')
      AND (OLD.maker_strategy IS NOT NULL OR EXISTS (
        SELECT 1 FROM "user" u WHERE u.id=OLD.user_id AND u.account_type='market_maker'))
      AND NOT pg_try_advisory_xact_lock(hashtext(OLD.market_id::text)) THEN
      RAISE EXCEPTION 'market busy during maker order termination' USING ERRCODE='lock_not_available';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM "user" u WHERE u.id=NEW.user_id AND u.account_type='market_maker') THEN
    NEW.maker_strategy:=coalesce(NEW.maker_strategy,'pool');
    IF NEW.maker_strategy !~ '^[a-z][a-z0-9_-]{0,63}$' THEN
      RAISE EXCEPTION 'invalid maker strategy'
        USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
    END IF;
    IF NEW.status IN ('open','partially_filled') THEN
      PERFORM pg_advisory_xact_lock(hashtext(NEW.market_id::text));
    END IF;
  ELSIF NEW.maker_strategy IS NOT NULL THEN
    RAISE EXCEPTION 'only maker orders have a strategy'
      USING ERRCODE='integrity_constraint_violation', CONSTRAINT=TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER orders_stamp_maker_strategy BEFORE INSERT OR UPDATE OF maker_strategy,status ON orders
  FOR EACH ROW EXECUTE FUNCTION orders_stamp_maker_strategy();
--> statement-breakpoint
-- Capture the transition from one to two live origins. Even short-lived
-- overlaps remain evidence after expiry, cancellation or recovery. An
-- AFTER INSERT sees only rows actually posted, excluding ON CONFLICT skips.
-- Distinguish this statement's rows from earlier writes, even in the same
-- transaction. Reserved sequence values can be inserted out of order.
CREATE FUNCTION maker_watch_strategy() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  observed_at timestamptz(3):=clock_timestamp();
  batch record;
  first_origin text;
  last_origin text;
  overlap_seq bigint;
BEGIN
  FOR batch IN
    SELECT DISTINCT ON (market_id,user_id) market_id,user_id,maker_strategy
    FROM posted
    WHERE maker_strategy IS NOT NULL AND status IN ('open','partially_filled')
      AND (expires_at IS NULL OR expires_at>observed_at)
    ORDER BY market_id,user_id,arrival_seq
  LOOP
    -- The single-pool path probes only the sparse other-strategy index.
    IF batch.maker_strategy='pool' AND NOT EXISTS (
      SELECT 1 FROM orders o WHERE o.market_id=batch.market_id
        AND o.status IN ('open','partially_filled') AND o.maker_strategy<>'pool'
        AND (o.expires_at IS NULL OR o.expires_at>observed_at)
    ) THEN CONTINUE; END IF;
    SELECT min(coalesce(o.maker_strategy,'pool')),max(coalesce(o.maker_strategy,'pool'))
      INTO first_origin,last_origin FROM orders o
      WHERE o.market_id=batch.market_id AND o.user_id=batch.user_id
        AND o.status IN ('open','partially_filled')
        AND (o.expires_at IS NULL OR o.expires_at>observed_at)
        AND NOT EXISTS (SELECT 1 FROM posted p WHERE p.id=o.id);
    IF first_origin IS DISTINCT FROM last_origin THEN CONTINUE; END IF;
    -- When the book was empty, the first live arrival supplies the first
    -- origin. Only the first different strategy creates a new overlap.
    SELECT min(arrival_seq) INTO overlap_seq FROM posted
      WHERE market_id=batch.market_id AND user_id=batch.user_id
        AND status IN ('open','partially_filled') AND (expires_at IS NULL OR expires_at>observed_at)
        AND maker_strategy<>coalesce(first_origin,batch.maker_strategy);
    IF overlap_seq IS NOT NULL THEN
      INSERT INTO maker_watch_evidence(market_id,kind,record_id)
        VALUES (batch.market_id,'duplicateStrategy',overlap_seq);
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_strategy() FROM PUBLIC,buddha_app;
--> statement-breakpoint
CREATE TRIGGER maker_watch_strategy AFTER INSERT ON orders
  REFERENCING NEW TABLE AS posted FOR EACH STATEMENT EXECUTE FUNCTION maker_watch_strategy();
--> statement-breakpoint
-- The DB clock of execution (orders.ts, #120) precedes persistence of the
-- individual legs. A valid intake can finish writing after close_at. Never
-- compare that execution with wall time at INSERT or a later edited deadline.
-- Actual early close leaves close_at alone, so also inspect the locked state.
CREATE FUNCTION maker_watch_fill() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM markets m WHERE m.id=NEW.market_id AND
    (NEW.created_at>=m.close_at OR m.status IN
      ('closed','provisional','resolved','settling','settled','cancelled'))) THEN
    INSERT INTO maker_watch_evidence(market_id,kind,record_id)
      VALUES (NEW.market_id,'postCloseFill',NEW.id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_fill() FROM PUBLIC, buddha_app;
--> statement-breakpoint
CREATE TRIGGER maker_watch_fill AFTER INSERT ON fills
  FOR EACH ROW EXECUTE FUNCTION maker_watch_fill();
--> statement-breakpoint
-- A market has one settlement per holder and outcome. Its recipient's
-- ledger chain serializes payouts. 0064 binds a valid positive claim to
-- precisely market:judgement:owner:outcome. VOID legitimately credits the
-- same account twice if both claims exist, even for equal amounts. Wait
-- for both immutable records: a canonical key alone proves no entitlement.
CREATE FUNCTION maker_watch_payout() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  excess boolean;
BEGIN
  WITH prior AS (
    SELECT e.id,e.amount_coin FROM ledger_entries e
    WHERE e.type='SETTLEMENT_PAYOUT' AND e.market_id=NEW.market_id
      AND e.to_account_id=NEW.to_account_id AND e.id<>NEW.id
      -- Attribute one incident to each extra credit, even when two
      -- unbound credits arrive in the same transaction.
      AND (e.id<NEW.id OR NOT market_maker_control_current_write(e.xmin))
  )
  -- Recognize the valid second claim against the full set of earlier
  -- credits. An intervening excess credit is an incident only once.
  SELECT EXISTS (SELECT 1 FROM prior) AND NOT EXISTS (
    SELECT 1 FROM prior e JOIN position_settlements a ON a.ledger_entry_id=e.id
    JOIN position_settlements b ON b.market_id=a.market_id AND b.user_id=a.user_id
      AND b.outcome<>a.outcome AND b.judgement_version IS NOT DISTINCT FROM a.judgement_version
    WHERE a.market_id=NEW.market_id AND b.ledger_entry_id=NEW.id
      AND a.result='VOID' AND b.result='VOID'
      AND a.qty::bigint*50=e.amount_coin AND b.qty::bigint*50=NEW.amount_coin
  ) INTO excess;
  IF excess THEN
    INSERT INTO maker_watch_evidence(market_id,kind,record_id)
      VALUES (NEW.market_id,'duplicatePayout',NEW.id);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_payout() FROM PUBLIC, buddha_app;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER maker_watch_payout AFTER INSERT ON ledger_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.type='SETTLEMENT_PAYOUT') EXECUTE FUNCTION maker_watch_payout();
--> statement-breakpoint
-- VOID claims must be bound before duplicate evidence is finalized. If a
-- direct writer flushes constraints between its payout and its claim, fail
-- that transaction instead of committing an alert against a valid pair.
CREATE FUNCTION maker_watch_void_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM maker_watch_evidence e
    WHERE e.market_id=NEW.market_id AND e.kind='duplicatePayout'
      -- The higher credit id can already be bound when constraints flush.
      -- Either side of this recipient's pair may carry premature evidence.
      AND e.record_id IN (NEW.ledger_entry_id, (
        SELECT p.ledger_entry_id FROM position_settlements p
        WHERE p.market_id=NEW.market_id AND p.user_id=NEW.user_id
          AND p.outcome<>NEW.outcome AND p.result='VOID'
          AND p.judgement_version IS NOT DISTINCT FROM NEW.judgement_version))
      AND market_maker_control_current_write(e.xmin)) THEN
    RAISE EXCEPTION 'defer maker_watch_payout until VOID claims are bound'
      USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION maker_watch_void_binding() FROM PUBLIC, buddha_app;
--> statement-breakpoint
CREATE TRIGGER maker_watch_void_binding BEFORE INSERT ON position_settlements
  FOR EACH ROW WHEN (NEW.result='VOID') EXECUTE FUNCTION maker_watch_void_binding();
--> statement-breakpoint
-- Use the same equations for the initial baseline and a failed #126
-- audit. Retired claims are preserved in position_settlements. Only
-- outstanding contracts need collateral after a partial settlement.
-- A judgement error on its own is not evidence of missing assets.
CREATE FUNCTION maker_watch_settlement(mid uuid)
RETURNS TABLE(code text,detail text,expected numeric,actual numeric)
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  WITH market AS (
    SELECT m.status,CASE WHEN m.judgement_version IS NULL OR j.result=m.resolved_result
        THEN m.resolved_result END AS result,
      a.id AS collateral,b.available_coin,b.locked_coin,
      (SELECT coalesce(sum(CASE WHEN to_account_id=a.id THEN amount_coin ELSE -amount_coin END),0)
        FROM ledger_entries WHERE from_account_id=a.id OR to_account_id=a.id) AS ledger_sum
    FROM markets m
    LEFT JOIN market_judgements j ON j.market_id=m.id AND j.version=m.judgement_version
    LEFT JOIN ledger_accounts a ON a.market_id=m.id AND a.kind='market_collateral'
    LEFT JOIN balances b ON b.account_id=a.id
    WHERE m.id=mid AND m.status IN ('settling','settled')
  ), records AS (
    SELECT user_id,outcome,qty,payout_coin,ledger_entry_id FROM position_settlements WHERE market_id=mid
  ), holdings AS (
    -- An unbound residual remains a claim across the change to SETTLING.
    -- Once bound, only its permanent record represents that holder's claim.
    -- A nonzero retired position still has its own retired_position finding.
    SELECT p.outcome,p.qty,NULL::bigint AS payout_coin FROM positions p
    WHERE p.market_id=mid AND NOT EXISTS (
      SELECT 1 FROM records r WHERE r.user_id=p.user_id AND r.outcome=p.outcome
    )
    UNION ALL SELECT outcome,qty,payout_coin FROM records
  ), claims AS (
    SELECT coalesce(sum(qty) FILTER(WHERE outcome='YES'),0)::numeric AS yes_qty,
      coalesce(sum(qty) FILTER(WHERE outcome='NO'),0)::numeric AS no_qty,
      coalesce(sum(payout_coin),0) AS paid,
      coalesce(sum(qty::numeric * CASE WHEN m.result='VOID' THEN 50
        WHEN outcome::text=m.result::text THEN 100 ELSE 0 END)
        FILTER (WHERE payout_coin IS NULL),0) AS owed
    FROM market m CROSS JOIN holdings
  ), transfers AS (
    SELECT id,type,amount_coin FROM ledger_entries
    WHERE market_id=mid AND type IN ('PAIR_MINT_COLLATERAL','PAIR_BURN_RETURN','SETTLEMENT_PAYOUT')
  ), capital AS (
    SELECT coalesce(sum(CASE WHEN type='PAIR_MINT_COLLATERAL' THEN amount_coin
      WHEN type='PAIR_BURN_RETURN' THEN -amount_coin END),0) AS principal FROM transfers
  ), checks AS (
    SELECT v.* FROM market m CROSS JOIN claims c CROSS JOIN capital k
    CROSS JOIN LATERAL (VALUES
      -- Continue the three pre-settlement equations with the original
      -- supply (including retired claims) and subtract only bound payouts.
      -- A difference in supply is not also a new claims or chain error.
      ('pair_supply','settlement:supply',c.yes_qty,c.no_qty),
      ('pair_ledger','settlement:principal',100*c.yes_qty,k.principal),
      ('pair_collateral','settlement:remaining',100*c.yes_qty-c.paid,
        coalesce(m.available_coin,0)::numeric+coalesce(m.locked_coin,0)),
      ('pair_ledger','settlement:claims',
        CASE m.result WHEN 'YES' THEN 100*c.yes_qty WHEN 'NO' THEN 100*c.no_qty
          WHEN 'VOID' THEN 50*(c.yes_qty+c.no_qty) END, c.owed+c.paid),
      ('pair_collateral','settlement:ledger',m.ledger_sum,ledger_account_last_after(m.collateral))
    ) v(code,detail,expected,actual)
    UNION ALL
    -- Every positive settlement is bound to one immutable payout by
    -- 0064. Keep each unmatched credit distinct, even for a repeated sum.
    -- A payout can predate SETTLING. Its identity survives phase changes.
    SELECT 'pair_ledger','settlement:payout:'||coalesce(e.id,r.ledger_entry_id)::text,
      coalesce(r.payout_coin,0),coalesce(e.amount_coin,0)
    FROM (SELECT id,amount_coin FROM transfers WHERE type='SETTLEMENT_PAYOUT') e
    FULL JOIN (SELECT ledger_entry_id,payout_coin FROM records WHERE payout_coin>0) r
      ON r.ledger_entry_id=e.id
  )
  SELECT c.* FROM checks c WHERE c.expected<>c.actual
$$;
--> statement-breakpoint
-- One consistent source snapshot for #423 only. Existing #93 observations
-- and holds are untouched. Save the signed variance of each failed check
-- (actual - expected), not the amount on the account or a whole-market
-- exemption. Remember the last old observation to recognize later repairs.
-- Constant-size identities and a single aggregate pass over each book.
WITH live AS (
  SELECT market_id,user_id,outcome,side,qty-filled_qty AS remaining,protected_limit_price AS price
  FROM orders WHERE status IN ('open','partially_filled')
), buys AS (
  SELECT market_id,user_id,sum(remaining::bigint*price) AS expected
    FROM live WHERE side='buy' GROUP BY market_id,user_id
), sells AS (
  SELECT market_id,user_id,outcome,sum(remaining) AS expected
    FROM live WHERE side='sell' GROUP BY market_id,user_id,outcome
), entries AS (
  SELECT account_id,sum(amount) AS total FROM (
    SELECT from_account_id AS account_id,-amount_coin AS amount FROM ledger_entries
    UNION ALL SELECT to_account_id,amount_coin FROM ledger_entries
  ) x GROUP BY account_id
), books AS (
  SELECT a.id,a.kind,a.market_id,b.account_id IS NULL AS missing,
    coalesce(b.available_coin,0)::numeric AS available,
    coalesce(b.locked_coin,0)::numeric AS locked,coalesce(b.ledger_coin,0) AS carried,
    coalesce(e.total,0) AS total,coalesce(o.expected,0) AS expected
  FROM ledger_accounts a LEFT JOIN balances b ON b.account_id=a.id
    LEFT JOIN entries e ON e.account_id=a.id
    LEFT JOIN buys o ON a.kind='market_maker_funds' AND o.market_id=a.market_id AND o.user_id=a.owner_id
  WHERE a.market_id IS NOT NULL
), claims AS (
  SELECT market_id,sum(qty) FILTER (WHERE outcome='YES') AS yes_qty,
    sum(qty) FILTER (WHERE outcome='NO') AS no_qty
  FROM positions GROUP BY market_id
), capital AS (
  SELECT market_id,sum(CASE WHEN type='PAIR_MINT_COLLATERAL' THEN amount_coin ELSE -amount_coin END) AS principal
  FROM ledger_entries WHERE type IN ('PAIR_MINT_COLLATERAL','PAIR_BURN_RETURN') GROUP BY market_id
), mismatches(market_id,code,detail,delta) AS (
  SELECT market_id,'balance_missing',id::text,'missing' FROM books WHERE missing
  UNION ALL
  SELECT market_id,v.code,id::text,v.delta::text FROM books
    CROSS JOIN LATERAL (VALUES
      ('account_balance',available+locked-total),
      ('account_ledger_copy',carried-total),
      ('coin_lock',locked-expected)
    ) v(code,delta) WHERE v.delta<>0
  UNION ALL
  -- After a completed recall the required funds balance is zero, even
  -- if a later credit also updated the ledger. Ignore administrative
  -- diagnostics such as a missing or inconsistent completion record.
  SELECT b.market_id,'market_maker_recall','recall:remaining',(b.available+b.locked)::text
    FROM books b JOIN market_maker_recalls r ON r.market_id=b.market_id
    WHERE b.kind='market_maker_funds' AND b.available+b.locked<>0
  UNION ALL
  SELECT market_id,'negative_coin',id::text||':'||v.field,v.amount::text FROM books
    CROSS JOIN LATERAL (VALUES ('available',available),('locked',locked),('ledger',carried)) v(field,amount)
    WHERE v.amount<0
  UNION ALL
  SELECT market_id,'contract_lock',user_id||':'||outcome::text,
    (coalesce(p.locked_qty,0)-coalesce(s.expected,0))::text
    FROM positions p FULL JOIN sells s USING (market_id,user_id,outcome)
    WHERE coalesce(p.locked_qty,0)<>coalesce(s.expected,0)
  UNION ALL
  SELECT DISTINCT l.market_id,'market_maker_account_missing','','missing'
    FROM live l WHERE NOT is_human_account(l.user_id) AND NOT EXISTS (
      SELECT 1 FROM books b WHERE b.market_id=l.market_id AND b.kind='market_maker_funds')
  UNION ALL
  SELECT p.market_id,'closed_position_holder',p.user_id||':'||p.outcome::text,p.qty::text
    FROM positions p LEFT JOIN profiles f ON f.user_id=p.user_id
    WHERE p.qty>0 AND is_human_account(p.user_id) AND (f.user_id IS NULL OR f.closed_at IS NOT NULL)
  UNION ALL
  SELECT market_id,'empty_position_cost',user_id||':'||outcome::text,cost_basis_coin::text
    FROM positions WHERE qty=0 AND cost_basis_coin<>0
  UNION ALL
  -- A restored snapshot may also have rolled back the settled flag.
  SELECT p.market_id,'retired_position',p.user_id||':'||p.outcome::text,p.qty::text
    FROM positions p WHERE (p.qty<>0 OR p.cost_basis_coin<>0 OR p.locked_qty<>0)
      AND (p.settled OR EXISTS (SELECT 1 FROM position_settlements s
        WHERE s.market_id=p.market_id AND s.user_id=p.user_id AND s.outcome=p.outcome))
  UNION ALL
  SELECT m.id,v.code,'',v.delta::text FROM markets m
    LEFT JOIN claims c ON c.market_id=m.id
    LEFT JOIN capital e ON e.market_id=m.id
    LEFT JOIN books b ON b.market_id=m.id AND b.kind='market_collateral'
    CROSS JOIN LATERAL (VALUES
      ('pair_supply',coalesce(c.no_qty,0)-coalesce(c.yes_qty,0)),
      ('pair_collateral',coalesce(b.available+b.locked,0)-100*coalesce(c.yes_qty,0)::numeric),
      ('pair_ledger',coalesce(e.principal,0)-100*coalesce(c.yes_qty,0)::numeric)
    ) v(code,delta)
    WHERE m.status NOT IN ('settling','settled') AND v.delta<>0
  UNION ALL
  SELECT s.market_id,'unexpected_settlement_records','',count(*)::text
    FROM position_settlements s JOIN markets m ON m.id=s.market_id
    WHERE m.status NOT IN ('settling','settled') GROUP BY s.market_id
  UNION ALL
  SELECT l.market_id,'settled_live_orders','',count(*)::text
    FROM live l JOIN markets m ON m.id=l.market_id WHERE m.status='settled' GROUP BY l.market_id
  UNION ALL
  SELECT m.id,s.code,s.detail,(s.actual-s.expected)::text
    FROM markets m CROSS JOIN LATERAL maker_watch_settlement(m.id) s
    WHERE m.status IN ('settling','settled')
       OR EXISTS (SELECT 1 FROM ledger_entries e
         WHERE e.market_id=m.id AND e.type='SETTLEMENT_PAYOUT')
)
INSERT INTO maker_watch_baseline (market_id,code,detail,delta,last_result_id)
  SELECT x.market_id,x.code,x.detail,x.delta,
    coalesce((SELECT max(r.id) FROM reconciliation_results r
      WHERE r.target_key='market:'||x.market_id::text),0)
  FROM mismatches x;
