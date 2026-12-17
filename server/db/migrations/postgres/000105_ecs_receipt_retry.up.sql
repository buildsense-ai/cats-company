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
