package postgres

// CreateSchema runs both the original DDL and the upgrade on existing installs.
const createECSRentalTables = createECSRentalBase + migrateECSReceiptRetry

const createECSRentalBase = `
CREATE TABLE IF NOT EXISTS ecs_rentals (
    id VARCHAR(64) PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
    uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    notify_bot_uid BIGINT NOT NULL CHECK (notify_bot_uid >= 0),
    max_units BIGINT NOT NULL CHECK (max_units > 0),
    charged_units BIGINT NOT NULL DEFAULT 0 CHECK (charged_units BETWEEN 0 AND max_units),
    machine_count INTEGER NOT NULL CHECK (machine_count BETWEEN 1 AND 32),
    release_mask BIGINT NOT NULL DEFAULT 0 CHECK (release_mask >= 0 AND release_mask < (1::bigint << machine_count)),
    created_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    confirmed_at TIMESTAMPTZ,
    state TEXT NOT NULL CHECK (state IN ('quoted','provisioning','active','releasing','awaiting_bill','settled','failed')),
    document JSONB NOT NULL CHECK (jsonb_typeof(document) = 'object'),
    next_at TIMESTAMPTZ,
    lease_id TEXT NOT NULL DEFAULT '',
    lease_expires_at TIMESTAMPTZ,
    CHECK ((state = 'quoted') = (confirmed_at IS NULL)),
    CHECK ((state IN ('provisioning','active','releasing','awaiting_bill')) = (next_at IS NOT NULL)),
    CHECK ((lease_id = '') = (lease_expires_at IS NULL)),
    CHECK (next_at IS NOT NULL OR lease_id = ''),
    CHECK (state IN ('settled','failed') OR charged_units = 0)
);
CREATE INDEX IF NOT EXISTS idx_ecs_rentals_claim
    ON ecs_rentals (next_at, id) WHERE next_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ecs_rentals_uid ON ecs_rentals (uid);
CREATE UNIQUE INDEX IF NOT EXISTS uk_ecs_rentals_lease_id
    ON ecs_rentals (lease_id) WHERE lease_id <> '';

CREATE TABLE IF NOT EXISTS ecs_rental_receipts (
    receipt_id TEXT PRIMARY KEY CHECK (receipt_id <> ''),
    rental_id VARCHAR(64) NOT NULL REFERENCES ecs_rentals(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    payload_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    delivered_at TIMESTAMPTZ,
    delivery_attempts INTEGER NOT NULL DEFAULT 0 CHECK (delivery_attempts >= 0)
);
CREATE INDEX IF NOT EXISTS idx_ecs_rental_receipts_rental_id ON ecs_rental_receipts (rental_id);
CREATE INDEX IF NOT EXISTS idx_ecs_rental_receipts_pending
    ON ecs_rental_receipts (created_at, receipt_id) WHERE delivered_at IS NULL;

CREATE OR REPLACE FUNCTION guard_unfinished_ecs_rental_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.next_at IS NOT NULL THEN
        RAISE EXCEPTION 'ECS rental must settle before deletion';
    END IF;
    RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS guard_unfinished_ecs_rental_delete ON ecs_rentals;
CREATE TRIGGER guard_unfinished_ecs_rental_delete BEFORE DELETE ON ecs_rentals
FOR EACH ROW EXECUTE FUNCTION guard_unfinished_ecs_rental_delete();
`

// Mirrors 000105_ecs_receipt_retry.up.sql.
const migrateECSReceiptRetry = `
ALTER TABLE ecs_rental_receipts
    ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS suppressed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_ecs_receipts_new
    ON ecs_rental_receipts (created_at, receipt_id)
    WHERE delivered_at IS NULL AND suppressed_at IS NULL AND delivery_attempts = 0;
CREATE INDEX IF NOT EXISTS idx_ecs_receipts_retry
    ON ecs_rental_receipts (COALESCE(next_attempt_at, created_at), receipt_id)
    WHERE delivered_at IS NULL AND suppressed_at IS NULL AND delivery_attempts > 0;

-- Unknown legacy timestamps (including Go's zero time) are not proof of expiry.
CREATE OR REPLACE FUNCTION ecs_receipt_timestamp(value_text text) RETURNS timestamptz
LANGUAGE plpgsql STABLE STRICT AS $$
BEGIN
    IF value_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$' THEN
        RETURN NULL;
    END IF;
    RETURN NULLIF(value_text::timestamptz, '0001-01-01T00:00:00Z'::timestamptz);
EXCEPTION WHEN data_exception THEN
    RETURN NULL;
END;
$$;
`
