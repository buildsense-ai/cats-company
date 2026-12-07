CREATE TABLE IF NOT EXISTS personal_workbench_apps (
    owner_uid BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    app_id VARCHAR(32) NOT NULL UNIQUE,
    revision BIGINT NOT NULL,
    definition TEXT NOT NULL
);
