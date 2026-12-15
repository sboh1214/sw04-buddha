CREATE TABLE "collected_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" integer,
	"source_kind" varchar(12) NOT NULL,
	"source_name" varchar(60) NOT NULL,
	"url" varchar(2048) NOT NULL,
	"canonical_url" varchar(2048) NOT NULL,
	"title" varchar(300) NOT NULL,
	"excerpt" varchar(160) NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"published_at" timestamp (3) with time zone NOT NULL,
	"collected_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collected_items_canonical_url_key" UNIQUE("canonical_url"),
	CONSTRAINT "collected_items_source_check" CHECK (("collected_items"."source_kind" = 'admin' AND "collected_items"."source_id" IS NULL AND "collected_items"."source_name" = '관리자 입력')
    OR ("collected_items"."source_kind" IN ('official','wire') AND "collected_items"."source_id" IS NOT NULL AND length("collected_items"."source_name") > 0)),
	CONSTRAINT "collected_items_evidence_check" CHECK ("collected_items"."fingerprint" ~ '^[0-9a-f]{64}$' AND length("collected_items"."title") > 0
    AND "collected_items"."url" ~ '^https?://' AND "collected_items"."canonical_url" ~ '^https?://' AND octet_length("collected_items"."canonical_url") <= 2048)
);
--> statement-breakpoint
CREATE TABLE "collection_observations" (
	"run_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	CONSTRAINT "collection_observations_run_id_item_id_pk" PRIMARY KEY("run_id","item_id"),
	CONSTRAINT "collection_observations_hash_check" CHECK ("collection_observations"."fingerprint" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "collection_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"origin" varchar(12) NOT NULL,
	"source_id" integer,
	"status" varchar(12) NOT NULL,
	"failure" varchar(24),
	"item_count" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_runs_origin_check" CHECK (("collection_runs"."origin" = 'admin' AND "collection_runs"."source_id" IS NULL)
    OR ("collection_runs"."origin" = 'source' AND ("collection_runs"."source_id" IS NOT NULL OR "collection_runs"."status" = 'disabled'))),
	CONSTRAINT "collection_runs_status_check" CHECK ("collection_runs"."status" IN ('succeeded','failed','disabled')
    AND CASE "collection_runs"."status"
      WHEN 'failed' THEN "collection_runs"."failure" IS NOT NULL AND "collection_runs"."failure" <> 'missing_key'
      WHEN 'disabled' THEN "collection_runs"."failure" IS NULL OR "collection_runs"."failure" = 'missing_key'
      ELSE "collection_runs"."failure" IS NULL END
    AND ("collection_runs"."failure" IS NULL OR "collection_runs"."failure" IN ('unsafe_url', 'unavailable', 'timeout', 'too_large', 'invalid_content', 'missing_key', 'persistence_error'))
    AND "collection_runs"."item_count" >= 0 AND ("collection_runs"."status" = 'succeeded' OR "collection_runs"."item_count" = 0))
);
--> statement-breakpoint
ALTER TABLE "collected_items" ADD CONSTRAINT "collected_items_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_observations" ADD CONSTRAINT "collection_observations_run_id_collection_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."collection_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_observations" ADD CONSTRAINT "collection_observations_item_id_collected_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_runs" ADD CONSTRAINT "collection_runs_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collected_items_source_idx" ON "collected_items" USING btree ("source_id","collected_at" desc);--> statement-breakpoint
CREATE INDEX "collected_items_fingerprint_idx" ON "collected_items" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX "collection_observations_item_idx" ON "collection_observations" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "collection_runs_source_idx" ON "collection_runs" USING btree ("source_id","created_at" desc,"id" desc);
--> statement-breakpoint
-- #436: evidence, observations and collection attempts are append-only (ADR-0238).
REVOKE UPDATE, DELETE ON TABLE "collected_items", "collection_runs", "collection_observations" FROM buddha_app;
