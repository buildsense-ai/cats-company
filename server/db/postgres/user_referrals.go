package postgres

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

var _ store.UserReferralStore = (*Adapter)(nil)

const createUserReferralCodesTable = `
CREATE TABLE IF NOT EXISTS user_referral_codes (
    code VARCHAR(24) PRIMARY KEY,
    inviter_uid BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    slot SMALLINT NOT NULL CHECK (slot BETWEEN 1 AND 5),
    invitee_uid BIGINT UNIQUE REFERENCES users(id) ON DELETE SET NULL,
    redeemed_at TIMESTAMPTZ,
    trial_expires_at TIMESTAMPTZ,
    onboarding_claimed_at TIMESTAMPTZ,
    reward_order_no VARCHAR(128) UNIQUE,
    reward_units BIGINT NOT NULL DEFAULT 0 CHECK (reward_units >= 0),
    UNIQUE (inviter_uid, slot),
    CHECK (inviter_uid <> invitee_uid)
);
`

// The V0 trial entitlement and the V1 starter reward both come from a friend
// referral. Either one blocks the invitee from sharing codes until they make
// their first fulfilled V1-V3 cash purchase. The V0 slug stays in the check
// for accounts that redeemed a code before the reward moved to V1.
const userReferralInviterEligible = `u.state = 0 AND u.account_type = 'human' AND (
	NOT EXISTS (
		SELECT 1 FROM commercial_entitlements e JOIN commercial_plans p ON p.id = e.plan_id
		WHERE e.uid = u.id AND (
			p.slug = $2 OR (e.source = 'invite' AND e.source_ref = 'user-referral:' || u.id::text)
		)
	) OR EXISTS (
		SELECT 1 FROM commercial_orders o JOIN commercial_plans p ON p.id = o.plan_id
		WHERE o.uid = u.id AND o.channel = 'alipay_page' AND o.kind = 'plan' AND o.amount_fen > 0
		  AND o.status = 'fulfilled' AND o.fulfilled_at IS NOT NULL
		  AND COALESCE(o.plan_tier_snapshot, p.plan_tier) BETWEEN 1 AND 3
	)
)`

func (a *Adapter) GetUserReferrals(uid int64) (*store.UserReferralStatus, error) {
	rows, err := a.db.Query(`WITH owner AS MATERIALIZED (
		SELECT u.id, (`+userReferralInviterEligible+`) AS can_invite FROM users u WHERE u.id = $1
	)
	SELECT owner.can_invite, incoming.trial_expires_at, incoming.onboarding_claimed_at IS NOT NULL,
		outgoing.code, outgoing.redeemed_at IS NOT NULL, COALESCE(outgoing.reward_units, 0)
	FROM owner
	LEFT JOIN user_referral_codes incoming ON incoming.invitee_uid = owner.id
	LEFT JOIN user_referral_codes outgoing ON owner.can_invite AND outgoing.inviter_uid = owner.id
	ORDER BY outgoing.slot`, uid, store.UserReferralLegacyPlanSlug)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	status := &store.UserReferralStatus{Codes: []store.UserReferralCode{}}
	for rows.Next() {
		var expiry sql.NullTime
		var claimed bool
		var value sql.NullString
		var code store.UserReferralCode
		var units int64
		if err := rows.Scan(&status.CanInvite, &expiry, &claimed, &value, &code.Redeemed, &units); err != nil {
			return nil, err
		}
		if expiry.Valid && status.Trial == nil {
			status.Trial = &store.UserReferralTrial{ExpiresAt: expiry.Time, OnboardingClaimed: claimed}
		}
		if value.Valid {
			code.Code = value.String
			code.RewardCredits = float64(units) / float64(store.ModelCreditUnitsPerCredit)
			status.Codes = append(status.Codes, code)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if status.CanInvite {
		status.Limit = store.UserReferralLimit
	}
	return status, nil
}

func (a *Adapter) CreateUserReferralCode(uid int64) error {
	var random [12]byte
	if _, err := rand.Read(random[:]); err != nil {
		return err
	}
	code := strings.ToUpper(hex.EncodeToString(random[:]))
	tx, err := a.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var owner int64
	err = tx.QueryRow(`SELECT u.id FROM users u WHERE u.id = $1 AND `+userReferralInviterEligible+`
		FOR UPDATE OF u`, uid, store.UserReferralLegacyPlanSlug).Scan(&owner)
	if errors.Is(err, sql.ErrNoRows) {
		return store.ErrUserReferralUnavailable
	}
	if err != nil {
		return err
	}
	var slot int
	if err := tx.QueryRow(`SELECT COALESCE(MAX(slot), 0) + 1 FROM user_referral_codes WHERE inviter_uid = $1`, owner).Scan(&slot); err != nil {
		return err
	}
	if slot > store.UserReferralLimit {
		return store.ErrUserReferralLimit
	}
	if _, err := tx.Exec(`INSERT INTO user_referral_codes(code, inviter_uid, slot) VALUES ($1, $2, $3)`, code, owner, slot); err != nil {
		return err
	}
	return tx.Commit()
}

func (a *Adapter) UserReferralCodeExists(code string) (bool, error) {
	var available bool
	err := a.db.QueryRow(`SELECT EXISTS (
		SELECT 1 FROM user_referral_codes c JOIN users u ON u.id = c.inviter_uid
		WHERE c.code = $1 AND c.redeemed_at IS NULL AND `+userReferralInviterEligible+`
	)`, code, store.UserReferralLegacyPlanSlug).Scan(&available)
	return available, err
}

func (a *Adapter) CreateUserWithReferral(user *types.User, code string) (int64, error) {
	ctx := context.Background()
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var startsAt time.Time
	err = tx.QueryRow(`SELECT CURRENT_TIMESTAMP
		FROM user_referral_codes c JOIN users u ON u.id = c.inviter_uid
		WHERE c.code = $1 AND c.redeemed_at IS NULL AND `+userReferralInviterEligible+`
		FOR UPDATE OF c`, code, store.UserReferralLegacyPlanSlug).Scan(&startsAt)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, store.ErrUserReferralUnavailable
	}
	if err != nil {
		return 0, err
	}
	rewardPlan, err := loadUserReferralRewardPlan(tx)
	if err != nil {
		return 0, err
	}
	uid, err := insertUser(tx, user)
	if err != nil {
		return 0, err
	}
	// A credit subscription runs for one anchored natural month. The reward
	// follows the same boundary as a paid V1 purchase, so its renewal stacks
	// after the reward window instead of starting a second overlapping period.
	expiresAt := store.ModelCreditMonthlyBoundary(startsAt, 1)
	if _, err := tx.Exec(`UPDATE user_referral_codes SET invitee_uid = $2, redeemed_at = $3, trial_expires_at = $4 WHERE code = $1`, code, uid, startsAt, expiresAt); err != nil {
		return 0, err
	}
	ref := "user-referral:" + fmt.Sprint(uid)
	var entitlementID int64
	if err := tx.QueryRow(`INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at, invite_monthly_units)
		VALUES ($1, $2, 'invite', $3, 'active', $4, $5, $6) RETURNING id`, uid, rewardPlan.id, ref, startsAt, expiresAt, rewardPlan.creditUnits).Scan(&entitlementID); err != nil {
		return 0, err
	}
	if _, _, err := reconcileModelCreditMonthlyPeriod(ctx, tx, uid, startsAt); err != nil {
		return 0, err
	}
	if rewardPlan.includesWorker {
		expiryMode := ""
		if rewardPlan.workerProfile == types.CloudWorkerPackedShared {
			expiryMode = types.CloudWorkerExpiryFollowPlan
		}
		if _, err := tx.Exec(`INSERT INTO cloud_worker_credits(uid, entitlement_id, source_ref, expires_at,
			deployment_profile, billing_mode, retention_days, runtime_plan, expiry_mode, retain_data)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, TRUE)`, uid, entitlementID, ref, expiresAt,
			rewardPlan.workerProfile, rewardPlan.workerBilling, rewardPlan.workerRetentionDays,
			rewardPlan.workerRuntimePlan, types.CloudWorkerExpiryModeOrDefault(expiryMode)); err != nil {
			return 0, err
		}
	}
	return uid, tx.Commit()
}

type userReferralRewardPlan struct {
	id                  int64
	durationDays        int
	creditUnits         int64
	includesWorker      bool
	workerProfile       string
	workerBilling       string
	workerRuntimePlan   string
	workerRetentionDays int
}

// loadUserReferralRewardPlan resolves the public V1 starter package at reward
// time. The entitlement snapshots its credit units, just like a paid order or
// commercial invite, so later catalog edits cannot rewrite a friend's reward.
func loadUserReferralRewardPlan(tx *sql.Tx) (*userReferralRewardPlan, error) {
	plan := &userReferralRewardPlan{}
	var rawBilling, rawProfile, rawRuntime string
	var configuredRetention int
	err := tx.QueryRow(`
		SELECT id, duration_days, model_credit_units, cloud_worker_included,
		       COALESCE(cloud_worker_billing_mode, ''),
		       COALESCE(cloud_worker_deployment_profile, ''),
		       cloud_worker_retention_days,
		       COALESCE(cloud_worker_runtime_plan, '')
		FROM commercial_plans
		WHERE slug = $1 AND state = 0 AND archived_at IS NULL
		  AND sale_state = 'public' AND plan_tier = 1
		  AND duration_days = $2 AND model_credit_units > 0`,
		store.UserReferralPlanSlug, commercialCreditSubscriptionDurationDays).Scan(
		&plan.id, &plan.durationDays, &plan.creditUnits, &plan.includesWorker,
		&rawBilling, &rawProfile, &configuredRetention, &rawRuntime,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("user referral reward plan %s is unavailable", store.UserReferralPlanSlug)
	}
	if err != nil {
		return nil, fmt.Errorf("load user referral reward plan: %w", err)
	}
	if !plan.includesWorker {
		return plan, nil
	}
	billing, valid := types.NormalizeCloudWorkerBilling(rawBilling)
	if !valid {
		return nil, fmt.Errorf("invalid user referral worker billing mode")
	}
	profile, valid := types.NormalizeCloudWorkerProfile(rawProfile)
	if !valid {
		return nil, fmt.Errorf("invalid user referral worker deployment profile")
	}
	runtimePlan, valid := types.NormalizeCloudWorkerRuntimePlan(rawRuntime)
	if !valid {
		return nil, fmt.Errorf("invalid user referral worker runtime plan")
	}
	plan.workerBilling = types.CloudWorkerBillingForProfile(profile, billing)
	plan.workerProfile = profile
	plan.workerRuntimePlan = runtimePlan
	plan.workerRetentionDays = types.CloudWorkerRetentionDays(configuredRetention, plan.durationDays)
	return plan, nil
}

func rewardUserReferral(tx *sql.Tx, order *types.CommercialOrder, tier int, now time.Time) error {
	// Award the first eligible fulfilled purchase. New orders snapshot both
	// the qualifying tier and the monthly allowance used to calculate the reward.
	if order.PlanTierSnapshot != nil {
		tier = *order.PlanTierSnapshot
	}
	if order.Channel != "alipay_page" || order.Kind != types.CommercialOrderKindPlan || order.AmountFen <= 0 || tier < 1 || tier > 3 || order.PlanModelCreditUnits < 10 {
		return nil
	}
	units := order.PlanModelCreditUnits / 10
	var inviter int64
	err := tx.QueryRow(`UPDATE user_referral_codes SET reward_order_no = $2, reward_units = $3
		WHERE invitee_uid = $1 AND reward_order_no IS NULL RETURNING inviter_uid`, order.UID, order.OrderNo, units).Scan(&inviter)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	key := fmt.Sprintf("%s:user-referral:conversion:%d", store.ModelCreditEventGrant, order.UID)
	return grantModelGiftCredit(context.Background(), tx, inviter, key, units, now)
}
