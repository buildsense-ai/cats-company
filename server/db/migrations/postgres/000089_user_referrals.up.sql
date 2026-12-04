CREATE TABLE IF NOT EXISTS user_referral_codes (
    code VARCHAR(24) PRIMARY KEY,
    inviter_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slot SMALLINT NOT NULL CHECK (slot BETWEEN 1 AND 5),
    invitee_uid BIGINT UNIQUE REFERENCES users(id) ON DELETE SET NULL,
    redeemed_at TIMESTAMPTZ,
    trial_expires_at TIMESTAMPTZ,
    onboarding_claimed_at TIMESTAMPTZ,
    reward_order_no VARCHAR(128) UNIQUE,
    reward_units BIGINT NOT NULL DEFAULT 0 CHECK (reward_units >= 0),
    UNIQUE (inviter_uid, slot),
    CHECK (inviter_uid <> invitee_uid)
);

ALTER TABLE commercial_orders ADD COLUMN IF NOT EXISTS plan_tier_snapshot INTEGER;
