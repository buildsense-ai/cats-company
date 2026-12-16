CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_ecs_rentals_ops_confirmed
    ON ecs_rentals (confirmed_at DESC, id COLLATE "C" DESC) WHERE confirmed_at IS NOT NULL;
