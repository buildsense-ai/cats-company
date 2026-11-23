-- 000064_artifact_app_metadata_owner (up, MySQL)
-- artifact 元数据归属从 bot（agent_uid）改成用户（owner_uid）：
--   owner_uid = 用户账号，权限判定与元数据存取都按它；
--   agent_uid = 首次发布者，只做溯源，之后不再改写（D2/§9.5）。
--
-- 回填公式：owner_uid = COALESCE(bot_config.owner_id, agent_uid)。
-- agent_uid 是 bot 账号，它的所有者就是 GetBotOwner 读的 bot_config.owner_id；
-- bot_config 里没有对应行的历史 agent 回退到首次发布者，不猜。
--
-- 幂等性说明：MySQL 没有 migration 执行通道（scripts/db-migrate.sh 只支持
-- PostgreSQL，也没有 migration 版本表），本文件是启动 DDL 的镜像记录，实际执行在
-- schema.go：加列、回填、索引三条顺序一致，重复列/索引错误按 1060/1061 忽略。
ALTER TABLE artifact_app_metadata ADD COLUMN owner_uid BIGINT NOT NULL DEFAULT 0;

UPDATE artifact_app_metadata m
LEFT JOIN bot_config c ON c.user_id = m.agent_uid
SET m.owner_uid = COALESCE(c.owner_id, m.agent_uid)
WHERE m.owner_uid = 0;

CREATE INDEX idx_artifact_app_metadata_owner ON artifact_app_metadata (owner_uid);

-- 人工核对清单（只读，不在本迁移中自动改写）：
-- 迁移不自行在 owner_uid 与 creator_uid 之间二选一。下面这条查询列出两者不一致
-- 的条目，供人工确认归属。典型来源：bot 换过所有者（owner 按当前 bot_config
-- 回填），或好友在别人的 bot 上触发发布（§9.3，owner=bot 所有者、creator=好友）。
-- SELECT app_id, agent_uid, owner_uid, creator_uid
-- FROM artifact_app_metadata
-- WHERE owner_uid <> creator_uid;
