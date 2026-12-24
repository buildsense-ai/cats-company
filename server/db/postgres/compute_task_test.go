package postgres

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

// Cats 算力任务的契约：
//   - 报价是写一次就不能改的快照，重放同一条款是幂等的，换条款是冲突；
//   - 确认才预占（整笔上限，monthly -> paid，gift 不动，欠债拒绝），重放不二次扣费；
//   - 领任务给唯一租约，没有可领的任务返回 (nil, nil)；
//   - 保存/结束都被租约 + 期限 fence 住，旧 worker 改不动别人的任务；
//   - 结束按实际用量结算、未用部分按批次退回；逐字相同的终态重放不动钱，冲突重放被拒。

// computeTaskMigrationSQL 读指定方向的迁移脚本。
func computeTaskMigrationSQL(t *testing.T, direction string) string {
	t.Helper()
	b, err := os.ReadFile("../migrations/postgres/000083_compute_tasks." + direction + ".sql")
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// stripSQLComments drops `--` lines so the numbered migration can carry a header
// the startup constant does not repeat.
func stripSQLComments(script string) string {
	lines := strings.Split(script, "\n")
	kept := make([]string, 0, len(lines))
	for _, line := range lines {
		if strings.HasPrefix(strings.TrimSpace(line), "--") {
			continue
		}
		kept = append(kept, line)
	}
	return strings.Join(strings.Fields(strings.Join(kept, "\n")), " ")
}

// The startup constant and the numbered migration must stay one script: a fresh
// CreateSchema and an adopted database must end up with the same tables.
func TestComputeTaskMigrationMatchesStartupSchema(t *testing.T) {
	up := stripSQLComments(computeTaskMigrationSQL(t, "up"))
	want := stripSQLComments(createComputeTaskTables)
	if up != want {
		t.Fatalf("000083_compute_tasks.up.sql differs from createComputeTaskTables:\n got: %s\nwant: %s", up, want)
	}
	down := computeTaskMigrationSQL(t, "down")
	for _, dropped := range []string{
		"DROP TABLE IF EXISTS compute_tasks;",
		"DROP TABLE IF EXISTS compute_task_quotes;",
		"DROP FUNCTION IF EXISTS guard_compute_task_quote();",
	} {
		if !strings.Contains(down, dropped) {
			t.Fatalf("down migration is missing %q", dropped)
		}
	}
	tasks, quotes := strings.Index(down, "compute_tasks"), strings.Index(down, "compute_task_quotes")
	if tasks < 0 || quotes < 0 || tasks > quotes {
		t.Fatal("down migration must drop compute_tasks before compute_task_quotes")
	}
	source, err := os.ReadFile("schema.go")
	if err != nil {
		t.Fatal(err)
	}
	statements := string(source)
	start := strings.Index(statements, "statements := []string{")
	if start < 0 {
		t.Fatal("schema.go has no CreateSchema statement list")
	}
	list := statements[start:]
	end := strings.Index(list, "\n\t}\n")
	if end < 0 || !strings.Contains(list[:end], "\t\tcreateComputeTaskTables,") {
		t.Fatal("CreateSchema does not run createComputeTaskTables")
	}
}

// TestComputeTaskQuoteValidation keeps the offer that never reaches the database
// from being silently different from the offer that does.
func TestComputeTaskQuoteValidation(t *testing.T) {
	quote := testComputeTaskQuote("hpc_0123456789abcdef0123456789abcdef", 300*store.ModelCreditUnitsPerCredit)
	if _, err := encodeComputeTaskQuote(1, quote); err != nil {
		t.Fatalf("a well formed quote must encode: %v", err)
	}
	for name, mutate := range map[string]func(*store.ComputeTaskQuote){
		"short id":     func(q *store.ComputeTaskQuote) { q.ID = "hpc_1" },
		"no SKU":       func(q *store.ComputeTaskQuote) { q.SKU = "  " },
		"no wall time": func(q *store.ComputeTaskQuote) { q.Spec.WallSeconds = 0 },
		"no increment": func(q *store.ComputeTaskQuote) { q.Rate.IncrementSeconds = 0 },
		"no ceiling":   func(q *store.ComputeTaskQuote) { q.MaxUnits = 0 },
		"no expiry":    func(q *store.ComputeTaskQuote) { q.ExpiresAt = time.Time{} },
	} {
		broken := quote
		mutate(&broken)
		if _, err := encodeComputeTaskQuote(1, broken); !errors.Is(err, store.ErrComputeTaskConflict) {
			t.Fatalf("%s must be refused, got %v", name, err)
		}
	}
	if _, err := encodeComputeTaskQuote(0, quote); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a quote without an owner must be refused, got %v", err)
	}
	for _, token := range []string{"hpc_0123456789abcdef0123456789abcdef", strings.Repeat("a", 64)} {
		if !validComputeTaskToken(token) {
			t.Fatalf("%q must be a valid compute task token", token)
		}
	}
	for _, token := range []string{"", "short", "hpc 1", "../etc/passwd", strings.Repeat("a", 65), "-hpc_0123456789abcdef"} {
		if validComputeTaskToken(token) {
			t.Fatalf("%q must not be a valid compute task token", token)
		}
	}
}

func testComputeTaskQuote(id string, maxUnits int64) store.ComputeTaskQuote {
	return store.ComputeTaskQuote{
		ID:      id,
		Spec:    store.ComputeTaskSpec{Nodes: 1, LogicalCPUs: 2, MemoryMiB: 2048, WallSeconds: 120},
		SKU:     "cats-cpu-2x4",
		SKUCPUs: 2, SKUMemoryMiB: 4096,
		Rate: store.ComputeTaskRate{
			UnitsPerNodePeriod: store.ModelCreditUnitsPerCredit,
			PeriodSeconds:      3600,
			IncrementSeconds:   60,
		},
		MaxUnits:       maxUnits,
		MaxNodeSeconds: 1400,
		ExpiresAt:      time.Now().UTC().Add(5 * time.Minute),
	}
}

func newComputeTaskTestAdapter(t *testing.T) *Adapter {
	t.Helper()
	rawDSN := os.Getenv("CATS_PG_TEST_DSN")
	if rawDSN == "" {
		t.Skip("set CATS_PG_TEST_DSN to run PostgreSQL integration tests")
	}
	schemaName := fmt.Sprintf("cats_compute_task_%d", time.Now().UnixNano())
	base := &Adapter{}
	if err := base.Open(rawDSN); err != nil {
		t.Fatalf("open base postgres connection: %v", err)
	}
	t.Cleanup(func() { base.Close() })
	if _, err := base.db.Exec(`CREATE SCHEMA ` + quoteIdent(schemaName)); err != nil {
		t.Fatalf("create compute task test schema: %v", err)
	}
	t.Cleanup(func() { base.db.Exec(`DROP SCHEMA ` + quoteIdent(schemaName) + ` CASCADE`) })
	db := &Adapter{}
	if err := db.Open(dsnWithSearchPath(t, rawDSN, schemaName)); err != nil {
		t.Fatalf("open compute task test schema: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	if err := db.CreateSchema(); err != nil {
		t.Fatalf("create compute task schema objects: %v", err)
	}
	testPostgresMigrationFiles(t, db)
	return db
}

func grantComputeTaskCredits(t *testing.T, db *Adapter, uid int64, bucket string, credits int64, key string) {
	t.Helper()
	if _, err := db.GrantModelCredits(context.Background(), store.ModelCreditGrantInput{
		UID: uid, Bucket: bucket, Units: credits * store.ModelCreditUnitsPerCredit, IdempotencyKey: key,
	}); err != nil {
		t.Fatalf("grant %s credit: %v", bucket, err)
	}
}

func computeTaskAccount(t *testing.T, db *Adapter, uid int64) *store.ModelCreditAccount {
	t.Helper()
	account, err := db.GetModelCreditAccount(context.Background(), uid)
	if err != nil {
		t.Fatalf("read compute task account %d: %v", uid, err)
	}
	return account
}

func countComputeTaskLedgerEvents(t *testing.T, db *Adapter, uid int64, requestID, eventType, bucket string) int {
	t.Helper()
	var count int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM model_credit_ledger_events
		WHERE uid = $1 AND request_id = $2 AND event_type = $3 AND bucket = $4`,
		uid, requestID, eventType, bucket).Scan(&count); err != nil {
		t.Fatalf("count compute task ledger events: %v", err)
	}
	return count
}

// TestPostgresComputeTaskReserveSettleAndRelease 走完整条链路：报价 -> 确认（整笔
// 预占）-> 领取 -> 保存 -> 结束（按实际用量结算 + 按批次退回）。
func TestPostgresComputeTaskReserveSettleAndRelease(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := context.Background()
	unit := store.ModelCreditUnitsPerCredit
	uid := createCreditTopupTestUser(t, db, "compute-task-buyer")
	other := createCreditTopupTestUser(t, db, "compute-task-stranger")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:compute-task")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketMonthly, 200, "monthly:compute-task")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketGift, 50, "gift:compute-task")

	quote := testComputeTaskQuote("hpc_0123456789abcdef0123456789abcdef", 300*unit)
	if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
		t.Fatalf("create compute task quote: %v", err)
	}
	// 同一条款重放是幂等的；换一个上限就是另一笔交易。
	if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
		t.Fatalf("replaying the same quote must be idempotent: %v", err)
	}
	repriced := quote
	repriced.MaxUnits = quote.MaxUnits - unit
	if err := db.CreateComputeTaskQuote(ctx, uid, repriced); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("repricing a stored quote must be refused, got %v", err)
	}

	// 读取是按 uid 限定的：别人拿到同一个 id 什么也读不到。
	if run, err := db.GetComputeTask(ctx, other, quote.ID); err != nil || run != nil {
		t.Fatalf("another account must not read the quote: run=%#v err=%v", run, err)
	}
	quoted, err := db.GetComputeTask(ctx, uid, quote.ID)
	if err != nil || quoted == nil {
		t.Fatalf("read quoted task: %#v %v", quoted, err)
	}
	if quoted.State != store.ComputeTaskQuoted || quoted.ConfirmedAt != nil || quoted.ID != quote.ID ||
		quoted.Spec != quote.Spec || quoted.MaxUnits != quote.MaxUnits || quoted.Rate != quote.Rate {
		t.Fatalf("quoted run does not echo the offer: %#v", quoted)
	}
	if claimed, err := db.ClaimComputeTask(ctx, "hpc_33333333333333333333333333333333", time.Now(), time.Now().Add(time.Minute)); err != nil || claimed != nil {
		t.Fatalf("an unconfirmed quote must not be claimable: %#v %v", claimed, err)
	}
	if _, err := db.ConfirmComputeTask(ctx, other, quote.ID, quote.MaxUnits, time.Now()); !errors.Is(err, store.ErrComputeTaskNotFound) {
		t.Fatalf("another account must not confirm the quote: %v", err)
	}

	// 回显的上限必须和报价逐字相等。
	if _, err := db.ConfirmComputeTask(ctx, uid, quote.ID, quote.MaxUnits-unit, time.Now().UTC()); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a mismatched confirmed ceiling must be refused, got %v", err)
	}
	if account := computeTaskAccount(t, db, uid); account.PaidUnits != 1000*unit || account.MonthlyUnits != 200*unit {
		t.Fatalf("a refused confirmation must not touch the balance: %#v", account)
	}

	now := time.Now().UTC()
	queued, err := db.ConfirmComputeTask(ctx, uid, quote.ID, quote.MaxUnits, now)
	if err != nil || queued == nil {
		t.Fatalf("confirm compute task: %#v %v", queued, err)
	}
	if queued.State != store.ComputeTaskQueued || queued.ConfirmedAt == nil {
		t.Fatalf("confirmed task must be queued with a timestamp: %#v", queued)
	}
	if _, err := db.db.ExecContext(ctx, `DELETE FROM users WHERE id = $1`, uid); err == nil || !strings.Contains(err.Error(), "compute task must settle before deletion") {
		t.Fatalf("deleting the account must preserve a queued task for worker cleanup: %v", err)
	}
	// 整笔上限预占：monthly 200 先扣光，再扣 100 的 paid；gift 永远不动。
	if account := computeTaskAccount(t, db, uid); account.MonthlyUnits != 0 || account.PaidUnits != 900*unit || account.GiftUnits != 50*unit {
		t.Fatalf("confirmation must hold monthly then paid and leave gift alone: %#v", account)
	}
	// 重放确认不二次扣费。
	if replay, err := db.ConfirmComputeTask(ctx, uid, quote.ID, quote.MaxUnits, now.Add(time.Minute)); err != nil ||
		replay == nil || replay.State != store.ComputeTaskQueued {
		t.Fatalf("replayed confirmation must return the same task: %#v %v", replay, err)
	}
	if account := computeTaskAccount(t, db, uid); account.MonthlyUnits != 0 || account.PaidUnits != 900*unit {
		t.Fatalf("replayed confirmation must not reserve twice: %#v", account)
	}
	if events := countComputeTaskLedgerEvents(t, db, uid, quote.ID, store.ModelCreditEventReserve, store.ModelCreditBucketMonthly); events != 1 {
		t.Fatalf("confirmation must book exactly one monthly reserve event, got %d", events)
	}

	// 领取：只有 queued 的任务可以被领走，租约写进返回行。
	lease := "hpc_ffffffffffffffffffffffffffffffff"
	active, err := db.ClaimComputeTask(ctx, lease, now, now.Add(45*time.Second))
	if err != nil || active == nil {
		t.Fatalf("claim compute task: %#v %v", active, err)
	}
	if active.State != store.ComputeTaskActive || active.Lease != lease || active.ID != quote.ID {
		t.Fatalf("claimed task must carry the lease: %#v", active)
	}
	if idle, err := db.ClaimComputeTask(ctx, "hpc_11111111111111111111111111111111", now, now.Add(45*time.Second)); err != nil || idle != nil {
		t.Fatalf("nothing else is claimable: run=%#v err=%v", idle, err)
	}

	// 保存进度被租约 fence：别人的租约改不动这一行。
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, "hpc_22222222222222222222222222222222",
		store.ComputeTaskProgress{Phase: "stolen"}); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a foreign lease must not save progress, got %v", err)
	}
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, lease,
		store.ComputeTaskProgress{Phase: "provisioning", SlurmJobID: "job-7"}); err != nil {
		t.Fatalf("save progress: %v", err)
	}
	if run, err := db.GetComputeTask(ctx, uid, quote.ID); err != nil || run.Progress.SlurmJobID != "job-7" {
		t.Fatalf("saved progress must be readable: %#v %v", run, err)
	}

	// 结束：别人的租约被拒，真正的租约按实际用量结算。
	final := store.ComputeTaskProgress{Phase: "released", SlurmJobID: "job-7", SlurmExitCode: "0:0", ReleasedAt: &now}
	if err := db.FinishComputeTask(ctx, quote.ID, "hpc_22222222222222222222222222222222",
		final, 120*unit, true, now); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a foreign lease must not finish the task, got %v", err)
	}
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, 120*unit, true, now); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("finish with a different progress snapshot must conflict, got %v", err)
	}
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, lease, final); err != nil {
		t.Fatalf("save final progress: %v", err)
	}
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, quote.MaxUnits+unit, true, now); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a charge above the ceiling must be refused, got %v", err)
	}
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, 120*unit, true, now); err != nil {
		t.Fatalf("finish compute task: %v", err)
	}
	// 消费 120：monthly 付 120，退回 80 monthly 与 100 paid，余额 = 1200 - 120。
	if account := computeTaskAccount(t, db, uid); account.MonthlyUnits != 80*unit || account.PaidUnits != 1000*unit ||
		account.GiftUnits != 50*unit || account.DebtUnits != 0 {
		t.Fatalf("finish must charge the measured units and return the rest: %#v", account)
	}
	done, err := db.GetComputeTask(ctx, uid, quote.ID)
	if err != nil || done == nil || done.State != store.ComputeTaskCompleted ||
		done.ChargedUnits == nil || *done.ChargedUnits != 120*unit || done.Lease != "" {
		t.Fatalf("finished task must carry the charge and drop the lease: %#v %v", done, err)
	}
	if done.SettledAt == nil || done.SettledUnits == nil || *done.SettledUnits != 120*unit ||
		done.SettledSucceeded == nil || !*done.SettledSucceeded {
		t.Fatalf("direct finish must stamp settled facts: %#v", done)
	}
	if events := countComputeTaskLedgerEvents(t, db, uid, quote.ID, store.ModelCreditEventSettle, store.ModelCreditBucketMonthly); events != 1 {
		t.Fatalf("finish must book one monthly settle event, got %d", events)
	}
	if events := countComputeTaskLedgerEvents(t, db, uid, quote.ID, store.ModelCreditEventRelease, store.ModelCreditBucketMonthly); events != 1 {
		t.Fatalf("finish must return the unused monthly hold, got %d release events", events)
	}

	// 逐字相同的终态重放：成功回执，不动钱。
	before := computeTaskAccount(t, db, uid)
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, 120*unit, true, now.Add(time.Minute)); err != nil {
		t.Fatalf("an identical terminal replay must succeed: %v", err)
	}
	if after := computeTaskAccount(t, db, uid); *after != *before {
		t.Fatalf("an identical terminal replay must not move money: before=%#v after=%#v", before, after)
	}
	if events := countComputeTaskLedgerEvents(t, db, uid, quote.ID, store.ModelCreditEventSettle, store.ModelCreditBucketMonthly); events != 1 {
		t.Fatalf("a replayed finish must not book a second settle, got %d", events)
	}
	// 冲突的终态重放：换金额或换结果都拒绝。
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, 100*unit, true, now); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a conflicting terminal replay must be refused, got %v", err)
	}
	if err := db.FinishComputeTask(ctx, quote.ID, lease, final, 120*unit, false, now); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a different terminal state must be refused, got %v", err)
	}
}

// TestPostgresComputeTaskExpiryAndLeaseFence 覆盖过期报价、过期租约和租约唯一性：
// 报价过期不能再确认，租约过期的任务可以被重新领走，旧 worker 从此写不动它。
func TestPostgresComputeTaskExpiryAndLeaseFence(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := context.Background()
	unit := store.ModelCreditUnitsPerCredit
	uid := createCreditTopupTestUser(t, db, "compute-task-lease")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:compute-task-lease")

	expired := testComputeTaskQuote("hpc_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", 60*unit)
	expired.ExpiresAt = time.Now().UTC().Add(-time.Minute)
	if err := db.CreateComputeTaskQuote(ctx, uid, expired); err != nil {
		t.Fatalf("create expired quote: %v", err)
	}
	if _, err := db.ConfirmComputeTask(ctx, uid, expired.ID, expired.MaxUnits, time.Now().UTC()); !errors.Is(err, store.ErrComputeQuoteExpired) {
		t.Fatalf("an expired quote must not be confirmed, got %v", err)
	}
	if account := computeTaskAccount(t, db, uid); account.PaidUnits != 1000*unit {
		t.Fatalf("a refused expired confirmation must not hold anything: %#v", account)
	}

	quote := testComputeTaskQuote("hpc_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", 60*unit)
	if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
		t.Fatalf("create compute task quote: %v", err)
	}
	now := time.Now().UTC()
	if _, err := db.ConfirmComputeTask(ctx, uid, quote.ID, quote.MaxUnits, now); err != nil {
		t.Fatalf("confirm compute task: %v", err)
	}

	// 领取一个一秒钟后就到期的租约，模拟 worker 掉线。
	dead := "hpc_cccccccccccccccccccccccccccccccc"
	if run, err := db.ClaimComputeTask(ctx, dead, now, now.Add(time.Second)); err != nil || run == nil {
		t.Fatalf("claim compute task: %#v %v", run, err)
	}
	// 同一个租约不能再挂到第二个任务上。
	second := testComputeTaskQuote("hpc_dddddddddddddddddddddddddddddddd", 60*unit)
	if err := db.CreateComputeTaskQuote(ctx, uid, second); err != nil {
		t.Fatalf("create second quote: %v", err)
	}
	if _, err := db.ConfirmComputeTask(ctx, uid, second.ID, second.MaxUnits, now); err != nil {
		t.Fatalf("confirm second quote: %v", err)
	}
	if _, err := db.ClaimComputeTask(ctx, dead, now, now.Add(time.Minute)); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a lease already in use must be refused, got %v", err)
	}
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, dead, store.ComputeTaskProgress{Phase: "working"}); err != nil {
		t.Fatalf("renew active lease: %v", err)
	}
	secondLease := "hpc_22222222222222222222222222222222"
	secondRun, err := db.ClaimComputeTask(ctx, secondLease, now, now.Add(store.ComputeTaskLeaseTTL))
	if err != nil || secondRun == nil || secondRun.ID != second.ID {
		t.Fatalf("claim second task: %#v %v", secondRun, err)
	}
	if err := db.FinishComputeTask(ctx, second.ID, secondLease, store.ComputeTaskProgress{}, 0, false, now); err != nil {
		t.Fatalf("release second task: %v", err)
	}
	if run, err := db.ClaimComputeTask(ctx, secondLease, now.Add(2*time.Second), now.Add(time.Minute)); err != nil || run != nil {
		t.Fatalf("heartbeat must prevent early reclaim: %#v %v", run, err)
	}
	var leaseDeadline time.Time
	if err := db.db.QueryRow(`SELECT lease_expires_at FROM compute_tasks WHERE quote_id = $1`, quote.ID).Scan(&leaseDeadline); err != nil {
		t.Fatal(err)
	}

	// 到期后重新领取：换租约，旧租约的保存和结束都被 fence 掉。
	later := leaseDeadline.Add(time.Second)
	fresh := "hpc_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	reclaimed, err := db.ClaimComputeTask(ctx, fresh, later, later.Add(45*time.Second))
	if err != nil || reclaimed == nil || reclaimed.Lease != fresh || reclaimed.ID != quote.ID {
		t.Fatalf("an expired lease must be re-claimable: %#v %v", reclaimed, err)
	}
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, dead, store.ComputeTaskProgress{Phase: "stale"}); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a replaced worker must not save progress, got %v", err)
	}
	final := store.ComputeTaskProgress{Phase: "released", ReleasedAt: &later}
	if err := db.FinishComputeTask(ctx, quote.ID, dead, final, 0, true, later); !errors.Is(err, store.ErrComputeTaskConflict) {
		t.Fatalf("a replaced worker must not finish the task, got %v", err)
	}
	if err := db.SaveComputeTaskProgress(ctx, quote.ID, fresh, final); err != nil {
		t.Fatalf("save final progress after reclaim: %v", err)
	}
	// 零用量结束：整笔预占退回，余额回到预占前。
	if err := db.FinishComputeTask(ctx, quote.ID, fresh, final, 0, false, later); err != nil {
		t.Fatalf("finish with zero measured usage: %v", err)
	}
	if account := computeTaskAccount(t, db, uid); account.PaidUnits != 1000*unit {
		t.Fatalf("a zero-usage finish must return the whole hold: %#v", account)
	}
	failed, err := db.GetComputeTask(ctx, uid, quote.ID)
	if err != nil || failed == nil || failed.State != store.ComputeTaskFailed ||
		failed.ChargedUnits == nil || *failed.ChargedUnits != 0 {
		t.Fatalf("a failed run must keep its zero charge: %#v %v", failed, err)
	}
}

func TestPostgresComputeTaskStallRecoveryPreservesCloudIntent(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := t.Context()
	now := time.Now().UTC()
	confirmed := now.Add(-time.Hour)
	cutoff := now.Add(-30 * time.Minute)
	uid := createCreditTopupTestUser(t, db, "compute-stall-recovery")
	unit := store.ModelCreditUnitsPerCredit
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:stall-recovery")

	cases := []struct {
		state, progress string
		admitted        int
	}{
		{store.ComputeTaskActive, `{"phase":"prepare","queue_name":"safe-queue"}`, 1},
		{store.ComputeTaskActive, `{"phase":"expand_intent","queue_id":"queue-1"}`, 1},
		{store.ComputeTaskQueued, `{"phase":"expand_sent","queue_id":"legacy-queue","expand_operation":"receipt"}`, 0},
		{store.ComputeTaskQueued, `{}`, 0},
	}
	ids := make([]string, len(cases))
	for i, tc := range cases {
		id := fmt.Sprintf("hpc_%032x", i+1)
		ids[i] = id
		quote := testComputeTaskQuote(id, 60*unit)
		if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
			t.Fatal(err)
		}
		at := confirmed
		if i == len(cases)-1 {
			at = now
		}
		if _, err := db.ConfirmComputeTask(ctx, uid, id, quote.MaxUnits, at); err != nil {
			t.Fatal(err)
		}
		lease := ""
		var deadline *time.Time
		if tc.state == store.ComputeTaskActive {
			lease, deadline = id, &confirmed
		}
		if _, err := db.db.ExecContext(ctx, `UPDATE compute_tasks SET state = $2, progress = $3::jsonb,
			admitted_nodes = $4, updated_at = $5, lease = $6, lease_expires_at = $7 WHERE quote_id = $1`,
			id, tc.state, tc.progress, tc.admitted, confirmed, lease, deadline); err != nil {
			t.Fatal(err)
		}
	}
	for i, want := range []bool{true, false} {
		if got, err := db.RequeueStalledComputeTask(ctx, ids[i], cutoff, now); err != nil || got != want {
			t.Fatalf("requeue %s = %t, %v; want %t", ids[i], got, err, want)
		}
	}
	for _, id := range ids[2:] {
		if changed, err := db.expireQueuedComputeTask(ctx, id, cutoff, now); err != nil || changed {
			t.Fatalf("locked expiry of %s = %t, %v", id, changed, err)
		}
	}
	if count, err := db.ExpireQueuedComputeTasks(ctx, cutoff, 10); err != nil || count != 1 {
		t.Fatalf("expire safe requeue = %d, %v; want one refund", count, err)
	}
	if count, err := db.ExpireQueuedComputeTasks(ctx, cutoff, 10); err != nil || count != 0 {
		t.Fatalf("expire replay = %d, %v", count, err)
	}
	if got := computeTaskAccount(t, db, uid).PaidUnits; got != 820*unit {
		t.Fatalf("paid balance = %d; want exactly one returned hold", got)
	}

	policy := store.ComputeTaskAdmissionPolicy{MaxTotalNodes: 1, MaxConcurrentTasks: 1, MaxUserTasks: 1}
	for i, wantID := range []string{ids[2], ids[1]} {
		lease := fmt.Sprintf("hpc_%032x", 101+i)
		claimed, err := db.ClaimComputeTaskWithPolicy(ctx, lease, now, now.Add(time.Minute), policy)
		if err != nil || claimed == nil || claimed.ID != wantID || claimed.Progress.QueueID == "" {
			t.Fatalf("recovery claim %s = %+v, %v", wantID, claimed, err)
		}
		if i == 0 && claimed.Progress.ExpandOperation != "receipt" {
			t.Fatal("recovery claim lost the expansion receipt")
		}
	}
	if claimed, err := db.ClaimComputeTaskWithPolicy(ctx, "hpc_ffffffffffffffffffffffffffffffff", now, now.Add(time.Minute), policy); err != nil || claimed != nil {
		t.Fatalf("ordinary claim exceeded capacity during recovery: %+v, %v", claimed, err)
	}
}

func TestPostgresComputeTaskAdmissionLimits(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := context.Background()
	unit := store.ModelCreditUnitsPerCredit
	uid := createCreditTopupTestUser(t, db, "compute-admission-user")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:compute-admission")
	now := time.Now().UTC()
	quotes := []store.ComputeTaskQuote{
		testComputeTaskQuote("hpc_11111111111111111111111111111111", 60*unit),
		testComputeTaskQuote("hpc_22222222222222222222222222222222", 60*unit),
	}
	for _, quote := range quotes {
		if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
			t.Fatalf("create quote %s: %v", quote.ID, err)
		}
		if _, err := db.ConfirmComputeTask(ctx, uid, quote.ID, quote.MaxUnits, now); err != nil {
			t.Fatalf("confirm quote %s: %v", quote.ID, err)
		}
	}
	policy := store.ComputeTaskAdmissionPolicy{
		MaxTotalNodes: 1, MaxConcurrentTasks: 1, MaxUserNodes: 1, MaxUserTasks: 1,
	}
	type result struct {
		run *store.ComputeTaskRun
		err error
	}
	results := make(chan result, len(quotes))
	for index := range quotes {
		lease := fmt.Sprintf("hpc_%032x", index+1)
		go func(lease string) {
			run, err := db.ClaimComputeTaskWithPolicy(ctx, lease, now, now.Add(time.Minute), policy)
			results <- result{run: run, err: err}
		}(lease)
	}
	var claimed *store.ComputeTaskRun
	for range quotes {
		got := <-results
		if got.err != nil {
			t.Fatalf("concurrent claim failed: %v", got.err)
		}
		if got.run != nil {
			if claimed != nil {
				t.Fatalf("capacity one admitted two concurrent tasks: %s and %s", claimed.ID, got.run.ID)
			}
			claimed = got.run
		}
	}
	if claimed == nil {
		t.Fatal("one concurrent claim must be admitted")
	}
	var state string
	var admitted int
	if err := db.db.QueryRowContext(ctx, `SELECT state, admitted_nodes FROM compute_tasks WHERE quote_id = $1`, claimed.ID).Scan(&state, &admitted); err != nil {
		t.Fatal(err)
	}
	if state != store.ComputeTaskActive || admitted != 1 {
		t.Fatalf("claimed task must hold one node: state=%s admitted=%d", state, admitted)
	}
	if err := db.FinishComputeTask(ctx, claimed.ID, claimed.Lease, store.ComputeTaskProgress{}, 0, false, now); err != nil {
		t.Fatalf("finish admitted task: %v", err)
	}
	remaining, err := db.ClaimComputeTaskWithPolicy(ctx, "hpc_33333333333333333333333333333333", now.Add(time.Second), now.Add(time.Minute), policy)
	if err != nil || remaining == nil {
		t.Fatalf("released capacity must admit the queued task: %#v %v", remaining, err)
	}
	if err := db.FinishComputeTask(ctx, remaining.ID, remaining.Lease, store.ComputeTaskProgress{}, 0, false, now.Add(time.Second)); err != nil {
		t.Fatalf("finish released capacity task: %v", err)
	}
}

func TestPostgresComputeTaskAdmissionBackfillsActiveTasks(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := context.Background()
	uid := createCreditTopupTestUser(t, db, "compute-admission-migration")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:admission-migration")
	now := time.Now().UTC()
	for index, nodes := range []int{2, 1} {
		quote := testComputeTaskQuote(fmt.Sprintf("hpc_%032x", index+1), 60*store.ModelCreditUnitsPerCredit)
		quote.Spec.Nodes = nodes
		if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
			t.Fatal(err)
		}
		if _, err := db.ConfirmComputeTask(ctx, uid, quote.ID, quote.MaxUnits, now.Add(time.Duration(index)*time.Millisecond)); err != nil {
			t.Fatal(err)
		}
	}
	lease := "hpc_ffffffffffffffffffffffffffffffff"
	active, err := db.ClaimComputeTask(ctx, lease, now.Add(time.Second), now.Add(time.Minute))
	if err != nil || active == nil || active.Spec.Nodes != 2 {
		t.Fatalf("claim legacy task: %#v %v", active, err)
	}
	for _, direction := range []string{"down", "up", "up"} {
		script, err := os.ReadFile("../migrations/postgres/000086_compute_task_admission." + direction + ".sql")
		if err != nil {
			t.Fatal(err)
		}
		if _, err := db.db.ExecContext(ctx, string(script)); err != nil {
			t.Fatalf("migration %s: %v", direction, err)
		}
	}
	for _, policy := range []store.ComputeTaskAdmissionPolicy{
		{MaxTotalNodes: 2}, {MaxConcurrentTasks: 1}, {MaxUserNodes: 2}, {MaxUserTasks: 1},
	} {
		if run, err := db.ClaimComputeTaskWithPolicy(ctx, "hpc_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", now.Add(time.Second), now.Add(time.Minute), policy); err != nil || run != nil {
			t.Fatalf("backfilled task must count under policy %+v: %#v %v", policy, run, err)
		}
	}
}

func TestComputeTaskAdmissionMigrationMatchesStartupSchema(t *testing.T) {
	up, err := os.ReadFile("../migrations/postgres/000086_compute_task_admission.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if got, want := stripSQLComments(string(up)), stripSQLComments(migrateComputeTaskAdmission); got != want {
		t.Fatalf("000086_compute_task_admission.up.sql differs from startup migration:\n got: %s\nwant: %s", got, want)
	}
	down, err := os.ReadFile("../migrations/postgres/000086_compute_task_admission.down.sql")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(down), "DROP COLUMN IF EXISTS admitted_nodes") {
		t.Fatal("000086 down migration must remove admitted_nodes")
	}
}

// TestPostgresComputeTaskQueueTimeoutReleasesReservation 覆盖排队超时：确认后既
// 没等到容量、也没被 worker 领走的任务，到点整体取消、全额退预占，并留下失败回执。
func TestPostgresComputeTaskQueueTimeoutReleasesReservation(t *testing.T) {
	db := newComputeTaskTestAdapter(t)
	ctx := context.Background()
	unit := store.ModelCreditUnitsPerCredit
	uid := createCreditTopupTestUser(t, db, "compute-queue-timeout")
	grantComputeTaskCredits(t, db, uid, store.ModelCreditBucketPaid, 1000, "topup:queue-timeout")

	stale := "hpc_0123456789abcdef0123456789abcdef"
	quote := testComputeTaskQuote(stale, 300*unit)
	if err := db.CreateComputeTaskQuote(ctx, uid, quote); err != nil {
		t.Fatalf("create quote: %v", err)
	}
	if _, err := db.ConfirmComputeTask(ctx, uid, stale, quote.MaxUnits, time.Now().UTC().Add(-31*time.Minute)); err != nil {
		t.Fatalf("confirm quote: %v", err)
	}
	if account := computeTaskAccount(t, db, uid); account.PaidUnits != 700*unit {
		t.Fatalf("confirmation must hold the whole ceiling: %#v", account)
	}

	// cutoff 之前的才算超时；这里把刚确认的任务留作「还没到点」的对照。
	fresh := "hpc_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	freshQuote := testComputeTaskQuote(fresh, 60*unit)
	if err := db.CreateComputeTaskQuote(ctx, uid, freshQuote); err != nil {
		t.Fatalf("create fresh quote: %v", err)
	}
	if _, err := db.ConfirmComputeTask(ctx, uid, fresh, freshQuote.MaxUnits, time.Now().UTC()); err != nil {
		t.Fatalf("confirm fresh quote: %v", err)
	}
	expired, err := db.ExpireQueuedComputeTasks(ctx, time.Now().UTC().Add(-30*time.Minute), 50)
	if err != nil || expired != 1 {
		t.Fatalf("expire queued tasks: expired=%d err=%v", expired, err)
	}
	// 预占全额退回，一分不扣；对照任务仍占着自己的预占。
	if account := computeTaskAccount(t, db, uid); account.PaidUnits != 940*unit {
		t.Fatalf("queue timeout must release the whole hold: %#v", account)
	}
	run, err := db.GetComputeTask(ctx, uid, stale)
	if err != nil || run == nil || run.State != store.ComputeTaskFailed {
		t.Fatalf("timed-out task must be failed: %#v %v", run, err)
	}
	if run.ChargedUnits == nil || *run.ChargedUnits != 0 {
		t.Fatalf("timed-out task must charge nothing: %#v", run.ChargedUnits)
	}
	if run.SettledAt == nil || run.SettledUnits == nil || *run.SettledUnits != 0 ||
		run.SettledSucceeded == nil || *run.SettledSucceeded {
		t.Fatalf("timed-out task must stamp a zero-unit failed settlement: %#v", run)
	}
	if run.Progress.Phase != "rejected" || !strings.Contains(run.Progress.Problem, "queue timeout") {
		t.Fatalf("timed-out task must explain the deadline: %#v", run.Progress)
	}
	if run.Lease != "" {
		t.Fatalf("timed-out task must drop its lease: %#v", run)
	}
	var receiptStatus, receiptProblem string
	if err := db.db.QueryRow(`SELECT status, payload_json->'progress'->>'problem'
		FROM compute_task_receipts WHERE quote_id = $1`, stale).Scan(&receiptStatus, &receiptProblem); err != nil {
		t.Fatalf("read timeout receipt: %v", err)
	}
	if receiptStatus != store.ComputeTaskFailed || !strings.Contains(receiptProblem, "排队超时") {
		t.Fatalf("timeout receipt must be a failed receipt that explains why: %q %q", receiptStatus, receiptProblem)
	}

	// 重放不再退款、不再产生第二份回执。
	before := computeTaskAccount(t, db, uid)
	if again, err := db.ExpireQueuedComputeTasks(ctx, time.Now().UTC().Add(-30*time.Minute), 50); err != nil || again != 0 {
		t.Fatalf("replayed expiry must be a no-op: %d %v", again, err)
	}
	if after := computeTaskAccount(t, db, uid); *after != *before {
		t.Fatalf("replayed expiry must not move money: before=%#v after=%#v", before, after)
	}

	// 已经被 worker 领走的任务不在排队集合里，超时扫描绝不碰它。
	lease := "hpc_ffffffffffffffffffffffffffffffff"
	now := time.Now().UTC()
	claimed, err := db.ClaimComputeTask(ctx, lease, now, now.Add(time.Minute))
	if err != nil || claimed == nil || claimed.ID != fresh {
		t.Fatalf("claim the fresh task: %#v %v", claimed, err)
	}
	if expired, err := db.ExpireQueuedComputeTasks(ctx, now.Add(time.Minute), 50); err != nil || expired != 0 {
		t.Fatalf("an active task must not be expired: %d %v", expired, err)
	}
	if run, err := db.GetComputeTask(ctx, uid, fresh); err != nil || run == nil || run.State != store.ComputeTaskActive || run.Lease != lease {
		t.Fatalf("claimed task must stay active: %#v %v", run, err)
	}
}
