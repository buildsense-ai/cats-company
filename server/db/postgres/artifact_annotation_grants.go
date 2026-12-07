package postgres

import (
	"context"

	"github.com/openchat/openchat/server/store"
)

const createArtifactAnnotationGrantsTable = `CREATE TABLE IF NOT EXISTS artifact_annotation_grants (
  app_id VARCHAR(48) NOT NULL REFERENCES artifact_app_metadata(app_id) ON DELETE CASCADE,
  friend_id BIGINT NOT NULL REFERENCES friends(id) ON DELETE CASCADE,
  owner_uid BIGINT NOT NULL,
  PRIMARY KEY (app_id, friend_id)
)`

var _ store.ArtifactAnnotationGrantStore = (*Adapter)(nil)

func (a *Adapter) ListArtifactAnnotationGrants(ctx context.Context, appID string, agentUID, ownerUID int64) (map[int64]bool, error) {
	rows, err := a.db.QueryContext(ctx, `SELECT f.to_user_id FROM artifact_annotation_grants g
		JOIN friends f ON f.id = g.friend_id AND f.status = 'accepted'
		WHERE f.from_user_id = $1 AND g.app_id = $2 AND g.owner_uid = $3`, agentUID, appID, ownerUID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	grants := make(map[int64]bool)
	for rows.Next() {
		var uid int64
		if err := rows.Scan(&uid); err != nil {
			return nil, err
		}
		grants[uid] = true
	}
	return grants, rows.Err()
}

func (a *Adapter) SetArtifactAnnotationGrant(ctx context.Context, appID string, agentUID, ownerUID, friendUID int64, granted bool) error {
	if !granted {
		_, err := a.db.ExecContext(ctx, `DELETE FROM artifact_annotation_grants
			WHERE app_id = $1 AND friend_id IN (SELECT id FROM friends WHERE from_user_id = $2 AND to_user_id = $3)`, appID, agentUID, friendUID)
		return err
	}
	_, err := a.db.ExecContext(ctx, `INSERT INTO artifact_annotation_grants (app_id, friend_id, owner_uid)
		SELECT $1, id, $2 FROM friends WHERE from_user_id = $3 AND to_user_id = $4 AND status = 'accepted'
		ON CONFLICT (app_id, friend_id) DO UPDATE SET owner_uid = EXCLUDED.owner_uid`, appID, ownerUID, agentUID, friendUID)
	return err
}
