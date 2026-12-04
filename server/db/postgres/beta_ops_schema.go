package postgres

const createBetaOpsSchema = `
-- Existing referral creation times are unknown. Only future inserts get a timestamp.
DO $$ BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'user_referral_codes'::regclass AND attname = 'created_at'
          AND attnum > 0 AND NOT attisdropped AND atthasdef
    ) THEN
        ALTER TABLE user_referral_codes ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ;
        ALTER TABLE user_referral_codes ALTER COLUMN created_at SET DEFAULT CURRENT_TIMESTAMP;
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS beta_ops_settings (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    code_salt UUID NOT NULL DEFAULT gen_random_uuid(),
    installed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO beta_ops_settings(singleton) VALUES (TRUE) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS beta_ops_events (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    kind TEXT NOT NULL,
    event_key BYTEA NOT NULL CHECK (octet_length(event_key) = 32),
    uid BIGINT NOT NULL CHECK (uid > 0),
    occurred_at TIMESTAMPTZ NOT NULL,
    surface TEXT NOT NULL,
    applied BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK ((kind IN ('view', 'click') AND surface IN ('apps', 'skills', 'artifact'))
        OR (kind IN ('chat', 'artifact_publish') AND surface = '')),
    UNIQUE (kind, uid, surface, event_key)
);
CREATE INDEX IF NOT EXISTS idx_beta_ops_events_pending ON beta_ops_events(id) WHERE NOT applied;
CREATE INDEX IF NOT EXISTS idx_beta_ops_events_user_time ON beta_ops_events(uid, kind, occurred_at) WHERE applied;

CREATE TABLE IF NOT EXISTS beta_ops_activity (
    day DATE NOT NULL,
    uid BIGINT NOT NULL,
    chats BIGINT NOT NULL,
    clicks BIGINT NOT NULL,
    apps_pv BIGINT NOT NULL,
    active_clicks BIGINT NOT NULL,
    skills_pv BIGINT NOT NULL,
    PRIMARY KEY (day, uid)
);

CREATE TABLE IF NOT EXISTS beta_ops_snapshots (
    start_day DATE PRIMARY KEY,
    end_day DATE NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL,
    coverage JSONB NOT NULL
);
CREATE TABLE IF NOT EXISTS beta_ops_rows (
    start_day DATE NOT NULL REFERENCES beta_ops_snapshots(start_day) ON DELETE CASCADE,
    section TEXT NOT NULL,
    sort_key TEXT NOT NULL,
    filter_key TEXT NOT NULL,
    data JSONB NOT NULL,
    PRIMARY KEY (start_day, section, sort_key)
);
CREATE INDEX IF NOT EXISTS idx_beta_ops_rows_filter ON beta_ops_rows(start_day, section, filter_key, sort_key);
`
