package postgres

import (
	"context"
	"testing"
	"time"
)

func TestBetaOpsTrialMachineAllocationsFreezeByGrantDay(t *testing.T) {
	db := commercialPolicyTestDB(t)
	start := betaOpsDay(time.Now()).AddDate(0, 0, -4)
	next := start.AddDate(0, 0, 1)
	betaOpsExec(t, db, `INSERT INTO beta_ops_trial_seat_rates VALUES ($1, 1435), ($2, 1800)
		ON CONFLICT (effective_day) DO UPDATE SET monthly_seat_fen = EXCLUDED.monthly_seat_fen`, start.Format(time.DateOnly), next.Format(time.DateOnly))
	betaOpsExec(t, db, `INSERT INTO users(id, username, pass_hash, created_at) VALUES
		(21,'trial-admin','x',$1),(22,'trial-share','x',$1),(23,'trial-private','x',$1),
		(24,'trial-short','x',$1),(25,'trial-token','x',$1)`, start)
	plan := seedGLM53MigrationPlan(t, db, "beta-trial-machine", "Beta trial machine", `{}`)
	betaOpsExec(t, db, `INSERT INTO commercial_entitlements(id, uid, plan_id, source, source_ref, starts_at) VALUES
		(61,21,$1,'invite','ADMIN-TRIAL',$2), (62,22,$1,'invite','user-referral:22',$3),
		(63,23,$1,'invite','PRIVATE',$3), (64,24,$1,'invite','SHORT',$3), (65,25,$1,'invite','TOKENS',$3)`, plan, next.Add(-time.Second), next)
	betaOpsExec(t, db, `INSERT INTO cloud_worker_credits(uid, entitlement_id, source_ref, expires_at, deployment_profile, runtime_plan)
		SELECT e.uid, e.id, 'allocated-' || e.id || '-' || n, e.starts_at + CASE WHEN e.id = 64 THEN INTERVAL '24 hours' ELSE INTERVAL '72 hours' END,
		CASE WHEN e.id = 63 THEN 'private_nat' ELSE 'packed_shared' END, 'light'
		FROM commercial_entitlements e CROSS JOIN generate_series(1,2) n
		WHERE e.id BETWEEN 61 AND 64 AND (e.id = 61 OR n = 1)`)

	refresh := func() {
		t.Helper()
		if err := db.RefreshBetaOps(context.Background(), start, 31); err != nil {
			t.Fatal(err)
		}
	}
	assertAllocations := func() {
		t.Helper()
		report, _ := readBetaOpsTestReport(t, db, start, "overview", 0, 100, "")
		assertBetaOpsRow(t, report, map[string]any{"kind": "channel", "channel": "admin"}, map[string]any{"trial_grants": float64(2), "trial_machine_milli_cny": float64(2870)})
		assertBetaOpsRow(t, report, map[string]any{"kind": "channel", "channel": "referral"}, map[string]any{"trial_grants": float64(1), "trial_machine_milli_cny": float64(1800)})
		assertBetaOpsRow(t, report, map[string]any{"kind": "day", "channel": "all", "day": start.Format(time.DateOnly)}, map[string]any{"trial_grants": float64(2), "trial_machine_milli_cny": float64(2870)})
		assertBetaOpsRow(t, report, map[string]any{"kind": "day", "channel": "all", "day": next.Format(time.DateOnly)}, map[string]any{"trial_grants": float64(1), "trial_machine_milli_cny": float64(1800)})
		if report.Coverage["trial_machine_allocation"] != "partial" || report.Coverage["machine_cost"] != "unavailable" {
			t.Fatalf("trial allocation reported as runtime cost: %v", report.Coverage)
		}
		users, _ := readBetaOpsTestReport(t, db, start, "users", 0, 100, "")
		assertBetaOpsRow(t, users, map[string]any{"uid": float64(21)}, map[string]any{"trial_machine_milli_cny": float64(2870)})
		assertBetaOpsRow(t, users, map[string]any{"uid": float64(23)}, map[string]any{"trial_grants": float64(0)})
	}
	refresh()
	assertAllocations()

	betaOpsExec(t, db, `UPDATE beta_ops_trial_seat_rates SET monthly_seat_fen = 4000 WHERE effective_day = $1`, start.Format(time.DateOnly))
	betaOpsExec(t, db, `DELETE FROM cloud_worker_credits WHERE entitlement_id = 62`)
	betaOpsExec(t, db, `UPDATE beta_ops_snapshots SET updated_at = updated_at - INTERVAL '1 day'`)
	refresh()
	assertAllocations()
}
