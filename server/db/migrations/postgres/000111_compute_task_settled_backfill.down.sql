-- 回填的结算事实来自原本的终态行，不能安全还原为 NULL；只撤销一致性约束。
ALTER TABLE compute_tasks DROP CONSTRAINT IF EXISTS compute_task_terminal_settled_check;
