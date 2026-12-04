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
CREATE INDEX IF NOT EXISTS idx_beta_ops_events_observed_time ON beta_ops_events(occurred_at);
CREATE INDEX IF NOT EXISTS idx_beta_ops_events_observed_user ON beta_ops_events(uid, occurred_at);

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
ALTER TABLE beta_ops_snapshots ADD COLUMN IF NOT EXISTS observed_from TIMESTAMPTZ;

-- One heartbeat per ten-minute slot, recorded by a successful live refresh.
CREATE TABLE IF NOT EXISTS beta_ops_observation_slots (
    start_day DATE NOT NULL,
    slot_at TIMESTAMPTZ NOT NULL,
    CHECK (slot_at = date_bin(INTERVAL '10 minutes', slot_at, TIMESTAMPTZ '2000-01-01 00:00:00+00')),
    PRIMARY KEY (start_day, slot_at)
);

-- Facts carry only analytic identities and values. Native rows can disappear.
CREATE TABLE IF NOT EXISTS beta_ops_recoveries (
    lifecycle_id BIGINT PRIMARY KEY,
    uid BIGINT NOT NULL,
    worker_uid BIGINT NOT NULL,
    event_at TIMESTAMPTZ NOT NULL,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp(),
    contribution JSONB NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_beta_ops_recoveries_time ON beta_ops_recoveries(event_at, lifecycle_id);
CREATE INDEX IF NOT EXISTS idx_beta_ops_lifecycle_deleted ON cloud_worker_lifecycles(deleted_at, id)
    WHERE state = 'deleted' AND deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_beta_ops_invite_issuer ON commercial_invite_codes(created_by_uid)
    WHERE created_by_uid IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_beta_ops_invite_redemption ON commercial_entitlements(lower(source_ref))
    WHERE source = 'invite';

CREATE TABLE IF NOT EXISTS beta_ops_inactive (
    start_day DATE NOT NULL,
    uid BIGINT NOT NULL,
    event_at TIMESTAMPTZ NOT NULL,
    contribution JSONB NOT NULL,
    PRIMARY KEY (start_day, uid, event_at)
);

-- The commercial upsert can change created_by_uid. Preserve its value on
-- creation, or just before an unchanged legacy code's creator is edited.
CREATE TABLE IF NOT EXISTS beta_ops_admin_issuers (
    code_id BIGINT PRIMARY KEY,
    issuer_uid BIGINT
);
CREATE INDEX IF NOT EXISTS idx_beta_ops_admin_issuers_uid ON beta_ops_admin_issuers(issuer_uid);

CREATE OR REPLACE VIEW beta_ops_admin_codes AS
    SELECT c.id, c.code, c.created_at, i.issuer_uid
    FROM beta_ops_admin_issuers i JOIN commercial_invite_codes c ON c.id = i.code_id
    UNION ALL
    SELECT c.id, c.code, c.created_at, c.created_by_uid
    FROM commercial_invite_codes c WHERE c.created_at = c.updated_at
      AND NOT EXISTS (SELECT 1 FROM beta_ops_admin_issuers i WHERE i.code_id = c.id)
    UNION ALL
    SELECT c.id, c.code, c.created_at, NULL::bigint
    FROM commercial_invite_codes c WHERE c.created_at <> c.updated_at
      AND NOT EXISTS (SELECT 1 FROM beta_ops_admin_issuers i WHERE i.code_id = c.id);

CREATE OR REPLACE FUNCTION beta_ops_capture_admin_issuer() RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO beta_ops_admin_issuers (code_id, issuer_uid) VALUES (NEW.id, NEW.created_by_uid)
        ON CONFLICT (code_id) DO NOTHING;
    ELSIF OLD.created_at = OLD.updated_at THEN
        INSERT INTO beta_ops_admin_issuers (code_id, issuer_uid) VALUES (OLD.id, OLD.created_by_uid)
        ON CONFLICT (code_id) DO NOTHING;
    END IF;
    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'beta ops admin issuer capture failed (SQLSTATE %)', SQLSTATE;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER beta_ops_capture_admin_issuer
    AFTER INSERT OR UPDATE OF created_by_uid ON commercial_invite_codes
    FOR EACH ROW EXECUTE FUNCTION beta_ops_capture_admin_issuer();

CREATE OR REPLACE FUNCTION beta_ops_contribution(subject_uid BIGINT, cutoff TIMESTAMPTZ, on_transition BOOLEAN)
RETURNS JSONB LANGUAGE SQL STABLE SET search_path FROM CURRENT AS $$
    SELECT jsonb_build_object(
        'paid_fen', COALESCE((
            SELECT sum(o.amount_fen) FROM commercial_orders o
            WHERE o.uid = subject_uid AND o.channel = 'alipay_page' AND o.currency = 'CNY' AND o.amount_fen > 0
              AND o.status IN ('fulfilled', 'refunding', 'refunded') AND o.paid_at <= cutoff AND o.fulfilled_at <= cutoff
        ), 0),
        'invites', (
            SELECT count(DISTINCT i.uid) FROM (
                SELECT c.invitee_uid AS uid, c.redeemed_at AS activated_at, c.created_at
                FROM user_referral_codes c WHERE c.inviter_uid = subject_uid
                UNION ALL
                SELECT e.uid, e.starts_at, c.created_at
                FROM beta_ops_admin_codes c JOIN commercial_entitlements e ON lower(e.source_ref) = lower(c.code)
                WHERE c.issuer_uid = subject_uid AND e.source = 'invite' AND e.source_ref <> ('user-referral:' || e.uid::text)
                  AND NOT EXISTS (SELECT 1 FROM commercial_invite_codes other WHERE lower(other.code) = lower(c.code) AND other.id <> c.id)
            ) i JOIN users invitee ON invitee.id = i.uid AND invitee.account_type = 'human'
            JOIN users inviter ON inviter.id = subject_uid AND inviter.account_type = 'human'
            WHERE i.uid <> subject_uid AND i.activated_at <= cutoff
              AND invitee.created_at <= i.activated_at AND inviter.created_at < i.activated_at
              AND (i.created_at IS NULL OR i.created_at BETWEEN inviter.created_at AND i.activated_at)
        ),
        'artifacts', (
            SELECT count(*) FROM beta_ops_events e
            WHERE e.uid = subject_uid AND e.kind = 'artifact_publish' AND e.occurred_at <= cutoff
        ),
        'contribution_coverage', jsonb_build_object('invites', 'partial', 'artifacts', 'partial',
            'payments', CASE WHEN on_transition THEN 'ready' ELSE 'partial' END)
    );
$$;

CREATE OR REPLACE FUNCTION beta_ops_capture_recovery() RETURNS TRIGGER LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        IF OLD.state = 'deleted' AND OLD.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM beta_ops_settings WHERE installed_at <= NEW.deleted_at) THEN
        INSERT INTO beta_ops_recoveries(lifecycle_id, uid, worker_uid, event_at, contribution)
        VALUES (NEW.id, NEW.owner_uid, NEW.worker_uid, NEW.deleted_at,
            beta_ops_contribution(NEW.owner_uid, NEW.deleted_at, TRUE))
        ON CONFLICT (lifecycle_id) DO NOTHING;
    END IF;
    RETURN NEW;
EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'beta ops recovery capture failed (SQLSTATE %)', SQLSTATE;
    RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER beta_ops_capture_recovery
    AFTER INSERT OR UPDATE OF state, deleted_at ON cloud_worker_lifecycles
    FOR EACH ROW WHEN (NEW.state = 'deleted' AND NEW.deleted_at IS NOT NULL)
    EXECUTE FUNCTION beta_ops_capture_recovery();
CREATE TABLE IF NOT EXISTS beta_ops_rows (
    start_day DATE NOT NULL REFERENCES beta_ops_snapshots(start_day) ON DELETE CASCADE,
    section TEXT NOT NULL,
    sort_key TEXT NOT NULL,
    filter_key TEXT NOT NULL,
    data JSONB NOT NULL,
    PRIMARY KEY (start_day, section, sort_key)
);
CREATE INDEX IF NOT EXISTS idx_beta_ops_rows_filter ON beta_ops_rows(start_day, section, filter_key, sort_key);

-- Planning allocation for one light shared-worker seat. The baseline is from
-- Packing's 8C16G + disk model: CNY 287 / 20 seats per 30-day month.
CREATE TABLE IF NOT EXISTS beta_ops_trial_seat_rates (
    effective_day DATE PRIMARY KEY,
    monthly_seat_fen INTEGER NOT NULL CHECK (monthly_seat_fen > 0)
);
INSERT INTO beta_ops_trial_seat_rates (effective_day, monthly_seat_fen)
VALUES ('2026-10-21', 1435) ON CONFLICT (effective_day) DO NOTHING;

CREATE TABLE IF NOT EXISTS beta_ops_trial_machine_allocations (
    credit_id BIGINT PRIMARY KEY,
    uid BIGINT NOT NULL,
    grant_day DATE NOT NULL,
    channel TEXT NOT NULL CHECK (channel IN ('admin', 'referral')),
    rate_day DATE,
    machine_milli_cny BIGINT,
    CHECK ((rate_day IS NULL) = (machine_milli_cny IS NULL)),
    CHECK (rate_day <= grant_day AND machine_milli_cny > 0)
);
CREATE INDEX IF NOT EXISTS idx_beta_ops_trial_machine_day ON beta_ops_trial_machine_allocations(grant_day);
`
