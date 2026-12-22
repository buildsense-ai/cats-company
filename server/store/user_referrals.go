package store

import (
	"errors"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

const (
	UserReferralLimit = 5
	// UserReferralPlanSlug is the public V1 starter package granted to an
	// invited friend for one natural month.
	UserReferralPlanSlug = "catsco-credit-v1-monthly"
	// UserReferralLegacyPlanSlug is the retired 3-day V0 trial. Keep it for
	// existing rows and for accounts that must still finish a paid purchase
	// before they can share referral codes.
	UserReferralLegacyPlanSlug = "catsco-v0-referral"
)

var (
	ErrUserReferralUnavailable = errors.New("invalid or unavailable referral code")
	ErrUserReferralLimit       = errors.New("referral code limit reached")
	ErrUserReferralOnboarding  = errors.New("onboarding reward is unavailable")
)

type UserReferralCode struct {
	Code          string  `json:"code"`
	Redeemed      bool    `json:"redeemed"`
	RewardCredits float64 `json:"reward_credits,omitempty"`
}

type UserReferralTrial struct {
	ExpiresAt          time.Time `json:"expires_at"`
	OnboardingClaimed  bool      `json:"onboarding_claimed"`
	OnboardingEligible bool      `json:"onboarding_eligible"`
}

type UserReferralStatus struct {
	CanInvite bool               `json:"can_invite"`
	Limit     int                `json:"limit"`
	Codes     []UserReferralCode `json:"codes"`
	Trial     *UserReferralTrial `json:"trial,omitempty"`
}

type UserReferralStore interface {
	GetUserReferrals(uid int64) (*UserReferralStatus, error)
	CreateUserReferralCode(uid int64) error
	UserReferralCodeExists(code string) (bool, error)
	CreateUserWithReferral(user *types.User, code string) (int64, error)
}
