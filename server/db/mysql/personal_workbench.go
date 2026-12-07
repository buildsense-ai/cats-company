package mysql

import (
	"context"
	"encoding/json"

	"github.com/openchat/openchat/server/store"
)

const createPersonalWorkbenchAppsTable = `CREATE TABLE IF NOT EXISTS personal_workbench_apps (
    owner_uid BIGINT PRIMARY KEY,
    app_id VARCHAR(32) NOT NULL UNIQUE,
    revision BIGINT NOT NULL,
    definition MEDIUMTEXT NOT NULL,
    FOREIGN KEY (owner_uid) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`

var _ store.PersonalWorkbenchStore = (*Adapter)(nil)

func (a *Adapter) GetPersonalWorkbench(ctx context.Context, ownerUID int64) (store.PersonalWorkbench, error) {
	var app store.PersonalWorkbench
	var definition []byte
	err := a.db.QueryRowContext(ctx, `SELECT app_id, revision, definition FROM personal_workbench_apps WHERE owner_uid = ?`, ownerUID).
		Scan(&app.ID, &app.Revision, &definition)
	if err != nil {
		return app, err
	}
	err = json.Unmarshal(definition, &app.Definition)
	return app, err
}

func (a *Adapter) CreatePersonalWorkbench(ctx context.Context, ownerUID int64, app store.PersonalWorkbench) error {
	definition, err := json.Marshal(app.Definition)
	if err != nil {
		return err
	}
	_, err = a.db.ExecContext(ctx, `INSERT INTO personal_workbench_apps (owner_uid, app_id, revision, definition)
		VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE owner_uid = owner_uid`, ownerUID, app.ID, app.Revision, string(definition))
	return err
}

func (a *Adapter) SavePersonalWorkbench(ctx context.Context, ownerUID int64, app store.PersonalWorkbench) (bool, error) {
	definition, err := json.Marshal(app.Definition)
	if err != nil {
		return false, err
	}
	result, err := a.db.ExecContext(ctx, `UPDATE personal_workbench_apps SET definition = ?, revision = revision + 1
		WHERE owner_uid = ? AND app_id = ? AND revision = ?`, string(definition), ownerUID, app.ID, app.Revision)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count == 1, err
}
