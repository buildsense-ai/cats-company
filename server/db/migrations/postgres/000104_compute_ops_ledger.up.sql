CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_compute_ops_rental_ledger
    ON model_credit_ledger_events (split_part(request_id, ':', 2), uid)
    WHERE request_id LIKE 'ecs-rental:%';
