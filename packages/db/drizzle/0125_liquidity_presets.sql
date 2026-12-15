-- An old API may have written an audit action before reading the book,
-- or changed a setting before recording the action. Never wait while
-- holding only a subset of the locks needed below (as in 0104).
DO $$
BEGIN
  FOR attempt IN 1..100 LOOP
    BEGIN
      LOCK TABLE "user", admin_actions, release_settings IN SHARE ROW EXCLUSIVE MODE NOWAIT;
      LOCK TABLE market_liquidity_versions IN ACCESS EXCLUSIVE MODE NOWAIT;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      IF attempt = 100 THEN RAISE; END IF;
    END;
    PERFORM pg_sleep(0.05);
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE TABLE "liquidity_preset_versions" (
	"id" uuid NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"budget_coin" bigint,
	"max_loss_coin" bigint,
	"b" double precision,
	"levels" bigint,
	"quantity" integer,
	"safety_ticks" bigint,
	"supply_increase_cap" integer,
	"supply_decrease_cap" integer,
	"trial_cap" integer,
	"reason" text NOT NULL,
	"created_by" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "liquidity_preset_versions_id_version_pk" PRIMARY KEY("id","version"),
	CONSTRAINT "liquidity_preset_version_check" CHECK ("liquidity_preset_versions"."version" >= 1),
	CONSTRAINT "liquidity_preset_name_check" CHECK (length("liquidity_preset_versions"."name") BETWEEN 1 AND 64 AND "liquidity_preset_versions"."name" = btrim("liquidity_preset_versions"."name") AND "liquidity_preset_versions"."name" !~ '[[:cntrl:]]'),
	CONSTRAINT "liquidity_preset_reason_check" CHECK (length(btrim("liquidity_preset_versions"."reason")) BETWEEN 1 AND 500),
	CONSTRAINT "liquidity_preset_coin_check" CHECK ("liquidity_preset_versions"."budget_coin" BETWEEN 1 AND 1000000000000000 AND "liquidity_preset_versions"."max_loss_coin" BETWEEN 1 AND 1000000000000000),
	CONSTRAINT "liquidity_preset_custom_check" CHECK ("liquidity_preset_versions"."created_by" IS NULL OR ("liquidity_preset_versions"."budget_coin" IS NOT NULL AND "liquidity_preset_versions"."max_loss_coin" IS NOT NULL AND "liquidity_preset_versions"."max_loss_coin" <= "liquidity_preset_versions"."budget_coin" AND "liquidity_preset_versions"."b" IS NOT NULL AND "liquidity_preset_versions"."levels" IS NOT NULL AND "liquidity_preset_versions"."quantity" IS NOT NULL AND "liquidity_preset_versions"."safety_ticks" IS NOT NULL)),
	CONSTRAINT "liquidity_preset_b_check" CHECK ("liquidity_preset_versions"."b" > 0 AND "liquidity_preset_versions"."b" < 'Infinity'::float8 AND 1.0 / "liquidity_preset_versions"."b" < 'Infinity'::float8 AND 100.0 * "liquidity_preset_versions"."b" < 'Infinity'::float8),
	CONSTRAINT "liquidity_preset_ladder_check" CHECK ("liquidity_preset_versions"."levels" BETWEEN 1 AND 9007199254740991 AND "liquidity_preset_versions"."quantity" BETWEEN 1 AND 1000000 AND "liquidity_preset_versions"."safety_ticks" BETWEEN 0 AND 9007199254740991),
	CONSTRAINT "liquidity_preset_caps_check" CHECK (("liquidity_preset_versions"."supply_increase_cap" IS NULL) = ("liquidity_preset_versions"."supply_decrease_cap" IS NULL) AND "liquidity_preset_versions"."supply_increase_cap" BETWEEN 1 AND 1000000 AND "liquidity_preset_versions"."supply_decrease_cap" BETWEEN 1 AND 1000000 AND "liquidity_preset_versions"."trial_cap" BETWEEN 1 AND 1000000)
);
--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD COLUMN "preset_id" uuid;--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD COLUMN "preset_version" integer;--> statement-breakpoint
ALTER TABLE "liquidity_preset_versions" ADD CONSTRAINT "liquidity_preset_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "liquidity_preset_name_unique" ON "liquidity_preset_versions" USING btree (lower("name")) WHERE "liquidity_preset_versions"."version" = 1;--> statement-breakpoint
CREATE UNIQUE INDEX "admin_actions_liquidity_preset_version_idx" ON "admin_actions" USING btree ("target_id",("payload"->>'version')) WHERE "admin_actions"."type" = 'liquidity_preset_change';--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD CONSTRAINT "market_liquidity_versions_preset_fk" FOREIGN KEY ("preset_id","preset_version") REFERENCES "public"."liquidity_preset_versions"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD CONSTRAINT "market_liquidity_versions_preset_check" CHECK (("market_liquidity_versions"."preset_id" IS NULL) = ("market_liquidity_versions"."preset_version" IS NULL));
--> statement-breakpoint
-- #427. The standard is a view of the nine existing release defaults at a point in
-- time. Missing and undecided values are both NULL. The pair is effective together.
-- No release decision, market version or live setting is changed by this migration.
CREATE FUNCTION liquidity_standard_values() RETURNS liquidity_preset_versions
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  standard liquidity_preset_versions;
  k text;
  v jsonb;
  n numeric;
BEGIN
  standard.id := '00000000-0000-4000-8000-000000000427';
  standard.name := '표준';
  standard.archived := false;
  standard.reason := '출시 설정 표준값';
  -- Validate each original scalar before casting or dropping a lone supply
  -- cap. Coin is a canonical decimal JSON string. All other fields are JSON
  -- numbers, and only b can be fractional (release-settings.ts, #170).
  FOR k,v IN SELECT key,value FROM release_settings
    WHERE status<>'undecided' AND key IN (
      'market_maker.default_budget_coin','market_maker.default_max_loss_coin','market_maker.default_b',
      'market_maker.default_levels','market_maker.default_quantity','market_maker.default_safety_ticks',
      'market_maker.default_supply_increase_cap','market_maker.default_supply_decrease_cap',
      'market_maker.default_trial_cap'
    )
  LOOP
    IF k IN ('market_maker.default_budget_coin','market_maker.default_max_loss_coin') THEN
      IF jsonb_typeof(v)<>'string' OR (v#>>'{}') !~ '^[1-9][0-9]{0,15}$' THEN
        RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
      END IF;
      n := (v#>>'{}')::numeric;
      IF n>1000000000000000 THEN
        RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
      END IF;
    ELSIF jsonb_typeof(v)<>'number' THEN
      RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
    ELSIF k='market_maker.default_b' THEN
      standard.b := v::double precision;
      IF standard.b<=0 OR 1.0/standard.b>='Infinity'::float8 OR 100.0*standard.b>='Infinity'::float8 THEN
        RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
      END IF;
      CONTINUE;
    ELSE
      n := v::numeric;
      IF n<>trunc(n) OR n<(CASE WHEN k='market_maker.default_safety_ticks' THEN 0 ELSE 1 END)
         OR n>(CASE WHEN k IN ('market_maker.default_levels','market_maker.default_safety_ticks')
                    THEN 9007199254740991 ELSE 1000000 END) THEN
        RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
      END IF;
    END IF;
    CASE k
      WHEN 'market_maker.default_budget_coin' THEN standard.budget_coin := n;
      WHEN 'market_maker.default_max_loss_coin' THEN standard.max_loss_coin := n;
      WHEN 'market_maker.default_levels' THEN standard.levels := n;
      WHEN 'market_maker.default_quantity' THEN standard.quantity := n;
      WHEN 'market_maker.default_safety_ticks' THEN standard.safety_ticks := n;
      WHEN 'market_maker.default_supply_increase_cap' THEN standard.supply_increase_cap := n;
      WHEN 'market_maker.default_supply_decrease_cap' THEN standard.supply_decrease_cap := n;
      WHEN 'market_maker.default_trial_cap' THEN standard.trial_cap := n;
    END CASE;
  END LOOP;
  IF standard.supply_increase_cap IS NULL OR standard.supply_decrease_cap IS NULL THEN
    standard.supply_increase_cap := NULL;
    standard.supply_decrease_cap := NULL;
  END IF;
  RETURN standard;
EXCEPTION WHEN numeric_value_out_of_range OR division_by_zero THEN
  RAISE EXCEPTION 'invalid liquidity default: %', k USING ERRCODE='check_violation';
END;
$$;
--> statement-breakpoint
-- Match JavaScript trim() independently of LC_CTYPE, including U+FEFF.
CREATE FUNCTION liquidity_preset_trim(text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT btrim($1, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
$$;
--> statement-breakpoint
-- One serialized stream per preset. Direct writers must follow the same role
-- lock and revision order as the service. Archive is an immutable last revision.
CREATE FUNCTION liquidity_preset_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  prev liquidity_preset_versions;
  canonical liquidity_preset_versions;
  standard boolean := NEW.id='00000000-0000-4000-8000-000000000427';
  volume boolean;
  sensitivity boolean;
BEGIN
  IF NOT standard THEN
    PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:admin_roles'));
    IF NEW.name='표준' OR NOT EXISTS (
      SELECT 1 FROM profiles WHERE user_id=NEW.created_by AND role='admin' AND closed_at IS NULL FOR SHARE
    ) THEN
      RAISE EXCEPTION 'a custom preset requires a current admin and a custom name' USING ERRCODE='check_violation';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('buddha:liquidity_presets'),hashtext(NEW.id::text));
  SELECT * INTO prev FROM liquidity_preset_versions WHERE id=NEW.id ORDER BY version DESC LIMIT 1;
  IF NEW.version<>coalesce(prev.version,0)+1 OR prev.archived
     OR (prev.id IS NOT NULL AND prev.name<>NEW.name)
     OR (prev.id IS NULL AND NEW.archived) THEN
    RAISE EXCEPTION 'a preset requires the next active revision of the same name' USING ERRCODE='check_violation';
  END IF;
  -- liquidityPresetNameSchema normalizes before the reserved-name and uniqueness
  -- checks. Direct writers must supply NFC. PostgreSQL regular expressions lack
  -- Unicode property escapes, so spell out the same non-display character set.
  IF NEW.name IS NOT NFC NORMALIZED OR NEW.name<>liquidity_preset_trim(NEW.name)
     OR NEW.name LIKE '%  %' OR NEW.name COLLATE "C" ~ U&'[\00A0\1680\2000-\200A\202F\205F\3000]'
     OR NEW.name COLLATE "C" ~ U&'[\0001-\001F\007F-\009F\00AD\034F\0600-\0605\061C\06DD\070F\0890-\0891\08E2\115F-\1160\17B4-\17B5\180B-\180F\200B-\200F\2028-\202E\2060-\206F\2800\3164\FE00-\FE0F\FEFF\FFA0\FFF0-\FFFB\+0110BD\+0110CD\+013430-\+01343F\+01BCA0-\+01BCA3\+01D159\+01D173-\+01D17A\+0E0000-\+0E0FFF]'
     OR liquidity_preset_trim(NEW.reason)='' THEN
    RAISE EXCEPTION 'a preset requires a valid name and reason' USING ERRCODE='check_violation';
  END IF;
  sensitivity := prev.b IS DISTINCT FROM NEW.b;
  volume := (prev.budget_coin,prev.max_loss_coin,prev.levels,prev.quantity,prev.safety_ticks,
             prev.supply_increase_cap,prev.supply_decrease_cap,prev.trial_cap) IS DISTINCT FROM
            (NEW.budget_coin,NEW.max_loss_coin,NEW.levels,NEW.quantity,NEW.safety_ticks,
             NEW.supply_increase_cap,NEW.supply_decrease_cap,NEW.trial_cap);
  IF prev.id IS NOT NULL AND (
       NEW.archived = (sensitivity OR volume)
       OR (NOT standard AND sensitivity AND volume)
     ) THEN
    RAISE EXCEPTION 'change exactly one preset group, or archive unchanged values' USING ERRCODE='check_violation';
  END IF;
  NEW.created_at := clock_timestamp();
  IF standard THEN
    canonical := liquidity_standard_values();
    canonical.version := NEW.version;
    canonical.created_at := NEW.created_at;
    IF NEW IS DISTINCT FROM canonical THEN
      RAISE EXCEPTION 'only current release defaults can be the standard' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER automation_actor_guard BEFORE INSERT OR UPDATE OF created_by ON liquidity_preset_versions
  FOR EACH ROW EXECUTE FUNCTION refuse_automation_holder('created_by');
--> statement-breakpoint
CREATE TRIGGER liquidity_preset_guard BEFORE INSERT ON liquidity_preset_versions
  FOR EACH ROW EXECUTE FUNCTION liquidity_preset_guard();
--> statement-breakpoint
CREATE TRIGGER liquidity_preset_immutable BEFORE UPDATE OR DELETE ON liquidity_preset_versions
  FOR EACH ROW EXECUTE FUNCTION market_liquidity_versions_keep_record();
--> statement-breakpoint
REVOKE UPDATE, DELETE ON liquidity_preset_versions FROM buddha_app;
--> statement-breakpoint
-- Both versions remain immutable, so these references identify the exact before/after settings.
CREATE FUNCTION liquidity_preset_audit_payload(v liquidity_preset_versions) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public,pg_temp AS $$
  SELECT jsonb_build_object(
    'action', CASE WHEN v.archived THEN 'archive' WHEN v.version=1 THEN 'create' ELSE 'revise' END,
    'name', v.name, 'previousVersion', nullif(v.version-1,0), 'version', v.version, 'reason', v.reason
  )
$$;
--> statement-breakpoint
CREATE FUNCTION liquidity_preset_audit_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.target_type IS DISTINCT FROM 'liquidity_preset' OR NOT EXISTS (
    SELECT 1 FROM liquidity_preset_versions v
    WHERE v.id=NEW.target_id::uuid AND v.id::text=NEW.target_id
      AND v.version::text=NEW.payload->>'version' AND v.created_by=NEW.admin_id
      AND v.created_at=NEW.created_at AND market_maker_control_current_write(v.xmin)
      AND NEW.payload=liquidity_preset_audit_payload(v)
  ) THEN
    RAISE EXCEPTION 'a preset audit requires the matching new revision' USING ERRCODE='check_violation';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER liquidity_preset_audit_guard BEFORE INSERT ON admin_actions
  FOR EACH ROW WHEN (NEW.type='liquidity_preset_change') EXECUTE FUNCTION liquidity_preset_audit_guard();
--> statement-breakpoint
-- AFTER INSERT excludes conflicted writes. Standard snapshots have no creator and their
-- source changes already have release_setting_change records.
CREATE FUNCTION record_liquidity_preset_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  INSERT INTO admin_actions(admin_id,type,target_type,target_id,payload,created_at)
  VALUES(NEW.created_by,'liquidity_preset_change','liquidity_preset',NEW.id::text,
         liquidity_preset_audit_payload(NEW),NEW.created_at);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER liquidity_preset_audit AFTER INSERT ON liquidity_preset_versions
  FOR EACH ROW WHEN (NEW.created_by IS NOT NULL) EXECUTE FUNCTION record_liquidity_preset_change();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION liquidity_preset_audit_payload(liquidity_preset_versions),
  liquidity_preset_audit_guard(),record_liquidity_preset_change() FROM PUBLIC, buddha_app;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION liquidity_preset_audit_payload(liquidity_preset_versions) TO buddha_app;
--> statement-breakpoint
-- Also used after a test/dev TRUNCATE. Only the first save in an empty
-- database materializes the virtual standard if there has been no decision.
CREATE FUNCTION sync_liquidity_standard() RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE
  next_row liquidity_preset_versions;
  prev liquidity_preset_versions;
BEGIN
  -- A lock cannot refresh a fixed snapshot. Two writers of opposite supply
  -- caps must see each other's decisions, even when neither alone changes the standard.
  IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
    RAISE EXCEPTION 'standard preset synchronization requires a fresh snapshot' USING ERRCODE='40001';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('buddha:liquidity_presets'),hashtext('00000000-0000-4000-8000-000000000427'));
  next_row := liquidity_standard_values();
  SELECT * INTO prev FROM liquidity_preset_versions WHERE id=next_row.id ORDER BY version DESC LIMIT 1;
  next_row.created_at := prev.created_at;
  next_row.version := prev.version;
  IF next_row IS DISTINCT FROM prev THEN
    next_row.version := coalesce(prev.version,0)+1;
    INSERT INTO liquidity_preset_versions SELECT next_row.*;
  END IF;
  RETURN next_row.version;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION record_liquidity_standard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
BEGIN
  IF NEW.key IN (
    'market_maker.default_budget_coin','market_maker.default_max_loss_coin','market_maker.default_b',
    'market_maker.default_levels','market_maker.default_quantity','market_maker.default_safety_ticks',
    'market_maker.default_supply_increase_cap','market_maker.default_supply_decrease_cap',
    'market_maker.default_trial_cap'
  ) THEN
    PERFORM sync_liquidity_standard();
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
-- BEFORE serializes decisions on different keys, and captures v1 after
-- a reset. AFTER records only an effective change, including withdrawal.
CREATE TRIGGER liquidity_standard_before BEFORE INSERT OR UPDATE ON release_settings
  FOR EACH ROW EXECUTE FUNCTION record_liquidity_standard();
--> statement-breakpoint
CREATE TRIGGER liquidity_standard_after AFTER INSERT OR UPDATE ON release_settings
  FOR EACH ROW EXECUTE FUNCTION record_liquidity_standard();
--> statement-breakpoint
SELECT sync_liquidity_standard();
--> statement-breakpoint
-- Runs after market_liquidity_versions_check_insert acquired the market
-- and role locks. Legacy draft writers inherit the exact custom pin or
-- use the current standard. Stale custom revisions still fail below.
-- A live control, including one on a legacy market, cannot change the pin.
CREATE FUNCTION market_liquidity_preset_pin() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE m markets; cur market_liquidity_versions; selected liquidity_preset_versions;
BEGIN
  SELECT * INTO STRICT m FROM markets WHERE id=NEW.market_id;
  IF m.current_liquidity_version IS NOT NULL THEN
    SELECT * INTO STRICT cur FROM market_liquidity_versions
      WHERE market_id=m.id AND version=m.current_liquidity_version;
  END IF;
  IF m.opened_liquidity_version IS NOT NULL OR m.status IN ('open','paused') THEN
    IF NEW.preset_id IS NULL AND NEW.preset_version IS NULL THEN
      NEW.preset_id := cur.preset_id;
      NEW.preset_version := cur.preset_version;
    END IF;
    IF (NEW.preset_id,NEW.preset_version) IS DISTINCT FROM (cur.preset_id,cur.preset_version) THEN
      RAISE EXCEPTION 'a live control keeps its original preset version' USING ERRCODE='check_violation';
    END IF;
  ELSIF NEW.preset_id IS NULL AND NEW.preset_version IS NULL THEN
    IF cur.preset_id <> '00000000-0000-4000-8000-000000000427' THEN
      NEW.preset_id := cur.preset_id;
      NEW.preset_version := cur.preset_version;
    ELSE
      NEW.preset_id := '00000000-0000-4000-8000-000000000427';
      NEW.preset_version := sync_liquidity_standard();
    END IF;
    -- A legacy marked draft names neither a preset nor any cap. Inherit
    -- exactly the resolved version, whether standard or custom. Any explicit
    -- values are left untouched for the equality check after insertion.
    IF NEW.m15_rules AND NEW.supply_increase_cap IS NULL
        AND NEW.supply_decrease_cap IS NULL AND NEW.trial_cap IS NULL THEN
      SELECT * INTO STRICT selected FROM liquidity_preset_versions
        WHERE id=NEW.preset_id AND version=NEW.preset_version;
      NEW.supply_increase_cap := selected.supply_increase_cap;
      NEW.supply_decrease_cap := selected.supply_decrease_cap;
      NEW.trial_cap := selected.trial_cap;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER market_liquidity_versions_pin BEFORE INSERT ON market_liquidity_versions
  FOR EACH ROW EXECUTE FUNCTION market_liquidity_preset_pin();
--> statement-breakpoint
-- Check after ordinary column constraints. A deviation in the six core
-- terms uses this version's mandatory reason. The caps are copied exactly
-- on marked drafts. Subsequent approved live controls follow 0123 instead.
CREATE FUNCTION market_liquidity_preset_check() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public,pg_temp AS $$
DECLARE latest liquidity_preset_versions;
BEGIN
  IF EXISTS(SELECT 1 FROM markets WHERE id=NEW.market_id AND status IN ('draft','review')) THEN
    -- The advisory lock cannot refresh a fixed transaction snapshot. It
    -- must be possible to see an archive committed while we were waiting.
    IF current_setting('transaction_isolation') NOT IN ('read committed','read uncommitted') THEN
      RAISE EXCEPTION 'draft preset selection requires a fresh snapshot' USING ERRCODE='40001';
    END IF;
    PERFORM pg_advisory_xact_lock_shared(hashtext('buddha:liquidity_presets'),hashtext(NEW.preset_id::text));
    SELECT * INTO latest FROM liquidity_preset_versions WHERE id=NEW.preset_id ORDER BY version DESC LIMIT 1;
    IF NOT FOUND OR latest.archived OR NEW.preset_version<>latest.version THEN
      RAISE EXCEPTION 'select the latest active preset version' USING ERRCODE='check_violation';
    END IF;
    IF NEW.m15_rules AND (NEW.supply_increase_cap,NEW.supply_decrease_cap,NEW.trial_cap)
          IS DISTINCT FROM (latest.supply_increase_cap,latest.supply_decrease_cap,latest.trial_cap) THEN
      RAISE EXCEPTION 'marked versions copy the selected preset caps' USING ERRCODE='check_violation';
    END IF;
    IF liquidity_preset_trim(NEW.reason)='' THEN
      RAISE EXCEPTION 'liquidity version requires a reason' USING ERRCODE='check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER market_liquidity_versions_check_preset AFTER INSERT ON market_liquidity_versions
  FOR EACH ROW EXECUTE FUNCTION market_liquidity_preset_check();
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION liquidity_standard_values(),sync_liquidity_standard(),liquidity_preset_trim(text),liquidity_preset_guard(),
  record_liquidity_standard(),market_liquidity_preset_pin(),market_liquidity_preset_check() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION liquidity_standard_values(),sync_liquidity_standard(),liquidity_preset_trim(text) TO buddha_app;
