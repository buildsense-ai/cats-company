package postgres

import (
	"github.com/openchat/openchat/server/db/recruiting"
	"github.com/openchat/openchat/server/store"
)

func (a *Adapter) RecruitingStore() store.RecruitingStore {
	return recruiting.NewSQLStore(a.db, true)
}

const createRecruitingApplicationsTable = `CREATE TABLE IF NOT EXISTS recruiting_applications (
	id VARCHAR(36) PRIMARY KEY,
	fingerprint CHAR(64) NOT NULL,
	payload TEXT NOT NULL,
	submitted_at_ms BIGINT NOT NULL,
	status VARCHAR(16) NOT NULL,
	status_updated_by BIGINT,
	status_updated_at_ms BIGINT
);`

const createRecruitingSubmittedIndex = `CREATE INDEX IF NOT EXISTS idx_recruiting_submitted ON recruiting_applications (submitted_at_ms);`

const createRecruitingAttachmentsTable = `CREATE TABLE IF NOT EXISTS recruiting_attachments (
	application_id VARCHAR(36) NOT NULL REFERENCES recruiting_applications (id) ON DELETE CASCADE,
	attachment_index INTEGER NOT NULL,
	file_name VARCHAR(255) NOT NULL,
	file_size BIGINT NOT NULL,
	content BYTEA NOT NULL,
	PRIMARY KEY (application_id, attachment_index)
);`
