package postgres

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"time"

	"github.com/openchat/openchat/server/store"
)

var _ store.ECSDiscardStore = (*Adapter)(nil)

func (a *Adapter) PreviewECSDiscard(ctx context.Context, uid int64, id string, index int) (store.ECSDiscardSnapshot, error) {
	tx, err := a.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return store.ECSDiscardSnapshot{}, err
	}
	defer tx.Rollback()
	plan, _, err := ecsDiscardPlan(ctx, tx, uid, id, index)
	return plan, err
}

// Lock the rental before reading jobs, just like admission, reopen and ordinary
// release. Active jobs are never eligible, even if a prior preview succeeded.
func ecsDiscardPlan(ctx context.Context, tx *sql.Tx, uid int64, id string, index int) (store.ECSDiscardSnapshot, []string, error) {
	var plan store.ECSDiscardSnapshot
	r, err := lockOwnedECSRental(ctx, tx, uid, id)
	if err != nil {
		return plan, nil, err
	}
	if index < 0 || index >= r.MachineCount || r.ReleaseMask&(1<<index) != 0 || (r.State != store.ECSRentalActive && r.State != store.ECSRentalProvisioning) {
		return plan, nil, store.ErrComputeTaskConflict
	}
	var doc struct {
		Machines []struct {
			State        string    `json:"state"`
			Delivered    bool      `json:"delivered"`
			HardDeadline time.Time `json:"hard_deadline"`
			Revision     int64     `json:"term_revision"`
		} `json:"machines"`
	}
	if json.Unmarshal(r.Document, &doc) != nil || len(doc.Machines) != r.MachineCount {
		return plan, nil, store.ErrComputeTaskConflict
	}
	m := doc.Machines[index]
	if m.State != "ready" || !m.Delivered {
		return plan, nil, store.ErrComputeTaskConflict
	}
	rows, err := tx.QueryContext(ctx, `SELECT job_id, next_at IS NOT NULL, document FROM ecs_jobs WHERE rental_id=$1 AND machine_index=$2 ORDER BY job_id`, id, index)
	if err != nil {
		return plan, nil, err
	}
	defer rows.Close()
	hash := sha256.New()
	enc := json.NewEncoder(hash)
	if err := enc.Encode(m); err != nil {
		return plan, nil, err
	}
	var pending []string
	for rows.Next() {
		var job string
		var active bool
		var raw json.RawMessage
		if err := rows.Scan(&job, &active, &raw); err != nil {
			return plan, nil, err
		}
		var d ecsReleaseCheckpoint
		if active || json.Unmarshal(raw, &d) != nil || !d.DiscardedAt.IsZero() || (d.State != "completed" && d.State != "failed" && d.State != "timeout") {
			return plan, nil, store.ErrComputeTaskConflict
		}
		if err := enc.Encode(job); err != nil {
			return plan, nil, err
		}
		hash.Write(raw)
		if d.pending() {
			pending = append(pending, job)
		}
	}
	if err := rows.Err(); err != nil {
		return plan, nil, err
	}
	if len(pending) == 0 {
		return plan, nil, store.ErrComputeTaskConflict
	}
	var now time.Time
	if err := tx.QueryRowContext(ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
		return plan, nil, err
	}
	if !now.Before(m.HardDeadline) {
		return plan, nil, store.ErrComputeTaskConflict
	}
	expiry := now.UTC().Add(time.Minute)
	if expiry.After(m.HardDeadline) {
		expiry = m.HardDeadline
	}
	return store.ECSDiscardSnapshot{UID: uid, RentalID: id, MachineIndex: index, Digest: hex.EncodeToString(hash.Sum(nil)), PendingJobs: len(pending), ExpiresAt: expiry}, pending, nil
}

func (a *Adapter) ConfirmECSDiscard(ctx context.Context, approved store.ECSDiscardSnapshot) error {
	tx, err := a.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return err
	}
	defer tx.Rollback()
	plan, pending, err := ecsDiscardPlan(ctx, tx, approved.UID, approved.RentalID, approved.MachineIndex)
	if err != nil {
		return err
	}
	if plan.Digest != approved.Digest || plan.PendingJobs != approved.PendingJobs || approved.ExpiresAt.After(plan.ExpiresAt) {
		return store.ErrComputeTaskConflict
	}
	// Preserve original declarations and archives for later inspection. Terminal
	// checkpoints cannot be overwritten once the machine's release bit is set.
	for _, job := range pending {
		result, err := tx.ExecContext(ctx, `UPDATE ecs_jobs SET document=jsonb_set(document,'{DiscardedAt}',to_jsonb(statement_timestamp())) WHERE rental_id=$1 AND machine_index=$2 AND job_id=$3 AND next_at IS NULL`, plan.RentalID, plan.MachineIndex, job)
		if err != nil {
			return err
		}
		if n, err := result.RowsAffected(); err != nil || n != 1 {
			return store.ErrComputeTaskConflict
		}
	}
	result, err := tx.ExecContext(ctx, `UPDATE ecs_rentals SET release_mask=release_mask | $2, next_at=LEAST(next_at,clock_timestamp()) WHERE id=$1 AND clock_timestamp() < $3`, plan.RentalID, int64(1)<<plan.MachineIndex, approved.ExpiresAt)
	if err != nil {
		return err
	}
	if n, err := result.RowsAffected(); err != nil || n != 1 {
		return store.ErrComputeTaskConflict
	}
	return tx.Commit()
}
