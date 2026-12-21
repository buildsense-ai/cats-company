package postgres

import (
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestECSOpen(t *testing.T) {
	db := commercialPolicyTestDB(t)
	owner := createGLM53MigrationUser(t, db, "ecs-open-owner")
	const name = "ecs-open"
	worker, id := seedSharedLifecycleWorker(t, db, owner, name, types.CloudWorkerExpiryPermanent, nil, nil, "active", "")
	listed := func(want bool) types.CloudWorkerLifecycle {
		t.Helper()
		rows, err := db.ListECSChecks()
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range rows {
			if row.ID == id {
				if !want || !row.PackageExpiresAt.IsZero() || !row.DeleteAfter.IsZero() {
					t.Fatalf("unexpected check: %+v", row)
				}
				return row
			}
		}
		if want {
			t.Fatal("open worker missing")
		}
		return types.CloudWorkerLifecycle{}
	}
	listed(false) // still packed_shared
	if err := db.SetCloudWorkerDeployment(worker, types.CloudWorkerDeployment{Profile: types.CloudWorkerPublicIP}); err != nil {
		t.Fatal(err)
	}
	l := listed(true)
	if err := db.CheckOpenECS(l); err != nil {
		t.Fatal(err)
	}
	now := pgMicro(time.Now())
	p := types.ECSProbe{Instance: "i-open", Expires: now.Add(-time.Hour), Auto: new(bool)}
	state := func() types.ECSRenewal {
		t.Helper()
		s, err := db.ECSState(id)
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	save := func() types.ECSRenewal {
		t.Helper()
		if err := db.SaveECS(l, p); err != nil {
			t.Fatal(err)
		}
		s := state()
		if s.Expires == nil || !s.Expires.Equal(p.Expires) || s.Checked == nil || s.Instance != p.Instance || s.Auto == nil || *s.Auto != *p.Auto {
			t.Fatalf("provider facts: %+v", s)
		}
		return s
	}
	if s := save(); !strings.Contains(s.Warning, "已到期") {
		t.Fatal(s)
	}
	p.Expires = now.Add(48 * time.Hour)
	if s := save(); !strings.Contains(s.Warning, "即将到期") {
		t.Fatal(s)
	}
	for _, source := range []string{"manual", "monthly", "package"} {
		if db.ClaimECS(l, source, p) == nil {
			t.Fatal("accepted charge", source)
		}
	}
	if db.SetECSPolicy(l, "monthly") == nil {
		t.Fatal("allowed monthly")
	}
	if claimed, err := db.ClaimExpirySnapshot(l, false); err != nil || claimed {
		t.Fatalf("cleanup: %v %v", claimed, err)
	}
	p.Expires = now.Add(30 * 24 * time.Hour)
	*p.Auto = true
	if s := save(); !strings.Contains(s.Warning, "自动续费") {
		t.Fatal(s)
	}
	*p.Auto = false
	if s := save(); s.Warning != "" {
		t.Fatal(s)
	}
	if _, err := db.db.Exec(`UPDATE cloud_worker_lifecycles SET ecs_pending=$2,ecs_target=$2 WHERE id=$1`, id, now); err != nil {
		t.Fatal(err)
	}
	p.Expires = p.Expires.Add(time.Hour)
	confirmed := save()
	if !strings.Contains(confirmed.Warning, "待核验") || !strings.Contains(confirmed.Warning, "套餐") {
		t.Fatal(confirmed)
	}
	if err := db.RecordECSProbeFailure(l); err != nil {
		t.Fatal(err)
	}
	s := state()
	if s.Pending == nil || !s.Pending.Equal(now) || s.Target == nil || !s.Target.Equal(now) || s.Checked == nil || !s.Checked.Equal(*confirmed.Checked) || !strings.Contains(s.Warning, "待核验") || !strings.Contains(s.Warning, "失败") {
		t.Fatalf("lost unresolved order: %+v", s)
	}
	changed := p
	changed.Instance = "i-other"
	if db.SaveECS(l, changed) == nil {
		t.Fatal("accepted replacement instance")
	}
	changed = p
	changed.Expires = now
	if db.SaveECS(l, changed) == nil {
		t.Fatal("accepted expiry regression")
	}
	deny := func(stale types.CloudWorkerLifecycle) {
		t.Helper()
		if db.CheckOpenECS(stale) == nil || db.SaveECS(stale, p) == nil || db.RecordECSProbeFailure(stale) == nil {
			t.Fatal("accepted stale or external worker")
		}
	}
	stale := l
	stale.OwnerUID++
	deny(stale)
	if err := db.UpsertExternalCloudWorkerBinding(types.CloudWorkerBindingRecord{WorkerUID: &worker, OwnerUID: &owner, TenantName: name, InstanceID: p.Instance, Provider: "aliyun", Status: "active"}); err != nil {
		t.Fatal(err)
	}
	listed(false)
	deny(l)
	var intact bool
	err := db.db.QueryRow(`SELECT package_expires_at IS NULL AND delete_after IS NULL AND state='active' AND ecs_policy='package' AND expiry_mode=$2 AND
	 (SELECT count(*)=5 AND bool_and(action='checked' AND previous_expiry IS NULL) FROM cloud_worker_ecs_events WHERE lifecycle_id=$1)
	 FROM cloud_worker_lifecycles WHERE id=$1`, id, types.CloudWorkerExpiryPermanent).Scan(&intact)
	if err != nil || !intact {
		t.Fatalf("platform term or events changed: %v", err)
	}
	if _, err := db.db.Exec(`DELETE FROM cloud_worker_bindings WHERE worker_uid=$1`, worker); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`UPDATE cloud_worker_lifecycles SET package_expires_at=$2, expiry_mode=$3 WHERE id=$1`, id, now, types.CloudWorkerExpiryFollowPlan); err != nil {
		t.Fatal(err)
	}
	deny(l)
}
