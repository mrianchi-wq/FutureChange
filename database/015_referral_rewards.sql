-- FutureChange Stage F: direct referral attribution and verified-purchase reward ledger.
CREATE TABLE referral_codes (
  applicant_user_id uuid PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  referral_code text NOT NULL UNIQUE CHECK (referral_code ~ '^[A-Z0-9]{8,16}$'),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE referral_attributions (
  referred_user_id uuid PRIMARY KEY REFERENCES app_users(id) ON DELETE CASCADE,
  referrer_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  referral_code text NOT NULL REFERENCES referral_codes(referral_code) ON UPDATE CASCADE ON DELETE RESTRICT,
  attributed_at timestamptz NOT NULL DEFAULT now(),
  CHECK (referred_user_id <> referrer_user_id)
);
CREATE INDEX idx_referral_attributions_referrer ON referral_attributions(referrer_user_id,attributed_at DESC);
CREATE TABLE verified_subscription_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (length(provider) BETWEEN 2 AND 60),
  provider_subscription_id text NOT NULL,
  plan_code text NOT NULL CHECK (plan_code IN ('1_month','3_months','6_months','12_months')),
  status text NOT NULL CHECK (status IN ('active','past_due','canceled','expired')),
  current_period_start timestamptz NOT NULL,
  current_period_end timestamptz NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,provider_subscription_id),
  CHECK (current_period_end > current_period_start)
);
CREATE INDEX idx_verified_subscriptions_active ON verified_subscription_accounts(applicant_user_id,status,current_period_end DESC);
CREATE TABLE verified_subscription_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider text NOT NULL CHECK (length(provider) BETWEEN 2 AND 60),
  provider_event_id text NOT NULL,
  applicant_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
  provider_subscription_id text NOT NULL,
  plan_code text NOT NULL CHECK (plan_code IN ('1_month','3_months','6_months','12_months')),
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  currency char(3) NOT NULL,
  paid_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(provider,provider_event_id)
);
CREATE TABLE referral_reward_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  referred_user_id uuid NOT NULL REFERENCES app_users(id) ON DELETE RESTRICT,
  purchase_id uuid NOT NULL UNIQUE REFERENCES verified_subscription_purchases(id) ON DELETE RESTRICT,
  plan_code text NOT NULL CHECK (plan_code IN ('1_month','3_months','6_months','12_months')),
  reward_amount_paise bigint NOT NULL CHECK (reward_amount_paise IN (10000,20000,30000,50000)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','paid','reversed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  CHECK (referrer_user_id <> referred_user_id)
);
CREATE INDEX idx_referral_rewards_owner ON referral_reward_ledger(referrer_user_id,created_at DESC);
COMMENT ON TABLE referral_reward_ledger IS 'Direct referral reward ledger. Rewards are created only by a verified billing purchase processor after confirming the referrer was an active paying subscriber at purchase time.';
