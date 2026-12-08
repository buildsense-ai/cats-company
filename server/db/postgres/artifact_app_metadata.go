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
CREATE INDEX IF NOT EXISTS idx_artifact_app_metadata_agent ON artifact_app_metadata (agent_uid)`

// 000100：owner_uid 让元数据按用户归属存取，agent_uid 保留为首次发布者。
// 已存在的表不会被 CREATE TABLE IF NOT EXISTS 补列，所以启动路径要显式 ALTER。
// 索引不在这条语句里：存量表在加列之前还没有 owner_uid，先建索引会报缺列，
// 所以它单独排在回填之后（表 -> 列 -> 回填 -> 索引）。
const migrateArtifactAppMetadataAddOwnerUID = `
ALTER TABLE artifact_app_metadata
    ADD COLUMN IF NOT EXISTS owner_uid BIGINT NOT NULL DEFAULT 0`

// The backfill has to run at startup as well, not only inside 000100: the
// numbered migration is an operator step, and a deploy that skips it would leave
// every pre-existing row at owner_uid = 0. The owner's list would then stop
// returning its own metadata until that row is claimed by the next write, which
// EnsureArtifactAppMetadata does for the owner it is given. The WHERE makes it a
// no-op once the column is filled, so it costs one indexed scan per boot.
//
// It reads bot_config.owner_id, so schema.go runs it only after that table and
// column exist: on a database created from scratch the statement would otherwise
// fail to plan, and the whole startup would stop there.
const migrateArtifactAppMetadataBackfillOwnerUID = `
UPDATE artifact_app_metadata m
SET owner_uid = COALESCE(
    (SELECT c.owner_id FROM bot_config c WHERE c.user_id = m.agent_uid),
    m.agent_uid)
WHERE m.owner_uid = 0`

// The index closes 000100 (table -> column -> backfill -> index). It cannot live
// in the table constant: an existing table has no owner_uid until the ALTER runs,
// and creating an index over a missing column aborts startup. Building it after
// the backfill also keeps that one bulk update from maintaining it row by row.
const migrateArtifactAppMetadataOwnerIndex = `
CREATE INDEX IF NOT EXISTS idx_artifact_app_metadata_owner ON artifact_app_metadata (owner_uid)`

var _ store.ArtifactAppMetadataStore = (*Adapter)(nil)

// DeleteArtifactAppMetadata removes the row of one application. Ownership was
// checked against the gateway before this call, so the row an unowned instance
// wrote (owner_uid = 0) goes with the application: it is unattributed, and
// leaving it behind would hand its presentation and creator to whoever publishes
// that id next.
func (a *Adapter) DeleteArtifactAppMetadata(ctx context.Context, ownerUID int64, id string) error {
	_, err := a.db.ExecContext(ctx, `DELETE FROM artifact_app_metadata WHERE app_id = $1 AND (owner_uid = $2 OR owner_uid = 0)`, id, ownerUID)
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

// A row written by an instance that predated ownership has no owner at all
// (owner_uid = 0). That is unattributed, not somebody else's: a rolling deploy
// leaves such rows behind, and refusing them would answer 503 to every later
// publication of that application until the next boot's backfill. Claiming the
// row for the owner the gateway records is the rule the backfill applies, done
// once and conditionally, so two claimants cannot overwrite each other.
const claimUnownedArtifactAppMetadata = `
UPDATE artifact_app_metadata SET owner_uid = $1 WHERE app_id = $2 AND owner_uid = 0`

// A row the backfill attributed to the publishing bot itself (owner_uid =
// agent_uid) names no person: the publisher had no owner when it was written.
// Only the creator recorded on that row may claim it, and only from the bot, so
// a stale bot-owned row converges on the account the catalogue already shows it
// under without letting any other caller take it over.
const claimPublisherOwnedArtifactAppMetadata = `
UPDATE artifact_app_metadata SET owner_uid = $1 WHERE app_id = $2 AND owner_uid = agent_uid AND creator_uid = $3`

// Initialization never overwrites provenance or edited presentation.
func (a *Adapter) EnsureArtifactAppMetadata(ctx context.Context, item store.ArtifactAppMetadata) error {
	_, err := a.db.ExecContext(ctx, `INSERT INTO artifact_app_metadata (app_id, agent_uid, owner_uid, creator_uid, title, description, icon_url) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (app_id) DO NOTHING`,
		item.AppID, item.AgentUID, item.OwnerUID, item.CreatorUID, item.Title, item.Description, item.IconURL)
	if err != nil {
		return err
	}
	ownerUID, agentUID, creatorUID, err := a.artifactAppMetadataOwnership(ctx, item.AppID)
	if err != nil {
		return err
	}
	if ownerUID != item.OwnerUID && item.OwnerUID > 0 {
		switch {
		case ownerUID == 0:
			_, err = a.db.ExecContext(ctx, claimUnownedArtifactAppMetadata, item.OwnerUID, item.AppID)
		case ownerUID == agentUID && creatorUID == item.OwnerUID:
			_, err = a.db.ExecContext(ctx, claimPublisherOwnedArtifactAppMetadata, item.OwnerUID, item.AppID, item.OwnerUID)
		}
		if err != nil {
			return err
		}
		if ownerUID, _, _, err = a.artifactAppMetadataOwnership(ctx, item.AppID); err != nil {
			return err
		}
	}
	if ownerUID != item.OwnerUID {
		return fmt.Errorf("application metadata belongs to owner %d, not %d", ownerUID, item.OwnerUID)
	}
	return nil
}

func (a *Adapter) artifactAppMetadataOwnership(ctx context.Context, appID string) (int64, int64, int64, error) {
	var ownerUID, agentUID, creatorUID int64
	err := a.db.QueryRowContext(ctx, `SELECT owner_uid, agent_uid, creator_uid FROM artifact_app_metadata WHERE app_id = $1`, appID).
		Scan(&ownerUID, &agentUID, &creatorUID)
	return ownerUID, agentUID, creatorUID, err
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
