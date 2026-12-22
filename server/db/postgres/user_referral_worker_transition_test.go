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
	seedUserReferralRewardPlan(t, db)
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
		DurationDays: 30, PlanTier: 1, ModelCreditUnits: userReferralRewardUnits,
		CloudWorkerIncluded: true, CloudWorkerDeploymentProfile: types.CloudWorkerPackedShared,
		CloudWorkerRuntimePlan: types.CloudWorkerRuntimeLight, CloudWorkerRetentionDays: 7,
	})
	if err != nil {
		t.Fatalf("create paid V1 renewal plan: %v", err)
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

// The invited friend now receives the normal public V1 starter package. A
// later V1 purchase is a renewal that stacks after the reward window, keeps the
// referral credit in place, and extends the worker through the paid coverage.
func TestPostgresUserReferralWorkerPaidRenewal(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
	planID := createUserReferralWorkerPaidPlan(t, db)
	for _, state := range []string{"available", "queued", "reserved", "consumed"} {
		t.Run(state, func(t *testing.T) {
			uid := createUserReferralWorkerOwner(t, db, "worker-"+state)
			ref := fmt.Sprintf("user-referral:%d", uid)
			var creditID, entitlementID int64
			var rewardEnd time.Time
			var profile, billing, runtimePlan, expiryMode string
			var retention int
			var retain bool
			if err := db.db.QueryRow(`SELECT c.id, c.entitlement_id, c.expires_at, c.deployment_profile, c.billing_mode,
					c.retention_days, c.runtime_plan, c.expiry_mode, c.retain_data
				FROM cloud_worker_credits c JOIN commercial_entitlements e ON e.id = c.entitlement_id
				JOIN commercial_plans p ON p.id = e.plan_id
				WHERE c.uid = $1 AND c.source_ref = $2 AND e.uid = $1 AND e.source_ref = $2 AND p.slug = $3`,
				uid, ref, store.UserReferralPlanSlug).Scan(
				&creditID, &entitlementID, &rewardEnd, &profile, &billing, &retention, &runtimePlan, &expiryMode, &retain); err != nil {
				t.Fatalf("reward credit must reference its V1 entitlement: %v", err)
			}
			if profile != types.CloudWorkerPackedShared || billing != types.CloudWorkerMonthly || retention != 7 ||
				runtimePlan != types.CloudWorkerRuntimeLight || expiryMode != types.CloudWorkerExpiryFollowPlan || !retain {
				t.Fatalf("reward credit shape = %s/%s retention=%d runtime=%s mode=%s retain=%t",
					profile, billing, retention, runtimePlan, expiryMode, retain)
			}

			reservation := "reservation-" + state
			if state != "available" {
				selection, reserved, err := db.ReserveCloudWorkerRuntimeCredit(uid, reservation,
					types.CloudWorkerPackedShared, types.CloudWorkerMonthly, types.CloudWorkerRuntimeLight)
				if err != nil || !reserved || selection.ExpiresAt == nil || !selection.ExpiresAt.Equal(rewardEnd) || !selection.RetainData {
					t.Fatalf("reserve reward worker: selection=%+v reserved=%v err=%v", selection, reserved, err)
				}
			}
			var queuedAt, reservedAt sql.NullTime
			if state == "queued" {
				if queued, err := db.QueueCloudWorkerCredit(uid, reservation); err != nil || !queued {
					t.Fatalf("queue reward worker: queued=%v err=%v", queued, err)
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
				if err != nil || before == nil || !before.PackageExpiresAt.Equal(rewardEnd) || before.RetentionDays != 7 ||
					!before.RetainData || !before.DeleteAfter.IsZero() || before.SyncPending {
					t.Fatalf("reward worker lifecycle before renewal: %+v err=%v", before, err)
				}
			}

			orderNo := "REFWORK-" + strings.ToUpper(state)
			order := createAndFulfillCommercialTestOrder(t, db, uid, planID, orderNo, orderNo, "event-"+orderNo)
			if !order.PlanIncludesWorker {
				t.Fatal("worker package lost its provisioning signal")
			}
			orderStart, paidEnd := creditSubscriptionEntitlementWindow(t, db, uid, orderNo)
			wantEnd := store.ModelCreditMonthlyBoundary(rewardEnd, 1)
			if !orderStart.Equal(rewardEnd) || !paidEnd.Equal(wantEnd) {
				t.Fatalf("V1 renewal window = [%v,%v), want [%v,%v) after reward end %v",
					orderStart, paidEnd, rewardEnd, wantEnd, rewardEnd)
			}
			var activeState, activeSource, activeRuntime string
			var activeEntitlement int64
			var activeExpiry time.Time
			var activeQueuedAt, activeReservedAt sql.NullTime
			var activeRetain bool
			if err := db.db.QueryRow(`SELECT c.state, c.entitlement_id, c.source_ref, c.expires_at, c.runtime_plan,
					c.queued_at, c.reserved_at, c.retain_data
				FROM cloud_worker_credits c WHERE c.id = $1`, creditID).Scan(
				&activeState, &activeEntitlement, &activeSource, &activeExpiry, &activeRuntime,
				&activeQueuedAt, &activeReservedAt, &activeRetain); err != nil {
				t.Fatalf("load reward credit after renewal: %v", err)
			}
			if activeState != state || activeEntitlement != entitlementID || activeSource != ref ||
				!activeExpiry.Equal(rewardEnd) || activeRuntime != types.CloudWorkerRuntimeLight ||
				activeQueuedAt != queuedAt || activeReservedAt != reservedAt || !activeRetain {
				t.Fatalf("renewal rewrote reward credit: state=%s entitlement=%d source=%s expiry=%v runtime=%s queued=%v reserved=%v retain=%t",
					activeState, activeEntitlement, activeSource, activeExpiry, activeRuntime,
					activeQueuedAt, activeReservedAt, activeRetain)
			}
			if state == "consumed" {
				item, err := db.GetCloudWorkerBillingLifecycle(tenant)
				if err != nil || item == nil || !item.PackageExpiresAt.Equal(paidEnd) || item.RetentionDays != 7 ||
					!item.RetainData || !item.DeleteAfter.IsZero() || !item.SyncPending {
					t.Fatalf("renewed worker lifecycle: %+v err=%v", item, err)
				}
			}
			if state == "queued" || state == "reserved" {
				renewalNo := orderNo + "-RENEW"
				createAndFulfillCommercialTestOrder(t, db, uid, planID, renewalNo, renewalNo, "event-"+renewalNo)
				_, paidEnd = creditSubscriptionEntitlementWindow(t, db, uid, renewalNo)
			}
			if total, _, err := db.CloudWorkerCreditSummary(uid); err != nil || total != 1 {
				t.Fatalf("renewals issued a duplicate credential: total=%d err=%v", total, err)
			}
			if state == "reserved" {
				worker := createUserReferralWorkerBot(t, db, uid, tenant)
				if err := db.CommitCloudWorkerCredit(uid, reservation, worker, tenant, 3); err != nil {
					t.Fatal(err)
				}
			}
			if state == "consumed" || state == "reserved" {
				item, err := db.GetCloudWorkerBillingLifecycle(tenant)
				if err != nil || item == nil || !item.PackageExpiresAt.Equal(paidEnd) || item.RetentionDays != 7 ||
					!item.RetainData || !item.DeleteAfter.IsZero() || !item.SyncPending {
					t.Fatalf("paid worker lifecycle: %+v err=%v", item, err)
				}
			}
		})
	}
}

// A refund of the paid renewal must only remove the order term. The V1 reward
// credit is a normal referral package and stays usable through its own window.
func TestPostgresUserReferralWorkerRenewalRefundKeepsRewardCredit(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
	planID := createUserReferralWorkerPaidPlan(t, db)
	for _, state := range []string{"queued", "reserved"} {
		t.Run(state, func(t *testing.T) {
			uid := createUserReferralWorkerOwner(t, db, "refund-worker-"+state)
			ref := fmt.Sprintf("user-referral:%d", uid)
			reservation := "referral-refund-" + state
			if _, reserved, err := db.ReserveCloudWorkerConfiguredCredit(uid, reservation, types.CloudWorkerPackedShared, types.CloudWorkerMonthly); err != nil || !reserved {
				t.Fatalf("reserve reward credit: reserved=%v err=%v", reserved, err)
			}
			if queued, err := db.QueueCloudWorkerCredit(uid, reservation); err != nil || !queued {
				t.Fatalf("queue reward credit: queued=%v err=%v", queued, err)
			}
			var rewardEnd time.Time
			if err := db.db.QueryRow(`SELECT expires_at FROM commercial_entitlements
				WHERE uid = $1 AND source = 'invite' AND source_ref = $2`, uid, ref).Scan(&rewardEnd); err != nil {
				t.Fatal(err)
			}
			orderNo := "REFUND-WORK-" + strings.ToUpper(state)
			order := createAndFulfillCommercialTestOrder(t, db, uid, planID, orderNo, orderNo, "event-"+orderNo)
			if state == "reserved" {
				if claimed, err := db.ClaimQueuedCloudWorkerRuntimeCredit(uid, types.CloudWorkerRuntimeLight); err != nil || !claimed {
					t.Fatalf("claim reward queue: claimed=%v err=%v", claimed, err)
				}
				if _, reserved, err := db.ReserveCloudWorkerRuntimeCredit(uid, reservation,
					types.CloudWorkerPackedShared, types.CloudWorkerMonthly, types.CloudWorkerRuntimeLight); err != nil || !reserved {
					t.Fatalf("reserve reward credit again: reserved=%v err=%v", reserved, err)
				}
			}
			request := commercialRefundRequestNoOf(orderNo)
			if _, claimed, err := db.BeginCommercialOrderRefund(orderNo, request, time.Minute); err != nil || !claimed {
				t.Fatalf("begin refund: claimed=%v err=%v", claimed, err)
			}
			if _, refunded, err := db.CompleteCommercialOrderRefund(orderNo, refundTestConfirmation(order, request, "refund-"+orderNo)); err != nil || !refunded {
				t.Fatalf("complete refund: refunded=%v err=%v", refunded, err)
			}
			var creditState, sourceRef string
			var creditExpiry time.Time
			var retain bool
			if err := db.db.QueryRow(`SELECT state, source_ref, expires_at, retain_data FROM cloud_worker_credits
				WHERE uid = $1 AND source_ref = $2`, uid, ref).Scan(&creditState, &sourceRef, &creditExpiry, &retain); err != nil {
				t.Fatalf("load reward credit after refund: %v", err)
			}
			if creditState != state || sourceRef != ref || !creditExpiry.Equal(rewardEnd) || !retain {
				t.Fatalf("refund changed reward credit: state=%s source=%s expiry=%v retain=%t",
					creditState, sourceRef, creditExpiry, retain)
			}
			if count := countRefundTestRows(t, db, `SELECT COUNT(*) FROM cloud_worker_credits
				WHERE uid = $1 AND source_ref = 'order:' || $2`, uid, orderNo); count != 0 {
				t.Fatalf("renewal minted an order credit that survived refund: %d", count)
			}
			if state == "queued" {
				if claimed, err := db.ClaimQueuedCloudWorkerRuntimeCredit(uid, types.CloudWorkerRuntimeLight); err != nil || !claimed {
					t.Fatalf("claim reward queue after refund: claimed=%v err=%v", claimed, err)
				}
				return
			}
			tenant := "bot-referral-refund-" + state
			worker := createUserReferralWorkerBot(t, db, uid, tenant)
			if err := db.CommitCloudWorkerCredit(uid, reservation, worker, tenant, 3); err != nil {
				t.Fatalf("commit reward worker after refund: %v", err)
			}
			item, err := db.GetCloudWorkerBillingLifecycle(tenant)
			if err != nil || item == nil || !item.PackageExpiresAt.Equal(rewardEnd) || item.RetentionDays != 7 ||
				!item.RetainData || !item.DeleteAfter.IsZero() || item.SyncPending {
				t.Fatalf("reward worker lifecycle after refund: %+v err=%v", item, err)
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
		t.Fatalf("reserve referral worker: reserved=%v err=%v", reserved, err)
	}
	if err := db.CommitCloudWorkerCredit(uid, reservation, worker, tenant, 3); err != nil {
		t.Fatal(err)
	}
	item, err := db.GetCloudWorkerBillingLifecycle(tenant)
	if err != nil || item == nil {
		t.Fatalf("load referral worker lifecycle: %+v err=%v", item, err)
	}
	// Recreate a pre-backfill packed lifecycle so the in-flight snapshot still
	// carries the old deletion policy while a legacy promotion arrives.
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
