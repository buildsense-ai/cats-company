ALTER TABLE compute_task_receipts DROP COLUMN IF EXISTS notify_bot_uid;
ALTER TABLE compute_tasks DROP COLUMN IF EXISTS notify_bot_uid;
ALTER TABLE compute_task_quotes DROP COLUMN IF EXISTS notify_bot_uid;
