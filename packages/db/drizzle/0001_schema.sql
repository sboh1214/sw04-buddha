CREATE TYPE "public"."account_type" AS ENUM('member', 'market_maker', 'automation');--> statement-breakpoint
CREATE TYPE "public"."approval_status" AS ENUM('pending', 'approved', 'rejected', 'retracted');--> statement-breakpoint
CREATE TYPE "public"."fill_kind" AS ENUM('trade', 'pair_mint');--> statement-breakpoint
CREATE TYPE "public"."ledger_account_kind" AS ENUM('user', 'treasury', 'market_collateral', 'market_maker_funds');--> statement-breakpoint
CREATE TYPE "public"."ledger_entry_type" AS ENUM('START_GRANT', 'TREASURY_MINT', 'BOT_ALLOCATION', 'BOT_RECALL', 'PAIR_MINT_COLLATERAL', 'PAIR_BURN_RETURN', 'TRADE_FILL', 'SETTLEMENT_PAYOUT', 'CLOSURE_FORFEIT', 'RECONCILIATION_CORRECTION', 'DEPOSIT', 'BONUS', 'PAYMENT_CANCEL', 'PAYMENT_CANCEL_REVERSAL', 'REGRANT', 'JUDGEMENT_COMPENSATION');--> statement-breakpoint
CREATE TYPE "public"."market_proposal_rejection_reason" AS ENUM('duplicate', 'ambiguous_criteria', 'prohibited_topic', 'other');--> statement-breakpoint
CREATE TYPE "public"."market_proposal_status" AS ENUM('submitted', 'reviewing', 'adopted', 'rejected', 'retracted');--> statement-breakpoint
CREATE TYPE "public"."market_result" AS ENUM('YES', 'NO', 'VOID');--> statement-breakpoint
CREATE TYPE "public"."market_status" AS ENUM('draft', 'review', 'scheduled', 'open', 'paused', 'closed', 'provisional', 'resolved', 'settling', 'settled', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."order_cancel_reason" AS ENUM('by_owner', 'ioc_remainder', 'self_trade', 'paused', 'admin_role', 'restricted', 'account_closed');--> statement-breakpoint
CREATE TYPE "public"."order_reject_reason" AS ENUM('insufficient_coin', 'insufficient_contracts', 'not_open_yet', 'closed', 'paused', 'no_quote', 'price_limit', 'budget_too_small', 'self_trade', 'ledger_hold', 'admin_role_revoked');--> statement-breakpoint
CREATE TYPE "public"."order_side" AS ENUM('buy', 'sell');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('open', 'partially_filled', 'filled', 'cancelled', 'expired', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."outcome" AS ENUM('YES', 'NO');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('pending', 'succeeded', 'failed', 'cancelled', 'refunding', 'refunded');--> statement-breakpoint
CREATE TYPE "public"."release_setting_status" AS ENUM('undecided', 'proposal', 'test', 'approved');--> statement-breakpoint
CREATE TYPE "public"."report_reason" AS ENUM('spam', 'harassment', 'personal_info', 'impersonation', 'collusion_manipulation', 'off_topic', 'rights_infringement', 'other', 'abnormal_trading', 'multi_account');--> statement-breakpoint
CREATE TYPE "public"."report_status" AS ENUM('pending', 'actioned', 'dismissed');--> statement-breakpoint
CREATE TYPE "public"."report_target_type" AS ENUM('post', 'comment', 'profile');--> statement-breakpoint
CREATE TYPE "public"."role" AS ENUM('user', 'admin');--> statement-breakpoint
CREATE TYPE "public"."time_in_force" AS ENUM('ioc', 'gtc');--> statement-breakpoint
CREATE TABLE "admin_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_id" text NOT NULL,
	"type" varchar(40) NOT NULL,
	"target_type" varchar(32),
	"target_id" text,
	"payload" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(40) NOT NULL,
	"target_type" varchar(32),
	"target_id" text,
	"payload" jsonb,
	"requested_by" text NOT NULL,
	"request_reason" text NOT NULL,
	"requested_at" timestamp (3) with time zone NOT NULL,
	"status" "approval_status" DEFAULT 'pending' NOT NULL,
	"decided_by" text,
	"decision_reason" text,
	"decided_at" timestamp (3) with time zone,
	"retracted_at" timestamp (3) with time zone,
	CONSTRAINT "approval_requests_decision_check" CHECK (("approval_requests"."status"::text IN ('pending', 'retracted')) = ("approval_requests"."decided_at" IS NULL) AND ("approval_requests"."decided_at" IS NULL) = ("approval_requests"."decision_reason" IS NULL) AND ("approval_requests"."decided_at" IS NULL) = ("approval_requests"."decided_by" IS NULL) AND ("approval_requests"."status"::text = 'retracted') = ("approval_requests"."retracted_at" IS NOT NULL)),
	CONSTRAINT "approval_requests_reasons_check" CHECK (btrim("approval_requests"."request_reason") <> '' AND btrim("approval_requests"."decision_reason") IS DISTINCT FROM '')
);
--> statement-breakpoint
CREATE TABLE "audit_failures" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" varchar(40) NOT NULL,
	"payload" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp (3) with time zone,
	"refresh_token_expires_at" timestamp (3) with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"token" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" text NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"account_type" "account_type" DEFAULT 'member' NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "balances" (
	"account_id" bigint PRIMARY KEY NOT NULL,
	"user_id" text,
	"available_coin" bigint DEFAULT 0 NOT NULL,
	"locked_coin" bigint DEFAULT 0 NOT NULL,
	"ledger_coin" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "balances_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "balances_available_coin_check" CHECK ("balances"."available_coin" >= 0),
	CONSTRAINT "balances_locked_coin_check" CHECK ("balances"."locked_coin" >= 0),
	CONSTRAINT "balances_ledger_coin_check" CHECK ("balances"."ledger_coin" >= 0)
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"id" serial PRIMARY KEY NOT NULL,
	"slug" varchar(32) NOT NULL,
	"name_ko" varchar(32) NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"parent_id" integer,
	"auto_generation_allowed" boolean DEFAULT false NOT NULL,
	"scope_description" varchar(200),
	CONSTRAINT "categories_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "charge_packages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"amount_coin" bigint NOT NULL,
	"price_krw" integer NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "charge_packages_amount_coin_check" CHECK ("charge_packages"."amount_coin" > 0),
	CONSTRAINT "charge_packages_price_krw_check" CHECK ("charge_packages"."price_krw" > 0),
	CONSTRAINT "charge_packages_price_within_face_value_check" CHECK ("charge_packages"."price_krw" <= "charge_packages"."amount_coin")
);
--> statement-breakpoint
CREATE TABLE "consent_records" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"item" varchar(16) NOT NULL,
	"version" varchar(32) NOT NULL,
	"agreed" boolean NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"client_ip" "inet",
	"user_agent" varchar(512),
	CONSTRAINT "consent_records_item_check" CHECK ("consent_records"."item" IN ('terms', 'privacy', 'age', 'marketing'))
);
--> statement-breakpoint
CREATE TABLE "coupon_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"coupon_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"amount_coin" bigint NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupon_redemptions_coupon_id_user_id_unique" UNIQUE("coupon_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" varchar(32) NOT NULL,
	"amount_coin" bigint NOT NULL,
	"max_redemptions" integer,
	"redeemed_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp (3) with time zone,
	"is_active" boolean DEFAULT true NOT NULL,
	"memo" text,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupons_code_unique" UNIQUE("code"),
	CONSTRAINT "coupons_amount_coin_check" CHECK ("coupons"."amount_coin" > 0),
	CONSTRAINT "coupons_max_redemptions_check" CHECK ("coupons"."max_redemptions" is null or "coupons"."max_redemptions" > 0),
	CONSTRAINT "coupons_redeemed_count_check" CHECK ("coupons"."redeemed_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "fills" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"market_id" uuid NOT NULL,
	"kind" "fill_kind" NOT NULL,
	"incoming_order_id" uuid NOT NULL,
	"resting_order_id" uuid NOT NULL,
	"incoming_owner_id" text NOT NULL,
	"resting_owner_id" text NOT NULL,
	"incoming_account_type" "account_type" NOT NULL,
	"resting_account_type" "account_type" NOT NULL,
	"outcome" "outcome" NOT NULL,
	"side" "order_side" NOT NULL,
	"qty" integer NOT NULL,
	"price_coin" smallint NOT NULL,
	"yes_price_coin" smallint NOT NULL,
	"amount_coin" bigint NOT NULL,
	"fee_coin" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fills_qty_check" CHECK ("fills"."qty" BETWEEN 1 AND 1000000),
	CONSTRAINT "fills_trading_types_check" CHECK ("fills"."incoming_account_type" = 'member' AND "fills"."resting_account_type" IN ('member', 'market_maker')),
	CONSTRAINT "fills_price_coin_check" CHECK ("fills"."price_coin" BETWEEN 1 AND 99),
	CONSTRAINT "fills_yes_price_coin_check" CHECK ("fills"."yes_price_coin" = CASE "fills"."outcome" WHEN 'YES' THEN "fills"."price_coin" ELSE 100 - "fills"."price_coin" END),
	CONSTRAINT "fills_amount_coin_check" CHECK ("fills"."amount_coin" = "fills"."price_coin"::bigint * "fills"."qty"),
	CONSTRAINT "fills_fee_coin_check" CHECK ("fills"."fee_coin" = 0),
	CONSTRAINT "fills_kind_check" CHECK ("fills"."kind" <> 'pair_mint' OR "fills"."side" = 'buy'),
	CONSTRAINT "fills_orders_check" CHECK ("fills"."incoming_order_id" <> "fills"."resting_order_id" AND "fills"."incoming_owner_id" <> "fills"."resting_owner_id")
);
--> statement-breakpoint
CREATE TABLE "profile_interest_categories" (
	"user_id" text NOT NULL,
	"category_id" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profile_interest_categories_user_id_category_id_pk" PRIMARY KEY("user_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "judgement_compensations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"approval_id" uuid NOT NULL,
	"amount_coin" bigint NOT NULL,
	"outcome" varchar(16) NOT NULL,
	"ledger_entry_id" bigint,
	"user_reason" text NOT NULL,
	"requested_by" text NOT NULL,
	"approved_by" text NOT NULL,
	"applied_txid" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "judgement_compensations_ledger_entry_id_unique" UNIQUE("ledger_entry_id"),
	CONSTRAINT "judgement_compensations_incident_id_user_id_unique" UNIQUE("incident_id","user_id"),
	CONSTRAINT "judgement_compensations_amount_check" CHECK ("judgement_compensations"."amount_coin" > 0),
	CONSTRAINT "judgement_compensations_outcome_check" CHECK ("judgement_compensations"."outcome" IN ('paid', 'closed') AND ("judgement_compensations"."outcome" = 'paid') = ("judgement_compensations"."ledger_entry_id" IS NOT NULL)),
	CONSTRAINT "judgement_compensations_user_reason_check" CHECK (btrim("judgement_compensations"."user_reason") <> '' AND char_length("judgement_compensations"."user_reason") <= 500)
);
--> statement-breakpoint
CREATE TABLE "ledger_accounts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" "ledger_account_kind" NOT NULL,
	"owner_id" text,
	"market_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_accounts_shape_check" CHECK (("ledger_accounts"."kind" = 'user' AND "ledger_accounts"."owner_id" IS NOT NULL AND "ledger_accounts"."market_id" IS NULL)
        OR ("ledger_accounts"."kind" = 'treasury' AND "ledger_accounts"."owner_id" IS NULL AND "ledger_accounts"."market_id" IS NULL)
        OR ("ledger_accounts"."kind" = 'market_collateral' AND "ledger_accounts"."owner_id" IS NULL AND "ledger_accounts"."market_id" IS NOT NULL)
        OR ("ledger_accounts"."kind" = 'market_maker_funds' AND "ledger_accounts"."owner_id" IS NOT NULL
            AND "ledger_accounts"."market_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"type" "ledger_entry_type" NOT NULL,
	"amount_coin" bigint NOT NULL,
	"from_account_id" bigint,
	"to_account_id" bigint,
	"from_balance_after_coin" bigint,
	"to_balance_after_coin" bigint,
	"market_id" uuid,
	"ref_type" varchar(32) NOT NULL,
	"ref_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"memo" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_entries_amount_coin_check" CHECK ("ledger_entries"."amount_coin" > 0),
	CONSTRAINT "ledger_entries_sides_check" CHECK (("ledger_entries"."from_account_id" IS NOT NULL OR "ledger_entries"."to_account_id" IS NOT NULL)
        AND "ledger_entries"."from_account_id" IS DISTINCT FROM "ledger_entries"."to_account_id"),
	CONSTRAINT "ledger_entries_balance_after_check" CHECK (("ledger_entries"."from_account_id" IS NULL) = ("ledger_entries"."from_balance_after_coin" IS NULL)
        AND ("ledger_entries"."to_account_id" IS NULL) = ("ledger_entries"."to_balance_after_coin" IS NULL)
        AND ("ledger_entries"."from_balance_after_coin" IS NULL OR "ledger_entries"."from_balance_after_coin" >= 0)
        AND ("ledger_entries"."to_balance_after_coin" IS NULL OR "ledger_entries"."to_balance_after_coin" >= 0)),
	CONSTRAINT "ledger_entries_idempotency_key_check" CHECK ("ledger_entries"."idempotency_key" <> '')
);
--> statement-breakpoint
CREATE TABLE "comment_likes" (
	"comment_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"phone_hash" varchar(64) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comment_likes_phone_hash_comment_id_pk" PRIMARY KEY("phone_hash","comment_id"),
	CONSTRAINT "comment_likes_user_id_comment_id_unique" UNIQUE("user_id","comment_id"),
	CONSTRAINT "comment_likes_phone_hash_check" CHECK ("comment_likes"."phone_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "post_likes" (
	"post_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"phone_hash" varchar(64) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_likes_phone_hash_post_id_pk" PRIMARY KEY("phone_hash","post_id"),
	CONSTRAINT "post_likes_user_id_post_id_unique" UNIQUE("user_id","post_id"),
	CONSTRAINT "post_likes_phone_hash_check" CHECK ("post_likes"."phone_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "link_flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" varchar(2048) NOT NULL,
	"reason" varchar(16) NOT NULL,
	"post_id" uuid,
	"comment_id" uuid,
	"flagged_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"review_action_id" uuid,
	CONSTRAINT "link_flags_url_reason_target_unique" UNIQUE NULLS NOT DISTINCT("url","reason","post_id","comment_id"),
	CONSTRAINT "link_flags_target_check" CHECK (num_nonnulls("link_flags"."post_id", "link_flags"."comment_id") = 1),
	CONSTRAINT "link_flags_reason_check" CHECK ("link_flags"."reason" IN ('same_account', 'many_accounts'))
);
--> statement-breakpoint
CREATE TABLE "link_uses" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"url" varchar(2048) NOT NULL,
	"phone_hash" varchar(64) NOT NULL,
	"post_id" uuid,
	"comment_id" uuid,
	"used_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "link_uses_target_check" CHECK (num_nonnulls("link_uses"."post_id", "link_uses"."comment_id") = 1),
	CONSTRAINT "link_uses_phone_hash_check" CHECK ("link_uses"."phone_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "market_disputes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"judgement_version" integer NOT NULL,
	"user_id" text NOT NULL,
	"links" text[] NOT NULL,
	"reason" text NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"submitted_at" timestamp (3) with time zone NOT NULL,
	"decided_by" text,
	"decided_at" timestamp (3) with time zone,
	"decision_reason" text,
	"retracted_at" timestamp (3) with time zone,
	"closed_at" timestamp (3) with time zone,
	"purged_at" timestamp (3) with time zone,
	CONSTRAINT "market_disputes_market_id_judgement_version_user_id_unique" UNIQUE("market_id","judgement_version","user_id"),
	CONSTRAINT "market_disputes_status_check" CHECK ("market_disputes"."status" IN ('pending', 'dismissed', 'accepted', 'retracted', 'closed_by_correction')),
	CONSTRAINT "market_disputes_links_check" CHECK (("market_disputes"."purged_at" IS NULL AND array_ndims("market_disputes"."links") = 1 AND cardinality("market_disputes"."links") BETWEEN 1 AND 5 AND array_position("market_disputes"."links", NULL) IS NULL) OR ("market_disputes"."purged_at" IS NOT NULL AND "market_disputes"."links" = '{}')),
	CONSTRAINT "market_disputes_reason_check" CHECK (("market_disputes"."purged_at" IS NULL AND btrim("market_disputes"."reason") <> '' AND char_length("market_disputes"."reason") <= 2000) OR ("market_disputes"."purged_at" IS NOT NULL AND "market_disputes"."reason" = '')),
	CONSTRAINT "market_disputes_decision_check" CHECK (("market_disputes"."status" IN ('dismissed', 'accepted')) = ("market_disputes"."decided_by" IS NOT NULL) AND ("market_disputes"."status" IN ('dismissed', 'accepted')) = ("market_disputes"."decided_at" IS NOT NULL) AND ("market_disputes"."status" IN ('dismissed', 'accepted')) = ("market_disputes"."decision_reason" IS NOT NULL) AND ("market_disputes"."decision_reason" IS NULL OR (btrim("market_disputes"."decision_reason") <> '' AND char_length("market_disputes"."decision_reason") <= 500)) AND ("market_disputes"."decided_at" IS NULL OR "market_disputes"."decided_at" >= "market_disputes"."submitted_at")),
	CONSTRAINT "market_disputes_retracted_check" CHECK (("market_disputes"."status" = 'retracted') = ("market_disputes"."retracted_at" IS NOT NULL) AND ("market_disputes"."retracted_at" IS NULL OR "market_disputes"."retracted_at" >= "market_disputes"."submitted_at")),
	CONSTRAINT "market_disputes_closed_check" CHECK (("market_disputes"."status" = 'closed_by_correction') = ("market_disputes"."closed_at" IS NOT NULL) AND ("market_disputes"."closed_at" IS NULL OR "market_disputes"."closed_at" >= "market_disputes"."submitted_at")),
	CONSTRAINT "market_disputes_purged_check" CHECK ("market_disputes"."purged_at" IS NULL OR ("market_disputes"."status" <> 'pending' AND "market_disputes"."purged_at" >= coalesce("market_disputes"."decided_at", "market_disputes"."retracted_at", "market_disputes"."closed_at")))
);
--> statement-breakpoint
CREATE TABLE "market_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"market_id" uuid NOT NULL,
	"type" varchar(40) NOT NULL,
	"actor_id" text,
	"from_status" "market_status",
	"to_status" "market_status",
	"payload" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_events_status_change_check" CHECK ("market_events"."from_status" IS NULL OR ("market_events"."to_status" IS NOT NULL AND "market_events"."to_status" <> "market_events"."from_status"))
);
--> statement-breakpoint
CREATE TABLE "market_judgement_delays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"next_review_at" timestamp (3) with time zone NOT NULL,
	"market_status" "market_status" NOT NULL,
	"judgement_version" integer,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp (3) with time zone NOT NULL,
	"event_id" bigint NOT NULL,
	CONSTRAINT "market_judgement_delays_event_id_unique" UNIQUE("event_id"),
	CONSTRAINT "market_judgement_delays_reason_check" CHECK (btrim("market_judgement_delays"."reason") <> '' AND char_length("market_judgement_delays"."reason") <= 500),
	CONSTRAINT "market_judgement_delays_market_status_check" CHECK ("market_judgement_delays"."market_status" IN ('closed', 'provisional')),
	CONSTRAINT "market_judgement_delays_judgement_version_check" CHECK (("market_judgement_delays"."market_status" <> 'closed' OR "market_judgement_delays"."judgement_version" IS NULL) AND ("market_judgement_delays"."market_status" <> 'provisional' OR ("market_judgement_delays"."judgement_version" IS NOT NULL AND "market_judgement_delays"."judgement_version" >= 1))),
	CONSTRAINT "market_judgement_delays_next_review_at_check" CHECK ("market_judgement_delays"."next_review_at" > "market_judgement_delays"."recorded_at" AND "market_judgement_delays"."next_review_at" <= "market_judgement_delays"."recorded_at" + interval '168 hours')
);
--> statement-breakpoint
CREATE TABLE "market_judgement_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"applied_txid" text NOT NULL,
	"judgement_version" integer NOT NULL,
	"original_result" "market_result" NOT NULL,
	"corrected_result" "market_result" NOT NULL,
	"description" text NOT NULL,
	"evidence_links" text[] NOT NULL,
	"evidence_collected_at" timestamp (3) with time zone NOT NULL,
	"approval_id" uuid NOT NULL,
	"registered_by" text NOT NULL,
	"confirmed_by" text NOT NULL,
	"registered_at" timestamp (3) with time zone NOT NULL,
	"confirmed_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_judgement_incidents_approval_id_unique" UNIQUE("approval_id"),
	CONSTRAINT "market_judgement_incidents_market_id_unique" UNIQUE("market_id"),
	CONSTRAINT "market_judgement_incidents_result_check" CHECK ("market_judgement_incidents"."corrected_result" <> "market_judgement_incidents"."original_result" AND "market_judgement_incidents"."judgement_version" >= 1),
	CONSTRAINT "market_judgement_incidents_confirmed_at_check" CHECK ("market_judgement_incidents"."confirmed_at" > "market_judgement_incidents"."registered_at"),
	CONSTRAINT "market_judgement_incidents_evidence_check" CHECK (array_ndims("market_judgement_incidents"."evidence_links") = 1 AND cardinality("market_judgement_incidents"."evidence_links") BETWEEN 1 AND 5 AND array_position("market_judgement_incidents"."evidence_links", NULL) IS NULL AND "market_judgement_incidents"."evidence_collected_at" <= "market_judgement_incidents"."registered_at" AND btrim("market_judgement_incidents"."description") <> '' AND char_length("market_judgement_incidents"."description") <= 500)
);
--> statement-breakpoint
CREATE TABLE "market_judgements" (
	"market_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"result" "market_result" NOT NULL,
	"source_priority" smallint,
	"source_name" varchar(500),
	"source_url" varchar(500),
	"fallback_reason" text,
	"void_reason" text,
	"evidence_links" text[] NOT NULL,
	"evidence_description" text NOT NULL,
	"collected_at" timestamp (3) with time zone NOT NULL,
	"rule_version" integer NOT NULL,
	"event_deadline_confirmed" boolean NOT NULL,
	"dispute_window_minutes" integer NOT NULL,
	"published_at" timestamp (3) with time zone NOT NULL,
	"dispute_deadline" timestamp (3) with time zone NOT NULL,
	"correction_reason" text,
	"approval_id" uuid NOT NULL,
	"registered_by" text NOT NULL,
	"approved_by" text NOT NULL,
	"provisional_event_id" bigint NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_judgements_market_id_version_pk" PRIMARY KEY("market_id","version"),
	CONSTRAINT "market_judgements_approval_id_unique" UNIQUE("approval_id"),
	CONSTRAINT "market_judgements_version_check" CHECK ("market_judgements"."version" >= 1 AND "market_judgements"."rule_version" >= 1),
	CONSTRAINT "market_judgements_source_check" CHECK (("market_judgements"."source_priority" IS NULL) = ("market_judgements"."source_name" IS NULL) AND ("market_judgements"."source_priority" IS NULL) = ("market_judgements"."source_url" IS NULL) AND "market_judgements"."source_priority" BETWEEN 0 AND 3 AND ("market_judgements"."source_priority" IS NOT NULL OR "market_judgements"."result" = 'VOID')),
	CONSTRAINT "market_judgements_fallback_reason_check" CHECK (("market_judgements"."fallback_reason" IS NOT NULL) = (coalesce("market_judgements"."source_priority", 0) >= 1) AND ("market_judgements"."fallback_reason" IS NULL OR (btrim("market_judgements"."fallback_reason") <> '' AND char_length("market_judgements"."fallback_reason") <= 500))),
	CONSTRAINT "market_judgements_void_reason_check" CHECK (("market_judgements"."void_reason" IS NOT NULL) = ("market_judgements"."result" = 'VOID') AND ("market_judgements"."void_reason" IS NULL OR (btrim("market_judgements"."void_reason") <> '' AND char_length("market_judgements"."void_reason") <= 500))),
	CONSTRAINT "market_judgements_evidence_check" CHECK (array_ndims("market_judgements"."evidence_links") = 1 AND cardinality("market_judgements"."evidence_links") BETWEEN 1 AND 5 AND array_position("market_judgements"."evidence_links", NULL) IS NULL AND btrim("market_judgements"."evidence_description") <> '' AND char_length("market_judgements"."evidence_description") <= 500 AND "market_judgements"."collected_at" <= "market_judgements"."published_at"),
	CONSTRAINT "market_judgements_dispute_check" CHECK ("market_judgements"."dispute_window_minutes" BETWEEN 1 AND 10080 AND "market_judgements"."dispute_deadline" = "market_judgements"."published_at" + make_interval(mins => "market_judgements"."dispute_window_minutes")),
	CONSTRAINT "market_judgements_correction_reason_check" CHECK (("market_judgements"."version" = 1) = ("market_judgements"."correction_reason" IS NULL) AND ("market_judgements"."correction_reason" IS NULL OR (btrim("market_judgements"."correction_reason") <> '' AND char_length("market_judgements"."correction_reason") <= 500)))
);
--> statement-breakpoint
CREATE TABLE "market_links" (
	"low_market_id" uuid NOT NULL,
	"high_market_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_links_low_market_id_high_market_id_pk" PRIMARY KEY("low_market_id","high_market_id"),
	CONSTRAINT "market_links_order_check" CHECK ("market_links"."low_market_id" < "market_links"."high_market_id")
);
--> statement-breakpoint
CREATE TABLE "market_news" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"title" varchar(100) NOT NULL,
	"source_name" varchar(500) NOT NULL,
	"source_url" varchar(500) NOT NULL,
	"published_at" timestamp (3) with time zone NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp (3) with time zone,
	CONSTRAINT "market_news_title_check" CHECK (btrim("market_news"."title") <> ''),
	CONSTRAINT "market_news_source_name_check" CHECK (btrim("market_news"."source_name") <> ''),
	CONSTRAINT "market_news_source_url_check" CHECK ("market_news"."source_url" ~* '^https?://'),
	CONSTRAINT "market_news_published_at_check" CHECK ("market_news"."published_at" <= coalesce("market_news"."edited_at", "market_news"."created_at"))
);
--> statement-breakpoint
CREATE TABLE "market_pause_notices" (
	"pause_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"note" text NOT NULL,
	"confirmed_at" timestamp (3) with time zone NOT NULL,
	"next_notice_at" timestamp (3) with time zone NOT NULL,
	"admin_id" text NOT NULL,
	CONSTRAINT "market_pause_notices_pause_id_revision_pk" PRIMARY KEY("pause_id","revision"),
	CONSTRAINT "market_pause_notices_revision_check" CHECK ("market_pause_notices"."revision">0),
	CONSTRAINT "market_pause_notices_note_check" CHECK (btrim("market_pause_notices"."note") <> '' AND char_length("market_pause_notices"."note") <= 500),
	CONSTRAINT "market_pause_notices_time_check" CHECK ("market_pause_notices"."next_notice_at">"market_pause_notices"."confirmed_at")
);
--> statement-breakpoint
CREATE TABLE "market_pauses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"reason" varchar(40) NOT NULL,
	"note" text NOT NULL,
	"result_published_at" timestamp (3) with time zone,
	"paused_at" timestamp (3) with time zone NOT NULL,
	"paused_by" text,
	"pause_event_id" bigint NOT NULL,
	"review_result" varchar(40),
	"end_kind" varchar(40),
	"ended_at" timestamp (3) with time zone,
	"ended_by" text,
	"end_event_id" bigint,
	"end_approval_id" uuid,
	CONSTRAINT "market_pauses_end_approval_id_unique" UNIQUE("end_approval_id"),
	CONSTRAINT "market_pauses_reason_check" CHECK ("market_pauses"."reason" IN ('early_result', 'ledger_failure', 'basis_change')),
	CONSTRAINT "market_pauses_system_actor_check" CHECK ("market_pauses"."paused_by" IS NOT NULL OR ("market_pauses"."reason"='ledger_failure' AND "market_pauses"."note" IN ('담보·원장 대사에서 불일치가 확인되어 거래를 일시 중단했습니다.', '거래 기록에 확인이 필요한 사항이 있어 거래를 일시 중단했습니다.'))),
	CONSTRAINT "market_pauses_note_check" CHECK (btrim("market_pauses"."note") <> '' AND char_length("market_pauses"."note") <= 500),
	CONSTRAINT "market_pauses_result_published_at_check" CHECK (("market_pauses"."result_published_at" IS NOT NULL) = ("market_pauses"."reason" = 'early_result') AND ("market_pauses"."result_published_at" IS NULL OR "market_pauses"."result_published_at" <= "market_pauses"."paused_at")),
	CONSTRAINT "market_pauses_review_result_check" CHECK ("market_pauses"."review_result" IN ('judgeable', 'not_judgeable')),
	CONSTRAINT "market_pauses_end_kind_check" CHECK ("market_pauses"."end_kind" IN ('resumed', 'early_closed', 'closed_at_close')),
	CONSTRAINT "market_pauses_end_check" CHECK (("market_pauses"."end_kind" IS NULL) = ("market_pauses"."ended_at" IS NULL) AND ("market_pauses"."end_kind" IS NULL) = ("market_pauses"."end_event_id" IS NULL) AND ("market_pauses"."ended_at" IS NULL OR "market_pauses"."ended_at" >= "market_pauses"."paused_at") AND (coalesce("market_pauses"."end_kind", '') IN ('resumed', 'early_closed')) = ("market_pauses"."end_approval_id" IS NOT NULL) AND (coalesce("market_pauses"."end_kind", '') IN ('resumed', 'early_closed')) = ("market_pauses"."ended_by" IS NOT NULL)),
	CONSTRAINT "market_pauses_review_check" CHECK (("market_pauses"."review_result" IS NOT NULL) = ("market_pauses"."reason" = 'basis_change' AND coalesce("market_pauses"."end_kind", '') IN ('resumed', 'early_closed')) AND ("market_pauses"."review_result" IS DISTINCT FROM 'not_judgeable' OR "market_pauses"."end_kind" = 'early_closed'))
);
--> statement-breakpoint
CREATE TABLE "market_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"phone_hash" varchar(64) NOT NULL,
	"question" varchar(100) NOT NULL,
	"deadline" date NOT NULL,
	"yes_condition" varchar(1000) NOT NULL,
	"expected_sources" varchar(500) NOT NULL,
	"background" varchar(5000),
	"category_id" integer,
	"status" "market_proposal_status" DEFAULT 'submitted' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"review_started_at" timestamp (3) with time zone,
	"review_started_by" text,
	"decided_at" timestamp (3) with time zone,
	"decided_by" text,
	"retracted_at" timestamp (3) with time zone,
	"rejection_reason" "market_proposal_rejection_reason",
	"rejection_explanation" varchar(1000),
	"duplicate_market_id" uuid,
	"adoption_memo" varchar(1000),
	"market_id" uuid,
	"market_linked_at" timestamp (3) with time zone,
	"market_linked_by" text,
	"internal_memo" varchar(1000),
	CONSTRAINT "market_proposals_phone_hash_check" CHECK ("market_proposals"."phone_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "market_proposals_text_check" CHECK (btrim("market_proposals"."question") <> '' AND btrim("market_proposals"."yes_condition") <> '' AND btrim("market_proposals"."expected_sources") <> '' AND btrim("market_proposals"."background") IS DISTINCT FROM ''),
	CONSTRAINT "market_proposals_moves_check" CHECK (("market_proposals"."review_started_at" IS NULL) = ("market_proposals"."review_started_by" IS NULL) AND ("market_proposals"."decided_at" IS NULL) = ("market_proposals"."decided_by" IS NULL) AND ("market_proposals"."market_linked_at" IS NULL) = ("market_proposals"."market_linked_by" IS NULL) AND ("market_proposals"."review_started_at" IS NOT NULL OR "market_proposals"."status" NOT IN ('reviewing', 'adopted')) AND ("market_proposals"."review_started_at" IS NULL OR "market_proposals"."status" NOT IN ('submitted', 'retracted')) AND ("market_proposals"."decided_at" IS NOT NULL) = ("market_proposals"."status" IN ('adopted', 'rejected')) AND ("market_proposals"."retracted_at" IS NOT NULL) = ("market_proposals"."status" = 'retracted')),
	CONSTRAINT "market_proposals_rejection_check" CHECK (("market_proposals"."rejection_reason" IS NOT NULL) = ("market_proposals"."status" = 'rejected') AND ("market_proposals"."rejection_reason" IS NULL) = ("market_proposals"."rejection_explanation" IS NULL) AND btrim("market_proposals"."rejection_explanation") IS DISTINCT FROM '' AND coalesce("market_proposals"."rejection_reason" = 'duplicate', false) = ("market_proposals"."duplicate_market_id" IS NOT NULL)),
	CONSTRAINT "market_proposals_adoption_check" CHECK (("market_proposals"."status" = 'adopted' OR ("market_proposals"."adoption_memo" IS NULL AND "market_proposals"."market_id" IS NULL AND "market_proposals"."market_linked_at" IS NULL)) AND ("market_proposals"."market_linked_at" IS NULL OR "market_proposals"."market_id" IS NOT NULL)),
	CONSTRAINT "market_proposals_memo_check" CHECK (btrim("market_proposals"."adoption_memo") IS DISTINCT FROM '' AND btrim("market_proposals"."internal_memo") IS DISTINCT FROM '')
);
--> statement-breakpoint
CREATE TABLE "market_rule_versions" (
	"market_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"content" jsonb NOT NULL,
	"changed_items" text[] DEFAULT '{}'::text[] NOT NULL,
	"reason" text,
	"settlement_impact" text,
	"approval_id" uuid,
	"requested_by" text,
	"created_by" text,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_rule_versions_market_id_version_pk" PRIMARY KEY("market_id","version"),
	CONSTRAINT "market_rule_versions_approval_id_unique" UNIQUE("approval_id"),
	CONSTRAINT "market_rule_versions_version_check" CHECK ("market_rule_versions"."version" >= 1),
	CONSTRAINT "market_rule_versions_supplement_check" CHECK (("market_rule_versions"."version" = 1) = ("market_rule_versions"."approval_id" IS NULL) AND ("market_rule_versions"."version" = 1) = ("market_rule_versions"."requested_by" IS NULL) AND ("market_rule_versions"."version" = 1) = ("market_rule_versions"."reason" IS NULL) AND ("market_rule_versions"."version" = 1) = ("market_rule_versions"."settlement_impact" IS NULL) AND ("market_rule_versions"."version" = 1) = (cardinality("market_rule_versions"."changed_items") = 0) AND ("market_rule_versions"."version" = 1 OR "market_rule_versions"."created_by" IS NOT NULL)),
	CONSTRAINT "market_rule_versions_reasons_check" CHECK (btrim("market_rule_versions"."reason") IS DISTINCT FROM '' AND btrim("market_rule_versions"."settlement_impact") IS DISTINCT FROM ''),
	CONSTRAINT "market_rule_versions_changed_items_check" CHECK ("market_rule_versions"."changed_items" <@ ARRAY['title', 'description', 'backgroundLinks', 'yesExplanation', 'noExplanation', 'yesCondition', 'noCondition', 'eventDeadline', 'primarySource', 'fallbackSources', 'fallbackCondition', 'judgementAsOf', 'longDelayDays', 'delayHandling', 'scheduledOpenAt', 'closeAt', 'scheduledAnnouncementAt', 'scheduledJudgementAt', 'judgementTimeZone']::text[]),
	CONSTRAINT "market_rule_versions_content_check" CHECK (jsonb_typeof("market_rule_versions"."content") = 'object' AND "market_rule_versions"."content" ?& ARRAY['title', 'description', 'backgroundLinks', 'yesExplanation', 'noExplanation', 'yesCondition', 'noCondition', 'eventDeadline', 'primarySource', 'fallbackSources', 'fallbackCondition', 'judgementAsOf', 'longDelayDays', 'delayHandling', 'scheduledOpenAt', 'closeAt', 'scheduledAnnouncementAt', 'scheduledJudgementAt', 'judgementTimeZone']::text[])
);
--> statement-breakpoint
CREATE TABLE "market_search_terms" (
	"user_id" text NOT NULL,
	"query" varchar(100) NOT NULL,
	"search_id" uuid NOT NULL,
	"searched_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_search_terms_user_id_query_pk" PRIMARY KEY("user_id","query")
);
--> statement-breakpoint
CREATE TABLE "market_searches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"query" varchar(100) NOT NULL,
	"searched_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_visits" (
	"user_id" text NOT NULL,
	"market_id" uuid NOT NULL,
	"visit_date" date DEFAULT ((now() AT TIME ZONE 'Asia/Seoul')::date) NOT NULL,
	CONSTRAINT "market_visits_user_id_market_id_visit_date_pk" PRIMARY KEY("user_id","market_id","visit_date")
);
--> statement-breakpoint
CREATE TABLE "market_settlement_steps" (
	"market_id" uuid NOT NULL,
	"step" varchar(20) NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp (3) with time zone,
	"last_error" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_settlement_steps_market_id_step_pk" PRIMARY KEY("market_id","step"),
	CONSTRAINT "market_settlement_steps_attempts_check" CHECK ("market_settlement_steps"."attempts" >= 0),
	CONSTRAINT "market_settlement_steps_completed_at_check" CHECK (("market_settlement_steps"."status" = 'done') = ("market_settlement_steps"."completed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "market_sources" (
	"market_id" uuid NOT NULL,
	"priority" smallint NOT NULL,
	"name" varchar(500) DEFAULT '' NOT NULL,
	"url" varchar(500) DEFAULT '' NOT NULL,
	CONSTRAINT "market_sources_market_id_priority_pk" PRIMARY KEY("market_id","priority"),
	CONSTRAINT "market_sources_priority_check" CHECK ("market_sources"."priority" BETWEEN 0 AND 3),
	CONSTRAINT "market_sources_url_check" CHECK ("market_sources"."url" = '' OR "market_sources"."url" ~* '^https?://'),
	CONSTRAINT "market_sources_not_empty_check" CHECK ("market_sources"."name" <> '' OR "market_sources"."url" <> '')
);
--> statement-breakpoint
CREATE TABLE "market_validation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"content_version" integer NOT NULL,
	"occasion" varchar(20) NOT NULL,
	"result" varchar(20) NOT NULL,
	"checks" jsonb NOT NULL,
	"warning_reason" text,
	"result_unconfirmed_reason" text,
	"ran_by" text NOT NULL,
	"ran_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_validation_runs_content_version_check" CHECK ("market_validation_runs"."content_version" >= 1),
	CONSTRAINT "market_validation_runs_result_unconfirmed_check" CHECK (("market_validation_runs"."result_unconfirmed_reason" IS NOT NULL) = ("market_validation_runs"."occasion" = 'approval' AND "market_validation_runs"."checks" @> '[{"check":"claudeResultKnown","passed":false}]'::jsonb)
        AND ("market_validation_runs"."result_unconfirmed_reason" IS NULL OR btrim("market_validation_runs"."result_unconfirmed_reason") <> '')),
	CONSTRAINT "market_validation_runs_occasion_check" CHECK ("market_validation_runs"."occasion" IN ('draft', 'submission', 'approval')),
	CONSTRAINT "market_validation_runs_result_check" CHECK ("market_validation_runs"."result" IN ('passed', 'warnings', 'errors')),
	CONSTRAINT "market_validation_runs_checks_check" CHECK (jsonb_typeof("market_validation_runs"."checks") = 'array'),
	CONSTRAINT "market_validation_runs_approval_result_check" CHECK ("market_validation_runs"."occasion" <> 'approval' OR "market_validation_runs"."result" <> 'errors'),
	CONSTRAINT "market_validation_runs_warning_reason_check" CHECK (("market_validation_runs"."warning_reason" IS NOT NULL) = ("market_validation_runs"."occasion" = 'approval' AND "market_validation_runs"."result" = 'warnings') AND ("market_validation_runs"."warning_reason" IS NULL OR btrim("market_validation_runs"."warning_reason") <> ''))
);
--> statement-breakpoint
CREATE TABLE "market_semantic_reviews" (
	"run_id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"content_version" integer NOT NULL,
	"request_id" uuid,
	"requested_by" text NOT NULL,
	"requested_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_semantic_reviews_version_check" CHECK ("market_semantic_reviews"."content_version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "markets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" varchar(80) NOT NULL,
	"title" varchar(120) NOT NULL,
	"description" text,
	"background_links" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"yes_explanation" text DEFAULT '' NOT NULL,
	"no_explanation" text DEFAULT '' NOT NULL,
	"yes_condition" text DEFAULT '' NOT NULL,
	"no_condition" text DEFAULT '' NOT NULL,
	"event_deadline" timestamp (3) with time zone,
	"fallback_condition" text DEFAULT '' NOT NULL,
	"judgement_as_of" text DEFAULT '' NOT NULL,
	"long_delay_days" smallint,
	"delay_handling" text DEFAULT '' NOT NULL,
	"category_id" integer NOT NULL,
	"image_url" text,
	"status" "market_status" DEFAULT 'draft' NOT NULL,
	"last_price" smallint,
	"last_fill_at" timestamp (3) with time zone,
	"volume_coin" bigint DEFAULT 0 NOT NULL,
	"trade_count" integer DEFAULT 0 NOT NULL,
	"trader_count" integer DEFAULT 0 NOT NULL,
	"stats_revision" bigint DEFAULT 0 NOT NULL,
	"open_at" timestamp (3) with time zone,
	"scheduled_open_at" timestamp (3) with time zone,
	"close_at" timestamp (3) with time zone NOT NULL,
	"scheduled_announcement_at" timestamp (3) with time zone,
	"scheduled_judgement_at" timestamp (3) with time zone,
	"judgement_time_zone" varchar(64),
	"lead_close_gap_minutes" integer,
	"price_protection_ticks" smallint,
	"rule_version" integer,
	"content_version" integer DEFAULT 1 NOT NULL,
	"seed_draft_exempt" boolean DEFAULT false NOT NULL,
	"assigned_admin_id" text,
	"current_liquidity_version" integer,
	"opened_liquidity_version" integer,
	"resolved_result" "market_result",
	"judgement_version" integer,
	"dispute_deadline" timestamp (3) with time zone,
	"dispute_hold_count" integer DEFAULT 0 NOT NULL,
	"correction_pending" boolean DEFAULT false NOT NULL,
	"resolved_at" timestamp (3) with time zone,
	"settled_at" timestamp (3) with time zone,
	"status_event_id" bigint,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "markets_slug_unique" UNIQUE("slug"),
	CONSTRAINT "markets_liquidity_versions_check" CHECK ("markets"."current_liquidity_version" >= 1 AND "markets"."opened_liquidity_version" >= 1),
	CONSTRAINT "markets_liquidity_check" CHECK ("markets"."status" IN ('draft', 'review', 'cancelled') OR "markets"."current_liquidity_version" IS NOT NULL),
	CONSTRAINT "markets_last_price_check" CHECK ("markets"."last_price" >= 1 AND "markets"."last_price" <= 99),
	CONSTRAINT "markets_last_fill_at_check" CHECK (("markets"."last_price" IS NULL) = ("markets"."last_fill_at" IS NULL)),
	CONSTRAINT "markets_volume_coin_check" CHECK ("markets"."volume_coin" >= 0),
	CONSTRAINT "markets_trade_count_check" CHECK ("markets"."trade_count" >= 0),
	CONSTRAINT "markets_trader_count_check" CHECK ("markets"."trader_count" >= 0),
	CONSTRAINT "markets_long_delay_days_check" CHECK ("markets"."long_delay_days" BETWEEN 1 AND 365),
	CONSTRAINT "markets_open_before_close_check" CHECK (date_trunc('minute', "markets"."scheduled_open_at" AT TIME ZONE 'UTC') < date_trunc('minute', "markets"."close_at" AT TIME ZONE 'UTC')),
	CONSTRAINT "markets_close_by_judgement_check" CHECK (date_trunc('minute', "markets"."close_at" AT TIME ZONE 'UTC') <= date_trunc('minute', "markets"."scheduled_judgement_at" AT TIME ZONE 'UTC')),
	CONSTRAINT "markets_deadline_by_judgement_check" CHECK (date_trunc('minute', "markets"."event_deadline" AT TIME ZONE 'UTC') <= date_trunc('minute', "markets"."scheduled_judgement_at" AT TIME ZONE 'UTC')),
	CONSTRAINT "markets_lead_close_gap_minutes_check" CHECK ("markets"."lead_close_gap_minutes" >= 0),
	CONSTRAINT "markets_price_protection_ticks_check" CHECK ("markets"."price_protection_ticks" BETWEEN 1 AND 98),
	CONSTRAINT "markets_rule_version_check" CHECK ("markets"."rule_version" >= 1),
	CONSTRAINT "markets_approved_terms_check" CHECK ("markets"."status" IN ('draft', 'review') OR ("markets"."description" IS NOT NULL AND "markets"."event_deadline" IS NOT NULL AND "markets"."long_delay_days" IS NOT NULL AND "markets"."scheduled_open_at" IS NOT NULL AND "markets"."scheduled_judgement_at" IS NOT NULL AND "markets"."judgement_time_zone" IS NOT NULL AND "markets"."price_protection_ticks" IS NOT NULL AND "markets"."assigned_admin_id" IS NOT NULL)),
	CONSTRAINT "markets_opened_check" CHECK (CASE WHEN "markets"."status" IN ('draft', 'review', 'scheduled') THEN "markets"."open_at" IS NULL AND "markets"."rule_version" IS NULL WHEN "markets"."status" = 'cancelled' THEN ("markets"."open_at" IS NULL) = ("markets"."rule_version" IS NULL) ELSE "markets"."open_at" IS NOT NULL AND "markets"."rule_version" IS NOT NULL END),
	CONSTRAINT "markets_content_version_check" CHECK ("markets"."content_version" >= 1),
	CONSTRAINT "markets_background_links_check" CHECK (CASE WHEN jsonb_typeof("markets"."background_links") = 'array' THEN jsonb_array_length("markets"."background_links") <= 5 AND NOT jsonb_path_exists("markets"."background_links", '$[*] ? (@.type() != "string" || !(@ like_regex "^https?://[^/?#@[:space:][:cntrl:]]+([/?#][^[:space:][:cntrl:]]*)?$" flag "i"))'::jsonpath) ELSE false END),
	CONSTRAINT "markets_judgement_version_check" CHECK ("markets"."judgement_version" >= 1),
	CONSTRAINT "markets_judged_check" CHECK ("markets"."status" NOT IN ('provisional', 'resolved', 'settling', 'settled') OR ("markets"."judgement_version" IS NOT NULL AND "markets"."dispute_deadline" IS NOT NULL AND "markets"."resolved_result" IS NOT NULL)),
	CONSTRAINT "markets_stats_revision_check" CHECK ("markets"."stats_revision" >= 0),
	CONSTRAINT "markets_dispute_hold_count_check" CHECK ("markets"."dispute_hold_count" >= 0),
	CONSTRAINT "markets_dispute_hold_status_check" CHECK ("markets"."dispute_hold_count" = 0 OR "markets"."status" = 'provisional'),
	CONSTRAINT "markets_correction_pending_status_check" CHECK (NOT "markets"."correction_pending" OR "markets"."status" = 'provisional')
);
--> statement-breakpoint
CREATE TABLE "media_deletions" (
	"storage_key" varchar(160) PRIMARY KEY NOT NULL,
	"queued_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	CONSTRAINT "media_deletions_attempts_check" CHECK ("media_deletions"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "media_objects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"kind" varchar(16) NOT NULL,
	"storage_key" varchar(160) NOT NULL,
	"content_type" varchar(32) NOT NULL,
	"byte_size" integer NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"attached_at" timestamp (3) with time zone,
	CONSTRAINT "media_objects_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "media_objects_id_owner_id_kind_unique" UNIQUE("id","owner_id","kind"),
	CONSTRAINT "media_objects_kind_check" CHECK ("media_objects"."kind" IN ('post_image', 'profile_image')),
	CONSTRAINT "media_objects_content_type_check" CHECK ("media_objects"."content_type" IN ('image/jpeg', 'image/png', 'image/webp', 'image/gif')),
	CONSTRAINT "media_objects_size_check" CHECK ("media_objects"."byte_size" > 0 AND "media_objects"."width" > 0 AND "media_objects"."height" > 0),
	CONSTRAINT "media_objects_profile_image_attached_check" CHECK ("media_objects"."kind" <> 'profile_image' OR "media_objects"."attached_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "moderation_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" varchar(32) NOT NULL,
	"user_id" text NOT NULL,
	"post_id" uuid,
	"comment_id" uuid,
	"reason" "report_reason" NOT NULL,
	"note" varchar(500),
	"memo" varchar(500),
	"request_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp (3) with time zone,
	"cancelled_at" timestamp (3) with time zone,
	"cancelled_by" text,
	"cancel_reason" varchar(500),
	CONSTRAINT "moderation_actions_type_check" CHECK ("moderation_actions"."type" IN ('hide', 'warning', 'nickname_reset', 'bio_clear', 'image_remove', 'writing_restriction', 'account_restriction')),
	CONSTRAINT "moderation_actions_subject_check" CHECK (CASE "moderation_actions"."type" WHEN 'hide' THEN num_nonnulls("moderation_actions"."post_id", "moderation_actions"."comment_id") = 1 WHEN 'warning' THEN num_nonnulls("moderation_actions"."post_id", "moderation_actions"."comment_id") <= 1 WHEN 'writing_restriction' THEN num_nonnulls("moderation_actions"."post_id", "moderation_actions"."comment_id") <= 1 WHEN 'account_restriction' THEN num_nonnulls("moderation_actions"."post_id", "moderation_actions"."comment_id") <= 1 ELSE num_nonnulls("moderation_actions"."post_id", "moderation_actions"."comment_id") = 0 END),
	CONSTRAINT "moderation_actions_reason_check" CHECK (CASE WHEN "moderation_actions"."type" = 'account_restriction' THEN "moderation_actions"."reason"::text IN ('spam', 'harassment', 'personal_info', 'impersonation', 'collusion_manipulation', 'abnormal_trading', 'multi_account', 'other') AND "moderation_actions"."note" IS NOT NULL ELSE "moderation_actions"."reason"::text IN ('spam', 'harassment', 'personal_info', 'impersonation', 'collusion_manipulation', 'off_topic', 'rights_infringement', 'other') END),
	CONSTRAINT "moderation_actions_note_check" CHECK ("moderation_actions"."note" IS NULL OR btrim("moderation_actions"."note") <> ''),
	CONSTRAINT "moderation_actions_other_note_check" CHECK ("moderation_actions"."reason" <> 'other' OR "moderation_actions"."note" IS NOT NULL),
	CONSTRAINT "moderation_actions_ends_at_check" CHECK ("moderation_actions"."ends_at" IS NULL OR ("moderation_actions"."type" IN ('writing_restriction', 'account_restriction') AND "moderation_actions"."ends_at" >= "moderation_actions"."created_at")),
	CONSTRAINT "moderation_actions_memo_check" CHECK ("moderation_actions"."memo" IS NULL OR ("moderation_actions"."type" = 'account_restriction' AND btrim("moderation_actions"."memo") <> '')),
	CONSTRAINT "moderation_actions_request_id_check" CHECK (CASE WHEN "moderation_actions"."type" = 'account_restriction' THEN "moderation_actions"."request_id" IS NOT NULL AND "moderation_actions"."request_id" ~ '^[A-Za-z0-9_-]{8,128}$' ELSE "moderation_actions"."request_id" IS NULL END),
	CONSTRAINT "moderation_actions_cancellation_check" CHECK (("moderation_actions"."cancelled_at" IS NULL) = ("moderation_actions"."cancelled_by" IS NULL) AND ("moderation_actions"."cancelled_at" IS NULL) = ("moderation_actions"."cancel_reason" IS NULL) AND btrim("moderation_actions"."cancel_reason") IS DISTINCT FROM ''),
	CONSTRAINT "moderation_actions_not_own_check" CHECK ("moderation_actions"."type" = 'hide' OR ("moderation_actions"."created_by" <> "moderation_actions"."user_id" AND "moderation_actions"."cancelled_by" IS DISTINCT FROM "moderation_actions"."user_id"))
);
--> statement-breakpoint
CREATE TABLE "profile_item_removals" (
	"action_id" uuid PRIMARY KEY NOT NULL,
	"nickname" varchar(20),
	"bio" varchar(160),
	"image_id" uuid,
	CONSTRAINT "profile_item_removals_image_id_unique" UNIQUE("image_id"),
	CONSTRAINT "profile_item_removals_item_check" CHECK (num_nonnulls("profile_item_removals"."nickname", "profile_item_removals"."bio", "profile_item_removals"."image_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_type" "report_target_type" NOT NULL,
	"post_id" uuid,
	"comment_id" uuid,
	"reported_user_id" text NOT NULL,
	"target_key" text GENERATED ALWAYS AS (coalesce(post_id::text, comment_id::text, reported_user_id)) STORED NOT NULL,
	"reporter_id" text NOT NULL,
	"reporter_phone_hash" varchar(64) NOT NULL,
	"reason" "report_reason" NOT NULL,
	"description" varchar(500),
	"status" "report_status" DEFAULT 'pending' NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp (3) with time zone,
	"resolved_by" text,
	"action_id" uuid,
	"dismissal_reason" varchar(500),
	CONSTRAINT "reports_target_check" CHECK (("reports"."target_type" = 'post') = ("reports"."post_id" IS NOT NULL) AND ("reports"."target_type" = 'comment') = ("reports"."comment_id" IS NOT NULL)),
	CONSTRAINT "reports_phone_hash_check" CHECK ("reports"."reporter_phone_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "reports_reason_check" CHECK ("reports"."reason"::text IN ('spam', 'harassment', 'personal_info', 'impersonation', 'collusion_manipulation', 'off_topic', 'rights_infringement', 'other')),
	CONSTRAINT "reports_description_check" CHECK ("reports"."description" IS NULL OR btrim("reports"."description") <> ''),
	CONSTRAINT "reports_other_description_check" CHECK ("reports"."reason" <> 'other' OR "reports"."description" IS NOT NULL),
	CONSTRAINT "reports_resolution_check" CHECK (("reports"."status" = 'pending') = ("reports"."resolved_at" IS NULL) AND ("reports"."resolved_at" IS NULL) = ("reports"."resolved_by" IS NULL) AND ("reports"."status" = 'actioned') = ("reports"."action_id" IS NOT NULL) AND ("reports"."status" = 'dismissed') = ("reports"."dismissal_reason" IS NOT NULL) AND btrim("reports"."dismissal_reason") IS DISTINCT FROM ''),
	CONSTRAINT "reports_not_own_check" CHECK ("reports"."reporter_id" <> "reports"."reported_user_id")
);
--> statement-breakpoint
CREATE TABLE "restriction_end_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"action_id" uuid NOT NULL,
	"kind" varchar(16) NOT NULL,
	"previous_ends_at" timestamp (3) with time zone,
	"ends_at" timestamp (3) with time zone NOT NULL,
	"reason" varchar(500) NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "restriction_end_changes_kind_check" CHECK ("restriction_end_changes"."kind" IN ('shorten', 'lift')),
	CONSTRAINT "restriction_end_changes_reason_check" CHECK (btrim("restriction_end_changes"."reason") <> ''),
	CONSTRAINT "restriction_end_changes_earlier_check" CHECK ("restriction_end_changes"."previous_ends_at" IS NULL OR "restriction_end_changes"."ends_at" < "restriction_end_changes"."previous_ends_at")
);
--> statement-breakpoint
CREATE TABLE "nickname_holds" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"nickname" varchar(20) NOT NULL,
	"user_id" text,
	"released_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"action_id" uuid,
	CONSTRAINT "nickname_holds_action_id_unique" UNIQUE("action_id")
);
--> statement-breakpoint
CREATE TABLE "notice_images" (
	"notice_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notice_images_notice_id_media_id_pk" PRIMARY KEY("notice_id","media_id"),
	CONSTRAINT "notice_images_media_id_unique" UNIQUE("media_id")
);
--> statement-breakpoint
CREATE TABLE "notice_revisions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"notice_id" uuid NOT NULL,
	"title" varchar(100) NOT NULL,
	"body" jsonb NOT NULL,
	"body_text" text NOT NULL,
	"image_ids" uuid[] NOT NULL,
	"written_at" timestamp (3) with time zone NOT NULL,
	"replaced_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" varchar(100) NOT NULL,
	"body" jsonb NOT NULL,
	"body_text" text NOT NULL,
	"image_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp (3) with time zone,
	"pinned_at" timestamp (3) with time zone,
	"pin_slot" smallint,
	CONSTRAINT "notices_pin_slot_unique" UNIQUE("pin_slot"),
	CONSTRAINT "notices_title_check" CHECK (btrim("notices"."title") <> ''),
	CONSTRAINT "notices_pin_slot_check" CHECK ("notices"."pin_slot" BETWEEN 1 AND 3),
	CONSTRAINT "notices_pinned_check" CHECK (("notices"."pinned_at" IS NULL) = ("notices"."pin_slot" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "notification_inboxes" (
	"user_id" text PRIMARY KEY NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"categories_off" text[] DEFAULT '{}'::text[] NOT NULL,
	CONSTRAINT "notification_inboxes_categories_off_check" CHECK ("notification_inboxes"."categories_off" <@ ARRAY['trade', 'market', 'community', 'price']::text[])
);
--> statement-breakpoint
CREATE TABLE "notification_keys" (
	"user_id" text NOT NULL,
	"type" varchar(48) NOT NULL,
	"event_key" varchar(128) NOT NULL,
	"notification_id" uuid NOT NULL,
	CONSTRAINT "notification_keys_user_id_type_event_key_pk" PRIMARY KEY("user_id","type","event_key"),
	CONSTRAINT "notification_keys_type_check" CHECK ("notification_keys"."type" ~ '^[a-z][a-z0-9_]{1,47}$'),
	CONSTRAINT "notification_keys_event_key_check" CHECK ("notification_keys"."event_key" ~ '^[A-Za-z0-9:_-]{1,128}$')
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"type" varchar(48) NOT NULL,
	"category" varchar(16) NOT NULL,
	"params" jsonb NOT NULL,
	"target" jsonb NOT NULL,
	"merge_key" varchar(128),
	"event_count" integer DEFAULT 1 NOT NULL,
	"occurred_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp (3) with time zone,
	CONSTRAINT "notifications_id_user_id_type_unique" UNIQUE("id","user_id","type"),
	CONSTRAINT "notifications_type_check" CHECK ("notifications"."type" ~ '^[a-z][a-z0-9_]{1,47}$'),
	CONSTRAINT "notifications_category_check" CHECK ("notifications"."category" IN ('trade', 'market', 'community', 'price')),
	CONSTRAINT "notifications_params_check" CHECK (jsonb_typeof("notifications"."params") = 'object'),
	CONSTRAINT "notifications_target_check" CHECK (jsonb_typeof("notifications"."target") = 'object' AND jsonb_typeof("notifications"."target" -> 'kind') IS NOT DISTINCT FROM 'string'),
	CONSTRAINT "notifications_merge_key_check" CHECK ("notifications"."merge_key" ~ '^[A-Za-z0-9:_-]{1,128}$'),
	CONSTRAINT "notifications_event_count_check" CHECK ("notifications"."event_count" >= 1)
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"market_id" uuid NOT NULL,
	"outcome" "outcome" NOT NULL,
	"side" "order_side" NOT NULL,
	"time_in_force" time_in_force NOT NULL,
	"limit_price" smallint NOT NULL,
	"protected_limit_price" smallint NOT NULL,
	"reference_price" smallint,
	"protection_ticks" smallint,
	"qty" integer,
	"budget_coin" bigint,
	"filled_qty" integer DEFAULT 0 NOT NULL,
	"filled_amount_coin" bigint DEFAULT 0 NOT NULL,
	"unspent_coin" bigint,
	"status" "order_status" NOT NULL,
	"reject_reason" "order_reject_reason",
	"cancel_reason" "order_cancel_reason",
	"idempotency_key" text NOT NULL,
	"arrival_seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "orders_arrival_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone,
	"trial_insert_txid" text,
	"maker_strategy" text,
	"maker_liquidity_version" integer,
	"maker_generation" bigint,
	"maker_quote_insert_txid" text,
	"maker_quote_unposted" boolean DEFAULT false NOT NULL,
	"renewed_at" timestamp (3) with time zone,
	"ended_at" timestamp (3) with time zone,
	CONSTRAINT "orders_renewal_check" CHECK ("orders"."renewed_at" IS NULL OR ("orders"."expires_at" IS NOT NULL AND isfinite("orders"."renewed_at")
        AND "orders"."renewed_at" > "orders"."created_at" AND "orders"."renewed_at" < "orders"."expires_at")),
	CONSTRAINT "orders_expiry_check" CHECK ("orders"."expires_at" IS NULL OR ("orders"."time_in_force" = 'gtc' AND isfinite("orders"."expires_at")
        AND "orders"."expires_at" > "orders"."created_at")),
	CONSTRAINT "orders_maker_origin_check" CHECK (("orders"."maker_strategy" IS NULL AND "orders"."maker_liquidity_version" IS NULL AND "orders"."maker_generation" IS NULL)
        OR ("orders"."maker_strategy" IS NOT NULL AND "orders"."maker_liquidity_version" IS NOT NULL
          AND "orders"."maker_liquidity_version" >= 1
          AND ("orders"."maker_generation" IS NULL OR "orders"."maker_generation" >= 1))),
	CONSTRAINT "orders_limit_price_check" CHECK ("orders"."limit_price" BETWEEN 1 AND 99),
	CONSTRAINT "orders_protected_limit_price_check" CHECK ("orders"."protected_limit_price" BETWEEN 1 AND 99),
	CONSTRAINT "orders_reference_price_check" CHECK ("orders"."reference_price" BETWEEN 1 AND 99),
	CONSTRAINT "orders_protection_ticks_check" CHECK ("orders"."protection_ticks" BETWEEN 1 AND 98),
	CONSTRAINT "orders_qty_check" CHECK ("orders"."qty" BETWEEN 1 AND 1000000),
	CONSTRAINT "orders_budget_coin_check" CHECK ("orders"."budget_coin" BETWEEN 1 AND 1000000),
	CONSTRAINT "orders_size_check" CHECK (("orders"."qty" IS NULL) <> ("orders"."budget_coin" IS NULL)
        AND ("orders"."budget_coin" IS NULL OR ("orders"."side" = 'buy' AND "orders"."time_in_force" = 'ioc'))
        AND ("orders"."budget_coin" IS NULL) = ("orders"."unspent_coin" IS NULL)
        AND ("orders"."budget_coin" IS NULL
             OR ("orders"."unspent_coin" >= 0 AND "orders"."filled_amount_coin" + "orders"."unspent_coin" = "orders"."budget_coin"))),
	CONSTRAINT "orders_filled_check" CHECK ("orders"."filled_qty" >= 0 AND ("orders"."qty" IS NULL OR "orders"."filled_qty" <= "orders"."qty")
        AND "orders"."filled_amount_coin" >= 0 AND ("orders"."filled_qty" = 0) = ("orders"."filled_amount_coin" = 0)),
	CONSTRAINT "orders_protection_check" CHECK (CASE "orders"."time_in_force"
        WHEN 'gtc' THEN "orders"."protected_limit_price" = "orders"."limit_price"
          AND "orders"."reference_price" IS NULL AND "orders"."protection_ticks" IS NULL
        ELSE CASE WHEN "orders"."protection_ticks" IS NULL
          THEN "orders"."reference_price" IS NULL AND "orders"."protected_limit_price" = "orders"."limit_price"
            AND "orders"."reject_reason" IS NOT NULL
            AND "orders"."reject_reason"::text IN ('not_open_yet', 'paused', 'closed', 'ledger_hold', 'admin_role_revoked')
          ELSE ("orders"."reference_price" IS NULL AND "orders"."protected_limit_price" = "orders"."limit_price")
            OR ("orders"."side" = 'buy' AND "orders"."protected_limit_price"
                = LEAST("orders"."limit_price", "orders"."reference_price" + "orders"."protection_ticks", 99))
            OR ("orders"."side" = 'sell' AND "orders"."protected_limit_price"
                = GREATEST("orders"."limit_price", "orders"."reference_price" - "orders"."protection_ticks", 1))
          END
        END),
	CONSTRAINT "orders_status_check" CHECK (CASE "orders"."status"
        WHEN 'open' THEN "orders"."filled_qty" = 0
        WHEN 'partially_filled' THEN "orders"."qty" IS NOT NULL AND "orders"."filled_qty" > 0
          AND "orders"."filled_qty" < "orders"."qty"
        WHEN 'filled' THEN CASE WHEN "orders"."qty" IS NULL THEN "orders"."filled_qty" >= 1
          ELSE "orders"."filled_qty" = "orders"."qty" END
        WHEN 'cancelled' THEN ("orders"."qty" IS NULL OR "orders"."filled_qty" < "orders"."qty")
          AND ("orders"."time_in_force" = 'gtc' OR "orders"."filled_qty" >= 1)
        WHEN 'expired' THEN "orders"."time_in_force" = 'gtc' AND "orders"."qty" IS NOT NULL
          AND "orders"."filled_qty" < "orders"."qty"
        ELSE "orders"."filled_qty" = 0
        END
        AND ("orders"."status" = 'rejected') = ("orders"."reject_reason" IS NOT NULL)
        AND ("orders"."status" = 'cancelled') = ("orders"."cancel_reason" IS NOT NULL)
        AND ("orders"."status" IN ('open', 'partially_filled')) = ("orders"."ended_at" IS NULL)
        AND ("orders"."status" NOT IN ('open', 'partially_filled') OR ("orders"."time_in_force" = 'gtc' AND "orders"."qty" IS NOT NULL))),
	CONSTRAINT "orders_reason_check" CHECK (("orders"."reject_reason" IS DISTINCT FROM 'budget_too_small' OR "orders"."budget_coin" IS NOT NULL)
        AND ("orders"."cancel_reason" IS DISTINCT FROM 'ioc_remainder' OR "orders"."time_in_force" = 'ioc'))
);
--> statement-breakpoint
CREATE TABLE "payment_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"payment_id" uuid NOT NULL,
	"type" varchar(32) NOT NULL,
	"result_code" varchar(16),
	"result_message" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"amount_coin" bigint NOT NULL,
	"price_krw" integer NOT NULL,
	"package_id" uuid,
	"provider" varchar(32) NOT NULL,
	"provider_ref" text,
	"status" "payment_status" DEFAULT 'pending' NOT NULL,
	"method" varchar(16),
	"approved_at" timestamp (3) with time zone,
	"refunded_at" timestamp (3) with time zone,
	"result_message" text,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_amount_coin_check" CHECK ("payments"."amount_coin" > 0),
	CONSTRAINT "payments_price_krw_check" CHECK ("payments"."price_krw" > 0)
);
--> statement-breakpoint
CREATE TABLE "phone_verification_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"phone" varchar(11) NOT NULL,
	"real_name" varchar(30) NOT NULL,
	"code_hash" varchar(64) NOT NULL,
	"sent_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"consumed_at" timestamp (3) with time zone,
	"client_ip" "inet",
	"send_outcome" varchar(8) DEFAULT 'unknown' NOT NULL,
	CONSTRAINT "phone_verification_codes_attempts_check" CHECK ("phone_verification_codes"."attempts" >= 0),
	CONSTRAINT "phone_verification_codes_expiry_check" CHECK ("phone_verification_codes"."expires_at" > "phone_verification_codes"."sent_at"),
	CONSTRAINT "phone_verification_codes_send_outcome_check" CHECK ("phone_verification_codes"."send_outcome" IN ('accepted', 'unknown'))
);
--> statement-breakpoint
CREATE TABLE "phone_verification_refused_sends" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"attempted_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "phone_verifications" (
	"user_id" text PRIMARY KEY NOT NULL,
	"phone" varchar(11) NOT NULL,
	"real_name" varchar(30) NOT NULL,
	"verified_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_verifications_phone_unique" UNIQUE("phone"),
	CONSTRAINT "phone_verifications_phone_check" CHECK ("phone_verifications"."phone" ~ '^01[016789][0-9]{7,8}$')
);
--> statement-breakpoint
CREATE TABLE "positions" (
	"user_id" text NOT NULL,
	"market_id" uuid NOT NULL,
	"outcome" "outcome" NOT NULL,
	"qty" integer DEFAULT 0 NOT NULL,
	"locked_qty" integer DEFAULT 0 NOT NULL,
	"cost_basis_coin" bigint DEFAULT 0 NOT NULL,
	"realized_pnl_coin" bigint DEFAULT 0 NOT NULL,
	"settled" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "positions_user_id_market_id_outcome_pk" PRIMARY KEY("user_id","market_id","outcome"),
	CONSTRAINT "positions_qty_check" CHECK ("positions"."qty" >= 0),
	CONSTRAINT "positions_locked_qty_check" CHECK ("positions"."locked_qty" >= 0 AND "positions"."locked_qty" <= "positions"."qty"),
	CONSTRAINT "positions_cost_basis_coin_check" CHECK ("positions"."cost_basis_coin" >= 0)
);
--> statement-breakpoint
CREATE TABLE "post_comment_counts" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "post_comment_counts_count_check" CHECK ("post_comment_counts"."count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "post_comment_revisions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"comment_id" uuid NOT NULL,
	"body" varchar(1000) NOT NULL,
	"written_at" timestamp (3) with time zone NOT NULL,
	"replaced_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "post_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"post_id" uuid NOT NULL,
	"parent_id" uuid,
	"parent_created_at" timestamp (3) with time zone,
	"author_id" text NOT NULL,
	"body" varchar(1000) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp (3) with time zone,
	"deleted_at" timestamp (3) with time zone,
	"hidden_at" timestamp (3) with time zone,
	"purged_at" timestamp (3) with time zone,
	"is_reply" boolean GENERATED ALWAYS AS (parent_id IS NOT NULL) STORED NOT NULL,
	"parent_is_reply" boolean GENERATED ALWAYS AS (CASE WHEN parent_id IS NOT NULL THEN false END) STORED,
	CONSTRAINT "post_comments_post_id_id_created_at_is_reply_unique" UNIQUE("post_id","id","created_at","is_reply"),
	CONSTRAINT "post_comments_body_check" CHECK (btrim("post_comments"."body") <> '' OR "post_comments"."purged_at" IS NOT NULL),
	CONSTRAINT "post_comments_parent_created_at_check" CHECK (("post_comments"."parent_id" IS NULL) = ("post_comments"."parent_created_at" IS NULL)),
	CONSTRAINT "post_comments_purged_check" CHECK ("post_comments"."purged_at" IS NULL OR ((("post_comments"."deleted_at" IS NOT NULL AND "post_comments"."purged_at" >= "post_comments"."deleted_at") OR ("post_comments"."hidden_at" IS NOT NULL AND "post_comments"."purged_at" >= "post_comments"."hidden_at")) AND "post_comments"."body" = ''))
);
--> statement-breakpoint
CREATE TABLE "post_images" (
	"post_id" uuid NOT NULL,
	"media_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_images_post_id_media_id_pk" PRIMARY KEY("post_id","media_id"),
	CONSTRAINT "post_images_media_id_unique" UNIQUE("media_id")
);
--> statement-breakpoint
CREATE TABLE "post_revisions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"post_id" uuid NOT NULL,
	"title" varchar(100),
	"body" jsonb NOT NULL,
	"body_text" text NOT NULL,
	"image_ids" uuid[] NOT NULL,
	"written_at" timestamp (3) with time zone NOT NULL,
	"replaced_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"author_id" text NOT NULL,
	"title" varchar(100),
	"body" jsonb NOT NULL,
	"body_text" text NOT NULL,
	"image_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"search_text" text GENERATED ALWAYS AS (coalesce(title, '') || E'\n' || body_text) STORED NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp (3) with time zone,
	"deleted_at" timestamp (3) with time zone,
	"hidden_at" timestamp (3) with time zone,
	"purged_at" timestamp (3) with time zone,
	CONSTRAINT "posts_title_check" CHECK ("posts"."title" IS NULL OR btrim("posts"."title") <> ''),
	CONSTRAINT "posts_purged_check" CHECK ("posts"."purged_at" IS NULL OR ((("posts"."deleted_at" IS NOT NULL AND "posts"."purged_at" >= "posts"."deleted_at") OR ("posts"."hidden_at" IS NOT NULL AND "posts"."purged_at" >= "posts"."hidden_at")) AND "posts"."title" IS NULL AND "posts"."body_text" = '' AND "posts"."image_ids" = '{}'::uuid[] AND "posts"."body" = '{"type":"doc","content":[]}'::jsonb))
);
--> statement-breakpoint
CREATE TABLE "profiles" (
	"user_id" text PRIMARY KEY NOT NULL,
	"nickname" varchar(20),
	"public_id" varchar(10) DEFAULT gen_public_id() NOT NULL,
	"role" "role" DEFAULT 'user' NOT NULL,
	"time_zone" varchar(64),
	"nickname_confirmed_at" timestamp (3) with time zone,
	"nickname_changed_at" timestamp (3) with time zone,
	"interests_answered_at" timestamp (3) with time zone,
	"bio" varchar(160),
	"image_id" uuid,
	"image_kind" varchar(16) GENERATED ALWAYS AS (CASE WHEN image_id IS NOT NULL THEN 'profile_image' END) STORED,
	"closed_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "profiles_public_id_unique" UNIQUE("public_id"),
	CONSTRAINT "profiles_image_id_unique" UNIQUE("image_id"),
	CONSTRAINT "profiles_public_id_check" CHECK ("profiles"."public_id" ~ '^[2-9a-hj-np-z]{10}$'),
	CONSTRAINT "profiles_bio_check" CHECK ("profiles"."bio" IS NULL OR btrim("profiles"."bio") <> ''),
	CONSTRAINT "profiles_closed_check" CHECK (("profiles"."nickname" IS NULL) = ("profiles"."closed_at" IS NOT NULL) AND ("profiles"."closed_at" IS NULL OR ("profiles"."bio" IS NULL AND "profiles"."image_id" IS NULL AND "profiles"."role" = 'user')))
);
--> statement-breakpoint
CREATE TABLE "regrants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"request_id" text NOT NULL,
	"amount_coin" bigint NOT NULL,
	"available_before_coin" bigint NOT NULL,
	"ledger_entry_id" bigint NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "regrants_ledger_entry_id_unique" UNIQUE("ledger_entry_id"),
	CONSTRAINT "regrants_user_id_request_id_unique" UNIQUE("user_id","request_id"),
	CONSTRAINT "regrants_amount_coin_check" CHECK ("regrants"."amount_coin" > 0),
	CONSTRAINT "regrants_available_before_coin_check" CHECK ("regrants"."available_before_coin" >= 0),
	CONSTRAINT "regrants_request_id_check" CHECK ("regrants"."request_id" ~ '^[A-Za-z0-9_-]{8,128}$')
);
--> statement-breakpoint
CREATE TABLE "release_settings" (
	"key" varchar(64) PRIMARY KEY NOT NULL,
	"value" jsonb,
	"status" "release_setting_status" NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"updated_by" text NOT NULL,
	CONSTRAINT "release_settings_value_status_check" CHECK (("release_settings"."status" = 'undecided') = ("release_settings"."value" IS NULL) AND jsonb_typeof("release_settings"."value") IS DISTINCT FROM 'null')
);
--> statement-breakpoint
CREATE TABLE "retention_purges" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" varchar(32) NOT NULL,
	"count" integer NOT NULL,
	"period_days" integer NOT NULL,
	"ran_at" timestamp (3) with time zone NOT NULL,
	"outcome" varchar(16) DEFAULT 'done' NOT NULL,
	CONSTRAINT "retention_purges_kind_check" CHECK ("retention_purges"."kind" IN ('nickname_holds', 'post_revisions', 'comment_revisions', 'deleted_posts', 'deleted_comments', 'reports', 'hidden_posts', 'hidden_comments', 'removed_profile_items', 'moderation_actions', 'link_flags', 'market_disputes', 'consent_records', 'phone_verification_records', 'market_proposals', 'notifications', 'market_visits', 'expired_sessions')),
	CONSTRAINT "retention_purges_count_check" CHECK ("retention_purges"."count" >= 0),
	CONSTRAINT "retention_purges_period_days_check" CHECK ("retention_purges"."period_days" >= 1),
	CONSTRAINT "retention_purges_outcome_check" CHECK ("retention_purges"."outcome" IN ('done', 'failed') AND ("retention_purges"."outcome" <> 'failed' OR "retention_purges"."count" = 0))
);
--> statement-breakpoint
CREATE TABLE "signup_allowlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone_hash" varchar(64) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "signup_allowlist_phone_hash_unique" UNIQUE("phone_hash"),
	CONSTRAINT "signup_allowlist_phone_hash_check" CHECK ("signup_allowlist"."phone_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "start_grant_numbers" (
	"phone_hash" varchar(64) NOT NULL,
	"grant_id" uuid NOT NULL,
	"source" varchar(8) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp (3) with time zone,
	CONSTRAINT "start_grant_numbers_grant_id_phone_hash_pk" PRIMARY KEY("grant_id","phone_hash"),
	CONSTRAINT "start_grant_numbers_phone_hash_check" CHECK ("start_grant_numbers"."phone_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "start_grant_numbers_source_check" CHECK ("start_grant_numbers"."source" IN ('grant', 'operator'))
);
--> statement-breakpoint
CREATE TABLE "start_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"amount_coin" bigint,
	"ledger_entry_id" bigint,
	"granted_at" timestamp (3) with time zone,
	"cancelled_at" timestamp (3) with time zone,
	CONSTRAINT "start_grants_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "start_grants_ledger_entry_id_unique" UNIQUE("ledger_entry_id"),
	CONSTRAINT "start_grants_paid_check" CHECK (("start_grants"."granted_at" IS NULL) = ("start_grants"."amount_coin" IS NULL) AND ("start_grants"."granted_at" IS NULL) = ("start_grants"."ledger_entry_id" IS NULL)),
	CONSTRAINT "start_grants_amount_coin_check" CHECK ("start_grants"."amount_coin" > 0),
	CONSTRAINT "start_grants_settled_check" CHECK ("start_grants"."granted_at" IS NULL OR "start_grants"."cancelled_at" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "market_tags" (
	"market_id" uuid NOT NULL,
	"tag_id" integer NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "market_tags_market_id_tag_id_pk" PRIMARY KEY("market_id","tag_id"),
	CONSTRAINT "market_tags_market_id_position_unique" UNIQUE("market_id","position"),
	CONSTRAINT "market_tags_position_check" CHECK ("market_tags"."position" BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(20) NOT NULL,
	"name_key" varchar(20) GENERATED ALWAYS AS (lower(name)) STORED NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_name_key_unique" UNIQUE("name_key")
);
--> statement-breakpoint
CREATE TABLE "theme_markets" (
	"theme_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"representative_at" timestamp (3) with time zone,
	"representative_by" text,
	CONSTRAINT "theme_markets_theme_id_market_id_pk" PRIMARY KEY("theme_id","market_id"),
	CONSTRAINT "theme_markets_representative_check" CHECK (("theme_markets"."representative_at" IS NULL) = ("theme_markets"."representative_by" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "theme_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"theme_id" uuid NOT NULL,
	"title" varchar(100) NOT NULL,
	"body" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"edited_at" timestamp (3) with time zone,
	"hidden_at" timestamp (3) with time zone
);
--> statement-breakpoint
CREATE TABLE "themes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" varchar(80) NOT NULL,
	"name" varchar(100) NOT NULL,
	"intro" text NOT NULL,
	"start_date" date,
	"end_date" date,
	"published_at" timestamp (3) with time zone,
	"first_published_at" timestamp (3) with time zone,
	"featured_position" integer,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "themes_slug_unique" UNIQUE("slug"),
	CONSTRAINT "themes_period_check" CHECK ("themes"."end_date" >= "themes"."start_date"),
	CONSTRAINT "themes_period_halves_check" CHECK (("themes"."start_date" IS NULL) = ("themes"."end_date" IS NULL)),
	CONSTRAINT "themes_featured_position_check" CHECK ("themes"."featured_position" >= 1)
);
--> statement-breakpoint
CREATE TABLE "market_watch_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"market_id" uuid NOT NULL,
	"action" varchar(16) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_watch_events_action_check" CHECK ("market_watch_events"."action" IN ('watch', 'unwatch'))
);
--> statement-breakpoint
CREATE TABLE "market_watches" (
	"user_id" text NOT NULL,
	"market_id" uuid NOT NULL,
	"watched_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"price_alert" boolean DEFAULT false NOT NULL,
	CONSTRAINT "market_watches_user_id_market_id_pk" PRIMARY KEY("user_id","market_id")
);
--> statement-breakpoint
CREATE TABLE "write_limit_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"phone_hash" varchar(64) NOT NULL,
	"action" varchar(8) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "write_limit_events_phone_hash_check" CHECK ("write_limit_events"."phone_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "write_limit_events_action_check" CHECK ("write_limit_events"."action" IN ('post', 'comment', 'edit', 'upload'))
);
--> statement-breakpoint
CREATE TABLE "position_settlements" (
	"market_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"outcome" "outcome" NOT NULL,
	"judgement_version" integer NOT NULL,
	"rule_version" integer NOT NULL,
	"result" "market_result" NOT NULL,
	"qty" integer NOT NULL,
	"cost_basis_coin" bigint NOT NULL,
	"realized_pnl_before_coin" bigint NOT NULL,
	"payout_per_contract_coin" integer NOT NULL,
	"payout_coin" bigint NOT NULL,
	"settlement_pnl_coin" bigint NOT NULL,
	"ledger_entry_id" bigint,
	"settled_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "position_settlements_market_id_user_id_outcome_pk" PRIMARY KEY("market_id","user_id","outcome"),
	CONSTRAINT "position_settlements_ledger_entry_id_unique" UNIQUE("ledger_entry_id"),
	CONSTRAINT "position_settlements_qty_check" CHECK ("position_settlements"."qty" > 0),
	CONSTRAINT "position_settlements_cost_check" CHECK ("position_settlements"."cost_basis_coin" >= 0),
	CONSTRAINT "position_settlements_version_check" CHECK ("position_settlements"."judgement_version" > 0 AND "position_settlements"."rule_version" > 0),
	CONSTRAINT "position_settlements_payout_check" CHECK ("position_settlements"."payout_per_contract_coin" = CASE WHEN "position_settlements"."result" = 'VOID' THEN 50 WHEN "position_settlements"."result"::text = "position_settlements"."outcome"::text THEN 100 ELSE 0 END AND "position_settlements"."payout_coin" = "position_settlements"."qty"::bigint * "position_settlements"."payout_per_contract_coin"),
	CONSTRAINT "position_settlements_pnl_check" CHECK ("position_settlements"."settlement_pnl_coin" = "position_settlements"."payout_coin" - "position_settlements"."cost_basis_coin"),
	CONSTRAINT "position_settlements_ledger_check" CHECK (("position_settlements"."payout_coin" > 0) = ("position_settlements"."ledger_entry_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "reconciliation_holds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" varchar(20) NOT NULL,
	"target_key" text NOT NULL,
	"market_id" uuid,
	"user_id" text,
	"failure_result_id" bigint,
	"pause_id" uuid,
	"started_at" timestamp (3) with time zone NOT NULL,
	"recovered_at" timestamp (3) with time zone,
	CONSTRAINT "reconciliation_holds_target_check" CHECK (("reconciliation_holds"."scope" = 'market' AND "reconciliation_holds"."market_id" IS NOT NULL AND "reconciliation_holds"."user_id" IS NULL) OR ("reconciliation_holds"."scope" = 'account' AND "reconciliation_holds"."market_id" IS NULL AND "reconciliation_holds"."user_id" IS NOT NULL)),
	CONSTRAINT "reconciliation_holds_evidence_check" CHECK ("reconciliation_holds"."failure_result_id" IS NOT NULL OR "reconciliation_holds"."pause_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "reconciliation_recoveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hold_id" uuid NOT NULL,
	"result_id" bigint NOT NULL,
	"approval_id" uuid NOT NULL,
	"pause_id" uuid,
	"recovered_by" text NOT NULL,
	"recovered_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "reconciliation_recoveries_hold_unique" UNIQUE("hold_id"),
	CONSTRAINT "reconciliation_recoveries_approval_unique" UNIQUE("approval_id"),
	CONSTRAINT "reconciliation_recoveries_pause_unique" UNIQUE("pause_id")
);
--> statement-breakpoint
CREATE TABLE "reconciliation_results" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"scope" varchar(20) NOT NULL,
	"target_key" text NOT NULL,
	"market_id" uuid,
	"account_id" bigint,
	"user_id" text,
	"source" varchar(20) NOT NULL,
	"actor_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"passed" boolean NOT NULL,
	"checked_at" timestamp (3) with time zone NOT NULL,
	"ledger_cursor" bigint NOT NULL,
	"findings" jsonb NOT NULL,
	"facts" jsonb NOT NULL,
	CONSTRAINT "reconciliation_results_scope_check" CHECK ("reconciliation_results"."scope" IN ('market','account','supply')),
	CONSTRAINT "reconciliation_results_target_check" CHECK (("reconciliation_results"."scope"='market' AND "reconciliation_results"."market_id" IS NOT NULL AND "reconciliation_results"."account_id" IS NULL AND "reconciliation_results"."user_id" IS NULL AND "reconciliation_results"."target_key"='market:'||"reconciliation_results"."market_id"::text) OR ("reconciliation_results"."scope"='account' AND "reconciliation_results"."market_id" IS NULL AND (("reconciliation_results"."user_id" IS NOT NULL AND "reconciliation_results"."target_key"='user:'||"reconciliation_results"."user_id") OR ("reconciliation_results"."user_id" IS NULL AND "reconciliation_results"."account_id" IS NOT NULL AND "reconciliation_results"."target_key"='account:'||"reconciliation_results"."account_id"::text))) OR ("reconciliation_results"."scope"='supply' AND "reconciliation_results"."market_id" IS NULL AND "reconciliation_results"."account_id" IS NULL AND "reconciliation_results"."user_id" IS NULL AND "reconciliation_results"."target_key"='supply')),
	CONSTRAINT "reconciliation_results_source_check" CHECK ("reconciliation_results"."source" IN ('scheduled','manual','recovery')),
	CONSTRAINT "reconciliation_results_findings_check" CHECK (jsonb_typeof("reconciliation_results"."findings") = 'array' AND "reconciliation_results"."passed" = (jsonb_array_length("reconciliation_results"."findings") = 0))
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
CREATE TABLE "reconciliation_corrections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" bigint NOT NULL,
	"ledger_entry_id" bigint,
	"approval_id" uuid NOT NULL,
	"failure_result_id" bigint NOT NULL,
	"audit_failure_id" bigint NOT NULL,
	"hold_id" uuid,
	"account_id" bigint NOT NULL,
	"user_id" text,
	"mode" varchar(24) NOT NULL,
	"amount_coin" bigint NOT NULL,
	"balance_delta_coin" bigint NOT NULL,
	"balance_before_coin" bigint NOT NULL,
	"balance_after_coin" bigint NOT NULL,
	"ledger_before_coin" bigint NOT NULL,
	"ledger_after_coin" bigint NOT NULL,
	"locked_coin" bigint NOT NULL,
	"candidate" jsonb NOT NULL,
	"user_reason" text,
	"requested_by" text NOT NULL,
	"approved_by" text NOT NULL,
	"applied_txid" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "reconciliation_corrections_mode_check" CHECK ("reconciliation_corrections"."mode" IN ('restore_actual','replenish_ledger','fund_collateral','return_collateral')),
	CONSTRAINT "reconciliation_corrections_amount_check" CHECK ("reconciliation_corrections"."amount_coin">0 AND "reconciliation_corrections"."balance_before_coin">=0 AND "reconciliation_corrections"."balance_after_coin">=0 AND "reconciliation_corrections"."ledger_before_coin">=0 AND "reconciliation_corrections"."ledger_after_coin">=0 AND "reconciliation_corrections"."locked_coin">=0),
	CONSTRAINT "reconciliation_corrections_user_reason_check" CHECK (("reconciliation_corrections"."user_id" IS NULL AND "reconciliation_corrections"."user_reason" IS NULL) OR ("reconciliation_corrections"."user_id" IS NOT NULL AND "reconciliation_corrections"."user_reason" IS NOT NULL AND length(btrim("reconciliation_corrections"."user_reason")) BETWEEN 1 AND 500)),
	CONSTRAINT "reconciliation_corrections_delta_check" CHECK ("reconciliation_corrections"."balance_after_coin"-"reconciliation_corrections"."balance_before_coin"="reconciliation_corrections"."balance_delta_coin"),
	CONSTRAINT "reconciliation_corrections_entry_check" CHECK (("reconciliation_corrections"."mode"='restore_actual')=("reconciliation_corrections"."ledger_entry_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "market_conflict_declarations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"reason" text NOT NULL,
	"declared_at" timestamp (3) with time zone NOT NULL,
	"admin_action_id" uuid NOT NULL,
	CONSTRAINT "market_conflict_declarations_market_user_unique" UNIQUE("market_id","user_id"),
	CONSTRAINT "market_conflict_declarations_action_unique" UNIQUE("admin_action_id"),
	CONSTRAINT "market_conflict_declarations_reason_check" CHECK (char_length(btrim("market_conflict_declarations"."reason")) BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "liquidity_preset_versions" (
	"id" uuid NOT NULL,
	"version" integer NOT NULL,
	"name" text NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"budget_coin" bigint,
	"max_loss_coin" bigint,
	"b" double precision,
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
	CONSTRAINT "liquidity_preset_custom_check" CHECK ("liquidity_preset_versions"."created_by" IS NULL OR ("liquidity_preset_versions"."budget_coin" IS NOT NULL AND "liquidity_preset_versions"."max_loss_coin" IS NOT NULL AND "liquidity_preset_versions"."max_loss_coin" <= "liquidity_preset_versions"."budget_coin" AND "liquidity_preset_versions"."b" IS NOT NULL AND "liquidity_preset_versions"."quantity" IS NOT NULL AND "liquidity_preset_versions"."safety_ticks" IS NOT NULL AND "liquidity_preset_versions"."supply_increase_cap" IS NOT NULL AND "liquidity_preset_versions"."supply_decrease_cap" IS NOT NULL AND "liquidity_preset_versions"."trial_cap" IS NOT NULL)),
	CONSTRAINT "liquidity_preset_b_check" CHECK ("liquidity_preset_versions"."b" > 0 AND "liquidity_preset_versions"."b" < 'Infinity'::float8 AND 1.0 / "liquidity_preset_versions"."b" < 'Infinity'::float8 AND 100.0 * "liquidity_preset_versions"."b" < 'Infinity'::float8),
	CONSTRAINT "liquidity_preset_ladder_check" CHECK ("liquidity_preset_versions"."quantity" BETWEEN 1 AND 1000000 AND "liquidity_preset_versions"."safety_ticks" BETWEEN 0 AND 9007199254740991),
	CONSTRAINT "liquidity_preset_caps_check" CHECK (("liquidity_preset_versions"."supply_increase_cap" IS NULL) = ("liquidity_preset_versions"."supply_decrease_cap" IS NULL) AND "liquidity_preset_versions"."supply_increase_cap" BETWEEN 1 AND 1000000 AND "liquidity_preset_versions"."supply_decrease_cap" BETWEEN 1 AND 1000000 AND "liquidity_preset_versions"."trial_cap" BETWEEN 1 AND 1000000)
);
--> statement-breakpoint
CREATE TABLE "market_liquidity_versions" (
	"market_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"preset_id" uuid NOT NULL,
	"preset_version" integer NOT NULL,
	"budget_coin" bigint NOT NULL,
	"max_loss_coin" bigint NOT NULL,
	"b" double precision NOT NULL,
	"quantity" integer NOT NULL,
	"safety_ticks" bigint NOT NULL,
	"supply_increase_cap" integer NOT NULL,
	"supply_decrease_cap" integer NOT NULL,
	"trial_cap" integer NOT NULL,
	"reason" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_liquidity_versions_market_id_version_pk" PRIMARY KEY("market_id","version"),
	CONSTRAINT "market_liquidity_versions_version_check" CHECK ("market_liquidity_versions"."version" >= 1),
	CONSTRAINT "market_liquidity_versions_coin_check" CHECK ("market_liquidity_versions"."budget_coin" BETWEEN 1 AND 1000000000000000 AND "market_liquidity_versions"."max_loss_coin" BETWEEN 1 AND "market_liquidity_versions"."budget_coin"),
	CONSTRAINT "market_liquidity_versions_b_check" CHECK ("market_liquidity_versions"."b" > 0 AND "market_liquidity_versions"."b" < 'Infinity'::float8 AND 1.0 / "market_liquidity_versions"."b" < 'Infinity'::float8 AND 100.0 * "market_liquidity_versions"."b" < 'Infinity'::float8),
	CONSTRAINT "market_liquidity_versions_ladder_check" CHECK ("market_liquidity_versions"."quantity" BETWEEN 1 AND 1000000 AND "market_liquidity_versions"."safety_ticks" BETWEEN 0 AND 9007199254740991),
	CONSTRAINT "market_liquidity_versions_supply_caps_check" CHECK ("market_liquidity_versions"."supply_increase_cap" BETWEEN 1 AND 1000000 AND "market_liquidity_versions"."supply_decrease_cap" BETWEEN 1 AND 1000000),
	CONSTRAINT "market_liquidity_versions_trial_cap_check" CHECK ("market_liquidity_versions"."trial_cap" BETWEEN 1 AND 1000000),
	CONSTRAINT "market_liquidity_versions_reason_check" CHECK (length(btrim("market_liquidity_versions"."reason")) BETWEEN 1 AND 500)
);
--> statement-breakpoint
CREATE TABLE "market_maker_allocations" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"approval_id" uuid NOT NULL,
	"approved_event_id" bigint NOT NULL,
	"liquidity_version" integer NOT NULL,
	"amount_coin" bigint NOT NULL,
	"ledger_entry_id" bigint NOT NULL,
	"applied_txid" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_maker_allocations_amount_check" CHECK ("market_maker_allocations"."amount_coin" BETWEEN 1 AND 1000000000000000)
);
--> statement-breakpoint
CREATE TABLE "market_maker_open_attempts" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"last_attempt_at" timestamp (3) with time zone NOT NULL,
	"reason" text,
	"required_coin" bigint,
	"available_coin" bigint,
	"liquidity_version" integer,
	"succeeded_at" timestamp (3) with time zone,
	"hold_reasons" text[] NOT NULL,
	"recheck_version" integer NOT NULL,
	CONSTRAINT "market_maker_open_attempts_coin_check" CHECK (("market_maker_open_attempts"."required_coin" IS NULL OR "market_maker_open_attempts"."required_coin" > 0) AND ("market_maker_open_attempts"."available_coin" IS NULL OR "market_maker_open_attempts"."available_coin" >= 0))
);
--> statement-breakpoint
CREATE TABLE "market_maker_renewal_checks" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"applied_txid" text NOT NULL,
	"deadline" timestamp (3) with time zone NOT NULL,
	"pending" integer NOT NULL,
	CONSTRAINT "market_maker_renewal_checks_pending_check" CHECK ("market_maker_renewal_checks"."pending" >= 0)
);
--> statement-breakpoint
CREATE TABLE "market_maker_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"market_id" uuid NOT NULL,
	"generation" bigint NOT NULL,
	"control_generation" bigint DEFAULT 1 NOT NULL,
	"applied_txid" text DEFAULT pg_current_xact_id()::text NOT NULL,
	"liquidity_version" integer,
	"outcome" varchar(16) NOT NULL,
	"reason" text,
	"error" text,
	"detail" jsonb NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"finished_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_maker_runs_generation_check" CHECK ("market_maker_runs"."generation" >= 1),
	CONSTRAINT "market_maker_runs_outcome_check" CHECK ("market_maker_runs"."outcome" IN ('ready','waiting','error') AND ("market_maker_runs"."outcome"='error')=("market_maker_runs"."error" IS NOT NULL)),
	CONSTRAINT "market_maker_runs_version_check" CHECK ("market_maker_runs"."outcome" <> 'ready' OR "market_maker_runs"."liquidity_version" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "market_maker_runtime" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"desired_enabled" boolean NOT NULL,
	"control_generation" bigint DEFAULT 1 NOT NULL,
	"generation" bigint NOT NULL,
	"completed_generation" bigint NOT NULL,
	"normal_due_at" timestamp (3) with time zone,
	"state" varchar(16) NOT NULL,
	"reason" text,
	"last_config_version" integer NOT NULL,
	"last_attempt_at" timestamp (3) with time zone,
	"last_success_at" timestamp (3) with time zone,
	"last_failure_at" timestamp (3) with time zone,
	"last_error" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_maker_runtime_generation_check" CHECK ("market_maker_runtime"."control_generation" >= 1 AND "market_maker_runtime"."generation" >= 1 AND "market_maker_runtime"."completed_generation" BETWEEN 0 AND "market_maker_runtime"."generation"),
	CONSTRAINT "market_maker_runtime_state_check" CHECK ("market_maker_runtime"."state" IN ('ready','waiting','stopped','error')),
	CONSTRAINT "market_maker_runtime_failures_check" CHECK ("market_maker_runtime"."consecutive_failures" >= 0),
	CONSTRAINT "market_maker_runtime_due_check" CHECK ("market_maker_runtime"."normal_due_at" IS NULL OR isfinite("market_maker_runtime"."normal_due_at"))
);
--> statement-breakpoint
CREATE TABLE "treasury_issuances" (
	"approval_id" uuid PRIMARY KEY NOT NULL,
	"ledger_entry_id" bigint NOT NULL,
	"amount_coin" bigint NOT NULL,
	"issued_by" text NOT NULL,
	"request_id" text NOT NULL,
	"applied_txid" text NOT NULL,
	"created_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "treasury_issuances_amount_check" CHECK ("treasury_issuances"."amount_coin" BETWEEN 1 AND 1000000000000000),
	CONSTRAINT "treasury_issuances_request_id_check" CHECK ("treasury_issuances"."request_id" ~ '^[A-Za-z0-9_-]{8,128}$')
);
--> statement-breakpoint
CREATE TABLE "market_maker_reservations" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"reserved_worst_loss_coin" numeric(38, 0) NOT NULL,
	CONSTRAINT "market_maker_reservations_loss_check" CHECK ("market_maker_reservations"."reserved_worst_loss_coin" >= 0 AND "market_maker_reservations"."reserved_worst_loss_coin" <> 'NaN'::numeric)
);
--> statement-breakpoint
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
CREATE TABLE "market_maker_protection_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"market_id" uuid NOT NULL,
	"state" varchar(24) NOT NULL,
	"reason" varchar(24) NOT NULL,
	"signal" jsonb,
	"liquidity_version" integer NOT NULL,
	"control_generation" bigint NOT NULL,
	"trial_action_id" uuid,
	"trial_after_fill_id" bigint,
	"trial_start_imbalance" integer,
	"trial_fault_count" bigint,
	"trial_generation" bigint,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_maker_protection_transition_check" CHECK ((
        "market_maker_protection_events"."state"='protected' AND "market_maker_protection_events"."reason" IN ('directional_flow','cumulative_risk','trial_timeout')
        AND "market_maker_protection_events"."trial_action_id" IS NULL AND "market_maker_protection_events"."trial_after_fill_id" IS NULL
        AND "market_maker_protection_events"."trial_start_imbalance" IS NULL AND "market_maker_protection_events"."trial_fault_count" IS NULL
        AND "market_maker_protection_events"."trial_generation" IS NULL AND "market_maker_protection_events"."signal" IS NOT NULL
      ) OR (
        "market_maker_protection_events"."state"='trial' AND "market_maker_protection_events"."reason"='trial_approved' AND "market_maker_protection_events"."trial_action_id" IS NOT NULL
        AND "market_maker_protection_events"."trial_after_fill_id" IS NOT NULL AND "market_maker_protection_events"."trial_after_fill_id">=0
        AND "market_maker_protection_events"."trial_start_imbalance" IS NOT NULL
        AND "market_maker_protection_events"."trial_fault_count" IS NOT NULL AND "market_maker_protection_events"."trial_fault_count">=0
        AND "market_maker_protection_events"."trial_generation" IS NOT NULL AND "market_maker_protection_events"."trial_generation">=2 AND "market_maker_protection_events"."signal" IS NULL
      )),
	CONSTRAINT "market_maker_protection_events_generation_check" CHECK ("market_maker_protection_events"."control_generation" >= 1)
);
--> statement-breakpoint
CREATE TABLE "market_maker_loss_windows" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"above_since" timestamp (3) with time zone NOT NULL,
	"loss_setting_at" timestamp (3) with time zone NOT NULL,
	"hold_setting_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_maker_recalls" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"terminal_status" varchar(16) NOT NULL,
	"status_event_id" bigint,
	"judgement_version" integer,
	"funds_account_id" bigint,
	"amount_coin" bigint NOT NULL,
	"ledger_entry_id" bigint,
	"applied_txid" text NOT NULL,
	"completed_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_maker_recalls_terminal_check" CHECK ("market_maker_recalls"."terminal_status" IN ('settled','cancelled')),
	CONSTRAINT "market_maker_recalls_amount_check" CHECK ("market_maker_recalls"."amount_coin" BETWEEN 0 AND 1000000000000000),
	CONSTRAINT "market_maker_recalls_ledger_check" CHECK (("market_maker_recalls"."amount_coin">0)=("market_maker_recalls"."ledger_entry_id" IS NOT NULL) AND ("market_maker_recalls"."funds_account_id" IS NOT NULL OR "market_maker_recalls"."amount_coin"=0))
);
--> statement-breakpoint
CREATE TABLE "market_maker_recall_attempts" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"attempts" integer NOT NULL,
	"state" varchar(16) NOT NULL,
	"reason" text,
	"last_attempt_at" timestamp (3) with time zone NOT NULL,
	"last_failure_at" timestamp (3) with time zone,
	"last_failure_reason" text,
	CONSTRAINT "market_maker_recall_attempts_count_check" CHECK ("market_maker_recall_attempts"."attempts" > 0),
	CONSTRAINT "market_maker_recall_attempts_state_check" CHECK ("market_maker_recall_attempts"."state" IN ('waiting','failed','completed')),
	CONSTRAINT "market_maker_recall_attempts_reason_check" CHECK (("market_maker_recall_attempts"."state"='completed' AND "market_maker_recall_attempts"."reason" IS NULL) OR ("market_maker_recall_attempts"."state"='waiting' AND "market_maker_recall_attempts"."reason" IS NOT NULL AND "market_maker_recall_attempts"."reason" IN ('ledger_hold','treasury_capacity')) OR ("market_maker_recall_attempts"."state"='failed' AND "market_maker_recall_attempts"."reason" IS NOT NULL AND "market_maker_recall_attempts"."reason" IN ('books_inconsistent','recall_inconsistent','execution_failed'))),
	CONSTRAINT "market_maker_recall_attempts_failure_check" CHECK (("market_maker_recall_attempts"."last_failure_at" IS NULL AND "market_maker_recall_attempts"."last_failure_reason" IS NULL) OR ("market_maker_recall_attempts"."last_failure_at" IS NOT NULL AND "market_maker_recall_attempts"."last_failure_reason" IS NOT NULL AND "market_maker_recall_attempts"."last_failure_reason" IN ('books_inconsistent','recall_inconsistent','execution_failed')))
);
--> statement-breakpoint
CREATE TABLE "market_maker_controls" (
	"approval_id" uuid PRIMARY KEY NOT NULL,
	"market_id" uuid NOT NULL,
	"action" varchar(16) NOT NULL,
	"requested_by" text NOT NULL,
	"approved_by" text NOT NULL,
	"before_version" integer NOT NULL,
	"after_version" integer NOT NULL,
	"before_control_generation" bigint NOT NULL,
	"after_control_generation" bigint NOT NULL,
	"before_generation" bigint NOT NULL,
	"after_generation" bigint NOT NULL,
	"before_desired_enabled" boolean NOT NULL,
	"after_desired_enabled" boolean NOT NULL,
	"additional_coin" bigint,
	"ledger_entry_id" bigint,
	"applied_txid" text NOT NULL,
	"performed_at" timestamp (3) with time zone NOT NULL,
	CONSTRAINT "market_maker_controls_action_check" CHECK ("market_maker_controls"."action" IN ('stop','resume','settings','increase')),
	CONSTRAINT "market_maker_controls_admin_check" CHECK ("market_maker_controls"."requested_by" = "market_maker_controls"."approved_by"),
	CONSTRAINT "market_maker_controls_generations_check" CHECK ("market_maker_controls"."before_generation">=1 AND "market_maker_controls"."after_generation"="market_maker_controls"."before_generation"+1 AND "market_maker_controls"."before_control_generation">=1 AND "market_maker_controls"."after_control_generation"="market_maker_controls"."before_control_generation"+1),
	CONSTRAINT "market_maker_controls_version_check" CHECK ("market_maker_controls"."before_version">=1 AND "market_maker_controls"."after_version"="market_maker_controls"."before_version"+CASE WHEN "market_maker_controls"."action" IN ('settings','increase') THEN 1 ELSE 0 END),
	CONSTRAINT "market_maker_controls_coin_check" CHECK (CASE WHEN "market_maker_controls"."action"='increase' THEN "market_maker_controls"."additional_coin" IS NOT NULL AND "market_maker_controls"."additional_coin">0 AND "market_maker_controls"."additional_coin"<=1000000000000000 AND "market_maker_controls"."ledger_entry_id" IS NOT NULL ELSE "market_maker_controls"."additional_coin" IS NULL AND "market_maker_controls"."ledger_entry_id" IS NULL END)
);
--> statement-breakpoint
CREATE TABLE "market_maker_supply_intervals" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"market_id" uuid NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"ended_at" timestamp (3) with time zone NOT NULL,
	"applied_txid" text NOT NULL,
	"is_open" boolean NOT NULL,
	"close_at" timestamp (3) with time zone NOT NULL,
	"bot_yes_buy" boolean NOT NULL,
	"bot_no_buy" boolean NOT NULL,
	"yes_ask" boolean NOT NULL,
	"no_ask" boolean NOT NULL,
	CONSTRAINT "market_maker_supply_intervals_time_check" CHECK ("market_maker_supply_intervals"."started_at" <= "market_maker_supply_intervals"."ended_at")
);
--> statement-breakpoint
CREATE TABLE "market_maker_supply_pending" (
	"market_id" uuid PRIMARY KEY NOT NULL
);
--> statement-breakpoint
CREATE TABLE "market_maker_supply_states" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"first_observed_at" timestamp (3) with time zone NOT NULL,
	"first_observed_txid" text NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"last_observed_at" timestamp (3) with time zone NOT NULL,
	"last_observed_txid" text NOT NULL,
	"is_open" boolean NOT NULL,
	"close_at" timestamp (3) with time zone NOT NULL,
	"bot_yes_buy" boolean NOT NULL,
	"bot_no_buy" boolean NOT NULL,
	"yes_ask" boolean NOT NULL,
	"no_ask" boolean NOT NULL,
	CONSTRAINT "market_maker_supply_states_time_check" CHECK ("market_maker_supply_states"."first_observed_at" <= "market_maker_supply_states"."started_at" AND "market_maker_supply_states"."started_at" <= "market_maker_supply_states"."last_observed_at")
);
--> statement-breakpoint
CREATE TABLE "fill_classifications" (
	"revision" bigint PRIMARY KEY NOT NULL,
	"approval_id" uuid NOT NULL,
	"fill_id" bigint NOT NULL,
	"market_id" uuid NOT NULL,
	"action" varchar(8) NOT NULL,
	"base_revision" bigint NOT NULL,
	"before_stats_revision" bigint NOT NULL,
	"after_stats_revision" bigint NOT NULL,
	"performed_by" text NOT NULL,
	"performed_at" timestamp (3) with time zone NOT NULL,
	"applied_txid" text NOT NULL,
	CONSTRAINT "fill_classifications_action_check" CHECK ("fill_classifications"."action" IN ('mark','clear')),
	CONSTRAINT "fill_classifications_revision_check" CHECK ("fill_classifications"."revision">0 AND "fill_classifications"."base_revision">=0 AND "fill_classifications"."base_revision"<"fill_classifications"."revision"),
	CONSTRAINT "fill_classifications_stats_check" CHECK ("fill_classifications"."before_stats_revision">=0 AND "fill_classifications"."after_stats_revision"="fill_classifications"."before_stats_revision"+1)
);
--> statement-breakpoint
CREATE TABLE "fill_realizations" (
	"fill_id" bigint PRIMARY KEY NOT NULL,
	"proceeds_coin" bigint NOT NULL,
	"cost_released_coin" bigint NOT NULL,
	"realized_pnl_coin" bigint NOT NULL,
	CONSTRAINT "fill_realizations_proceeds_coin_check" CHECK ("fill_realizations"."proceeds_coin" >= 0),
	CONSTRAINT "fill_realizations_cost_released_coin_check" CHECK ("fill_realizations"."cost_released_coin" >= 0),
	CONSTRAINT "fill_realizations_realized_pnl_coin_check" CHECK ("fill_realizations"."realized_pnl_coin" = "fill_realizations"."proceeds_coin" - "fill_realizations"."cost_released_coin")
);
--> statement-breakpoint
CREATE TABLE "admin_alert_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"alert_id" uuid NOT NULL,
	"recipient_id" text NOT NULL,
	"channel" varchar(8) NOT NULL,
	"status" varchar(16) DEFAULT 'pending' NOT NULL,
	"reason" varchar(32),
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_alert_deliveries_alert_id_recipient_id_unique" UNIQUE("alert_id","recipient_id"),
	CONSTRAINT "admin_alert_deliveries_channel_check" CHECK ("admin_alert_deliveries"."channel" IN ('sms', 'email')),
	CONSTRAINT "admin_alert_deliveries_status_check" CHECK ("admin_alert_deliveries"."status" IN ('pending', 'sending', 'sent', 'not_sent', 'failed', 'unconfirmed')),
	CONSTRAINT "admin_alert_deliveries_reason_check" CHECK (("admin_alert_deliveries"."status" = 'not_sent') = ("admin_alert_deliveries"."reason" IS NOT NULL) AND ("admin_alert_deliveries"."reason" IS NULL OR "admin_alert_deliveries"."reason" IN ('channel_off', 'not_admin', 'no_consent', 'no_contact', 'sms_daily_limit', 'review_closed'))),
	CONSTRAINT "admin_alert_deliveries_attempts_check" CHECK ("admin_alert_deliveries"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "admin_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" varchar(48) NOT NULL,
	"event_key" varchar(128) NOT NULL,
	"urgency" varchar(16) NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "admin_alerts_type_event_key_unique" UNIQUE("type","event_key"),
	CONSTRAINT "admin_alerts_type_check" CHECK ("admin_alerts"."type" ~ '^[a-z][a-z0-9_]{1,47}$'),
	CONSTRAINT "admin_alerts_event_key_check" CHECK ("admin_alerts"."event_key" ~ '^[A-Za-z0-9:_-]{1,128}$'),
	CONSTRAINT "admin_alerts_urgency_check" CHECK ("admin_alerts"."urgency" IN ('urgent', 'regular')),
	CONSTRAINT "admin_alerts_params_check" CHECK (jsonb_typeof("admin_alerts"."params") = 'object')
);
--> statement-breakpoint
CREATE TABLE "allowed_sources" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" varchar(60) NOT NULL,
	"kind" varchar(16) NOT NULL,
	"domain" varchar(253) NOT NULL,
	"feed_url" varchar(500),
	"category_id" integer,
	"night_collection" boolean DEFAULT false NOT NULL,
	"expected_interval_minutes" integer NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"suggested" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "allowed_sources_kind_check" CHECK ("allowed_sources"."kind" IN ('official', 'press', 'wire')),
	CONSTRAINT "allowed_sources_name_check" CHECK (btrim("allowed_sources"."name") <> ''),
	CONSTRAINT "allowed_sources_domain_check" CHECK ("allowed_sources"."domain" ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+([a-z]{2,63}|xn--[a-z0-9-]{1,59})$' AND left("allowed_sources"."domain", 4) <> 'www.'),
	CONSTRAINT "allowed_sources_feed_url_check" CHECK ("allowed_sources"."feed_url" ~* '^https?://'),
	CONSTRAINT "allowed_sources_interval_check" CHECK ("allowed_sources"."expected_interval_minutes" BETWEEN 15 AND 527040)
);
--> statement-breakpoint
CREATE TABLE "interest_keywords" (
	"id" serial PRIMARY KEY NOT NULL,
	"keyword" varchar(40) NOT NULL,
	"category_id" integer,
	"enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_by" text,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "interest_keywords_keyword_check" CHECK (btrim("interest_keywords"."keyword") <> '')
);
--> statement-breakpoint
CREATE TABLE "claude_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" varchar(24) NOT NULL,
	"trigger" varchar(16) NOT NULL,
	"model" varchar(48),
	"prompt_version" varchar(64) NOT NULL,
	"item_id" uuid,
	"fake" boolean NOT NULL,
	"status" varchar(24) NOT NULL,
	"failure" varchar(16),
	"reserved_usd_e_7" bigint NOT NULL,
	"cost_usd_e_7" bigint,
	"input_tokens" integer,
	"output_tokens" integer,
	"result" jsonb,
	"article_approval_id" uuid,
	"matched_issue_id" uuid,
	"matched_market_id" uuid,
	"article_stage" varchar(16),
	"article_result_known" boolean,
	"same_question_market_id" uuid,
	"semantic_warnings" varchar(32)[],
	"started_at" timestamp (3) with time zone NOT NULL,
	"finished_at" timestamp (3) with time zone,
	CONSTRAINT "claude_runs_semantic_review_check" CHECK (CASE WHEN "claude_runs"."prompt_version" = 'semantic-v1' AND "claude_runs"."status" = 'succeeded'
        THEN "claude_runs"."kind" = 'validation' AND "claude_runs"."trigger" = 'manual'
          AND "claude_runs"."result" = '{"categoryIds":[]}'::jsonb
          AND "claude_runs"."semantic_warnings" IS NOT NULL AND cardinality("claude_runs"."semantic_warnings") <= 3
          AND "claude_runs"."semantic_warnings" <@ ARRAY['claudeTitleMismatch','claudeAllegationAsFact','claudeResultKnown']::varchar[]
        ELSE "claude_runs"."semantic_warnings" IS NULL END),
	CONSTRAINT "claude_runs_article_receipt_check" CHECK (CASE WHEN "claude_runs"."prompt_version" = 'article-v2' AND "claude_runs"."status" = 'succeeded'
        THEN "claude_runs"."kind" = 'classification' AND "claude_runs"."article_approval_id" IS NOT NULL
        ELSE "claude_runs"."article_approval_id" IS NULL AND "claude_runs"."matched_issue_id" IS NULL AND "claude_runs"."matched_market_id" IS NULL END),
	CONSTRAINT "claude_runs_article_stage_check" CHECK (CASE WHEN "claude_runs"."prompt_version" = 'article-v2' AND "claude_runs"."status" = 'succeeded'
        THEN "claude_runs"."article_stage" IS NOT NULL AND "claude_runs"."article_stage" IN ('reported','considering','announced','effective','unclear')
          AND "claude_runs"."article_result_known" IS NOT NULL
        ELSE "claude_runs"."article_stage" IS NULL AND "claude_runs"."article_result_known" IS NULL AND "claude_runs"."same_question_market_id" IS NULL END),
	CONSTRAINT "claude_runs_item_check" CHECK (("claude_runs"."kind" = 'classification') = ("claude_runs"."item_id" IS NOT NULL)),
	CONSTRAINT "claude_runs_failure_check" CHECK (("claude_runs"."status" = 'provider_error') = ("claude_runs"."failure" IS NOT NULL)
      AND ("claude_runs"."failure" IS NULL OR "claude_runs"."failure" IN ('auth', 'billing', 'request', 'rate_limited', 'server', 'timeout', 'network', 'stopped'))),
	CONSTRAINT "claude_runs_task_check" CHECK ("claude_runs"."kind" IN ('classification', 'draft', 'validation', 'weekly')
      AND "claude_runs"."trigger" IN ('manual', 'scheduled') AND length("claude_runs"."prompt_version") > 0
      AND ("claude_runs"."model" IS NULL OR "claude_runs"."model" = 'claude-opus-5-5'
        OR ("claude_runs"."kind" = 'classification' AND "claude_runs"."model" = 'claude-haiku-5-5'))),
	CONSTRAINT "claude_runs_state_check" CHECK (("claude_runs"."status" = 'running') = ("claude_runs"."finished_at" IS NULL)
      AND CASE WHEN "claude_runs"."status" IN ('disabled', 'no_categories', 'invalid_input', 'budget_blocked')
        THEN "claude_runs"."reserved_usd_e_7" = 0 AND "claude_runs"."cost_usd_e_7" IS NOT DISTINCT FROM 0::bigint
        ELSE "claude_runs"."model" IS NOT NULL AND "claude_runs"."reserved_usd_e_7" > 0 AND (
          ("claude_runs"."status" = 'running' AND "claude_runs"."cost_usd_e_7" IS NULL) OR
          ("claude_runs"."status" = 'provider_error' AND coalesce("claude_runs"."cost_usd_e_7", 0) = 0) OR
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
CREATE TABLE "claude_outages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fake" boolean NOT NULL,
	"cause" varchar(16) NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"failed_at" timestamp (3) with time zone NOT NULL,
	"wait_minutes" integer NOT NULL,
	"retry_at" timestamp (3) with time zone NOT NULL,
	"ended_at" timestamp (3) with time zone,
	CONSTRAINT "claude_outages_state_check" CHECK ("claude_outages"."cause" IN ('auth', 'billing', 'request', 'rate_limited', 'server', 'timeout', 'network')
      AND "claude_outages"."wait_minutes" IN (30, 60, 120, 240)
      AND "claude_outages"."failed_at" >= "claude_outages"."started_at" AND "claude_outages"."retry_at" > "claude_outages"."started_at"
      AND ("claude_outages"."ended_at" IS NULL OR "claude_outages"."ended_at" >= "claude_outages"."started_at"))
);
--> statement-breakpoint
CREATE TABLE "collected_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" integer,
	"source_kind" varchar(12) NOT NULL,
	"source_name" varchar(60) NOT NULL,
	"url" varchar(2048) NOT NULL,
	"canonical_url" varchar(2048) NOT NULL,
	"title" varchar(300) NOT NULL,
	"title_fingerprint" varchar(64) NOT NULL,
	"source_category_id" integer,
	"excerpt" varchar(160) NOT NULL,
	"fingerprint" varchar(64) NOT NULL,
	"wire" text,
	"published_at" timestamp (3) with time zone NOT NULL,
	"collected_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collected_items_canonical_url_key" UNIQUE("canonical_url"),
	CONSTRAINT "collected_items_source_check" CHECK (("collected_items"."source_kind" = 'admin' AND "collected_items"."source_id" IS NULL AND "collected_items"."source_name" = '관리자 입력')
    OR ("collected_items"."source_kind" IN ('official','wire') AND "collected_items"."source_id" IS NOT NULL AND length("collected_items"."source_name") > 0)),
	CONSTRAINT "collected_items_evidence_check" CHECK ("collected_items"."fingerprint" ~ '^[0-9a-f]{64}$' AND "collected_items"."title_fingerprint" ~ '^[0-9a-f]{64}$'
    AND length("collected_items"."title") > 0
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
	"skipped_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_runs_origin_check" CHECK (("collection_runs"."origin" = 'admin' AND "collection_runs"."source_id" IS NULL)
    OR ("collection_runs"."origin" = 'source' AND ("collection_runs"."source_id" IS NOT NULL OR "collection_runs"."status" = 'disabled'))),
	CONSTRAINT "collection_runs_status_check" CHECK ("collection_runs"."status" IN ('succeeded','failed','disabled')
    AND CASE "collection_runs"."status"
      WHEN 'failed' THEN "collection_runs"."failure" IS NOT NULL AND "collection_runs"."failure" <> 'missing_key'
      WHEN 'disabled' THEN "collection_runs"."failure" IS NULL OR "collection_runs"."failure" = 'missing_key'
      ELSE "collection_runs"."failure" IS NULL END
    AND ("collection_runs"."failure" IS NULL OR "collection_runs"."failure" IN ('unsafe_url', 'unavailable', 'timeout', 'too_large', 'invalid_content', 'missing_key', 'persistence_error'))
    AND "collection_runs"."item_count" >= 0 AND "collection_runs"."skipped_count" >= 0
    AND ("collection_runs"."status" = 'succeeded' OR ("collection_runs"."item_count" = 0 AND "collection_runs"."skipped_count" = 0)))
);
--> statement-breakpoint
CREATE TABLE "calendar_event_admins" (
	"event_id" uuid NOT NULL,
	"admin_id" text NOT NULL,
	CONSTRAINT "calendar_event_admins_event_id_admin_id_pk" PRIMARY KEY("event_id","admin_id")
);
--> statement-breakpoint
CREATE TABLE "calendar_event_sources" (
	"event_id" uuid NOT NULL,
	"source_id" integer NOT NULL,
	CONSTRAINT "calendar_event_sources_event_id_source_id_pk" PRIMARY KEY("event_id","source_id")
);
--> statement-breakpoint
CREATE TABLE "calendar_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" varchar(120) NOT NULL,
	"category_id" integer NOT NULL,
	"respond_from" timestamp (3) with time zone NOT NULL,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"ends_at" timestamp (3) with time zone NOT NULL,
	"memo" varchar(1000) DEFAULT '' NOT NULL,
	"keywords" text[] DEFAULT ARRAY[]::text[] NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp (3) with time zone,
	CONSTRAINT "calendar_events_window_check" CHECK ("calendar_events"."respond_from" <= "calendar_events"."starts_at" AND "calendar_events"."ends_at" > "calendar_events"."starts_at"),
	CONSTRAINT "calendar_events_title_check" CHECK (length(btrim("calendar_events"."title")) > 0),
	CONSTRAINT "calendar_events_keywords_check" CHECK (cardinality("calendar_events"."keywords") <= 30
    AND array_position("calendar_events"."keywords",NULL) IS NULL)
);
--> statement-breakpoint
CREATE TABLE "issue_evidence" (
	"item_id" uuid PRIMARY KEY NOT NULL,
	"issue_id" uuid NOT NULL,
	"category_id" integer,
	"market_id" uuid,
	"calendar_event_id" uuid,
	"calendar_match_key" varchar(64),
	"wire" text,
	"classification" varchar(32) NOT NULL,
	"run_id" uuid,
	"approval_id" uuid,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_evidence_run_key" UNIQUE("run_id"),
	CONSTRAINT "issue_evidence_classification_check" CHECK ("issue_evidence"."classification" IN ('classified', 'skipped_no_body', 'skipped_unapproved', 'skipped_incomplete', 'skipped_disabled', 'skipped_no_categories', 'skipped_budget', 'skipped_invalid', 'failed', 'pending')
    AND ("issue_evidence"."classification" <> 'classified' OR ("issue_evidence"."run_id" IS NOT NULL AND "issue_evidence"."approval_id" IS NOT NULL)))
);
--> statement-breakpoint
CREATE TABLE "issue_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_item_id" uuid NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_groups_lead_key" UNIQUE("lead_item_id")
);
--> statement-breakpoint
CREATE TABLE "issue_promotions" (
	"issue_id" uuid PRIMARY KEY NOT NULL,
	"admin_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_promotions_reason_check" CHECK (length(btrim("issue_promotions"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "source_article_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" integer NOT NULL,
	"feed_url" varchar(500) NOT NULL,
	"source_updated_at" timestamp (3) with time zone NOT NULL,
	"approved_by" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_article_approvals_source_key" UNIQUE("source_id"),
	CONSTRAINT "source_article_approvals_review_check" CHECK ("source_article_approvals"."feed_url" ~* '^https://' AND length(btrim("source_article_approvals"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "issue_question_candidates" (
	"issue_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"basis" varchar(16) NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_question_candidates_issue_id_market_id_pk" PRIMARY KEY("issue_id","market_id"),
	CONSTRAINT "issue_question_candidate_basis_check" CHECK ("issue_question_candidates"."basis" IN ('classification','title','condition'))
);
--> statement-breakpoint
CREATE TABLE "issue_stage_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sequence" bigserial NOT NULL,
	"issue_id" uuid NOT NULL,
	"reports" integer NOT NULL,
	"stage" varchar(16) NOT NULL,
	"result_known" boolean NOT NULL,
	"admin_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_stage_decision_check" CHECK ("issue_stage_decisions"."reports" > 0 AND length(btrim("issue_stage_decisions"."reason")) > 0
    AND "issue_stage_decisions"."stage" IN ('reported','considering','announced','effective'))
);
--> statement-breakpoint
CREATE TABLE "issue_draft_match_blocks" (
	"run_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	CONSTRAINT "issue_draft_match_blocks_run_id_market_id_pk" PRIMARY KEY("run_id","market_id")
);
--> statement-breakpoint
CREATE TABLE "issue_question_dismissals" (
	"issue_id" uuid NOT NULL,
	"market_id" uuid NOT NULL,
	"admin_id" text NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "issue_question_dismissals_issue_id_market_id_pk" PRIMARY KEY("issue_id","market_id"),
	CONSTRAINT "issue_question_dismissal_reason_check" CHECK (length(btrim("issue_question_dismissals"."reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "urgent_issue_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_id" text NOT NULL,
	"kind" varchar(8) NOT NULL,
	"input" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp (3) with time zone,
	"finished_at" timestamp (3) with time zone,
	"deferred_item_id" uuid,
	"reason" varchar(32),
	CONSTRAINT "urgent_issue_request_check" CHECK ("urgent_issue_requests"."kind" IN ('link','keyword')
    AND ("urgent_issue_requests"."input" IS NOT NULL) = ("urgent_issue_requests"."claimed_at" IS NULL AND "urgent_issue_requests"."finished_at" IS NULL)
    AND ("urgent_issue_requests"."input" IS NULL OR length(btrim("urgent_issue_requests"."input")) BETWEEN 1 AND 500)
    AND ("urgent_issue_requests"."reason" IS NULL OR "urgent_issue_requests"."finished_at" IS NOT NULL)
    AND ("urgent_issue_requests"."deferred_item_id" IS NULL OR ("urgent_issue_requests"."kind" = 'link' AND "urgent_issue_requests"."reason" IS NOT DISTINCT FROM 'archive_pending'))
    AND ("urgent_issue_requests"."finished_at" IS NULL OR "urgent_issue_requests"."claimed_at" IS NOT NULL OR "urgent_issue_requests"."reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "urgent_issue_results" (
	"request_id" uuid NOT NULL,
	"issue_id" uuid NOT NULL,
	"generated_market_id" uuid,
	"reason" varchar(32),
	CONSTRAINT "urgent_issue_results_request_id_issue_id_pk" PRIMARY KEY("request_id","issue_id"),
	CONSTRAINT "urgent_issue_outcome_check" CHECK (("urgent_issue_results"."generated_market_id" IS NULL) <> ("urgent_issue_results"."reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "draft_reviews" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"run_id" uuid,
	"entered_at" timestamp (3) with time zone NOT NULL,
	"urgent_at" timestamp (3) with time zone,
	"reviewer_id" text,
	"started_at" timestamp (3) with time zone,
	"revision" integer DEFAULT 0 NOT NULL,
	"next_alert_at" timestamp (3) with time zone,
	"initial_alert_id" uuid,
	"reminder_alert_id" uuid,
	CONSTRAINT "draft_reviews_run_key" UNIQUE("run_id"),
	CONSTRAINT "draft_review_state_check" CHECK ("draft_reviews"."revision" >= 0
  AND ("draft_reviews"."started_at" IS NOT NULL OR "draft_reviews"."reviewer_id" IS NULL)
  AND ("draft_reviews"."urgent_at" IS NULL OR "draft_reviews"."run_id" IS NOT NULL)
  AND ("draft_reviews"."urgent_at" IS NOT NULL OR ("draft_reviews"."next_alert_at" IS NULL AND "draft_reviews"."initial_alert_id" IS NULL))
  AND ("draft_reviews"."reminder_alert_id" IS NULL OR ("draft_reviews"."initial_alert_id" IS NOT NULL AND "draft_reviews"."next_alert_at" IS NULL)))
);
--> statement-breakpoint
CREATE TABLE "series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" varchar(100) NOT NULL,
	"category_id" integer NOT NULL,
	"theme_id" uuid NOT NULL,
	"source_id" integer NOT NULL,
	"state" varchar(10) DEFAULT 'draft' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"rule_version" integer DEFAULT 1 NOT NULL,
	"created_by" text NOT NULL,
	"updated_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_state_check" CHECK ("series"."state" in ('draft','active','paused','ended') AND "series"."revision">0 AND "series"."rule_version">0 AND length(btrim("series"."name"))>0)
);
--> statement-breakpoint
CREATE TABLE "series_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series_id" uuid NOT NULL,
	"rule_version" integer NOT NULL,
	"calendar_event_id" uuid NOT NULL,
	"calendar_updated_at" timestamp (3) with time zone NOT NULL,
	"calendar_change" jsonb,
	"reviewed_calendar_at" timestamp (3) with time zone,
	"target_start" date NOT NULL,
	"target_end" date NOT NULL,
	"scheduled_open_at" timestamp (3) with time zone NOT NULL,
	"close_at" timestamp (3) with time zone NOT NULL,
	"event_deadline" timestamp (3) with time zone NOT NULL,
	"scheduled_announcement_at" timestamp (3) with time zone,
	"scheduled_judgement_at" timestamp (3) with time zone NOT NULL,
	"market_id" uuid,
	"pending_rule_version" integer,
	"pending_content_version" integer,
	"draft_failure" varchar(24),
	"draft_failed_at" timestamp (3) with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_occurrence_period_unique" UNIQUE("series_id","target_start","target_end"),
	CONSTRAINT "series_occurrence_market_unique" UNIQUE("market_id"),
	CONSTRAINT "series_occurrence_dates_check" CHECK ("series_occurrences"."target_start"<="series_occurrences"."target_end" AND "series_occurrences"."scheduled_open_at"<"series_occurrences"."close_at" AND "series_occurrences"."close_at"<="series_occurrences"."scheduled_judgement_at"),
	CONSTRAINT "series_occurrence_failure_check" CHECK (("series_occurrences"."draft_failure" IS NULL)=("series_occurrences"."draft_failed_at" IS NULL)
    AND ("series_occurrences"."draft_failure" IS NULL OR ("series_occurrences"."market_id" IS NULL
      AND "series_occurrences"."draft_failure" IN ('calendar_changed', 'source_changed', 'category_not_allowed', 'sports', 'rule_invalid', 'close_passed', 'lead_close', 'no_automation_account', 'error')))),
	CONSTRAINT "series_occurrence_pending_check" CHECK (("series_occurrences"."pending_rule_version" IS NULL)=("series_occurrences"."pending_content_version" IS NULL)
    AND ("series_occurrences"."pending_rule_version" IS NULL OR ("series_occurrences"."market_id" IS NOT NULL AND "series_occurrences"."pending_rule_version">"series_occurrences"."rule_version" AND "series_occurrences"."pending_content_version">0)))
);
--> statement-breakpoint
CREATE TABLE "series_rule_versions" (
	"series_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"rule" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_rule_versions_series_id_version_pk" PRIMARY KEY("series_id","version"),
	CONSTRAINT "series_rule_check" CHECK ("series_rule_versions"."version">0 AND jsonb_typeof("series_rule_versions"."rule")='object')
);
--> statement-breakpoint
CREATE TABLE "series_schedule_results" (
	"run_id" uuid NOT NULL,
	"occurrence_id" uuid NOT NULL,
	"calendar_updated_at" timestamp (3) with time zone NOT NULL,
	"market_id" uuid,
	"checks" jsonb,
	"calendar_change" jsonb,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_schedule_results_run_id_occurrence_id_pk" PRIMARY KEY("run_id","occurrence_id"),
	CONSTRAINT "series_schedule_market_unique" UNIQUE("market_id"),
	CONSTRAINT "series_schedule_result_check" CHECK (("series_schedule_results"."market_id" IS NULL)=("series_schedule_results"."checks" IS NULL) AND
          ("series_schedule_results"."market_id" IS NULL)=("series_schedule_results"."calendar_change" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "series_schedule_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scheduled_at" timestamp (3) with time zone NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp (3) with time zone,
	"skipped" integer DEFAULT 0 NOT NULL,
	"failed" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "series_schedule_counts_check" CHECK ("series_schedule_runs"."skipped">=0 AND "series_schedule_runs"."failed">=0)
);
--> statement-breakpoint
CREATE TABLE "issue_draft_runs" (
	"run_id" uuid PRIMARY KEY NOT NULL,
	"issue_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"observed_at" timestamp (3) with time zone NOT NULL,
	"retry_of" uuid,
	"market_id" uuid,
	"generated_at" timestamp (3) with time zone,
	"pending_tags" text[],
	"theme_suggestion" text,
	"draft_checks" jsonb,
	"lifecycle_revision" integer DEFAULT 0 NOT NULL,
	"requested_at" timestamp (3) with time zone,
	"retry_requested_at" timestamp (3) with time zone,
	"lifecycle" varchar(16),
	CONSTRAINT "issue_draft_market_key" UNIQUE("market_id"),
	CONSTRAINT "issue_draft_content_check" CHECK (
     ("issue_draft_runs"."market_id" IS NOT NULL) = ("issue_draft_runs"."generated_at" IS NOT NULL)
     AND ("issue_draft_runs"."market_id" IS NOT NULL) = ("issue_draft_runs"."lifecycle" IS NOT NULL)
     AND ("issue_draft_runs"."market_id" IS NOT NULL) = ("issue_draft_runs"."draft_checks" IS NOT NULL)
     AND ("issue_draft_runs"."lifecycle" IS NULL OR "issue_draft_runs"."lifecycle" IN ('active','rejected','discarded','requested','replaced'))
     AND "issue_draft_runs"."lifecycle_revision" >= 0
     AND ("issue_draft_runs"."lifecycle" IS NOT DISTINCT FROM 'requested') = ("issue_draft_runs"."requested_at" IS NOT NULL)
     AND ("issue_draft_runs"."retry_requested_at" IS NULL OR "issue_draft_runs"."market_id" IS NULL)
     AND ("issue_draft_runs"."pending_tags" IS NULL OR ("issue_draft_runs"."market_id" IS NOT NULL AND cardinality("issue_draft_runs"."pending_tags") <= 5))
     AND ("issue_draft_runs"."theme_suggestion" IS NULL OR "issue_draft_runs"."market_id" IS NOT NULL)
     AND ("issue_draft_runs"."draft_checks" IS NULL OR jsonb_typeof("issue_draft_runs"."draft_checks")='array'))
);
--> statement-breakpoint
CREATE TABLE "series_ideas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"suggestion" jsonb NOT NULL,
	"dismissed_at" timestamp (3) with time zone,
	"series_id" uuid,
	"decided_by" text,
	CONSTRAINT "series_ideas_seriesId_unique" UNIQUE("series_id"),
	CONSTRAINT "series_idea_decision_check" CHECK (num_nonnulls("series_ideas"."dismissed_at","series_ideas"."series_id")=CASE WHEN "series_ideas"."decided_by" IS NULL THEN 0 ELSE 1 END)
);
--> statement-breakpoint
CREATE TABLE "series_plan_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" varchar(5) NOT NULL,
	"target_id" uuid NOT NULL,
	"title" text NOT NULL,
	"updated_at" timestamp (3) with time zone NOT NULL,
	"starts_at" timestamp (3) with time zone,
	"ends_at" timestamp (3) with time zone,
	"approved_by" text NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp (3) with time zone,
	CONSTRAINT "series_plan_approval_kind_check" CHECK (length(btrim("series_plan_approvals"."title"))>0 AND (
    ("series_plan_approvals"."kind"='theme' AND "series_plan_approvals"."starts_at" IS NULL AND "series_plan_approvals"."ends_at" IS NULL)
    OR ("series_plan_approvals"."kind"='event' AND "series_plan_approvals"."starts_at" IS NOT NULL AND "series_plan_approvals"."ends_at" IS NOT NULL AND "series_plan_approvals"."ends_at">"series_plan_approvals"."starts_at")
  ))
);
--> statement-breakpoint
CREATE TABLE "series_plan_inputs" (
	"plan_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	CONSTRAINT "series_plan_inputs_plan_id_approval_id_pk" PRIMARY KEY("plan_id","approval_id")
);
--> statement-breakpoint
CREATE TABLE "series_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scheduled_at" timestamp (3) with time zone,
	"until" timestamp (3) with time zone NOT NULL,
	"schedule" jsonb,
	"requested_by" text,
	"request_id" uuid,
	"theme_id" uuid,
	"theme_approval_id" uuid,
	"theme_name" varchar(100),
	"category_id" integer,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "series_plans_scheduledAt_unique" UNIQUE("scheduled_at"),
	CONSTRAINT "series_plan_request_unique" UNIQUE("requested_by","request_id"),
	CONSTRAINT "series_plan_kind_check" CHECK ((
    "series_plans"."scheduled_at" IS NOT NULL AND "series_plans"."theme_approval_id" IS NULL AND "series_plans"."until"="series_plans"."scheduled_at" + interval '336 hours'
    AND "series_plans"."schedule" IS NOT NULL AND "series_plans"."requested_by" IS NULL AND "series_plans"."request_id" IS NULL
    AND "series_plans"."theme_id" IS NULL AND "series_plans"."theme_name" IS NULL AND "series_plans"."category_id" IS NULL
  ) OR (
    "series_plans"."scheduled_at" IS NULL AND "series_plans"."theme_approval_id" IS NOT NULL AND "series_plans"."schedule" IS NULL AND "series_plans"."requested_by" IS NOT NULL
    AND "series_plans"."request_id" IS NOT NULL AND "series_plans"."theme_id" IS NOT NULL AND "series_plans"."theme_name" IS NOT NULL
    AND "series_plans"."category_id" IS NOT NULL AND "series_plans"."until">"series_plans"."created_at"
  ))
);
--> statement-breakpoint
CREATE TABLE "market_recommendations" (
	"market_id" uuid PRIMARY KEY NOT NULL,
	"id" uuid DEFAULT gen_random_uuid() NOT NULL,
	"slot" integer,
	"status_event_id" bigint,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"expires_at" timestamp (3) with time zone NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "market_recommendations_id_unique" UNIQUE("id"),
	CONSTRAINT "market_recommendations_slot_unique" UNIQUE("slot"),
	CONSTRAINT "market_recommendations_slot_check" CHECK ("market_recommendations"."slot" BETWEEN 1 AND 3),
	CONSTRAINT "market_recommendations_duration_check" CHECK ("market_recommendations"."expires_at" - "market_recommendations"."starts_at" BETWEEN interval '1 hour' AND interval '72 hours')
);
--> statement-breakpoint
CREATE TABLE "market_maker_trial_observations" (
	"trial_id" bigint PRIMARY KEY NOT NULL,
	"first_order_id" uuid NOT NULL,
	"started_at" timestamp (3) with time zone NOT NULL,
	"deadline" timestamp (3) with time zone NOT NULL,
	"window_seconds" integer NOT NULL,
	"min_qty" integer NOT NULL,
	"bias_bp" integer NOT NULL,
	"passed_at" timestamp (3) with time zone,
	"total_qty" bigint NOT NULL,
	"net_qty" bigint NOT NULL,
	"observed_through_fill_id" bigint,
	"expansion_action_id" uuid,
	"expansion_generation" bigint,
	"expansion_control_generation" bigint,
	CONSTRAINT "market_maker_trial_window_check" CHECK ("market_maker_trial_observations"."window_seconds">0 AND "market_maker_trial_observations"."min_qty">0 AND "market_maker_trial_observations"."bias_bp" BETWEEN 0 AND 10000
    AND "market_maker_trial_observations"."deadline"="market_maker_trial_observations"."started_at" + "market_maker_trial_observations"."window_seconds" * interval '1 second'
    AND "market_maker_trial_observations"."total_qty">=abs("market_maker_trial_observations"."net_qty") AND ("market_maker_trial_observations"."total_qty"-"market_maker_trial_observations"."net_qty")%2=0
    AND ("market_maker_trial_observations"."passed_at" IS NULL OR ("market_maker_trial_observations"."passed_at" >= "market_maker_trial_observations"."started_at" AND "market_maker_trial_observations"."passed_at"<"market_maker_trial_observations"."deadline"
      AND "market_maker_trial_observations"."total_qty">="market_maker_trial_observations"."min_qty" AND abs("market_maker_trial_observations"."net_qty")::numeric*10000<="market_maker_trial_observations"."total_qty"::numeric*"market_maker_trial_observations"."bias_bp"))
    AND (("market_maker_trial_observations"."expansion_action_id" IS NULL AND "market_maker_trial_observations"."expansion_generation" IS NULL AND "market_maker_trial_observations"."expansion_control_generation" IS NULL)
      OR ("market_maker_trial_observations"."expansion_action_id" IS NOT NULL AND "market_maker_trial_observations"."passed_at" IS NOT NULL AND "market_maker_trial_observations"."expansion_generation" IS NOT NULL AND "market_maker_trial_observations"."expansion_control_generation" IS NOT NULL)))
);
--> statement-breakpoint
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
CREATE TABLE "beta_risk_market_daily" (
	"day" date NOT NULL,
	"market_id" uuid NOT NULL,
	"first_held_loss_coin" numeric(38, 0) NOT NULL,
	"max_held_loss_coin" numeric(38, 0) NOT NULL,
	"limit_reached" boolean NOT NULL,
	CONSTRAINT "beta_risk_market_daily_day_market_id_pk" PRIMARY KEY("day","market_id"),
	CONSTRAINT "beta_risk_market_daily_loss_check" CHECK ("beta_risk_market_daily"."first_held_loss_coin" >= 0 AND "beta_risk_market_daily"."max_held_loss_coin" >= "beta_risk_market_daily"."first_held_loss_coin"
        AND "beta_risk_market_daily"."max_held_loss_coin" <> 'NaN'::numeric)
);
--> statement-breakpoint
ALTER TABLE "admin_actions" ADD CONSTRAINT "admin_actions_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balances" ADD CONSTRAINT "balances_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balances" ADD CONSTRAINT "balances_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_incoming_order_id_orders_id_fk" FOREIGN KEY ("incoming_order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_resting_order_id_orders_id_fk" FOREIGN KEY ("resting_order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_incoming_owner_id_user_id_fk" FOREIGN KEY ("incoming_owner_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fills" ADD CONSTRAINT "fills_resting_owner_id_user_id_fk" FOREIGN KEY ("resting_owner_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_interest_categories" ADD CONSTRAINT "profile_interest_categories_user_id_profiles_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_interest_categories" ADD CONSTRAINT "profile_interest_categories_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgement_compensations" ADD CONSTRAINT "judgement_compensations_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgement_compensations" ADD CONSTRAINT "judgement_compensations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgement_compensations" ADD CONSTRAINT "judgement_compensations_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgement_compensations" ADD CONSTRAINT "judgement_compensations_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgement_compensations" ADD CONSTRAINT "judgement_compensations_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgement_compensations" ADD CONSTRAINT "judgement_compensations_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "judgement_compensations" ADD CONSTRAINT "judgement_compensations_incident_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."market_judgement_incidents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ADD CONSTRAINT "ledger_accounts_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_from_account_id_ledger_accounts_id_fk" FOREIGN KEY ("from_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_to_account_id_ledger_accounts_id_fk" FOREIGN KEY ("to_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_comment_id_post_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."post_comments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comment_likes" ADD CONSTRAINT "comment_likes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_likes" ADD CONSTRAINT "post_likes_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_likes" ADD CONSTRAINT "post_likes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_flags" ADD CONSTRAINT "link_flags_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_flags" ADD CONSTRAINT "link_flags_comment_id_post_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."post_comments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_flags" ADD CONSTRAINT "link_flags_review_action_id_admin_actions_id_fk" FOREIGN KEY ("review_action_id") REFERENCES "public"."admin_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_uses" ADD CONSTRAINT "link_uses_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "link_uses" ADD CONSTRAINT "link_uses_comment_id_post_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."post_comments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_disputes" ADD CONSTRAINT "market_disputes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_disputes" ADD CONSTRAINT "market_disputes_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_disputes" ADD CONSTRAINT "market_disputes_judgement_fk" FOREIGN KEY ("market_id","judgement_version") REFERENCES "public"."market_judgements"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_events" ADD CONSTRAINT "market_events_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgement_delays" ADD CONSTRAINT "market_judgement_delays_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgement_delays" ADD CONSTRAINT "market_judgement_delays_recorded_by_user_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgement_delays" ADD CONSTRAINT "market_judgement_delays_event_id_market_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."market_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgement_incidents" ADD CONSTRAINT "market_judgement_incidents_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgement_incidents" ADD CONSTRAINT "market_judgement_incidents_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgement_incidents" ADD CONSTRAINT "market_judgement_incidents_registered_by_user_id_fk" FOREIGN KEY ("registered_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgement_incidents" ADD CONSTRAINT "market_judgement_incidents_confirmed_by_user_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgement_incidents" ADD CONSTRAINT "market_judgement_incidents_judgement_fk" FOREIGN KEY ("market_id","judgement_version") REFERENCES "public"."market_judgements"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgements" ADD CONSTRAINT "market_judgements_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgements" ADD CONSTRAINT "market_judgements_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgements" ADD CONSTRAINT "market_judgements_registered_by_user_id_fk" FOREIGN KEY ("registered_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgements" ADD CONSTRAINT "market_judgements_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_judgements" ADD CONSTRAINT "market_judgements_provisional_event_id_market_events_id_fk" FOREIGN KEY ("provisional_event_id") REFERENCES "public"."market_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_links" ADD CONSTRAINT "market_links_low_market_id_markets_id_fk" FOREIGN KEY ("low_market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_links" ADD CONSTRAINT "market_links_high_market_id_markets_id_fk" FOREIGN KEY ("high_market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_links" ADD CONSTRAINT "market_links_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_news" ADD CONSTRAINT "market_news_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_news" ADD CONSTRAINT "market_news_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pause_notices" ADD CONSTRAINT "market_pause_notices_pause_id_market_pauses_id_fk" FOREIGN KEY ("pause_id") REFERENCES "public"."market_pauses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pause_notices" ADD CONSTRAINT "market_pause_notices_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pauses" ADD CONSTRAINT "market_pauses_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pauses" ADD CONSTRAINT "market_pauses_paused_by_user_id_fk" FOREIGN KEY ("paused_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pauses" ADD CONSTRAINT "market_pauses_pause_event_id_market_events_id_fk" FOREIGN KEY ("pause_event_id") REFERENCES "public"."market_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pauses" ADD CONSTRAINT "market_pauses_ended_by_user_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pauses" ADD CONSTRAINT "market_pauses_end_event_id_market_events_id_fk" FOREIGN KEY ("end_event_id") REFERENCES "public"."market_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_pauses" ADD CONSTRAINT "market_pauses_end_approval_id_approval_requests_id_fk" FOREIGN KEY ("end_approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_proposals" ADD CONSTRAINT "market_proposals_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_proposals" ADD CONSTRAINT "market_proposals_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_proposals" ADD CONSTRAINT "market_proposals_review_started_by_user_id_fk" FOREIGN KEY ("review_started_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_proposals" ADD CONSTRAINT "market_proposals_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_proposals" ADD CONSTRAINT "market_proposals_duplicate_market_id_markets_id_fk" FOREIGN KEY ("duplicate_market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_proposals" ADD CONSTRAINT "market_proposals_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_proposals" ADD CONSTRAINT "market_proposals_market_linked_by_user_id_fk" FOREIGN KEY ("market_linked_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_rule_versions" ADD CONSTRAINT "market_rule_versions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_rule_versions" ADD CONSTRAINT "market_rule_versions_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_rule_versions" ADD CONSTRAINT "market_rule_versions_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_rule_versions" ADD CONSTRAINT "market_rule_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_search_terms" ADD CONSTRAINT "market_search_terms_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_search_terms" ADD CONSTRAINT "market_search_terms_search_id_market_searches_id_fk" FOREIGN KEY ("search_id") REFERENCES "public"."market_searches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_searches" ADD CONSTRAINT "market_searches_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_visits" ADD CONSTRAINT "market_visits_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_visits" ADD CONSTRAINT "market_visits_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_settlement_steps" ADD CONSTRAINT "market_settlement_steps_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_sources" ADD CONSTRAINT "market_sources_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_validation_runs" ADD CONSTRAINT "market_validation_runs_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_validation_runs" ADD CONSTRAINT "market_validation_runs_ran_by_user_id_fk" FOREIGN KEY ("ran_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_semantic_reviews" ADD CONSTRAINT "market_semantic_reviews_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_semantic_reviews" ADD CONSTRAINT "market_semantic_reviews_request_id_approval_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_semantic_reviews" ADD CONSTRAINT "market_semantic_reviews_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "markets" ADD CONSTRAINT "markets_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "markets" ADD CONSTRAINT "markets_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_objects" ADD CONSTRAINT "media_objects_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_comment_id_post_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."post_comments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_cancelled_by_user_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_item_removals" ADD CONSTRAINT "profile_item_removals_action_id_moderation_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."moderation_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profile_item_removals" ADD CONSTRAINT "profile_item_removals_image_id_media_objects_id_fk" FOREIGN KEY ("image_id") REFERENCES "public"."media_objects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_comment_id_post_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."post_comments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_reported_user_id_user_id_fk" FOREIGN KEY ("reported_user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_reporter_id_user_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_resolved_by_user_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_action_id_moderation_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."moderation_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restriction_end_changes" ADD CONSTRAINT "restriction_end_changes_action_id_moderation_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."moderation_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restriction_end_changes" ADD CONSTRAINT "restriction_end_changes_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nickname_holds" ADD CONSTRAINT "nickname_holds_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nickname_holds" ADD CONSTRAINT "nickname_holds_action_id_moderation_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."moderation_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notice_images" ADD CONSTRAINT "notice_images_notice_id_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."notices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notice_images" ADD CONSTRAINT "notice_images_media_id_media_objects_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media_objects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notice_revisions" ADD CONSTRAINT "notice_revisions_notice_id_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."notices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_inboxes" ADD CONSTRAINT "notification_inboxes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_keys" ADD CONSTRAINT "notification_keys_notification_fk" FOREIGN KEY ("notification_id","user_id","type") REFERENCES "public"."notifications"("id","user_id","type") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_notification_inboxes_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."notification_inboxes"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_package_id_charge_packages_id_fk" FOREIGN KEY ("package_id") REFERENCES "public"."charge_packages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_verification_codes" ADD CONSTRAINT "phone_verification_codes_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_verifications" ADD CONSTRAINT "phone_verifications_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "positions" ADD CONSTRAINT "positions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comment_counts" ADD CONSTRAINT "post_comment_counts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comment_revisions" ADD CONSTRAINT "post_comment_revisions_comment_id_post_comments_id_fk" FOREIGN KEY ("comment_id") REFERENCES "public"."post_comments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_comments" ADD CONSTRAINT "post_comments_parent_fk" FOREIGN KEY ("post_id","parent_id","parent_created_at","parent_is_reply") REFERENCES "public"."post_comments"("post_id","id","created_at","is_reply") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_images" ADD CONSTRAINT "post_images_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_images" ADD CONSTRAINT "post_images_media_id_media_objects_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media_objects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_revisions" ADD CONSTRAINT "post_revisions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_author_id_user_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_image_fk" FOREIGN KEY ("image_id","user_id","image_kind") REFERENCES "public"."media_objects"("id","owner_id","kind") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "regrants" ADD CONSTRAINT "regrants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "regrants" ADD CONSTRAINT "regrants_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "release_settings" ADD CONSTRAINT "release_settings_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "start_grant_numbers" ADD CONSTRAINT "start_grant_numbers_grant_id_start_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."start_grants"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "start_grants" ADD CONSTRAINT "start_grants_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "start_grants" ADD CONSTRAINT "start_grants_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_tags" ADD CONSTRAINT "market_tags_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_tags" ADD CONSTRAINT "market_tags_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "theme_markets" ADD CONSTRAINT "theme_markets_theme_id_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."themes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "theme_markets" ADD CONSTRAINT "theme_markets_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "theme_markets" ADD CONSTRAINT "theme_markets_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "theme_markets" ADD CONSTRAINT "theme_markets_representative_by_user_id_fk" FOREIGN KEY ("representative_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "theme_notices" ADD CONSTRAINT "theme_notices_theme_id_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."themes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "theme_notices" ADD CONSTRAINT "theme_notices_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "themes" ADD CONSTRAINT "themes_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_watch_events" ADD CONSTRAINT "market_watch_events_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_watch_events" ADD CONSTRAINT "market_watch_events_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_watches" ADD CONSTRAINT "market_watches_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_watches" ADD CONSTRAINT "market_watches_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_settlements" ADD CONSTRAINT "position_settlements_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_settlements" ADD CONSTRAINT "position_settlements_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_settlements" ADD CONSTRAINT "position_settlements_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_settlements" ADD CONSTRAINT "position_settlements_judgement_fk" FOREIGN KEY ("market_id","judgement_version") REFERENCES "public"."market_judgements"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "position_settlements" ADD CONSTRAINT "position_settlements_rule_fk" FOREIGN KEY ("market_id","rule_version") REFERENCES "public"."market_rule_versions"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_holds" ADD CONSTRAINT "reconciliation_holds_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_holds" ADD CONSTRAINT "reconciliation_holds_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_holds" ADD CONSTRAINT "reconciliation_holds_failure_result_id_reconciliation_results_id_fk" FOREIGN KEY ("failure_result_id") REFERENCES "public"."reconciliation_results"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_holds" ADD CONSTRAINT "reconciliation_holds_pause_id_market_pauses_id_fk" FOREIGN KEY ("pause_id") REFERENCES "public"."market_pauses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_recoveries" ADD CONSTRAINT "reconciliation_recoveries_hold_id_reconciliation_holds_id_fk" FOREIGN KEY ("hold_id") REFERENCES "public"."reconciliation_holds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_recoveries" ADD CONSTRAINT "reconciliation_recoveries_result_id_reconciliation_results_id_fk" FOREIGN KEY ("result_id") REFERENCES "public"."reconciliation_results"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_recoveries" ADD CONSTRAINT "reconciliation_recoveries_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_recoveries" ADD CONSTRAINT "reconciliation_recoveries_pause_id_market_pauses_id_fk" FOREIGN KEY ("pause_id") REFERENCES "public"."market_pauses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_recoveries" ADD CONSTRAINT "reconciliation_recoveries_recovered_by_user_id_fk" FOREIGN KEY ("recovered_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_results" ADD CONSTRAINT "reconciliation_results_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_results" ADD CONSTRAINT "reconciliation_results_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_results" ADD CONSTRAINT "reconciliation_results_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_results" ADD CONSTRAINT "reconciliation_results_actor_id_user_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maker_watch_evidence" ADD CONSTRAINT "maker_watch_evidence_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "maker_watch_position_revisions" ADD CONSTRAINT "maker_watch_position_revisions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_failure_result_id_reconciliation_results_id_fk" FOREIGN KEY ("failure_result_id") REFERENCES "public"."reconciliation_results"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_audit_failure_id_audit_failures_id_fk" FOREIGN KEY ("audit_failure_id") REFERENCES "public"."audit_failures"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_hold_id_reconciliation_holds_id_fk" FOREIGN KEY ("hold_id") REFERENCES "public"."reconciliation_holds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_account_id_ledger_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reconciliation_corrections" ADD CONSTRAINT "reconciliation_corrections_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_conflict_declarations" ADD CONSTRAINT "market_conflict_declarations_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_conflict_declarations" ADD CONSTRAINT "market_conflict_declarations_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_conflict_declarations" ADD CONSTRAINT "market_conflict_declarations_admin_action_id_admin_actions_id_fk" FOREIGN KEY ("admin_action_id") REFERENCES "public"."admin_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "liquidity_preset_versions" ADD CONSTRAINT "liquidity_preset_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD CONSTRAINT "market_liquidity_versions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD CONSTRAINT "market_liquidity_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_liquidity_versions" ADD CONSTRAINT "market_liquidity_versions_preset_fk" FOREIGN KEY ("preset_id","preset_version") REFERENCES "public"."liquidity_preset_versions"("id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_allocations" ADD CONSTRAINT "market_maker_allocations_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_allocations" ADD CONSTRAINT "market_maker_allocations_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_allocations" ADD CONSTRAINT "market_maker_allocations_approved_event_id_market_events_id_fk" FOREIGN KEY ("approved_event_id") REFERENCES "public"."market_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_allocations" ADD CONSTRAINT "market_maker_allocations_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_allocations" ADD CONSTRAINT "market_maker_allocations_market_id_liquidity_version_market_liquidity_versions_market_id_version_fk" FOREIGN KEY ("market_id","liquidity_version") REFERENCES "public"."market_liquidity_versions"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_open_attempts" ADD CONSTRAINT "market_maker_open_attempts_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_renewal_checks" ADD CONSTRAINT "market_maker_renewal_checks_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_runs" ADD CONSTRAINT "market_maker_runs_market_id_market_maker_runtime_market_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."market_maker_runtime"("market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_runs" ADD CONSTRAINT "market_maker_runs_version_fk" FOREIGN KEY ("market_id","liquidity_version") REFERENCES "public"."market_liquidity_versions"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_runtime" ADD CONSTRAINT "market_maker_runtime_market_id_market_maker_allocations_market_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."market_maker_allocations"("market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_runtime" ADD CONSTRAINT "market_maker_runtime_market_id_last_config_version_market_liquidity_versions_market_id_version_fk" FOREIGN KEY ("market_id","last_config_version") REFERENCES "public"."market_liquidity_versions"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treasury_issuances" ADD CONSTRAINT "treasury_issuances_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treasury_issuances" ADD CONSTRAINT "treasury_issuances_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "treasury_issuances" ADD CONSTRAINT "treasury_issuances_issued_by_user_id_fk" FOREIGN KEY ("issued_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_reservations" ADD CONSTRAINT "market_maker_reservations_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_loss_budget_events" ADD CONSTRAINT "market_maker_loss_budget_events_alert_id_admin_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."admin_alerts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_loss_budget_events" ADD CONSTRAINT "market_maker_loss_budget_events_change_id_admin_actions_id_fk" FOREIGN KEY ("change_id") REFERENCES "public"."admin_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_events_trial_action_id_admin_actions_id_fk" FOREIGN KEY ("trial_action_id") REFERENCES "public"."admin_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_events_runtime_fk" FOREIGN KEY ("market_id") REFERENCES "public"."market_maker_runtime"("market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_protection_events" ADD CONSTRAINT "market_maker_protection_events_version_fk" FOREIGN KEY ("market_id","liquidity_version") REFERENCES "public"."market_liquidity_versions"("market_id","version") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_loss_windows" ADD CONSTRAINT "market_maker_loss_windows_market_id_market_maker_runtime_market_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."market_maker_runtime"("market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_recalls" ADD CONSTRAINT "market_maker_recalls_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_recalls" ADD CONSTRAINT "market_maker_recalls_status_event_id_market_events_id_fk" FOREIGN KEY ("status_event_id") REFERENCES "public"."market_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_recalls" ADD CONSTRAINT "market_maker_recalls_funds_account_id_ledger_accounts_id_fk" FOREIGN KEY ("funds_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_recalls" ADD CONSTRAINT "market_maker_recalls_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_recall_attempts" ADD CONSTRAINT "market_maker_recall_attempts_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_controls" ADD CONSTRAINT "market_maker_controls_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_controls" ADD CONSTRAINT "market_maker_controls_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_controls" ADD CONSTRAINT "market_maker_controls_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_controls" ADD CONSTRAINT "market_maker_controls_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_controls" ADD CONSTRAINT "market_maker_controls_ledger_entry_id_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."ledger_entries"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_supply_intervals" ADD CONSTRAINT "market_maker_supply_intervals_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_supply_pending" ADD CONSTRAINT "market_maker_supply_pending_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_supply_states" ADD CONSTRAINT "market_maker_supply_states_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill_classifications" ADD CONSTRAINT "fill_classifications_approval_id_approval_requests_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."approval_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill_classifications" ADD CONSTRAINT "fill_classifications_fill_id_fills_id_fk" FOREIGN KEY ("fill_id") REFERENCES "public"."fills"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill_classifications" ADD CONSTRAINT "fill_classifications_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill_classifications" ADD CONSTRAINT "fill_classifications_performed_by_user_id_fk" FOREIGN KEY ("performed_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fill_realizations" ADD CONSTRAINT "fill_realizations_fill_id_fills_id_fk" FOREIGN KEY ("fill_id") REFERENCES "public"."fills"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_alert_deliveries" ADD CONSTRAINT "admin_alert_deliveries_alert_id_admin_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."admin_alerts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_alert_deliveries" ADD CONSTRAINT "admin_alert_deliveries_recipient_id_user_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allowed_sources" ADD CONSTRAINT "allowed_sources_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "allowed_sources" ADD CONSTRAINT "allowed_sources_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interest_keywords" ADD CONSTRAINT "interest_keywords_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interest_keywords" ADD CONSTRAINT "interest_keywords_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "claude_runs" ADD CONSTRAINT "claude_runs_item_id_collected_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collected_items" ADD CONSTRAINT "collected_items_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_observations" ADD CONSTRAINT "collection_observations_run_id_collection_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."collection_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_observations" ADD CONSTRAINT "collection_observations_item_id_collected_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_runs" ADD CONSTRAINT "collection_runs_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event_admins" ADD CONSTRAINT "calendar_event_admins_event_id_calendar_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."calendar_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event_admins" ADD CONSTRAINT "calendar_event_admins_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event_sources" ADD CONSTRAINT "calendar_event_sources_event_id_calendar_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."calendar_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_event_sources" ADD CONSTRAINT "calendar_event_sources_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_item_id_collected_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_calendar_event_id_calendar_events_id_fk" FOREIGN KEY ("calendar_event_id") REFERENCES "public"."calendar_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_evidence" ADD CONSTRAINT "issue_evidence_run_id_claude_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."claude_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_groups" ADD CONSTRAINT "issue_groups_lead_item_id_collected_items_id_fk" FOREIGN KEY ("lead_item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_promotions" ADD CONSTRAINT "issue_promotions_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_promotions" ADD CONSTRAINT "issue_promotions_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_article_approvals" ADD CONSTRAINT "source_article_approvals_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_article_approvals" ADD CONSTRAINT "source_article_approvals_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question_candidates" ADD CONSTRAINT "issue_question_candidates_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question_candidates" ADD CONSTRAINT "issue_question_candidates_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_stage_decisions" ADD CONSTRAINT "issue_stage_decisions_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_stage_decisions" ADD CONSTRAINT "issue_stage_decisions_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_match_blocks" ADD CONSTRAINT "issue_draft_match_blocks_run_id_issue_draft_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."issue_draft_runs"("run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_match_blocks" ADD CONSTRAINT "issue_draft_match_candidate_fk" FOREIGN KEY ("issue_id","market_id") REFERENCES "public"."issue_question_candidates"("issue_id","market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question_dismissals" ADD CONSTRAINT "issue_question_dismissals_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_question_dismissals" ADD CONSTRAINT "issue_question_dismissal_candidate_fk" FOREIGN KEY ("issue_id","market_id") REFERENCES "public"."issue_question_candidates"("issue_id","market_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_requests" ADD CONSTRAINT "urgent_issue_requests_admin_id_user_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_requests" ADD CONSTRAINT "urgent_issue_requests_deferred_item_id_collected_items_id_fk" FOREIGN KEY ("deferred_item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_results" ADD CONSTRAINT "urgent_issue_results_request_id_urgent_issue_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."urgent_issue_requests"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_results" ADD CONSTRAINT "urgent_issue_results_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "urgent_issue_results" ADD CONSTRAINT "urgent_issue_results_generated_market_id_markets_id_fk" FOREIGN KEY ("generated_market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_run_id_issue_draft_runs_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."issue_draft_runs"("run_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_reviewer_id_user_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_initial_alert_id_admin_alerts_id_fk" FOREIGN KEY ("initial_alert_id") REFERENCES "public"."admin_alerts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft_reviews" ADD CONSTRAINT "draft_reviews_reminder_alert_id_admin_alerts_id_fk" FOREIGN KEY ("reminder_alert_id") REFERENCES "public"."admin_alerts"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_theme_id_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."themes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_source_id_allowed_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."allowed_sources"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series" ADD CONSTRAINT "series_updated_by_user_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrences_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrences_calendar_event_id_calendar_events_id_fk" FOREIGN KEY ("calendar_event_id") REFERENCES "public"."calendar_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrences_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrences_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrence_version_fk" FOREIGN KEY ("series_id","rule_version") REFERENCES "public"."series_rule_versions"("series_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_occurrences" ADD CONSTRAINT "series_occurrence_pending_fk" FOREIGN KEY ("series_id","pending_rule_version") REFERENCES "public"."series_rule_versions"("series_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_rule_versions" ADD CONSTRAINT "series_rule_versions_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_rule_versions" ADD CONSTRAINT "series_rule_versions_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_schedule_results" ADD CONSTRAINT "series_schedule_results_run_id_series_schedule_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."series_schedule_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_schedule_results" ADD CONSTRAINT "series_schedule_results_occurrence_id_series_occurrences_id_fk" FOREIGN KEY ("occurrence_id") REFERENCES "public"."series_occurrences"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_schedule_results" ADD CONSTRAINT "series_schedule_results_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_run_id_claude_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."claude_runs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_issue_id_issue_groups_id_fk" FOREIGN KEY ("issue_id") REFERENCES "public"."issue_groups"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_item_id_collected_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."collected_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_retry_of_markets_id_fk" FOREIGN KEY ("retry_of") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "issue_draft_runs" ADD CONSTRAINT "issue_draft_runs_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_ideas" ADD CONSTRAINT "series_ideas_plan_id_series_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."series_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_ideas" ADD CONSTRAINT "series_ideas_series_id_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."series"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_ideas" ADD CONSTRAINT "series_ideas_decided_by_user_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plan_approvals" ADD CONSTRAINT "series_plan_approvals_approved_by_user_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plan_inputs" ADD CONSTRAINT "series_plan_inputs_plan_id_series_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."series_plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plan_inputs" ADD CONSTRAINT "series_plan_inputs_approval_id_series_plan_approvals_id_fk" FOREIGN KEY ("approval_id") REFERENCES "public"."series_plan_approvals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plans" ADD CONSTRAINT "series_plans_requested_by_user_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plans" ADD CONSTRAINT "series_plans_theme_id_themes_id_fk" FOREIGN KEY ("theme_id") REFERENCES "public"."themes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plans" ADD CONSTRAINT "series_plans_theme_approval_id_series_plan_approvals_id_fk" FOREIGN KEY ("theme_approval_id") REFERENCES "public"."series_plan_approvals"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "series_plans" ADD CONSTRAINT "series_plans_category_id_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."categories"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_recommendations" ADD CONSTRAINT "market_recommendations_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_recommendations" ADD CONSTRAINT "market_recommendations_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_trial_observations" ADD CONSTRAINT "market_maker_trial_observations_trial_id_market_maker_protection_events_id_fk" FOREIGN KEY ("trial_id") REFERENCES "public"."market_maker_protection_events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_trial_observations" ADD CONSTRAINT "market_maker_trial_observations_first_order_id_orders_id_fk" FOREIGN KEY ("first_order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "market_maker_trial_observations" ADD CONSTRAINT "market_maker_trial_observations_expansion_action_id_admin_actions_id_fk" FOREIGN KEY ("expansion_action_id") REFERENCES "public"."admin_actions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beta_risk_market_daily" ADD CONSTRAINT "beta_risk_market_daily_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_actions_type_created_at_id_idx" ON "admin_actions" USING btree ("type","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "admin_actions_role_change_created_at_id_idx" ON "admin_actions" USING btree ("created_at" desc,"id" desc) WHERE "admin_actions"."type" IN ('admin_grant', 'admin_revoke');--> statement-breakpoint
CREATE INDEX "admin_actions_revocation_target_idx" ON "admin_actions" USING btree ("target_id","created_at" desc,"id" desc) WHERE "admin_actions"."type" = 'admin_revoke' AND "admin_actions"."target_type" = 'user';--> statement-breakpoint
CREATE INDEX "admin_actions_market_target_idx" ON "admin_actions" USING btree ("target_id","created_at") WHERE "admin_actions"."target_type" = 'market';--> statement-breakpoint
CREATE UNIQUE INDEX "admin_actions_loss_budget_change_idx" ON "admin_actions" USING btree ("created_at") WHERE "admin_actions"."type" = 'release_setting_change' AND "admin_actions"."target_type" = 'release_setting' AND "admin_actions"."target_id" = 'market_maker.loss_budget_coin';--> statement-breakpoint
CREATE UNIQUE INDEX "admin_actions_liquidity_preset_version_idx" ON "admin_actions" USING btree ("target_id",("payload"->>'version')) WHERE "admin_actions"."type" = 'liquidity_preset_change';--> statement-breakpoint
CREATE INDEX "approval_requests_target_idx" ON "approval_requests" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "approval_requests_pending_requested_at_idx" ON "approval_requests" USING btree ("requested_at","id") WHERE "approval_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "audit_failures_created_at_id_idx" ON "audit_failures" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "account_providerId_accountId_uidx" ON "account" USING btree ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "account_userId_idx" ON "account" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_userId_idx" ON "session" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "session_expires_at_idx" ON "session" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "user_market_maker_uidx" ON "user" USING btree ("account_type") WHERE "user"."account_type" = 'market_maker';--> statement-breakpoint
CREATE UNIQUE INDEX "user_automation_uidx" ON "user" USING btree ("account_type") WHERE "user"."account_type" NOT IN ('member', 'market_maker');--> statement-breakpoint
CREATE INDEX "verification_identifier_idx" ON "verification" USING btree ("identifier");--> statement-breakpoint
CREATE UNIQUE INDEX "categories_parent_name_ko_unique" ON "categories" USING btree (coalesce("parent_id", 0),"name_ko");--> statement-breakpoint
CREATE INDEX "charge_packages_active_sort_idx" ON "charge_packages" USING btree ("is_active","sort_order");--> statement-breakpoint
CREATE INDEX "consent_records_user_id_item_id_idx" ON "consent_records" USING btree ("user_id","item","id");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_user_id_created_at_idx" ON "coupon_redemptions" USING btree ("user_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "coupons_created_at_id_idx" ON "coupons" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "fills_market_id_created_at_id_idx" ON "fills" USING btree ("market_id","created_at","id");--> statement-breakpoint
CREATE INDEX "fills_maker_market_id_id_idx" ON "fills" USING btree ("market_id","id") WHERE "fills"."resting_account_type" = 'market_maker';--> statement-breakpoint
CREATE INDEX "fills_created_at_id_idx" ON "fills" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "fills_incoming_order_id_idx" ON "fills" USING btree ("incoming_order_id");--> statement-breakpoint
CREATE INDEX "fills_resting_order_id_idx" ON "fills" USING btree ("resting_order_id");--> statement-breakpoint
CREATE INDEX "fills_incoming_owner_id_id_idx" ON "fills" USING btree ("incoming_owner_id","id" desc);--> statement-breakpoint
CREATE INDEX "fills_resting_owner_id_id_idx" ON "fills" USING btree ("resting_owner_id","id" desc);--> statement-breakpoint
CREATE INDEX "fills_market_id_incoming_owner_id_idx" ON "fills" USING btree ("market_id","incoming_owner_id");--> statement-breakpoint
CREATE INDEX "fills_market_id_resting_owner_id_idx" ON "fills" USING btree ("market_id","resting_owner_id");--> statement-breakpoint
CREATE INDEX "profile_interest_categories_category_id_idx" ON "profile_interest_categories" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "judgement_compensations_market_id_user_id_idx" ON "judgement_compensations" USING btree ("market_id","user_id");--> statement-breakpoint
CREATE INDEX "judgement_compensations_approval_id_idx" ON "judgement_compensations" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_user_uidx" ON "ledger_accounts" USING btree ("owner_id") WHERE "ledger_accounts"."kind" = 'user';--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_treasury_uidx" ON "ledger_accounts" USING btree ("kind") WHERE "ledger_accounts"."kind" = 'treasury';--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_accounts_market_uidx" ON "ledger_accounts" USING btree ("market_id","kind") WHERE "ledger_accounts"."market_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_type_idempotency_key_unique" ON "ledger_entries" USING btree ("type","idempotency_key");--> statement-breakpoint
CREATE INDEX "ledger_entries_from_account_created_at_idx" ON "ledger_entries" USING btree ("from_account_id","created_at","id");--> statement-breakpoint
CREATE INDEX "ledger_entries_to_account_created_at_idx" ON "ledger_entries" USING btree ("to_account_id","created_at","id");--> statement-breakpoint
CREATE INDEX "ledger_entries_from_account_id_idx" ON "ledger_entries" USING btree ("from_account_id","id");--> statement-breakpoint
CREATE INDEX "ledger_entries_to_account_id_idx" ON "ledger_entries" USING btree ("to_account_id","id");--> statement-breakpoint
CREATE INDEX "ledger_entries_market_id_idx" ON "ledger_entries" USING btree ("market_id","id") WHERE "ledger_entries"."market_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "ledger_entries_market_capital_idx" ON "ledger_entries" USING btree ("market_id","id") WHERE "ledger_entries"."type" IN ('BOT_ALLOCATION', 'BOT_RECALL', 'RECONCILIATION_CORRECTION');--> statement-breakpoint
CREATE INDEX "ledger_entries_market_payout_idx" ON "ledger_entries" USING btree ("market_id","to_account_id","id") WHERE "ledger_entries"."type"='SETTLEMENT_PAYOUT';--> statement-breakpoint
CREATE INDEX "ledger_entries_ref_type_ref_id_idx" ON "ledger_entries" USING btree ("ref_type","ref_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ledger_entries_account_closure_unique" ON "ledger_entries" USING btree ("ref_id") WHERE "ledger_entries"."ref_type" = 'account_closure';--> statement-breakpoint
CREATE INDEX "comment_likes_comment_id_idx" ON "comment_likes" USING btree ("comment_id");--> statement-breakpoint
CREATE INDEX "post_likes_post_id_idx" ON "post_likes" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "link_flags_open_idx" ON "link_flags" USING btree ("url","reason","flagged_at" desc,"id" desc) WHERE "link_flags"."review_action_id" is null;--> statement-breakpoint
CREATE INDEX "link_flags_review_action_id_idx" ON "link_flags" USING btree ("review_action_id","flagged_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "link_flags_flagged_at_idx" ON "link_flags" USING btree ("flagged_at");--> statement-breakpoint
CREATE INDEX "link_uses_url_used_at_idx" ON "link_uses" USING btree ("url","used_at");--> statement-breakpoint
CREATE INDEX "market_disputes_holding_idx" ON "market_disputes" USING btree ("market_id","judgement_version") WHERE "market_disputes"."status" IN ('pending', 'accepted');--> statement-breakpoint
CREATE INDEX "market_disputes_pending_submitted_at_idx" ON "market_disputes" USING btree ("submitted_at","id") WHERE "market_disputes"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "market_disputes_ended_at_idx" ON "market_disputes" USING btree (coalesce("decided_at", "retracted_at", "closed_at"),"id") WHERE "market_disputes"."status" <> 'pending';--> statement-breakpoint
CREATE INDEX "market_disputes_user_id_submitted_at_idx" ON "market_disputes" USING btree ("user_id","submitted_at","id");--> statement-breakpoint
CREATE INDEX "market_events_market_id_created_at_idx" ON "market_events" USING btree ("market_id","created_at");--> statement-breakpoint
CREATE INDEX "market_judgement_delays_market_id_event_id_idx" ON "market_judgement_delays" USING btree ("market_id","event_id");--> statement-breakpoint
CREATE INDEX "market_links_high_market_id_idx" ON "market_links" USING btree ("high_market_id");--> statement-breakpoint
CREATE INDEX "market_news_market_id_published_at_idx" ON "market_news" USING btree ("market_id","published_at" desc,"created_at" desc,"id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "market_pauses_market_id_lasting_unique" ON "market_pauses" USING btree ("market_id") WHERE "market_pauses"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX "market_pauses_market_id_paused_at_idx" ON "market_pauses" USING btree ("market_id","paused_at");--> statement-breakpoint
CREATE INDEX "market_proposals_user_id_created_at_id_idx" ON "market_proposals" USING btree ("user_id","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "market_proposals_phone_hash_created_at_idx" ON "market_proposals" USING btree ("phone_hash","created_at");--> statement-breakpoint
CREATE INDEX "market_proposals_phone_hash_pending_idx" ON "market_proposals" USING btree ("phone_hash") WHERE "market_proposals"."status" IN ('submitted', 'reviewing');--> statement-breakpoint
CREATE INDEX "market_proposals_created_at_id_idx" ON "market_proposals" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "market_proposals_status_created_at_id_idx" ON "market_proposals" USING btree ("status","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "market_search_terms_user_id_searched_at_search_id_idx" ON "market_search_terms" USING btree ("user_id","searched_at" desc,"search_id" desc);--> statement-breakpoint
CREATE INDEX "market_searches_user_id_query_searched_at_id_idx" ON "market_searches" USING btree ("user_id","query","searched_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "market_visits_visit_date_idx" ON "market_visits" USING btree ("visit_date");--> statement-breakpoint
CREATE INDEX "market_validation_runs_market_id_idx" ON "market_validation_runs" USING btree ("market_id","content_version","ran_at");--> statement-breakpoint
CREATE INDEX "market_semantic_reviews_version_idx" ON "market_semantic_reviews" USING btree ("market_id","content_version","requested_at");--> statement-breakpoint
CREATE INDEX "markets_status_close_at_idx" ON "markets" USING btree ("status","close_at");--> statement-breakpoint
CREATE INDEX "markets_category_id_status_idx" ON "markets" USING btree ("category_id","status");--> statement-breakpoint
CREATE INDEX "markets_status_open_at_id_idx" ON "markets" USING btree ("status",coalesce("open_at", '-infinity'::timestamptz) DESC,"id" desc);--> statement-breakpoint
CREATE INDEX "markets_created_at_id_idx" ON "markets" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "markets_provisional_dispute_deadline_idx" ON "markets" USING btree ("dispute_deadline","id") WHERE "markets"."status" = 'provisional';--> statement-breakpoint
CREATE INDEX "media_deletions_next_attempt_at_idx" ON "media_deletions" USING btree ("next_attempt_at");--> statement-breakpoint
CREATE INDEX "media_objects_unattached_created_at_idx" ON "media_objects" USING btree ("created_at") WHERE "media_objects"."attached_at" IS NULL;--> statement-breakpoint
CREATE INDEX "media_objects_owner_id_idx" ON "media_objects" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_actions_standing_post_hide_idx" ON "moderation_actions" USING btree ("post_id") WHERE "moderation_actions"."type" = 'hide' AND "moderation_actions"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_actions_standing_comment_hide_idx" ON "moderation_actions" USING btree ("comment_id") WHERE "moderation_actions"."type" = 'hide' AND "moderation_actions"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_actions_request_unique" ON "moderation_actions" USING btree ("created_by","request_id") WHERE "moderation_actions"."request_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "moderation_actions_user_id_created_at_id_idx" ON "moderation_actions" USING btree ("user_id","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "moderation_actions_created_at_id_idx" ON "moderation_actions" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "moderation_actions_post_id_idx" ON "moderation_actions" USING btree ("post_id") WHERE "moderation_actions"."post_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "moderation_actions_comment_id_idx" ON "moderation_actions" USING btree ("comment_id") WHERE "moderation_actions"."comment_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "moderation_actions_standing_restriction_idx" ON "moderation_actions" USING btree ("user_id","ends_at") WHERE "moderation_actions"."type" = 'writing_restriction' AND "moderation_actions"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "moderation_actions_standing_account_restriction_idx" ON "moderation_actions" USING btree ("user_id","ends_at") WHERE "moderation_actions"."type" = 'account_restriction' AND "moderation_actions"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "reports_pending_reporter_target_idx" ON "reports" USING btree ("reporter_id","target_type","target_key") WHERE "reports"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "reports_target_created_at_idx" ON "reports" USING btree ("target_type","target_key","created_at");--> statement-breakpoint
CREATE INDEX "reports_reporter_id_created_at_id_idx" ON "reports" USING btree ("reporter_id","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "reports_reporter_phone_hash_created_at_idx" ON "reports" USING btree ("reporter_phone_hash","created_at");--> statement-breakpoint
CREATE INDEX "reports_reported_user_id_idx" ON "reports" USING btree ("reported_user_id");--> statement-breakpoint
CREATE INDEX "reports_action_id_idx" ON "reports" USING btree ("action_id") WHERE "reports"."action_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "restriction_end_changes_action_id_created_at_idx" ON "restriction_end_changes" USING btree ("action_id","created_at");--> statement-breakpoint
CREATE INDEX "nickname_holds_nickname_lower_released_at_idx" ON "nickname_holds" USING btree (lower("nickname"),"released_at");--> statement-breakpoint
CREATE INDEX "nickname_holds_user_id_idx" ON "nickname_holds" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "notice_revisions_notice_id_id_idx" ON "notice_revisions" USING btree ("notice_id","id");--> statement-breakpoint
CREATE INDEX "notices_unpinned_created_at_id_idx" ON "notices" USING btree ("created_at" desc,"id" desc) WHERE "notices"."pinned_at" IS NULL;--> statement-breakpoint
CREATE INDEX "notification_keys_notification_id_idx" ON "notification_keys" USING btree ("notification_id");--> statement-breakpoint
CREATE INDEX "notifications_user_id_occurred_at_id_idx" ON "notifications" USING btree ("user_id","occurred_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "notifications_user_id_unread_idx" ON "notifications" USING btree ("user_id") WHERE "notifications"."read_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_merge_target_uidx" ON "notifications" USING btree ("user_id","type","merge_key") WHERE "notifications"."read_at" IS NULL AND "notifications"."merge_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "notifications_occurred_at_id_idx" ON "notifications" USING btree ("occurred_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_user_id_idempotency_key_unique" ON "orders" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_arrival_seq_unique" ON "orders" USING btree ("arrival_seq");--> statement-breakpoint
CREATE INDEX "orders_other_strategy_live_idx" ON "orders" USING btree ("market_id") WHERE "orders"."status" IN ('open', 'partially_filled') AND "orders"."maker_strategy" <> 'pool';--> statement-breakpoint
CREATE INDEX "orders_market_live_idx" ON "orders" USING btree ("market_id","arrival_seq") WHERE "orders"."status" IN ('open', 'partially_filled');--> statement-breakpoint
CREATE INDEX "orders_user_live_idx" ON "orders" USING btree ("user_id") WHERE "orders"."status" IN ('open', 'partially_filled');--> statement-breakpoint
CREATE INDEX "orders_user_id_arrival_seq_idx" ON "orders" USING btree ("user_id","arrival_seq" desc);--> statement-breakpoint
CREATE INDEX "orders_market_id_user_id_idx" ON "orders" USING btree ("market_id","user_id");--> statement-breakpoint
CREATE INDEX "payment_events_payment_id_id_idx" ON "payment_events" USING btree ("payment_id","id");--> statement-breakpoint
CREATE INDEX "payments_user_id_created_at_idx" ON "payments" USING btree ("user_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "payments_created_at_id_idx" ON "payments" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "payments_user_id_idempotency_key_unique" ON "payments" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_provider_ref_unique" ON "payments" USING btree ("provider","provider_ref") WHERE "payments"."provider_ref" is not null;--> statement-breakpoint
CREATE INDEX "phone_verification_codes_user_id_sent_at_id_idx" ON "phone_verification_codes" USING btree ("user_id","sent_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "phone_verification_codes_phone_sent_at_idx" ON "phone_verification_codes" USING btree ("phone","sent_at");--> statement-breakpoint
CREATE INDEX "phone_verification_codes_sent_at_idx" ON "phone_verification_codes" USING btree ("sent_at");--> statement-breakpoint
CREATE INDEX "phone_verification_codes_client_ip_sent_at_idx" ON "phone_verification_codes" USING btree ("client_ip","sent_at");--> statement-breakpoint
CREATE INDEX "phone_verification_refused_sends_attempted_at_idx" ON "phone_verification_refused_sends" USING btree ("attempted_at");--> statement-breakpoint
CREATE INDEX "positions_market_id_settled_idx" ON "positions" USING btree ("market_id","settled");--> statement-breakpoint
CREATE INDEX "post_comment_revisions_comment_id_id_idx" ON "post_comment_revisions" USING btree ("comment_id","id");--> statement-breakpoint
CREATE INDEX "post_comment_revisions_replaced_at_idx" ON "post_comment_revisions" USING btree ("replaced_at");--> statement-breakpoint
CREATE INDEX "post_comments_unpurged_deleted_at_idx" ON "post_comments" USING btree ("deleted_at") WHERE "post_comments"."deleted_at" IS NOT NULL AND "post_comments"."purged_at" IS NULL;--> statement-breakpoint
CREATE INDEX "post_comments_unpurged_hidden_at_idx" ON "post_comments" USING btree ("hidden_at") WHERE "post_comments"."hidden_at" IS NOT NULL AND "post_comments"."deleted_at" IS NULL AND "post_comments"."purged_at" IS NULL;--> statement-breakpoint
CREATE INDEX "post_comments_live_post_id_created_at_id_idx" ON "post_comments" USING btree ("post_id","created_at","id") WHERE "post_comments"."parent_id" IS NULL AND "post_comments"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "post_comments_live_post_id_parent_created_at_parent_id_idx" ON "post_comments" USING btree ("post_id","parent_created_at","parent_id") WHERE "post_comments"."parent_id" IS NOT NULL AND "post_comments"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "post_comments_live_parent_id_created_at_id_idx" ON "post_comments" USING btree ("parent_id","created_at","id") WHERE "post_comments"."parent_id" IS NOT NULL AND "post_comments"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "post_comments_author_id_created_at_idx" ON "post_comments" USING btree ("author_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "post_revisions_post_id_id_idx" ON "post_revisions" USING btree ("post_id","id");--> statement-breakpoint
CREATE INDEX "post_revisions_replaced_at_idx" ON "post_revisions" USING btree ("replaced_at");--> statement-breakpoint
CREATE INDEX "posts_unpurged_deleted_at_idx" ON "posts" USING btree ("deleted_at") WHERE "posts"."deleted_at" IS NOT NULL AND "posts"."purged_at" IS NULL;--> statement-breakpoint
CREATE INDEX "posts_unpurged_hidden_at_idx" ON "posts" USING btree ("hidden_at") WHERE "posts"."hidden_at" IS NOT NULL AND "posts"."deleted_at" IS NULL AND "posts"."purged_at" IS NULL;--> statement-breakpoint
CREATE INDEX "posts_listed_created_at_id_idx" ON "posts" USING btree ("created_at" desc,"id" desc) WHERE "posts"."deleted_at" IS NULL AND "posts"."hidden_at" IS NULL;--> statement-breakpoint
CREATE INDEX "posts_market_id_created_at_id_idx" ON "posts" USING btree ("market_id","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "posts_author_id_created_at_idx" ON "posts" USING btree ("author_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "posts_search_text_trgm_idx" ON "posts" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE UNIQUE INDEX "profiles_nickname_lower_unique" ON "profiles" USING btree (lower("nickname"));--> statement-breakpoint
CREATE INDEX "profiles_created_at_user_id_idx" ON "profiles" USING btree ("created_at" desc,"user_id" desc);--> statement-breakpoint
CREATE INDEX "profiles_closed_at_idx" ON "profiles" USING btree ("closed_at") WHERE "profiles"."closed_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "regrants_user_id_created_at_idx" ON "regrants" USING btree ("user_id","created_at" desc);--> statement-breakpoint
CREATE INDEX "regrants_created_at_id_idx" ON "regrants" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "retention_purges_ran_at_id_idx" ON "retention_purges" USING btree ("ran_at" desc,"id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "start_grant_numbers_phone_hash_live_idx" ON "start_grant_numbers" USING btree ("phone_hash") WHERE "start_grant_numbers"."released_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "start_grant_numbers_grant_id_source_grant_idx" ON "start_grant_numbers" USING btree ("grant_id") WHERE "start_grant_numbers"."source" = 'grant';--> statement-breakpoint
CREATE INDEX "start_grants_pending_created_at_idx" ON "start_grants" USING btree ("created_at") WHERE "start_grants"."granted_at" IS NULL AND "start_grants"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "market_tags_tag_id_market_id_idx" ON "market_tags" USING btree ("tag_id","market_id");--> statement-breakpoint
CREATE INDEX "theme_markets_market_id_idx" ON "theme_markets" USING btree ("market_id");--> statement-breakpoint
CREATE UNIQUE INDEX "theme_markets_representative_unique" ON "theme_markets" USING btree ("market_id") WHERE "theme_markets"."representative_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "theme_notices_theme_id_created_at_id_idx" ON "theme_notices" USING btree ("theme_id","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "themes_published_end_date_idx" ON "themes" USING btree ("end_date","start_date") WHERE "themes"."published_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "themes_created_at_id_idx" ON "themes" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "themes_featured_position_unique" ON "themes" USING btree ("featured_position") WHERE "themes"."featured_position" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "market_watch_events_market_id_id_idx" ON "market_watch_events" USING btree ("market_id","id");--> statement-breakpoint
CREATE INDEX "market_watch_events_user_id_id_idx" ON "market_watch_events" USING btree ("user_id","id");--> statement-breakpoint
CREATE INDEX "market_watches_user_id_watched_at_market_id_idx" ON "market_watches" USING btree ("user_id","watched_at" desc,"market_id" desc);--> statement-breakpoint
CREATE INDEX "market_watches_market_id_idx" ON "market_watches" USING btree ("market_id");--> statement-breakpoint
CREATE INDEX "market_watches_price_alert_market_id_user_id_idx" ON "market_watches" USING btree ("market_id","user_id") WHERE "market_watches"."price_alert";--> statement-breakpoint
CREATE INDEX "write_limit_events_phone_hash_action_created_at_idx" ON "write_limit_events" USING btree ("phone_hash","action","created_at");--> statement-breakpoint
CREATE INDEX "position_settlements_user_id_settled_at_idx" ON "position_settlements" USING btree ("user_id","settled_at" desc,"market_id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliation_holds_target_active_uidx" ON "reconciliation_holds" USING btree ("target_key") WHERE "reconciliation_holds"."recovered_at" IS NULL;--> statement-breakpoint
CREATE INDEX "reconciliation_holds_market_id_idx" ON "reconciliation_holds" USING btree ("market_id") WHERE "reconciliation_holds"."market_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "reconciliation_results_target_latest_idx" ON "reconciliation_results" USING btree ("target_key","id" desc);--> statement-breakpoint
CREATE INDEX "reconciliation_results_checked_idx" ON "reconciliation_results" USING btree ("checked_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "reconciliation_results_failed_idx" ON "reconciliation_results" USING btree ("checked_at" desc,"id" desc) WHERE NOT "reconciliation_results"."passed";--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliation_corrections_approval_unique" ON "reconciliation_corrections" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliation_corrections_event_unique" ON "reconciliation_corrections" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reconciliation_corrections_ledger_unique" ON "reconciliation_corrections" USING btree ("ledger_entry_id");--> statement-breakpoint
CREATE INDEX "reconciliation_corrections_user_event_idx" ON "reconciliation_corrections" USING btree ("user_id","event_id");--> statement-breakpoint
CREATE INDEX "reconciliation_corrections_user_created_idx" ON "reconciliation_corrections" USING btree ("user_id","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "reconciliation_corrections_account_idx" ON "reconciliation_corrections" USING btree ("account_id","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "liquidity_preset_name_unique" ON "liquidity_preset_versions" USING btree (lower("name")) WHERE "liquidity_preset_versions"."version" = 1;--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_allocations_approval_unique" ON "market_maker_allocations" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_allocations_ledger_unique" ON "market_maker_allocations" USING btree ("ledger_entry_id");--> statement-breakpoint
CREATE INDEX "market_maker_renewal_checks_txid_idx" ON "market_maker_renewal_checks" USING btree ("applied_txid");--> statement-breakpoint
CREATE INDEX "market_maker_runs_market_created_idx" ON "market_maker_runs" USING btree ("market_id","finished_at","id");--> statement-breakpoint
CREATE INDEX "market_maker_runtime_due_idx" ON "market_maker_runtime" USING btree ("last_attempt_at","market_id");--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_issuances_ledger_unique" ON "treasury_issuances" USING btree ("ledger_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "treasury_issuances_request_unique" ON "treasury_issuances" USING btree ("issued_by","request_id");--> statement-breakpoint
CREATE INDEX "treasury_issuances_created_idx" ON "treasury_issuances" USING btree ("created_at","approval_id");--> statement-breakpoint
CREATE INDEX "market_maker_protection_market_idx" ON "market_maker_protection_events" USING btree ("market_id","id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_protection_trial_action_unique" ON "market_maker_protection_events" USING btree ("trial_action_id");--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_recalls_ledger_unique" ON "market_maker_recalls" USING btree ("ledger_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_controls_generation_unique" ON "market_maker_controls" USING btree ("market_id","after_control_generation");--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_controls_ledger_unique" ON "market_maker_controls" USING btree ("ledger_entry_id");--> statement-breakpoint
CREATE INDEX "market_maker_controls_history_idx" ON "market_maker_controls" USING btree ("market_id","performed_at","approval_id");--> statement-breakpoint
CREATE INDEX "market_maker_supply_intervals_market_started_idx" ON "market_maker_supply_intervals" USING btree ("market_id","started_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_supply_intervals_market_txid_idx" ON "market_maker_supply_intervals" USING btree ("market_id","applied_txid");--> statement-breakpoint
CREATE UNIQUE INDEX "fill_classifications_approval_unique" ON "fill_classifications" USING btree ("approval_id");--> statement-breakpoint
CREATE INDEX "fill_classifications_fill_revision_idx" ON "fill_classifications" USING btree ("fill_id","revision" desc);--> statement-breakpoint
CREATE INDEX "fill_classifications_market_revision_idx" ON "fill_classifications" USING btree ("market_id","revision" desc);--> statement-breakpoint
CREATE INDEX "admin_alert_deliveries_due_idx" ON "admin_alert_deliveries" USING btree ("next_attempt_at","id") WHERE "admin_alert_deliveries"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "admin_alert_deliveries_sending_idx" ON "admin_alert_deliveries" USING btree ("claimed_at") WHERE "admin_alert_deliveries"."status" = 'sending';--> statement-breakpoint
CREATE INDEX "admin_alert_deliveries_claimed_at_idx" ON "admin_alert_deliveries" USING btree ("claimed_at") WHERE "admin_alert_deliveries"."claimed_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "admin_alerts_created_at_id_idx" ON "admin_alerts" USING btree ("created_at" desc,"id" desc);--> statement-breakpoint
CREATE UNIQUE INDEX "allowed_sources_feed_url_key" ON "allowed_sources" USING btree ("feed_url");--> statement-breakpoint
CREATE UNIQUE INDEX "allowed_sources_domain_no_feed_key" ON "allowed_sources" USING btree ("domain") WHERE "allowed_sources"."feed_url" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "allowed_sources_one_wire_on" ON "allowed_sources" USING btree ("kind") WHERE "allowed_sources"."kind" = 'wire' AND "allowed_sources"."enabled";--> statement-breakpoint
CREATE UNIQUE INDEX "interest_keywords_keyword_key" ON "interest_keywords" USING btree (lower("keyword"));--> statement-breakpoint
CREATE INDEX "claude_runs_spend_idx" ON "claude_runs" USING btree ("fake","started_at") WHERE "claude_runs"."reserved_usd_e_7" > 0;--> statement-breakpoint
CREATE INDEX "claude_runs_item_idx" ON "claude_runs" USING btree ("item_id","started_at","id") WHERE "claude_runs"."item_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "claude_runs_item_running_idx" ON "claude_runs" USING btree ("item_id") WHERE "claude_runs"."status" = 'running';--> statement-breakpoint
CREATE INDEX "claude_runs_finished_idx" ON "claude_runs" USING btree ("fake","finished_at") WHERE "claude_runs"."reserved_usd_e_7" > 0 and "claude_runs"."finished_at" is not null;--> statement-breakpoint
CREATE INDEX "claude_runs_draft_idx" ON "claude_runs" USING btree ("fake","started_at","id") WHERE "claude_runs"."kind" = 'draft';--> statement-breakpoint
CREATE UNIQUE INDEX "claude_outages_open_idx" ON "claude_outages" USING btree ("fake") WHERE "claude_outages"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "collected_items_source_idx" ON "collected_items" USING btree ("source_id","collected_at" desc);--> statement-breakpoint
CREATE INDEX "collected_items_fingerprint_idx" ON "collected_items" USING btree ("fingerprint");--> statement-breakpoint
CREATE INDEX "collected_items_published_idx" ON "collected_items" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "collection_observations_item_idx" ON "collection_observations" USING btree ("item_id");--> statement-breakpoint
CREATE INDEX "collection_runs_source_idx" ON "collection_runs" USING btree ("source_id","created_at" desc,"id" desc);--> statement-breakpoint
CREATE INDEX "calendar_event_admins_admin_idx" ON "calendar_event_admins" USING btree ("admin_id","event_id");--> statement-breakpoint
CREATE INDEX "calendar_event_sources_source_idx" ON "calendar_event_sources" USING btree ("source_id","event_id");--> statement-breakpoint
CREATE INDEX "calendar_events_window_idx" ON "calendar_events" USING btree ("starts_at","id") WHERE "calendar_events"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "issue_evidence_group_idx" ON "issue_evidence" USING btree ("issue_id","item_id");--> statement-breakpoint
CREATE INDEX "issue_stage_latest_idx" ON "issue_stage_decisions" USING btree ("issue_id","sequence");--> statement-breakpoint
CREATE INDEX "urgent_issue_admin_idx" ON "urgent_issue_requests" USING btree ("admin_id","created_at");--> statement-breakpoint
CREATE INDEX "urgent_issue_deferred_idx" ON "urgent_issue_requests" USING btree ("deferred_item_id") WHERE "urgent_issue_requests"."deferred_item_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "urgent_issue_expiry_idx" ON "urgent_issue_requests" USING btree ("created_at") WHERE "urgent_issue_requests"."finished_at" IS NULL;--> statement-breakpoint
CREATE INDEX "urgent_issue_results_issue_idx" ON "urgent_issue_results" USING btree ("issue_id");--> statement-breakpoint
CREATE INDEX "draft_reviews_due_idx" ON "draft_reviews" USING btree ("next_alert_at","market_id") WHERE "draft_reviews"."next_alert_at" is not null;--> statement-breakpoint
CREATE INDEX "draft_reviews_entry_idx" ON "draft_reviews" USING btree ("entered_at","market_id");--> statement-breakpoint
CREATE INDEX "series_theme_idx" ON "series" USING btree ("theme_id","id");--> statement-breakpoint
CREATE INDEX "series_occurrence_open_idx" ON "series_occurrences" USING btree ("scheduled_open_at","id");--> statement-breakpoint
CREATE INDEX "series_schedule_occurrence_idx" ON "series_schedule_results" USING btree ("occurrence_id");--> statement-breakpoint
CREATE INDEX "series_schedule_slot_idx" ON "series_schedule_runs" USING btree ("scheduled_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_draft_current_idx" ON "issue_draft_runs" USING btree ("issue_id") WHERE "issue_draft_runs"."market_id" is not null and "issue_draft_runs"."lifecycle" <> 'replaced';--> statement-breakpoint
CREATE INDEX "issue_draft_issue_idx" ON "issue_draft_runs" USING btree ("issue_id","generated_at");--> statement-breakpoint
CREATE INDEX "issue_draft_created_idx" ON "issue_draft_runs" USING btree ("generated_at");--> statement-breakpoint
CREATE INDEX "series_idea_plan_idx" ON "series_ideas" USING btree ("plan_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "series_plan_active_input_idx" ON "series_plan_approvals" USING btree ("kind","target_id") WHERE "series_plan_approvals"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "series_plan_created_idx" ON "series_plans" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "market_maker_trial_deadline_idx" ON "market_maker_trial_observations" USING btree ("deadline") WHERE "market_maker_trial_observations"."passed_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "market_maker_trial_expansion_idx" ON "market_maker_trial_observations" USING btree ("expansion_action_id");