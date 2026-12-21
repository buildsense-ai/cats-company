package postgres

import (
	"github.com/openchat/openchat/server/store/types"
	"os"
	"strings"
	"testing"
	"time"
)

func TestCloudWorkerPackedKeep(t *testing.T) {
	raw, err := os.ReadFile("../migrations/postgres/000108_packed_keep.up.sql")
	if err != nil || strings.TrimSpace(strings.ReplaceAll(string(raw), "\r\n", "\n")) != strings.TrimSpace(migratePackedKeep) {
		t.Fatal("packed retention migration drift", err)
	}
	db := commercialPolicyTestDB(t)
	owner := createGLM53MigrationUser(t, db, "keep-owner")
	expiry := pgMicro(time.Now().Add(-10 * 24 * time.Hour))
	due := expiry.Add(7 * 24 * time.Hour)
	for _, name := range []string{"keep-old", "keep-ecs", "keep-forced", "keep-running", "keep-deleted"} {
		state := "delete_pending"
		if name == "keep-running" {
			state = "delete_running"
		}
		if name == "keep-deleted" {
			state = "deleted"
		}
		worker, id := seedSharedLifecycleWorker(t, db, owner, name, "legacy", &expiry, &due, state, "")
		switch name {
		case "keep-ecs":
			if err := db.SetCloudWorkerDeployment(worker, types.CloudWorkerDeployment{Profile: types.CloudWorkerPublicIP}); err != nil {
				t.Fatal(err)
			}
		case "keep-forced":
			if err := db.ForceCloudWorkerLifecyclePending(id, due); err != nil {
				t.Fatal(err)
			}
		case "keep-old":
			l, err := db.GetCloudWorkerBillingLifecycle(name)
			if err != nil {
				t.Fatal(err)
			}
			if ok, err := db.ClaimExpirySnapshot(*l, false); ok || err != nil {
				t.Fatal("claimed stale packed snapshot", err)
			}
		}
	}
	for _, want := range []int64{1, 0} {
		r, err := db.db.Exec(migratePackedKeep)
		if err != nil {
			t.Fatal(err)
		}
		if n, _ := r.RowsAffected(); n != want {
			t.Fatalf("backfill changed %d rows, want %d", n, want)
		}
	}
	l, err := db.GetCloudWorkerBillingLifecycle("keep-old")
	if err != nil || !l.RetainData || !l.DeleteAfter.IsZero() || l.State != "delete_pending" || l.SyncPending || !l.PackageExpiresAt.Equal(expiry) {
		t.Fatalf("unexpected retained lifecycle: %+v %v", l, err)
	}
	if _, err = db.db.Exec(`DELETE FROM cloud_worker_lifecycles WHERE id=$1`, l.ID); err != nil {
		t.Fatal(err)
	}
	if err = db.RegisterCloudWorkerLifecycle(l.WorkerUID, owner, l.TenantName, expiry, "month", 7); err != nil {
		t.Fatal(err)
	}
	fresh, err := db.GetCloudWorkerBillingLifecycle(l.TenantName)
	if err != nil || !fresh.RetainData || !fresh.DeleteAfter.IsZero() {
		t.Fatalf("static shared registration: %+v %v", fresh, err)
	}
}
