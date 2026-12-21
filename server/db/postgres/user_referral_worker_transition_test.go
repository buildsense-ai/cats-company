package postgres

import (
	"database/sql"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func createUserReferralWorkerOwner(t *testing.T, db *Adapter, name string) int64 {
	t.Helper()
	inviter := createCreditMonthlyTestUser(t, db, "inviter-"+name)
	if err := db.CreateUserReferralCode(inviter); err != nil {
		t.Fatal(err)
	}
	status, err := db.GetUserReferrals(inviter)
	if err != nil || len(status.Codes) != 1 {
		t.Fatalf("load referral code: status=%+v err=%v", status, err)
	}
	uid, err := db.CreateUserWithReferral(&types.User{
		Username: name, Email: name + "@example.test", AccountType: types.AccountHuman, PassHash: []byte("test-only"),
	}, status.Codes[0].Code)
	if err != nil {
		t.Fatal(err)
	}
	return uid
}

func createUserReferralWorkerPaidPlan(t *testing.T, db *Adapter) int64 {
	t.Helper()
	id, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: "referral-worker-v1", Name: "V1 worker", PriceFen: 3900, SaleState: "public",
		DurationDays: 30, PlanTier: 1, ModelCreditUnits: 4000 * store.ModelCreditUnitsPerCredit,
		CloudWorkerIncluded: true, CloudWorkerDeploymentProfile: types.CloudWorkerPackedShared,
		CloudWorkerRuntimePlan: types.CloudWorkerRuntimePro, CloudWorkerRetentionDays: 7,
	})
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func createUserReferralWorkerBot(t *testing.T, db *Adapter, uid int64, name string) int64 {
	t.Helper()
	worker, err := db.CreateUser(&types.User{Username: name, AccountType: types.AccountBot, PassHash: []byte("test-only")})
	if err != nil {
		t.Fatal(err)
	}
	if err := db.SaveBotConfigWithOwner(worker, uid, "", ""); err != nil {
		t.Fatal(err)
	}
	if err := db.SetTenantName(worker, name); err != nil {
		t.Fatal(err)
	}
	if err := db.SetCloudWorkerDeployment(worker, types.CloudWorkerDeployment{Profile: types.CloudWorkerPackedShared}); err != nil {
		t.Fatal(err)
	}
	return worker
}

func TestPostgresUserReferralWorkerPaidTransition(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
	planID := createUserReferralWorkerPaidPlan(t, db)
	for _, state := range []string{"available", "queued", "reserved", "consumed"} {
		t.Run(state, func(t *testing.T) {
			uid := createUserReferralWorkerOwner(t, db, "worker-"+state)
			ref := fmt.Sprintf("user-referral:%d", uid)
			var creditID int64
			var trialEnd time.Time
			if err := db.db.QueryRow(`SELECT c.id, c.expires_at
				FROM cloud_worker_credits c JOIN commercial_entitlements e ON e.id = c.entitlement_id
				JOIN commercial_plans p ON p.id = e.plan_id
				WHERE c.uid = $1 AND c.source_ref = $2 AND e.uid = $1 AND e.source_ref = $2
				  AND p.slug = $3 AND c.expires_at = e.expires_at`, uid, ref, store.UserReferralPlanSlug).Scan(&creditID, &trialEnd); err != nil {
				t.Fatalf("V0 credit must reference its V0 entitlement: %v", err)
			}
			reservation := "reservation-" + state
			if state == "available" {
				// A V0 credit written by the earlier implementation had no link.
				if _, err := db.db.Exec(`UPDATE cloud_worker_credits SET entitlement_id = NULL WHERE id = $1`, creditID); err != nil {
					t.Fatal(err)
				}
			} else {
				selection, reserved, err := db.ReserveCloudWorkerRuntimeCredit(uid, reservation,
					types.CloudWorkerPackedShared, types.CloudWorkerMonthly, types.CloudWorkerRuntimeLight)
				if err != nil || !reserved || selection.ExpiresAt == nil || !selection.ExpiresAt.Equal(trialEnd) || selection.RetainData {
					t.Fatalf("reserve V0 worker: selection=%+v reserved=%v err=%v", selection, reserved, err)
				}
			}
			var queuedAt, reservedAt sql.NullTime
			if state == "queued" {
				if queued, err := db.QueueCloudWorkerCredit(uid, reservation); err != nil || !queued {
					t.Fatalf("queue V0 worker: queued=%v err=%v", queued, err)
				}
			}
			if err := db.db.QueryRow(`SELECT queued_at, reserved_at FROM cloud_worker_credits WHERE id = $1`, creditID).
				Scan(&queuedAt, &reservedAt); err != nil {
				t.Fatal(err)
			}
			tenant := "bot-referral-" + state
			if state == "consumed" {
				worker := createUserReferralWorkerBot(t, db, uid, tenant)
				if err := db.CommitCloudWorkerCredit(uid, reservation, worker, tenant, 3); err != nil {
					t.Fatal(err)
				}
				before, err := db.GetCloudWorkerBillingLifecycle(tenant)
				if err != nil || before == nil || !before.PackageExpiresAt.Equal(trialEnd) ||
					!before.RetainData || !before.DeleteAfter.IsZero() || before.SyncPending {
					t.Fatalf("V0 lifecycle before upgrade: %+v err=%v", before, err)
				}
			}

			orderNo := "REFWORK-" + strings.ToUpper(state)
			order := createAndFulfillCommercialTestOrder(t, db, uid, planID, orderNo, orderNo, "event-"+orderNo)
			if !order.PlanIncludesWorker {
				t.Fatal("worker package lost its provisioning signal")
			}
			_, paidEnd := creditSubscriptionEntitlementWindow(t, db, uid, orderNo)
			if state != "consumed" {
				var activeState, activeReservation, runtime string
				var paidExpiry time.Time
				var paidQueuedAt, paidReservedAt sql.NullTime
				var retain bool
				if err := db.db.QueryRow(`SELECT c.state, c.reservation_ref, c.runtime_plan, c.expires_at, c.queued_at, c.reserved_at, c.retain_data
					FROM cloud_worker_credits c JOIN commercial_entitlements e ON e.id = c.entitlement_id
					WHERE c.id = $1 AND c.source_ref = 'order:' || $2 AND e.source = 'order' AND e.source_ref = $2`, creditID, orderNo).
					Scan(&activeState, &activeReservation, &runtime, &paidExpiry, &paidQueuedAt, &paidReservedAt, &retain); err != nil {
					t.Fatalf("load promoted credit: %v", err)
				}
				wantReservation := ""
				if state == "reserved" {
					wantReservation = reservation
				}
				if activeState != state || activeReservation != wantReservation || runtime != types.CloudWorkerRuntimePro ||
					!paidExpiry.Equal(paidEnd) || paidQueuedAt != queuedAt || paidReservedAt != reservedAt || !retain {
					t.Fatalf("promoted credit: state=%s reservation=%s tier=%s expiry=%v queued=%v reserved=%v retain=%v",
						activeState, activeReservation, runtime, paidExpiry, paidQueuedAt, paidReservedAt, retain)
				}
			}
			if state == "reserved" || state == "queued" {
				renewalNo := orderNo + "-RENEW"
				createAndFulfillCommercialTestOrder(t, db, uid, planID, renewalNo, renewalNo, "event-"+renewalNo)
				_, paidEnd = creditSubscriptionEntitlementWindow(t, db, uid, renewalNo)
			}
			if total, _, err := db.CloudWorkerCreditSummary(uid); err != nil || total != 1 {
				t.Fatalf("purchase issued a duplicate credential: total=%d err=%v", total, err)
			}
			if state == "reserved" {
				worker := createUserReferralWorkerBot(t, db, uid, tenant)
				if err := db.CommitCloudWorkerCredit(uid, reservation, worker, tenant, 3); err != nil {
					t.Fatal(err)
				}
			}
			if state == "consumed" || state == "reserved" {
				item, err := db.GetCloudWorkerBillingLifecycle(tenant)
				if err != nil || !item.PackageExpiresAt.Equal(paidEnd) || item.RetentionDays != 7 ||
					!item.RetainData || !item.DeleteAfter.IsZero() || !item.SyncPending {
					t.Fatalf("paid worker lifecycle: %+v err=%v", item, err)
				}
			}
		})
	}
}

func TestPostgresUserReferralWorkerRefundRevokesQueuedAndClaimedCredits(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
	planID := createUserReferralWorkerPaidPlan(t, db)
	for _, state := range []string{"queued", "reserved"} {
		t.Run(state, func(t *testing.T) {
			uid := createUserReferralWorkerOwner(t, db, "refund-worker-"+state)
			if _, reserved, err := db.ReserveCloudWorkerConfiguredCredit(uid, "v0-refund-"+state, types.CloudWorkerPackedShared, types.CloudWorkerMonthly); err != nil || !reserved {
				t.Fatalf("reserve V0 credit: reserved=%v err=%v", reserved, err)
			}
			if queued, err := db.QueueCloudWorkerCredit(uid, "v0-refund-"+state); err != nil || !queued {
				t.Fatalf("queue V0 credit: queued=%v err=%v", queued, err)
			}
			orderNo := "REFUND-WORK-" + strings.ToUpper(state)
			order := createAndFulfillCommercialTestOrder(t, db, uid, planID, orderNo, orderNo, "event-"+orderNo)
			reservation := "refund-in-flight-" + state
			if state == "reserved" {
				if claimed, err := db.ClaimQueuedCloudWorkerRuntimeCredit(uid, types.CloudWorkerRuntimePro); err != nil || !claimed {
					t.Fatalf("claim paid queue: claimed=%v err=%v", claimed, err)
				}
				if _, reserved, err := db.ReserveCloudWorkerRuntimeCredit(uid, reservation, types.CloudWorkerPackedShared, types.CloudWorkerMonthly, types.CloudWorkerRuntimePro); err != nil || !reserved {
					t.Fatalf("reserve paid queue: reserved=%v err=%v", reserved, err)
				}
			}
			request := commercialRefundRequestNoOf(orderNo)
			if _, claimed, err := db.BeginCommercialOrderRefund(orderNo, request, time.Minute); err != nil || !claimed {
				t.Fatalf("begin refund: claimed=%v err=%v", claimed, err)
			}
			if _, refunded, err := db.CompleteCommercialOrderRefund(orderNo, refundTestConfirmation(order, request, "refund-"+orderNo)); err != nil || !refunded {
				t.Fatalf("complete refund: refunded=%v err=%v", refunded, err)
			}
			if claimed, err := db.ClaimQueuedCloudWorkerCredit(uid); err != nil || claimed {
				t.Fatalf("claim refunded queue: claimed=%v err=%v", claimed, err)
			}
			if queued, err := db.QueueCloudWorkerCredit(uid, reservation); err != nil || queued {
				t.Fatalf("requeue refunded reservation: queued=%v err=%v", queued, err)
			}
			if err := db.CommitCloudWorkerCredit(uid, reservation, uid, "refund-orphan", 7); err == nil || !strings.Contains(err.Error(), "reservation not found") {
				t.Fatalf("commit refunded reservation: %v", err)
			}
			if count := countRefundTestRows(t, db, `SELECT COUNT(*) FROM cloud_worker_credits
				WHERE uid = $1 AND source_ref = 'order:' || $2 AND state = 'revoked' AND queued_at IS NULL AND reservation_ref = ''`, uid, orderNo); count != 1 {
				t.Fatalf("revoked credit count = %d", count)
			}
		})
	}
}

func TestPostgresUserReferralWorkerSyncRetriesRetentionChange(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
	uid := createUserReferralWorkerOwner(t, db, "worker-sync-retention")
	const tenant = "bot-referral-sync-retention"
	worker := createUserReferralWorkerBot(t, db, uid, tenant)
	const reservation = "worker-sync-retention"
	if _, reserved, err := db.ReserveCloudWorkerConfiguredCredit(uid, reservation, types.CloudWorkerPackedShared, types.CloudWorkerMonthly); err != nil || !reserved {
		t.Fatalf("reserve V0 worker: reserved=%v err=%v", reserved, err)
	}
	if err := db.CommitCloudWorkerCredit(uid, reservation, worker, tenant, 3); err != nil {
		t.Fatal(err)
	}
	item, err := db.GetCloudWorkerBillingLifecycle(tenant)
	if err != nil || item == nil {
		t.Fatalf("load V0 worker lifecycle: %+v err=%v", item, err)
	}
	// Recreate a pre-backfill packed lifecycle so the in-flight snapshot
	// still carries the old deletion policy when the paid upgrade arrives.
	if _, err := db.db.Exec(`UPDATE cloud_worker_lifecycles
		SET retain_data = FALSE, delete_after = package_expires_at + INTERVAL '3 days', sync_pending = TRUE
		WHERE id = $1`, item.ID); err != nil {
		t.Fatal(err)
	}
	old, ok, err := db.ClaimSharedCloudWorkerSync(item.ID)
	if err != nil || !ok || old.RetainData || old.DeleteAfter.IsZero() {
		t.Fatalf("claim unretained worker: %+v ok=%v err=%v", old, ok, err)
	}

	// Apply the existing worker's paid retention while the earlier provider
	// call is still running. Leave its expiry untouched to isolate retention.
	tx, err := db.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if err := promoteUserReferralCloudWorker(tx, uid, 0, "", old.PackageExpiresAt, 7, types.CloudWorkerRuntimePro, true); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	if err := db.CompleteSharedCloudWorkerSync(old.ID, &old.PackageExpiresAt, old.ExpiryMode, ""); err != nil {
		t.Fatal(err)
	}
	current, ok, err := db.ClaimSharedCloudWorkerSync(item.ID)
	if err != nil || !ok || !current.RetainData || !current.PackageExpiresAt.Equal(old.PackageExpiresAt) {
		t.Fatalf("claim new retention: %+v ok=%v err=%v", current, ok, err)
	}
	if err := db.CompleteSharedCloudWorkerSync(current.ID, &current.PackageExpiresAt, current.ExpiryMode, ""); err != nil {
		t.Fatal(err)
	}
	item, err = db.GetCloudWorkerBillingLifecycle(tenant)
	if err != nil || item == nil || item.SyncPending || !item.RetainData || !item.DeleteAfter.IsZero() {
		t.Fatalf("synchronized retained worker: %+v err=%v", item, err)
	}
}
