-- 000081_artifact_app_metadata_owner (down)
-- 只回退结构，不动数据：owner_uid 的推导值不写回 agent_uid。
DROP INDEX IF EXISTS idx_artifact_app_metadata_owner;

ALTER TABLE artifact_app_metadata
    DROP COLUMN IF EXISTS owner_uid;
