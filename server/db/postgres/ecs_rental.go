package postgres

import (
	"bytes"
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"time"

	"github.com/openchat/openchat/server/store"
)

var _ store.ECSRentalStore = (*Adapter)(nil)

var ecsRentalStoreID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`)

const ecsRentalColumns = `id, uid, notify_bot_uid, max_units, charged_units, release_mask,
	machine_count, created_at, expires_at, confirmed_at, state, document, lease_id`

func scanECSRental(row *sql.Row) (*store.ECSRental, error) {
	var r store.ECSRental
	var confirmed sql.NullTime
	if err := row.Scan(&r.ID, &r.UID, &r.NotifyBotUID, &r.MaxUnits, &r.ChargedUnits, &r.ReleaseMask,
		&r.MachineCount, &r.CreatedAt, &r.ExpiresAt, &confirmed, &r.State, &r.Document, &r.LeaseID); err != nil {
		return nil, err
	}
	r.ConfirmedAt = confirmed.Time
	return &r, nil
}

func validECSRentalDocument(raw json.RawMessage) bool {
	document := bytes.TrimSpace(raw)
	return len(document) > 0 && document[0] == '{' && json.Valid(document)
}

func ecsRentalHold(r *store.ECSRental) prepaidResourceHold {
	return prepaidResourceHold{Label: "ECS rental", UID: r.UID, RequestID: "ecs-rental:" + r.ID, Units: r.MaxUnits}
}

func (a *Adapter) CreateECSRentalQuote(ctx context.Context, r store.ECSRental) error {
	if !ecsRentalStoreID.MatchString(r.ID) || r.UID <= 0 || r.NotifyBotUID < 0 || r.MaxUnits <= 0 ||
		r.MachineCount < 1 || r.MachineCount > store.ECSRentalMaxMachines || r.ExpiresAt.IsZero() ||
		!validECSRentalDocument(r.Document) {
		return store.ErrComputeTaskConflict
	}
	result, err := a.db.ExecContext(ctx, `
		INSERT INTO ecs_rentals (id, uid, notify_bot_uid, max_units, machine_count, created_at, expires_at, state, document)
		VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, clock_timestamp()), $7, 'quoted', $8::jsonb)
		ON CONFLICT (id) DO NOTHING`,
		r.ID, r.UID, r.NotifyBotUID, r.MaxUnits, r.MachineCount,
		sql.NullTime{Time: r.CreatedAt, Valid: !r.CreatedAt.IsZero()}, r.ExpiresAt.UTC().Truncate(time.Microsecond), string(r.Document))
	if err != nil {
		return fmt.Errorf("create ECS rental quote: %w", err)
	}
	inserted, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("create ECS rental quote: %w", err)
	}
	if inserted == 0 {
		return store.ErrComputeTaskConflict
	}
	return nil
}

// DeleteExpiredECSRentalQuotes drops quotes whose deadline passed without a
// confirm. They hold no credits, cannot be confirmed, and are never claimed by
// the worker because an unconfirmed quote keeps next_at NULL, so keeping them
// only clutters rental listings. The table's check constraints tie state to
// confirmed_at, so a separate expired state would need a schema change.
func (a *Adapter) DeleteExpiredECSRentalQuotes(ctx context.Context, now time.Time) (int, error) {
	result, err := a.db.ExecContext(ctx, `
DELETE FROM ecs_rentals
WHERE state = $2 AND expires_at <= $1 AND lease_id = ''`,
		now.UTC(), store.ECSRentalQuoted)
	if err != nil {
		return 0, fmt.Errorf("delete expired ECS rental quotes: %w", err)
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return 0, fmt.Errorf("delete expired ECS rental quotes: %w", err)
	}
	return int(deleted), nil
}

func (a *Adapter) GetECSRental(ctx context.Context, uid int64, id string) (*store.ECSRental, error) {
	r, err := scanECSRental(a.db.QueryRowContext(ctx, `SELECT `+ecsRentalColumns+` FROM ecs_rentals WHERE id = $1 AND uid = $2`, id, uid))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read ECS rental: %w", err)
	}
	r.LeaseID = ""
	return r, nil
}

func lockOwnedECSRental(ctx context.Context, tx *sql.Tx, uid int64, id string) (*store.ECSRental, error) {
	r, err := scanECSRental(tx.QueryRowContext(ctx, `SELECT `+ecsRentalColumns+` FROM ecs_rentals WHERE id = $1 AND uid = $2 FOR UPDATE`, id, uid))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, store.ErrComputeTaskNotFound
	}
	if err != nil {
		return nil, fmt.Errorf("lock ECS rental: %w", err)
	}
	r.LeaseID = ""
	return r, nil
}

func (a *Adapter) ConfirmECSRental(ctx context.Context, uid int64, id string, maxUnits int64, now time.Time) (*store.ECSRental, error) {
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin ECS rental confirmation: %w", err)
	}
	defer tx.Rollback()

	// Match compute settlement's lock order: rental row before prepaid account.
	r, err := lockOwnedECSRental(ctx, tx, uid, id)
	if err != nil {
		return nil, err
	}
	if r.MaxUnits != maxUnits {
		return nil, store.ErrComputeTaskConflict
	}
	if r.State != store.ECSRentalQuoted {
		return r, nil
	}
	now = now.UTC().Truncate(time.Microsecond)
	if !now.Before(r.ExpiresAt) {
		return nil, store.ErrComputeQuoteExpired
	}
	if err := reservePrepaidResourceCredits(ctx, tx, ecsRentalHold(r), now); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE ecs_rentals SET confirmed_at = $2, next_at = $2, state = 'provisioning' WHERE id = $1`, id, now); err != nil {
		return nil, fmt.Errorf("confirm ECS rental: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit ECS rental confirmation: %w", err)
	}
	r.ConfirmedAt = now
	r.State = store.ECSRentalProvisioning
	return r, nil
}

func (a *Adapter) RequestECSRentalRelease(ctx context.Context, uid int64, id string, index *int, now time.Time) (*store.ECSRental, error) {
	// Re-read committed job admissions after waiting for the rental row lock.
	tx, err := a.db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
	if err != nil {
		return nil, fmt.Errorf("begin ECS rental release request: %w", err)
	}
	defer tx.Rollback()

	r, err := lockOwnedECSRental(ctx, tx, uid, id)
	if err != nil {
		return nil, err
	}
	if r.State == store.ECSRentalQuoted {
		return nil, store.ErrComputeTaskConflict
	}
	mask := (uint64(1) << r.MachineCount) - 1
	if index != nil {
		if *index < 0 || *index >= r.MachineCount {
			return nil, store.ErrComputeTaskConflict
		}
		mask = uint64(1) << *index
	}
	if r.ReleaseMask&mask == mask || r.State == store.ECSRentalSettled || r.State == store.ECSRentalFailed {
		return r, nil
	}
	if err := checkECSJobRelease(ctx, tx, id, mask&^r.ReleaseMask); err != nil {
		return nil, err
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE ecs_rentals SET release_mask = release_mask | $2, next_at = LEAST(next_at, $3)
		WHERE id = $1`, id, int64(mask), now.UTC()); err != nil {
		return nil, fmt.Errorf("request ECS rental release: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit ECS rental release request: %w", err)
	}
	r.ReleaseMask |= mask
	return r, nil
}

// AdjustECSRental applies an approved term change to one machine. The document
// is owned by the rental worker, so the change happens under the same row lock
// and is refused while a worker holds the claim. Extending reserves the extra
// credits under a per-change request id; shortening only moves the deadlines,
// because the unused part of the hold is returned when the rental settles.
func (a *Adapter) AdjustECSRental(ctx context.Context, uid int64, id string, index int, deltaSeconds int, deltaUnits int64, now time.Time, revision int64) (*store.ECSRental, error) {
	if deltaSeconds == 0 || (deltaSeconds > 0 && deltaUnits <= 0) || (deltaSeconds < 0 && deltaUnits != 0) {
		return nil, store.ErrComputeTaskConflict
	}
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin ECS rental adjustment: %w", err)
	}
	defer tx.Rollback()

	r, err := lockOwnedECSRental(ctx, tx, uid, id)
	if err != nil {
		return nil, err
	}
	if r.State != store.ECSRentalActive && r.State != store.ECSRentalProvisioning {
		return nil, store.ErrComputeTaskConflict
	}
	if index < 0 || index >= r.MachineCount || r.ReleaseMask&(1<<index) != 0 {
		return nil, store.ErrComputeTaskConflict
	}
	var claimed bool
	// lease_expires_at is NULL until the rental is first claimed, and
	// "TRUE AND NULL" is NULL, which cannot scan into a bool.
	if err := tx.QueryRowContext(ctx, `
SELECT COALESCE(lease_expires_at > $2, FALSE) FROM ecs_rentals WHERE id = $1`,
		id, now.UTC()).Scan(&claimed); err != nil {
		return nil, fmt.Errorf("read ECS rental claim: %w", err)
	}
	if claimed {
		return nil, store.ErrComputeTaskConflict
	}

	var document map[string]any
	if err := json.Unmarshal(r.Document, &document); err != nil {
		return nil, fmt.Errorf("decode ECS rental document: %w", err)
	}
	machines, _ := document["machines"].([]any)
	if index >= len(machines) {
		return nil, store.ErrComputeTaskConflict
	}
	machine, ok := machines[index].(map[string]any)
	if !ok || machine["state"] != "ready" || machine["delivered"] != true ||
		revision < 0 || revision >= 1<<53-1 || ecsRentalDocumentUnits(machine["term_revision"]) != revision {
		return nil, store.ErrComputeTaskConflict
	}
	due, err := ecsRentalDocumentTime(machine["due_at"])
	if err != nil {
		return nil, err
	}
	hard, err := ecsRentalDocumentTime(machine["hard_deadline"])
	if err != nil {
		return nil, err
	}
	spec, _ := machine["spec"].(map[string]any)
	if spec == nil {
		return nil, store.ErrComputeTaskConflict
	}
	duration := ecsRentalDocumentUnits(spec["duration_seconds"])
	if !now.Before(hard) || deltaSeconds < -86400 || deltaSeconds > 86400 ||
		duration+int64(deltaSeconds) < 60 || duration+int64(deltaSeconds) > 86400 || deltaUnits > (1<<53-1)-r.MaxUnits {
		return nil, store.ErrComputeTaskConflict
	}
	changedDue := due.Add(time.Duration(deltaSeconds) * time.Second)
	if !changedDue.After(now) || (deltaSeconds < 0 && changedDue.Before(now.Add(time.Minute))) {
		return nil, store.ErrComputeTaskConflict
	}
	machine["due_at"] = changedDue.UTC().Format(time.RFC3339Nano)
	machine["hard_deadline"] = hard.Add(changedDue.Sub(due)).UTC().Format(time.RFC3339Nano)
	spec["duration_seconds"] = duration + int64(deltaSeconds)
	machine["term_revision"] = revision + 1
	delete(machine, "reminded")
	delete(machine, "early_reminded")
	delete(machine, "remind_at")
	if lead := ecsRentalDocumentUnits(spec["remind_before_expiry_seconds"]); lead > 0 {
		remind := changedDue.Add(-time.Duration(lead) * time.Second)
		if remind.Before(now) {
			remind = now
		}
		machine["remind_at"] = remind.UTC().Format(time.RFC3339Nano)
	}
	if deltaUnits > 0 {
		machine["max_units"] = ecsRentalDocumentUnits(machine["max_units"]) + deltaUnits
	}
	updated, err := json.Marshal(document)
	if err != nil {
		return nil, fmt.Errorf("encode ECS rental document: %w", err)
	}

	if deltaUnits > 0 {
		hold := prepaidResourceHold{
			Label: "ECS rental extension",
			UID:   r.UID,
			// Zero padding keeps revision keys distinct from legacy duration keys.
			RequestID: fmt.Sprintf("ecs-rental:%s:extend:%d:%019d", r.ID, index, revision+1),
			Units:     deltaUnits,
		}
		if err := reservePrepaidResourceCredits(ctx, tx, hold, now); err != nil {
			return nil, err
		}
	}
	if _, err := tx.ExecContext(ctx, `
UPDATE ecs_rentals SET max_units = max_units + $2, document = $3, next_at = LEAST(next_at, $4)
WHERE id = $1`, id, deltaUnits, updated, now.UTC()); err != nil {
		return nil, fmt.Errorf("adjust ECS rental term: %w", err)
	}
	// Supersede queued reminders only for this machine. Keep delivered history.
	if _, err := tx.ExecContext(ctx, `DELETE FROM ecs_rental_receipts
		WHERE rental_id=$1 AND delivered_at IS NULL AND status IN ('expiring_soon','expiring')
		AND payload_json->'machine_index'=to_jsonb($2::int)`, id, index); err != nil {
		return nil, fmt.Errorf("cancel superseded ECS rental reminders: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit ECS rental adjustment: %w", err)
	}
	r.MaxUnits += deltaUnits
	r.Document = updated
	return r, nil
}

func ecsRentalDocumentTime(value any) (time.Time, error) {
	text, _ := value.(string)
	parsed, err := time.Parse(time.RFC3339Nano, text)
	if err != nil {
		parsed, err = time.Parse(time.RFC3339, text)
	}
	if err != nil {
		return time.Time{}, fmt.Errorf("read ECS rental document deadline: %w", store.ErrComputeTaskConflict)
	}
	return parsed, nil
}

func ecsRentalDocumentUnits(value any) int64 {
	units, _ := value.(float64)
	return int64(units)
}
func (a *Adapter) ClaimECSRental(ctx context.Context, now time.Time, lease time.Duration) (*store.ECSRental, error) {
	if lease < time.Microsecond {
		return nil, store.ErrComputeTaskConflict
	}
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return nil, fmt.Errorf("generate ECS rental lease: %w", err)
	}
	r, err := scanECSRental(a.db.QueryRowContext(ctx, `
		UPDATE ecs_rentals SET lease_id = $2, lease_expires_at = $3
		WHERE id = (
			SELECT id FROM ecs_rentals
			WHERE next_at <= $1 AND (lease_expires_at IS NULL OR lease_expires_at <= $1)
			ORDER BY next_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
		)
		RETURNING `+ecsRentalColumns, now.UTC(), hex.EncodeToString(token[:]), now.Add(lease).UTC()))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("claim ECS rental: %w", err)
	}
	return r, nil
}

func (a *Adapter) SaveECSRentalCreateIntent(ctx context.Context, r store.ECSRental, index int, machine json.RawMessage) error {
	if r.LeaseID == "" || index < 0 || index >= r.MachineCount || !json.Valid(machine) {
		return store.ErrComputeTaskConflict
	}
	// Only persist this machine. Other phase changes (and their receipts) are
	// committed together by SaveECSRental at the end of the worker pass.
	result, err := a.db.ExecContext(ctx, `
		UPDATE ecs_rentals
		SET document = jsonb_set(document, ARRAY['machines', $3::int::text], $4::jsonb, false)
		WHERE id = $1 AND lease_id = $2 AND lease_expires_at > clock_timestamp()
		  AND release_mask = $5 AND (document #>> ARRAY['machines', $3::int::text, 'state']) = 'prepared'`,
		r.ID, r.LeaseID, index, string(machine), int64(r.ReleaseMask))
	if err != nil {
		return fmt.Errorf("save ECS rental create intent: %w", err)
	}
	updated, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("save ECS rental create intent: %w", err)
	}
	if updated != 1 {
		return store.ErrComputeTaskConflict
	}
	return nil
}

func (a *Adapter) SaveECSRental(ctx context.Context, r store.ECSRental, next time.Time, receipts []store.ComputeTaskReceipt) error {
	if r.LeaseID == "" || !validECSRentalDocument(r.Document) || r.ChargedUnits < 0 {
		return store.ErrComputeTaskConflict
	}
	var terminal bool
	switch r.State {
	case store.ECSRentalSettled, store.ECSRentalFailed:
		terminal = true
	case store.ECSRentalProvisioning, store.ECSRentalActive, store.ECSRentalReleasing, store.ECSRentalAwaitingBill:
	default:
		return store.ErrComputeTaskConflict
	}

	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin ECS rental checkpoint: %w", err)
	}
	defer tx.Rollback()

	var current store.ECSRental
	current.ID = r.ID
	var refunded bool
	err = tx.QueryRowContext(ctx, `
		SELECT uid, max_units, release_mask, machine_count,
		       document @> '{"undelivered_hold_released":true}'::jsonb FROM ecs_rentals
		WHERE id = $1 AND lease_id = $2 AND lease_expires_at > clock_timestamp()
		FOR UPDATE`, r.ID, r.LeaseID).Scan(&current.UID, &current.MaxUnits, &current.ReleaseMask, &current.MachineCount, &refunded)
	if errors.Is(err, sql.ErrNoRows) {
		return store.ErrComputeTaskConflict
	}
	if err != nil {
		return fmt.Errorf("lock ECS rental checkpoint: %w", err)
	}
	if current.ReleaseMask != r.ReleaseMask {
		// The release path already moved next_at forward. Drop this claim so a
		// fresh worker phase can read the new mask before saving or notifying.
		if _, err := tx.ExecContext(ctx, `UPDATE ecs_rentals SET lease_id = '', lease_expires_at = NULL
			WHERE id = $1 AND lease_id = $2`, r.ID, r.LeaseID); err != nil {
			return fmt.Errorf("release stale ECS rental claim: %w", err)
		}
		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit stale ECS rental claim release: %w", err)
		}
		return store.ErrComputeTaskConflict
	}

	// Stop holding credits once every machine is irreversibly off the delivery
	// path. Do not stop tracking or releasing any late provider resources.
	undelivered := ecsRentalUndelivered(r, current.MachineCount)
	if undelivered && !refunded {
		// A version that predates early refunds can checkpoint cleanup without
		// preserving the marker. The committed base ledger still proves closure.
		err := tx.QueryRowContext(ctx, `SELECT
			COALESCE(SUM(units) FILTER (WHERE event_type = 'reserve'), 0) = $3
			AND COALESCE(SUM(units) FILTER (WHERE event_type IN ('release', 'expire')), 0) = $3
			AND COUNT(*) FILTER (WHERE event_type = 'settle') = 0
			FROM model_credit_ledger_events WHERE uid = $1 AND request_id = $2`,
			current.UID, ecsRentalHold(&current).RequestID, current.MaxUnits).Scan(&refunded)
		if err != nil {
			return fmt.Errorf("check ECS rental hold closure: %w", err)
		}
	}
	if refunded && !undelivered {
		return store.ErrComputeTaskConflict
	}
	refundBeforeCleanup := r.State == store.ECSRentalReleasing && undelivered
	settleHold := !refunded && (terminal || refundBeforeCleanup)
	var charged int64
	if terminal {
		charged = min(r.ChargedUnits, current.MaxUnits)
	}
	var savedAt time.Time
	err = tx.QueryRowContext(ctx, `
		UPDATE ecs_rentals
		SET state = $3,
		    document = CASE WHEN $9::boolean THEN jsonb_set($4::jsonb, '{undelivered_hold_released}', 'true'::jsonb)
		                    ELSE $4::jsonb - 'undelivered_hold_released' END,
		    charged_units = $5,
		    next_at = CASE WHEN $6::boolean THEN NULL ELSE COALESCE($7::timestamptz, clock_timestamp()) END,
		    lease_id = '', lease_expires_at = NULL
		WHERE id = $1 AND lease_id = $2 AND lease_expires_at > clock_timestamp() AND release_mask = $8
		RETURNING clock_timestamp()`, r.ID, r.LeaseID, r.State, string(r.Document), charged, terminal,
		sql.NullTime{Time: next, Valid: !next.IsZero()}, int64(current.ReleaseMask), refunded || refundBeforeCleanup).Scan(&savedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return store.ErrComputeTaskConflict
	}
	if err != nil {
		return fmt.Errorf("save ECS rental checkpoint: %w", err)
	}
	if settleHold {
		if err := settleECSRentalHolds(ctx, tx, &current, charged, savedAt); err != nil {
			return err
		}
	}
	for _, receipt := range receipts {
		if err := insertECSRentalReceipt(ctx, tx, r.ID, receipt, savedAt); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit ECS rental checkpoint: %w", err)
	}
	return nil
}

// ecsRentalUndelivered only accepts whole Aliyun rentals with no delivered or
// chargeable machine, and with all machines off the delivery path.
func ecsRentalUndelivered(r store.ECSRental, machineCount int) bool {
	if r.ChargedUnits != 0 || (r.State != store.ECSRentalReleasing && r.State != store.ECSRentalFailed) {
		return false
	}
	var doc struct {
		Machines []struct {
			Provider     string `json:"provider"`
			State        string `json:"state"`
			Delivered    bool   `json:"delivered"`
			ChargedUnits int64  `json:"charged_units"`
		} `json:"machines"`
	}
	if json.Unmarshal(r.Document, &doc) != nil || machineCount < 1 || len(doc.Machines) != machineCount {
		return false
	}
	for _, m := range doc.Machines {
		if m.Provider != "aliyun" || m.Delivered || m.ChargedUnits != 0 {
			return false
		}
		if m.State == "done" || r.State == store.ECSRentalReleasing && (m.State == "recovering" || m.State == "releasing") {
			continue
		}
		return false
	}
	return true
}

func insertECSRentalReceipt(ctx context.Context, tx *sql.Tx, rentalID string, receipt store.ComputeTaskReceipt, now time.Time) error {
	if receipt.ReceiptID == "" || !json.Valid(receipt.Payload) {
		return store.ErrComputeTaskConflict
	}
	if receipt.CreatedAt.IsZero() {
		receipt.CreatedAt = now
	}
	result, err := tx.ExecContext(ctx, `
		INSERT INTO ecs_rental_receipts (receipt_id, rental_id, status, payload_json, created_at)
		VALUES ($1, $2, $3, $4::jsonb, $5) ON CONFLICT (receipt_id) DO NOTHING`,
		receipt.ReceiptID, rentalID, receipt.Status, string(receipt.Payload), receipt.CreatedAt.UTC())
	if err != nil {
		return fmt.Errorf("enqueue ECS rental receipt: %w", err)
	}
	inserted, err := result.RowsAffected()
	if err != nil {
		return fmt.Errorf("enqueue ECS rental receipt: %w", err)
	}
	if inserted != 0 {
		return nil
	}
	var same bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM ecs_rental_receipts WHERE receipt_id = $1 AND rental_id = $2 AND status = $3 AND payload_json = $4::jsonb
	)`, receipt.ReceiptID, rentalID, receipt.Status, string(receipt.Payload)).Scan(&same); err != nil {
		return fmt.Errorf("check ECS rental receipt replay: %w", err)
	}
	if !same {
		return store.ErrComputeTaskConflict
	}
	return nil
}

// Both delivery and ops use the same live rental snapshot. A missing index,
// unknown state or unparseable deadline cannot establish machine expiry.
// Only transient events can expire. Job outcomes survive machine reclamation.
const ecsReceiptValidity = `
CROSS JOIN LATERAL (
    SELECT CASE WHEN jsonb_typeof(o.payload_json->'machine_index') = 'number'
                 AND o.payload_json->>'machine_index' ~ '^([0-9]|[12][0-9]|3[01])$'
                THEN (o.payload_json->>'machine_index')::int END AS idx
) target
CROSS JOIN LATERAL (SELECT r.document->'machines'->target.idx AS m) machine
CROSS JOIN LATERAL (
    SELECT (o.status IN ('ready','expiring_soon','expiring','job_reminder') AND (
        r.state IN ('releasing','awaiting_bill','settled','failed')
        OR r.document->'abort' = 'true'::jsonb
        OR (target.idx < r.machine_count AND (
            (r.release_mask & (1::bigint << target.idx)) <> 0
            OR m->>'state' IN ('releasing','recovering','awaiting_bill','done')
            OR ecs_receipt_timestamp(m->>'released_at') <= sweep.as_of
            OR ecs_receipt_timestamp(m->>'hard_deadline') <= sweep.as_of
            OR (o.status = 'expiring_soon' AND ecs_receipt_timestamp(m->>'due_at') <= sweep.as_of)
            OR (o.status = 'expiring' AND ecs_receipt_timestamp(m->>'due_at') > sweep.as_of)
        ))
        OR (o.status = 'job_reminder' AND EXISTS (
            SELECT 1 FROM ecs_jobs j WHERE j.rental_id = o.rental_id
            AND j.job_id = o.payload_json->>'job_id' AND j.next_at IS NULL
        ))
    )) IS TRUE AS expired
) validity `

// Bound each indexed scan independently. Interleave four new receipts with
// one due retry, filling unused slots from either queue. A retry re-enters at
// the end by due time. Retire obsolete rows without losing replay history.
func (a *Adapter) ListUndeliveredECSRentalReceipts(ctx context.Context, limit int) ([]store.ComputeTaskReceipt, error) {
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	rows, err := a.db.QueryContext(ctx, `
		WITH candidates AS (
			(SELECT * FROM ecs_rental_receipts
			 WHERE delivered_at IS NULL AND suppressed_at IS NULL AND delivery_attempts = 0
			 ORDER BY created_at, receipt_id LIMIT 2 * $1::bigint)
			UNION ALL
			(SELECT * FROM ecs_rental_receipts
			 WHERE delivered_at IS NULL AND suppressed_at IS NULL AND delivery_attempts > 0
			 AND COALESCE(next_attempt_at, created_at) <= statement_timestamp()
			 ORDER BY COALESCE(next_attempt_at, created_at), receipt_id LIMIT 2 * $1::bigint)
		), checked AS MATERIALIZED (
			SELECT o.*, r.uid, r.notify_bot_uid, validity.expired
			FROM candidates o JOIN ecs_rentals r ON r.id = o.rental_id
			CROSS JOIN (SELECT statement_timestamp() AS as_of) sweep `+ecsReceiptValidity+`
		), retired AS (
			UPDATE ecs_rental_receipts o SET suppressed_at = statement_timestamp(), next_attempt_at = NULL
			FROM checked c WHERE c.expired AND o.receipt_id = c.receipt_id
			AND o.delivered_at IS NULL AND o.suppressed_at IS NULL
		), ranked AS (
			SELECT *, row_number() OVER (PARTITION BY delivery_attempts > 0
				ORDER BY COALESCE(next_attempt_at, created_at), receipt_id) AS pos
			FROM checked WHERE NOT expired
		)
		SELECT receipt_id, rental_id, uid, notify_bot_uid, status, payload_json, delivery_attempts, created_at
		FROM ranked
		ORDER BY CASE WHEN $1 = 1 THEN COALESCE(next_attempt_at, created_at) END,
			(pos - 1) / CASE WHEN delivery_attempts = 0 THEN LEAST(4, GREATEST(1, $1-1)) ELSE 1 END,
			delivery_attempts > 0, pos LIMIT $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("list undelivered ECS rental receipts: %w", err)
	}
	defer rows.Close()
	var receipts []store.ComputeTaskReceipt
	for rows.Next() {
		var r store.ComputeTaskReceipt
		if err := rows.Scan(&r.ReceiptID, &r.QuoteID, &r.CallerUID, &r.NotifyBotUID,
			&r.Status, &r.Payload, &r.DeliveryAttempts, &r.CreatedAt); err != nil {
			return nil, fmt.Errorf("scan ECS rental receipt: %w", err)
		}
		receipts = append(receipts, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate ECS rental receipts: %w", err)
	}
	return receipts, nil
}

func (a *Adapter) MarkECSRentalReceiptDelivered(ctx context.Context, receiptID string) error {
	if _, err := a.db.ExecContext(ctx, `UPDATE ecs_rental_receipts SET delivered_at = clock_timestamp(), next_attempt_at = NULL
		WHERE receipt_id = $1 AND delivered_at IS NULL AND suppressed_at IS NULL`, receiptID); err != nil {
		return fmt.Errorf("mark ECS rental receipt delivered: %w", err)
	}
	return nil
}

// SuppressECSRentalReceipt retires a receipt whose only possible recipient is
// gone. It is deliberately not a delivery: delivered_at stays NULL so audits
// keep reporting the receipt as never delivered.
func (a *Adapter) SuppressECSRentalReceipt(ctx context.Context, receiptID string) error {
	if _, err := a.db.ExecContext(ctx, `UPDATE ecs_rental_receipts SET suppressed_at = clock_timestamp(), next_attempt_at = NULL
		WHERE receipt_id = $1 AND delivered_at IS NULL AND suppressed_at IS NULL`, receiptID); err != nil {
		return fmt.Errorf("suppress ECS rental receipt: %w", err)
	}
	return nil
}

func (a *Adapter) TouchECSRentalReceiptDelivery(ctx context.Context, receiptID string) error {
	// 10s, 20s, 40s, ... up to five minutes. Pre-upgrade rows may already
	// have very high attempt counts, so bound both the shift and increment.
	if _, err := a.db.ExecContext(ctx, `UPDATE ecs_rental_receipts SET
		next_attempt_at = clock_timestamp() + interval '1 second' * LEAST(300, 10 << LEAST(delivery_attempts, 5)),
		delivery_attempts = LEAST(delivery_attempts, 2147483646) + 1
		WHERE receipt_id = $1 AND delivered_at IS NULL AND suppressed_at IS NULL`, receiptID); err != nil {
		return fmt.Errorf("touch ECS rental receipt delivery: %w", err)
	}
	return nil
}

// Base and extension reservations have independent ledger keys and monthly lots.
// Validate the complete set before consuming it in order, in the same transaction
// as the terminal state. Also covers legacy orders waiting for a bill after renewal.
func settleECSRentalHolds(ctx context.Context, tx *sql.Tx, r *store.ECSRental, charged int64, now time.Time) error {
	base := ecsRentalHold(r)
	rows, err := tx.QueryContext(ctx, `
		SELECT request_id, SUM(units), bool_and(event_type = 'reserve')
		FROM model_credit_ledger_events
		WHERE uid=$1 AND request_id LIKE 'ecs-rental:%' AND split_part(request_id, ':', 2)=$2
		  AND (request_id=$3 OR request_id ~ '^ecs-rental:[A-Za-z0-9_-]+:extend:[0-9]+:[0-9]+$')
		GROUP BY request_id ORDER BY (request_id=$3) DESC, min(created_at), request_id`, r.UID, r.ID, base.RequestID)
	if err != nil {
		return fmt.Errorf("list ECS rental holds: %w", err)
	}
	defer rows.Close()
	var holds []prepaidResourceHold
	remaining := r.MaxUnits
	for rows.Next() {
		hold := base
		var open bool
		if err := rows.Scan(&hold.RequestID, &hold.Units, &open); err != nil {
			return fmt.Errorf("scan ECS rental hold: %w", err)
		}
		if !open || hold.Units <= 0 || hold.Units > remaining || (len(holds) == 0 && hold.RequestID != base.RequestID) {
			return fmt.Errorf("inconsistent ECS rental hold: %w", store.ErrModelCreditConflict)
		}
		remaining -= hold.Units
		holds = append(holds, hold)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read ECS rental holds: %w", err)
	}
	if remaining != 0 || charged < 0 || charged > r.MaxUnits {
		return fmt.Errorf("inconsistent ECS rental total: %w", store.ErrModelCreditConflict)
	}
	for i, hold := range holds {
		used := min(charged, hold.Units)
		if err := settlePrepaidResourceCredits(ctx, tx, hold, used, i == 0, now); err != nil {
			return err
		}
		charged -= used
	}
	return nil
}
