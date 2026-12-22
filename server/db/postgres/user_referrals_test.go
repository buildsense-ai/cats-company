package postgres

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const userReferralRewardUnits int64 = 4_000 * store.ModelCreditUnitsPerCredit

func seedUserReferralRewardPlan(t *testing.T, db *Adapter) int64 {
	t.Helper()
	var id int64
	err := db.db.QueryRow(`SELECT id FROM commercial_plans WHERE slug = $1`, store.UserReferralPlanSlug).Scan(&id)
	if err == nil {
		return id
	}
	if !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("lookup user referral reward plan: %v", err)
	}
	id, err = db.CreateCommercialPlan(&types.CommercialPlan{
		Slug:                         store.UserReferralPlanSlug,
		Name:                         "入门版",
		PriceFen:                     3900,
		Currency:                     "CNY",
		SaleState:                    "public",
		DurationDays:                 30,
		PlanTier:                     1,
		ModelCreditUnits:             userReferralRewardUnits,
		CloudWorkerIncluded:          true,
		CloudWorkerBillingMode:       types.CloudWorkerMonthly,
		CloudWorkerDeploymentProfile: types.CloudWorkerPackedShared,
		CloudWorkerRuntimePlan:       types.CloudWorkerRuntimeLight,
		CloudWorkerRetentionDays:     7,
	})
	if err != nil {
		t.Fatalf("seed user referral reward plan: %v", err)
	}
	return id
}

func TestPostgresUserReferralMigration(t *testing.T) {
	up, err := os.ReadFile("../migrations/postgres/000089_user_referrals.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(up)) != strings.TrimSpace(createUserReferralCodesTable)+"\n\n"+addCommercialOrderTierSnapshot {
		t.Fatal("user referral migration does not match runtime schema")
	}
}

func TestPostgresUserReferralRequiresRewardPlan(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
	inviter := createCreditMonthlyTestUser(t, db, "no-plan-inviter")
	if err := db.CreateUserReferralCode(inviter); err != nil {
		t.Fatal(err)
	}
	status, err := db.GetUserReferrals(inviter)
	if err != nil || len(status.Codes) != 1 {
		t.Fatalf("load referral code: status=%+v err=%v", status, err)
	}
	code := status.Codes[0].Code
	invitee := &types.User{
		Username: "referral-no-plan", Email: "referral-no-plan@example.test",
		AccountType: types.AccountHuman, PassHash: []byte("test-hash"),
	}
	if _, err := db.CreateUserWithReferral(invitee, code); err == nil {
		t.Fatal("referral registration succeeded without the V1 reward plan")
	}
	if available, err := db.UserReferralCodeExists(code); err != nil || !available {
		t.Fatalf("failed registration consumed the referral code: available=%v err=%v", available, err)
	}
	seedUserReferralRewardPlan(t, db)
	if uid, err := db.CreateUserWithReferral(invitee, code); err != nil || uid <= 0 {
		t.Fatalf("referral registration with the V1 reward plan: uid=%d err=%v", uid, err)
	}
}

func TestPostgresUserReferralLifecycle(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
	seedUserReferralRewardPlan(t, db)
	ctx := context.Background()
	inviter := createCreditMonthlyTestUser(t, db, "referrer")

	const attempts = store.UserReferralLimit + 2
	outcomes := make(chan error, attempts)
	var wg sync.WaitGroup
	for range attempts {
		wg.Go(func() { outcomes <- db.CreateUserReferralCode(inviter) })
	}
	wg.Wait()
	close(outcomes)
	created := 0
	for err := range outcomes {
		if err == nil {
			created++
		} else if !errors.Is(err, store.ErrUserReferralLimit) {
			t.Fatal(err)
		}
	}
	status, err := db.GetUserReferrals(inviter)
	if err != nil || !status.CanInvite || created != store.UserReferralLimit || len(status.Codes) != store.UserReferralLimit {
		t.Fatalf("create referrals: created=%d status=%+v err=%v", created, status, err)
	}

	newUser := func(name string) *types.User {
		return &types.User{Username: name, Email: name + "@example.test", AccountType: types.AccountHuman, PassHash: []byte("test-hash")}
	}
	code := status.Codes[0].Code
	if available, err := db.UserReferralCodeExists(code); err != nil || !available {
		t.Fatalf("fresh code: available=%v err=%v", available, err)
	}
	if _, err := db.CreateUserWithReferral(&types.User{Username: "", AccountType: "invalid"}, code); err == nil {
		t.Fatal("invalid user unexpectedly redeemed a code")
	}
	if available, err := db.UserReferralCodeExists(code); err != nil || !available {
		t.Fatalf("failed registration consumed code: available=%v err=%v", available, err)
	}

	type result struct {
		uid int64
		err error
	}
	redemptions := make(chan result, 2)
	for i := range 2 {
		wg.Go(func() {
			uid, err := db.CreateUserWithReferral(newUser(fmt.Sprintf("referral-invitee-%d", i)), code)
			redemptions <- result{uid, err}
		})
	}
	wg.Wait()
	close(redemptions)
	var invitee int64
	for outcome := range redemptions {
		if outcome.err == nil && invitee == 0 {
			invitee = outcome.uid
		} else if !errors.Is(outcome.err, store.ErrUserReferralUnavailable) {
			t.Fatalf("unexpected concurrent redemption: %+v", outcome)
		}
	}
	if invitee == 0 {
		t.Fatal("neither registration redeemed the code")
	}
	reward, err := db.GetUserReferrals(invitee)
	if err != nil || reward.CanInvite || reward.Limit != 0 || len(reward.Codes) != 0 ||
		reward.Trial == nil || reward.Trial.OnboardingClaimed || reward.Trial.OnboardingEligible {
		t.Fatalf("new invitee reward: status=%+v err=%v", reward, err)
	}
	var start, expiry time.Time
	if err := db.db.QueryRow(`SELECT e.starts_at, e.expires_at FROM commercial_entitlements e
		JOIN commercial_plans p ON p.id = e.plan_id WHERE e.uid = $1 AND p.slug = $2`, invitee, store.UserReferralPlanSlug).Scan(&start, &expiry); err != nil {
		t.Fatal(err)
	}
	wantExpiry := store.ModelCreditMonthlyBoundary(start, 1)
	if !expiry.Equal(wantExpiry) || !expiry.Equal(reward.Trial.ExpiresAt) {
		t.Fatalf("reward window: start=%v expiry=%v want=%v reward=%+v", start, expiry, wantExpiry, reward.Trial)
	}
	var profile, billing, runtimePlan, expiryMode string
	var retention, workers int
	var retain bool
	if err := db.db.QueryRow(`SELECT deployment_profile, billing_mode, retention_days, runtime_plan, expiry_mode, retain_data, COUNT(*) OVER ()
		FROM cloud_worker_credits WHERE uid = $1 AND expires_at = $2`, invitee, expiry).Scan(
		&profile, &billing, &retention, &runtimePlan, &expiryMode, &retain, &workers); err != nil || workers != 1 {
		t.Fatalf("reward worker credit: workers=%d err=%v", workers, err)
	}
	if profile != types.CloudWorkerPackedShared || billing != types.CloudWorkerMonthly || retention != 7 ||
		runtimePlan != types.CloudWorkerRuntimeLight || expiryMode != types.CloudWorkerExpiryFollowPlan || !retain {
		t.Fatalf("reward worker credit = %s/%s retention=%d runtime=%s mode=%s retain=%t",
			profile, billing, retention, runtimePlan, expiryMode, retain)
	}
	if enabled, tier, units, err := db.GetModelCreditEligibility(ctx, invitee); err != nil || !enabled || tier != 1 || units != userReferralRewardUnits {
		t.Fatalf("reward model eligibility: enabled=%v tier=%d units=%d err=%v", enabled, tier, units, err)
	}
	tx, err := db.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	tier, tierErr := modelCreditTaskPlanTier(ctx, tx, invitee, time.Now().UTC())
	_ = tx.Rollback()
	if tierErr != nil || tier != store.ModelCreditTaskPlanTierMin {
		t.Fatalf("reward task pricing tier: tier=%d err=%v", tier, tierErr)
	}
	assertCannotInvite := func(uid int64) {
		t.Helper()
		status, err := db.GetUserReferrals(uid)
		if err != nil || status.CanInvite || status.Limit != 0 || len(status.Codes) != 0 {
			t.Fatalf("V0 account can see invitations: status=%+v err=%v", status, err)
		}
		if err := db.CreateUserReferralCode(uid); !errors.Is(err, store.ErrUserReferralUnavailable) {
			t.Fatalf("V0 account can create invitations: %v", err)
		}
	}
	const legacyCode = "V0LEGACYCODE"
	if _, err := db.db.Exec(`INSERT INTO user_referral_codes(code, inviter_uid, slot) VALUES ($1, $2, 1)`, legacyCode, invitee); err != nil {
		t.Fatal(err)
	}
	assertCannotInvite(invitee)
	if available, err := db.UserReferralCodeExists(legacyCode); err != nil || available {
		t.Fatalf("V0 account's legacy code is available: %v, %v", available, err)
	}
	if _, err := db.CreateUserWithReferral(newUser("referral-blocked"), legacyCode); !errors.Is(err, store.ErrUserReferralUnavailable) {
		t.Fatalf("V0 account's legacy code could be redeemed: %v", err)
	}
	// Commercial codes remain free to use these names. Their grants are
	// independent of profile completion and referral conversion.
	const existingGift = 20 * store.ModelCreditUnitsPerCredit
	seedInviteGift := func(uid int64, code string) {
		t.Helper()
		tx, err := db.db.BeginTx(ctx, nil)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback()
		if err := grantCommercialInviteModelCredit(ctx, tx, uid, code, existingGift, time.Now().UTC()); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatal(err)
		}
	}
	seedInviteGift(invitee, "REFERRAL-ONBOARDING")
	seedInviteGift(inviter, fmt.Sprintf("REFERRAL-CONVERSION-%d", invitee))
	account := creditSubscriptionAccount(t, db, ctx, invitee)
	if account.MonthlyUnits != userReferralRewardUnits || account.GiftUnits != existingGift {
		t.Fatalf("invitee balance: %+v", account)
	}

	const paidUnits = 4_000 * store.ModelCreditUnitsPerCredit
	planID, err := db.CreateCommercialPlan(&types.CommercialPlan{
		Slug: "referral-test-v1", Name: "V1", PriceFen: 3900,
		SaleState: "public", DurationDays: 30, PlanTier: 1, ModelCreditUnits: paidUnits,
	})
	if err != nil {
		t.Fatal(err)
	}
	fulfill := func(orderNo, channel string) time.Time {
		t.Helper()
		order, err := db.CreateCommercialOrder(&types.CommercialOrder{
			OrderNo: orderNo, UID: invitee, PlanID: planID, Channel: channel, ClientRequestID: orderNo,
		})
		if err != nil {
			t.Fatal(err)
		}
		if order.PlanTierSnapshot == nil || *order.PlanTierSnapshot != 1 {
			t.Fatalf("missing V1 snapshot: %+v", order)
		}
		confirmation := &types.CommercialPaymentConfirmation{
			Channel: channel, EventID: "event-" + orderNo, ProviderTradeNo: "trade-" + orderNo,
			AmountFen: order.AmountFen, Currency: order.Currency, PaidAt: time.Now().UTC().Truncate(time.Microsecond),
		}
		if _, changed, err := db.FulfillCommercialOrder(orderNo, confirmation); err != nil || !changed {
			t.Fatalf("fulfill %s: changed=%v err=%v", orderNo, changed, err)
		}
		if _, changed, err := db.FulfillCommercialOrder(orderNo, confirmation); err != nil || changed {
			t.Fatalf("replay %s: changed=%v err=%v", orderNo, changed, err)
		}
		return confirmation.PaidAt
	}
	fulfill("REFERRALPAID1", "alipay_page")
	if account := creditSubscriptionAccount(t, db, ctx, inviter); account.GiftUnits != existingGift+paidUnits/10 {
		t.Fatalf("first fulfilled purchase did not award the original plan tier: %+v", account)
	}
	if err := db.CreateUserReferralCode(invitee); err != nil {
		t.Fatalf("converted account could not create an invitation: %v", err)
	}
	converted, err := db.GetUserReferrals(invitee)
	if err != nil || !converted.CanInvite || converted.Limit != store.UserReferralLimit || len(converted.Codes) != 2 || converted.Codes[0].Code != legacyCode {
		t.Fatalf("converted account lost invitations: status=%+v err=%v", converted, err)
	}
	if available, err := db.UserReferralCodeExists(legacyCode); err != nil || !available {
		t.Fatalf("legacy code is unavailable after conversion: %v, %v", available, err)
	}
	if _, err := db.CreateUserWithReferral(newUser("referral-after-conversion"), legacyCode); err != nil {
		t.Fatalf("redeem legacy code after conversion: %v", err)
	}
	startsAt, paidEnd := creditSubscriptionEntitlementWindow(t, db, invitee, "REFERRALPAID1")
	wantPaidEnd := store.ModelCreditMonthlyBoundary(expiry, 1)
	if !startsAt.Equal(expiry) || !paidEnd.After(expiry) || !paidEnd.Equal(wantPaidEnd) {
		t.Fatalf("first V1 renewal did not append after referral window: starts=%v end=%v referralEnd=%v wantEnd=%v",
			startsAt, paidEnd, expiry, wantPaidEnd)
	}
	if enabled, tier, units, err := db.GetModelCreditEligibility(ctx, invitee); err != nil || !enabled || tier != 1 || units != paidUnits {
		t.Fatalf("paid model eligibility: enabled=%v tier=%d units=%d err=%v", enabled, tier, units, err)
	}
	if account := creditSubscriptionAccount(t, db, ctx, invitee); account.MonthlyUnits != userReferralRewardUnits {
		t.Fatalf("renewal granted a second allowance immediately: %+v", account)
	}
	fulfill("REFERRALPAID2", "alipay_page")
	if account := creditSubscriptionAccount(t, db, ctx, inviter); account.GiftUnits != existingGift+paidUnits/10 {
		t.Fatalf("inviter was not paid exactly once: %+v", account)
	}
	status, err = db.GetUserReferrals(inviter)
	if err != nil || !status.Codes[0].Redeemed || status.Codes[0].RewardCredits != 400 {
		t.Fatalf("inviter status after conversion: %+v err=%v", status, err)
	}

	expired, err := db.CreateUserWithReferral(newUser("referral-expired"), status.Codes[1].Code)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.UpdateUserDisplayName(expired, "Expired reward"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`UPDATE user_referral_codes SET trial_expires_at = CURRENT_TIMESTAMP WHERE invitee_uid = $1`, expired); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`UPDATE commercial_entitlements SET starts_at = CURRENT_TIMESTAMP - INTERVAL '2 months',
		expires_at = CURRENT_TIMESTAMP - INTERVAL '1 hour' WHERE uid = $1 AND plan_id =
		(SELECT id FROM commercial_plans WHERE slug = $2)`, expired, store.UserReferralPlanSlug); err != nil {
		t.Fatal(err)
	}
	if enabled, tier, units, err := db.GetModelCreditEligibility(ctx, expired); err != nil || !enabled || tier != 0 || units != 0 {
		t.Fatalf("expired trial model eligibility: enabled=%v tier=%d units=%d err=%v", enabled, tier, units, err)
	}
	assertCannotInvite(expired)
	createAndFulfillCommercialTestOrder(t, db, expired, planID, "REFERRALGRAY", "referral-gray-order", "referral-gray-event")
	assertCannotInvite(expired)
	status, err = db.GetUserReferrals(inviter)
	if err != nil || status.Codes[1].RewardCredits != 0 {
		t.Fatalf("test payment issued a conversion reward: %+v err=%v", status, err)
	}
	deletedCode := status.Codes[2].Code
	deleted, err := db.CreateUserWithReferral(newUser("referral-deleted"), deletedCode)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`DELETE FROM users WHERE id = $1`, deleted); err != nil {
		t.Fatal(err)
	}
	if available, err := db.UserReferralCodeExists(deletedCode); err != nil || available {
		t.Fatalf("deleted account's code was recycled: available=%v err=%v", available, err)
	}

	if _, err := db.db.Exec(`DELETE FROM users WHERE id = $1`, inviter); err != nil {
		t.Fatal(err)
	}
	// The incoming code is gone, but the original referral reward entitlement still blocks sharing.
	assertCannotInvite(expired)
}
