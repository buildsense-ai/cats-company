-- 000064_artifact_app_metadata_owner (down, MySQL)
-- 只回退结构，不动数据：owner_uid 的推导值不写回 agent_uid。
DROP INDEX idx_artifact_app_metadata_owner ON artifact_app_metadata;
ALTER TABLE artifact_app_metadata DROP COLUMN owner_uid;
