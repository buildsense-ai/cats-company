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
	up, err := os.ReadFile("../migrations/postgres/000090_beta_ops.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(up)) != strings.TrimSpace(createBetaOpsSchema) {
		t.Fatal("startup schema differs from migration 000090")
	}
	beforeMidnight := time.Date(2025, 2, 1, 15, 59, 59, 0, time.UTC)
	if betaOpsDay(beforeMidnight).Format(time.DateOnly) != "2025-02-01" ||
		betaOpsDay(beforeMidnight.Add(time.Second)).Format(time.DateOnly) != "2025-02-02" {
		t.Fatal("beta ops day does not roll over at Beijing midnight")
	}
}

func TestBetaOpsMigrationKeepsLegacyReferralCreationUnknown(t *testing.T) {
	db := commercialPolicyTestDB(t)
	execRetireV4MigrationFile(t, db, "000090_beta_ops.down.sql")
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash) VALUES (1,'issuer','x')`)
	betaOpsExec(t, db, `INSERT INTO user_referral_codes(code, inviter_uid, slot) VALUES ('LEGACY-CODE',1,1)`)
	execRetireV4MigrationFile(t, db, "000090_beta_ops.up.sql")
	execRetireV4MigrationFile(t, db, "000090_beta_ops.up.sql")
	betaOpsExec(t, db, `INSERT INTO user_referral_codes(code, inviter_uid, slot) VALUES ('NEW-CODE',1,2)`)
	var oldUnknown, newKnown bool
	if err := db.db.QueryRow(`SELECT bool_and(created_at IS NULL) FILTER (WHERE slot = 1),
		bool_and(created_at IS NOT NULL) FILTER (WHERE slot = 2) FROM user_referral_codes`).Scan(&oldUnknown, &newKnown); err != nil {
		t.Fatal(err)
	}
	if !oldUnknown || !newKnown {
		t.Fatalf("legacy creation unknown=%v, new creation recorded=%v", oldUnknown, newKnown)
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
		map[string]any{"registered": float64(1), "activated": float64(1), "effective": float64(1), "first_paid": float64(0)})
	assertBetaOpsRow(t, overview, map[string]any{"kind": "channel", "channel": "referral"},
		map[string]any{"registered": float64(2), "activated": float64(3), "effective": float64(1), "first_paid": float64(1)})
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
	adminCode := assertBetaOpsRow(t, invites, map[string]any{"channel": "admin"}, map[string]any{"redemptions": float64(1), "issuer_uid": nil})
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
		map[string]any{"paid_fen": float64(320), "payers": float64(2), "first_payers": float64(1), "repeat_payers": float64(1), "plan_id": nil})
	assertBetaOpsRow(t, orders, map[string]any{"day": day(3), "kind": "plan", "plan_id": nil},
		map[string]any{"paid_fen": float64(200), "first_payers": float64(1)})
	assertBetaOpsRow(t, orders, map[string]any{"day": day(5), "kind": "day"},
		map[string]any{"paid_fen": float64(230), "refund_fen": float64(120), "repeat_payers": float64(1)})
	users, _ := readBetaOpsTestReport(t, db, start, "users", 0, 10, "2")
	assertBetaOpsRow(t, users, map[string]any{"uid": float64(2)},
		map[string]any{"channel": "admin", "code_label": adminCode["code_label"], "paid_fen": float64(420), "invites": float64(1), "artifacts": float64(2)})
	recovery, recoveryRaw := readBetaOpsTestReport(t, db, start, "recovery", 0, 5, "2")
	assertBetaOpsRow(t, recovery, map[string]any{"uid": float64(2)},
		map[string]any{"worker_uid": float64(5), "paid_fen": float64(190), "invites": float64(0), "artifacts": float64(1)})
	if strings.Contains(recoveryRaw, "private-worker-tenant") {
		t.Fatal("recovery report exposes tenant name")
	}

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
	raw, err := db.ReadBetaOps(context.Background(), start, section, offset, limit, filter)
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
