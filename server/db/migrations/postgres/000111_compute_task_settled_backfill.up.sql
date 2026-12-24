-- 算力任务历史终态行回填结算事实，并约束终态行必须同时具备
-- settled_at / settled_units / settled_succeeded 且 settled_units = charged_units。
-- 钱仍以 model_credit_ledger_events 为准；本迁移只补齐任务行缺失的结算快照。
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
