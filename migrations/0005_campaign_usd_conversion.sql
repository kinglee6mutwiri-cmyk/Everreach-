-- Preserve original campaign amounts and store their USD equivalents.
-- fx_rate_to_usd means: 1 unit of campaign currency = this many USD.

ALTER TABLE campaigns
ADD COLUMN total_budget_usd_minor INTEGER
CHECK (total_budget_usd_minor IS NULL OR total_budget_usd_minor > 0);

ALTER TABLE campaigns
ADD COLUMN reward_per_completion_usd_minor INTEGER
CHECK (reward_per_completion_usd_minor IS NULL OR reward_per_completion_usd_minor > 0);

ALTER TABLE campaigns
ADD COLUMN platform_fee_usd_minor INTEGER
CHECK (platform_fee_usd_minor IS NULL OR platform_fee_usd_minor >= 0);

ALTER TABLE campaigns
ADD COLUMN fx_rate_to_usd TEXT;

ALTER TABLE campaigns
ADD COLUMN fx_provider TEXT;

ALTER TABLE campaigns
ADD COLUMN fx_rate_timestamp TEXT;

-- Store each approved participant reward in USD as well as its
-- original campaign currency amount.
ALTER TABLE campaign_rewards
ADD COLUMN amount_usd_minor INTEGER
CHECK (amount_usd_minor IS NULL OR amount_usd_minor > 0);

ALTER TABLE campaign_rewards
ADD COLUMN fx_rate_to_usd TEXT;

ALTER TABLE campaign_rewards
ADD COLUMN fx_provider TEXT;

ALTER TABLE campaign_rewards
ADD COLUMN fx_rate_timestamp TEXT;
