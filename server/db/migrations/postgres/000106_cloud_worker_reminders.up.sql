CREATE TABLE IF NOT EXISTS cloud_worker_reminders (
    worker_uid BIGINT NOT NULL,
    stage TEXT NOT NULL,
    deadline TIMESTAMPTZ NOT NULL,
    owner_uid BIGINT NOT NULL,
    attempt BIGINT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','accepted','disabled','unsubscribed','failed','stale')),
    retry_at TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + interval '2 minutes'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (worker_uid, stage, deadline)
);
