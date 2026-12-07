package postgres

// migrateComputeTaskSettle upgrades existing compute_tasks tables so a task can
// be settled and receipted as soon as its Slurm job ends, while the worker still
// tears the nodes down. The terminal transition then only records state and
// charged_units and never settles twice.
const migrateComputeTaskSettle = `
ALTER TABLE compute_tasks
    ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;
ALTER TABLE compute_tasks
    ADD COLUMN IF NOT EXISTS settled_units BIGINT;
ALTER TABLE compute_tasks
    ADD COLUMN IF NOT EXISTS settled_succeeded BOOLEAN;
`
