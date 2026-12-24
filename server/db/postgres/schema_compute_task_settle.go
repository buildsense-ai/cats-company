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

// migrateComputeTaskSettledBackfill mirrors 000111: every terminal task that
// predates the settled_* columns still has a charged amount but no recorded
// settle facts. Backfill from the terminal row, then enforce that new terminal
// rows can never drift again.
const migrateComputeTaskSettledBackfill = `
UPDATE compute_tasks
SET settled_at = COALESCE(settled_at, updated_at),
    settled_units = COALESCE(settled_units, charged_units),
    settled_succeeded = COALESCE(settled_succeeded, state = 'completed')
WHERE state IN ('completed','failed')
  AND charged_units IS NOT NULL
  AND (settled_at IS NULL OR settled_units IS NULL OR settled_succeeded IS NULL);
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'compute_task_terminal_settled_check'
          AND conrelid = 'compute_tasks'::regclass
    ) THEN
        ALTER TABLE compute_tasks
            ADD CONSTRAINT compute_task_terminal_settled_check
            CHECK (
                state NOT IN ('completed','failed') OR (
                    charged_units IS NOT NULL
                    AND settled_at IS NOT NULL
                    AND settled_units IS NOT NULL
                    AND settled_succeeded IS NOT NULL
                    AND settled_units = charged_units
                )
            );
    END IF;
END $$;
`
