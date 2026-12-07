package artifactreview

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/openchat/openchat/server/store"
)

const Table = `CREATE TABLE IF NOT EXISTS artifact_annotation_access (
    app_id VARCHAR(128) NOT NULL,
    agent_uid BIGINT NOT NULL,
    viewer_uid BIGINT NOT NULL,
    status VARCHAR(16) NOT NULL,
    note VARCHAR(500) NOT NULL DEFAULT '',
    group_id BIGINT,
    PRIMARY KEY (app_id, agent_uid, viewer_uid),
    FOREIGN KEY (agent_uid) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (viewer_uid) REFERENCES users(id) ON DELETE CASCADE
)`

const PolicyTable = `CREATE TABLE IF NOT EXISTS artifact_annotation_policy (
    app_id VARCHAR(128) NOT NULL,
    agent_uid BIGINT NOT NULL,
    mode VARCHAR(16) NOT NULL DEFAULT 'approval',
    PRIMARY KEY (app_id, agent_uid),
    FOREIGN KEY (agent_uid) REFERENCES users(id) ON DELETE CASCADE
)`

type DB struct {
	Conn     *sql.DB
	Postgres bool
}

func (d DB) DeleteArtifactAnnotationAccess(ctx context.Context, app string, agent int64) error {
	tx, err := d.Conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, d.query(`DELETE FROM artifact_annotation_policy WHERE app_id=? AND agent_uid=?`), app, agent); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, d.query(`DELETE FROM artifact_annotation_access WHERE app_id=? AND agent_uid=?`), app, agent); err != nil {
		return err
	}
	return tx.Commit()
}

func (d DB) GetArtifactAnnotationMode(ctx context.Context, app string, agent int64) (string, error) {
	var mode string
	err := d.Conn.QueryRowContext(ctx, d.query(`SELECT mode FROM artifact_annotation_policy WHERE app_id=? AND agent_uid=?`), app, agent).Scan(&mode)
	if errors.Is(err, sql.ErrNoRows) {
		return store.ArtifactAnnotationModeApproval, nil
	}
	return mode, err
}

func (d DB) SetArtifactAnnotationMode(ctx context.Context, app string, agent int64, mode string) error {
	query := `INSERT INTO artifact_annotation_policy (app_id,agent_uid,mode) VALUES (?,?,?)`
	if d.Postgres {
		query += ` ON CONFLICT (app_id, agent_uid) DO UPDATE SET mode=EXCLUDED.mode`
	} else {
		query += ` ON DUPLICATE KEY UPDATE mode=VALUES(mode)`
	}
	_, err := d.Conn.ExecContext(ctx, d.query(query), app, agent, mode)
	return err
}

func (d DB) query(value string) string {
	if !d.Postgres {
		return strings.ReplaceAll(value, `"groups"`, "`groups`")
	}
	parts := strings.Split(value, "?")
	var query strings.Builder
	query.WriteString(parts[0])
	for i, part := range parts[1:] {
		fmt.Fprintf(&query, "$%d%s", i+1, part)
	}
	return query.String()
}

func (d DB) GetArtifactAnnotationAccess(ctx context.Context, app string, agent, viewer int64) (store.ArtifactAnnotationAccess, error) {
	var row store.ArtifactAnnotationAccess
	err := d.Conn.QueryRowContext(ctx, d.query(`SELECT viewer_uid, status, note, COALESCE(group_id, 0)
		FROM artifact_annotation_access WHERE app_id=? AND agent_uid=? AND viewer_uid=?`), app, agent, viewer).
		Scan(&row.ViewerUID, &row.Status, &row.Note, &row.GroupID)
	return row, err
}

func (d DB) ListArtifactAnnotationAccess(ctx context.Context, app string, agent int64) ([]store.ArtifactAnnotationAccess, error) {
	rows, err := d.Conn.QueryContext(ctx, d.query(`SELECT r.viewer_uid, COALESCE(NULLIF(u.display_name,''), u.username), r.status, r.note
		FROM artifact_annotation_access r JOIN users u ON u.id=r.viewer_uid
		WHERE r.app_id=? AND r.agent_uid=? AND r.status<>'none' ORDER BY r.viewer_uid`), app, agent)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]store.ArtifactAnnotationAccess, 0)
	for rows.Next() {
		var item store.ArtifactAnnotationAccess
		if err := rows.Scan(&item.ViewerUID, &item.Name, &item.Status, &item.Note); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func (d DB) ChangeArtifactAnnotationAccess(ctx context.Context, app string, agent, viewer int64, action, note string) (store.ArtifactAnnotationAccess, error) {
	row := store.ArtifactAnnotationAccess{ViewerUID: viewer}
	tx, err := d.Conn.BeginTx(ctx, nil)
	if err != nil {
		return row, err
	}
	defer tx.Rollback()
	if action == "request" || action == "grant" {
		if err := d.ensureViewer(ctx, tx, app, agent, viewer); err != nil {
			return row, err
		}
	}
	err = tx.QueryRowContext(ctx, d.query(`SELECT status, note FROM artifact_annotation_access
		WHERE app_id=? AND agent_uid=? AND viewer_uid=? FOR UPDATE`), app, agent, viewer).Scan(&row.Status, &row.Note)
	if errors.Is(err, sql.ErrNoRows) {
		return row, store.ErrArtifactAnnotationDecision
	}
	if err != nil {
		return row, err
	}
	current := row.Status
	switch {
	case action == "request" && current == "none":
		row.Status, row.Note = "pending", note
	case action == "request" && current == "pending":
		return row, tx.Commit()
	case action == "grant" || action == "approve" && current == "pending":
		row.Status = "approved"
	case action == "deny" && current == "pending":
		row.Status = "denied"
	case action == "revoke" && current == "approved":
		row.Status = "revoked"
	default:
		return row, store.ErrArtifactAnnotationDecision
	}
	_, err = tx.ExecContext(ctx, d.query(`UPDATE artifact_annotation_access SET status=?,note=?
		WHERE app_id=? AND agent_uid=? AND viewer_uid=?`), row.Status, row.Note, app, agent, viewer)
	if err != nil {
		return row, err
	}
	return row, tx.Commit()
}

func (d DB) ensureViewer(ctx context.Context, tx *sql.Tx, app string, agent, viewer int64) error {
	insert := `INSERT INTO artifact_annotation_access (app_id,agent_uid,viewer_uid,status) VALUES (?,?,?,'none')`
	if d.Postgres {
		insert += ` ON CONFLICT (app_id, agent_uid, viewer_uid) DO NOTHING`
	} else {
		insert += ` ON DUPLICATE KEY UPDATE viewer_uid=viewer_uid`
	}
	_, err := tx.ExecContext(ctx, d.query(insert), app, agent, viewer)
	return err
}

func (d DB) OpenArtifactAnnotationGroup(ctx context.Context, app string, agent, viewer int64, manager bool) (int64, error) {
	tx, err := d.Conn.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var mode string
	err = tx.QueryRowContext(ctx, d.query(`SELECT mode FROM artifact_annotation_policy WHERE app_id=? AND agent_uid=? FOR UPDATE`), app, agent).Scan(&mode)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	mayOpenWithoutGrant := manager || mode == store.ArtifactAnnotationModeOpen
	if mayOpenWithoutGrant {
		if err := d.ensureViewer(ctx, tx, app, agent, viewer); err != nil {
			return 0, err
		}
	}
	var status string
	var groupID int64
	err = tx.QueryRowContext(ctx, d.query(`SELECT status, COALESCE(group_id,0) FROM artifact_annotation_access
		WHERE app_id=? AND agent_uid=? AND viewer_uid=? FOR UPDATE`), app, agent, viewer).Scan(&status, &groupID)
	if errors.Is(err, sql.ErrNoRows) || err == nil && status != "approved" && !mayOpenWithoutGrant {
		return 0, store.ErrArtifactAnnotationDecision
	}
	if err != nil {
		return 0, err
	}
	if groupID != 0 {
		return groupID, tx.Commit()
	}
	// A review group is managed by the server, and its two participants are fixed.
	name := "应用批注"
	insert := `INSERT INTO "groups" (name,owner_id,group_kind,max_members) VALUES (?,?,'artifact_review',2)`
	if d.Postgres {
		err = tx.QueryRowContext(ctx, d.query(insert+` RETURNING id`), name, agent).Scan(&groupID)
	} else {
		result, insertErr := tx.ExecContext(ctx, d.query(insert), name, agent)
		err = insertErr
		if err == nil {
			groupID, err = result.LastInsertId()
		}
	}
	if err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, d.query(`INSERT INTO group_members (group_id,user_id,role) VALUES (?,?,'owner'),(?,?,'member')`), groupID, agent, groupID, viewer); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, d.query(`INSERT INTO topics (id,type,name,owner_id) VALUES (?,'group',?,?)`), fmt.Sprintf("grp_%d", groupID), name, agent); err != nil {
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, d.query(`UPDATE artifact_annotation_access SET group_id=? WHERE app_id=? AND agent_uid=? AND viewer_uid=?`), groupID, app, agent, viewer); err != nil {
		return 0, err
	}
	return groupID, tx.Commit()
}
