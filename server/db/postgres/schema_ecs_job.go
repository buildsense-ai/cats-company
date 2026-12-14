package postgres

// createECSJobs mirrors migration 000101 for CreateSchema.
const createECSJobs = `
CREATE TABLE IF NOT EXISTS ecs_jobs (
    rental_id VARCHAR(64) NOT NULL REFERENCES ecs_rentals(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL CHECK (job_id <> ''),
    machine_index INTEGER NOT NULL CHECK (machine_index BETWEEN 0 AND 31),
    document JSONB NOT NULL CHECK (jsonb_typeof(document) = 'object'),
    next_at TIMESTAMPTZ,
    lease_id TEXT NOT NULL DEFAULT '',
    lease_expires_at TIMESTAMPTZ,
    PRIMARY KEY (rental_id, job_id),
    CHECK ((lease_id = '') = (lease_expires_at IS NULL)),
    CHECK (next_at IS NOT NULL OR lease_id = '')
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_ecs_jobs_active_machine
    ON ecs_jobs (rental_id, machine_index) WHERE next_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ecs_jobs_claim
    ON ecs_jobs (next_at, rental_id, job_id) WHERE next_at IS NOT NULL;
`
