CREATE TABLE "claude_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" varchar(24) NOT NULL,
	"trigger" varchar(16) NOT NULL,
	"model" varchar(48),
	"prompt_version" varchar(64) NOT NULL,
	"fake" boolean NOT NULL,
	"status" varchar(24) NOT NULL,
	"reserved_usd_e_7" bigint NOT NULL,
	"cost_usd_e_7" bigint,
	"input_tokens" integer,
	"output_tokens" integer,
	"result" jsonb,
	"started_at" timestamp (3) with time zone NOT NULL,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "claude_runs_task_check" CHECK ("claude_runs"."kind" IN ('classification', 'draft', 'validation', 'weekly')
      AND "claude_runs"."trigger" IN ('manual', 'scheduled') AND length("claude_runs"."prompt_version") > 0
      AND ("claude_runs"."model" IS NULL OR "claude_runs"."model" = 'claude-opus-5-5'
        OR ("claude_runs"."kind" = 'classification' AND "claude_runs"."model" = 'claude-haiku-5-5'))),
	CONSTRAINT "claude_runs_state_check" CHECK (("claude_runs"."status" = 'running') = ("claude_runs"."finished_at" IS NULL)
      AND CASE WHEN "claude_runs"."status" IN ('disabled', 'no_categories', 'invalid_input', 'budget_blocked')
        THEN "claude_runs"."reserved_usd_e_7" = 0 AND "claude_runs"."cost_usd_e_7" IS NOT DISTINCT FROM 0::bigint
        ELSE "claude_runs"."model" IS NOT NULL AND "claude_runs"."reserved_usd_e_7" > 0 AND (
          ("claude_runs"."status" IN ('running', 'provider_error') AND "claude_runs"."cost_usd_e_7" IS NULL) OR
          ("claude_runs"."status" IN ('succeeded', 'invalid_response') AND "claude_runs"."cost_usd_e_7" IS NOT NULL
            AND "claude_runs"."cost_usd_e_7" BETWEEN 0 AND "claude_runs"."reserved_usd_e_7"))
      END),
	CONSTRAINT "claude_runs_usage_check" CHECK (("claude_runs"."status" IN ('succeeded', 'invalid_response')) = ("claude_runs"."input_tokens" IS NOT NULL)
      AND ("claude_runs"."input_tokens" IS NULL) = ("claude_runs"."output_tokens" IS NULL)
      AND ("claude_runs"."input_tokens" IS NULL OR ("claude_runs"."input_tokens" >= 0 AND "claude_runs"."output_tokens" >= 0))
      AND ("claude_runs"."status" = 'succeeded') = ("claude_runs"."result" IS NOT NULL)
      AND ("claude_runs"."result" IS NULL OR (jsonb_typeof("claude_runs"."result") = 'object'
        AND "claude_runs"."result" ? 'categoryIds' AND jsonb_typeof("claude_runs"."result"->'categoryIds') = 'array'
        AND "claude_runs"."result" - 'categoryIds' = '{}'::jsonb)))
);
--> statement-breakpoint
CREATE INDEX "claude_runs_spend_idx" ON "claude_runs" USING btree ("fake","started_at") WHERE "claude_runs"."reserved_usd_e_7" > 0;--> statement-breakpoint
-- #432: the worker inserts the decision once, then can settle an admitted call only once.
REVOKE DELETE, UPDATE ON TABLE "claude_runs" FROM buddha_app;--> statement-breakpoint
GRANT UPDATE ("status", "cost_usd_e_7", "input_tokens", "output_tokens", "result", "finished_at")
  ON TABLE "claude_runs" TO buddha_app;--> statement-breakpoint
CREATE FUNCTION claude_runs_finish_once() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.status <> 'running' OR NEW.status NOT IN ('succeeded', 'invalid_response', 'provider_error') THEN
    RAISE EXCEPTION 'only a pending Claude call can finish'
      USING ERRCODE = 'integrity_constraint_violation', CONSTRAINT = TG_NAME;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER claude_runs_finish_once BEFORE UPDATE ON "claude_runs"
  FOR EACH ROW EXECUTE FUNCTION claude_runs_finish_once();
