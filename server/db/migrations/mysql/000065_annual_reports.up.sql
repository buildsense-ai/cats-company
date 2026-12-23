CREATE TABLE IF NOT EXISTS annual_reports (
    owner_uid BIGINT NOT NULL,
    report_year INTEGER NOT NULL,
    lease_until BIGINT NOT NULL,
    content TEXT NOT NULL,
    PRIMARY KEY (owner_uid, report_year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
