-- 000100_artifact_app_metadata_owner (up)
-- 编号说明：这条迁移从 000081 起被主线占用了四次（000088、000090、000091），
-- 跳到 000100 留出余量；golang-migrate 只要求版本唯一，不要求连续。
-- artifact 元数据归属从 bot（agent_uid）改成用户（owner_uid）：
--   owner_uid = 用户账号，权限判定与元数据存取都按它；
--   agent_uid = 首次发布者，只做溯源，之后不再改写（D2/§9.5）。
--
-- 幂等：IF NOT EXISTS + 只回填 owner_uid = 0 的行，可在既有库上重复执行。
ALTER TABLE artifact_app_metadata
    ADD COLUMN IF NOT EXISTS owner_uid BIGINT NOT NULL DEFAULT 0;

-- 回填公式：owner_uid = COALESCE(bot_config.owner_id, agent_uid)。
-- agent_uid 是 bot 账号，它的所有者就是 GetBotOwner 读的 bot_config.owner_id；
-- bot_config 里没有对应行的历史 agent 回退到首次发布者，不猜。
UPDATE artifact_app_metadata m
SET owner_uid = COALESCE(
    (SELECT c.owner_id FROM bot_config c WHERE c.user_id = m.agent_uid),
    m.agent_uid)
WHERE m.owner_uid = 0;

CREATE INDEX IF NOT EXISTS idx_artifact_app_metadata_owner
    ON artifact_app_metadata (owner_uid);

-- 人工核对清单（只读，不在本迁移中自动改写）：
-- 迁移不自行在 owner_uid 与 creator_uid 之间二选一。下面这条查询列出两者不一致
-- 的条目，供人工确认归属。典型来源：好友在别人的 bot 上触发发布（§9.3，
-- owner=bot 所有者、creator=好友），或运维手工调整过 owner_uid。
-- SELECT app_id, agent_uid, owner_uid, creator_uid
-- FROM artifact_app_metadata
-- WHERE owner_uid <> creator_uid;
