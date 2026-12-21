package postgres

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestCloudWorkerReminderMigration(t *testing.T) {
	b, err := os.ReadFile("../migrations/postgres/000106_cloud_worker_reminders.up.sql")
	if err != nil || strings.TrimSpace(strings.ReplaceAll(string(b), "\r\n", "\n")) != strings.TrimSpace(migrateCloudWorkerReminders) {
		t.Fatalf("migration mismatch: %v", err)
	}
}

func TestCloudWorkerReminderClaims(t *testing.T) {
	db := commercialPolicyTestDB(t)
	ctx := context.Background()
	exec := func(query string) {
		t.Helper()
		if _, err := db.db.Exec(query); err != nil {
			t.Fatal(err)
		}
	}
	exec(migrateCloudWorkerReminders)
	owner := createGLM53MigrationUser(t, db, "remind-owner")
	expiry := time.Now().Add(8 * 24 * time.Hour)
	worker, _ := seedSharedLifecycleWorker(t, db, owner, "remind-bot", types.CloudWorkerExpiryFollowPlan, &expiry, nil, "active", "")
	claim := func(stage string) *types.CloudWorkerReminder {
		t.Helper()
		r, err := db.ClaimCloudWorkerReminder(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if stage == "" && r == nil {
			return nil
		}
		if r == nil || r.OwnerUID != owner || r.WorkerUID != worker || r.Stage != stage {
			t.Fatalf("got %+v want %q", r, stage)
		}
		return r
	}
	finish := func(r *types.CloudWorkerReminder, status string) {
		t.Helper()
		if err := db.FinishCloudWorkerReminder(ctx, *r, status); err != nil {
			t.Fatal(err)
		}
	}
	claim("")
	exec(`UPDATE cloud_worker_lifecycles SET package_expires_at=now()+interval '168 hours'`)
	start := make(chan struct{})
	claims := make(chan *types.CloudWorkerReminder, 2)
	for i := 0; i < 2; i++ {
		go func() {
			<-start
			r, err := db.ClaimCloudWorkerReminder(ctx)
			if err != nil {
				t.Error(err)
			}
			claims <- r
		}()
	}
	close(start)
	first, other := <-claims, <-claims
	if first == nil {
		first, other = other, first
	}
	if first == nil || first.Stage != "expires_7d" || other != nil {
		t.Fatalf("expected a single claim, got %+v and %+v", first, other)
	}
	claim("")
	exec(`UPDATE cloud_worker_reminders SET retry_at=now()`)
	recovered := claim("expires_7d")
	finish(first, "accepted")
	if current, err := db.CloudWorkerReminderCurrent(ctx, *recovered); err != nil || !current {
		t.Fatalf("lost lease %v", err)
	}
	finish(recovered, "failed")
	claim("")
	exec(`UPDATE cloud_worker_reminders SET retry_at=now()`)
	finish(claim("expires_7d"), "accepted")
	exec(`UPDATE cloud_worker_reminders SET retry_at=now()`)
	claim("")
	exec(`UPDATE cloud_worker_lifecycles SET package_expires_at=now()+interval '160 hours'`)
	finish(claim("expires_7d"), "accepted")
	exec(`UPDATE cloud_worker_lifecycles SET package_expires_at=now()+interval '72 hours'`)
	finish(claim("expires_3d"), "accepted")
	exec(`UPDATE cloud_worker_lifecycles SET package_expires_at=now()+interval '24 hours'`)
	finish(claim("expires_1d"), "accepted")
	exec(`UPDATE cloud_worker_lifecycles SET package_expires_at=now()-interval '1 hour'`)
	claim("")
	exec(`UPDATE cloud_worker_lifecycles SET state='delete_pending'`)
	finish(claim("paused"), "accepted")
	exec(`UPDATE cloud_worker_lifecycles SET delete_after=now()+interval '25 hours'`)
	claim("")
	exec(`UPDATE cloud_worker_lifecycles SET delete_after=now()+interval '24 hours', retain_data=true`)
	claim("")
	exec(`UPDATE cloud_worker_lifecycles SET retain_data=false`)
	claim("") // even a stale non-retained shared row has no automatic purge
	exec(`UPDATE bot_config SET cloud_deployment='{"profile":"public_ip"}' WHERE user_id IN (SELECT worker_uid FROM cloud_worker_lifecycles)`)
	exec(`UPDATE cloud_worker_lifecycles SET provider_checked_at=now(),provider_expires_at=package_expires_at`)
	deletion := claim("delete_24h")
	exec(`UPDATE cloud_worker_lifecycles SET retain_data=true`)
	if current, err := db.CloudWorkerReminderCurrent(ctx, *deletion); err != nil || current {
		t.Fatalf("stale delete notice %v", err)
	}
	exec(`UPDATE cloud_worker_lifecycles SET retain_data=false, delete_started_at=now(),delete_after=now()+interval '1 hour'`)
	claim("")
}
