ALTER TABLE compute_tasks
    DROP COLUMN IF EXISTS settled_succeeded;
ALTER TABLE compute_tasks
    DROP COLUMN IF EXISTS settled_units;
ALTER TABLE compute_tasks
    DROP COLUMN IF EXISTS settled_at;
