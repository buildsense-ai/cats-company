package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
)

// SettleComputeTask charges the caller as soon as the Slurm job ends and writes
// the terminal receipt, while the worker is still reclaiming the nodes. The
// provider's shrink takes minutes; the caller should not wait for it to learn
// the result or to get the unused reservation back.
//
// The task row stays active (and keeps its lease) until FinishComputeTask, so
// the worker can keep fencing its teardown saves. A replay with the same amount
// is a no-op; a different amount is a conflict.
func (a *Adapter) SettleComputeTask(ctx context.Context, id, lease string, progress store.ComputeTaskProgress, units int64, succeeded bool, now time.Time) error {
	id = strings.TrimSpace(id)
	lease = strings.TrimSpace(lease)
	if !validComputeTaskToken(id) || !validComputeTaskToken(lease) {
		return store.ErrComputeTaskNotFound
	}
	if units < 0 {
		return fmt.Errorf("compute task %s cannot settle %d units: %w", id, units, store.ErrComputeTaskConflict)
	}
	now = now.UTC()
	raw, err := json.Marshal(progress)
	if err != nil {
		return fmt.Errorf("encode compute task progress: %w", err)
	}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin compute task settle: %w", err)
	}
	defer tx.Rollback()
	var (
		state          string
		storedLease    string
		leaseExpiresAt sql.NullTime
		uid, maxUnits  int64
		settledAt      sql.NullTime
		settledUnits   sql.NullInt64
		sameProgress   bool
	)
	if err := tx.QueryRowContext(ctx, `
		SELECT t.state, t.lease, t.lease_expires_at, t.uid, q.max_units,
		       t.settled_at, t.settled_units, t.progress = $2::jsonb
		FROM compute_tasks t
		JOIN compute_task_quotes q ON q.quote_id = t.quote_id AND q.uid = t.uid
		WHERE t.quote_id = $1
		FOR UPDATE OF t`, id, string(raw)).Scan(
		&state, &storedLease, &leaseExpiresAt, &uid, &maxUnits, &settledAt, &settledUnits, &sameProgress); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return store.ErrComputeTaskNotFound
		}
		return fmt.Errorf("lock compute task for settle: %w", err)
	}
	if settledAt.Valid {
		// The first settle wins: a replay of the same progress is a no-op even
		// when the recomputed amount drifted (the job-end time is the request
		// time, so retries after a lost ack price a moment later). Without this,
		// a lost response turns into a permanent conflict loop and the nodes are
		// never reclaimed.
		if sameProgress {
			if settledUnits.Valid && settledUnits.Int64 != units {
				log.Printf("compute task %s: replayed settle for %d units after %d; keeping the first amount",
					id, units, settledUnits.Int64)
			}
			return nil
		}
		return fmt.Errorf("compute task %s already settled for %d units: %w", id, settledUnits.Int64, store.ErrComputeTaskConflict)
	}
	if state != store.ComputeTaskActive {
		return fmt.Errorf("compute task %s cannot settle in state %q: %w", id, state, store.ErrComputeTaskConflict)
	}
	if !sameProgress {
		return fmt.Errorf("compute task %s progress changed while settling: %w", id, store.ErrComputeTaskConflict)
	}
	if storedLease != lease {
		return fmt.Errorf("compute task %s is leased to another worker: %w", id, store.ErrComputeTaskConflict)
	}
	if !leaseExpiresAt.Valid || !now.Before(leaseExpiresAt.Time.UTC()) {
		return fmt.Errorf("compute task %s lease expired at %s: %w",
			id, formatComputeTaskTime(leaseExpiresAt), store.ErrComputeTaskConflict)
	}
	if units > maxUnits {
		return fmt.Errorf("compute task %s cannot settle %d of %d units: %w",
			id, units, maxUnits, store.ErrComputeTaskConflict)
	}
	if err := settlePrepaidResourceCredits(ctx, tx, prepaidResourceHold{
		Label:     "compute task",
		UID:       uid,
		RequestID: id,
		Units:     maxUnits,
	}, units, true, now); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE compute_tasks
		SET settled_at = $2, settled_units = $3, settled_succeeded = $4, updated_at = $2
		WHERE quote_id = $1`, id, now, units, succeeded); err != nil {
		return fmt.Errorf("settle compute task: %w", err)
	}
	terminal := store.ComputeTaskCompleted
	if !succeeded {
		terminal = store.ComputeTaskFailed
	}
	if err := insertComputeTaskReceiptTx(ctx, tx, id, uid, store.ComputeTaskReceiptEventSettled, terminal, units, progress, now); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit compute task settle: %w", err)
	}
	return nil
}
