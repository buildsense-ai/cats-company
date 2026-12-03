-- 000088: 回执投递目标。
--
-- 算力回执原先只投给 caller_uid，但 caller 是调用 MCP 的账号（bot 运行时用用户账号
-- 调工具），所以回执被推给用户的网页连接，真正要接着说话的 bot 进程收不到。
-- 通知目标在报价时确定（报价不可变），确认时复制到任务行，结算时写进回执。
ALTER TABLE compute_task_quotes
    ADD COLUMN IF NOT EXISTS notify_bot_uid BIGINT NOT NULL DEFAULT 0;
ALTER TABLE compute_tasks
    ADD COLUMN IF NOT EXISTS notify_bot_uid BIGINT NOT NULL DEFAULT 0;
ALTER TABLE compute_task_receipts
    ADD COLUMN IF NOT EXISTS notify_bot_uid BIGINT NOT NULL DEFAULT 0;
