package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
)

func TestBetaOpsSchemaParity(t *testing.T) {
	up, err := os.ReadFile("../migrations/postgres/000091_beta_ops.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(up)) != strings.TrimSpace(createBetaOpsSchema) {
		t.Fatal("startup schema differs from migration 000091")
	}
	beforeMidnight := time.Date(2025, 2, 1, 15, 59, 59, 0, time.UTC)
	if betaOpsDay(beforeMidnight).Format(time.DateOnly) != "2025-02-01" ||
		betaOpsDay(beforeMidnight.Add(time.Second)).Format(time.DateOnly) != "2025-02-02" {
		t.Fatal("beta ops day does not roll over at Beijing midnight")
	}
}

func TestBetaOpsMigrationAfterECSRentalKeepsLegacyReferralCreationUnknown(t *testing.T) {
	db := commercialPolicyTestDB(t)
	execRetireV4MigrationFile(t, db, "000101_ecs_jobs.down.sql")
	execRetireV4MigrationFile(t, db, "000091_beta_ops.down.sql")
	execRetireV4MigrationFile(t, db, "000090_ecs_rental.down.sql")
	execRetireV4MigrationFile(t, db, "000090_ecs_rental.up.sql")
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash) VALUES (1,'issuer','x')`)
	plan := seedGLM53MigrationPlan(t, db, "beta-legacy-issuer", "Legacy issuer", `{}`)
	betaOpsExec(t, db, `INSERT INTO commercial_invite_codes(code, plan_id, created_by_uid, created_at, updated_at) VALUES
		('LEGACY-UNCHANGED',$1,1,'2025-01-01','2025-01-01'), ('LEGACY-EDITED',$1,1,'2025-01-01','2025-01-02')`, plan)
	betaOpsExec(t, db, `INSERT INTO user_referral_codes(code, inviter_uid, slot) VALUES ('LEGACY-CODE',1,1)`)
	execRetireV4MigrationFile(t, db, "000091_beta_ops.up.sql")
	execRetireV4MigrationFile(t, db, "000091_beta_ops.up.sql")
	betaOpsExec(t, db, `INSERT INTO user_referral_codes(code, inviter_uid, slot) VALUES ('NEW-CODE',1,2)`)
	var oldUnknown, newKnown bool
	if err := db.db.QueryRow(`SELECT bool_and(created_at IS NULL) FILTER (WHERE slot = 1),
		bool_and(created_at IS NOT NULL) FILTER (WHERE slot = 2) FROM user_referral_codes`).Scan(&oldUnknown, &newKnown); err != nil {
		t.Fatal(err)
	}
	if !oldUnknown || !newKnown {
		t.Fatalf("legacy creation unknown=%v, new creation recorded=%v", oldUnknown, newKnown)
	}
	betaOpsExec(t, db, `UPDATE commercial_invite_codes SET created_by_uid = NULL WHERE code = 'LEGACY-UNCHANGED'`)
	var legacyIssuerPreserved, legacyEditorUnknown bool
	if err := db.db.QueryRow(`SELECT bool_and(issuer_uid = 1) FILTER (WHERE code = 'LEGACY-UNCHANGED'),
		bool_and(issuer_uid IS NULL) FILTER (WHERE code = 'LEGACY-EDITED') FROM beta_ops_admin_codes`).Scan(
		&legacyIssuerPreserved, &legacyEditorUnknown); err != nil {
		t.Fatal(err)
	}
	if !legacyIssuerPreserved || !legacyEditorUnknown {
		t.Fatalf("legacy issuance coverage: unchanged issuer preserved=%v, earlier editor unknown=%v", legacyIssuerPreserved, legacyEditorUnknown)
	}
	execRetireV4MigrationFile(t, db, "000091_beta_ops.down.sql")
	var ecsRetained, betaRemoved bool
	if err := db.db.QueryRow(`SELECT to_regclass('ecs_rentals') IS NOT NULL,
		to_regclass('beta_ops_recoveries') IS NULL AND to_regclass('beta_ops_inactive') IS NULL AND
		to_regclass('beta_ops_admin_codes') IS NULL AND to_regprocedure('beta_ops_capture_recovery()') IS NULL`).Scan(&ecsRetained, &betaRemoved); err != nil {
		t.Fatal(err)
	}
	if !ecsRetained || !betaRemoved {
		t.Fatalf("rollback retained ECS=%v, removed beta=%v", ecsRetained, betaRemoved)
	}
}

func TestBetaOpsReportsAndRefreshRollback(t *testing.T) {
	db := commercialPolicyTestDB(t)
	ctx := context.Background()
	start := time.Date(2025, 2, 1, 0, 0, 0, 0, betaOpsBeijing)
	at := func(day int, hour int) time.Time {
		return start.AddDate(0, 0, day-1).Add(time.Duration(hour) * time.Hour)
	}
	day := func(n int) string { return at(n, 0).Format(time.DateOnly) }
	if pending, _ := readBetaOpsTestReport(t, db, start, "overview", 0, 5, ""); pending.Version != 1 || pending.UpdatedAt != nil ||
		pending.StartDay != day(1) || pending.EndDay != day(31) || pending.Coverage["chat"] != "pending" || pending.Rows == nil {
		t.Fatalf("invalid pending response: %+v", pending)
	}

	betaOpsExec(t, db, `INSERT INTO users(id, username, account_type, pass_hash, created_at) VALUES
		(1,'issuer','human','x',$1), (2,'beta-admin','human','x',$2), (3,'old-referral','human','x',$1),
		(4,'beta-referral','human','x',$2), (5,'worker','bot','x',$1), (6,'later-invite','human','x',$3)`, at(-2, 0), at(1, 0), at(5, 0))
	plan := seedGLM53MigrationPlan(t, db, "beta-ops-plan", "Beta report", `{}`)
	betaOpsExec(t, db, `INSERT INTO commercial_invite_codes(code, plan_id, created_at) VALUES
		('REDEEMABLE_ADMIN_TEST_CODE',$1,$2)`, plan, at(1, 0))
	betaOpsExec(t, db, `INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, starts_at, created_at)
		VALUES(2,$1,'invite','redeemable_admin_test_code',$2,$3)`, plan, at(1, 1), at(1, 0))
	betaOpsExec(t, db, `INSERT INTO user_referral_codes(code, inviter_uid, slot, invitee_uid, redeemed_at, created_at, trial_expires_at) VALUES
		('REDEEMABLE_REFERRAL_OLD',1,1,3,$1,NULL,$4), ('REDEEMABLE_REFERRAL_ONE',1,2,2,$2,$2,$4),
		('REDEEMABLE_REFERRAL_TWO',1,3,4,$1,$1,$4), ('REDEEMABLE_LATE',2,1,6,$3,$3,$4)`,
		at(1, 2), at(2, 0), at(5, 1), at(15, 0))
	betaOpsExec(t, db, `INSERT INTO cloud_worker_lifecycles(worker_uid, owner_uid, tenant_name, package_expires_at, state, deleted_at)
		VALUES (5,2,'private-worker-tenant',$1,'deleted',$1)`, at(4, 0))

	// The prior cash payment is lifetime and makes the beta payment a repeat.
	insertOrder := func(no string, uid int64, planID any, kind, channel, status string, fen int64, paid, fulfilled, refund any) {
		t.Helper()
		betaOpsExec(t, db, `INSERT INTO commercial_orders(order_no, uid, plan_id, plan_slug, plan_name, plan_duration_days,
			amount_fen, channel, client_request_id, kind, status, paid_at, fulfilled_at, refunded_at)
			VALUES($1,$2,$3,'beta-ops-plan','Beta report',30,$4,$5,$1,$6,$7,$8,$9,$10)`,
			no, uid, planID, fen, channel, kind, status, paid, fulfilled, refund)
	}
	insertOrder("cash-older", 2, plan, "plan", "alipay_page", "fulfilled", 70, at(0, 22), at(0, 23), nil)
	insertOrder("cash-beta", 2, plan, "plan", "alipay_page", "refunded", 120, at(3, 23), at(4, 0), at(5, 0))
	insertOrder("cash-first", 4, nil, "credit_topup", "alipay_page", "fulfilled", 200, at(3, 4), at(3, 5), nil)
	insertOrder("cash-referral-repeat", 4, nil, "credit_topup", "alipay_page", "fulfilled", 50, at(3, 6), at(3, 7), nil)
	insertOrder("cash-before-first-binding", 6, plan, "plan", "alipay_page", "refunded", 90, at(5, 0), at(5, 0), at(6, 0))
	insertOrder("cash-test", 4, plan, "plan", "test", "fulfilled", 999, at(1, 0), at(1, 0), nil)
	insertOrder("cash-unfulfilled", 3, plan, "plan", "alipay_page", "paid", 999, at(3, 0), nil, nil)
	insertOrder("cash-after-recovery", 2, plan, "plan", "alipay_page", "fulfilled", 230, at(5, 0), at(5, 1), nil)

	events := []store.BetaOpsEvent{
		{Kind: "chat", Key: "private-event-1", UID: 2, OccurredAt: at(1, 23)},
		{Kind: "click", Key: "private-event-2", UID: 2, OccurredAt: at(2, 0), Surface: "apps"},
		{Kind: "click", Key: "private-event-3", UID: 2, OccurredAt: at(3, 0), Surface: "artifact"},
		{Kind: "view", Key: "private-event-4", UID: 2, OccurredAt: at(3, 1), Surface: "apps"},
		{Kind: "view", Key: "private-event-5", UID: 2, OccurredAt: at(3, 2), Surface: "apps"},
		{Kind: "view", Key: "private-event-6", UID: 3, OccurredAt: at(3, 2), Surface: "skills"},
		{Kind: "view", Key: "private-event-7", UID: 2, OccurredAt: at(3, 2), Surface: "artifact"},
		{Kind: "chat", Key: "private-event-8", UID: 3, OccurredAt: at(3, 2)},
		{Kind: "chat", Key: "private-event-9", UID: 4, OccurredAt: at(3, 3)},
		{Kind: "chat", Key: "private-event-10", UID: 5, OccurredAt: at(3, 3)},
		{Kind: "artifact_publish", Key: "private-event-11", UID: 2, OccurredAt: at(3, 3)},
		{Kind: "artifact_publish", Key: "private-event-12", UID: 2, OccurredAt: at(5, 3)},
	}
	for range 2 {
		if err := db.RecordBetaOpsEvents(ctx, events); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.RefreshBetaOps(ctx, start, 31); err != nil {
		t.Fatal(err)
	}

	overview, original := readBetaOpsTestReport(t, db, start, "overview", 0, 200, "")
	if overview.UpdatedAt == nil || overview.Coverage["chat"] != "partial" || overview.Coverage["pages"] != "partial" ||
		overview.Coverage["invites"] != "partial" || overview.Coverage["machine_cost"] != "unavailable" || len(overview.Rows) != 95 {
		t.Fatalf("overview metadata: version=%d updated=%v coverage=%v rows=%d", overview.Version, overview.UpdatedAt, overview.Coverage, len(overview.Rows))
	}
	assertBetaOpsRow(t, overview, map[string]any{"kind": "channel", "channel": "admin"},
		map[string]any{"registered": float64(1), "activated": float64(1), "effective": float64(1), "first_paid": float64(0),
			"paid_fen": float64(350), "refund_fen": float64(120)})
	assertBetaOpsRow(t, overview, map[string]any{"kind": "channel", "channel": "referral"},
		map[string]any{"registered": float64(2), "activated": float64(3), "effective": float64(1), "first_paid": float64(1),
			"paid_fen": float64(250), "refund_fen": float64(0)})
	assertBetaOpsRow(t, overview, map[string]any{"day": day(3), "channel": "all"},
		map[string]any{"dau": float64(3), "wau": float64(1), "apps_pv": float64(2), "apps_uv": float64(1), "skills_pv": float64(1)})
	page, _ := readBetaOpsTestReport(t, db, start, "overview", 0, 1, "")
	if page.NextOffset == nil || *page.NextOffset != 1 || len(page.Rows) != 1 {
		t.Fatalf("bad first page: %+v", page)
	}
	page, _ = readBetaOpsTestReport(t, db, start, "overview", 94, 1, "")
	if page.NextOffset != nil || len(page.Rows) != 1 {
		t.Fatalf("bad last page: %+v", page)
	}

	invites, invitedRaw := readBetaOpsTestReport(t, db, start, "invites", 0, 200, "")
	adminCode := assertBetaOpsRow(t, invites, map[string]any{"channel": "admin"},
		map[string]any{"redemptions": float64(1), "issuer_uid": nil, "first_activated_at": "2025-01-31T17:00:00+00:00"})
	codeID, ok := adminCode["code_id"].(string)
	if !ok || len(codeID) != 32 || !strings.HasPrefix(adminCode["code_label"].(string), "••••-") {
		t.Fatalf("bad opaque code ID or label: %+v", adminCode)
	}
	details, detailRaw := readBetaOpsTestReport(t, db, start, "redemptions", 0, 50, codeID)
	assertBetaOpsRow(t, details, map[string]any{"kind": "redemption", "uid": float64(2)},
		map[string]any{"first_attribution": true, "code_id": codeID, "activated_at": "2025-01-31T17:00:00+00:00"})
	assertBetaOpsRow(t, details, map[string]any{"kind": "day", "day": day(3)},
		map[string]any{"conversations": float64(0), "clicks": float64(0), "dau": float64(1), "wau": float64(1)})
	assertBetaOpsRow(t, details, map[string]any{"kind": "day", "day": day(1)}, map[string]any{"conversations": float64(1)})
	if strings.Contains(strings.ToUpper(invitedRaw+detailRaw), "REDEEMABLE_") || strings.Contains(detailRaw, "private-event") {
		t.Fatal("report exposes a redeemable code or event key")
	}

	orders, _ := readBetaOpsTestReport(t, db, start, "orders", 0, 100, "")
	assertBetaOpsRow(t, orders, map[string]any{"day": day(3), "kind": "day"},
		map[string]any{"paid_fen": float64(370), "payers": float64(2), "first_payers": float64(1), "repeat_payers": float64(2), "plan_id": nil})
	assertBetaOpsRow(t, orders, map[string]any{"day": day(3), "kind": "plan", "plan_id": nil},
		map[string]any{"paid_fen": float64(250), "first_payers": float64(1), "repeat_payers": float64(1)})
	assertBetaOpsRow(t, orders, map[string]any{"day": day(5), "kind": "day"},
		map[string]any{"paid_fen": float64(320), "refund_fen": float64(120), "repeat_payers": float64(1)})
	users, _ := readBetaOpsTestReport(t, db, start, "users", 0, 10, "2")
	assertBetaOpsRow(t, users, map[string]any{"uid": float64(2)},
		map[string]any{"channel": "admin", "code_label": adminCode["code_label"], "paid_fen": float64(420), "invites": float64(1), "artifacts": float64(2)})
	recovery, recoveryRaw := readBetaOpsTestReport(t, db, start, "recovery", 0, 5, "2")
	assertBetaOpsRow(t, recovery, map[string]any{"uid": float64(2)},
		map[string]any{"worker_uid": float64(5), "paid_fen": float64(190), "invites": float64(0), "artifacts": float64(1)})
	if strings.Contains(recoveryRaw, "private-worker-tenant") {
		t.Fatal("recovery report exposes tenant name")
	}

	criteria := store.BetaOpsReportFilters{Kind: "day", FromDay: day(3), ToDay: day(5)}
	first, _ := readFilteredBetaOpsTestReport(t, db, start, "orders", 0, 2, criteria)
	if !first.SupportsFilters || len(first.Rows) != 2 || first.NextOffset == nil || *first.NextOffset != 2 {
		t.Fatalf("filtered first page: %+v", first)
	}
	assertBetaOpsRow(t, first, map[string]any{"day": day(3), "kind": "day"}, map[string]any{"paid_fen": float64(370)})
	last, _ := readFilteredBetaOpsTestReport(t, db, start, "orders", *first.NextOffset, 2, criteria)
	if len(last.Rows) != 1 || last.NextOffset != nil {
		t.Fatalf("filtered last page: %+v", last)
	}
	assertBetaOpsRow(t, last, map[string]any{"day": day(5), "kind": "day"}, map[string]any{"refund_fen": float64(120)})
	noMatch, _ := readFilteredBetaOpsTestReport(t, db, start, "users", 0, 1, store.BetaOpsReportFilters{Key: "2", Channel: "referral"})
	if len(noMatch.Rows) != 0 || noMatch.NextOffset != nil {
		t.Fatalf("incompatible UID and channel returned rows: %+v", noMatch)
	}
	byEvent, _ := readFilteredBetaOpsTestReport(t, db, start, "recovery", 0, 5, store.BetaOpsReportFilters{Key: "2", Event: "recovery"})
	if len(byEvent.Rows) != 1 {
		t.Fatalf("recovery filter returned unexpected rows: %+v", byEvent)
	}
	assertBetaOpsRow(t, byEvent, map[string]any{"uid": float64(2), "event_kind": "recovery"}, map[string]any{"worker_uid": float64(5)})

	betaOpsExec(t, db, `ALTER TABLE beta_ops_rows ADD CONSTRAINT force_failed_snapshot CHECK (false) NOT VALID`)
	if err := db.RecordBetaOpsEvents(ctx, []store.BetaOpsEvent{{Kind: "chat", Key: "new-event", UID: 2, OccurredAt: at(3, 5)}}); err != nil {
		t.Fatal(err)
	}
	if err := db.RefreshBetaOps(ctx, start, 31); err == nil {
		t.Fatal("expected snapshot refresh failure")
	}
	_, persisted := readBetaOpsTestReport(t, db, start, "overview", 0, 200, "")
	if persisted != original {
		t.Fatal("refresh failure replaced the last successful report")
	}
	var pending int
	if err := db.db.QueryRow(`SELECT count(*) FROM beta_ops_events WHERE NOT applied`).Scan(&pending); err != nil || pending != 1 {
		t.Fatalf("failed refresh consumed pending event: pending=%d err=%v", pending, err)
	}
	betaOpsExec(t, db, `ALTER TABLE beta_ops_rows DROP CONSTRAINT force_failed_snapshot`)
	if err := db.RefreshBetaOps(ctx, start, 31); err != nil {
		t.Fatal(err)
	}
	details, _ = readBetaOpsTestReport(t, db, start, "redemptions", 0, 50, codeID)
	assertBetaOpsRow(t, details, map[string]any{"kind": "day", "day": day(3)}, map[string]any{"conversations": float64(1)})
}

func TestBetaOpsRefreshBatchesAndCoordinates(t *testing.T) {
	db := commercialPolicyTestDB(t)
	ctx := context.Background()
	start := time.Date(2025, 2, 1, 0, 0, 0, 0, betaOpsBeijing)
	betaOpsExec(t, db, `UPDATE beta_ops_settings SET installed_at = $1`, start.AddDate(0, 0, -7))
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash, created_at) VALUES (1,'participant','x',$1)`, start)
	betaOpsExec(t, db, `INSERT INTO beta_ops_events(kind,event_key,uid,occurred_at,surface)
		SELECT 'view', sha256(convert_to(n::text, 'UTF8')), 1, $1, 'apps' FROM generate_series(1, $2::int) n`,
		start, betaOpsRefreshBatch+1)

	lock, err := db.db.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer lock.Rollback()
	if _, err := lock.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ':cats-beta-ops', 0))`); err != nil {
		t.Fatal(err)
	}
	if err := db.RefreshBetaOps(ctx, start, 31); err != nil {
		t.Fatal(err)
	}
	report, _ := readBetaOpsTestReport(t, db, start, "overview", 0, 10, "")
	if report.UpdatedAt != nil {
		t.Fatal("refresh proceeded while another replica held the advisory lock")
	}
	if err := lock.Commit(); err != nil {
		t.Fatal(err)
	}

	for i, expectedCoverage := range []string{"partial", "ready"} {
		if err := db.RefreshBetaOps(ctx, start, 31); err != nil {
			t.Fatal(err)
		}
		report, _ = readBetaOpsTestReport(t, db, start, "overview", 0, 10, "")
		if report.Coverage["pages"] != expectedCoverage {
			t.Fatalf("refresh %d coverage = %q, want %q", i, report.Coverage["pages"], expectedCoverage)
		}
		assertBetaOpsRow(t, report, map[string]any{"day": start.Format(time.DateOnly), "channel": "all"},
			map[string]any{"apps_pv": float64(betaOpsRefreshBatch + i), "apps_uv": float64(1), "dau": float64(0)})
	}
}

func betaOpsExec(t *testing.T, db *Adapter, query string, args ...any) {
	t.Helper()
	if _, err := db.db.Exec(query, args...); err != nil {
		t.Fatal(err)
	}
}

func readBetaOpsTestReport(t *testing.T, db *Adapter, start time.Time, section string, offset, limit int, filter string) (betaOpsReport, string) {
	t.Helper()
	return readFilteredBetaOpsTestReport(t, db, start, section, offset, limit, store.BetaOpsReportFilters{Key: filter})
}

func readFilteredBetaOpsTestReport(t *testing.T, db *Adapter, start time.Time, section string, offset, limit int, filters store.BetaOpsReportFilters) (betaOpsReport, string) {
	t.Helper()
	raw, err := db.ReadBetaOps(context.Background(), start, section, offset, limit, filters)
	if err != nil {
		t.Fatal(err)
	}
	var report betaOpsReport
	if err := json.Unmarshal(raw, &report); err != nil {
		t.Fatal(err)
	}
	return report, string(raw)
}

func assertBetaOpsRow(t *testing.T, report betaOpsReport, key, expected map[string]any) map[string]any {
	t.Helper()
	for _, raw := range report.Rows {
		var row map[string]any
		if err := json.Unmarshal(raw, &row); err != nil {
			t.Fatal(err)
		}
		match := true
		for name, value := range key {
			got, present := row[name]
			match = match && present && got == value
		}
		if !match {
			continue
		}
		for name, value := range expected {
			if got, present := row[name]; !present || got != value {
				t.Errorf("%s row %v field %s = %s, want %v", report.Section, key, name, fmt.Sprint(got), value)
			}
		}
		return row
	}
	t.Fatalf("%s missing row %v", report.Section, key)
	return nil
}

func TestBetaOpsFirstAttributionLineage(t *testing.T) {
	db := commercialPolicyTestDB(t)
	start := time.Date(2025, 2, 1, 0, 0, 0, 0, betaOpsBeijing)
	at := func(hours int) time.Time { return start.Add(time.Duration(hours) * time.Hour) }
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash, created_at)
		SELECT uid, 'lineage-' || uid, 'x', CASE WHEN uid = 1 THEN $1::timestamptz ELSE $2 END
		FROM generate_series(1, 9) uid`, at(-24), start)
	plan := seedGLM53MigrationPlan(t, db, "beta-lineage", "Beta lineage", `{}`)
	betaOpsExec(t, db, `INSERT INTO commercial_invite_codes(code, plan_id, created_by_uid, created_at, max_redemptions)
		VALUES ('BETA-LINEAGE-ADMIN',$1,1,$2,4)`, plan, at(-4))
	// The native admin update may write a new created_by_uid. The analytics
	// snapshot must still use the original issuer in both report sections.
	betaOpsExec(t, db, `UPDATE commercial_invite_codes SET created_by_uid = 9 WHERE code = 'BETA-LINEAGE-ADMIN'`)
	betaOpsExec(t, db, `INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, starts_at, created_at)
		VALUES (2,$1,'invite','beta-lineage-admin',$2,$3), (3,$1,'invite','BETA-LINEAGE-ADMIN',$4,$3),
		(8,$1,'invite','BETA-LINEAGE-ADMIN',$4,$3)`, plan, at(2), at(-1), at(8))
	betaOpsExec(t, db, `INSERT INTO user_referral_codes(code, inviter_uid, slot, invitee_uid, created_at, redeemed_at) VALUES
		('LINEAGE-REFERRAL',2,1,3,$1,$2), ('LINEAGE-THIRD',3,1,4,$3,$4),
		('LINEAGE-EARLY',2,2,5,$5,$4), ('LINEAGE-LEGACY',2,3,6,NULL,$4),
		('LINEAGE-IMPOSSIBLE',2,4,7,$4,$5), ('LINEAGE-TIED',2,5,8,$1,$4),
		('LINEAGE-EQUAL',3,2,9,$2,$4)`, at(3), at(4), at(5), at(8), at(1))
	if err := db.RefreshBetaOps(context.Background(), start, 31); err != nil {
		t.Fatal(err)
	}
	users, _ := readBetaOpsTestReport(t, db, start, "users", 0, 50, "")
	for _, tt := range []struct {
		uid              int
		channel, inviter any
		parent, depth    any
	}{
		{2, "admin", float64(1), nil, float64(1)},
		{3, "referral", float64(2), float64(1), float64(2)},
		{4, "referral", float64(3), float64(2), float64(3)},
		{5, "referral", float64(2), nil, nil},
		{6, "referral", float64(2), nil, nil},
		{7, nil, nil, nil, nil},
		{8, nil, nil, nil, nil},
		{9, "referral", float64(3), nil, nil},
	} {
		assertBetaOpsRow(t, users, map[string]any{"uid": float64(tt.uid)}, map[string]any{
			"channel": tt.channel, "inviter_uid": tt.inviter, "parent_inviter_uid": tt.parent, "invite_depth": tt.depth,
		})
	}
	assertBetaOpsRow(t, users, map[string]any{"uid": float64(2)}, map[string]any{
		"activated_at": at(2).UTC().Format("2006-01-02T15:04:05+00:00"), "invites": float64(4),
	})
	details, _ := readBetaOpsTestReport(t, db, start, "redemptions", 0, 50, "")
	for _, tt := range []struct {
		uid           int
		channel       string
		first         bool
		inviter       any
		parent, depth any
	}{
		{2, "admin", true, float64(1), nil, float64(1)},
		{3, "referral", true, float64(2), float64(1), float64(2)},
		{3, "admin", false, float64(1), nil, nil},
		{5, "referral", true, float64(2), nil, nil},
		{7, "referral", false, nil, nil, nil},
		{8, "admin", false, float64(1), nil, nil},
		{8, "referral", false, float64(2), nil, nil},
	} {
		assertBetaOpsRow(t, details, map[string]any{"kind": "redemption", "uid": float64(tt.uid), "channel": tt.channel}, map[string]any{
			"first_attribution": tt.first, "inviter_uid": tt.inviter, "parent_inviter_uid": tt.parent, "invite_depth": tt.depth,
		})
	}
}

func TestBetaOpsRecoveryFreezesAtDeletionAndSurvivesAccountRemoval(t *testing.T) {
	db := commercialPolicyTestDB(t)
	ctx := context.Background()
	start := betaOpsDay(time.Now()).AddDate(0, 0, -1)
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash, account_type, created_at) VALUES
		(1,'owner','x','human',$1), (2,'worker','x','bot',$1), (3,'invitee','x','human',$2)`, start, start.Add(time.Hour))
	betaOpsExec(t, db, `INSERT INTO user_referral_codes(code, inviter_uid, slot, invitee_uid, created_at, redeemed_at)
		VALUES ('RECOVERY-INVITEE',1,1,3,$1,$2)`, start, start.Add(time.Hour))
	betaOpsExec(t, db, `INSERT INTO commercial_orders(order_no, uid, plan_slug, plan_name, plan_duration_days,
		amount_fen, channel, client_request_id, kind, status, paid_at, fulfilled_at)
		VALUES ('recovery-paid',1,'credit','Credit',0,420,'alipay_page','recovery-paid','credit_topup','fulfilled',$1,$1)`, start)
	if err := db.RecordBetaOpsEvents(ctx, []store.BetaOpsEvent{
		{Kind: "artifact_publish", Key: "pre-recovery", UID: 1, OccurredAt: start},
	}); err != nil {
		t.Fatal(err)
	}
	betaOpsExec(t, db, `INSERT INTO cloud_worker_lifecycles(id, worker_uid, owner_uid, tenant_name, package_expires_at, state)
		VALUES (77,2,1,'recovery-tenant',$1,'delete_running')`, start)
	if err := db.MarkCloudWorkerLifecycleDeleted(77, "provider failed"); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.db.QueryRow(`SELECT count(*) FROM beta_ops_recoveries`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("failed transition produced a recovery: count=%d err=%v", count, err)
	}
	if err := db.DeleteBot(2); err != nil {
		t.Fatal(err)
	}
	if err := db.MarkCloudWorkerLifecycleDeleted(77, ""); err != nil {
		t.Fatal(err)
	}
	var eventAt time.Time
	if err := db.db.QueryRow(`SELECT event_at FROM beta_ops_recoveries WHERE lifecycle_id = 77`).Scan(&eventAt); err != nil {
		t.Fatal(err)
	}
	if err := db.RecordBetaOpsEvents(ctx, []store.BetaOpsEvent{
		{Kind: "artifact_publish", Key: "arrived-after-capture", UID: 1, OccurredAt: start},
	}); err != nil {
		t.Fatal(err)
	}
	if err := db.MarkCloudWorkerLifecycleDeleted(77, ""); err != nil {
		t.Fatal(err)
	}
	// The payment ledger restricts owner deletion. Remove the source rows too to
	// prove the report reads only the contribution recorded at the transition.
	betaOpsExec(t, db, `DELETE FROM commercial_orders WHERE uid = 1`)
	betaOpsExec(t, db, `DELETE FROM beta_ops_events WHERE uid = 1`)
	betaOpsExec(t, db, `DELETE FROM users WHERE id IN (1,2,3)`)
	for range 2 {
		if err := db.RefreshBetaOps(ctx, start, 31); err != nil {
			t.Fatal(err)
		}
		recovery, _ := readBetaOpsTestReport(t, db, start, "recovery", 0, 5, "1")
		if len(recovery.Rows) != 1 || recovery.Coverage["recovery"] != "partial" {
			t.Fatalf("unexpected recovery report: %+v", recovery)
		}
		row := assertBetaOpsRow(t, recovery, map[string]any{"event_kind": "recovery", "uid": float64(1)}, map[string]any{
			"worker_uid": float64(2), "paid_fen": float64(420), "invites": float64(1), "artifacts": float64(1),
		})
		parsed, err := time.Parse(time.RFC3339Nano, row["event_at"].(string))
		if err != nil || !parsed.Equal(eventAt) || row["event_at"] != row["recovered_at"] {
			t.Fatalf("recovery timestamp changed on retry: got=%v want=%s err=%v", row, eventAt, err)
		}
		if coverage := row["contribution_coverage"].(map[string]any); coverage["payments"] != "ready" ||
			coverage["invites"] != "partial" || coverage["artifacts"] != "partial" {
			t.Fatalf("bad captured coverage: %v", coverage)
		}
	}
	other, _ := readBetaOpsTestReport(t, db, start, "recovery", 0, 5, "2")
	if len(other.Rows) != 0 {
		t.Fatalf("UID filter matched worker UID: %s", other.Rows)
	}
}

func TestBetaOpsInactivityRequiresCompleteObservedBeijingDays(t *testing.T) {
	db := commercialPolicyTestDB(t)
	ctx := context.Background()
	start := time.Date(2025, 2, 1, 0, 0, 0, 0, betaOpsBeijing)
	day := func(n int) time.Time { return start.AddDate(0, 0, n-1) }
	cutoff := day(9)
	lastActivity := cutoff.Add(-time.Microsecond)
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash, account_type, created_at)
		SELECT uid, 'inactive-' || uid, 'x', CASE WHEN uid = 9 THEN 'bot' ELSE 'human' END, $1
		FROM generate_series(1, 14) uid`, day(0))
	plan := seedGLM53MigrationPlan(t, db, "beta-inactive", "Beta inactive", `{}`)
	betaOpsExec(t, db, `INSERT INTO commercial_invite_codes(code, plan_id, created_at) VALUES
		('INACTIVITY-ROOT',$1,$2), ('INACTIVITY-OLDER',$1,$2)`, plan, day(0))
	betaOpsExec(t, db, `INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, starts_at)
		SELECT uid, $1::bigint, 'invite', 'INACTIVITY-ROOT', CASE WHEN uid = 11 THEN $3::timestamptz ELSE $2 END
		FROM generate_series(2,14) uid WHERE uid <> 10
		UNION ALL SELECT 14, $1, 'invite', 'INACTIVITY-OLDER', $4`, plan, start.Add(time.Hour), day(3), day(0))
	betaOpsExec(t, db, `INSERT INTO user_referral_codes(code, inviter_uid, slot, invitee_uid, redeemed_at, created_at) VALUES
		('INACTIVITY-ISSUED',8,1,NULL,NULL,$1), ('INACTIVITY-REDEEMED',13,1,10,$1,$2)`, lastActivity, start.Add(2*time.Hour))
	betaOpsExec(t, db, `INSERT INTO commercial_orders(order_no, uid, plan_slug, plan_name, plan_duration_days,
		amount_fen, channel, client_request_id, kind, status, paid_at, fulfilled_at) VALUES
		('inactive-paid',2,'credit','Credit',0,420,'alipay_page','inactive-paid','credit_topup','fulfilled',$1,$1),
		('inactive-payment-activity',7,'credit','Credit',0,100,'alipay_page','inactive-payment-activity','credit_topup','paid',$2,NULL)`,
		start.Add(3*time.Hour), lastActivity)
	events := []store.BetaOpsEvent{
		{Kind: "artifact_publish", Key: "before-streak", UID: 2, OccurredAt: start.Add(4 * time.Hour)},
		{Kind: "chat", Key: "chat-end-of-day", UID: 3, OccurredAt: lastActivity},
		{Kind: "view", Key: "artifact-page-end-of-day", UID: 4, Surface: "artifact", OccurredAt: lastActivity},
		{Kind: "click", Key: "click-end-of-day", UID: 5, Surface: "skills", OccurredAt: lastActivity},
		{Kind: "artifact_publish", Key: "publish-end-of-day", UID: 6, OccurredAt: lastActivity},
		{Kind: "artifact_publish", Key: "publish-next-day", UID: 2, OccurredAt: cutoff},
	}
	missingEvidence := store.BetaOpsEvent{Kind: "chat", Key: "proof-day-4", UID: 1, OccurredAt: day(4).Add(time.Hour)}
	for i := 2; i <= 10; i++ {
		if i != 4 {
			events = append(events, store.BetaOpsEvent{Kind: "chat", Key: fmt.Sprintf("proof-day-%d", i), UID: 1, OccurredAt: day(i).Add(time.Hour)})
		}
	}
	if err := db.RecordBetaOpsEvents(ctx, events); err != nil {
		t.Fatal(err)
	}
	refresh := func() betaOpsReport {
		t.Helper()
		betaOpsExec(t, db, `UPDATE beta_ops_snapshots SET updated_at = '2000-01-01'`)
		if err := db.RefreshBetaOps(ctx, start, 8); err != nil {
			t.Fatal(err)
		}
		report, _ := readBetaOpsTestReport(t, db, start, "recovery", 0, 20, "")
		return report
	}
	assertNoInactive := func(reason string) {
		t.Helper()
		if report := refresh(); len(report.Rows) != 0 {
			t.Fatalf("inactivity with %s: %s", reason, report.Rows)
		}
	}
	assertNoInactive("historical events alone")
	// A post-horizon refresh cannot backdate the collector start or add slots.
	var unknown bool
	if err := db.db.QueryRow(`SELECT observed_from IS NULL AND NOT EXISTS (SELECT 1 FROM beta_ops_observation_slots)
		FROM beta_ops_snapshots`).Scan(&unknown); err != nil || !unknown {
		t.Fatalf("historical coverage was inferred: unknown=%v err=%v", unknown, err)
	}
	betaOpsExec(t, db, `UPDATE beta_ops_settings SET installed_at = $1`, start)
	betaOpsExec(t, db, `UPDATE beta_ops_snapshots SET observed_from = $1`, start)
	missingSlot := day(5).Add(10 * time.Minute)
	betaOpsExec(t, db, `INSERT INTO beta_ops_observation_slots(start_day, slot_at)
		SELECT $1::text::date, slot FROM generate_series($2::timestamptz, $3::timestamptz, INTERVAL '10 minutes') slot
		WHERE slot <> $4`, start.Format(time.DateOnly), day(2), day(11).Add(-10*time.Minute), missingSlot)
	assertNoInactive("a missing heartbeat and a day without event evidence")
	betaOpsExec(t, db, `INSERT INTO beta_ops_observation_slots(start_day, slot_at) VALUES ($1::text::date,$2)`, start.Format(time.DateOnly), missingSlot)
	assertNoInactive("a day without event evidence")
	if err := db.RecordBetaOpsEvents(ctx, []store.BetaOpsEvent{missingEvidence}); err != nil {
		t.Fatal(err)
	}
	betaOpsExec(t, db, `UPDATE beta_ops_settings SET installed_at = $1`, day(2).Add(time.Microsecond))
	assertNoInactive("a partial installation day")
	betaOpsExec(t, db, `UPDATE beta_ops_settings SET installed_at = $1`, start)
	betaOpsExec(t, db, `UPDATE beta_ops_snapshots SET observed_from = $1`, day(2).Add(time.Microsecond))
	assertNoInactive("a partial collector start day")
	betaOpsExec(t, db, `UPDATE beta_ops_snapshots SET observed_from = $1`, start)
	report := refresh()
	if len(report.Rows) != 2 || report.Coverage["churn"] != "partial" {
		t.Fatalf("expected exactly two provisionally inactive beta humans: coverage=%v rows=%s", report.Coverage, report.Rows)
	}
	for _, uid := range []float64{2, 12} {
		row := assertBetaOpsRow(t, report, map[string]any{"uid": uid, "event_kind": "inactive"}, map[string]any{"activity_coverage": "partial"})
		eventAt, err := time.Parse(time.RFC3339, row["event_at"].(string))
		if _, hasRecoveryTime := row["recovered_at"]; err != nil || !eventAt.Equal(cutoff) || hasRecoveryTime {
			t.Fatalf("wrong inactivity boundary or row shape: %v err=%v", row, err)
		}
	}
	assertBetaOpsRow(t, report, map[string]any{"uid": float64(2)}, map[string]any{"paid_fen": float64(420), "artifacts": float64(1)})
	if err := db.RecordBetaOpsEvents(ctx, []store.BetaOpsEvent{
		{Kind: "view", Key: "late-streak-activity", UID: 12, Surface: "apps", OccurredAt: lastActivity},
		{Kind: "artifact_publish", Key: "late-before-streak-artifact", UID: 2, OccurredAt: start.Add(5 * time.Hour)},
	}); err != nil {
		t.Fatal(err)
	}
	if report = refresh(); len(report.Rows) != 1 {
		t.Fatalf("late data should invalidate only the contradicted inactivity: %s", report.Rows)
	}
	assertBetaOpsRow(t, report, map[string]any{"uid": float64(2)}, map[string]any{"artifacts": float64(1)})
}

func TestBetaOpsInactivityIgnoresUnfinishedBeijingDay(t *testing.T) {
	db := commercialPolicyTestDB(t)
	ctx := context.Background()
	today := betaOpsDay(time.Now())
	start := today.AddDate(0, 0, -7)
	firstFullDay := start.AddDate(0, 0, 1)
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash, created_at) VALUES
		(1,'event-source','x',$1), (2,'silent-participant','x',$1)`, start)
	plan := seedGLM53MigrationPlan(t, db, "unfinished-day", "Unfinished day", `{}`)
	betaOpsExec(t, db, `INSERT INTO commercial_invite_codes(code, plan_id, created_at)
		VALUES ('UNFINISHED-DAY',$1,$2)`, plan, start)
	betaOpsExec(t, db, `INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, starts_at)
		VALUES (2,$1,'invite','UNFINISHED-DAY',$2)`, plan, start.Add(time.Hour))
	betaOpsExec(t, db, `UPDATE beta_ops_settings SET installed_at = $1`, start)
	betaOpsExec(t, db, `INSERT INTO beta_ops_snapshots (start_day, end_day, updated_at, observed_from, coverage)
		VALUES ($1::text::date, $1::text::date + 7, '2000-01-01', $2, '{}')`, start.Format(time.DateOnly), start)
	betaOpsExec(t, db, `INSERT INTO beta_ops_observation_slots(start_day, slot_at)
		SELECT $1::text::date, slot FROM generate_series($2::timestamptz, $3::timestamptz, INTERVAL '10 minutes') slot`,
		start.Format(time.DateOnly), firstFullDay, today.AddDate(0, 0, 1).Add(-10*time.Minute))
	var events []store.BetaOpsEvent
	for i := range 7 {
		events = append(events, store.BetaOpsEvent{Kind: "chat", Key: fmt.Sprint(i), UID: 1, OccurredAt: firstFullDay.AddDate(0, 0, i)})
	}
	if err := db.RecordBetaOpsEvents(ctx, events); err != nil {
		t.Fatal(err)
	}
	if err := db.RefreshBetaOps(ctx, start, 8); err != nil {
		t.Fatal(err)
	}
	report, _ := readBetaOpsTestReport(t, db, start, "recovery", 0, 10, "2")
	if len(report.Rows) != 0 {
		t.Fatalf("unfinished day counted toward seven days: %s", report.Rows)
	}
}

func TestBetaOpsCaptureFailuresLeaveBusinessWritesCommitted(t *testing.T) {
	db := commercialPolicyTestDB(t)
	ctx := context.Background()
	start := betaOpsDay(time.Now()).AddDate(0, 0, -1)
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash, account_type) VALUES
		(1,'issuer','x','human'), (2,'worker','x','bot')`)
	plan := seedGLM53MigrationPlan(t, db, "beta-capture-failure", "Beta capture failure", `{}`)
	betaOpsExec(t, db, `ALTER TABLE beta_ops_admin_issuers ADD CONSTRAINT force_issuer_failure CHECK (false) NOT VALID`)
	betaOpsExec(t, db, `INSERT INTO commercial_invite_codes(code, plan_id, created_by_uid) VALUES ('FAILING-ISSUER',$1,1)`, plan)
	betaOpsExec(t, db, `ALTER TABLE beta_ops_admin_issuers DROP CONSTRAINT force_issuer_failure`)
	betaOpsExec(t, db, `UPDATE commercial_invite_codes SET redeemed_count = 1 WHERE code = 'FAILING-ISSUER'`)
	var redemptionRecorded, issuerCaptured bool
	if err := db.db.QueryRow(`SELECT c.redeemed_count = 1,
		EXISTS (SELECT 1 FROM beta_ops_admin_issuers i WHERE i.code_id = c.id)
		FROM commercial_invite_codes c WHERE c.code = 'FAILING-ISSUER'`).Scan(&redemptionRecorded, &issuerCaptured); err != nil {
		t.Fatal(err)
	}
	if !redemptionRecorded || issuerCaptured {
		t.Fatalf("ordinary redemption recorded=%v, issuer trigger ran=%v", redemptionRecorded, issuerCaptured)
	}

	betaOpsExec(t, db, `INSERT INTO cloud_worker_lifecycles(id, worker_uid, owner_uid, tenant_name, package_expires_at, state)
		VALUES (88,2,1,'failed-capture-tenant',$1,'delete_running')`, start)
	betaOpsExec(t, db, `ALTER TABLE beta_ops_recoveries ADD CONSTRAINT force_recovery_failure CHECK (false) NOT VALID`)
	if err := db.MarkCloudWorkerLifecycleDeleted(88, ""); err != nil {
		t.Fatal(err)
	}
	var actuallyDeleted, recoveryCaptured bool
	if err := db.db.QueryRow(`SELECT state = 'deleted' AND deleted_at IS NOT NULL,
		EXISTS (SELECT 1 FROM beta_ops_recoveries r WHERE r.lifecycle_id = l.id)
		FROM cloud_worker_lifecycles l WHERE l.id = 88`).Scan(&actuallyDeleted, &recoveryCaptured); err != nil {
		t.Fatal(err)
	}
	if !actuallyDeleted || recoveryCaptured {
		t.Fatalf("worker deletion recorded=%v, failed analytics capture persisted=%v", actuallyDeleted, recoveryCaptured)
	}
	betaOpsExec(t, db, `ALTER TABLE beta_ops_recoveries DROP CONSTRAINT force_recovery_failure`)
	if err := db.RefreshBetaOps(ctx, start, 31); err != nil {
		t.Fatal(err)
	}
	report, _ := readBetaOpsTestReport(t, db, start, "recovery", 0, 5, "1")
	row := assertBetaOpsRow(t, report, map[string]any{"event_kind": "recovery", "uid": float64(1)}, map[string]any{"worker_uid": float64(2)})
	if coverage := row["contribution_coverage"].(map[string]any); coverage["payments"] != "partial" {
		t.Fatalf("backfilled recovery implies live coverage: %v", coverage)
	}
}
