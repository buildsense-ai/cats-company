package mysql

import (
	"github.com/openchat/openchat/server/db/recruiting"
	"github.com/openchat/openchat/server/store"
)

func (a *Adapter) RecruitingStore() store.RecruitingStore {
	return recruiting.NewSQLStore(a.db, false)
}

const createRecruitingApplicationsTable = `CREATE TABLE IF NOT EXISTS recruiting_applications (
	id VARCHAR(36) CHARACTER SET ascii NOT NULL PRIMARY KEY,
	fingerprint CHAR(64) CHARACTER SET ascii NOT NULL,
	payload TEXT NOT NULL,
	submitted_at_ms BIGINT NOT NULL,
	status VARCHAR(16) NOT NULL,
	status_updated_by BIGINT NULL,
	status_updated_at_ms BIGINT NULL,
	INDEX idx_recruiting_submitted (submitted_at_ms)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`

const createRecruitingAttachmentsTable = `CREATE TABLE IF NOT EXISTS recruiting_attachments (
	application_id VARCHAR(36) CHARACTER SET ascii NOT NULL,
	attachment_index INT NOT NULL,
	file_name VARCHAR(255) NOT NULL,
	file_size BIGINT NOT NULL,
	content LONGBLOB NOT NULL,
	PRIMARY KEY (application_id, attachment_index),
	FOREIGN KEY (application_id) REFERENCES recruiting_applications (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`
