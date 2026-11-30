-- 算力任务提前结算（migration 000087）。
-- 作业一结束就结算并写回执，节点回收在后台继续；新增三列记录结算事实，
-- 终态只记录 state/charged_units，不再重复结算。
ALTER TABLE compute_tasks
    ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;
ALTER TABLE compute_tasks
    ADD COLUMN IF NOT EXISTS settled_units BIGINT;
ALTER TABLE compute_tasks
    ADD COLUMN IF NOT EXISTS settled_succeeded BOOLEAN;
