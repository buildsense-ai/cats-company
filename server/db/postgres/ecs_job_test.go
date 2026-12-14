package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestPostgresECSJobSchemaParity(t *testing.T) {
	up, err := os.ReadFile("../migrations/postgres/000101_ecs_jobs.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(up)) != strings.TrimSpace(createECSJobs) {
		t.Fatal("startup ECS job schema differs from migration 000101")
	}
}

func seedECSJobRental(t *testing.T, db *Adapter, uid int64, rentalID string) store.ECSJob {
	t.Helper()
	now := time.Now().UTC().Truncate(time.Microsecond)
	const ready = `{"state":"ready","delivered":true,"hard_deadline":"2099-01-01T00:00:00Z"}`
	doc := `{"machines":[` + ready + `,` + ready + `,
		{"state":"ready","delivered":false,"hard_deadline":"2099-01-01T00:00:00Z"},
		{"state":"releasing","delivered":true,"hard_deadline":"2099-01-01T00:00:00Z"},
		{"state":"ready","delivered":true,"hard_deadline":"2000-01-01T00:00:00Z"}]}`
	_, err := db.db.Exec(`INSERT INTO ecs_rentals
		(id, uid, notify_bot_uid, max_units, machine_count, created_at, expires_at, confirmed_at, state, document, next_at)
		VALUES ($1, $2, 123, 100, 5, $3, $4, $3, 'active', $5::jsonb, $3)`,
		rentalID, uid, now.Add(-time.Hour), now.Add(-time.Minute), doc)
	if err != nil {
		t.Fatal(err)
	}
	return store.ECSJob{UID: uid, RentalID: rentalID, ID: "test-job", Document: json.RawMessage(`{"phase":"queued"}`), NextAt: now}
}

func TestPostgresECSJobAdmission(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	uid := createCreditTopupTestUser(t, db, "job-admission")
	j := seedECSJobRental(t, db, uid, "r1")
	j.UID++
	if err := db.CreateECSJob(ctx, j); !errors.Is(err, store.ErrComputeTaskNotFound) {
		t.Fatalf("wrong owner: %v", err)
	}
	j.UID = uid
	for _, index := range []int{-1, 2, 3, 4, 5} {
		j.MachineIndex = index
		if err := db.CreateECSJob(ctx, j); !errors.Is(err, store.ErrComputeTaskConflict) {
			t.Fatalf("invalid machine %d: %v", index, err)
		}
	}
	j.MachineIndex = 0
	for i := range 15 {
		j.ID = fmt.Sprintf("job-%d", i)
		if err := db.CreateECSJob(ctx, j); err != nil {
			t.Fatal(err)
		}
		claimed, err := db.ClaimECSJob(ctx, j.NextAt, time.Minute)
		if err != nil || claimed == nil || claimed.ID != j.ID {
			t.Fatalf("claim %d: %+v, %v", i, claimed, err)
		}
		claimed.NextAt = time.Time{}
		if err := db.SaveECSJob(ctx, *claimed, nil); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.CreateECSJob(ctx, j); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("duplicate terminal job: %v", err)
	}
	// Different machines compete for the last slot in the rental.
	results := make(chan error, 2)
	for i := range 2 {
		candidate := j
		candidate.ID, candidate.MachineIndex = fmt.Sprintf("last-%d", i), i
		go func() { results <- db.CreateECSJob(ctx, candidate) }()
	}
	a, b := <-results, <-results
	if a != nil {
		a, b = b, a
	}
	if a != nil || !errors.Is(b, store.ErrComputeTaskConflict) {
		t.Fatalf("expected one admission and one conflict: %v, %v", a, b)
	}
	other := seedECSJobRental(t, db, uid, "r2")
	other.ID = j.ID
	if err := db.CreateECSJob(ctx, other); err != nil {
		t.Fatalf("same job ID in another rental: %v", err)
	}
	for _, key := range []store.ECSJob{{UID: uid + 1, RentalID: j.RentalID, ID: j.ID}, {UID: uid, RentalID: "missing", ID: j.ID}, {UID: uid, RentalID: j.RentalID, ID: "missing"}} {
		if _, err := db.GetECSJob(ctx, key.UID, key.RentalID, key.ID); !errors.Is(err, store.ErrComputeTaskNotFound) {
			t.Fatalf("get %+v: %v", key, err)
		}
	}
}

func TestPostgresECSJobLeaseReceiptsAndReopen(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	uid := createCreditTopupTestUser(t, db, "job-worker")
	j := seedECSJobRental(t, db, uid, "r1")
	now := j.NextAt
	j.NextAt = now.Add(-time.Minute)
	if err := db.CreateECSJob(ctx, j); err != nil {
		t.Fatal(err)
	}
	other := j
	other.ID = "other"
	if err := db.CreateECSJob(ctx, other); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("second active job on same machine: %v", err)
	}
	rental, err := db.ClaimECSRental(ctx, now, time.Minute)
	if err != nil || rental == nil {
		t.Fatalf("claim rental: %+v, %v", rental, err)
	}
	claim := func(at time.Time, lease time.Duration) *store.ECSJob {
		t.Helper()
		got, err := db.ClaimECSJob(ctx, at, lease)
		if err != nil || got == nil || got.UID != uid || got.LeaseID == "" || got.LeaseID == rental.LeaseID {
			t.Fatalf("claim job: %+v, %v", got, err)
		}
		return got
	}
	stale := claim(j.NextAt, time.Second)
	if err := db.SaveECSJob(ctx, *stale, nil); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("expired claim: %v", err)
	}
	current := claim(now, time.Minute)
	if err := db.SaveECSJob(ctx, *stale, nil); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("superseded claim: %v", err)
	}
	if got, err := db.ClaimECSJob(ctx, now, time.Minute); err != nil || got != nil {
		t.Fatalf("duplicate claim: %+v, %v", got, err)
	}
	current.Document = json.RawMessage(`{"phase":"done","version":1}`)
	current.NextAt = time.Time{}
	receipt := store.ComputeTaskReceipt{ReceiptID: "ecs:r1:test-job:done", Status: "job_done", Payload: current.Document}
	conflict := receipt
	conflict.Status = "job_failed"
	if err := db.SaveECSJob(ctx, *current, []store.ComputeTaskReceipt{receipt, conflict}); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("conflicting receipts: %v", err)
	}
	got, err := db.GetECSJob(ctx, uid, j.RentalID, j.ID)
	if err != nil || got.LeaseID != "" || !got.NextAt.Equal(j.NextAt) || !strings.Contains(string(got.Document), "queued") {
		t.Fatalf("checkpoint rollback: %+v, %v", got, err)
	}
	if pending, err := db.ListUndeliveredECSRentalReceipts(ctx, 10); err != nil || len(pending) != 0 {
		t.Fatalf("receipt rollback: %+v, %v", pending, err)
	}
	if err := db.SaveECSJob(ctx, *current, []store.ComputeTaskReceipt{receipt, receipt}); err != nil {
		t.Fatal(err)
	}
	pending, err := db.ListUndeliveredECSRentalReceipts(ctx, 10)
	if err != nil || len(pending) != 1 || pending[0].QuoteID != j.RentalID || pending[0].CallerUID != uid || pending[0].NotifyBotUID != 123 || pending[0].Status != receipt.Status {
		t.Fatalf("rental receipt replay: %+v, %v", pending, err)
	}
	got, err = db.GetECSJob(ctx, uid, j.RentalID, j.ID)
	if err != nil || !got.NextAt.IsZero() {
		t.Fatalf("terminal job: %+v, %v", got, err)
	}
	j.Document = json.RawMessage(`{"phase":"collect"}`)
	j.NextAt = now.Add(time.Second)
	if err := db.ReopenECSJob(ctx, j, json.RawMessage(`{"version":0}`)); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("stale document: %v", err)
	}
	if err := db.ReopenECSJob(ctx, j, json.RawMessage(`{"version":1, "phase":"done"}`)); err != nil {
		t.Fatal(err)
	}
	if err := db.ReopenECSJob(ctx, j, j.Document); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("reopen active job: %v", err)
	}
	if got, err := db.ClaimECSJob(ctx, now, time.Minute); err != nil || got != nil {
		t.Fatalf("early collect claim: %+v, %v", got, err)
	}
	collect := claim(j.NextAt, time.Minute)
	if !strings.Contains(string(collect.Document), "collect") {
		t.Fatalf("collect document: %s", collect.Document)
	}
	collect.NextAt = time.Time{}
	if err := db.SaveECSJob(ctx, *collect, nil); err != nil {
		t.Fatal(err)
	}
	if err := db.CreateECSJob(ctx, other); err != nil {
		t.Fatal(err)
	}
	if err := db.ReopenECSJob(ctx, j, j.Document); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("another job active: %v", err)
	}
	last := claim(now, time.Minute)
	last.NextAt = time.Time{}
	if err := db.SaveECSJob(ctx, *last, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := db.RequestECSRentalRelease(ctx, uid, j.RentalID, &j.MachineIndex, now); err != nil {
		t.Fatal(err)
	}
	if err := db.ReopenECSJob(ctx, j, j.Document); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("reopen released machine: %v", err)
	}
	j.ID = "after-release"
	if err := db.CreateECSJob(ctx, j); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("create on released machine: %v", err)
	}
}

func TestPostgresECSJobSkipLocked(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	j := seedECSJobRental(t, db, createCreditTopupTestUser(t, db, "job-skip"), "r1")
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	for i := range 2 {
		j.ID, j.MachineIndex = fmt.Sprintf("job-%d", i), i
		if err := db.CreateECSJob(ctx, j); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := db.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `SELECT 1 FROM ecs_jobs WHERE job_id = 'job-0' FOR UPDATE`); err != nil {
		t.Fatal(err)
	}
	got, err := db.ClaimECSJob(ctx, j.NextAt, time.Minute)
	if err != nil || got == nil || got.ID != "job-1" || got.MachineIndex != 1 {
		t.Fatalf("skip locked: %+v, %v", got, err)
	}
}
