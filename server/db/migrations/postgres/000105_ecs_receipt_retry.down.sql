DROP FUNCTION IF EXISTS ecs_receipt_timestamp(text);
DROP INDEX IF EXISTS idx_ecs_receipts_retry;
DROP INDEX IF EXISTS idx_ecs_receipts_new;
ALTER TABLE ecs_rental_receipts
    DROP COLUMN IF EXISTS next_attempt_at,
    DROP COLUMN IF EXISTS suppressed_at;
