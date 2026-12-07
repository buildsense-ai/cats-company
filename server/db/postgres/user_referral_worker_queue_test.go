package postgres

import (
	"testing"

	"github.com/openchat/openchat/server/store/types"
)

func TestPostgresUserReferralWorkerQueueSkipsExpiredCredits(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
	expired := createUserReferralWorkerOwner(t, db, "worker-queue-expired")
	active := createUserReferralWorkerOwner(t, db, "worker-queue-active")
	orphan := createUserReferralWorkerOwner(t, db, "worker-queue-orphan")
	stale := createUserReferralWorkerOwner(t, db, "worker-queue-stale")

	reserve := func(uid int64, reservation string) {
		t.Helper()
		if _, reserved, err := db.ReserveCloudWorkerConfiguredCredit(uid, reservation, types.CloudWorkerPackedShared, types.CloudWorkerMonthly); err != nil || !reserved {
			t.Fatalf("reserve credit %q: reserved=%v err=%v", reservation, reserved, err)
		}
	}
	queue := func(uid int64, reservation string) {
		t.Helper()
		reserve(uid, reservation)
		if queued, err := db.QueueCloudWorkerCredit(uid, reservation); err != nil || !queued {
			t.Fatalf("queue credit %q: queued=%v err=%v", reservation, queued, err)
		}
	}
	queue(expired, "v0-expiring-queue")
	queue(active, "v0-live-queue")
	reserve(stale, "v0-expiring-reservation")
	if _, err := db.db.Exec(`UPDATE cloud_worker_credits SET expires_at = CURRENT_TIMESTAMP - INTERVAL '1 minute' WHERE uid IN ($1,$2)`, expired, stale); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`UPDATE cloud_worker_credits SET queued_at = CURRENT_TIMESTAMP - INTERVAL '1 hour' WHERE uid = $1`, expired); err != nil {
		t.Fatal(err)
	}

	if queued, err := db.ListQueuedCloudWorkerCredits(0, 1); err != nil || len(queued) != 1 || queued[0].UID != active {
		t.Fatalf("old expired entry consumed the retry batch: queue=%+v err=%v", queued, err)
	}
	if position, err := db.CloudWorkerQueuePosition(expired); err != nil || position != -1 {
		t.Fatalf("expired position: position=%d err=%v", position, err)
	}
	if position, err := db.CloudWorkerQueuePosition(active); err != nil || position != 0 {
		t.Fatalf("expired row counted ahead of a live buyer: position=%d err=%v", position, err)
	}
	if claimed, err := db.ClaimQueuedCloudWorkerCredit(expired); err != nil || claimed {
		t.Fatalf("claim expired queue: claimed=%v err=%v", claimed, err)
	}
	if claimed, err := db.ClaimQueuedCloudWorkerRuntimeCredit(expired, types.CloudWorkerRuntimeLight); err != nil || claimed {
		t.Fatalf("claim expired runtime queue: claimed=%v err=%v", claimed, err)
	}
	if queued, err := db.QueueCloudWorkerCredit(stale, "v0-expiring-reservation"); err != nil || queued {
		t.Fatalf("requeue expired reservation: queued=%v err=%v", queued, err)
	}
	if claimed, err := db.ClaimQueuedCloudWorkerRuntimeCredit(active, types.CloudWorkerRuntimeLight); err != nil || !claimed {
		t.Fatalf("claim live runtime queue: claimed=%v err=%v", claimed, err)
	}
	reserve(active, "v0-live-retry")
	if owners, err := db.ListOrphanedCloudWorkerCredits(0, 10); err != nil || len(owners) != 1 || owners[0] != orphan {
		t.Fatalf("V0 orphan scan: owners=%v err=%v", owners, err)
	}
}
