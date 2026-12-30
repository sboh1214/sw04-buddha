-- Rows the service itself relies on, not sample data (`pnpm db:seed` writes that).
-- The 'standard' liquidity preset follows the release settings' defaults from the first version on.
SELECT sync_liquidity_standard();
