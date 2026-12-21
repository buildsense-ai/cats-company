package postgres

import (
	"database/sql"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func TestPostgresCommercialPaymentContract(t *testing.T) {
	rawDSN := os.Getenv("CATS_PG_TEST_DSN")
	if rawDSN == "" {
		t.Skip("set CATS_PG_TEST_DSN to run PostgreSQL integration tests")
	}
	schemaName := fmt.Sprintf("cats_commercial_test_%d", time.Now().UnixNano())
	base := &Adapter{}
	if err := base.Open(rawDSN); err != nil {
		t.Fatalf("open base postgres connection: %v", err)
	}
	defer base.Close()
	if _, err := base.db.Exec(`CREATE SCHEMA ` + quoteIdent(schemaName)); err != nil {
		t.Fatalf("create commercial test schema: %v", err)
	}
	defer base.db.Exec(`DROP SCHEMA ` + quoteIdent(schemaName) + ` CASCADE`)

	db := &Adapter{}
	if err := db.Open(dsnWithSearchPath(t, rawDSN, schemaName)); err != nil {
		t.Fatalf("open commercial test postgres connection: %v", err)
	}
	defer db.Close()
	if err := db.CreateSchema(); err != nil {
		t.Fatalf("create commercial test schema objects: %v", err)
	}
	testPostgresMigrationFiles(t, db)
	ownerID, err := db.CreateUser(&types.User{
		Username: "commercial-owner", Email: "commercial-owner@example.test", DisplayName: "Commercial Owner",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-owner-hash"),
	})
	if err != nil {
		t.Fatalf("create commercial test owner: %v", err)
	}
	testCommercialPaymentContract(t, db, ownerID)
	testCommercialAdjustmentContract(t, db)
	testCommercialOfficialPlanUpgradeUsers(t, db)
	testCommercialRelayBaselineContract(t, db)
}

func testCommercialAdjustmentContract(t *testing.T, db *Adapter) {
	t.Helper()
	uid, err := db.CreateUser(&types.User{
		Username: "commercial-adjustment", Email: "commercial-adjustment@example.test", DisplayName: "Adjustment User",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-adjustment-hash"),
	})
	if err != nil {
		t.Fatalf("create adjustment user: %v", err)
	}
	currentPlanID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: "adjustment-current", Name: "Adjustment Current", ModelBudgets: map[string]float64{"gpt-5.6-terra": 100}, DurationDays: 30,
	})
	if err != nil {
		t.Fatalf("create adjustment current plan: %v", err)
	}
	targetPlanID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: "adjustment-target", Name: "Adjustment Target", ModelBudgets: map[string]float64{"gpt-5.6-terra": 200}, DurationDays: 30,
	})
	if err != nil {
		t.Fatalf("create adjustment target plan: %v", err)
	}
	startsAt := time.Now().UTC().Add(-time.Hour)
	expiresAt := startsAt.Add(30 * 24 * time.Hour)
	if _, err := db.db.Exec(`
		INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at)
		VALUES ($1, $2, 'order', 'adjustment-seed', 'active', $3, $4)`, uid, currentPlanID, startsAt, expiresAt); err != nil {
		t.Fatalf("seed adjustment entitlement: %v", err)
	}
	if _, err := db.db.Exec(`
		INSERT INTO commercial_quota_grants(uid, plan_id, grant_type, model, amount_cny, reset_duration, effective_at, expires_at, source_ref)
		VALUES ($1, $2, 'order', 'gpt-5.6-terra', 100, '1M', $3, $4, 'adjustment-seed'),
		       ($1, NULL, 'manual', 'gpt-5.6-terra', 7, '1M', $3, $4, 'adjustment-manual')`, uid, currentPlanID, startsAt, expiresAt); err != nil {
		t.Fatalf("seed adjustment grants: %v", err)
	}

	expected := 107.0
	credit, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: uid, Action: "increase", AmountCNY: 25, ExpectedTotalCNY: &expected,
		OperationID: "adjustment-credit", Note: "contract credit", EffectiveAt: time.Now().UTC(),
	})
	if err != nil || !credit.Applied || credit.NextTotalCNY != 132 {
		t.Fatalf("credit adjustment failed: result=%#v err=%v", credit, err)
	}
	repeated, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: uid, Action: "increase", AmountCNY: 25, ExpectedTotalCNY: &expected,
		OperationID: "adjustment-credit", Note: "contract credit", EffectiveAt: time.Now().UTC(),
	})
	if err != nil || repeated.Applied || repeated.NextTotalCNY != 132 {
		t.Fatalf("credit idempotency failed: result=%#v err=%v", repeated, err)
	}

	expected = 132
	debit, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: uid, Action: "decrease", AmountCNY: 5, ExpectedTotalCNY: &expected,
		OperationID: "adjustment-debit", Note: "contract debit", EffectiveAt: time.Now().UTC(),
	})
	if err != nil || !debit.Applied || debit.NextTotalCNY != 127 {
		t.Fatalf("debit adjustment failed: result=%#v err=%v", debit, err)
	}
	summary, err := db.GetCommercialSummary(uid)
	if err != nil || summary.TotalCNY != 127 {
		t.Fatalf("debit was not reflected in shared total: summary=%#v err=%v", summary, err)
	}

	expected = 127
	changed, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: uid, Action: "change_plan", PlanID: targetPlanID, ExpectedTotalCNY: &expected,
		OperationID: "adjustment-plan", Note: "contract plan change", EffectiveAt: time.Now().UTC(),
	})
	if err != nil || !changed.Applied || changed.NextTotalCNY != 227 || changed.CycleStartedAt == nil {
		t.Fatalf("plan adjustment failed: result=%#v err=%v", changed, err)
	}
	summary, err = db.GetCommercialSummary(uid)
	if err != nil || summary.TotalCNY != 227 {
		t.Fatalf("plan change did not preserve manual adjustments: summary=%#v err=%v", summary, err)
	}
	// Reconciliation keeps a Free baseline alongside a paid package. Its
	// presence must not block switching the current paid package back to Free.
	if _, err := db.EnsureCommercialRelayBaseline(uid, "free", map[string]float64{"MiniMax-M3": 500}, startsAt); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: uid, Action: "change_plan", PlanID: targetPlanID, OperationID: "same-paid", EffectiveAt: time.Now().UTC(),
	}); err == nil {
		t.Fatal("reapplying current paid plan should be rejected")
	}
	var freeID int64
	var freeTotal float64
	if err := db.db.QueryRow(`SELECT id, monthly_budget_cny + COALESCE((SELECT SUM(value::numeric) FROM jsonb_each_text(model_budgets)),0) FROM commercial_plans WHERE slug='catsco-free'`).Scan(&freeID, &freeTotal); err != nil {
		t.Fatal(err)
	}
	expected = 727
	downgraded, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: uid, Action: "change_plan", PlanID: freeID, ExpectedTotalCNY: &expected,
		OperationID: "downgrade-free", EffectiveAt: time.Now().UTC(),
	})
	if err != nil || !downgraded.Applied || downgraded.NextTotalCNY != freeTotal+27 {
		t.Fatalf("Free downgrade with existing baseline failed: result=%#v err=%v", downgraded, err)
	}
	if _, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: uid, Action: "change_plan", PlanID: freeID, OperationID: "same-free", EffectiveAt: time.Now().UTC(),
	}); err == nil {
		t.Fatal("reapplying current Free plan should be rejected")
	}

	// A plan change must move cloud-worker lifecycles onto the replacement
	// paid window: archived rows revive (reopen) and a longer remaining window
	// is never shortened (GREATEST semantics).
	reopenOwner, err := db.CreateUser(&types.User{
		Username: "commercial-reopen-owner", Email: "commercial-reopen-owner@example.test", DisplayName: "Reopen Owner",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-reopen-hash"),
	})
	if err != nil {
		t.Fatalf("create reopen owner: %v", err)
	}
	reopenBot, err := db.CreateUser(&types.User{Username: "reopen-bot-a", Email: "reopen-bot-a@example.test", AccountType: types.AccountHuman, PassHash: []byte("reopen-bot-a")})
	if err != nil {
		t.Fatalf("create reopen bot a: %v", err)
	}
	reopenBotLong, err := db.CreateUser(&types.User{Username: "reopen-bot-long", Email: "reopen-bot-long@example.test", AccountType: types.AccountHuman, PassHash: []byte("reopen-bot-long")})
	if err != nil {
		t.Fatalf("create reopen bot long: %v", err)
	}
	reopenPlanID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: "adjustment-reopen", Name: "Adjustment Reopen", ModelBudgets: map[string]float64{"gpt-5.6-terra": 300}, DurationDays: 30,
		CloudWorkerIncluded: true,
	})
	if err != nil {
		t.Fatalf("create reopen plan: %v", err)
	}
	if _, err := db.db.Exec(`
		INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at)
		VALUES ($1, $2, 'order', 'adjustment-reopen-seed', 'active', $3, $4)`, reopenOwner, currentPlanID, startsAt, expiresAt); err != nil {
		t.Fatalf("seed reopen entitlement: %v", err)
	}
	if _, err := db.db.Exec(`
		INSERT INTO cloud_worker_lifecycles(worker_uid, owner_uid, tenant_name, package_expires_at, delete_after, state, billing_mode)
		VALUES ($1, $2, 'bot-bot-reopen-a', CURRENT_TIMESTAMP + INTERVAL '5 days', CURRENT_TIMESTAMP + INTERVAL '20 days', 'delete_pending', 'month'),
		       ($3, $2, 'bot-bot-reopen-long', CURRENT_TIMESTAMP + INTERVAL '90 days', CURRENT_TIMESTAMP + INTERVAL '105 days', 'delete_pending', 'month')`,
		reopenBot, reopenOwner, reopenBotLong); err != nil {
		t.Fatalf("seed reopen lifecycles: %v", err)
	}
	reopenSummary, err := db.GetCommercialSummary(reopenOwner)
	if err != nil {
		t.Fatalf("load reopen summary: %v", err)
	}
	expectedReopen := reopenSummary.TotalCNY
	reopened, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: reopenOwner, Action: "change_plan", PlanID: reopenPlanID, ExpectedTotalCNY: &expectedReopen,
		OperationID: "reopen-workers", Note: "reopen plan for workers", EffectiveAt: time.Now().UTC(),
	})
	if err != nil || !reopened.Applied || reopened.ExpiresAt == nil {
		t.Fatalf("reopen plan change failed: result=%#v err=%v", reopened, err)
	}
	var shortState, longState string
	var shortExpiry, longExpiry, target time.Time
	if err := db.db.QueryRow(`SELECT state, package_expires_at,ecs_target FROM cloud_worker_lifecycles WHERE worker_uid = $1`, reopenBot).Scan(&shortState, &shortExpiry, &target); err != nil {
		t.Fatalf("read short reopen lifecycle: %v", err)
	}
	if err := db.db.QueryRow(`SELECT state, package_expires_at FROM cloud_worker_lifecycles WHERE worker_uid = $1`, reopenBotLong).Scan(&longState, &longExpiry); err != nil {
		t.Fatalf("read long reopen lifecycle: %v", err)
	}
	nowCheck := time.Now().UTC()
	if shortState != "delete_pending" || !target.Equal(reopened.ExpiresAt.Truncate(time.Microsecond)) || !shortExpiry.After(nowCheck.Add(4*24*time.Hour)) || !shortExpiry.Before(nowCheck.Add(6*24*time.Hour)) {
		t.Fatalf("expected a package target, not an unconfirmed ECS extension: state=%s expiry=%v target=%v", shortState, shortExpiry, target)
	}
	if longState != "delete_pending" || !longExpiry.After(nowCheck.Add(85*24*time.Hour)) {
		t.Fatalf("longer paid window was shortened by the plan change: state=%s expiry=%v", longState, longExpiry)
	}

	resetAt := time.Now().UTC()
	applied, recordedAt, err := db.RecordCommercialCycleReset(uid, "adjustment-reset", "contract reset", resetAt)
	if err != nil || !applied || recordedAt.IsZero() {
		t.Fatalf("record cycle reset failed: applied=%v at=%v err=%v", applied, recordedAt, err)
	}
	applied, repeatedAt, err := db.RecordCommercialCycleReset(uid, "adjustment-reset", "changed retry note", resetAt.Add(time.Minute))
	if err != nil || applied || !repeatedAt.Equal(recordedAt) {
		t.Fatalf("cycle reset idempotency failed: applied=%v first=%v repeat=%v err=%v", applied, recordedAt, repeatedAt, err)
	}
	// Renewal extension: append one paid period after the current expiry
	// without resetting usage, move the cloud-worker lifecycle with it, stay
	// idempotent, and reject a stale preview expiry.
	personalPlanID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: "catsco-personal", Name: "Personal", DurationDays: 30,
		// Extension eligibility is "this package is sold for money", so the
		// fixture must carry a price. A zero price means free/internal, which the
		// operator console cannot extend.
		PriceFen:            39900,
		CloudWorkerIncluded: true,
		ModelBudgets: map[string]float64{
			"MiniMax-M2.7": 2100, "MiniMax-M3": 2100, "deepseek-flash": 2100,
			"glm-5.3-flash": 2100, "gpt-5.6-terra": 2100,
			"gpt-image-2": 100, "gpt-image-2.5": 100, "gpt-image-2.5-flare": 100,
			"gpt-image-2.5-sunburst": 100, "chatgpt-image-latest": 100,
		},
	})
	if err != nil {
		t.Fatalf("seed personal plan for extension: %v", err)
	}
	extendOwner, err := db.CreateUser(&types.User{
		Username: "commercial-extend", Email: "commercial-extend@example.test", DisplayName: "Extend Owner",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-extend-hash"),
	})
	if err != nil {
		t.Fatalf("create extension owner: %v", err)
	}
	extendWorker, err := db.CreateUser(&types.User{
		Username: "commercial-extend-worker", Email: "commercial-extend-worker@example.test", DisplayName: "Extend Worker",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-extend-worker-hash"),
	})
	if err != nil {
		t.Fatalf("create extension worker: %v", err)
	}
	seedStart := time.Now().UTC().Add(-20 * 24 * time.Hour).Truncate(time.Millisecond)
	seedExpiry := seedStart.Add(30 * 24 * time.Hour)
	if _, err := db.db.Exec(`
		INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at)
		VALUES ($1, $2, 'order', 'extend-seed', 'active', $3, $4)`, extendOwner, personalPlanID, seedStart, seedExpiry); err != nil {
		t.Fatalf("seed extension entitlement: %v", err)
	}
	if _, err := db.db.Exec(`
		INSERT INTO commercial_quota_grants(uid, plan_id, grant_type, model, amount_cny, reset_duration, effective_at, expires_at, source_ref)
		VALUES ($1, $2, 'order', 'gpt-5.6-terra', 100, '1M', $3, $4, 'extend-seed')`, extendOwner, personalPlanID, seedStart, seedExpiry); err != nil {
		t.Fatalf("seed extension grants: %v", err)
	}
	if _, err := db.db.Exec(`
		INSERT INTO cloud_worker_lifecycles(worker_uid, owner_uid, tenant_name, package_expires_at, delete_after, state)
		VALUES ($1, $2, 'extend-tenant', $3, $4, 'active')`, extendWorker, extendOwner, seedExpiry, seedExpiry.Add(15*24*time.Hour)); err != nil {
		t.Fatalf("seed extension lifecycle: %v", err)
	}

	expectedSeed := seedExpiry
	extended, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: extendOwner, Action: "extend", OperationID: "extend-op-1", Note: "offline payment renewal",
		ExpectedExpiresAt: &expectedSeed, EffectiveAt: time.Now().UTC(),
	})
	wantExpiry := seedExpiry.AddDate(0, 0, 30)
	if err != nil || !extended.Applied || extended.ExpiresAt == nil || !extended.ExpiresAt.Equal(wantExpiry) {
		t.Fatalf("extension adjustment failed: result=%#v err=%v", extended, err)
	}
	var extensionStarts, extensionExpires time.Time
	if err := db.db.QueryRow(`
		SELECT starts_at, expires_at FROM commercial_entitlements
		WHERE uid = $1 AND source = 'operator' AND source_ref = 'extend-op-1'`, extendOwner).Scan(&extensionStarts, &extensionExpires); err != nil {
		t.Fatalf("load extension entitlement: %v", err)
	}
	if !extensionStarts.Equal(seedExpiry) || !extensionExpires.Equal(wantExpiry) {
		t.Fatalf("extension entitlement window: start=%v want=%v expiry=%v want=%v", extensionStarts, seedExpiry, extensionExpires, wantExpiry)
	}
	var lifecycleExpiry, lifecycleDelete time.Time
	var lifecycleState string
	if err := db.db.QueryRow(`
		SELECT package_expires_at, delete_after, state, ecs_target FROM cloud_worker_lifecycles WHERE worker_uid = $1`, extendWorker).
		Scan(&lifecycleExpiry, &lifecycleDelete, &lifecycleState, &target); err != nil {
		t.Fatalf("load extension lifecycle: %v", err)
	}
	if lifecycleState != "active" || !target.Equal(wantExpiry) || !lifecycleExpiry.Equal(seedExpiry) || !lifecycleDelete.Equal(seedExpiry.Add(15*24*time.Hour)) {
		t.Fatalf("ECS dates changed before provider confirmation: state=%s expiry=%v delete=%v target=%v", lifecycleState, lifecycleExpiry, lifecycleDelete, target)
	}
	repeatedExtension, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: extendOwner, Action: "extend", OperationID: "extend-op-1", Note: "offline payment renewal",
		ExpectedExpiresAt: &expectedSeed, EffectiveAt: time.Now().UTC(),
	})
	if err != nil || repeatedExtension.Applied || repeatedExtension.ExpiresAt == nil || !repeatedExtension.ExpiresAt.Equal(wantExpiry) {
		t.Fatalf("extension idempotency failed: result=%#v err=%v", repeatedExtension, err)
	}
	staleSeed := seedExpiry.Add(-time.Hour)
	if _, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: extendOwner, Action: "extend", OperationID: "extend-op-stale", Note: "stale preview",
		ExpectedExpiresAt: &staleSeed, EffectiveAt: time.Now().UTC(),
	}); err == nil {
		t.Fatal("stale extension preview should be rejected")
	} else {
		var adjustmentErr *types.CommercialAdjustmentError
		if !errors.As(err, &adjustmentErr) || adjustmentErr.Code != "stale_expiry" {
			t.Fatalf("stale extension error mismatch: %v", err)
		}
	}
	expectedNew := wantExpiry
	combined, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: extendOwner, Action: "extend", OperationID: "extend-op-2", Note: "renewal with cycle reset",
		ExpectedExpiresAt: &expectedNew, ResetCycle: true, EffectiveAt: time.Now().UTC(),
	})
	if err != nil || !combined.Applied || combined.CycleStartedAt == nil {
		t.Fatalf("combined extension reset failed: result=%#v err=%v", combined, err)
	}
	var resetCount int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM commercial_quota_ledger WHERE uid = $1 AND source_type = 'operator_reset'`, extendOwner).Scan(&resetCount); err != nil || resetCount != 1 {
		t.Fatalf("combined extension reset marker missing: count=%d err=%v", resetCount, err)
	}
	repeatedCombined, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: extendOwner, Action: "extend", OperationID: "extend-op-2", Note: "renewal with cycle reset",
		ResetCycle: true, EffectiveAt: time.Now().UTC(),
	})
	if err != nil || repeatedCombined.Applied || repeatedCombined.CycleStartedAt == nil {
		t.Fatalf("combined extension retry did not replay the reset marker: result=%#v err=%v", repeatedCombined, err)
	}

	// The Free baseline alone cannot be extended, and an expired paid package
	// must surface the reopen hint instead of silently extending Free.
	if _, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: uid, Action: "extend", OperationID: "extend-free-user", Note: "free user", EffectiveAt: time.Now().UTC(),
	}); err == nil {
		t.Fatal("extend without a paid package should be rejected")
	} else {
		var adjustmentErr *types.CommercialAdjustmentError
		if !errors.As(err, &adjustmentErr) || adjustmentErr.Code != "unsupported_plan" {
			t.Fatalf("free-user extend error mismatch: %v", err)
		}
	}
	expiredOwner, err := db.CreateUser(&types.User{
		Username: "commercial-extend-expired", Email: "commercial-extend-expired@example.test", DisplayName: "Extend Expired",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-extend-expired-hash"),
	})
	if err != nil {
		t.Fatalf("create expired extension owner: %v", err)
	}
	expiredStart := time.Now().UTC().Add(-40 * 24 * time.Hour)
	expiredEnd := time.Now().UTC().Add(-10 * 24 * time.Hour)
	if _, err := db.db.Exec(`
		INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at)
		VALUES ($1, $2, 'order', 'extend-expired-seed', 'active', $3, $4)`, expiredOwner, personalPlanID, expiredStart, expiredEnd); err != nil {
		t.Fatalf("seed expired extension entitlement: %v", err)
	}
	if _, err := db.ApplyCommercialAccountAdjustment(&types.CommercialAccountAdjustment{
		UID: expiredOwner, Action: "extend", OperationID: "extend-expired-user", Note: "expired user", EffectiveAt: time.Now().UTC(),
	}); err == nil {
		t.Fatal("extend with an expired package should be rejected")
	} else {
		var adjustmentErr *types.CommercialAdjustmentError
		if !errors.As(err, &adjustmentErr) || adjustmentErr.Code != "no_active_plan" {
			t.Fatalf("expired-user extend error mismatch: %v", err)
		}
	}
}

func TestPostgresCommercialRelayBaselineContract(t *testing.T) {
	rawDSN := os.Getenv("CATS_PG_TEST_DSN")
	if rawDSN == "" {
		t.Skip("set CATS_PG_TEST_DSN to run PostgreSQL integration tests")
	}
	schemaName := fmt.Sprintf("cats_commercial_baseline_test_%d", time.Now().UnixNano())
	base := &Adapter{}
	if err := base.Open(rawDSN); err != nil {
		t.Fatalf("open base postgres connection: %v", err)
	}
	defer base.Close()
	if _, err := base.db.Exec(`CREATE SCHEMA ` + quoteIdent(schemaName)); err != nil {
		t.Fatalf("create commercial baseline test schema: %v", err)
	}
	defer base.db.Exec(`DROP SCHEMA ` + quoteIdent(schemaName) + ` CASCADE`)

	db := &Adapter{}
	if err := db.Open(dsnWithSearchPath(t, rawDSN, schemaName)); err != nil {
		t.Fatalf("open commercial baseline postgres connection: %v", err)
	}
	defer db.Close()
	if err := db.CreateSchema(); err != nil {
		t.Fatalf("create commercial baseline schema objects: %v", err)
	}
	testCommercialRelayBaselineContract(t, db)
}

func testCommercialRelayBaselineContract(t *testing.T, db *Adapter) {
	t.Helper()
	freeUID, err := db.CreateUser(&types.User{
		Username: "commercial-free-baseline", Email: "commercial-free-baseline@example.test", DisplayName: "Free Baseline",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-free-baseline-hash"),
	})
	if err != nil {
		t.Fatalf("create free baseline user: %v", err)
	}
	anchor := time.Date(2026, 8, 1, 8, 30, 0, 0, time.UTC)
	budgets := map[string]float64{"MiniMax-M2.7": 1000, "MiniMax-M3": 500, "deepseek-v4-flash": 100, "glm-5.3-flash": 100}
	created, err := db.EnsureCommercialRelayBaseline(freeUID, "free", budgets, anchor)
	if err != nil || !created {
		t.Fatalf("create free relay baseline: created=%v err=%v", created, err)
	}
	created, err = db.EnsureCommercialRelayBaseline(freeUID, "free", budgets, anchor)
	if err != nil || created {
		t.Fatalf("free relay baseline was not idempotent: created=%v err=%v", created, err)
	}
	summary, err := db.GetCommercialSummary(freeUID)
	if err != nil || summary.TotalCNY != 1700 || len(summary.Entitlements) != 1 || len(summary.Grants) != 4 {
		t.Fatalf("unexpected free relay baseline summary: summary=%#v err=%v", summary, err)
	}
	if summary.Entitlements[0].PlanSlug != "catsco-free" || !summary.Entitlements[0].StartsAt.Equal(anchor) {
		t.Fatalf("free baseline entitlement mismatch: %#v", summary.Entitlements[0])
	}
	// A paid upgrade revokes the free baseline, but a later refund must be
	// able to recreate it. Historical revoked rows must not make the baseline
	// idempotency check treat the account as still having an active baseline.
	if _, err := db.db.Exec(`
		UPDATE commercial_entitlements
		SET state = 'revoked'
		WHERE uid = $1 AND source = 'free'`, freeUID); err != nil {
		t.Fatalf("revoke free baseline entitlement: %v", err)
	}
	if _, err := db.db.Exec(`
		UPDATE commercial_quota_grants
		SET revoked_at = CURRENT_TIMESTAMP, expires_at = CURRENT_TIMESTAMP
		WHERE uid = $1 AND grant_type = 'free' AND revoked_at IS NULL`, freeUID); err != nil {
		t.Fatalf("revoke free baseline grants: %v", err)
	}
	created, err = db.EnsureCommercialRelayBaseline(freeUID, "free", budgets, anchor)
	if err != nil || !created {
		t.Fatalf("recreate free relay baseline after refund: created=%v err=%v", created, err)
	}
	restored, err := db.GetCommercialSummary(freeUID)
	if err != nil || restored.TotalCNY != 1700 || len(restored.Entitlements) != 1 || len(restored.Grants) != 4 {
		t.Fatalf("unexpected restored free relay baseline summary: summary=%#v err=%v", restored, err)
	}

	legacyUID, err := db.CreateUser(&types.User{
		Username: "commercial-legacy-baseline", Email: "commercial-legacy-baseline@example.test", DisplayName: "Legacy Baseline",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-legacy-baseline-hash"),
	})
	if err != nil {
		t.Fatalf("create legacy baseline user: %v", err)
	}
	created, err = db.EnsureCommercialRelayBaseline(legacyUID, "legacy", map[string]float64{"gpt-5.6-terra": 5000}, anchor)
	if err != nil || !created {
		t.Fatalf("create legacy relay baseline: created=%v err=%v", created, err)
	}
	legacySummary, err := db.GetCommercialSummary(legacyUID)
	if err != nil || legacySummary.TotalCNY != 5000 || len(legacySummary.Entitlements) != 1 {
		t.Fatalf("unexpected legacy relay baseline summary: summary=%#v err=%v", legacySummary, err)
	}
	if legacySummary.Entitlements[0].PlanSlug != "catsco-legacy-custom" {
		t.Fatalf("legacy baseline was not classified separately: %#v", legacySummary.Entitlements[0])
	}

	manualUID, err := db.CreateUser(&types.User{
		Username: "commercial-manual-baseline", Email: "commercial-manual-baseline@example.test", DisplayName: "Manual Baseline",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-manual-baseline-hash"),
	})
	if err != nil {
		t.Fatalf("create manual baseline user: %v", err)
	}
	if _, err := db.db.Exec(`
		INSERT INTO commercial_quota_grants(uid, grant_type, model, amount_cny, reset_duration, effective_at, source_ref, note)
		VALUES ($1, 'manual', 'MiniMax-M3', 77, '1M', $2, 'pre-migration-manual', 'preserve manual quota')`, manualUID, anchor); err != nil {
		t.Fatalf("seed manual relay quota: %v", err)
	}
	created, err = db.EnsureCommercialRelayBaseline(manualUID, "legacy", nil, anchor)
	if err != nil || !created {
		t.Fatalf("attach legacy entitlement to manual quota: created=%v err=%v", created, err)
	}
	manualSummary, err := db.GetCommercialSummary(manualUID)
	if err != nil || manualSummary.TotalCNY != 77 || len(manualSummary.Grants) != 1 || len(manualSummary.Entitlements) != 1 {
		t.Fatalf("manual quota changed during legacy migration: summary=%#v err=%v", manualSummary, err)
	}
	if manualSummary.Entitlements[0].PlanSlug != "catsco-legacy-custom" {
		t.Fatalf("manual quota did not receive the legacy package: %#v", manualSummary.Entitlements[0])
	}
}

func testCommercialOfficialPlanUpgradeUsers(t *testing.T, db *Adapter) {
	t.Helper()
	paidUpgradeUID, err := db.CreateUser(&types.User{
		Username: "commercial-paid-upgrade", Email: "commercial-paid-upgrade@example.test", DisplayName: "Paid Upgrade",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-paid-upgrade-hash"),
	})
	if err != nil {
		t.Fatalf("create paid upgrade user: %v", err)
	}
	inviteUpgradeUID, err := db.CreateUser(&types.User{
		Username: "commercial-invite-upgrade", Email: "commercial-invite-upgrade@example.test", DisplayName: "Invite Upgrade",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-invite-upgrade-hash"),
	})
	if err != nil {
		t.Fatalf("create invite upgrade user: %v", err)
	}
	testCommercialOfficialPlanUpgrade(t, db, paidUpgradeUID, inviteUpgradeUID)
}

func TestTruncateCommercialErrorPreservesUTF8(t *testing.T) {
	value := strings.Repeat("付", 200)
	got := truncateCommercialError(value)
	if len(got) > 500 || !utf8.ValidString(got) {
		t.Fatalf("invalid truncated error: bytes=%d valid=%v", len(got), utf8.ValidString(got))
	}
}

func TestCommercialPlanHasPositiveBudget(t *testing.T) {
	if commercialPlanHasPositiveBudget(&types.CommercialPlan{}) {
		t.Fatal("empty plan must not be purchasable")
	}
	if !commercialPlanHasPositiveBudget(&types.CommercialPlan{MonthlyBudget: 1}) {
		t.Fatal("monthly budget should make a plan purchasable")
	}
	if !commercialPlanHasPositiveBudget(&types.CommercialPlan{ModelBudgets: map[string]float64{"MiniMax-M3": 1}}) {
		t.Fatal("model budget should make a plan purchasable")
	}
}

func testCommercialPaymentContract(t *testing.T, db *Adapter, uid int64) {
	t.Helper()

	paidPlanID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug:                "pg-paid-plan",
		Name:                "PostgreSQL 付费包",
		PriceFen:            2990,
		Currency:            "CNY",
		SaleState:           "test",
		PurchaseLimit:       1,
		ModelBudgets:        map[string]float64{"MiniMax-M3": 30},
		InternalQuotaTokens: 50_000_000,
		DurationDays:        30,
	})
	if err != nil {
		t.Fatalf("create paid commercial plan: %v", err)
	}
	savedPlan, err := db.GetCommercialPlan(paidPlanID)
	if err != nil || savedPlan == nil || savedPlan.InternalQuotaTokens != 50_000_000 {
		t.Fatalf("persist internal plan capacity: plan=%#v err=%v", savedPlan, err)
	}

	expiresAt := time.Now().UTC().Add(20 * time.Minute)
	created, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo:         "CCPGPAID0001",
		UID:             uid,
		PlanID:          paidPlanID,
		Channel:         "test",
		ClientRequestID: "pg_paid_request_0001",
		ExpiresAt:       &expiresAt,
	})
	if err != nil {
		t.Fatalf("create commercial order: %v", err)
	}
	if created.AmountFen != 2990 || created.PlanName != "PostgreSQL 付费包" || created.Status != "created" {
		t.Fatalf("unexpected commercial order snapshot: %#v", created)
	}

	idempotent, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo:         "CCPGPAIDIGNORED",
		UID:             uid,
		PlanID:          paidPlanID,
		Channel:         "test",
		ClientRequestID: "pg_paid_request_0001",
		ExpiresAt:       &expiresAt,
	})
	if err != nil || idempotent.ID != created.ID || idempotent.OrderNo != created.OrderNo {
		t.Fatalf("commercial order idempotency failed: order=%#v err=%v", idempotent, err)
	}
	openOrder, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo:         "CCPGPAIDOPENIGNORED",
		UID:             uid,
		PlanID:          paidPlanID,
		Channel:         "test",
		ClientRequestID: "pg_paid_request_0002",
		ExpiresAt:       &expiresAt,
	})
	if err != nil || openOrder.ID != created.ID || openOrder.OrderNo != created.OrderNo {
		t.Fatalf("open commercial order was duplicated: order=%#v err=%v", openOrder, err)
	}

	pending, claimed, err := db.BeginCommercialOrderPayment(created.OrderNo, expiresAt)
	if err != nil || !claimed || pending.Status != "pending" {
		t.Fatalf("begin commercial payment: order=%#v claimed=%v err=%v", pending, claimed, err)
	}
	_, claimedAgain, err := db.BeginCommercialOrderPayment(created.OrderNo, expiresAt)
	if err != nil || claimedAgain {
		t.Fatalf("commercial payment intent was claimed twice: claimed=%v err=%v", claimedAgain, err)
	}
	pending, err = db.SetCommercialOrderPaymentIntent(created.OrderNo, "https://openapi.alipay.test/gateway.do", expiresAt)
	if err != nil || pending.CheckoutURL == "" {
		t.Fatalf("save commercial payment intent: order=%#v err=%v", pending, err)
	}

	confirmation := &types.CommercialPaymentConfirmation{
		Channel:         "test",
		EventID:         "pg-payment-event-0001",
		ProviderTradeNo: "PG-TRADE-0001",
		AmountFen:       2990,
		Currency:        "CNY",
		PaidAt:          time.Now().UTC(),
		PayloadHash:     strings.Repeat("a", 64),
	}
	fulfilled, changed, err := db.FulfillCommercialOrder(created.OrderNo, confirmation)
	if err != nil || !changed || fulfilled.Status != "fulfilled" {
		t.Fatalf("fulfill commercial order: order=%#v changed=%v err=%v", fulfilled, changed, err)
	}
	aliasRetry, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo:         "CCPGPAIDALIASRETRY",
		UID:             uid,
		PlanID:          paidPlanID,
		Channel:         "test",
		ClientRequestID: "pg_paid_request_0002",
		ExpiresAt:       &expiresAt,
	})
	if err != nil || aliasRetry.ID != created.ID || aliasRetry.Status != "fulfilled" {
		t.Fatalf("open-order request alias lost idempotency after fulfillment: order=%#v err=%v", aliasRetry, err)
	}
	required, err := db.CommercialRelaySyncRequired(uid)
	if err != nil || !required {
		t.Fatalf("fulfilled paid entitlement must remain relay-sync eligible: required=%v err=%v", required, err)
	}
	duplicate, changed, err := db.FulfillCommercialOrder(created.OrderNo, confirmation)
	if err != nil || changed || duplicate.Status != "fulfilled" {
		t.Fatalf("duplicate payment callback was not idempotent: order=%#v changed=%v err=%v", duplicate, changed, err)
	}

	summary, err := db.GetCommercialSummary(uid)
	if err != nil || len(summary.Entitlements) != 1 || summary.TotalsByModel["MiniMax-M3"] != 30 {
		t.Fatalf("commercial fulfillment summary mismatch: summary=%#v err=%v", summary, err)
	}
	if _, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo:         "CCPGPAID0002",
		UID:             uid,
		PlanID:          paidPlanID,
		Channel:         "test",
		ClientRequestID: "pg_paid_request_0003",
		ExpiresAt:       &expiresAt,
	}); err == nil || !strings.Contains(err.Error(), "purchase limit") {
		t.Fatalf("expected purchase limit rejection, got %v", err)
	}
	refundWorkerUID, err := db.CreateUser(&types.User{
		Username: "refund-worker-bot", Email: "refund-worker-bot@example.test", DisplayName: "Refund Worker Bot",
		AccountType: types.AccountHuman, PassHash: []byte("refund-worker-hash"),
	})
	if err != nil {
		t.Fatalf("create refund worker bot: %v", err)
	}
	if _, err := db.db.Exec(`
		INSERT INTO cloud_worker_lifecycles(worker_uid, owner_uid, tenant_name, package_expires_at, delete_after, state, billing_mode, conversion_pending)
		VALUES ($1, $2, 'bot-refund-worker', CURRENT_TIMESTAMP + INTERVAL '10 days', CURRENT_TIMESTAMP + INTERVAL '25 days', 'active', 'ondemand', true)`,
		refundWorkerUID, uid); err != nil {
		t.Fatalf("seed refund worker lifecycle: %v", err)
	}
	refundRequestNo := "CCRF-" + created.OrderNo
	const testRefundClaimTTL = time.Minute
	refunding, claimed, err := db.BeginCommercialOrderRefund(created.OrderNo, refundRequestNo, testRefundClaimTTL)
	if err != nil || !claimed || refunding.Status != "refunding" || refunding.RefundRequestNo != refundRequestNo {
		t.Fatalf("begin commercial refund: order=%#v claimed=%v err=%v", refunding, claimed, err)
	}
	if duplicateClaim, claimedAgain, claimErr := db.BeginCommercialOrderRefund(created.OrderNo, refundRequestNo, testRefundClaimTTL); claimErr != nil || claimedAgain || duplicateClaim.Status != "refunding" {
		t.Fatalf("active refund claim was not exclusive: order=%#v claimed=%v err=%v", duplicateClaim, claimedAgain, claimErr)
	}
	// commercial_orders has an updated_at trigger, so temporarily disable that
	// test-only trigger while aging the claim; sleeping for a TTL makes this
	// integration test timing-sensitive on slower CI runners.
	if _, err := db.db.Exec(`ALTER TABLE commercial_orders DISABLE TRIGGER trg_commercial_orders_updated_at`); err != nil {
		t.Fatalf("disable order timestamp trigger for recovery test: %v", err)
	}
	t.Cleanup(func() {
		_, _ = db.db.Exec(`ALTER TABLE commercial_orders ENABLE TRIGGER trg_commercial_orders_updated_at`)
	})
	if _, err := db.db.Exec(`UPDATE commercial_orders SET updated_at = CURRENT_TIMESTAMP - INTERVAL '2 minutes' WHERE order_no = $1`, created.OrderNo); err != nil {
		t.Fatalf("age refund claim for recovery test: %v", err)
	}
	if _, err := db.db.Exec(`ALTER TABLE commercial_orders ENABLE TRIGGER trg_commercial_orders_updated_at`); err != nil {
		t.Fatalf("restore order timestamp trigger after recovery test setup: %v", err)
	}
	if reclaimed, reclaimedClaim, reclaimErr := db.BeginCommercialOrderRefund(created.OrderNo, refundRequestNo, testRefundClaimTTL); reclaimErr != nil || !reclaimedClaim || reclaimed.Status != "refunding" {
		t.Fatalf("stale refund claim was not recoverable: order=%#v claimed=%v err=%v", reclaimed, reclaimedClaim, reclaimErr)
	}
	refunded, changed, err := db.CompleteCommercialOrderRefund(created.OrderNo, &types.CommercialRefundConfirmation{
		Channel:         confirmation.Channel,
		EventID:         refundRequestNo,
		ProviderTradeNo: confirmation.ProviderTradeNo,
		RefundRequestNo: refundRequestNo,
		AmountFen:       confirmation.AmountFen,
		Currency:        confirmation.Currency,
		RefundedAt:      time.Now().UTC(),
		PayloadHash:     strings.Repeat("b", 64),
	})
	if err != nil || !changed || refunded.Status != "refunded" || refunded.RefundedAt == nil {
		t.Fatalf("complete commercial refund: order=%#v changed=%v err=%v", refunded, changed, err)
	}
	refundedAgain, changed, err := db.CompleteCommercialOrderRefund(created.OrderNo, &types.CommercialRefundConfirmation{
		Channel: confirmation.Channel, EventID: refundRequestNo, ProviderTradeNo: confirmation.ProviderTradeNo,
		RefundRequestNo: refundRequestNo, AmountFen: confirmation.AmountFen, Currency: confirmation.Currency,
	})
	if err != nil || changed || refundedAgain.Status != "refunded" {
		t.Fatalf("duplicate commercial refund was not idempotent: order=%#v changed=%v err=%v", refundedAgain, changed, err)
	}
	refundedSummary, err := db.GetCommercialSummary(uid)
	if err != nil || len(refundedSummary.Entitlements) != 0 || refundedSummary.TotalsByModel["MiniMax-M3"] != 0 {
		t.Fatalf("refunded commercial summary retained quota: summary=%#v err=%v", refundedSummary, err)
	}
	// Nothing paid survives the refund: the worker is due for cleanup at once
	// and the refunded trial must not auto-convert to a monthly subscription.
	var refundWorkerState string
	var refundWorkerExpiry, refundWorkerDeleteAfter time.Time
	var refundWorkerConversion bool
	if err := db.db.QueryRow(`
		SELECT state, package_expires_at, delete_after, conversion_pending
		FROM cloud_worker_lifecycles WHERE worker_uid = $1`, refundWorkerUID).
		Scan(&refundWorkerState, &refundWorkerExpiry, &refundWorkerDeleteAfter, &refundWorkerConversion); err != nil {
		t.Fatalf("read refunded worker lifecycle: %v", err)
	}
	if refundWorkerConversion {
		t.Fatal("refunded trial is still scheduled for conversion")
	}
	// The paid window is over, so the worker expires now — but it must stay
	// parked for the retention window instead of being erased in the next
	// sweep tick (a mistaken refund or a support follow-up needs that room).
	if refundWorkerExpiry.After(time.Now().UTC().Add(time.Minute)) {
		t.Fatalf("refunded worker still reports paid time: expiry=%v", refundWorkerExpiry)
	}
	wantDeleteAfter := refundWorkerExpiry.Add(commercialRefundMinRetentionDays * 24 * time.Hour)
	if diff := refundWorkerDeleteAfter.Sub(wantDeleteAfter); diff > time.Minute || diff < -time.Minute {
		t.Fatalf("refunded worker retention mismatch: delete_after=%v want≈%v (state=%s)",
			refundWorkerDeleteAfter, wantDeleteAfter, refundWorkerState)
	}
	var revokedGrants, reversalEntries int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM commercial_quota_grants WHERE grant_type = 'order' AND source_ref = $1 AND revoked_at IS NOT NULL`, created.OrderNo).Scan(&revokedGrants); err != nil {
		t.Fatalf("count revoked order grants: %v", err)
	}
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM commercial_quota_ledger WHERE source_type = 'refund' AND entry_type = 'revoke' AND amount_cny < 0`).Scan(&reversalEntries); err != nil {
		t.Fatalf("count refund reversal entries: %v", err)
	}
	if revokedGrants != 1 || reversalEntries != 1 {
		t.Fatalf("refund audit mismatch: revoked_grants=%d reversal_entries=%d", revokedGrants, reversalEntries)
	}

	replayOrder, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo:         "CCPGREPLAY0001",
		UID:             uid,
		PlanID:          paidPlanID,
		Channel:         "test",
		ClientRequestID: "pg_replay_request_0001",
		ExpiresAt:       &expiresAt,
	})
	if err != nil {
		t.Fatalf("create payment-event replay order: %v", err)
	}
	replayOrder, claimed, err = db.BeginCommercialOrderPayment(replayOrder.OrderNo, expiresAt)
	if err != nil || !claimed || replayOrder.Status != "pending" {
		t.Fatalf("begin payment-event replay order: order=%#v claimed=%v err=%v", replayOrder, claimed, err)
	}
	replayedConfirmation := *confirmation
	replayedConfirmation.ProviderTradeNo = "PG-TRADE-REPLAY"
	if _, _, err := db.FulfillCommercialOrder(replayOrder.OrderNo, &replayedConfirmation); err == nil || !strings.Contains(err.Error(), "event was already used") {
		t.Fatalf("payment event replay was not rejected: %v", err)
	}
	replayOrder, err = db.GetCommercialOrder(uid, replayOrder.OrderNo)
	if err != nil || replayOrder.Status != "pending" {
		t.Fatalf("event replay changed the target order: order=%#v err=%v", replayOrder, err)
	}
	var replayEntitlements int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM commercial_entitlements WHERE source = 'order' AND source_ref = $1`, replayOrder.OrderNo).Scan(&replayEntitlements); err != nil || replayEntitlements != 0 {
		t.Fatalf("event replay created entitlement: count=%d err=%v", replayEntitlements, err)
	}
	if closed, changed, err := db.CancelCommercialOrder(uid, replayOrder.OrderNo, "cleanup replay test"); err != nil || !changed || closed.Status != "closed" {
		t.Fatalf("close payment-event replay order: order=%#v changed=%v err=%v", closed, changed, err)
	}
	if _, err := db.ClaimCommercialTrial(uid, "pg-paid-plan"); err == nil || !strings.Contains(err.Error(), "unavailable") {
		t.Fatalf("expected paid plan to be rejected as a trial, got %v", err)
	}

	trialPlanID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug:         "pg-trial-plan",
		Name:         "PostgreSQL 体验包",
		Currency:     "CNY",
		SaleState:    "hidden",
		ModelBudgets: map[string]float64{"deepseek-v4-flash": 5},
		DurationDays: 7,
	})
	if err != nil || trialPlanID <= 0 {
		t.Fatalf("create trial commercial plan: id=%d err=%v", trialPlanID, err)
	}
	trialSummary, err := db.ClaimCommercialTrial(uid, "pg-trial-plan")
	if err != nil || trialSummary.TotalsByModel["deepseek-v4-flash"] != 5 {
		t.Fatalf("claim commercial trial: summary=%#v err=%v", trialSummary, err)
	}
	if _, err := db.ClaimCommercialTrial(uid, "pg-trial-plan"); err == nil || !strings.Contains(err.Error(), "already claimed") {
		t.Fatalf("expected duplicate trial rejection, got %v", err)
	}

	managed := []*types.CommercialManagedRelayBudget{{
		UID: uid, Model: "MiniMax-M3", Provider: "minimax", AllowedModels: []string{"MiniMax-M3"}, MaxLimit: 30, ResetDuration: "1M",
	}}
	if err := db.ReplaceCommercialManagedRelayBudgets(uid, managed); err != nil {
		t.Fatalf("save managed relay budgets: %v", err)
	}
	storedManaged, err := db.ListCommercialManagedRelayBudgets(uid)
	if err != nil || len(storedManaged) != 1 || storedManaged[0].Provider != "minimax" || storedManaged[0].MaxLimit != 30 {
		t.Fatalf("managed relay budget mismatch: budgets=%#v err=%v", storedManaged, err)
	}

	testConcurrentCommercialOpenOrderCoalescing(t, db, uid)
}

func testCommercialOfficialPlanUpgrade(t *testing.T, db *Adapter, paidUID, inviteUID int64) {
	t.Helper()
	personalID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: commercialPersonalPlanSlug, Name: "个人版", PriceFen: 39900, Currency: "CNY", SaleState: "test",
		// The official packages sit on the upgrade ladder, so the fixture has to
		// carry a rung. Without it both plans are off-ladder and the "upgrade"
		// below is treated as a separate purchase.
		PlanTier: 2,
		// Whether a package mints a machine is data, not a slug check. The two
		// official packages happen to include one; a new plan defaults to false.
		CloudWorkerIncluded: true,
		ModelBudgets:        map[string]float64{"MiniMax-M2.7": 2100, "MiniMax-M3": 2100, "deepseek-flash": 2100, "glm-5.3-flash": 2100, "gpt-5.6-terra": 2100, "gpt-image-2": 100, "gpt-image-2.5": 100, "gpt-image-2.5-flare": 100, "gpt-image-2.5-sunburst": 100, "chatgpt-image-latest": 100}, DurationDays: 30,
		ModelCreditUnits: 4 * store.ModelCreditUnitsPerCredit,
	})
	if err != nil {
		t.Fatalf("create personal plan: %v", err)
	}
	proID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: commercialProPlanSlug, Name: "专业版", PriceFen: 79900, Currency: "CNY", SaleState: "test",
		PlanTier:            3,
		CloudWorkerIncluded: true,
		// The slot size and retention window travel with the credit, so the
		// fixture must pin them: leaving them empty would exercise the fleet
		// default and never prove the plan's values survive fulfilment.
		CloudWorkerRuntimePlan:   types.CloudWorkerRuntimePro,
		CloudWorkerRetentionDays: 15,
		ModelBudgets:             map[string]float64{"MiniMax-M2.7": 6300, "MiniMax-M3": 6300, "deepseek-flash": 6300, "glm-5.3-flash": 6300, "gpt-5.6-terra": 6300, "gpt-image-2": 300, "gpt-image-2.5": 300, "gpt-image-2.5-flare": 300, "gpt-image-2.5-sunburst": 300, "chatgpt-image-latest": 300}, DurationDays: 30,
		ModelCreditUnits: 9 * store.ModelCreditUnitsPerCredit,
	})
	if err != nil {
		t.Fatalf("create pro plan: %v", err)
	}

	personalOrder := createAndFulfillCommercialTestOrder(t, db, paidUID, personalID, "CCTIERPERSONAL", "tier_personal_request", "tier-personal-event")
	bonusExpiry := time.Now().UTC().Add(7 * 24 * time.Hour)
	bonus, err := db.GrantCommercialQuota(&types.CommercialQuotaGrant{
		UID: paidUID, PlanID: personalID, GrantType: "bonus", Model: "gpt-5.6-terra",
		AmountCNY: 25, ExpiresAt: &bonusExpiry,
	})
	if err != nil {
		t.Fatalf("create personal plan bonus before upgrade: %v", err)
	}

	proOrder := createAndFulfillCommercialTestOrder(t, db, paidUID, proID, "CCTIERPRO", "tier_pro_request", "tier-pro-event")
	if proOrder.PaidAt == nil {
		t.Fatal("paid upgrade order did not retain payment timestamp")
	}
	summary, err := db.GetCommercialSummary(paidUID)
	if err != nil || len(summary.Entitlements) != 1 || summary.Entitlements[0].PlanSlug != commercialProPlanSlug || summary.TotalsByModel["gpt-5.6-terra"] != 6325 {
		t.Fatalf("paid upgrade did not replace personal quota: summary=%#v err=%v", summary, err)
	}
	var bonusRevokedAt sql.NullTime
	if err := db.db.QueryRow(`SELECT revoked_at FROM commercial_quota_grants WHERE id = $1`, bonus.ID).Scan(&bonusRevokedAt); err != nil || bonusRevokedAt.Valid {
		t.Fatalf("independent bonus was revoked during upgrade: revoked_at=%v err=%v", bonusRevokedAt, err)
	}
	var revokedPersonalGrants, upgradeLedger int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM commercial_quota_grants WHERE uid = $1 AND plan_id = $2 AND revoked_at IS NOT NULL`, paidUID, personalID).Scan(&revokedPersonalGrants); err != nil {
		t.Fatalf("count revoked personal grants: %v", err)
	}
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM commercial_quota_ledger WHERE uid = $1 AND source_type = 'upgrade' AND entry_type = 'revoke'`, paidUID).Scan(&upgradeLedger); err != nil {
		t.Fatalf("count upgrade ledger entries: %v", err)
	}
	if revokedPersonalGrants != 10 || upgradeLedger != 10 {
		t.Fatalf("paid upgrade audit mismatch: revoked=%d ledger=%d", revokedPersonalGrants, upgradeLedger)
	}
	var personalState string
	var personalExpiresAt time.Time
	if err := db.db.QueryRow(`SELECT state, expires_at FROM commercial_entitlements WHERE uid = $1 AND source_ref = $2`, paidUID, personalOrder.OrderNo).Scan(&personalState, &personalExpiresAt); err != nil || personalState != "revoked" {
		t.Fatalf("personal entitlement was not revoked: state=%q expires_at=%v err=%v", personalState, personalExpiresAt, err)
	}
	if !personalExpiresAt.Equal(proOrder.PaidAt.UTC()) {
		t.Fatalf("personal entitlement retained time after immediate upgrade: expires_at=%s paid_at=%s", personalExpiresAt.UTC().Format(time.RFC3339Nano), proOrder.PaidAt.UTC().Format(time.RFC3339Nano))
	}
	var proStartsAt, proExpiresAt time.Time
	if err := db.db.QueryRow(`SELECT starts_at, expires_at FROM commercial_entitlements WHERE uid = $1 AND source_ref = $2`, paidUID, proOrder.OrderNo).Scan(&proStartsAt, &proExpiresAt); err != nil {
		t.Fatalf("read pro entitlement dates: %v", err)
	}
	// credit 套餐按自然月对日计费（P0-5.1）：一个月只有 30 天时 AddDate(0,0,30) 恰好与
	// AddDate(0,1,0) 相同，所以这里必须按周期边界算，不能再依赖固定天数。legacy 预算套餐
	// 仍然保持它们售卖时的固定天数。
	expectedProExpiresAt := proOrder.PaidAt.UTC().AddDate(0, 0, proOrder.PlanDurationDays)
	if proOrder.PlanModelCreditUnits > 0 {
		expectedProExpiresAt = store.ModelCreditMonthlyBoundary(proOrder.PaidAt.UTC(), 1)
	}
	if !proStartsAt.Equal(proOrder.PaidAt.UTC()) || !proExpiresAt.Equal(expectedProExpiresAt) {
		t.Fatalf("pro entitlement did not restart from payment: starts_at=%s expires_at=%s paid_at=%s expected_expires=%s", proStartsAt.UTC().Format(time.RFC3339Nano), proExpiresAt.UTC().Format(time.RFC3339Nano), proOrder.PaidAt.UTC().Format(time.RFC3339Nano), expectedProExpiresAt.Format(time.RFC3339Nano))
	}
	var oldCreditState string
	if err := db.db.QueryRow(`SELECT state FROM cloud_worker_credits WHERE uid = $1 AND source_ref = $2`, paidUID, "order:"+personalOrder.OrderNo).Scan(&oldCreditState); err != nil || oldCreditState != "revoked" {
		t.Fatalf("superseded personal cloud-worker credit remained usable: state=%q err=%v", oldCreditState, err)
	}
	var availableCredits int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM cloud_worker_credits WHERE uid = $1 AND state = 'available' AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`, paidUID).Scan(&availableCredits); err != nil || availableCredits != 1 {
		t.Fatalf("immediate upgrade should leave exactly one available cloud-worker credit: count=%d err=%v", availableCredits, err)
	}
	// The upgrade credit must describe the package that was paid for. The slot
	// size and retention window are read from the plan inside the fulfilment
	// transaction and copied onto the credit, because a credit can outlive the
	// plan row: a retired package is archived while paid credits stay spendable.
	// Without this assertion a plan that sold "pro" could silently provision a
	// default-sized slot and a shorter retention than the copy promised.
	var creditRuntimePlan string
	var creditRetentionDays int
	if err := db.db.QueryRow(`
		SELECT runtime_plan, retention_days FROM cloud_worker_credits
		WHERE uid = $1 AND source_ref = $2`, paidUID, "order:"+proOrder.OrderNo).Scan(&creditRuntimePlan, &creditRetentionDays); err != nil {
		t.Fatalf("read upgrade credit slot: %v", err)
	}
	if creditRuntimePlan != types.CloudWorkerRuntimePro {
		t.Fatalf("upgrade credit slot=%q want %q", creditRuntimePlan, types.CloudWorkerRuntimePro)
	}
	if creditRetentionDays != 15 {
		t.Fatalf("upgrade credit retention=%d want 15", creditRetentionDays)
	}
	personalRenewal, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo: "CCTIERPROREPEAT", UID: paidUID, PlanID: proID, Channel: "test",
		ClientRequestID: "tier_pro_repeat_request",
	})
	if err != nil {
		t.Fatalf("active pro plan could not be renewed: %v", err)
	}
	createAndFulfillCommercialTestOrder(t, db, paidUID, proID, personalRenewal.OrderNo, "tier_pro_repeat_confirm", "tier-pro-repeat-event")
	var renewalStartsAt, renewalExpiresAt time.Time
	if err := db.db.QueryRow(`SELECT starts_at, expires_at FROM commercial_entitlements WHERE uid = $1 AND source_ref = $2`, paidUID, personalRenewal.OrderNo).Scan(&renewalStartsAt, &renewalExpiresAt); err != nil {
		t.Fatalf("read pro renewal dates: %v", err)
	}
	expectedRenewalExpiresAt := proExpiresAt.AddDate(0, 0, personalRenewal.PlanDurationDays)
	if personalRenewal.PlanModelCreditUnits > 0 {
		// 提前续费只延长有效期到下一个自然月边界，不提前发额度（P0-5.3）。
		expectedRenewalExpiresAt = store.ModelCreditMonthlyBoundary(proOrder.PaidAt.UTC(), 2)
	}
	if !renewalStartsAt.Equal(proExpiresAt) || !renewalExpiresAt.Equal(expectedRenewalExpiresAt) {
		t.Fatalf("pro renewal did not append a new period: starts=%s expires=%s previous=%s", renewalStartsAt.UTC().Format(time.RFC3339Nano), renewalExpiresAt.UTC().Format(time.RFC3339Nano), proExpiresAt.UTC().Format(time.RFC3339Nano))
	}
	for _, blocked := range []struct {
		planID int64
		want   string
	}{
		{personalID, "below active plan"},
	} {
		if _, err := db.CreateCommercialOrder(&types.CommercialOrder{
			OrderNo: fmt.Sprintf("CCTIERBLOCKED%d", blocked.planID), UID: paidUID, PlanID: blocked.planID, Channel: "test",
			ClientRequestID: fmt.Sprintf("tier_blocked_request_%d", blocked.planID),
		}); err == nil || !strings.Contains(err.Error(), blocked.want) {
			t.Fatalf("plan tier purchase was not blocked: plan=%d err=%v", blocked.planID, err)
		}
	}

	// A paid renewal must extend the buyer's existing worker instead of
	// granting a second provisioning credit: the machine the package covers
	// already exists, and a duplicate credit would entitle a second one. The
	// credit only comes back when the worker is past recovery — the destroy
	// already started — so a payment that lands during that window can still
	// fund a replacement instance.
	tierWorker, err := db.CreateUser(&types.User{
		Username: "commercial-tier-worker", Email: "commercial-tier-worker@example.test", DisplayName: "Tier Worker",
		AccountType: types.AccountHuman, PassHash: []byte("commercial-tier-worker-hash"),
	})
	if err != nil {
		t.Fatalf("create tier worker: %v", err)
	}
	// Simulate the credit already spent on that worker.
	if _, err := db.db.Exec(`UPDATE cloud_worker_credits SET state = 'consumed' WHERE uid = $1 AND state = 'available'`, paidUID); err != nil {
		t.Fatalf("consume tier cloud-worker credit: %v", err)
	}
	if _, err := db.db.Exec(`
		INSERT INTO cloud_worker_lifecycles(worker_uid, owner_uid, tenant_name, package_expires_at, delete_after, state)
		VALUES ($1, $2, 'tier-tenant', $3, $4, 'active')`, tierWorker, paidUID, renewalExpiresAt, renewalExpiresAt.Add(15*24*time.Hour)); err != nil {
		t.Fatalf("seed tier lifecycle: %v", err)
	}
	createAndFulfillCommercialTestOrder(t, db, paidUID, proID, "CCTIERWORKERDUP", "tier_worker_dup_request", "tier-worker-dup-event")
	var dupExpiresAt time.Time
	if err := db.db.QueryRow(`SELECT expires_at FROM commercial_entitlements WHERE uid = $1 AND source_ref = $2`, paidUID, "CCTIERWORKERDUP").Scan(&dupExpiresAt); err != nil {
		t.Fatalf("read duplicate renewal entitlement: %v", err)
	}
	var tierLifecycleExpiry, tierTarget time.Time
	if err := db.db.QueryRow(`SELECT package_expires_at,ecs_target FROM cloud_worker_lifecycles WHERE worker_uid = $1`, tierWorker).Scan(&tierLifecycleExpiry, &tierTarget); err != nil {
		t.Fatalf("read tier lifecycle: %v", err)
	}
	if !tierTarget.Equal(dupExpiresAt) || !tierLifecycleExpiry.Equal(renewalExpiresAt) {
		t.Fatalf("renewal must record one ECS target without assuming payment: lifecycle=%s target=%s entitlement=%s", tierLifecycleExpiry, tierTarget, dupExpiresAt)
	}
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM cloud_worker_credits WHERE uid = $1 AND state = 'available' AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`, paidUID).Scan(&availableCredits); err != nil || availableCredits != 0 {
		t.Fatalf("renewal of an existing worker granted a duplicate credit: count=%d err=%v", availableCredits, err)
	}
	// Once the sweep has claimed the destroy, the instance cannot be revived.
	// The next payment must hand back a credit for a replacement worker.
	if _, err := db.db.Exec(`UPDATE cloud_worker_lifecycles SET state = 'delete_running' WHERE worker_uid = $1`, tierWorker); err != nil {
		t.Fatalf("mark tier lifecycle unrecoverable: %v", err)
	}
	createAndFulfillCommercialTestOrder(t, db, paidUID, proID, "CCTIERWORKERREBUILD", "tier_worker_rebuild_request", "tier-worker-rebuild-event")
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM cloud_worker_credits WHERE uid = $1 AND state = 'available' AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`, paidUID).Scan(&availableCredits); err != nil || availableCredits != 1 {
		t.Fatalf("payment during an unrecoverable destroy must provide a rebuild credit: count=%d err=%v", availableCredits, err)
	}
	// An unspent credit already is the rebuild ticket: paying again while it
	// waits must not stack a second one.
	if _, err := db.db.Exec(`UPDATE cloud_worker_lifecycles SET state = 'deleted' WHERE worker_uid = $1`, tierWorker); err != nil {
		t.Fatalf("finish tier lifecycle deletion: %v", err)
	}
	createAndFulfillCommercialTestOrder(t, db, paidUID, proID, "CCTIERWORKERHOLD", "tier_worker_hold_request", "tier-worker-hold-event")
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM cloud_worker_credits WHERE uid = $1 AND state = 'available' AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP)`, paidUID).Scan(&availableCredits); err != nil || availableCredits != 1 {
		t.Fatalf("an unspent rebuild credit must not be duplicated: count=%d err=%v", availableCredits, err)
	}

	// 邀请的赠送额度是邀请自己的数量（默认 20 credit），不再从套餐 model_credit_units
	// 继承；这里的 fixture 显式指定面额，断言才能保持精确。
	personalInvite := &types.CommercialInviteCode{
		Code: "TIER-PERSONAL", PlanID: personalID, MaxRedemptions: 1, CloudWorkerCredits: 2,
		ModelCreditUnits: 4 * store.ModelCreditUnitsPerCredit,
	}
	if _, err := db.CreateCommercialInviteCode(personalInvite); err != nil {
		t.Fatalf("create personal invite: %v", err)
	}
	proInvite := &types.CommercialInviteCode{
		Code: "TIER-PRO", PlanID: proID, MaxRedemptions: 1, CloudWorkerCredits: 1,
		ModelCreditUnits: 9 * store.ModelCreditUnitsPerCredit,
	}
	if _, err := db.CreateCommercialInviteCode(proInvite); err != nil {
		t.Fatalf("create pro invite: %v", err)
	}
	pendingExpiresAt := time.Now().UTC().Add(20 * time.Minute)
	pendingPersonal, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo: "CCTIERINVITEPENDING", UID: inviteUID, PlanID: personalID, Channel: "test",
		ClientRequestID: "tier_invite_pending_request", ExpiresAt: &pendingExpiresAt,
	})
	if err != nil {
		t.Fatalf("create pending order before invite: %v", err)
	}
	if _, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo: "CCTIERCROSSPENDING", UID: inviteUID, PlanID: proID, Channel: "test",
		ClientRequestID: "tier_cross_pending_request", ExpiresAt: &pendingExpiresAt,
	}); err == nil || !strings.Contains(err.Error(), "already pending") {
		t.Fatalf("cross-tier pending order was not blocked: %v", err)
	}
	if _, err := db.RedeemCommercialInvite(inviteUID, personalInvite.Code); err == nil || !strings.Contains(err.Error(), "already pending") {
		t.Fatalf("invite redemption ignored pending payment order: %v", err)
	}
	if _, changed, err := db.CancelCommercialOrder(inviteUID, pendingPersonal.OrderNo, "continue tier test"); err != nil || !changed {
		t.Fatalf("cancel pending order before invite: changed=%v err=%v", changed, err)
	}
	if _, err := db.RedeemCommercialInvite(inviteUID, personalInvite.Code); err != nil {
		t.Fatalf("redeem personal invite: %v", err)
	}
	var inviteGiftUnits int64
	if err := db.db.QueryRow(`SELECT gift_units FROM model_credit_accounts WHERE uid = $1`, inviteUID).Scan(&inviteGiftUnits); err != nil || inviteGiftUnits != 4*store.ModelCreditUnitsPerCredit {
		t.Fatalf("personal invite gift balance mismatch: units=%d err=%v", inviteGiftUnits, err)
	}
	var personalEntitlementID int64
	if err := db.db.QueryRow(`
		SELECT id FROM commercial_entitlements
		WHERE uid = $1 AND source = 'invite' AND source_ref = $2`, inviteUID, personalInvite.Code).Scan(&personalEntitlementID); err != nil {
		t.Fatalf("load personal invite entitlement: %v", err)
	}
	var personalCredits int
	if err := db.db.QueryRow(`
		SELECT COUNT(*) FROM cloud_worker_credits
		WHERE uid = $1 AND entitlement_id = $2 AND state = 'available'`, inviteUID, personalEntitlementID).Scan(&personalCredits); err != nil || personalCredits != 2 {
		t.Fatalf("personal invite credits mismatch: count=%d err=%v", personalCredits, err)
	}
	if _, err := db.db.Exec(`
		UPDATE cloud_worker_credits
		SET state = 'reserved', reservation_ref = 'invite-upgrade-in-flight', reserved_at = CURRENT_TIMESTAMP
		WHERE id = (SELECT id FROM cloud_worker_credits WHERE entitlement_id = $1 ORDER BY id LIMIT 1)`, personalEntitlementID); err != nil {
		t.Fatalf("reserve personal invite credit: %v", err)
	}
	inviteSummary, err := db.RedeemCommercialInvite(inviteUID, proInvite.Code)
	if err != nil || len(inviteSummary.Entitlements) != 1 || inviteSummary.Entitlements[0].PlanSlug != commercialProPlanSlug || inviteSummary.TotalsByModel["gpt-5.6-terra"] != 6300 {
		t.Fatalf("invite upgrade did not replace personal quota: summary=%#v err=%v", inviteSummary, err)
	}
	if err := db.db.QueryRow(`SELECT gift_units FROM model_credit_accounts WHERE uid = $1`, inviteUID).Scan(&inviteGiftUnits); err != nil || inviteGiftUnits != 13*store.ModelCreditUnitsPerCredit {
		t.Fatalf("pro invite gift balance mismatch: units=%d err=%v", inviteGiftUnits, err)
	}
	var inviteGrantEvents int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM model_credit_ledger_events WHERE uid = $1 AND bucket = 'gift' AND event_type = 'grant' AND event_key LIKE 'grant:invite:%'`, inviteUID).Scan(&inviteGrantEvents); err != nil || inviteGrantEvents != 2 {
		t.Fatalf("invite gift ledger event count=%d err=%v", inviteGrantEvents, err)
	}
	var revokedPersonal, reservedPersonal, availablePro int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM cloud_worker_credits WHERE entitlement_id = $1 AND state = 'revoked'`, personalEntitlementID).Scan(&revokedPersonal); err != nil {
		t.Fatalf("count revoked personal invite credits: %v", err)
	}
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM cloud_worker_credits WHERE entitlement_id = $1 AND state = 'reserved'`, personalEntitlementID).Scan(&reservedPersonal); err != nil {
		t.Fatalf("count reserved personal invite credits: %v", err)
	}
	if err := db.db.QueryRow(`
		SELECT COUNT(*) FROM cloud_worker_credits c
		JOIN commercial_entitlements e ON e.id = c.entitlement_id
		WHERE e.uid = $1 AND e.source_ref = $2 AND c.state = 'available'`, inviteUID, proInvite.Code).Scan(&availablePro); err != nil {
		t.Fatalf("count available pro invite credits: %v", err)
	}
	if revokedPersonal != 1 || reservedPersonal != 1 || availablePro != 1 {
		t.Fatalf("invite upgrade credit states mismatch: revoked_personal=%d reserved_personal=%d available_pro=%d", revokedPersonal, reservedPersonal, availablePro)
	}
	// The invite path used to insert the credit by hand without the slot column.
	// Every invite-funded shared worker then fell back to the fleet default, so a
	// ¥159 package delivered the same container as a ¥59 one. The order path has
	// had this assertion since the column landed; the invite path needs its own,
	// because it does not go through grantCloudWorkerCredit.
	var inviteCreditRuntimePlan string
	if err := db.db.QueryRow(`
		SELECT c.runtime_plan FROM cloud_worker_credits c
		JOIN commercial_entitlements e ON e.id = c.entitlement_id
		WHERE e.uid = $1 AND e.source_ref = $2 AND c.state = 'available'`, inviteUID, proInvite.Code).Scan(&inviteCreditRuntimePlan); err != nil {
		t.Fatalf("load invite credit slot: %v", err)
	}
	if inviteCreditRuntimePlan != types.CloudWorkerRuntimePro {
		t.Fatalf("invite credit slot=%q want %q", inviteCreditRuntimePlan, types.CloudWorkerRuntimePro)
	}
	if _, err := db.db.Exec(`UPDATE cloud_worker_credits SET reserved_at = CURRENT_TIMESTAMP - INTERVAL '30 minutes' WHERE entitlement_id = $1 AND state = 'reserved'`, personalEntitlementID); err != nil {
		t.Fatalf("age personal invite reservation: %v", err)
	}
	if ok, err := db.ReserveCloudWorkerCredit(inviteUID, "invite-upgrade-retry"); err != nil || !ok {
		t.Fatalf("reserve pro credit after stale personal reservation: ok=%v err=%v", ok, err)
	}
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM cloud_worker_credits WHERE entitlement_id = $1 AND state = 'revoked'`, personalEntitlementID).Scan(&revokedPersonal); err != nil || revokedPersonal != 2 {
		t.Fatalf("stale superseded invite credit was restored: revoked=%d err=%v", revokedPersonal, err)
	}
}

func createAndFulfillCommercialTestOrder(t *testing.T, db *Adapter, uid, planID int64, orderNo, requestID, eventID string) *types.CommercialOrder {
	t.Helper()
	expiresAt := time.Now().UTC().Add(20 * time.Minute)
	order, err := db.CreateCommercialOrder(&types.CommercialOrder{
		OrderNo: orderNo, UID: uid, PlanID: planID, Channel: "test", ClientRequestID: requestID, ExpiresAt: &expiresAt,
	})
	if err != nil {
		t.Fatalf("create tier order %s: %v", orderNo, err)
	}
	confirmation := &types.CommercialPaymentConfirmation{
		Channel: "test", EventID: eventID, ProviderTradeNo: "trade-" + eventID,
		AmountFen: order.AmountFen, Currency: order.Currency, PaidAt: time.Now().UTC(), PayloadHash: strings.Repeat("c", 64),
	}
	fulfilled, changed, err := db.FulfillCommercialOrder(order.OrderNo, confirmation)
	if err != nil || !changed || fulfilled.Status != "fulfilled" {
		t.Fatalf("fulfill tier order %s: order=%#v changed=%v err=%v", orderNo, fulfilled, changed, err)
	}
	return fulfilled
}

func testConcurrentCommercialOpenOrderCoalescing(t *testing.T, db *Adapter, uid int64) {
	t.Helper()
	planID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: "pg-concurrent-plan", Name: "PostgreSQL 并发下单包", PriceFen: 100, Currency: "CNY",
		SaleState: "test", ModelBudgets: map[string]float64{"gpt-5.6-terra": 1}, DurationDays: 30,
	})
	if err != nil {
		t.Fatalf("create concurrent commercial plan: %v", err)
	}

	const workers = 16
	expiresAt := time.Now().UTC().Add(20 * time.Minute)
	start := make(chan struct{})
	orderNos := make(chan string, workers)
	errs := make(chan error, workers)
	var wg sync.WaitGroup
	for i := range workers {
		wg.Add(1)
		go func(index int) {
			defer wg.Done()
			<-start
			order, createErr := db.CreateCommercialOrder(&types.CommercialOrder{
				OrderNo:         fmt.Sprintf("CCPGCONCURRENT%04d", index),
				UID:             uid,
				PlanID:          planID,
				Channel:         "test",
				ClientRequestID: fmt.Sprintf("pg_concurrent_request_%04d", index),
				ExpiresAt:       &expiresAt,
			})
			if createErr != nil {
				errs <- createErr
				return
			}
			orderNos <- order.OrderNo
		}(i)
	}
	close(start)
	wg.Wait()
	close(orderNos)
	close(errs)
	for createErr := range errs {
		if createErr != nil {
			t.Fatalf("concurrent commercial order failed: %v", createErr)
		}
	}
	var canonical string
	for orderNo := range orderNos {
		if canonical == "" {
			canonical = orderNo
		}
		if orderNo != canonical {
			t.Fatalf("concurrent requests produced multiple open orders: first=%s other=%s", canonical, orderNo)
		}
	}
	if canonical == "" {
		t.Fatal("concurrent requests returned no order")
	}
	var openOrders, aliases int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM commercial_orders WHERE uid = $1 AND plan_id = $2 AND status IN ('created','pending')`, uid, planID).Scan(&openOrders); err != nil {
		t.Fatalf("count concurrent open orders: %v", err)
	}
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM commercial_order_request_ids WHERE uid = $1 AND order_no = $2`, uid, canonical).Scan(&aliases); err != nil {
		t.Fatalf("count concurrent request aliases: %v", err)
	}
	if openOrders != 1 || aliases != workers {
		t.Fatalf("concurrent order coalescing mismatch: open_orders=%d aliases=%d", openOrders, aliases)
	}
}
func TestPostgresCommercialAdjustmentContract(t *testing.T) {
	rawDSN := os.Getenv("CATS_PG_TEST_DSN")
	if rawDSN == "" {
		t.Skip("set CATS_PG_TEST_DSN to run PostgreSQL integration tests")
	}
	schemaName := fmt.Sprintf("cats_commercial_adjustment_test_%d", time.Now().UnixNano())
	base := &Adapter{}
	if err := base.Open(rawDSN); err != nil {
		t.Fatalf("open base postgres connection: %v", err)
	}
	defer base.Close()
	if _, err := base.db.Exec(`CREATE SCHEMA ` + quoteIdent(schemaName)); err != nil {
		t.Fatalf("create commercial baseline test schema: %v", err)
	}
	defer base.db.Exec(`DROP SCHEMA ` + quoteIdent(schemaName) + ` CASCADE`)

	db := &Adapter{}
	if err := db.Open(dsnWithSearchPath(t, rawDSN, schemaName)); err != nil {
		t.Fatalf("open commercial baseline postgres connection: %v", err)
	}
	defer db.Close()
	if err := db.CreateSchema(); err != nil {
		t.Fatalf("create commercial baseline schema objects: %v", err)
	}
	testCommercialAdjustmentContract(t, db)
}
