CREATE TABLE IF NOT EXISTS artifact_annotation_policy (
    app_id VARCHAR(128) NOT NULL,
    agent_uid BIGINT NOT NULL,
    mode VARCHAR(16) NOT NULL DEFAULT 'approval',
    PRIMARY KEY (app_id, agent_uid),
    FOREIGN KEY (agent_uid) REFERENCES users(id) ON DELETE CASCADE
);
