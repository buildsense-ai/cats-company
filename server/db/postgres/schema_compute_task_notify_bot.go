package postgres

// migrateComputeTaskNotifyBot 记录「任务结束后该通知哪个 bot」。
//
// 回执原先只投给 caller_uid，而 caller 是**调用 MCP 的账号**（bot 运行时用用户
// 账号调工具），于是回执被推给用户的网页/客户端连接，真正要接着说话的 bot 进程
// 一条也收不到——线上两条回执因此各累计了 77 / 92 次投递尝试仍未送达。
//
// 通知目标是报价时定下的（报价不可变），确认时复制到任务行，结算时写进回执，
// 投递器据此先推 bot、再推 caller。0 表示没有 bot 身份（账号级调用），保持旧行为。
const migrateComputeTaskNotifyBot = `
ALTER TABLE compute_task_quotes
    ADD COLUMN IF NOT EXISTS notify_bot_uid BIGINT NOT NULL DEFAULT 0;
ALTER TABLE compute_tasks
    ADD COLUMN IF NOT EXISTS notify_bot_uid BIGINT NOT NULL DEFAULT 0;
ALTER TABLE compute_task_receipts
    ADD COLUMN IF NOT EXISTS notify_bot_uid BIGINT NOT NULL DEFAULT 0;
`
