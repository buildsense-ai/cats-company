package postgres

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

// TestComputeTaskSettleMigrationMatchesStartupSchema keeps the 000087 migration
// and the startup upgrade byte-identical after comment stripping.
func TestComputeTaskSettleMigrationMatchesStartupSchema(t *testing.T) {
	up, err := os.ReadFile("../migrations/postgres/000087_compute_task_settle.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if got, want := stripSQLComments(string(up)), stripSQLComments(migrateComputeTaskSettle); got != want {
		t.Fatalf("000087_compute_task_settle.up.sql differs from startup migration:\n got: %s\nwant: %s", got, want)
	}
	down, err := os.ReadFile("../migrations/postgres/000087_compute_task_settle.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	for _, column := range []string{"settled_succeeded", "settled_units", "settled_at"} {
		if !strings.Contains(string(down), "DROP COLUMN IF EXISTS "+column) {
			t.Fatalf("000087 down migration must drop %s", column)
		}
	}
}

// TestPostgresComputeTaskEarlySettleThenFinish covers the split transition: the
// worker settles as soon as the job ends (receipt out, charge taken), then keeps
// tearing the nodes down and finishes later without charging again.
func TestPostgresComputeTaskEarlySettleThenFinish(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := context.Background()
	unit := store.ModelCreditUnitsPerCredit
	uid := createCreditTopupTestUser(t, db, "compute-early-settle")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:early-settle")

	quote := testComputeTaskQuote("hpc_0123456789abcdef0123456789abcdef", 300*unit)
	if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
		t.Fatalf("create quote: %v", err)
	}
	now := time.Now().UTC()
	if _, err := db.ConfirmComputeTask(ctx, uid, quote.ID, quote.MaxUnits, now); err != nil {
		t.Fatalf("confirm: %v", err)
	}
	lease := "hpc_ffffffffffffffffffffffffffffffff"
	if _, err := db.ClaimComputeTask(ctx, lease, now, now.Add(30*time.Minute)); err != nil {
		t.Fatalf("claim: %v", err)
	}
	started := now.Add(time.Minute)
	done := store.ComputeTaskProgress{
		Phase:              "slurm_done",
		QueueID:            "queue-task",
		QueueName:          "queue-task",
		ExpandOperation:    "job-expand",
		ProvisionStartedAt: &started,
		NodeIDs:            []string{"node-task"},
		NodeNames:          []string{"wn01"},
		InstanceIDs:        []string{"instance-task"},
		VolumeIDs:          []string{"volume-task"},
		SlurmJobID:         "42",
		SlurmState:         "COMPLETED",
		SlurmExitCode:      "0:0",
		SlurmNodeList:      []string{"wn01"},
		SlurmAllocatedCPUs: 2,
		SlurmElapsed:       90,
	}
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, lease, done); err != nil {
		t.Fatalf("save progress: %v", err)
	}
	settled := now.Add(3 * time.Minute)
	if err := db.SettleComputeTask(ctx, quote.ID, lease, done, unit, true, settled); err != nil {
		t.Fatalf("settle: %v", err)
	}
	// Charged immediately, receipt out, still active for the teardown.
	if account := computeTaskAccount(t, db, uid); account.PaidUnits != 999*unit {
		t.Fatalf("settle must charge the measured units only: %#v", account)
	}
	run, err := db.GetComputeTask(ctx, uid, quote.ID)
	if err != nil || run == nil {
		t.Fatalf("read settled task: %#v %v", run, err)
	}
	if run.State != store.ComputeTaskActive || run.SettledUnits == nil || *run.SettledUnits != unit ||
		run.SettledAt == nil || run.SettledSucceeded == nil || !*run.SettledSucceeded {
		t.Fatalf("settled task must stay active with its settled facts: %#v", run)
	}
	var receipts int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM compute_task_receipts WHERE quote_id = $1`, quote.ID).Scan(&receipts); err != nil {
		t.Fatalf("count receipts: %v", err)
	}
	if receipts != 1 {
		t.Fatalf("settle must write exactly one receipt, got %d", receipts)
	}
	// A replay with the same progress is a no-op even if the recomputed amount
	// drifted; the first settle keeps its money.
	if err := db.SettleComputeTask(ctx, quote.ID, lease, done, 2*unit, true, settled.Add(time.Second)); err != nil {
		t.Fatalf("replayed settle must be idempotent: %v", err)
	}
	if events := countComputeTaskLedgerEvents(t, db, uid, quote.ID, store.ModelCreditEventSettle, store.ModelCreditBucketPaid); events != 1 {
		t.Fatalf("settle must book one settle event, got %d", events)
	}

	// The teardown finishes later: terminal state, same charge, no second settle.
	released := settled.Add(6 * time.Minute)
	final := done
	final.Phase = "released"
	final.ShrinkOperation = "job-shrink"
	final.ReleasedAt = &released
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, lease, final); err != nil {
		t.Fatalf("save final progress: %v", err)
	}
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, unit, true, released); err != nil {
		t.Fatalf("finish after settle: %v", err)
	}
	doneRun, err := db.GetComputeTask(ctx, uid, quote.ID)
	if err != nil || doneRun == nil || doneRun.State != store.ComputeTaskCompleted ||
		doneRun.ChargedUnits == nil || *doneRun.ChargedUnits != unit {
		t.Fatalf("finished task must carry the settled charge: %#v %v", doneRun, err)
	}
	if doneRun.SettledAt == nil || run.SettledAt == nil || !doneRun.SettledAt.Equal(*run.SettledAt) ||
		doneRun.SettledUnits == nil || *doneRun.SettledUnits != unit ||
		doneRun.SettledSucceeded == nil || !*doneRun.SettledSucceeded {
		t.Fatalf("finish after settle must preserve the first settled facts: %#v", doneRun)
	}
	if account := computeTaskAccount(t, db, uid); account.PaidUnits != 999*unit {
		t.Fatalf("finish must not charge again: %#v", account)
	}
	if events := countComputeTaskLedgerEvents(t, db, uid, quote.ID, store.ModelCreditEventSettle, store.ModelCreditBucketPaid); events != 1 {
		t.Fatalf("finish must not book a second settle, got %d", events)
	}
	// 两阶段回执：settle 写 settled，finish 再写 final；重放不增加第三份。
	var receiptRows int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM compute_task_receipts WHERE quote_id = $1`, quote.ID).Scan(&receiptRows); err != nil || receiptRows != 2 {
		t.Fatalf("finish receipts = %d err=%v, want 2", receiptRows, err)
	}
	var eventRows int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM compute_task_receipts WHERE quote_id = $1 AND event IN ('settled','final')`, quote.ID).Scan(&eventRows); err != nil || eventRows != 2 {
		t.Fatalf("finish receipt events = %d err=%v, want 2", eventRows, err)
	}
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, unit, true, released.Add(time.Second)); err != nil {
		t.Fatalf("finish replay after release: %v", err)
	}
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM compute_task_receipts WHERE quote_id = $1`, quote.ID).Scan(&receiptRows); err != nil || receiptRows != 2 {
		t.Fatalf("finish replay receipts = %d err=%v, want 2", receiptRows, err)
	}
}

func TestComputeTaskSettledBackfillMigrationMatchesStartupSchema(t *testing.T) {
	upRaw, err := os.ReadFile("../migrations/postgres/000111_compute_task_settled_backfill.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	normalize := func(s string) string { return strings.Join(strings.Fields(stripSQLComments(s)), " ") }
	if got, want := normalize(string(upRaw)), normalize(migrateComputeTaskSettledBackfill); got != want {
		t.Fatalf("000111_compute_task_settled_backfill.up.sql differs from migrateComputeTaskSettledBackfill:\n got: %s\nwant: %s", got, want)
	}
	for _, fragment := range []string{
		"settled_at = COALESCE(settled_at, updated_at)",
		"settled_units = COALESCE(settled_units, charged_units)",
		"settled_succeeded = COALESCE(settled_succeeded, state = 'completed')",
		"ADD CONSTRAINT compute_task_terminal_settled_check",
		"settled_units = charged_units",
	} {
		if !strings.Contains(string(upRaw), fragment) {
			t.Fatalf("000111 up migration is missing %q", fragment)
		}
	}
	downRaw, err := os.ReadFile("../migrations/postgres/000111_compute_task_settled_backfill.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(downRaw), "DROP CONSTRAINT IF EXISTS compute_task_terminal_settled_check") {
		t.Fatalf("000111 down migration must drop the terminal settlement check")
	}
	source, err := os.ReadFile("schema.go")
	if err != nil {
		t.Fatal(err)
	}
	list := string(source)
	start := strings.Index(list, "statements := []string{")
	if start < 0 {
		t.Fatal("schema.go has no CreateSchema statement list")
	}
	list = list[start:]
	end := strings.Index(list, "\n\t}\n")
	if end < 0 {
		t.Fatal("schema.go statement list is incomplete")
	}
	settle := strings.Index(list[:end], "\t\tmigrateComputeTaskSettle,")
	backfill := strings.Index(list[:end], "\t\tmigrateComputeTaskSettledBackfill,")
	if settle < 0 || backfill < 0 || settle > backfill {
		t.Fatal("CreateSchema must run migrateComputeTaskSettle before migrateComputeTaskSettledBackfill")
	}
}

func TestPostgresComputeTaskSettledBackfillRepairsLegacyRows(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := context.Background()
	unit := store.ModelCreditUnitsPerCredit
	uid := createCreditTopupTestUser(t, db, "compute-settled-backfill")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:settled-backfill")
	now := time.Now().UTC()
	quote := testComputeTaskQuote("hpc_11111111111111111111111111111111", 60*unit)
	if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ConfirmComputeTask(ctx, uid, quote.ID, quote.MaxUnits, now); err != nil {
		t.Fatal(err)
	}
	lease := "hpc_ffffffffffffffffffffffffffffffff"
	if _, err := db.ClaimComputeTask(ctx, lease, now, now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	final := store.ComputeTaskProgress{Phase: "released", ReleasedAt: &now}
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, lease, final); err != nil {
		t.Fatal(err)
	}
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, unit, true, now); err != nil {
		t.Fatal(err)
	}
	// Simulate a terminal row left by the pre-000087 schema: the charge exists
	// but none of the settled_* columns do.
	legacyAt := now.Add(-time.Hour).Truncate(time.Microsecond)
	if _, err := db.db.ExecContext(ctx, `ALTER TABLE compute_tasks DROP CONSTRAINT IF EXISTS compute_task_terminal_settled_check`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.ExecContext(ctx, `UPDATE compute_tasks
		SET settled_at = NULL, settled_units = NULL, settled_succeeded = NULL, updated_at = $2
		WHERE quote_id = $1`, quote.ID, legacyAt); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.ExecContext(ctx, migrateComputeTaskSettledBackfill); err != nil {
		t.Fatal(err)
	}
	run, err := db.GetComputeTask(ctx, uid, quote.ID)
	if err != nil || run == nil || run.SettledAt == nil || run.SettledUnits == nil || run.SettledSucceeded == nil ||
		!run.SettledAt.Equal(legacyAt) || *run.SettledUnits != unit || !*run.SettledSucceeded {
		t.Fatalf("backfill must restore terminal settlement facts from the terminal row: %#v %v", run, err)
	}
	var constraints int
	if err := db.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM pg_constraint
		WHERE conname = 'compute_task_terminal_settled_check'
		  AND conrelid = 'compute_tasks'::regclass`).Scan(&constraints); err != nil || constraints != 1 {
		t.Fatalf("backfill must add the terminal settlement check: count=%d err=%v", constraints, err)
	}
}
