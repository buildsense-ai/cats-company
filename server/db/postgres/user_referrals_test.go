package postgres

import (
	"context"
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

func TestPostgresUserReferralMigration(t *testing.T) {
	up, err := os.ReadFile("../migrations/postgres/000089_user_referrals.up.sql")
	if err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(string(up)) != strings.TrimSpace(createUserReferralCodesTable)+"\n\n"+addCommercialOrderTierSnapshot {
		t.Fatal("user referral migration does not match runtime schema")
	}
}

func TestPostgresUserReferralLifecycle(t *testing.T) {
	db := openCreditMonthlyTestDB(t)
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
	trial, err := db.GetUserReferrals(invitee)
	if err != nil || trial.CanInvite || trial.Limit != 0 || len(trial.Codes) != 0 ||
		trial.Trial == nil || trial.Trial.OnboardingEligible || trial.Trial.OnboardingClaimed {
		t.Fatalf("new invitee trial: status=%+v err=%v", trial, err)
	}
	var start, expiry time.Time
	if err := db.db.QueryRow(`SELECT e.starts_at, e.expires_at FROM commercial_entitlements e
		JOIN commercial_plans p ON p.id = e.plan_id WHERE e.uid = $1 AND p.slug = $2`, invitee, store.UserReferralPlanSlug).Scan(&start, &expiry); err != nil {
		t.Fatal(err)
	}
	if expiry.Sub(start) != 72*time.Hour || !expiry.Equal(trial.Trial.ExpiresAt) {
		t.Fatalf("trial window: start=%v expiry=%v trial=%+v", start, expiry, trial.Trial)
	}
	var workers int
	if err := db.db.QueryRow(`SELECT COUNT(*) FROM cloud_worker_credits WHERE uid = $1 AND expires_at = $2`, invitee, expiry).Scan(&workers); err != nil || workers != 1 {
		t.Fatalf("trial worker credit: count=%d err=%v", workers, err)
	}
	if enabled, tier, units, err := db.GetModelCreditEligibility(ctx, invitee); err != nil || !enabled || tier != 1 || units != userReferralTrialUnits {
		t.Fatalf("trial model eligibility: enabled=%v tier=%d units=%d err=%v", enabled, tier, units, err)
	}
	tx, err := db.db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	tier, tierErr := modelCreditTaskPlanTier(ctx, tx, invitee, time.Now().UTC())
	_ = tx.Rollback()
	if tierErr != nil || tier != store.ModelCreditTaskPlanTierMin {
		t.Fatalf("trial task pricing tier: tier=%d err=%v", tier, tierErr)
	}
	if _, err := db.ClaimCommercialTrial(inviter, store.UserReferralPlanSlug); err == nil {
		t.Fatal("referral trial could be claimed without a code")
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
	if account.MonthlyUnits != userReferralTrialUnits || account.GiftUnits != existingGift {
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
		if orderNo == "REFERRALPAID1" {
			// Catalog changes between checkout and fulfillment must not change
			// the reward eligibility of an already sold package.
			if _, err := db.db.Exec(`UPDATE commercial_plans SET plan_tier = 0 WHERE id = $1`, planID); err != nil {
				t.Fatal(err)
			}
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
	firstPaidAt := fulfill("REFERRALPAID1", "alipay_page")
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
	if _, err := db.db.Exec(`UPDATE commercial_plans SET plan_tier = 1 WHERE id = $1`, planID); err != nil {
		t.Fatal(err)
	}
	startsAt, _ := creditSubscriptionEntitlementWindow(t, db, invitee, "REFERRALPAID1")
	if !startsAt.Equal(firstPaidAt) || !startsAt.Before(expiry) {
		t.Fatalf("first V1 purchase deferred to V0 expiry: starts=%v paid=%v expiry=%v", startsAt, firstPaidAt, expiry)
	}
	if enabled, tier, units, err := db.GetModelCreditEligibility(ctx, invitee); err != nil || !enabled || tier != 1 || units != paidUnits {
		t.Fatalf("paid model eligibility: enabled=%v tier=%d units=%d err=%v", enabled, tier, units, err)
	}
	if account := creditSubscriptionAccount(t, db, ctx, invitee); account.MonthlyUnits < paidUnits {
		t.Fatalf("first paid allowance was not immediately usable: %+v", account)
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
	if err := db.UpdateUserDisplayName(expired, "Expired trial"); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`UPDATE user_referral_codes SET trial_expires_at = CURRENT_TIMESTAMP WHERE invitee_uid = $1`, expired); err != nil {
		t.Fatal(err)
	}
	if _, err := db.db.Exec(`UPDATE commercial_entitlements SET starts_at = CURRENT_TIMESTAMP - INTERVAL '73 hours',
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
	// The incoming code is gone, but the original V0 entitlement still blocks sharing.
	assertCannotInvite(expired)
}
