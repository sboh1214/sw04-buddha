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
