CREATE TABLE IF NOT EXISTS compute_transfer_hourly (
    bucket TIMESTAMPTZ NOT NULL,
    event TEXT NOT NULL CHECK (event ~ '^[a-z][a-z0-9_.:-]{0,63}$'),
    attempts BIGINT NOT NULL CHECK (attempts >= 0),
    bytes BIGINT NOT NULL CHECK (bytes >= 0),
    PRIMARY KEY (bucket, event)
);
