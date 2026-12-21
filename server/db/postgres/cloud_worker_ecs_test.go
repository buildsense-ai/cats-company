package postgres

import (
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestECSGuardMigration(t *testing.T) {
	b, err := os.ReadFile("../migrations/postgres/000107_cloud_worker_ecs.up.sql")
	if err != nil || strings.TrimSpace(strings.ReplaceAll(string(b), "\r\n", "\n")) != strings.TrimSpace(migrateCloudWorkerECS) {
		t.Fatalf("migration mismatch: %v", err)
	}
}

func TestECSGuard(t *testing.T) {
	db := commercialPolicyTestDB(t)
	owner := createGLM53MigrationUser(t, db, "ecs-owner")
	now := pgMicro(time.Now())
	future := now.Add(48 * time.Hour)
	seed := func(t *testing.T, name string, expired bool) (types.CloudWorkerLifecycle, types.ECSProbe) {
		t.Helper()
		expiry, state := future, "active"
		if expired {
			expiry, state = now.Add(-8*24*time.Hour), "delete_pending"
		}
		deadline := expiry.Add(7 * 24 * time.Hour)
		worker, id := seedSharedLifecycleWorker(t, db, owner, name, types.CloudWorkerExpiryFollowPlan, &expiry, &deadline, state, "")
		if err := db.SetCloudWorkerDeployment(worker, types.CloudWorkerDeployment{Profile: types.CloudWorkerPrivateNAT}); err != nil {
			t.Fatal(err)
		}
		l := types.CloudWorkerLifecycle{ID: id, WorkerUID: worker, OwnerUID: owner, TenantName: name, PackageExpiresAt: expiry, DeleteAfter: deadline, State: state}
		return l, types.ECSProbe{Instance: "i-" + name, Expires: expiry, Auto: new(bool)}
	}
	state := func(t *testing.T, id int64) types.ECSRenewal {
		t.Helper()
		s, err := db.ECSState(id)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	claimDelete := func(t *testing.T, l types.CloudWorkerLifecycle, want bool) {
		t.Helper()
		if ok, err := db.ClaimExpirySnapshot(l, false); err != nil || ok != want {
			t.Fatalf("claim expiry snapshot = %v, %v; want %v", ok, err, want)
		}
	}
	t.Run("future expiry unarchives", func(t *testing.T) {
		l, p := seed(t, "ecs-restore", true)
		if err := db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		if err := db.ClaimECS(l, "manual", p); err != nil {
			t.Fatal(err)
		}
		claimDelete(t, l, false)
		p.Expires = future
		if err := db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		s := state(t, l.ID)
		if s.Expires == nil || !s.Expires.Equal(future) || s.Pending != nil || s.Warning != "" || s.Checked == nil || s.Instance != p.Instance || s.Auto == nil || *s.Auto {
			t.Fatalf("reconciled state: %+v", s)
		}
		var restored bool
		err := db.db.QueryRow(`SELECT state='active' AND archived_at IS NULL AND delete_started_at IS NULL AND package_expires_at=$2 AND delete_after=$3 FROM cloud_worker_lifecycles WHERE id=$1`, l.ID, future, future.Add(7*24*time.Hour)).Scan(&restored)
		if err != nil || !restored {
			t.Fatalf("not restored: %v", err)
		}
		claimDelete(t, l, false)
		p.Expires = future.Add(time.Hour)
		if db.SaveECS(l, p) == nil || db.SetECSPolicy(l, "off") == nil {
			t.Fatal("accepted stale lifecycle")
		}
	})
	t.Run("snapshot must match and claim once", func(t *testing.T) {
		l, _ := seed(t, "ecs-expiry", true)
		stale := l
		stale.PackageExpiresAt = l.PackageExpiresAt.Add(-time.Hour)
		claimDelete(t, stale, false)
		stale = l
		stale.DeleteAfter = l.DeleteAfter.Add(-time.Hour)
		claimDelete(t, stale, false)
		claimDelete(t, l, true)
		claimDelete(t, l, false)
	})
	t.Run("monthly policy and duplicate charge", func(t *testing.T) {
		l, p := seed(t, "ecs-policy", false)
		if err := db.RecordECSProbeFailure(l); err != nil || state(t, l.ID).Warning == "" || state(t, l.ID).Checked != nil {
			t.Fatal("missing probe failure warning", err)
		}
		if state(t, l.ID).Policy != "package" || db.SetECSPolicy(l, "monthly") == nil {
			t.Fatal("monthly enabled without probe")
		}
		*p.Auto = true
		if err := db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		if db.SetECSPolicy(l, "monthly") == nil || db.ClaimECS(l, "manual", p) == nil {
			t.Fatal("ignored provider auto-renew")
		}
		*p.Auto = false
		if err := db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		if state(t, l.ID).Warning != "" {
			t.Fatal("successful check left stale warning")
		}
		if err := db.SetECSPolicy(l, "off"); err != nil {
			t.Fatal(err)
		}
		if state(t, l.ID).Policy != "off" || db.ClaimECS(l, "monthly", p) == nil {
			t.Fatal("ignored off policy")
		}
		if err := db.SetECSPolicy(l, "monthly"); err != nil {
			t.Fatal(err)
		}
		if err := db.ClaimECS(l, "monthly", p); err != nil {
			t.Fatal(err)
		}
		if err := db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		s := state(t, l.ID)
		if s.Policy != "monthly" || s.Pending == nil || !s.Pending.Equal(p.Expires) || s.Warning == "" {
			t.Fatalf("lost charge fence: %+v", s)
		}
		if db.ClaimECS(l, "monthly", p) == nil || db.ClaimECS(l, "manual", p) == nil {
			t.Fatal("duplicate charge accepted")
		}
		var n int
		if err := db.db.QueryRow(`SELECT count(*) FROM cloud_worker_ecs_events WHERE lifecycle_id=$1 AND action LIKE 'charge:%'`, l.ID).Scan(&n); err != nil || n != 1 {
			t.Fatalf("charge events = %d, %v", n, err)
		}
	})
	t.Run("same package target cannot buy twice across provider periods", func(t *testing.T) {
		l, p := seed(t, "ecs-replay", false)
		target := future.AddDate(0, 1, 0).Add(3 * time.Hour)
		tx, err := db.db.Begin()
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		if err = extendCloudWorkerLifecyclesWithPaidPeriod(tx, owner, &target, 7, types.CloudWorkerPrivateNAT); err != nil {
			t.Fatal(err)
		}
		if err = tx.Commit(); err != nil {
			t.Fatal(err)
		}
		if err = db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		plan := seedECSPlan(t, db, owner, target)
		if _, err = db.db.Exec(`UPDATE commercial_plans SET cloud_worker_deployment_profile='packed_shared' WHERE id=$1`, plan); err != nil {
			t.Fatal(err)
		}
		if db.ClaimECS(l, "package", p) == nil {
			t.Fatal("shared package claimed an old ECS target")
		}
		if _, err = db.db.Exec(`UPDATE commercial_plans SET cloud_worker_deployment_profile='private_nat' WHERE id=$1`, plan); err != nil {
			t.Fatal(err)
		}
		if err = db.ClaimECS(l, "package", p); err != nil {
			t.Fatal(err)
		}
		p.Expires = future.AddDate(0, 1, 0)
		if err = db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		l.PackageExpiresAt = p.Expires
		if db.ClaimECS(l, "package", p) == nil {
			t.Fatal("replayed package bought another month")
		}
	})
	t.Run("external binding after probe", func(t *testing.T) {
		l, p := seed(t, "ecs-external", false)
		if err := db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		if err := db.UpsertExternalCloudWorkerBinding(types.CloudWorkerBindingRecord{WorkerUID: &l.WorkerUID, OwnerUID: &owner, TenantName: l.TenantName, InstanceID: p.Instance, Provider: "aliyun", Status: "active"}); err != nil {
			t.Fatal(err)
		}
		if db.ClaimECS(l, "manual", p) == nil || db.SetECSPolicy(l, "off") == nil || db.SaveECS(l, p) == nil {
			t.Fatal("external binding allowed ECS mutation")
		}
	})
}
