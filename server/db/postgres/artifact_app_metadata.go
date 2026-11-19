package postgres

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/openchat/openchat/server/store"
)

const createArtifactAppMetadataTable = `CREATE TABLE IF NOT EXISTS artifact_app_metadata (
 app_id VARCHAR(48) PRIMARY KEY,
 agent_uid BIGINT NOT NULL,
 owner_uid BIGINT NOT NULL DEFAULT 0,
 creator_uid BIGINT NOT NULL DEFAULT 0,
 title VARCHAR(128) NOT NULL,
 description TEXT NOT NULL,
 icon_url TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifact_app_metadata_agent ON artifact_app_metadata (agent_uid);
CREATE INDEX IF NOT EXISTS idx_artifact_app_metadata_owner ON artifact_app_metadata (owner_uid)`

// 000081：owner_uid 让元数据按用户归属存取，agent_uid 保留为首次发布者。
// 已存在的表不会被 CREATE TABLE IF NOT EXISTS 补列，所以启动路径要显式 ALTER。
const migrateArtifactAppMetadataAddOwnerUID = `
ALTER TABLE artifact_app_metadata
    ADD COLUMN IF NOT EXISTS owner_uid BIGINT NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_artifact_app_metadata_owner ON artifact_app_metadata (owner_uid)`

// The backfill has to run at startup as well, not only inside 000081: the
// numbered migration is an operator step, and a deploy that skips it would leave
// every pre-existing row at owner_uid = 0. The owner's list would then stop
// returning its own metadata, and the next publish of that app would fail the
// ownership check in EnsureArtifactAppMetadata and answer 503. The WHERE makes
// it a no-op once the column is filled, so it costs one indexed scan per boot.
const migrateArtifactAppMetadataBackfillOwnerUID = `
UPDATE artifact_app_metadata m
SET owner_uid = COALESCE(
    (SELECT c.owner_id FROM bot_config c WHERE c.user_id = m.agent_uid),
    m.agent_uid)
WHERE m.owner_uid = 0`

var _ store.ArtifactAppMetadataStore = (*Adapter)(nil)

func (a *Adapter) DeleteArtifactAppMetadata(ctx context.Context, ownerUID int64, id string) error {
	_, err := a.db.ExecContext(ctx, `DELETE FROM artifact_app_metadata WHERE owner_uid = $1 AND app_id = $2`, ownerUID, id)
	return err
}

func (a *Adapter) ListArtifactAppMetadata(ctx context.Context, ownerUID int64) (map[string]store.ArtifactAppMetadata, error) {
	rows, err := a.db.QueryContext(ctx, `SELECT app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url FROM artifact_app_metadata WHERE owner_uid = $1`, ownerUID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string]store.ArtifactAppMetadata)
	for rows.Next() {
		var item store.ArtifactAppMetadata
		if err := rows.Scan(&item.AppID, &item.AgentUID, &item.OwnerUID, &item.CreatorUID, &item.Title, &item.Description, &item.IconURL); err != nil {
			return nil, err
		}
		result[item.AppID] = item
	}
	return result, rows.Err()
}

// ListArtifactAppMetadataByAppIDs reads the rows for specific applications. The
// ids come from the gateway catalogue; app_id is the primary key, so this is one
// indexed read however many legacy entries the catalogue holds. The placeholder
// list is bounded by that catalogue, which is far below the driver's limit.
func (a *Adapter) ListArtifactAppMetadataByAppIDs(ctx context.Context, ids []string) (map[string]store.ArtifactAppMetadata, error) {
	result := make(map[string]store.ArtifactAppMetadata, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	args := make([]any, len(ids))
	placeholders := make([]string, len(ids))
	for i, id := range ids {
		args[i] = id
		placeholders[i] = "$" + strconv.Itoa(i+1)
	}
	rows, err := a.db.QueryContext(ctx, `SELECT app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url FROM artifact_app_metadata WHERE app_id IN (`+strings.Join(placeholders, ",")+`)`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item store.ArtifactAppMetadata
		if err := rows.Scan(&item.AppID, &item.AgentUID, &item.OwnerUID, &item.CreatorUID, &item.Title, &item.Description, &item.IconURL); err != nil {
			return nil, err
		}
		result[item.AppID] = item
	}
	return result, rows.Err()
}

// Initialization never overwrites provenance or edited presentation.
func (a *Adapter) EnsureArtifactAppMetadata(ctx context.Context, item store.ArtifactAppMetadata) error {
	_, err := a.db.ExecContext(ctx, `INSERT INTO artifact_app_metadata (app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (app_id) DO NOTHING`,
		item.AppID, item.AgentUID, item.OwnerUID, item.CreatorUID, item.Title, item.Description, item.IconURL)
	if err != nil {
		return err
	}
	var ownerUID int64
	if err := a.db.QueryRowContext(ctx, `SELECT owner_uid FROM artifact_app_metadata WHERE app_id = $1`, item.AppID).Scan(&ownerUID); err != nil {
		return err
	}
	if ownerUID != item.OwnerUID {
		return fmt.Errorf("application metadata belongs to owner %d, not %d", ownerUID, item.OwnerUID)
	}
	return nil
}

func (a *Adapter) UpdateArtifactAppMetadata(ctx context.Context, item store.ArtifactAppMetadata) error {
	result, err := a.db.ExecContext(ctx, `UPDATE artifact_app_metadata SET title = $1, description = $2, icon_url = $3 WHERE app_id = $4 AND owner_uid = $5`,
		item.Title, item.Description, item.IconURL, item.AppID, item.OwnerUID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		// An unchanged row also reports zero. Verify it still exists.
		items, err := a.ListArtifactAppMetadata(ctx, item.OwnerUID)
		if err != nil {
			return err
		}
		if _, ok := items[item.AppID]; !ok {
			return fmt.Errorf("application metadata not found")
		}
	}
	return nil
}
