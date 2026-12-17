package postgres

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/openchat/openchat/server/store"
)

var _ store.ECSJobStore = (*Adapter)(nil)

func (a *Adapter) CreateECSJob(ctx context.Context, j store.ECSJob) error {
	return a.activateECSJob(ctx, j, nil)
}

func (a *Adapter) ReopenECSJob(ctx context.Context, j store.ECSJob, previous json.RawMessage) error {
	if !validECSRentalDocument(previous) {
		return store.ErrComputeTaskConflict
	}
	return a.activateECSJob(ctx, j, previous)
}

// Serialize admission and collect against each other and rental release. A
// multi-machine rental can still be provisioning while one machine is ready.
func (a *Adapter) activateECSJob(ctx context.Context, j store.ECSJob, previous json.RawMessage) error {
	if j.ID == "" || j.NextAt.IsZero() || !validECSRentalDocument(j.Document) {
		return store.ErrComputeTaskConflict
	}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin ECS job activation: %w", err)
	}
	defer tx.Rollback()
	r, err := lockOwnedECSRental(ctx, tx, j.UID, j.RentalID)
	if err != nil {
		return err
	}
	if (r.State != store.ECSRentalActive && r.State != store.ECSRentalProvisioning) ||
		j.MachineIndex < 0 || j.MachineIndex >= r.MachineCount || r.ReleaseMask&(1<<j.MachineIndex) != 0 {
		return store.ErrComputeTaskConflict
	}
	var doc struct {
		Machines []struct {
			State        string    `json:"state"`
			Delivered    bool      `json:"delivered"`
			HardDeadline time.Time `json:"hard_deadline"`
		} `json:"machines"`
	}
	if json.Unmarshal(r.Document, &doc) != nil || j.MachineIndex >= len(doc.Machines) {
		return store.ErrComputeTaskConflict
	}
	m := doc.Machines[j.MachineIndex]
	if m.State != "ready" || !m.Delivered || m.HardDeadline.IsZero() {
		return store.ErrComputeTaskConflict
	}

	var result sql.Result
	if previous == nil {
		result, err = tx.ExecContext(ctx, `
			INSERT INTO ecs_jobs (rental_id, job_id, machine_index, document, next_at)
			SELECT $1::varchar, $2, $3, $4::jsonb, $5
			WHERE clock_timestamp() < $6 AND (SELECT count(*) FROM ecs_jobs WHERE rental_id = $1) < 16
			ON CONFLICT DO NOTHING`, j.RentalID, j.ID, j.MachineIndex, string(j.Document), j.NextAt.UTC(), m.HardDeadline)
	} else {
		result, err = tx.ExecContext(ctx, `
			UPDATE ecs_jobs SET document = $4::jsonb, next_at = $5
			WHERE rental_id = $1 AND job_id = $2 AND machine_index = $3
			  AND clock_timestamp() < $6 AND next_at IS NULL AND document = $7::jsonb
			  AND NOT EXISTS (SELECT 1 FROM ecs_jobs WHERE rental_id = $1 AND machine_index = $3 AND next_at IS NOT NULL)`,
			j.RentalID, j.ID, j.MachineIndex, string(j.Document), j.NextAt.UTC(), m.HardDeadline, string(previous))
	}
	if err != nil {
		return fmt.Errorf("activate ECS job: %w", err)
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("activate ECS job: %w", err)
	}
	if updated != 1 {
		return store.ErrComputeTaskConflict
	}
	return tx.Commit()
}

// checkECSJobRelease runs after lockOwnedECSRental, in a separate statement
// so READ COMMITTED sees admissions that committed while release waited. Only
// activateECSJob can create/reopen jobs and it takes the same rental lock.
// Workers can only change active rows, which already block release, so this
// read need not take job locks or interfere with heartbeats and checkpoints.
func checkECSJobRelease(ctx context.Context, tx *sql.Tx, rentalID string, mask uint64) error {
	rows, err := tx.QueryContext(ctx, `
		SELECT machine_index, job_id, next_at IS NOT NULL, document FROM ecs_jobs
		WHERE rental_id = $1 AND ($2::bigint & (1::bigint << machine_index)) <> 0
		ORDER BY next_at IS NULL, machine_index, job_id`, rentalID, int64(mask))
	if err != nil {
		return fmt.Errorf("check ECS jobs before release: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var block store.ECSJobReleaseBlock
		var raw json.RawMessage
		if err := rows.Scan(&block.MachineIndex, &block.JobID, &block.Active, &raw); err != nil {
			return fmt.Errorf("read ECS job before release: %w", err)
		}
		if err := checkECSJobCheckpoint(block, raw); err != nil {
			return err
		}
	}
	return rows.Err()
}

type ecsReleaseCheckpoint struct {
	State, Problem string
	Args, Pending  store.ECSJobResults
	Artifacts      []store.ECSJobArtifact
	Unsaved        map[string]string
	DiscardedAt    time.Time
}

func (d ecsReleaseCheckpoint) pending() bool {
	return len(d.Unsaved) != 0 || !d.Pending.Empty() || !d.Args.Missing(d.Artifacts, d.Problem, d.Unsaved).Empty()
}

func checkECSJobCheckpoint(block store.ECSJobReleaseBlock, raw json.RawMessage) error {
	var doc ecsReleaseCheckpoint
	if block.Active || json.Unmarshal(raw, &doc) != nil {
		return &block
	}
	switch doc.State {
	case "completed", "failed", "timeout":
		if !doc.pending() {
			return nil
		}
	case "queued", "starting", "running", "collecting":
		block.Active = true
	}
	return &block
}

const ecsJobColumns = `j.rental_id, j.job_id, r.uid, j.machine_index, j.document, j.next_at, j.lease_id`

func scanECSJob(row *sql.Row) (*store.ECSJob, error) {
	var j store.ECSJob
	var next sql.NullTime
	if err := row.Scan(&j.RentalID, &j.ID, &j.UID, &j.MachineIndex, &j.Document, &next, &j.LeaseID); err != nil {
		return nil, err
	}
	j.NextAt = next.Time
	return &j, nil
}

func (a *Adapter) GetECSJob(ctx context.Context, uid int64, rentalID, id string) (*store.ECSJob, error) {
	j, err := scanECSJob(a.db.QueryRowContext(ctx, `
		SELECT `+ecsJobColumns+` FROM ecs_jobs j JOIN ecs_rentals r ON r.id = j.rental_id
		WHERE r.uid = $1 AND j.rental_id = $2 AND j.job_id = $3`, uid, rentalID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, store.ErrComputeTaskNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("read ECS job: %w", err)
	}
	j.LeaseID = ""
	return j, nil
}

func (a *Adapter) ClaimECSJob(ctx context.Context, lease time.Duration) (*store.ECSJob, error) {
	if lease < time.Microsecond {
		return nil, store.ErrComputeTaskConflict
	}
	j, err := scanECSJob(a.db.QueryRowContext(ctx, `
		WITH candidate AS (
			SELECT rental_id, job_id FROM ecs_jobs
			WHERE next_at <= statement_timestamp() AND (lease_expires_at IS NULL OR lease_expires_at <= statement_timestamp())
			ORDER BY next_at, rental_id, job_id LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		UPDATE ecs_jobs j SET lease_id = gen_random_uuid()::text,
			lease_expires_at = clock_timestamp() + $1 * interval '1 microsecond'
		FROM candidate c JOIN ecs_rentals r ON r.id = c.rental_id
		WHERE j.rental_id = c.rental_id AND j.job_id = c.job_id
		RETURNING `+ecsJobColumns, lease.Microseconds()))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim ECS job: %w", err)
	}
	return j, nil
}

// Check expiry on the locked row, not before a potentially blocking row lock.
// Only the job is locked: rental release and billing remain independent.
const lockECSJobClaim = `
	WITH claim AS (
		SELECT j.rental_id, j.job_id, j.lease_expires_at FROM ecs_jobs j
		JOIN ecs_rentals r ON r.id = j.rental_id
		WHERE r.uid = $1 AND j.rental_id = $2 AND j.job_id = $3
		  AND j.machine_index = $4 AND j.lease_id = $5 AND j.next_at IS NOT NULL
		FOR UPDATE OF j
	)
	UPDATE ecs_jobs j `

const liveECSJobClaim = `
	FROM claim c WHERE j.rental_id = c.rental_id AND j.job_id = c.job_id
	  AND c.lease_expires_at > clock_timestamp()`

func (a *Adapter) RenewECSJob(ctx context.Context, j store.ECSJob, lease time.Duration) error {
	if j.LeaseID == "" || lease < time.Microsecond {
		return store.ErrComputeTaskConflict
	}
	return a.updateECSJobClaim(ctx, j, lockECSJobClaim+`
		SET lease_expires_at = clock_timestamp() + $6 * interval '1 microsecond'`+liveECSJobClaim, lease.Microseconds())
}

// StartECSJob durably consumes the command without releasing the claim. A
// successor may only probe, even if the worker crashes before its next save.
func (a *Adapter) StartECSJob(ctx context.Context, j store.ECSJob) error {
	if j.LeaseID == "" || !validECSRentalDocument(j.Document) {
		return store.ErrComputeTaskConflict
	}
	return a.updateECSJobClaim(ctx, j, lockECSJobClaim+`
		SET document = j.document || '{"State":"starting","Command":""}'::jsonb`+liveECSJobClaim+`
		AND j.document = $6::jsonb AND j.document->>'State' = 'queued'`, string(j.Document))
}

func (a *Adapter) updateECSJobClaim(ctx context.Context, j store.ECSJob, query string, value any) error {
	result, err := a.db.ExecContext(ctx, query, j.UID, j.RentalID, j.ID, j.MachineIndex, j.LeaseID, value)
	if err != nil {
		return fmt.Errorf("update ECS job claim: %w", err)
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return store.ErrComputeTaskConflict
	}
	return nil
}

func (a *Adapter) SaveECSJob(ctx context.Context, j store.ECSJob, receipts []store.ComputeTaskReceipt) error {
	if j.LeaseID == "" || !validECSRentalDocument(j.Document) {
		return store.ErrComputeTaskConflict
	}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin ECS job checkpoint: %w", err)
	}
	defer tx.Rollback()
	var savedAt time.Time
	err = tx.QueryRowContext(ctx, lockECSJobClaim+`
		SET document = $6::jsonb, next_at = $7, lease_id = '', lease_expires_at = NULL`+liveECSJobClaim+`
		RETURNING clock_timestamp()`, j.UID, j.RentalID, j.ID, j.MachineIndex, j.LeaseID,
		string(j.Document), sql.NullTime{Time: j.NextAt.UTC(), Valid: !j.NextAt.IsZero()}).Scan(&savedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return store.ErrComputeTaskConflict
	}
	if err != nil {
		return fmt.Errorf("save ECS job checkpoint: %w", err)
	}
	for _, receipt := range receipts {
		if err := insertECSRentalReceipt(ctx, tx, j.RentalID, receipt, savedAt); err != nil {
			return err
		}
	}
	return tx.Commit()
}
