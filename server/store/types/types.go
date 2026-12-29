// Package types defines core data types for Cats Company.
package types

import (
	"strings"
	"time"
)

// AccountType distinguishes human users from bots/services internally.
type AccountType string

const (
	AccountHuman   AccountType = "human"
	AccountBot     AccountType = "bot"
	AccountService AccountType = "service"
)

// User represents a registered user in the system.
type User struct {
	ID          int64       `json:"id"`
	Username    string      `json:"username"`
	Email       string      `json:"email,omitempty"`
	Phone       string      `json:"phone,omitempty"`
	DisplayName string      `json:"display_name"`
	AvatarURL   string      `json:"avatar_url,omitempty"`
	AccountType AccountType `json:"-"`             // internal only, never exposed to other users
	BotDisclose bool        `json:"bot,omitempty"` // if true, disclose bot identity to other users
	PassHash    []byte      `json:"-"`
	State       int         `json:"state"`
	CreatedAt   time.Time   `json:"created_at"`
	UpdatedAt   time.Time   `json:"updated_at"`
}

// PushSubscription stores the Web Push credentials for one browser endpoint.
type PushSubscription struct {
	ID             int64     `json:"id"`
	UID            int64     `json:"uid"`
	Endpoint       string    `json:"endpoint"`
	P256DH         string    `json:"p256dh"`
	Auth           string    `json:"auth"`
	RegistrationID string    `json:"registration_id"`
	CreatedAt      time.Time `json:"created_at"`
	UpdatedAt      time.Time `json:"updated_at"`
}

// AuthService represents a trusted internal service which can verify CatsCo
// user tokens through the account center.
type AuthService struct {
	ID          int64      `json:"id"`
	Slug        string     `json:"slug"`
	Name        string     `json:"name"`
	TokenPrefix string     `json:"token_prefix,omitempty"`
	TokenHash   string     `json:"-"`
	Scopes      []string   `json:"scopes,omitempty"`
	State       int        `json:"state"`
	LastUsedAt  *time.Time `json:"last_used_at,omitempty"`
	CreatedAt   time.Time  `json:"created_at"`
	UpdatedAt   time.Time  `json:"updated_at"`
}

// CommercialPlan describes an operator-managed relay package. It is the
// commercial source record; relay-admin/Bifrost remain the execution layer.
type CommercialPlan struct {
	CloudWorkerBillingMode string `json:"cloud_worker_billing_mode,omitempty"`
	// CloudWorkerDeploymentProfile decides which fleet the provisioning credit
	// minted by this plan buys: private_nat/public_ip spin up a dedicated ECS
	// instance, packed_shared places the worker inside the shared container
	// cluster. Empty falls back to the column default (private_nat).
	CloudWorkerDeploymentProfile string `json:"cloud_worker_deployment_profile,omitempty"`
	// CloudWorkerRetentionDays overrides how long a worker's data survives
	// package expiry (0 = derive from DurationDays: ≤7d→3, longer→7).
	CloudWorkerRetentionDays int `json:"cloud_worker_retention_days,omitempty"`
	// CloudWorkerIncluded says whether this package buys a cloud worker at all.
	// It replaces the slug allow-list that used to gate fulfilment, so a new
	// package needs a data change rather than a code change.
	CloudWorkerIncluded bool `json:"cloud_worker_included"`
	// PlanTier is the package's rung on the upgrade ladder (ordinal, never
	// displayed). 0 means "not on the ladder": free, internal and legacy
	// packages. The public catalog does expose it — it describes the buyer's own
	// upgrade path and carries no pricing information.
	PlanTier int `json:"plan_tier"`
	// CloudWorkerRuntimePlan is the shared-fleet slot size this package buys
	// (light/standard/pro/heavy). Empty means "the fleet default".
	CloudWorkerRuntimePlan string `json:"cloud_worker_runtime_plan,omitempty"`
	// ModelCreditUnits is how much paid model credit this package sells, in
	// integer micro-credit units (1 credit = 1_000_000 units). 0 keeps the
	// package on the legacy CNY/token budget path and mints no ledger credit,
	// so the two products can be sold side by side without touching the
	// existing plans.
	ModelCreditUnits int64   `json:"model_credit_units,omitempty"`
	ID               int64   `json:"id"`
	Slug             string  `json:"slug"`
	Name             string  `json:"name"`
	Description      string  `json:"description,omitempty"`
	PriceFen         int64   `json:"price_fen"`
	Currency         string  `json:"currency"`
	SaleState        string  `json:"sale_state"`
	PurchaseLimit    int     `json:"purchase_limit"`
	MonthlyBudget    float64 `json:"monthly_budget_cny,omitempty"`
	// RealCostCNY is the real upstream cost budget behind this plan's points.
	// Quota conversion uses points / real_cost_cny when set; 0 keeps the
	// built-in official anchor (or the relay default for custom plans).
	RealCostCNY  float64            `json:"real_cost_cny,omitempty"`
	ModelBudgets map[string]float64 `json:"model_budgets,omitempty"`
	// InternalQuotaTokens is an operator-only SOL-equivalent capacity reference.
	// Relay enforcement continues to use the CNY budgets above.
	InternalQuotaTokens int64 `json:"internal_quota_tokens,omitempty"`
	// TokenQuota is the enforced per-period token allowance (Bifrost
	// token_max_limit). 0 keeps the relay's legacy CNY-only behaviour.
	TokenQuota int64 `json:"token_quota,omitempty"`
	// TokenQuotaDuration is "1w" or "1M"; empty derives it from DurationDays.
	TokenQuotaDuration string `json:"token_quota_duration,omitempty"`
	DurationDays       int    `json:"duration_days"`
	State              int    `json:"state"`
	SortOrder          int    `json:"sort_order"`
	// AutoUpdateModels controls whether the startup reconcile may add newly
	// onboarded relay models to this plan. It defaults to true; plans that sell
	// a fixed model set turn it off. A retired model is removed either way,
	// because leaving it would advertise a model the relay refuses.
	AutoUpdateModels bool      `json:"auto_update_models"`
	CreatedAt        time.Time `json:"created_at"`
	UpdatedAt        time.Time `json:"updated_at"`
}

// CommercialOrder is an immutable purchase snapshot plus its payment and
// fulfillment state. Provider secrets and raw callback bodies are never stored.
type CommercialOrder struct {
	ID      int64  `json:"id"`
	OrderNo string `json:"order_no"`
	UID     int64  `json:"uid"`
	PlanID  int64  `json:"plan_id"`
	// Kind is "plan" for a package and "credit_topup" for a standalone credit
	// purchase. A top-up carries plan_id = 0: there is no product row, and the
	// amount plus the unit snapshot on the order are the whole contract.
	Kind              string             `json:"kind,omitempty"`
	PlanSlug          string             `json:"plan_slug"`
	PlanName          string             `json:"plan_name"`
	PlanDescription   string             `json:"plan_description,omitempty"`
	PlanDurationDays  int                `json:"plan_duration_days"`
	PlanMonthlyBudget float64            `json:"plan_monthly_budget_cny,omitempty"`
	PlanModelBudgets  map[string]float64 `json:"plan_model_budgets,omitempty"`
	AmountFen         int64              `json:"amount_fen"`
	Currency          string             `json:"currency"`
	Channel           string             `json:"channel"`
	Status            string             `json:"status"`
	ProviderTradeNo   string             `json:"provider_trade_no,omitempty"`
	CheckoutURL       string             `json:"checkout_url,omitempty"`
	ClientRequestID   string             `json:"-"`
	ExpiresAt         *time.Time         `json:"expires_at,omitempty"`
	PaidAt            *time.Time         `json:"paid_at,omitempty"`
	FulfilledAt       *time.Time         `json:"fulfilled_at,omitempty"`
	ClosedAt          *time.Time         `json:"closed_at,omitempty"`
	RefundRequestNo   string             `json:"refund_request_no,omitempty"`
	RefundedAt        *time.Time         `json:"refunded_at,omitempty"`
	LastError         string             `json:"-"`
	CreatedAt         time.Time          `json:"created_at"`
	UpdatedAt         time.Time          `json:"updated_at"`
	// PlanIncludesWorker is filled in by fulfilment from the plan row. It is
	// deliberately not a column: it is a one-shot signal for the post-commit
	// hooks (renew/ensure) and must not be read back as a historic fact, since
	// the plan can be edited after an order is fulfilled.
	PlanIncludesWorker bool `json:"-"`
	// PlanModelCreditUnits snapshots how much paid model credit the order buys.
	// It is the amount fulfilment grants and the only amount a refund may
	// reverse, so editing the plan afterwards cannot change a sold order.
	PlanModelCreditUnits int64 `json:"plan_model_credit_units,omitempty"`
	// PlanTierSnapshot is nil for orders created before tier snapshots.
	PlanTierSnapshot *int `json:"-"`
}

// CommercialOrderKindPlan is the historical product: a commercial package.
const CommercialOrderKindPlan = "plan"

// CommercialOrderKindCreditTopup sells spendable model credit for money. It is
// deliberately not a subscription: no plan row, no trial, no machine, and no
// change to the package window the buyer already holds.
const CommercialOrderKindCreditTopup = "credit_topup"

// CommercialPaymentConfirmation is the normalized, verified result emitted by
// a payment provider. PayloadHash is retained for audit without storing PII.
type CommercialPaymentConfirmation struct {
	Channel         string
	EventID         string
	ProviderTradeNo string
	AmountFen       int64
	Currency        string
	PaidAt          time.Time
	PayloadHash     string
}

// CommercialRefundConfirmation is the normalized result of a provider-side
// full refund. The request identifier is deterministic so retries remain
// idempotent when the provider succeeds but the local transaction is retried.
type CommercialRefundConfirmation struct {
	Channel         string
	EventID         string
	ProviderTradeNo string
	RefundRequestNo string
	AmountFen       int64
	Currency        string
	RefundedAt      time.Time
	PayloadHash     string
}

// CommercialPaymentEvent is the operator-safe payment callback audit record.
// Raw callback payloads and payment credentials are intentionally excluded.
type CommercialPaymentEvent struct {
	ID              int64     `json:"id"`
	Channel         string    `json:"channel"`
	EventID         string    `json:"event_id"`
	OrderNo         string    `json:"order_no"`
	ProviderTradeNo string    `json:"provider_trade_no,omitempty"`
	EventType       string    `json:"event_type"`
	Status          string    `json:"status"`
	ErrorMessage    string    `json:"error_message,omitempty"`
	CreatedAt       time.Time `json:"created_at"`
}

// CommercialManagedRelayBudget records model budgets that CatsCompany owns.
// Expiry reconciliation only removes entries present in this table.
type CommercialManagedRelayBudget struct {
	UID           int64     `json:"uid"`
	Model         string    `json:"model"`
	Provider      string    `json:"provider"`
	AllowedModels []string  `json:"allowed_models"`
	MaxLimit      float64   `json:"max_limit"`
	ResetDuration string    `json:"reset_duration"`
	UpdatedAt     time.Time `json:"updated_at"`
}

// CommercialInviteDefaultCreditUnits is the gift amount a credit invite hands out
// when the operator does not choose one: 20 credit, in integer micro-credit units
// (1 credit = 1_000_000). It is deliberately independent of the bound plan's
// monthly allowance, so a V3 invite is not a 22,500-credit giveaway.
const CommercialInviteDefaultCreditUnits int64 = 20 * 1000 * 1000

// CommercialInviteCode grants a plan entitlement when redeemed by a user.
type CommercialInviteCode struct {
	CloudWorkerBillingMode string  `json:"cloud_worker_billing_mode"`
	CreateOnly             bool    `json:"-"`
	ID                     int64   `json:"id"`
	Code                   string  `json:"code"`
	PlanID                 int64   `json:"plan_id"`
	PlanSlug               string  `json:"plan_slug,omitempty"`
	PlanName               string  `json:"plan_name,omitempty"`
	MaxRedemptions         int     `json:"max_redemptions"`
	RedeemedCount          int     `json:"redeemed_count"`
	RedeemerUIDs           []int64 `json:"redeemer_uids"`
	CloudWorkerCredits     int     `json:"cloud_worker_credits"`
	// CloudWorkerCreditsInherit says the caller did not choose a credit count,
	// so the store should derive it from the bound plan (see
	// CreateCommercialInviteCode). It is not serialized: on the wire an absent
	// `cloud_worker_credits` already means "inherit", while an explicit 0 means
	// "token-only invite" and must stay a deliberate choice.
	CloudWorkerCreditsInherit bool       `json:"-"`
	CloudWorkerProfile        string     `json:"cloud_worker_profile"`
	State                     int        `json:"state"`
	ExpiresAt                 *time.Time `json:"expires_at,omitempty"`
	Note                      string     `json:"note,omitempty"`
	CreatedByUID              int64      `json:"created_by_uid,omitempty"`
	CreatedAt                 time.Time  `json:"created_at"`
	UpdatedAt                 time.Time  `json:"updated_at"`
	// ModelCreditUnits is the invite's own gift amount, in integer micro-credit
	// units (1 credit = 1_000_000). It is deliberately independent of the bound
	// plan's monthly allowance: a V3 invite hands out 20 credit, not 22,500.
	// 0 keeps the invite on the legacy CNY/token path and grants no credit, so
	// existing invites and their redeeming users are never migrated into the
	// credit ledger.
	ModelCreditUnits int64 `json:"model_credit_units,omitempty"`
	// ModelCreditUnitsInherit says the caller did not choose the gift amount, so
	// the store derives it from the bound plan: a credit package's invite hands
	// out the default 20-credit gift, a legacy package's invite hands out none.
	// Not serialized, for the same reason as CloudWorkerCreditsInherit: an absent
	// field means "inherit", an explicit 0 means "no credit".
	ModelCreditUnitsInherit bool `json:"-"`
}

// CommercialEntitlement is a user's active or historical package assignment.
type CommercialEntitlement struct {
	ID        int64      `json:"id"`
	UID       int64      `json:"uid"`
	PlanID    int64      `json:"plan_id"`
	PlanSlug  string     `json:"plan_slug,omitempty"`
	PlanName  string     `json:"plan_name,omitempty"`
	Source    string     `json:"source"`
	SourceRef string     `json:"source_ref,omitempty"`
	State     string     `json:"state"`
	StartsAt  time.Time  `json:"starts_at"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
	// InviteMonthlyExpiresAt is the separately audited first-term deadline for
	// a historical invite. ExpiresAt remains the deadline for the original access.
	InviteMonthlyExpiresAt *time.Time `json:"invite_monthly_expires_at,omitempty"`
	// PeriodAnchorAt is populated by the operations snapshot for credit renewals.
	PeriodAnchorAt *time.Time `json:"period_anchor_at,omitempty"`
	CreatedAt      time.Time  `json:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at"`
}

// CommercialQuotaGrant is an operator/audit-friendly grant source. The grant
// may later be synced to relay-admin/Bifrost model budgets.
type CommercialQuotaGrant struct {
	ID            int64      `json:"id"`
	UID           int64      `json:"uid"`
	PlanID        int64      `json:"plan_id,omitempty"`
	InviteCodeID  int64      `json:"invite_code_id,omitempty"`
	GrantType     string     `json:"grant_type"`
	SourceRef     string     `json:"source_ref,omitempty"`
	Model         string     `json:"model"`
	AmountCNY     float64    `json:"amount_cny"`
	ResetDuration string     `json:"reset_duration"`
	EffectiveAt   time.Time  `json:"effective_at"`
	ExpiresAt     *time.Time `json:"expires_at,omitempty"`
	RevokedAt     *time.Time `json:"revoked_at,omitempty"`
	Note          string     `json:"note,omitempty"`
	OperatorUID   int64      `json:"operator_uid,omitempty"`
	CreatedAt     time.Time  `json:"created_at"`
}

// CommercialAccountAdjustment is an idempotent operator mutation against a
// user's commercial package or shared quota pool. AmountCNY is always positive;
// Action determines whether it is credited or debited.
type CommercialAccountAdjustment struct {
	// OperationsIntent opts only the actions endpoint into finite internal and
	// legacy renewal. Payment and automatic renewal keep their existing rules.
	OperationsIntent bool
	DurationDays     int
	UID              int64
	Action           string
	AmountCNY        float64
	PlanID           int64
	ExpectedTotalCNY *float64
	// ExpectedExpiresAt guards renewal extensions against a concurrent change
	// of the current package expiry between preview and apply.
	ExpectedExpiresAt *time.Time
	// ResetCycle pairs a renewal extension with a cycle reset when set.
	ResetCycle  bool
	OperationID string
	Note        string
	EffectiveAt time.Time
}

type CommercialAccountAdjustmentResult struct {
	Action           string  `json:"action"`
	OperationID      string  `json:"operation_id"`
	Applied          bool    `json:"applied"`
	PreviousTotalCNY float64 `json:"previous_total_cny"`
	// NextTotalCNY is the currently effective total; a renewal extension
	// already includes the new period's quota even though it starts at the
	// old expiry (future periods already paid for are not accumulated here).
	NextTotalCNY   float64    `json:"next_total_cny"`
	CycleStartedAt *time.Time `json:"cycle_started_at,omitempty"`
	ExpiresAt      *time.Time `json:"expires_at,omitempty"`
}

type CommercialAdjustmentError struct {
	Code    string
	Message string
}

func (e *CommercialAdjustmentError) Error() string {
	if e == nil {
		return "commercial adjustment failed"
	}
	return e.Message
}

// CommercialLedgerEntry records quota mutations independently from model
// provider usage. Usage deduction still comes from relay-admin/Bifrost.
type CommercialLedgerEntry struct {
	ID         int64     `json:"id"`
	UID        int64     `json:"uid"`
	Model      string    `json:"model"`
	AmountCNY  float64   `json:"amount_cny"`
	EntryType  string    `json:"entry_type"`
	SourceType string    `json:"source_type"`
	SourceID   int64     `json:"source_id,omitempty"`
	Note       string    `json:"note,omitempty"`
	CreatedAt  time.Time `json:"created_at"`
}

// CommercialOperatorEvent records privileged commercial operations without
// retaining request bodies or payment credentials.
type CommercialOperatorEvent struct {
	ID         int64     `json:"id"`
	Service    string    `json:"service"`
	Action     string    `json:"action"`
	TargetType string    `json:"target_type"`
	TargetRef  string    `json:"target_ref,omitempty"`
	StatusCode int       `json:"status_code"`
	CreatedAt  time.Time `json:"created_at"`
}

// CommercialOperationsOverview is the compact internal control-plane view.
// Aggregate counts are produced in one database query to keep dashboard reads
// inexpensive even as order and ledger history grows.
type CommercialOperationsOverview struct {
	GeneratedAt                time.Time                  `json:"generated_at"`
	PlansTotal                 int64                      `json:"plans_total"`
	PlansOnSale                int64                      `json:"plans_on_sale"`
	InvitesActive              int64                      `json:"invites_active"`
	InviteRedemptions          int64                      `json:"invite_redemptions"`
	InviteRedemptionsRemaining int64                      `json:"invite_redemptions_remaining"`
	OrdersTotal                int64                      `json:"orders_total"`
	OrdersByStatus             map[string]int64           `json:"orders_by_status"`
	RevenueMonthFen            int64                      `json:"revenue_month_fen"`
	ActiveEntitlements         int64                      `json:"active_entitlements"`
	EntitlementsExpiring7D     int64                      `json:"entitlements_expiring_7d"`
	ActiveGrants               int64                      `json:"active_grants"`
	ManagedUsers               int64                      `json:"managed_users"`
	RejectedPaymentEvents24H   int64                      `json:"rejected_payment_events_24h"`
	RecentPaymentEvents        []*CommercialPaymentEvent  `json:"recent_payment_events,omitempty"`
	RecentEntitlements         []*CommercialEntitlement   `json:"recent_entitlements,omitempty"`
	RecentOperatorEvents       []*CommercialOperatorEvent `json:"recent_operator_events,omitempty"`
}

// CloudWorkerPackageTerm is the package that actually grants this owner a
// machine, which is not necessarily the package that governs models and quota.
//
// The two can differ in both directions: an invite can hand out machine credits
// against a token-only plan, and a paid token package can outrank the machine
// package in the "primary" ordering. ExpiresAt nil means the machine term is
// genuinely perpetual — never "unknown" — and the field is always serialized so
// a caller can tell a perpetual package from a missing one (the whole object is
// null) and from an older backend that does not report the field at all.
type CloudWorkerPackageTerm struct {
	EntitlementID int64      `json:"entitlement_id"`
	PlanID        int64      `json:"plan_id"`
	ExpiresAt     *time.Time `json:"expires_at"`
	RetentionDays int        `json:"retention_days"`
}

// CommercialSummary is the user/admin view of commercial relay allocation.
type CommercialSummary struct {
	// CloudWorkerPackageTerm is the machine-granting package this account holds
	// right now; nil means it holds none. It is deliberately not omitempty: an
	// explicit null is what tells a caller "no machine package", while a missing
	// field means the backend predates this contract.
	CloudWorkerPackageTerm *CloudWorkerPackageTerm  `json:"cloud_worker_package_term"`
	CurrentEntitlement     *CommercialEntitlement   `json:"current_entitlement,omitempty"`
	UID                    int64                    `json:"uid"`
	Plans                  []*CommercialPlan        `json:"plans,omitempty"`
	Entitlements           []*CommercialEntitlement `json:"entitlements,omitempty"`
	Grants                 []*CommercialQuotaGrant  `json:"grants,omitempty"`
	Ledger                 []*CommercialLedgerEntry `json:"ledger,omitempty"`
	TotalsByModel          map[string]float64       `json:"totals_by_model,omitempty"`
	TotalCNY               float64                  `json:"total_cny"`
	// TokenQuota is the active package's enforced token allowance; 0 means
	// the account is limited only by CNY budgets.
	TokenQuota         int64  `json:"token_quota,omitempty"`
	TokenQuotaDuration string `json:"token_quota_duration,omitempty"`
}

const (
	GPT62Sol  = "gpt-6.2-sol"
	MiniMaxM4 = "MiniMax-M4"
)

// RestrictedLegacyModel identifies models limited to the three older plans.
func RestrictedLegacyModel(model string) string {
	switch strings.ToLower(strings.TrimSpace(model)) {
	case GPT62Sol:
		return GPT62Sol
	case "minimax-m4":
		return MiniMaxM4
	default:
		return ""
	}
}

func IsGPT62Sol(model string) bool {
	return strings.EqualFold(strings.TrimSpace(model), GPT62Sol)
}

func GPT62SolLegacyPlan(slug string) bool {
	switch slug {
	case "catsco-personal", "catsco-pro", "catsco-internal-all-models-50k":
		return true
	default:
		return false
	}
}

func GPT62SolInternalOnly(sellable, internal []string, known bool) bool {
	return RestrictedLegacyModelInternalOnly(GPT62Sol, sellable, internal, known)
}

func RestrictedLegacyModelInternalOnly(target string, sellable, internal []string, known bool) bool {
	if target = RestrictedLegacyModel(target); !known || target == "" {
		return false
	}
	for _, model := range sellable {
		if RestrictedLegacyModel(model) == target {
			return false
		}
	}
	for _, model := range internal {
		if model == target {
			return true
		}
	}
	return false
}

// CommercialRelayBaselineCandidate is one active legacy baseline entitlement
// together with the data needed to decide whether it was really a custom
// pre-migration pool or a Free pool that the Relay seed classifier
// misclassified. Budgets holds the active grants created from that baseline.
type CommercialRelayBaselineCandidate struct {
	UID           int64
	PlanID        int64
	PlanSlug      string
	SourceRef     string
	StartsAt      time.Time
	UserCreatedAt time.Time
	Budgets       map[string]float64
	PaidActive    int
	ManualGrants  int
}

// CloudWorkerLifecycle tracks monthly package expiry and delayed deletion.
type CloudWorkerLifecycle struct {
	BillingMode       string
	ConversionPending bool
	BillingAction     string
	// BillingActionStartedAt is when the in-flight billing action was claimed.
	// A claim older than the store's stale window may be reconciled or replaced,
	// so readers must not treat BillingAction alone as "still running".
	BillingActionStartedAt time.Time
	ID                     int64
	WorkerUID              int64
	OwnerUID               int64
	TenantName             string
	PackageExpiresAt       time.Time
	DeleteAfter            time.Time
	// RetentionDays is the window this row was created with; a renewal must
	// reuse it instead of falling back to the global default.
	RetentionDays int
	State         string
	// ExpiryMode is what this row's expiry follows: legacy (historical rows),
	// fixed (its own window), follow_plan (the active primary package, which may
	// itself be perpetual) or permanent (no deadline at all). A row whose
	// PackageExpiresAt/DeleteAfter are NULL is permanently open; readers get the
	// zero time rather than a magic far-future date.
	ExpiryMode string `json:"expiry_mode,omitempty"`
	// RetainData is the durable "keep this environment" fact (approved credit
	// rules 2026-11-09, P1-2): a worker bought with paid model credit keeps its
	// environment, files and history after the paid window ends — expiry may
	// pause the machine, but nothing may purge it. It is deliberately NOT
	// derived from ExpiryMode: a legacy shared package also uses follow_plan,
	// and legacy rows keep their plan's retention window. Only an explicit
	// user/admin deletion stamps a deadline for a retained row.
	RetainData bool `json:"retain_data,omitempty"`
	// SyncPending reports that the database already holds a newer term than the
	// provider does. Background sync must bring the provider in line before the
	// expiry sweeper may destroy the container, so it is also the flag that
	// blocks an automatic delete claim.
	SyncPending bool `json:"sync_pending,omitempty"`
}

// CloudWorkerQueuedCredit is one paid credit waiting for shared-fleet capacity.
//
// A pooled tier has a fixed number of tenants per node, so a burst of purchases
// can legitimately arrive while every slot is taken. The buyer already paid and
// asked for a machine, so the request has to survive the wait; dropping it back
// to a generic "available" credit would either lose the request (the buyer never
// clicks again) or mint an unwanted worker for a credit they deliberately left
// unspent.
type CloudWorkerQueuedCredit struct {
	UID      int64
	Tier     string
	QueuedAt time.Time
}

// Cloud worker renewal outcome statuses reported by RenewForOwner.
const (
	CloudWorkerRenewApplied    = "applied"
	CloudWorkerRenewFailed     = "failed"
	CloudWorkerRenewUnchanged  = "unchanged"
	CloudWorkerRenewNotCovered = "not_covered"
)

// CloudWorkerRenewOutcome is the result of one cloud worker instance during
// an owner renewal event; the internal auto-renew console mirrors every
// outcome into its run log so bound instances stay visible next to the
// package extension that paid for them.
type CloudWorkerRenewOutcome struct {
	TenantName string
	Status     string // One of the CloudWorkerRenew statuses above.
	Message    string
	ExpiresAt  *time.Time
}

// CloudWorkerRenewReport is the per-owner summary returned by the renewal
// hook (no outcomes means the owner has no platform-managed worker).
type CloudWorkerRenewReport struct {
	Outcomes []CloudWorkerRenewOutcome
}

// CloudWorkerAdminRecord is the read-only operator view of a cloud worker.
// It deliberately contains no credentials or runtime secrets. Database
// adapters expose this narrow projection to the internal commercial-ops
// dashboard so the public user control plane does not need an admin query.
type CloudWorkerAdminRecord struct {
	ECSCoverageWarning string
	WorkerUID          int64
	OwnerUID           int64
	OwnerUsername      string
	OwnerDisplayName   string
	Username           string
	DisplayName        string
	TenantName         string
	BotState           int
	BotEnabled         bool
	Visibility         string
	LifecycleState     string
	PackageExpiresAt   *time.Time
	DeleteAfter        *time.Time
	LifecycleLastError string
	// ExpiryMode / SyncPending surface the term the lifecycle row follows and
	// whether the provider still has to be reconciled with it. A record that is
	// still provisioning takes its mode from the durable action's preview,
	// because the lifecycle row does not exist yet.
	ExpiryMode      string
	SyncPending     bool
	CreditState     string
	CreditSourceRef string
	CreditExpiresAt *time.Time
	Provider        string
	RegionID        string
	ProjectID       string
	AZName          string
	InstanceID      string
	InstanceName    string
	PrivateIP       string
	PublicIP        string
	ManagementMode  string
	LifecycleMode   string
	BindingSource   string
	BindingStatus   string
	LastVerifiedAt  *time.Time
	// Operation* / WorkerStatus / RuntimePlan / PlannedExpiresAt describe an
	// active durable commercial operator action that is currently provisioning
	// this worker. They are only populated when the record's username is the
	// exact per-operation bot identity, never by owner.
	OperationID      string
	OperationStatus  string
	WorkerStatus     string
	RuntimePlan      string
	PlannedExpiresAt *time.Time
}

// CloudWorkerBindingRecord describes a manually imported provider instance.
// It intentionally carries no credentials and defaults to external lifecycle
// management so imported machines cannot enter the platform destroy/renew
// workers by accident.
type CloudWorkerBindingRecord struct {
	WorkerUID      *int64
	OwnerUID       *int64
	TenantName     string
	Provider       string
	RegionID       string
	ProjectID      string
	AZName         string
	InstanceID     string
	InstanceName   string
	PublicIP       string
	ManagementMode string
	LifecycleMode  string
	Source         string
	Status         string
	LastVerifiedAt *time.Time
}

// FriendStatus represents the state of a friend relationship.
type FriendStatus string

const (
	FriendPending  FriendStatus = "pending"
	FriendAccepted FriendStatus = "accepted"
	FriendRejected FriendStatus = "rejected"
	FriendBlocked  FriendStatus = "blocked"
)

// FriendRequest represents a friend relationship between two users.
type FriendRequest struct {
	ID           int64        `json:"id"`
	FromUserID   int64        `json:"from_user_id"`
	ToUserID     int64        `json:"to_user_id"`
	FromUsername string       `json:"from_username,omitempty"`
	DisplayName  string       `json:"display_name,omitempty"`
	Status       FriendStatus `json:"status"`
	Message      string       `json:"message,omitempty"`
	CreatedAt    time.Time    `json:"created_at"`
	UpdatedAt    time.Time    `json:"updated_at"`
}

// Topic represents a chat topic (conversation).
type Topic struct {
	ID        string    `json:"id"`
	Type      string    `json:"type"` // "p2p", "group"
	Name      string    `json:"name,omitempty"`
	CreatedAt time.Time `json:"created_at"`
}

// Message represents a chat message.
type Message struct {
	ID            int64                  `json:"id"`
	ReplyTo       int64                  `json:"reply_to,omitempty"`
	TopicID       string                 `json:"topic_id"`
	FromUID       int64                  `json:"from_uid"`
	Content       string                 `json:"content,omitempty"`
	ContentBlocks []ContentBlock         `json:"content_blocks,omitempty"`
	Metadata      map[string]interface{} `json:"metadata,omitempty"`
	MsgType       string                 `json:"msg_type"` // "text", "image", "voice", "file"
	Mode          string                 `json:"mode,omitempty"`
	Role          string                 `json:"role,omitempty"`
	CreatedAt     time.Time              `json:"created_at"`
}

// ContentBlock represents a block of content in code mode.
type ContentBlock struct {
	Type      string                 `json:"type"`
	Text      string                 `json:"text,omitempty"`
	Thinking  string                 `json:"thinking,omitempty"`
	Payload   map[string]interface{} `json:"payload,omitempty"`
	ID        string                 `json:"id,omitempty"`
	Name      string                 `json:"name,omitempty"`
	Input     map[string]interface{} `json:"input,omitempty"`
	ToolUseID string                 `json:"tool_use_id,omitempty"`
	Content   string                 `json:"content,omitempty"`
	IsError   bool                   `json:"is_error,omitempty"`
}

// ConversationSummary is the lightweight chat-list payload for a topic.
type ConversationSummary struct {
	ID                 string                  `json:"id"`
	Name               string                  `json:"name"`
	Preview            string                  `json:"preview,omitempty"`
	IsGroup            bool                    `json:"is_group"`
	GroupID            int64                   `json:"group_id,omitempty"`
	FriendID           int64                   `json:"friend_id,omitempty"`
	AvatarURL          string                  `json:"avatar_url,omitempty"`
	IsBot              bool                    `json:"is_bot,omitempty"`
	HasBot             bool                    `json:"has_bot,omitempty"`
	IsAgentTask        bool                    `json:"is_agent_task,omitempty"`
	MemberCount        int                     `json:"member_count,omitempty"`
	AgentIDs           []int64                 `json:"agent_ids,omitempty"`
	IsOnline           bool                    `json:"is_online,omitempty"`
	LastTime           *time.Time              `json:"last_time,omitempty"`
	LatestSeq          int64                   `json:"latest_seq,omitempty"`
	ProjectID          int64                   `json:"project_id,omitempty"`
	ProjectName        string                  `json:"project_name,omitempty"`
	TaskStatus         *ConversationTaskStatus `json:"task_status,omitempty"`
	NotificationsMuted bool                    `json:"notifications_muted"`
}

// ConversationTaskStatus is the latest persisted task/run state for a topic.
// It is intentionally separate from normal messages so runtime status can
// survive reloads without polluting the chat transcript.
type ConversationTaskStatus struct {
	TopicID   string    `json:"topic_id"`
	RunID     string    `json:"run_id,omitempty"`
	State     string    `json:"state"`
	Summary   string    `json:"summary,omitempty"`
	Error     string    `json:"error,omitempty"`
	SourceUID int64     `json:"source_uid,omitempty"`
	UpdatedAt time.Time `json:"updated_at"`
	// EventUpdatedAt orders publisher lifecycle events. UpdatedAt remains the
	// server-observed liveness timestamp used by recovery and reaping.
	EventUpdatedAt time.Time  `json:"-"`
	ExpiresAt      *time.Time `json:"expires_at,omitempty"`
}

// IsTerminalConversationTaskState reports whether a task run has finished.
func IsTerminalConversationTaskState(state string) bool {
	return state == "completed" || state == "failed" || state == "cancelled" || state == "stale"
}

// Project groups existing conversation topics without copying their messages.
type Project struct {
	ID        int64     `json:"id"`
	OwnerUID  int64     `json:"owner_uid"`
	Name      string    `json:"name"`
	TaskCount int64     `json:"task_count"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// ProjectTopic is the owner-scoped assignment of one topic to one project.
type ProjectTopic struct {
	ProjectID   int64     `json:"project_id"`
	ProjectName string    `json:"project_name"`
	TopicID     string    `json:"topic_id"`
	CreatedAt   time.Time `json:"created_at"`
}

// RichContent is the unified message payload structure.
// All messages use this format: { "type": "text"|"image"|"file"|"card"|"link_preview", "payload": {...} }
type RichContent struct {
	Type    string      `json:"type"`
	Payload interface{} `json:"payload"`
}

// ImagePayload is the payload for image messages.
type ImagePayload struct {
	FileKey   string `json:"file_key"`
	URL       string `json:"url"`
	Thumbnail string `json:"thumbnail,omitempty"`
	Width     int    `json:"width,omitempty"`
	Height    int    `json:"height,omitempty"`
	Size      int64  `json:"size,omitempty"`
}

// FilePayload is the payload for file messages.
type FilePayload struct {
	FileKey  string `json:"file_key"`
	URL      string `json:"url"`
	Name     string `json:"name"`
	Size     int64  `json:"size"`
	MimeType string `json:"mime_type,omitempty"`
}

// FeedbackAttachment is a screenshot or file attached to a user feedback report.
type FeedbackAttachment struct {
	FileKey string `json:"file_key"`
	URL     string `json:"url"`
	Name    string `json:"name"`
	Size    int64  `json:"size"`
	Type    string `json:"type,omitempty"`
}

// FeedbackReport is a user-submitted bug report or product suggestion.
type FeedbackReport struct {
	ID          int64                `json:"id"`
	UserID      int64                `json:"user_id"`
	Category    string               `json:"category"`
	Title       string               `json:"title,omitempty"`
	Description string               `json:"description"`
	PageURL     string               `json:"page_url,omitempty"`
	UserAgent   string               `json:"user_agent,omitempty"`
	Status      string               `json:"status"`
	Attachments []FeedbackAttachment `json:"attachments,omitempty"`
	CreatedAt   time.Time            `json:"created_at"`
	UpdatedAt   time.Time            `json:"updated_at"`
}

// LinkPreviewPayload is the payload for link preview messages.
type LinkPreviewPayload struct {
	URL         string `json:"url"`
	Title       string `json:"title,omitempty"`
	Description string `json:"description,omitempty"`
	Image       string `json:"image,omitempty"`
	SiteName    string `json:"site_name,omitempty"`
}

// CardPayload is the payload for card messages (structured content).
type CardPayload struct {
	Title   string       `json:"title"`
	Text    string       `json:"text,omitempty"`
	Image   string       `json:"image,omitempty"`
	Buttons []CardButton `json:"buttons,omitempty"`
}

// CardButton is a button in a card message.
type CardButton struct {
	Label  string `json:"label"`
	Action string `json:"action"` // "url", "copy", "callback"
	Value  string `json:"value"`
}

// BotVisibility controls whether a bot is discoverable via search.
type BotVisibility string

const (
	BotPublic  BotVisibility = "public"
	BotPrivate BotVisibility = "private"
)

// BotSkillsVisibility controls who can inspect a bot's redacted skill list.
type BotSkillsVisibility string

const (
	BotSkillsOwner      BotSkillsVisibility = "owner"
	BotSkillsAuthorized BotSkillsVisibility = "authorized"
	BotSkillsPublic     BotSkillsVisibility = "public"
)

// BotConfig holds configuration for a registered bot.
type BotConfig struct {
	UserID                int64                `json:"user_id"`
	OwnerID               int64                `json:"owner_id"`
	APIEndpoint           string               `json:"api_endpoint,omitempty"`
	Model                 string               `json:"model,omitempty"`
	Enabled               bool                 `json:"enabled"`
	Visibility            BotVisibility        `json:"visibility"`
	SkillsVisibility      BotSkillsVisibility  `json:"skills_visibility"`
	BodyID                string               `json:"body_id,omitempty"`
	Role                  string               `json:"role,omitempty"`
	Description           string               `json:"description,omitempty"`
	ArtifactUploadEnabled *bool                `json:"artifact_upload_enabled,omitempty"`
	SkillMutationMode     BotSkillMutationMode `json:"skill_mutation_mode"`
	Config                map[string]string    `json:"config,omitempty"`
}

// BotSkillMutationMode controls who may submit a versioned Skill mutation for
// a Bot. The default remains owner-only; shared-live still requires the
// dedicated mutation control plane and never grants general Bot edit access.
type BotSkillMutationMode string

const (
	BotSkillMutationOwnerOnly  BotSkillMutationMode = "owner_only"
	BotSkillMutationSharedLive BotSkillMutationMode = "shared_live"
)

func ParseBotSkillMutationMode(value string) (BotSkillMutationMode, bool) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case string(BotSkillMutationOwnerOnly):
		return BotSkillMutationOwnerOnly, true
	case string(BotSkillMutationSharedLive):
		return BotSkillMutationSharedLive, true
	default:
		return "", false
	}
}

// BotModelConfig stores the cloud-selected model and the latest device apply
// result. Custom credentials are persisted only as authenticated ciphertext.
type BotModelConfig struct {
	Kind                string `json:"kind,omitempty"`
	ModelID             string `json:"model_id"`
	ReasoningEffort     string `json:"reasoning_effort,omitempty"`
	CustomCiphertext    string `json:"custom_ciphertext,omitempty"`
	RuntimeProtocol     string `json:"runtime_protocol,omitempty"`
	RuntimeProtocolSeen string `json:"runtime_protocol_seen_at,omitempty"`
	Revision            int64  `json:"revision"`
	UpdatedAt           string `json:"updated_at,omitempty"`
	AppliedKind         string `json:"applied_kind,omitempty"`
	AppliedModelID      string `json:"applied_model_id,omitempty"`
	AppliedReasoning    string `json:"applied_reasoning_effort,omitempty"`
	AppliedRevision     int64  `json:"applied_revision,omitempty"`
	AppliedAt           string `json:"applied_at,omitempty"`
	LastAttemptRevision int64  `json:"last_attempt_revision,omitempty"`
	LastAttemptAt       string `json:"last_attempt_at,omitempty"`
	LastError           string `json:"last_error,omitempty"`
}

// ConversationModelBinding is one conversation-scoped model override. Absence
// of a binding means the conversation inherits the bot-level model selection.
// Revision starts at 1 and increases on every saved change so runtimes can
// apply a new model at the next episode boundary without restarting the bot.
type ConversationModelBinding struct {
	Kind            string `json:"kind"`
	ModelID         string `json:"model_id"`
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
	Revision        int64  `json:"revision"`
	UpdatedBy       int64  `json:"updated_by,omitempty"`
	UpdatedAt       string `json:"updated_at,omitempty"`
}

const BotDefinitionSchema = "xiaoba.bot-definition.v1"

// BotDefinitionModel is the portable model selection stored in the canonical
// bot definition. API keys are encrypted before reaching this persistence
// boundary.
type BotDefinitionModel struct {
	Kind                string   `json:"kind"`
	ModelID             string   `json:"modelId,omitempty"`
	ReasoningEffort     string   `json:"reasoningEffort,omitempty"`
	Protocol            string   `json:"protocol,omitempty"`
	APIBase             string   `json:"apiBase,omitempty"`
	Model               string   `json:"model,omitempty"`
	APIKeyCiphertext    string   `json:"apiKeyCiphertext,omitempty"`
	ContextWindowTokens int64    `json:"contextWindowTokens,omitempty"`
	MaxTokens           int64    `json:"maxTokens,omitempty"`
	Temperature         *float64 `json:"temperature,omitempty"`
}

type BotPromptDefinition struct {
	Selected           string `json:"selected"`
	CustomSystemPrompt string `json:"customSystemPrompt,omitempty"`
}

// BotPromptVisibility controls who may inspect the currently selected system
// prompt. Editing remains owner-only regardless of this value.
type BotPromptVisibility string

const (
	BotPromptOwner   BotPromptVisibility = "owner"
	BotPromptFriends BotPromptVisibility = "friends"
)

// BotDefaultPromptSnapshot is runtime-observed state, kept separate from the
// owner-managed definition so reporting a bundled default never changes the
// desired revision or overwrites an owner's selection.
type BotDefaultPromptSnapshot struct {
	Content        string `json:"content"`
	ContentHash    string `json:"contentHash"`
	XiaoBaVersion  string `json:"xiaobaVersion,omitempty"`
	RuntimeVersion string `json:"runtimeVersion,omitempty"`
	ReportedAt     string `json:"reportedAt"`
}

// BotSkillRef identifies one exact, immutable SkillHub package version.
// Package content and display metadata remain owned by SkillHub.
type BotSkillRef struct {
	Source      string `json:"source"`
	SkillID     string `json:"skillId"`
	Version     string `json:"version"`
	ContentHash string `json:"contentHash"`
}

// BotSkillMutationOperation is deliberately narrower than general file or Bot
// editing. The first control-plane release supports one complete Skill create,
// replacement, or owner/operator rollback per mutation.
type BotSkillMutationOperation string

const (
	BotSkillMutationCreate   BotSkillMutationOperation = "create"
	BotSkillMutationReplace  BotSkillMutationOperation = "replace"
	BotSkillMutationRollback BotSkillMutationOperation = "rollback"
)

func ParseBotSkillMutationOperation(value string) (BotSkillMutationOperation, bool) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case string(BotSkillMutationCreate):
		return BotSkillMutationCreate, true
	case string(BotSkillMutationReplace):
		return BotSkillMutationReplace, true
	case string(BotSkillMutationRollback):
		return BotSkillMutationRollback, true
	default:
		return "", false
	}
}

// BotSkillMutationStatus records the durable progress of one versioned Skill
// transaction. Status changes are compare-and-set; callers cannot skip stages.
type BotSkillMutationStatus string

const (
	BotSkillMutationValidating          BotSkillMutationStatus = "validating"
	BotSkillMutationVersionReady        BotSkillMutationStatus = "version_ready"
	BotSkillMutationDefinitionCommitted BotSkillMutationStatus = "definition_committed"
	BotSkillMutationActivationPending   BotSkillMutationStatus = "activation_pending"
	BotSkillMutationActive              BotSkillMutationStatus = "active"
	BotSkillMutationRejected            BotSkillMutationStatus = "rejected"
	BotSkillMutationCompensationPending BotSkillMutationStatus = "compensation_pending"
	BotSkillMutationRolledBack          BotSkillMutationStatus = "rolled_back"
)

func ParseBotSkillMutationStatus(value string) (BotSkillMutationStatus, bool) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case string(BotSkillMutationValidating):
		return BotSkillMutationValidating, true
	case string(BotSkillMutationVersionReady):
		return BotSkillMutationVersionReady, true
	case string(BotSkillMutationDefinitionCommitted):
		return BotSkillMutationDefinitionCommitted, true
	case string(BotSkillMutationActivationPending):
		return BotSkillMutationActivationPending, true
	case string(BotSkillMutationActive):
		return BotSkillMutationActive, true
	case string(BotSkillMutationRejected):
		return BotSkillMutationRejected, true
	case string(BotSkillMutationCompensationPending):
		return BotSkillMutationCompensationPending, true
	case string(BotSkillMutationRolledBack):
		return BotSkillMutationRolledBack, true
	default:
		return "", false
	}
}

// BotSkillMutationCreateInput contains immutable, server-attributed facts for
// beginning a mutation. Actor identity is supplied by the canonical CatsCo
// envelope, never trusted from a model-authored payload.
type BotSkillMutationCreateInput struct {
	BotUID                      int64
	LocalSkillID                string
	ActorUserUID                int64
	SourceTopicID               string
	SourceMessageID             int64
	RuntimeBodyID               string
	ClientRequestID             string
	Operation                   BotSkillMutationOperation
	CandidateContentHash        string
	ExpectedDefinitionRevision  int64
	ExpectedPreviousContentHash string
	BeforeReference             *BotSkillRef
	RollbackOf                  *int64
}

// BotSkillMutation is the auditable control-plane fact. It stores immutable
// references and hashes, never Skill package bytes or credentials.
type BotSkillMutation struct {
	ID                          int64                     `json:"id"`
	BotUID                      int64                     `json:"bot_uid"`
	LocalSkillID                string                    `json:"local_skill_id"`
	ActorUserUID                int64                     `json:"actor_user_uid"`
	SourceTopicID               string                    `json:"source_topic_id"`
	SourceMessageID             int64                     `json:"source_message_id"`
	RuntimeBodyID               string                    `json:"runtime_body_id"`
	ClientRequestID             string                    `json:"client_request_id"`
	Operation                   BotSkillMutationOperation `json:"operation"`
	CandidateContentHash        string                    `json:"candidate_content_hash"`
	ExpectedDefinitionRevision  int64                     `json:"expected_definition_revision"`
	ExpectedPreviousContentHash string                    `json:"expected_previous_content_hash,omitempty"`
	BeforeReference             *BotSkillRef              `json:"before_reference,omitempty"`
	AfterReference              *BotSkillRef              `json:"after_reference,omitempty"`
	GitCommitSHA                string                    `json:"git_commit_sha,omitempty"`
	DefinitionRevision          *int64                    `json:"definition_revision,omitempty"`
	Status                      BotSkillMutationStatus    `json:"status"`
	ErrorCode                   string                    `json:"error_code,omitempty"`
	ErrorSummary                string                    `json:"error_summary,omitempty"`
	RollbackOf                  *int64                    `json:"rollback_of,omitempty"`
	LeaseGeneration             int64                     `json:"lease_generation"`
	LeaseExpiresAt              time.Time                 `json:"lease_expires_at"`
	CreatedAt                   time.Time                 `json:"created_at"`
	UpdatedAt                   time.Time                 `json:"updated_at"`
	ActivatedAt                 *time.Time                `json:"activated_at,omitempty"`
}

// BotSkillMutationTransition carries only state-dependent output facts. Nil
// values preserve existing database fields.
type BotSkillMutationTransition struct {
	AfterReference     *BotSkillRef
	GitCommitSHA       *string
	DefinitionRevision *int64
	ErrorCode          *string
	ErrorSummary       *string
	ActivatedAt        *time.Time
}

// BotSkillMutationActivationInput is the trusted Runtime fact used to finish
// one activation_pending mutation. Runtime identity fields are copied from a
// verified CatsCo Runtime credential, never from the HTTP request body.
type BotSkillMutationActivationInput struct {
	BotUID                    int64
	MutationID                int64
	AppliedDefinitionRevision int64
	SkillSetHash              string
	RuntimeBodyID             string
	RuntimeInstallationID     string
}

// BotSkillMutationActivationFailureInput records a stable, sanitized Runtime
// failure without accepting raw exception text from the Runtime.
type BotSkillMutationActivationFailureInput struct {
	BotUID                      int64
	MutationID                  int64
	AttemptedDefinitionRevision int64
	RuntimeBodyID               string
	RuntimeInstallationID       string
	ErrorCode                   string
	ErrorSummary                string
	Permanent                   bool
}

// BotDefinition is the deliberately small portable identity of a XiaoBa bot.
// Device runtime material, sessions, quotas, and device identities do not
// belong here. Skills are immutable SkillHub references rather than packages.
type BotDefinition struct {
	Schema string               `json:"schema"`
	BotID  string               `json:"botId"`
	Model  BotDefinitionModel   `json:"model"`
	Prompt *BotPromptDefinition `json:"prompt,omitempty"`
	Skills []BotSkillRef        `json:"skills"`
	// ServiceAgents 是本 Agent 可调用的 CatsCo 定制 Agent（slug）；缺省=nil 表示不过滤。
	ServiceAgents []string `json:"serviceAgents,omitempty"`
}

// BotDefinitionRuntime tracks application progress without polluting the
// portable definition itself.
type BotDefinitionRuntime struct {
	DesiredRevision     int64  `json:"desiredRevision"`
	UpdatedAt           string `json:"updatedAt,omitempty"`
	RuntimeProtocol     string `json:"runtimeProtocol,omitempty"`
	RuntimeProtocolSeen string `json:"runtimeProtocolSeenAt,omitempty"`
	AppliedKind         string `json:"appliedKind,omitempty"`
	AppliedModelID      string `json:"appliedModelId,omitempty"`
	AppliedReasoning    string `json:"appliedReasoningEffort,omitempty"`
	AppliedRevision     int64  `json:"appliedRevision,omitempty"`
	AppliedAt           string `json:"appliedAt,omitempty"`
	LastAttemptRevision int64  `json:"lastAttemptRevision,omitempty"`
	LastAttemptAt       string `json:"lastAttemptAt,omitempty"`
	LastError           string `json:"lastError,omitempty"`
}

// BotDefinitionSavedCustomModel keeps the encrypted alternate custom profile
// separate from the currently selected portable model.
type BotDefinitionSavedCustomModel struct {
	APIKeyCiphertext string `json:"apiKeyCiphertext,omitempty"`
}

type BotDefinitionRecord struct {
	Definition BotDefinition
	// SkillAddedAt is server-owned inventory metadata, outside immutable refs.
	SkillAddedAt     map[string]string
	Runtime          BotDefinitionRuntime
	SavedCustomModel *BotDefinitionSavedCustomModel
	PromptVisibility BotPromptVisibility
	DefaultPrompt    *BotDefaultPromptSnapshot
	Exists           bool
}

const (
	ChannelAgentAccessPublic           = "public"
	ChannelAgentAccessApprovalRequired = "approval_required"
)

const (
	ChannelAgentBindingActive          = "active"
	ChannelAgentBindingPendingLogin    = "pending_login"
	ChannelAgentBindingPendingApproval = "pending_approval"
	ChannelAgentBindingRejected        = "rejected"
	ChannelAgentBindingRevoked         = "revoked"
)

// NormalizeChannelAgentAccessMode returns the persisted entry access mode.
func NormalizeChannelAgentAccessMode(value string) string {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case ChannelAgentAccessPublic:
		return ChannelAgentAccessPublic
	case ChannelAgentAccessApprovalRequired:
		return ChannelAgentAccessApprovalRequired
	default:
		return ChannelAgentAccessApprovalRequired
	}
}

// ChannelAgentEntry is a shareable QR/link entry for a virtual employee on an
// external chat channel such as Weixin or Feishu.
type ChannelAgentEntry struct {
	ID           int64      `json:"id"`
	SceneKey     string     `json:"scene_key"`
	Channel      string     `json:"channel"`
	ChannelAppID string     `json:"channel_app_id,omitempty"`
	AccessMode   string     `json:"access_mode"`
	OwnerUID     int64      `json:"owner_uid"`
	AgentUID     int64      `json:"agent_uid"`
	Status       string     `json:"status"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
	LastUsedAt   *time.Time `json:"last_used_at,omitempty"`
}

// ChannelAgentAccessRequest records a private entry scan which still needs the
// agent owner to accept the channel actor as an agent friend.
type ChannelAgentAccessRequest struct {
	ID                      int64      `json:"id"`
	EntryID                 int64      `json:"entry_id"`
	Channel                 string     `json:"channel"`
	ChannelAppID            string     `json:"channel_app_id,omitempty"`
	ChannelUserID           string     `json:"channel_user_id"`
	ChannelConversationID   string     `json:"channel_conversation_id,omitempty"`
	ChannelConversationType string     `json:"channel_conversation_type,omitempty"`
	ActorUID                int64      `json:"actor_uid"`
	OwnerUID                int64      `json:"owner_uid"`
	AgentUID                int64      `json:"agent_uid"`
	Status                  string     `json:"status"`
	ReviewedByUID           int64      `json:"reviewed_by_uid,omitempty"`
	RequestedAt             time.Time  `json:"requested_at"`
	UpdatedAt               time.Time  `json:"updated_at"`
	ReviewedAt              *time.Time `json:"reviewed_at,omitempty"`
}

// ChannelAgentBinding records which external-channel identity should talk to
// which virtual employee by default.
type ChannelAgentBinding struct {
	ID                      int64      `json:"id"`
	Channel                 string     `json:"channel"`
	ChannelAppID            string     `json:"channel_app_id,omitempty"`
	ChannelUserID           string     `json:"channel_user_id"`
	ChannelConversationID   string     `json:"channel_conversation_id,omitempty"`
	ChannelConversationType string     `json:"channel_conversation_type,omitempty"`
	ActorUID                int64      `json:"actor_uid,omitempty"`
	CanonicalUID            int64      `json:"canonical_uid,omitempty"`
	DeviceAccessEnabled     bool       `json:"device_access_enabled,omitempty"`
	OwnerUID                int64      `json:"owner_uid"`
	AgentUID                int64      `json:"agent_uid"`
	EntryID                 int64      `json:"entry_id,omitempty"`
	Status                  string     `json:"status"`
	BoundAt                 time.Time  `json:"bound_at"`
	UpdatedAt               time.Time  `json:"updated_at"`
	LastUsedAt              *time.Time `json:"last_used_at,omitempty"`
}

const (
	ChannelNativeGroupPending      = "pending"
	ChannelNativeGroupActive       = "active"
	ChannelNativeGroupDisconnected = "disconnected"
)

// ChannelNativeGroupBinding maps a native external-channel group to the
// CatsCo group created to persist and relay that conversation.
type ChannelNativeGroupBinding struct {
	ID                    int64     `json:"id"`
	Channel               string    `json:"channel"`
	ChannelAppID          string    `json:"channel_app_id,omitempty"`
	TenantKey             string    `json:"tenant_key,omitempty"`
	ConversationID        string    `json:"conversation_id"`
	ConversationName      string    `json:"conversation_name,omitempty"`
	OperatorChannelUserID string    `json:"operator_channel_user_id,omitempty"`
	OperatorActorUID      int64     `json:"operator_actor_uid,omitempty"`
	CanonicalUID          int64     `json:"canonical_uid,omitempty"`
	GroupID               int64     `json:"group_id,omitempty"`
	TopicID               string    `json:"topic_id,omitempty"`
	SourceKind            string    `json:"source_kind,omitempty"`
	SourceGroupID         int64     `json:"source_group_id,omitempty"`
	SourceAgentUID        int64     `json:"source_agent_uid,omitempty"`
	Status                string    `json:"status"`
	CreatedAt             time.Time `json:"created_at"`
	UpdatedAt             time.Time `json:"updated_at"`
}

// ChannelIdentityMobileLink is a one-time QR scene generated from an existing
// CatsCo web identity so the same human user can bind Weixin/Feishu without
// repeating the full CatsCo login or friend-request flow.
type ChannelIdentityMobileLink struct {
	ID           int64      `json:"id"`
	SceneKey     string     `json:"scene_key"`
	EntryID      int64      `json:"entry_id"`
	Channel      string     `json:"channel"`
	ChannelAppID string     `json:"channel_app_id,omitempty"`
	CanonicalUID int64      `json:"canonical_uid"`
	Status       string     `json:"status"`
	ExpiresAt    time.Time  `json:"expires_at"`
	ConsumedAt   *time.Time `json:"consumed_at,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
}

// ChannelGroupMobileLink is a one-time QR scene generated from a CatsCo group
// member so the same human can continue that group from Weixin/Feishu.
type ChannelGroupMobileLink struct {
	ID           int64      `json:"id"`
	SceneKey     string     `json:"scene_key"`
	Channel      string     `json:"channel"`
	ChannelAppID string     `json:"channel_app_id,omitempty"`
	CanonicalUID int64      `json:"canonical_uid"`
	GroupID      int64      `json:"group_id"`
	TopicID      string     `json:"topic_id"`
	Status       string     `json:"status"`
	ExpiresAt    time.Time  `json:"expires_at"`
	ConsumedAt   *time.Time `json:"consumed_at,omitempty"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
}

// ChannelGroupBinding maps a Weixin/Feishu identity to a CatsCo group topic.
// It is separate from ChannelAgentBinding: the user is joining an existing
// group conversation, not selecting or adding a virtual employee.
type ChannelGroupBinding struct {
	ID                      int64      `json:"id"`
	Channel                 string     `json:"channel"`
	ChannelAppID            string     `json:"channel_app_id,omitempty"`
	ChannelUserID           string     `json:"channel_user_id"`
	ChannelConversationID   string     `json:"channel_conversation_id,omitempty"`
	ChannelConversationType string     `json:"channel_conversation_type,omitempty"`
	ActorUID                int64      `json:"actor_uid,omitempty"`
	CanonicalUID            int64      `json:"canonical_uid"`
	GroupID                 int64      `json:"group_id"`
	TopicID                 string     `json:"topic_id"`
	Status                  string     `json:"status"`
	BoundAt                 time.Time  `json:"bound_at"`
	SelectedAt              time.Time  `json:"selected_at"`
	UpdatedAt               time.Time  `json:"updated_at"`
	LastUsedAt              *time.Time `json:"last_used_at,omitempty"`
}

const (
	WeixinClawBotTokenActive  = "active"
	WeixinClawBotTokenRevoked = "revoked"
	WeixinClawBotTokenExpired = "expired"
)

// WeixinClawBotContext stores the reply context needed by the iLink
// sendmessage API for one Weixin ClawBot user.
type WeixinClawBotContext struct {
	ContextToken string    `json:"context_token"`
	BotUserID    string    `json:"bot_user_id,omitempty"`
	UpdatedAt    time.Time `json:"updated_at,omitempty"`
}

// WeixinClawBotToken stores a bot_token returned by the Weixin iLink ClawBot
// QR authorization flow. BotToken is intentionally omitted from JSON output.
type WeixinClawBotToken struct {
	ID             int64                           `json:"id"`
	TokenHash      string                          `json:"token_hash"`
	BotToken       string                          `json:"-"`
	TokenLast4     string                          `json:"token_last4,omitempty"`
	Status         string                          `json:"status"`
	OwnerUID       int64                           `json:"owner_uid"`
	ILinkBotID     string                          `json:"ilink_bot_id,omitempty"`
	ILinkUserID    string                          `json:"ilink_user_id,omitempty"`
	BaseURL        string                          `json:"base_url,omitempty"`
	SourceSceneKey string                          `json:"source_scene_key,omitempty"`
	GetUpdatesBuf  string                          `json:"-"`
	ContextTokens  map[string]WeixinClawBotContext `json:"-"`
	LastPollAt     *time.Time                      `json:"last_poll_at,omitempty"`
	LastUsedAt     *time.Time                      `json:"last_used_at,omitempty"`
	LastErrorAt    *time.Time                      `json:"last_error_at,omitempty"`
	LastError      string                          `json:"last_error,omitempty"`
	CreatedAt      time.Time                       `json:"created_at"`
	UpdatedAt      time.Time                       `json:"updated_at"`
}

// ChannelAgentBindingQuery is the normalized lookup key used by channel
// adapters before they create a model session route.
type ChannelAgentBindingQuery struct {
	Channel                 string
	ChannelAppID            string
	ChannelUserID           string
	ChannelConversationID   string
	ChannelConversationType string
	AgentUID                int64
	ActorUID                int64
}

// ChannelGroupBindingQuery is the normalized lookup key used by channel
// adapters before they route an inbound mobile-channel message to a group.
type ChannelGroupBindingQuery struct {
	Channel                 string
	ChannelAppID            string
	ChannelUserID           string
	ChannelConversationID   string
	ChannelConversationType string
	ActorUID                int64
	GroupID                 int64
	TopicID                 string
}

// ChannelAgentRoute records the current virtual employee selected inside one
// external-channel conversation. It is deliberately separate from bindings:
// bindings are access relationships, routes are the latest user choice.
type ChannelAgentRoute struct {
	ID                      int64      `json:"id"`
	Channel                 string     `json:"channel"`
	ChannelAppID            string     `json:"channel_app_id,omitempty"`
	ChannelUserID           string     `json:"channel_user_id"`
	ChannelConversationID   string     `json:"channel_conversation_id,omitempty"`
	ChannelConversationType string     `json:"channel_conversation_type,omitempty"`
	ActorUID                int64      `json:"actor_uid,omitempty"`
	AgentUID                int64      `json:"agent_uid"`
	Source                  string     `json:"source,omitempty"`
	SelectedAt              time.Time  `json:"selected_at"`
	UpdatedAt               time.Time  `json:"updated_at"`
	LastUsedAt              *time.Time `json:"last_used_at,omitempty"`
}

// ChannelAgentRouteQuery is the normalized lookup key for current-agent
// selection in an external-channel conversation.
type ChannelAgentRouteQuery struct {
	Channel                 string
	ChannelAppID            string
	ChannelUserID           string
	ChannelConversationID   string
	ChannelConversationType string
	ActorUID                int64
}

const (
	ChannelPrivateTargetAgent = "agent"
	ChannelPrivateTargetGroup = "group"
)

// ChannelPrivateSelection is the current private-chat target selected by one
// external-channel identity. Native channel groups are intentionally excluded.
type ChannelPrivateSelection struct {
	Channel       string    `json:"channel"`
	ChannelAppID  string    `json:"-"`
	ChannelUserID string    `json:"-"`
	ActorUID      int64     `json:"actor_uid,omitempty"`
	TargetKind    string    `json:"target_kind"`
	AgentUID      int64     `json:"agent_uid,omitempty"`
	GroupID       int64     `json:"group_id,omitempty"`
	TopicID       string    `json:"topic_id,omitempty"`
	SelectedAt    time.Time `json:"selected_at"`
}

// ChannelPrivateIdentity identifies one external private-chat identity. The
// canonical CatsCo user is always supplied separately by the authenticated caller.
type ChannelPrivateIdentity struct {
	Channel       string
	ChannelAppID  string
	ChannelUserID string
}

type ChannelPrivateUnbindResult struct {
	Revoked bool
	Changed bool
}

// Group represents a chat group.
type Group struct {
	ID           int64     `json:"id"`
	Name         string    `json:"name"`
	OwnerID      int64     `json:"owner_id"`
	Kind         string    `json:"kind,omitempty"`
	AvatarURL    string    `json:"avatar_url,omitempty"`
	Announcement string    `json:"announcement,omitempty"`
	HasBot       bool      `json:"has_bot,omitempty"`
	MemberCount  int       `json:"member_count,omitempty"`
	AgentIDs     []int64   `json:"agent_ids,omitempty"`
	MaxMembers   int       `json:"max_members"`
	CreatedAt    time.Time `json:"created_at"`
}

const (
	GroupKindStandard       = "standard"
	GroupKindAgentTask      = "agent_task"
	GroupKindChannelManaged = "channel_managed"
	GroupKindArtifactReview = "artifact_review"
)

func IsManagedGroupKind(kind string) bool {
	return kind == GroupKindChannelManaged || kind == GroupKindArtifactReview
}

// GroupMember represents a member of a group.
type GroupMember struct {
	ID       int64     `json:"id"`
	GroupID  int64     `json:"group_id"`
	UserID   int64     `json:"user_id"`
	Role     string    `json:"role"` // "owner", "admin", "member"
	Muted    bool      `json:"muted,omitempty"`
	JoinedAt time.Time `json:"joined_at"`
	// Joined fields from user table (populated by queries)
	Username    string `json:"username,omitempty"`
	DisplayName string `json:"display_name,omitempty"`
	AvatarURL   string `json:"avatar_url,omitempty"`
	IsBot       bool   `json:"is_bot,omitempty"`
}

// GroupInviteStatus represents the approval state of a member-proposed invite.
type GroupInviteStatus string

const (
	GroupInvitePending  GroupInviteStatus = "pending"
	GroupInviteApproved GroupInviteStatus = "approved"
	GroupInviteRejected GroupInviteStatus = "rejected"
)

// GroupInviteRequest records a group member's proposal to invite another user.
type GroupInviteRequest struct {
	ID                 int64             `json:"id"`
	GroupID            int64             `json:"group_id"`
	InviterID          int64             `json:"inviter_id"`
	InviteeID          int64             `json:"invitee_id"`
	ResolverID         int64             `json:"resolver_id,omitempty"`
	Status             GroupInviteStatus `json:"status"`
	InviterUsername    string            `json:"inviter_username,omitempty"`
	InviterDisplayName string            `json:"inviter_display_name,omitempty"`
	InviteeUsername    string            `json:"invitee_username,omitempty"`
	InviteeDisplayName string            `json:"invitee_display_name,omitempty"`
	InviteeAvatarURL   string            `json:"invitee_avatar_url,omitempty"`
	InviteeIsBot       bool              `json:"invitee_is_bot,omitempty"`
	CreatedAt          time.Time         `json:"created_at"`
	UpdatedAt          time.Time         `json:"updated_at"`
}

// RateLimitConfig defines rate limits per account type.
type RateLimitConfig struct {
	AccountType  AccountType `json:"account_type"`
	MaxPerSecond int         `json:"max_per_second"`
	MaxPerMinute int         `json:"max_per_minute"`
	BurstSize    int         `json:"burst_size"`
}
