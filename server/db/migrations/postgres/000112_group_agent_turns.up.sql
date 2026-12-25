CREATE TABLE IF NOT EXISTS group_agent_turns (
    group_id BIGINT NOT NULL REFERENCES "groups"(id) ON DELETE CASCADE,
    bot_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    initiator_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_seq_id BIGINT NOT NULL DEFAULT 0,
    run_id VARCHAR(128) NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (group_id, bot_uid)
);
CREATE INDEX IF NOT EXISTS idx_group_agent_turns_updated_at ON group_agent_turns (updated_at);
