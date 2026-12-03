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

const userReferralTrialDuration = 72 * time.Hour
const userReferralTrialUnits = store.UserReferralTrialCredits * store.ModelCreditUnitsPerCredit

func (a *Adapter) GetUserReferrals(uid int64) (*store.UserReferralStatus, error) {
	rows, err := a.db.Query(`SELECT code, redeemed_at IS NOT NULL, reward_units
		FROM user_referral_codes WHERE inviter_uid = $1 ORDER BY slot`, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	status := &store.UserReferralStatus{Limit: store.UserReferralLimit, Codes: []store.UserReferralCode{}}
	for rows.Next() {
		var code store.UserReferralCode
		var units int64
		if err := rows.Scan(&code.Code, &code.Redeemed, &units); err != nil {
			return nil, err
		}
		code.RewardCredits = float64(units) / float64(store.ModelCreditUnitsPerCredit)
		status.Codes = append(status.Codes, code)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	var trial store.UserReferralTrial
	err = a.db.QueryRow(`SELECT c.trial_expires_at, c.onboarding_claimed_at IS NOT NULL,
		c.onboarding_claimed_at IS NULL AND c.trial_expires_at > CURRENT_TIMESTAMP
		AND BTRIM(u.display_name) <> ''
		FROM user_referral_codes c JOIN users u ON u.id = c.invitee_uid
		WHERE c.invitee_uid = $1`, uid).Scan(&trial.ExpiresAt, &trial.OnboardingClaimed, &trial.OnboardingEligible)
	if err == nil {
		status.Trial = &trial
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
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
	err = tx.QueryRow(`SELECT id FROM users WHERE id = $1 AND state = 0 AND account_type = 'human' FOR UPDATE`, uid).Scan(&owner)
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
		WHERE c.code = $1 AND c.redeemed_at IS NULL AND u.state = 0 AND u.account_type = 'human'
	)`, code).Scan(&available)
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
		WHERE c.code = $1 AND c.redeemed_at IS NULL AND u.state = 0 AND u.account_type = 'human'
		FOR UPDATE OF c`, code).Scan(&startsAt)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, store.ErrUserReferralUnavailable
	}
	if err != nil {
		return 0, err
	}
	uid, err := insertUser(tx, user)
	if err != nil {
		return 0, err
	}
	expiresAt := startsAt.Add(userReferralTrialDuration)
	if _, err := tx.Exec(`UPDATE user_referral_codes SET invitee_uid = $2, redeemed_at = $3, trial_expires_at = $4 WHERE code = $1`, code, uid, startsAt, expiresAt); err != nil {
		return 0, err
	}
	planID, err := ensureUserReferralTrialPlan(tx)
	if err != nil {
		return 0, err
	}
	ref := "user-referral:" + fmt.Sprint(uid)
	var entitlementID int64
	if err := tx.QueryRow(`INSERT INTO commercial_entitlements(uid, plan_id, source, source_ref, state, starts_at, expires_at, invite_monthly_units)
		VALUES ($1, $2, 'invite', $3, 'active', $4, $5, $6) RETURNING id`, uid, planID, ref, startsAt, expiresAt, userReferralTrialUnits).Scan(&entitlementID); err != nil {
		return 0, err
	}
	if _, _, err := reconcileModelCreditMonthlyPeriod(ctx, tx, uid, startsAt); err != nil {
		return 0, err
	}
	if _, err := tx.Exec(`INSERT INTO cloud_worker_credits(uid, entitlement_id, source_ref, expires_at,
		deployment_profile, billing_mode, retention_days, runtime_plan, expiry_mode)
		VALUES ($1, $2, $3, $4, $5, $6, 3, $7, $8)`, uid, entitlementID, ref, expiresAt,
		types.CloudWorkerPackedShared, types.CloudWorkerMonthly, types.CloudWorkerRuntimeLight, types.CloudWorkerExpiryFollowPlan); err != nil {
		return 0, err
	}
	return uid, tx.Commit()
}

func ensureUserReferralTrialPlan(tx *sql.Tx) (int64, error) {
	var id int64
	err := tx.QueryRow(`SELECT id FROM commercial_plans WHERE slug = $1 AND state = 0 AND archived_at IS NULL
		AND price_fen = 0 AND sale_state = 'hidden' AND plan_tier = 0 AND duration_days = 3`, store.UserReferralPlanSlug).Scan(&id)
	if !errors.Is(err, sql.ErrNoRows) {
		return id, err
	}
	// Install the internal catalog row when the first invitation is redeemed.
	if _, err := tx.Exec(`INSERT INTO commercial_plans(slug, name, duration_days, sale_state, plan_tier, model_credit_units,
		cloud_worker_included, cloud_worker_deployment_profile, cloud_worker_runtime_plan)
		VALUES ($1, 'V0 · 邀请', 3, 'hidden', 0, $2, TRUE, $3, $4) ON CONFLICT (slug) DO NOTHING`,
		store.UserReferralPlanSlug, userReferralTrialUnits, types.CloudWorkerPackedShared, types.CloudWorkerRuntimeLight); err != nil {
		return 0, err
	}
	err = tx.QueryRow(`SELECT id FROM commercial_plans WHERE slug = $1 AND state = 0 AND archived_at IS NULL
		AND price_fen = 0 AND sale_state = 'hidden' AND plan_tier = 0 AND duration_days = 3`, store.UserReferralPlanSlug).Scan(&id)
	return id, err
}

func (a *Adapter) ClaimUserReferralOnboarding(uid int64) error {
	ctx := context.Background()
	tx, err := a.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	// Payment fulfillment takes the buyer's account lock before recording conversion.
	if _, exists, err := readModelCreditAccountForUpdate(ctx, tx, uid); err != nil {
		return err
	} else if !exists {
		return store.ErrUserReferralOnboarding
	}
	var claimed bool
	var eligible bool
	var now time.Time
	err = tx.QueryRow(`SELECT c.onboarding_claimed_at IS NOT NULL,
		c.trial_expires_at > CURRENT_TIMESTAMP AND BTRIM(u.display_name) <> '', CURRENT_TIMESTAMP
		FROM user_referral_codes c JOIN users u ON u.id = c.invitee_uid
		WHERE c.invitee_uid = $1 FOR UPDATE OF c`, uid).Scan(&claimed, &eligible, &now)
	if errors.Is(err, sql.ErrNoRows) {
		return store.ErrUserReferralOnboarding
	}
	if err != nil {
		return err
	}
	if claimed {
		return nil
	}
	if !eligible {
		return store.ErrUserReferralOnboarding
	}
	key := fmt.Sprintf("%s:user-referral:onboarding:%d", store.ModelCreditEventGrant, uid)
	if err := grantModelGiftCredit(ctx, tx, uid, key, store.UserReferralOnboardingCredits*store.ModelCreditUnitsPerCredit, now); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE user_referral_codes SET onboarding_claimed_at = $2 WHERE invitee_uid = $1`, uid, now); err != nil {
		return err
	}
	return tx.Commit()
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
