-- 算力任务两阶段回执：settle 先发 settled，finish/expire 再发 final。
-- 一个 quote 允许每个事件最多一份回执；旧行统一回填为 settled。
ALTER TABLE compute_task_receipts ADD COLUMN IF NOT EXISTS event VARCHAR(16) NOT NULL DEFAULT 'settled';
ALTER TABLE compute_task_receipts DROP CONSTRAINT IF EXISTS compute_task_receipts_quote_id_key;
ALTER TABLE compute_task_receipts DROP CONSTRAINT IF EXISTS compute_task_receipts_event_check;
ALTER TABLE compute_task_receipts ADD CONSTRAINT compute_task_receipts_event_check CHECK (event IN ('settled', 'final'));
CREATE UNIQUE INDEX IF NOT EXISTS uk_compute_task_receipts_quote_event ON compute_task_receipts (quote_id, event);
