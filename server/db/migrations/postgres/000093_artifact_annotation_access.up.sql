CREATE TABLE IF NOT EXISTS artifact_annotation_access (
    app_id VARCHAR(128) NOT NULL,
    agent_uid BIGINT NOT NULL,
    viewer_uid BIGINT NOT NULL,
    status VARCHAR(16) NOT NULL,
    note VARCHAR(500) NOT NULL DEFAULT '',
    group_id BIGINT,
    PRIMARY KEY (app_id, agent_uid, viewer_uid),
    FOREIGN KEY (agent_uid) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (viewer_uid) REFERENCES users(id) ON DELETE CASCADE
);
