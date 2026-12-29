package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

type CommercialStore interface {
	ListCommercialPlans(includeDisabled bool) ([]*types.CommercialPlan, error)
	CreateCommercialPlan(plan *types.CommercialPlan) (int64, error)
	ListCommercialInviteCodes(limit int) ([]*types.CommercialInviteCode, error)
	CreateCommercialInviteCode(invite *types.CommercialInviteCode) (int64, error)
	GrantCommercialQuota(grant *types.CommercialQuotaGrant) (*types.CommercialQuotaGrant, error)
	RedeemCommercialInvite(uid int64, code string) (*types.CommercialSummary, error)
	GetCommercialSummary(uid int64) (*types.CommercialSummary, error)
}

type commercialInvitePlanUpdater interface {
	UpdateCommercialInvitePlan(code string, planID int64) (bool, error)
}

type RelayCommercialHandler struct {
	store          CommercialStore
	publicEnabled  bool
	testUIDs       map[int64]bool
	enforceEnabled bool
	enforceUIDs    map[int64]bool
	syncer         *CommercialRelaySyncer
	// cloudWorkerRenewer resumes provider-frozen cloud workers after a
	// redemption reopens paid time. Optional; nil keeps redemption local-only.
	cloudWorkerRenewer func(uid int64) *types.CloudWorkerRenewReport
	// cloudWorkerEnsure starts the paid instance for a first redemption the
	// same way a first purchase does. Optional; it skips accounts that
	// already own a worker, so renewals never create a second instance.
	cloudWorkerEnsure func(uid int64)
}

// SetCloudWorkerRenewer wires the async resume hook shared with payments and
// operator extensions.
func (h *RelayCommercialHandler) SetCloudWorkerRenewer(renew func(uid int64) *types.CloudWorkerRenewReport) {
	if h != nil {
		h.cloudWorkerRenewer = renew
	}
}

// SetCloudWorkerEnsure wires the async first-provision hook shared with
// payments. The hook must be idempotent: it has to skip accounts that already
// own a worker so re-redemptions only renew the existing instance.
func (h *RelayCommercialHandler) SetCloudWorkerEnsure(ensure func(uid int64)) {
	if h != nil {
		h.cloudWorkerEnsure = ensure
	}
}

type RelayCommercialOptions struct {
	PublicEnabled  bool
	TestUIDs       map[int64]bool
	EnforceEnabled bool
	EnforceUIDs    map[int64]bool
	Syncer         *CommercialRelaySyncer
}

type commercialUserSummary struct {
	UID          int64                          `json:"uid"`
	Plans        []*types.CommercialPlan        `json:"plans"`
	Entitlements []*types.CommercialEntitlement `json:"entitlements"`
	Models       []string                       `json:"models"`
}

func commercialPlanForUser(plan *types.CommercialPlan) *types.CommercialPlan {
	if plan == nil {
		return nil
	}
	copy := *plan
	copy.MonthlyBudget = 0
	// RealCostCNY is an internal cost anchor and must never reach the public
	// catalog, same as the other stripped commercial internals.
	copy.RealCostCNY = 0
	copy.ModelBudgets = nil
	copy.InternalQuotaTokens = 0
	copy.TokenQuota = 0
	copy.TokenQuotaDuration = ""
	copy.CloudWorkerBillingMode = ""
	// Which fleet a plan buys is an internal capacity decision; the public
	// catalog only advertises quotas and prices.
	copy.CloudWorkerDeploymentProfile = ""
	// The runtime tier is capacity too: a buyer who cached "pro" would expect a
	// bigger slot after an operator retuned the plan.
	copy.CloudWorkerRuntimePlan = ""
	// Retention windows are an internal capacity/cost decision.
	copy.CloudWorkerRetentionDays = 0
	// Whether a package mints a machine is a capacity decision too. The public
	// page advertises what the package contains in its own copy; exposing this
	// flag would let a buyer cache it and expect a machine after an edit.
	copy.CloudWorkerIncluded = false
	// PlanTier stays: it describes the buyer's own upgrade path (which card is
	// "续费", which refuses a downgrade, which shows "升级至"), and it carries no
	// price or cost information. The webapp used to keep its own slug→rung table,
	// which meant renaming a package silently dropped all three behaviours.
	return &copy
}

// resolvePlanDeploymentProfile keeps a plan's fleet assignment when the admin
// request omits the field: the plan editor does not round-trip every column, so
// an absent value must not silently move already-sold plans back onto dedicated
// instances. An explicit value, including an empty string, is honoured.
// resolvePlanIncludesWorker keeps a plan's machine-inclusion decision when the
// admin request omits the field.
//
// The plan editor does not round-trip every column, so an absent field must not
// be read as false: that would strip the machine from a package that is already
// on sale, and the next buyer would pay for tokens alone. The same reason the
// fleet assignment is resolved this way.
func resolvePlanIncludesWorker(existing *types.CommercialPlan, requested *bool) bool {
	if requested != nil {
		return *requested
	}
	if existing != nil {
		return existing.CloudWorkerIncluded
	}
	// A brand new plan is token-only until an operator says otherwise.
	return false
}

func resolvePlanDeploymentProfile(existing *types.CommercialPlan, requested *string) (string, error) {
	if requested != nil {
		profile, ok := types.NormalizeCloudWorkerProfile(strings.TrimSpace(*requested))
		if !ok {
			return "", fmt.Errorf("unsupported cloud worker deployment profile")
		}
		return profile, nil
	}
	if existing != nil {
		if profile, ok := types.NormalizeCloudWorkerProfile(existing.CloudWorkerDeploymentProfile); ok {
			return profile, nil
		}
	}
	// A brand-new plan with no fleet named runs on the shared container cluster.
	//
	// The column default is private_nat, so leaving this to the schema means a
	// new package silently buys a dedicated ECS instance per buyer — roughly six
	// times the per-seat infrastructure cost of a shared slot, with no error and
	// nothing in the console to notice. The two failure modes are not symmetric:
	// under-delivering a dedicated machine is a visible support ticket, while
	// over-provisioning dedicated machines is a silent bill.
	//
	// An enterprise package that really wants a dedicated instance still says so
	// explicitly, and existing plans keep the profile already stored on their row.
	return types.CloudWorkerPackedShared, nil
}

// resolvePlanRuntimePlan keeps a plan's shared-fleet slot size when the admin
// request omits the field, for the same reason as the fleet assignment: the
// editor does not round-trip every column, and an absent field must not resize
// slots that are already on sale.
//
// An empty value is a real answer, not a missing one: it means "whatever the
// fleet defaults to", which is what every package created before this field
// existed is already delivering.
func resolvePlanRuntimePlan(existing *types.CommercialPlan, requested *string) (string, error) {
	if requested != nil {
		plan, ok := types.NormalizeCloudWorkerRuntimePlan(strings.TrimSpace(*requested))
		if !ok {
			return "", fmt.Errorf("unsupported cloud worker runtime plan")
		}
		return plan, nil
	}
	if existing != nil {
		plan, ok := types.NormalizeCloudWorkerRuntimePlan(existing.CloudWorkerRuntimePlan)
		if !ok {
			return "", fmt.Errorf("stored cloud worker runtime plan is invalid")
		}
		return plan, nil
	}
	return "", nil
}

func commercialUsageSummaryForUser(summary *types.CommercialSummary) *commercialUserSummary {
	if commercialFreeTerraTrialEnabled(summary, time.Now().UTC()) {
		summary = commercialSummaryWithTerraTrial(summary)
	}
	out := &commercialUserSummary{
		Plans:        []*types.CommercialPlan{},
		Entitlements: []*types.CommercialEntitlement{},
		Models:       []string{},
	}
	if summary == nil {
		return out
	}
	out.UID = summary.UID
	out.Entitlements = summary.Entitlements
	for model, amount := range summary.TotalsByModel {
		if strings.TrimSpace(model) != "" && amount > 0 && !isRetiredCatalogModel(model) {
			out.Models = append(out.Models, strings.TrimSpace(model))
		}
	}
	sort.Strings(out.Models)
	return out
}

func (h *RelayCommercialHandler) summaryForUser(uid int64, summary *types.CommercialSummary) *commercialUserSummary {
	out := commercialUsageSummaryForUser(summary)
	if out.UID <= 0 {
		out.UID = uid
	}
	if summary == nil {
		return out
	}
	for _, plan := range summary.Plans {
		if plan == nil || plan.State != 0 || plan.PriceFen <= 0 || !commercialPlanHasBenefits(plan) {
			continue
		}
		if plan.SaleState == "public" && (h.publicEnabled || h.testUIDs[uid]) {
			out.Plans = append(out.Plans, commercialPlanForUser(plan))
		}
		if plan.SaleState == "test" && h.testUIDs[uid] {
			out.Plans = append(out.Plans, commercialPlanForUser(plan))
		}
	}
	return out
}

func NewRelayCommercialHandler(store CommercialStore, publicEnabled ...bool) *RelayCommercialHandler {
	enabled := true
	if len(publicEnabled) > 0 {
		enabled = publicEnabled[0]
	}
	return NewRelayCommercialHandlerWithOptions(store, RelayCommercialOptions{PublicEnabled: enabled})
}

func NewRelayCommercialHandlerWithOptions(store CommercialStore, opts RelayCommercialOptions) *RelayCommercialHandler {
	testUIDs := map[int64]bool{}
	for uid, enabled := range opts.TestUIDs {
		if uid > 0 && enabled {
			testUIDs[uid] = true
		}
	}
	enforceUIDs := map[int64]bool{}
	for uid, enabled := range opts.EnforceUIDs {
		if uid > 0 && enabled {
			enforceUIDs[uid] = true
		}
	}
	return &RelayCommercialHandler{
		store:          store,
		publicEnabled:  opts.PublicEnabled,
		testUIDs:       testUIDs,
		enforceEnabled: opts.EnforceEnabled,
		enforceUIDs:    enforceUIDs,
		syncer:         opts.Syncer,
	}
}

func (h *RelayCommercialHandler) available() bool {
	return h != nil && h.store != nil && h.publicEnabled
}

func (h *RelayCommercialHandler) enabledFor(uid int64) bool {
	return h != nil && h.store != nil && (h.publicEnabled || h.testUIDs[uid])
}

func (h *RelayCommercialHandler) rolloutFor(uid int64) string {
	if h == nil {
		return "disabled"
	}
	if h.publicEnabled {
		return "public"
	}
	if h.testUIDs[uid] {
		return "allowlist"
	}
	return "disabled"
}

func (h *RelayCommercialHandler) enforceFor(uid int64) bool {
	return h != nil && (h.enforceEnabled || h.enforceUIDs[uid])
}

func (h *RelayCommercialHandler) HandleSummary(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	uid := UIDFromContext(r.Context())
	if !h.enabledFor(uid) {
		writeJSON(w, http.StatusOK, commercialUnavailablePayload())
		return
	}
	summary, err := h.store.GetCommercialSummary(uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load commercial summary"})
		return
	}
	note := "套餐已开放；额度会在支付履约后同步到模型服务。"
	if h.rolloutFor(uid) != "public" {
		note = "套餐额度内测中；当前只对灰度账号开放。"
	} else if !h.enforceFor(uid) {
		note = "套餐已开放；当前账号尚未启用模型额度接管，请先完成 Relay 配置。"
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"enabled":         true,
		"rollout":         h.rolloutFor(uid),
		"enforce_enabled": h.enforceFor(uid),
		"summary":         publicCommercialSummary(summary),
		"note":            note,
	})
}

func (h *RelayCommercialHandler) HandleRedeemInvite(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	uid := UIDFromContext(r.Context())
	if !h.enabledFor(uid) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "commercial relay package is not enabled"})
		return
	}
	var req struct {
		Code string `json:"code"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	summary, err := h.store.RedeemCommercialInvite(uid, req.Code)
	if err != nil {
		if strings.Contains(err.Error(), "already active") || strings.Contains(err.Error(), "below active plan") {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "当前套餐已生效，不能兑换同档或低档套餐"})
			return
		}
		if strings.Contains(err.Error(), "already pending") {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "已有待支付套餐订单，请先完成或取消"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invite code could not be redeemed"})
		return
	}
	if h.syncer != nil {
		h.syncer.Enqueue(uid)
	}
	if h.cloudWorkerRenewer != nil {
		// A redemption can reopen an expired package; resume provider-frozen
		// workers the same way a payment renewal does.
		go h.cloudWorkerRenewer(uid)
	}
	if h.cloudWorkerEnsure != nil {
		// A first redemption carries the same worker credits a first purchase
		// does, so start the paid instance without making the user click
		// create. The hook skips accounts that already own a worker, which
		// keeps re-redemptions and upgrades renewal-only.
		go h.cloudWorkerEnsure(uid)
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "summary": publicCommercialSummary(summary)})
}

type relayCommercialPublicSummary struct {
	Models       []string                           `json:"models"`
	Entitlements []relayCommercialPublicEntitlement `json:"entitlements"`
}

type relayCommercialPublicEntitlement struct {
	PlanID    int64      `json:"plan_id,omitempty"`
	PlanSlug  string     `json:"plan_slug,omitempty"`
	PlanName  string     `json:"plan_name,omitempty"`
	Source    string     `json:"source,omitempty"`
	State     string     `json:"state"`
	StartsAt  time.Time  `json:"starts_at"`
	ExpiresAt *time.Time `json:"expires_at,omitempty"`
}

func publicCommercialSummary(summary *types.CommercialSummary) relayCommercialPublicSummary {
	if commercialFreeTerraTrialEnabled(summary, time.Now().UTC()) {
		summary = commercialSummaryWithTerraTrial(summary)
	}
	out := relayCommercialPublicSummary{
		Models:       []string{},
		Entitlements: []relayCommercialPublicEntitlement{},
	}
	if summary == nil {
		return out
	}
	for _, entitlement := range summary.Entitlements {
		if entitlement == nil {
			continue
		}
		out.Entitlements = append(out.Entitlements, relayCommercialPublicEntitlement{
			PlanID:    entitlement.PlanID,
			PlanSlug:  entitlement.PlanSlug,
			PlanName:  entitlement.PlanName,
			Source:    entitlement.Source,
			State:     entitlement.State,
			StartsAt:  entitlement.StartsAt,
			ExpiresAt: entitlement.ExpiresAt,
		})
	}
	for model, amount := range summary.TotalsByModel {
		model = strings.TrimSpace(model)
		if model != "" && amount > 0 && !isRetiredCatalogModel(model) {
			out.Models = append(out.Models, model)
		}
	}
	sort.Strings(out.Models)
	return out
}

func commercialUnavailablePayload() map[string]interface{} {
	return map[string]interface{}{
		"enabled": false,
		"summary": relayCommercialPublicSummary{
			Models:       []string{},
			Entitlements: []relayCommercialPublicEntitlement{},
		},
		"note": "套餐额度功能尚未启用；当前 relay 默认额度和重置周期继续保留。",
	}
}

type commercialRelayBudget struct {
	MaxLimit                float64 `json:"max_limit"`
	CurrentUsage            float64 `json:"current_usage"`
	ResetDuration           string  `json:"reset_duration"`
	LastReset               string  `json:"last_reset,omitempty"`
	PassthroughCurrentUsage float64 `json:"passthrough_current_usage,omitempty"`
	AccountCurrentUsage     float64 `json:"account_current_usage,omitempty"`
}

type commercialRelayModelLimit struct {
	Provider      string                `json:"provider"`
	Model         string                `json:"model"`
	AllowedModels []string              `json:"allowed_models"`
	SharedBudget  bool                  `json:"shared_budget"`
	Budget        commercialRelayBudget `json:"budget"`
}

type commercialRelayModelScope struct {
	ManagedModels []string `json:"managed_models"`
	AllowedModels []string `json:"allowed_models"`
}

type commercialRelayRateLimit struct {
	TokenMaxLimit      int64  `json:"token_max_limit"`
	TokenResetDuration string `json:"token_reset_duration"`
}

type commercialRelayLimits struct {
	FreeTerraTrial       *commercialRelayTerraTrial  `json:"free_terra_trial,omitempty"`
	MonthlyBudget        commercialRelayBudget       `json:"monthly_budget"`
	RateLimit            commercialRelayRateLimit    `json:"rate_limit"`
	ModelLimits          []commercialRelayModelLimit `json:"model_limits"`
	AvailableModelLimits []commercialRelayModelLimit `json:"available_model_limits,omitempty"`
	ModelScopes          []commercialRelayModelScope `json:"model_scopes,omitempty"`
}

type commercialRelayKeySummary struct {
	ID     string `json:"id,omitempty"`
	Name   string `json:"name,omitempty"`
	Prefix string `json:"prefix,omitempty"`
	State  string `json:"state,omitempty"`
}

type commercialRelayUsageUser struct {
	UID              int64                      `json:"uid"`
	Username         string                     `json:"username"`
	Email            string                     `json:"email,omitempty"`
	Configured       bool                       `json:"configured"`
	Key              *commercialRelayKeySummary `json:"key,omitempty"`
	Limits           commercialRelayLimits      `json:"limits"`
	GovernanceError  string                     `json:"governance_error,omitempty"`
	UsageWindowStart string                     `json:"usage_window_start,omitempty"`
}

type commercialRelayUsageResponse struct {
	Users      []commercialRelayUsageUser `json:"users"`
	TotalCount int                        `json:"total_count,omitempty"`
}

type commercialRelayBudgetComparison struct {
	Model           string   `json:"model"`
	Provider        string   `json:"provider,omitempty"`
	AllowedModels   []string `json:"allowed_models,omitempty"`
	Status          string   `json:"status"`
	CommercialLimit float64  `json:"commercial_limit_cny"`
	RelayLimit      float64  `json:"relay_limit_cny"`
	RelayUsage      float64  `json:"relay_usage_cny"`
	Remaining       float64  `json:"remaining_cny"`
	Delta           float64  `json:"delta_cny"`
	ResetDuration   string   `json:"reset_duration,omitempty"`
	Syncable        bool     `json:"syncable"`
}

type commercialRelayProviderBudgetUpdate struct {
	Provider      string   `json:"provider"`
	AllowedModels []string `json:"allowed_models"`
	MaxLimit      float64  `json:"max_limit"`
	ResetDuration string   `json:"reset_duration"`
}

type commercialRelayDryRun struct {
	FreeTerraTrial         *commercialRelayTerraTrial            `json:"free_terra_trial,omitempty"`
	ProposedFreeTerraTrial bool                                  `json:"proposed_free_terra_trial"`
	UID                    int64                                 `json:"uid"`
	EnforceEnabled         bool                                  `json:"enforce_enabled"`
	RelayAdminConfigured   bool                                  `json:"relay_admin_configured"`
	RelayKeyConfigured     bool                                  `json:"relay_key_configured"`
	RelayUsername          string                                `json:"relay_username,omitempty"`
	RelayKey               *commercialRelayKeySummary            `json:"relay_key,omitempty"`
	RelayGovernanceError   string                                `json:"relay_governance_error,omitempty"`
	Summary                *types.CommercialSummary              `json:"summary"`
	Comparisons            []commercialRelayBudgetComparison     `json:"comparisons"`
	ProposedUpdates        []commercialRelayProviderBudgetUpdate `json:"proposed_updates"`
	ProposedModelScopes    []commercialRelayModelScope           `json:"proposed_model_scopes,omitempty"`
	CanApply               bool                                  `json:"can_apply"`
	Note                   string                                `json:"note"`
}

func (h *AccountAdminHandler) HandleCommercialRelayDryRun(w http.ResponseWriter, r *http.Request) {
	store, ok := h.requireCommercialStore(w, r)
	if !ok {
		return
	}
	if r.Method != http.MethodGet {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	uid, err := strconvParsePositiveInt64(r.URL.Query().Get("uid"))
	if err != nil {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid uid"})
		return
	}
	dryRun, err := h.buildCommercialRelayDryRun(r.Context(), store, uid)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"dry_run": dryRun})
}

func (h *AccountAdminHandler) HandleCommercialRelaySync(w http.ResponseWriter, r *http.Request) {
	store, ok := h.requireCommercialStore(w, r)
	if !ok {
		return
	}
	if r.Method != http.MethodPost {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		UID   int64 `json:"uid"`
		Apply bool  `json:"apply"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.UID <= 0 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid sync request"})
		return
	}
	dryRun, err := h.buildCommercialRelayDryRun(r.Context(), store, req.UID)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	if !req.Apply {
		writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"applied": false, "dry_run": dryRun})
		return
	}
	if !h.commercialRelayEnforcedFor(req.UID) {
		writeAccountAdminJSON(w, http.StatusConflict, map[string]interface{}{
			"error":   "commercial relay enforce is disabled",
			"applied": false,
			"dry_run": dryRun,
		})
		return
	}
	if h.relayAdmin == nil {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "relay admin is not configured"})
		return
	}
	if h.commercialRelaySyncer != nil {
		updates, err := h.commercialRelaySyncer.SyncUID(r.Context(), req.UID)
		if err != nil {
			writeAccountAdminJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
			return
		}
		updated, err := h.buildCommercialRelayDryRun(r.Context(), store, req.UID)
		if err != nil {
			writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"applied": true, "updates": updates})
			return
		}
		writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"applied": true, "updates": updates, "dry_run": updated})
		return
	}
	if dryRun.ProposedFreeTerraTrial || (dryRun.FreeTerraTrial != nil && dryRun.FreeTerraTrial.Enabled) {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Terra trial policy changes require the commercial relay syncer"})
		return
	}
	if !dryRun.CanApply {
		writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"applied": false, "dry_run": dryRun, "note": "no syncable model budgets"})
		return
	}
	var relayResp map[string]interface{}
	err = h.relayAdmin.Do(
		r.Context(),
		http.MethodPost,
		fmt.Sprintf("/internal/users/%d/key/limits", req.UID),
		map[string]interface{}{
			"provider_config_budgets": dryRun.ProposedUpdates,
			"model_scopes":            dryRun.ProposedModelScopes,
		},
		&relayResp,
	)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	updated, err := h.buildCommercialRelayDryRun(r.Context(), store, req.UID)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"applied": true, "relay": relayResp})
		return
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"applied": true, "dry_run": updated})
}

// CommercialRelayBaselineRepairStore exposes the one-off repair for accounts
// whose Free pool was written as a legacy baseline by the Relay seed
// classifier. It is optional so lighter deployments keep compiling.
type CommercialRelayBaselineRepairStore interface {
	ListCommercialRelayLegacyBaselines() ([]*types.CommercialRelayBaselineCandidate, error)
	RevokeCommercialRelayLegacyBaseline(uid int64, note string) (bool, error)
}

type commercialBaselineRepairEntry struct {
	UID      int64   `json:"uid"`
	Action   string  `json:"action"`
	Reason   string  `json:"reason,omitempty"`
	TotalCNY float64 `json:"total_cny"`
}

// commercialRelayBaselineSeedWindow bounds how far the baseline may be from
// the account creation time. Relay writes the seed baseline during the first
// sync, which production shows happening within minutes of signup; the
// pre-commercial migration wrote its real legacy pools weeks to months later.
// The window is what separates the two without hardcoding a date.
const commercialRelayBaselineSeedWindow = time.Hour

func commercialRelayBaselineLooksLikeSignupSeed(candidate *types.CommercialRelayBaselineCandidate) bool {
	if candidate == nil || candidate.UserCreatedAt.IsZero() || candidate.StartsAt.IsZero() {
		return false
	}
	gap := candidate.StartsAt.Sub(candidate.UserCreatedAt)
	return gap >= -commercialRelayBaselineSeedWindow && gap <= commercialRelayBaselineSeedWindow
}

// commercialRelayBaselineRepairBlocker returns why a legacy baseline must be
// kept, or an empty string when it is a misclassified Free pool.
func commercialRelayBaselineRepairBlocker(candidate *types.CommercialRelayBaselineCandidate) string {
	switch {
	case candidate == nil:
		return "baseline is missing"
	case candidate.PaidActive > 0:
		return "account holds a paid entitlement"
	case candidate.ManualGrants > 0:
		return "account holds a manual quota grant"
	case len(candidate.Budgets) == 0:
		return "baseline has no active grants"
	case !commercialRelayBaselineLooksLikeSignupSeed(candidate):
		return "baseline was not written at signup time"
	case !commercialRelayBudgetsAreFreePoolSubset(candidate.Budgets):
		return "baseline is not a subset of the Free pool"
	}
	return ""
}

func commercialRelayHasActiveFreeBaseline(summary *types.CommercialSummary) bool {
	if summary == nil {
		return false
	}
	for _, entitlement := range summary.Entitlements {
		if entitlement == nil || !strings.EqualFold(strings.TrimSpace(entitlement.State), "active") {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(entitlement.Source), commercialRelayBaselineProfileFree) ||
			strings.EqualFold(strings.TrimSpace(entitlement.PlanSlug), "catsco-free") {
			return true
		}
	}
	return false
}

// HandleCommercialBaselineRepair repairs the accounts that were frozen into the
// legacy baseline by the Relay seed classifier. It defaults to a dry run: the
// caller must pass apply=true to revoke anything. Only baselines written by the
// Relay migration reference within the signup window, priced exactly like the
// Free pool, and free of any paid entitlement or manual grant are touched;
// everything else is reported as skipped with a reason.
//
// A repair never relies on re-classifying the Relay snapshot: once an account
// has been enforced, Relay reports the shared pool total on every model, which
// no longer looks like a Free pool. The Free baseline is therefore rebuilt
// deterministically, and the Relay sync only pushes it out.
func (h *AccountAdminHandler) HandleCommercialBaselineRepair(w http.ResponseWriter, r *http.Request) {
	store, ok := h.requireCommercialStore(w, r)
	if !ok {
		return
	}
	if r.Method != http.MethodPost {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		UIDs  []int64 `json:"uids"`
		All   bool    `json:"all"`
		Apply bool    `json:"apply"`
		Limit int     `json:"limit"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid repair request"})
		return
	}
	if !req.All && len(req.UIDs) == 0 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "uids or all is required"})
		return
	}
	repairStore, ok := store.(CommercialRelayBaselineRepairStore)
	if !ok {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "baseline repair store unavailable"})
		return
	}
	baselineStore, ok := store.(commercialRelayBaselineStore)
	if !ok {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "baseline store unavailable"})
		return
	}
	limit := req.Limit
	if limit <= 0 || limit > 100 {
		limit = 25
	}
	candidates, err := repairStore.ListCommercialRelayLegacyBaselines()
	if err != nil {
		writeAccountAdminJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	wanted := make(map[int64]bool, len(req.UIDs))
	for _, uid := range req.UIDs {
		if uid > 0 {
			wanted[uid] = true
		}
	}
	results := make([]commercialBaselineRepairEntry, 0, len(candidates))
	pending := make([]*types.CommercialRelayBaselineCandidate, 0, len(candidates))
	skipped := 0
	for _, candidate := range candidates {
		if candidate == nil {
			continue
		}
		if !req.All && !wanted[candidate.UID] {
			continue
		}
		if reason := commercialRelayBaselineRepairBlocker(candidate); reason != "" {
			results = append(results, commercialBaselineRepairEntry{
				UID: candidate.UID, Action: "skipped", Reason: reason,
				TotalCNY: commercialRelayBudgetTotal(candidate.Budgets),
			})
			skipped++
			continue
		}
		pending = append(pending, candidate)
	}
	remaining := 0
	if req.Apply && len(pending) > limit {
		remaining = len(pending) - limit
		pending = pending[:limit]
	}
	repaired, failed := 0, 0
	for index, candidate := range pending {
		entry := commercialBaselineRepairEntry{
			UID:      candidate.UID,
			TotalCNY: commercialRelayBudgetTotal(candidate.Budgets),
		}
		if !req.Apply {
			entry.Action = "would-repair"
			results = append(results, entry)
			continue
		}
		if err := r.Context().Err(); err != nil {
			// The request is gone; stop before revoking anything else. The
			// remaining accounts are reported so the caller can resume.
			remaining += len(pending) - index
			break
		}
		revoked, err := repairStore.RevokeCommercialRelayLegacyBaseline(candidate.UID, "撤销误判的内部保留套餐基线，重建免费版")
		if err != nil {
			entry.Action = "failed"
			entry.Reason = err.Error()
			failed++
			results = append(results, entry)
			continue
		}
		if !revoked {
			entry.Action = "skipped"
			entry.Reason = "baseline was already repaired"
			skipped++
			results = append(results, entry)
			continue
		}
		// Rebuild deterministically instead of re-classifying the Relay
		// snapshot, which reports the shared pool total on every model once
		// the account has been enforced.
		created, err := baselineStore.EnsureCommercialRelayBaseline(
			candidate.UID, commercialRelayBaselineProfileFree, commercialRelayFreeBudgetsCopy(), candidate.StartsAt)
		if err != nil {
			entry.Action = "failed"
			entry.Reason = "baseline revoked but Free baseline could not be created: " + err.Error()
			failed++
			results = append(results, entry)
			continue
		}
		entry.Action = "repaired"
		if !created {
			entry.Action = "failed"
			entry.Reason = "baseline revoked but another active baseline already exists"
			failed++
			results = append(results, entry)
			continue
		}
		if h.commercialRelaySyncer != nil {
			if _, syncErr := h.commercialRelaySyncer.SyncUID(r.Context(), candidate.UID); syncErr != nil {
				// The Free baseline exists locally; the scheduled sync retries
				// the push. Surface it without failing the batch.
				entry.Reason = "Free baseline created but relay sync failed: " + syncErr.Error()
			}
		}
		repaired++
		results = append(results, entry)
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{
		"applied":   req.Apply,
		"repaired":  repaired,
		"skipped":   skipped,
		"failed":    failed,
		"remaining": remaining,
		"limit":     limit,
		"results":   results,
	})
}

func (h *AccountAdminHandler) buildCommercialRelayDryRun(ctx context.Context, store CommercialStore, uid int64) (*commercialRelayDryRun, error) {
	summary, err := store.GetCommercialSummary(uid)
	if err != nil {
		return nil, fmt.Errorf("load commercial summary: %w", err)
	}
	var relayUser *commercialRelayUsageUser
	if h.relayAdmin != nil {
		user, err := h.fetchCommercialRelayUsage(ctx, uid)
		if err != nil {
			return nil, fmt.Errorf("load relay usage: %w", err)
		}
		relayUser = user
	}
	originalSummary := summary
	trialEnabled := commercialFreeTerraTrialEnabled(summary, time.Now().UTC())
	if trialEnabled {
		summary = commercialSummaryWithTerraTrial(summary)
	}
	summary = commercialRelaySummaryWithRestrictedModels(ctx, h.modelCatalog, summary)
	creditModels, err := creditRelayScopeModels(ctx, store, uid, h.modelCatalog)
	if err != nil {
		return nil, fmt.Errorf("load credit model scope permissions: %w", err)
	}
	dryRun := compareCommercialRelayBudgets(uid, summary, relayUser)
	dryRun.Summary = originalSummary
	dryRun.ProposedFreeTerraTrial = trialEnabled
	if relayUser != nil {
		dryRun.FreeTerraTrial = relayUser.Limits.FreeTerraTrial
	}
	var managed []*types.CommercialManagedRelayBudget
	var managedErr error
	if managedStore, ok := store.(CommercialRelayManagedStore); ok {
		managed, managedErr = managedStore.ListCommercialManagedRelayBudgets(uid)
		if managedErr == nil {
			plannedUpdates, _ := commercialRelayManagedPlan(uid, summary, relayUser, managed)
			if h.commercialRelayEnforcedFor(uid) {
				plannedUpdates, _ = commercialRelaySharedManagedPlan(uid, summary, relayUser, managed)
			}
			dryRun.ProposedUpdates = plannedUpdates
			dryRun.ProposedModelScopes = commercialRelayModelScopes(summary, relayUser, managed, creditModels...)
			for _, item := range managed {
				if item == nil || summary.TotalsByModel[item.Model] > 0 {
					continue
				}
				if commercialRelayScopeOwnsModels(dryRun.ProposedModelScopes, item.AllowedModels) {
					continue
				}
				needsUpdate := true
				for index := range dryRun.Comparisons {
					row := &dryRun.Comparisons[index]
					if row.Model == item.Model && commercialManagedBudgetKey(row.Provider, row.AllowedModels) == commercialManagedBudgetKey(item.Provider, item.AllowedModels) {
						if nearlyEqual(row.RelayLimit, commercialRelayBlockedLimit) {
							row.Status = "managed_blocked"
							needsUpdate = false
						} else {
							row.Status = "managed_expired"
						}
					}
				}
				if needsUpdate {
					dryRun.ProposedUpdates = append(dryRun.ProposedUpdates, commercialRelayProviderBudgetUpdate{
						Provider: item.Provider, AllowedModels: append([]string(nil), item.AllowedModels...),
						MaxLimit: commercialRelayBlockedLimit, ResetDuration: defaultRelayResetDuration(item.ResetDuration),
					})
				}
			}
			var currentScopes []commercialRelayModelScope
			if relayUser != nil {
				currentScopes = relayUser.Limits.ModelScopes
			}
			dryRun.CanApply = len(dryRun.ProposedUpdates) > 0 || !commercialRelayModelScopesMatch(currentScopes, dryRun.ProposedModelScopes)
		}
	}
	dryRun.EnforceEnabled = h.commercialRelayEnforcedFor(uid)
	if relayUser != nil && relayUser.Limits.FreeTerraTrial != nil && relayUser.Limits.FreeTerraTrial.Enabled != trialEnabled {
		dryRun.CanApply = true
	}
	if dryRun.EnforceEnabled && summary != nil {
		for index := range dryRun.Comparisons {
			row := &dryRun.Comparisons[index]
			if summary.TotalsByModel[row.Model] <= 0 {
				continue
			}
			row.CommercialLimit = commercialRelaySharedLimit(summary)
			if trialEnabled && normalizeRelayModelName(row.Model) == normalizeRelayModelName(commercialTerraTrialModel) {
				row.CommercialLimit = 100
				if trial := dryRun.FreeTerraTrial; trial != nil && trial.Enabled {
					row.RelayLimit = trial.MaxLimit
					row.RelayUsage = trial.CurrentUsage
					row.ResetDuration = "never"
				}
			}
			row.Delta = row.CommercialLimit - row.RelayLimit
			row.Remaining = math.Max(0, row.RelayLimit-row.RelayUsage)
			if nearlyEqual(row.CommercialLimit, row.RelayLimit) {
				row.Status = "match"
			} else {
				row.Status = "mismatch"
			}
		}
	}
	dryRun.RelayAdminConfigured = h.relayAdmin != nil
	if h.relayAdmin == nil {
		dryRun.Note = "relay admin is not configured; only commercial ledger was loaded"
	} else if relayUser == nil {
		dryRun.Note = "relay key was not found; create the user's relay key before enforcing commercial quota"
	} else if !dryRun.EnforceEnabled {
		dryRun.Note = "dry-run only; enable CATS_RELAY_COMMERCIAL_ENFORCE_ENABLED=1 or include this uid in CATS_RELAY_COMMERCIAL_ENFORCE_UIDS before applying to relay-admin"
	} else {
		dryRun.Note = "enforce is enabled; apply will write provider_config_budgets to relay-admin"
	}
	return dryRun, nil
}

func (h *AccountAdminHandler) commercialRelayEnforcedFor(uid int64) bool {
	return h != nil && (h.commercialEnforceEnabled || h.commercialEnforceUIDs[uid])
}

func (h *AccountAdminHandler) fetchCommercialRelayUsage(ctx context.Context, uid int64) (*commercialRelayUsageUser, error) {
	return fetchRelayUsageForUID(ctx, h.relayAdmin, uid)
}

func compareCommercialRelayBudgets(uid int64, summary *types.CommercialSummary, relayUser *commercialRelayUsageUser) *commercialRelayDryRun {
	dryRun := &commercialRelayDryRun{UID: uid, Summary: summary}
	proposedByKey := map[string]commercialRelayProviderBudgetUpdate{}
	if summary == nil {
		summary = &types.CommercialSummary{UID: uid, TotalsByModel: map[string]float64{}}
		dryRun.Summary = summary
	}
	relayByModel := map[string][]commercialRelayModelLimit{}
	if relayUser != nil {
		dryRun.RelayKeyConfigured = relayUser.Configured
		dryRun.RelayUsername = relayUser.Username
		dryRun.RelayKey = relayUser.Key
		dryRun.RelayGovernanceError = relayUser.GovernanceError
		for _, limit := range relayUser.Limits.ModelLimits {
			model := strings.TrimSpace(limit.Model)
			if model == "" || model == "*" {
				continue
			}
			relayByModel[model] = append(relayByModel[model], limit)
		}
	}
	commercialModels := map[string]bool{}
	for model, amount := range summary.TotalsByModel {
		model = strings.TrimSpace(model)
		if model == "" || amount <= 0 {
			continue
		}
		commercialModels[model] = true
		limits := relayByModel[model]
		limit, ok := bestCommercialRelayLimit(limits)
		row := relayComparisonForModel(model, commercialLimitForRelayConfig(summary, amount, limit), limit, ok)

		var aliasRowsNeedingSync []commercialRelayBudgetComparison
		for _, aliasLimit := range limits {
			aliasRow := relayComparisonForModel(model, commercialLimitForRelayConfig(summary, amount, aliasLimit), aliasLimit, true)
			if !commercialRelayShouldSync(aliasRow) {
				continue
			}
			aliasRowsNeedingSync = append(aliasRowsNeedingSync, aliasRow)
			update := commercialRelayProviderBudgetUpdate{
				Provider:      aliasRow.Provider,
				AllowedModels: aliasRow.AllowedModels,
				MaxLimit:      aliasRow.CommercialLimit,
				ResetDuration: defaultRelayResetDuration(aliasRow.ResetDuration),
			}
			proposedByKey[commercialManagedBudgetKey(update.Provider, update.AllowedModels)] = update
		}
		if len(aliasRowsNeedingSync) > 0 && row.Status == "match" {
			row.Status = "mismatch"
			row.Delta = aliasRowsNeedingSync[0].Delta
		}
		dryRun.Comparisons = append(dryRun.Comparisons, row)
	}
	for model, limits := range relayByModel {
		if commercialModels[model] {
			continue
		}
		for _, limit := range limits {
			if limit.Budget.MaxLimit <= 0 {
				continue
			}
			dryRun.Comparisons = append(dryRun.Comparisons, commercialRelayBudgetComparison{
				Model:         model,
				Provider:      limit.Provider,
				AllowedModels: limit.AllowedModels,
				Status:        "relay_only",
				RelayLimit:    limit.Budget.MaxLimit,
				RelayUsage:    limit.Budget.CurrentUsage,
				Remaining:     math.Max(0, limit.Budget.MaxLimit-limit.Budget.CurrentUsage),
				Delta:         -limit.Budget.MaxLimit,
				ResetDuration: limit.Budget.ResetDuration,
				Syncable:      true,
			})
		}
	}
	for _, update := range proposedByKey {
		dryRun.ProposedUpdates = append(dryRun.ProposedUpdates, update)
	}
	sort.Slice(dryRun.ProposedUpdates, func(i, j int) bool {
		return commercialManagedBudgetKey(dryRun.ProposedUpdates[i].Provider, dryRun.ProposedUpdates[i].AllowedModels) < commercialManagedBudgetKey(dryRun.ProposedUpdates[j].Provider, dryRun.ProposedUpdates[j].AllowedModels)
	})
	dryRun.CanApply = len(dryRun.ProposedUpdates) > 0
	return dryRun
}

func commercialLimitForRelayConfig(summary *types.CommercialSummary, fallback float64, limit commercialRelayModelLimit) float64 {
	if summary == nil || (!limit.SharedBudget && len(limit.AllowedModels) <= 1) {
		return fallback
	}
	total := 0.0
	seen := map[string]bool{}
	for _, model := range limit.AllowedModels {
		model = strings.TrimSpace(model)
		if model == "" || model == "*" || seen[model] {
			continue
		}
		seen[model] = true
		total += summary.TotalsByModel[model]
	}
	if total > 0 {
		return total
	}
	return fallback
}

func bestCommercialRelayLimit(limits []commercialRelayModelLimit) (commercialRelayModelLimit, bool) {
	if len(limits) == 0 {
		return commercialRelayModelLimit{}, false
	}
	best := limits[0]
	for _, limit := range limits[1:] {
		if limit.Budget.MaxLimit > best.Budget.MaxLimit {
			best = limit
		}
	}
	return best, true
}

func commercialRelayShouldSync(row commercialRelayBudgetComparison) bool {
	if !row.Syncable {
		return false
	}
	if row.Status == "mismatch" {
		return true
	}
	if row.Status == "over_limit" {
		return math.Abs(row.RelayLimit-row.CommercialLimit) > 0.000001
	}
	return false
}

func relayComparisonForModel(model string, amount float64, limit commercialRelayModelLimit, found bool) commercialRelayBudgetComparison {
	row := commercialRelayBudgetComparison{
		Model:           model,
		Status:          "missing_relay_budget",
		CommercialLimit: amount,
		Delta:           amount,
	}
	if !found {
		return row
	}
	row.Provider = limit.Provider
	row.AllowedModels = limit.AllowedModels
	row.RelayLimit = limit.Budget.MaxLimit
	row.RelayUsage = limit.Budget.CurrentUsage
	row.Remaining = math.Max(0, limit.Budget.MaxLimit-limit.Budget.CurrentUsage)
	row.Delta = amount - limit.Budget.MaxLimit
	row.ResetDuration = limit.Budget.ResetDuration
	row.Syncable = row.Provider != "" && len(row.AllowedModels) > 0
	if nearlyEqual(amount, limit.Budget.MaxLimit) {
		row.Status = "match"
	} else {
		row.Status = "mismatch"
	}
	if amount > 0 && limit.Budget.CurrentUsage > amount+0.000001 {
		row.Status = "over_limit"
		row.Remaining = 0
	}
	if !row.Syncable {
		row.Status = "missing_relay_budget"
	}
	return row
}

func nearlyEqual(a, b float64) bool {
	return math.Abs(a-b) < 0.000001
}

func defaultRelayResetDuration(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "1M"
	}
	return value
}

var commercialSlugPattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$`)
var commercialCodePattern = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{3,63}$`)

// commercialOfficialPaidPlanSlugs names the plans whose model set follows the
// relay. Which models those plans sell is no longer written down here: the
// relay catalog is the source of truth, so a model onboarded on the relay
// becomes sellable with no control-plane change. Only the plan identities stay
// pinned, because "this slug is an official paid plan" is a business fact, not
// a model fact.
//
// The retired ¥399 / ¥799 line stays listed so editing one still cannot invent
// a model or move its total. The current line must be listed too, otherwise the
// protection would only cover the first package of the line — which is how
// `catsco-standard`, `catsco-advanced` and `catsco-team` shipped unguarded.
var commercialOfficialPaidPlanSlugs = map[string]struct{}{
	// Current packages (prices 59 / 99 / 159 / 599).
	"catsco-basic":    {},
	"catsco-standard": {},
	"catsco-advanced": {},
	"catsco-team":     {},
	// Retired packages still held by their buyers.
	"catsco-personal":     {},
	"catsco-pro":          {},
	"catsco-team-monthly": {},
}

// IsCommercialOfficialPaidPlanSlug reports whether a slug is one of the plans
// whose model set must track the relay catalog.
func IsCommercialOfficialPaidPlanSlug(slug string) bool {
	_, ok := commercialOfficialPaidPlanSlugs[strings.TrimSpace(slug)]
	return ok
}

// validateOfficialPaidPlanModels guards an official paid plan's model budgets.
//
// The relay catalog replaces the whitelist that used to live here, so a new
// model needs no code change. Three things are still enforced:
//
//  1. every model must be sellable on the relay (no invented model names)
//  2. every budget must be positive (a zero-budget model is a plan that
//     advertises a model it will immediately refuse)
//  3. the total must not move, which is what catches a reconcile bug or a
//     mistyped per-model value silently changing what every buyer receives
//
// currentTotal is the plan's present total, read by the caller from the plan it
// already loaded, so this adds no query of its own. A nil currentTotal means
// the plan does not exist yet: a brand-new official plan has no prior total to
// preserve, so the submitted total becomes its baseline.
func validateOfficialPaidPlanModels(slug string, budgets map[string]float64, catalog []string, currentTotal *float64) error {
	if !IsCommercialOfficialPaidPlanSlug(slug) {
		return nil
	}
	if len(catalog) == 0 {
		return fmt.Errorf("relay model catalog is unavailable; cannot verify the official plan model set")
	}
	sellable := make(map[string]struct{}, len(catalog))
	for _, model := range catalog {
		sellable[strings.ToLower(strings.TrimSpace(model))] = struct{}{}
	}
	if len(budgets) == 0 {
		return fmt.Errorf("official paid plan must contain at least one model")
	}
	total := 0.0
	for model, amount := range budgets {
		if _, ok := sellable[strings.ToLower(strings.TrimSpace(model))]; !ok {
			return fmt.Errorf("official paid plan model %s is not offered by the relay", model)
		}
		if amount <= 0 {
			return fmt.Errorf("official paid plan model %s must have a positive budget", model)
		}
		total += amount
	}
	if currentTotal == nil {
		return nil
	}
	if math.Abs(total-*currentTotal) > 0.000001 {
		return fmt.Errorf(
			"official paid plan model budgets must keep the current total %.2f, got %.2f",
			*currentTotal, total,
		)
	}
	return nil
}

// commercialPlanBudgetsTotal sums a plan's per-model budgets. Paid plans share
// one pool across their models, so this sum is the plan's advertised total.
func commercialPlanBudgetsTotal(budgets map[string]float64) float64 {
	total := 0.0
	for _, amount := range budgets {
		total += amount
	}
	return total
}

// commercialPlanBySlug finds a plan in an already-loaded list.
func commercialPlanBySlug(plans []*types.CommercialPlan, slug string) *types.CommercialPlan {
	slug = strings.TrimSpace(slug)
	for _, plan := range plans {
		if plan != nil && strings.TrimSpace(plan.Slug) == slug {
			return plan
		}
	}
	return nil
}

// commercialPlanForSave returns the stored plan a save is about to overwrite, or
// nil when the slug is new. The caller reuses it for both the total guard and
// the auto-update default, so a save reads the plan list once.
func (h *AccountAdminHandler) commercialPlanForSave(store CommercialStore, slug string) *types.CommercialPlan {
	plans, err := store.ListCommercialPlans(true)
	if err != nil {
		return nil
	}
	return commercialPlanBySlug(plans, slug)
}

// validateOfficialPaidPlanSave validates an official paid plan's model budgets
// against the live relay catalog, preserving the plan's current total.
//
// existingPlan is the plan being overwritten (nil for a new slug). Its total is
// the baseline, so this adds no query of its own: paid plans are few and a save
// is an operator action, not a request-path operation.
func (h *AccountAdminHandler) validateOfficialPaidPlanSave(slug string, budgets map[string]float64, existingPlan *types.CommercialPlan) error {
	for model := range budgets {
		target := types.RestrictedLegacyModel(model)
		if target == "" {
			continue
		}
		if model != target || !types.GPT62SolLegacyPlan(slug) || existingPlan == nil ||
			existingPlan.ModelBudgets[model] <= 0 || !h.modelCatalog.RestrictedLegacyModelEnabled(context.Background(), target) {
			return fmt.Errorf("%s is managed by the legacy plan reconcile", target)
		}
	}
	if !IsCommercialOfficialPaidPlanSlug(slug) {
		return nil
	}
	if h.modelCatalog == nil {
		return fmt.Errorf("relay model catalog is not configured; cannot verify the official plan model set")
	}
	catalog, _, err := h.modelCatalog.Models(context.Background())
	if err != nil {
		return fmt.Errorf("relay model catalog is unavailable: %w", err)
	}
	for model, amount := range budgets {
		if amount > 0 && types.RestrictedLegacyModel(model) != "" {
			catalog = append(catalog, model)
		}
	}
	var currentTotal *float64
	if existingPlan != nil {
		total := commercialPlanBudgetsTotal(existingPlan.ModelBudgets)
		currentTotal = &total
	}
	return validateOfficialPaidPlanModels(slug, budgets, catalog, currentTotal)
}

func parseCommercialBudgets(value map[string]float64) map[string]float64 {
	out := map[string]float64{}
	for model, amount := range value {
		model = strings.TrimSpace(model)
		if model == "" || amount <= 0 {
			continue
		}
		out[model] = amount
	}
	return out
}

func (h *AccountAdminHandler) requireCommercialStore(w http.ResponseWriter, r *http.Request) (CommercialStore, bool) {
	if _, serviceAuthorized := commercialOpsServiceFromRequest(r); !serviceAuthorized {
		if !h.requireLocal(w, r) {
			return nil, false
		}
	}
	if h.commercial == nil {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "commercial store unavailable"})
		return nil, false
	}
	return h.commercial, true
}

// sellableModelCatalog reports every model a plan may sell, with the source the
// modelCatalogForEditor reports the models the plan editor may offer: the
// sellable catalog plus the internal-only names an internal/custom package may
// keep. They are returned separately so the page can label them, exactly as the
// relay classifies them.
func (h *AccountAdminHandler) modelCatalogForEditor() ([]string, []string, string, error) {
	if h.modelCatalog == nil {
		return nil, nil, "", fmt.Errorf("relay model catalog is not configured")
	}
	models, internalOnly, _, source, err := h.modelCatalog.Catalog(context.Background())
	if err != nil {
		return nil, nil, "", err
	}
	return models, internalOnly, source, nil
}

func (h *AccountAdminHandler) HandleCommercialPlans(w http.ResponseWriter, r *http.Request) {
	store, ok := h.requireCommercialStore(w, r)
	if !ok {
		return
	}
	if r.URL.Query().Get("view") != "" || r.URL.Query().Get("action") != "" {
		h.handleCommercialPlanManagement(w, r, store)
		return
	}
	switch r.Method {
	case http.MethodGet:
		plans, err := store.ListCommercialPlans(true)
		if err != nil {
			writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list plans"})
			return
		}
		// The console renders one checkbox per model a plan may carry. It used to
		// carry a hardcoded list, so a model onboarded on the relay was not offered
		// there until the console was redeployed - an operator could not add the new
		// model to a plan even though the relay already sold it. Shipping the
		// catalog with the plans keeps the editor and the reconcile reading the same
		// source, and the internal-only list travels with it because the editor must
		// offer those too: an internal package keeps gpt-6.1-sol, which is routable
		// but deliberately not sellable.
		response := map[string]interface{}{"plans": plans}
		if catalog, internalOnly, source, catalogErr := h.modelCatalogForEditor(); catalogErr != nil {
			// An absent catalog leaves the editor on the plan's stored models
			// rather than showing an empty picker the operator could save.
			log.Printf("commercial plan editor model catalog unavailable: %v", catalogErr)
			response["model_catalog_error"] = catalogErr.Error()
		} else {
			response["model_catalog"] = catalog
			response["internal_only_models"] = internalOnly
			response["model_catalog_source"] = source
		}
		writeAccountAdminJSON(w, http.StatusOK, response)
	case http.MethodPost:
		var req struct {
			Slug                   string             `json:"slug"`
			Name                   string             `json:"name"`
			Description            string             `json:"description"`
			PriceFen               int64              `json:"price_fen"`
			Currency               string             `json:"currency"`
			SaleState              string             `json:"sale_state"`
			PurchaseLimit          int                `json:"purchase_limit"`
			MonthlyBudget          float64            `json:"monthly_budget_cny"`
			ModelCreditUnits       *int64             `json:"model_credit_units"`
			RealCostCNY            float64            `json:"real_cost_cny"`
			ModelBudgets           map[string]float64 `json:"model_budgets"`
			InternalQuota          int64              `json:"internal_quota_tokens"`
			TokenQuota             int64              `json:"token_quota"`
			TokenQuotaDuration     string             `json:"token_quota_duration"`
			DurationDays           int                `json:"duration_days"`
			State                  int                `json:"state"`
			SortOrder              int                `json:"sort_order"`
			CloudWorkerBillingMode string             `json:"cloud_worker_billing_mode"`
			// Pointer so an absent field keeps the plan's current fleet
			// instead of decoding to "" and landing on private_nat.
			CloudWorkerDeploymentProfile *string `json:"cloud_worker_deployment_profile"`
			// Empty keeps the fleet default; the editor sends "light"/"standard"/
			// "pro"/"heavy" to pin a slot size. Pointer for the same reason as the
			// fleet: an editor that does not know the field must not clear it.
			CloudWorkerRuntimePlan *string `json:"cloud_worker_runtime_plan"`
			// 0 keeps the derived window (7d→3, longer→7); a positive value pins it.
			CloudWorkerRetentionDays int `json:"cloud_worker_retention_days"`
			// Pointer so an absent field keeps the plan's current setting instead of
			// decoding to false and silently stripping the machine from a package
			// that is already on sale.
			CloudWorkerIncluded *bool `json:"cloud_worker_included"`
			// Rung on the upgrade ladder; 0 (or absent) keeps it off the ladder.
			// A pointer distinguishes "leave it alone" from "take it off".
			PlanTier *int `json:"plan_tier"`
			// Pointer so an absent field keeps the plan's current setting
			// instead of decoding to false and silently pinning the plan.
			AutoUpdateModels *bool `json:"auto_update_models"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid plan request"})
			return
		}
		req.Slug = strings.TrimSpace(req.Slug)
		req.Name = strings.TrimSpace(req.Name)
		if !commercialSlugPattern.MatchString(req.Slug) {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid plan slug"})
			return
		}
		if req.Name == "" {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "plan name is required"})
			return
		}
		if req.MonthlyBudget < 0 || req.RealCostCNY < 0 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "monthly budget and real cost must be non-negative"})
			return
		}
		if req.PriceFen < 0 || req.PurchaseLimit < 0 || req.InternalQuota < 0 || req.TokenQuota < 0 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "price, purchase limit, internal quota and token quota must be non-negative"})
			return
		}
		req.Currency = strings.ToUpper(strings.TrimSpace(req.Currency))
		if req.Currency == "" {
			req.Currency = "CNY"
		}
		if req.Currency != "CNY" {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "only CNY plans are supported"})
			return
		}
		req.SaleState = strings.ToLower(strings.TrimSpace(req.SaleState))
		if req.SaleState == "" {
			req.SaleState = "hidden"
		}
		if req.SaleState != "hidden" && req.SaleState != "test" && req.SaleState != "public" {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported sale state"})
			return
		}
		if req.State != 0 && req.State != 1 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported plan state"})
			return
		}
		if req.DurationDays < -1 || (req.DurationDays == -1 && (req.SaleState != "hidden" || req.PriceFen != 0)) {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "永久套餐仅限隐藏、免费发放的内部套餐"})
			return
		}
		modelBudgets := parseCommercialBudgets(req.ModelBudgets)
		existingPlan := h.commercialPlanForSave(store, req.Slug)
		modelCreditUnits := int64(0)
		if existingPlan != nil {
			modelCreditUnits = existingPlan.ModelCreditUnits
		}
		if req.ModelCreditUnits != nil {
			modelCreditUnits = *req.ModelCreditUnits
		}
		if modelCreditUnits < 0 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "model_credit_units must be non-negative"})
			return
		}
		if modelCreditUnits > 0 && (req.MonthlyBudget > 0 || len(modelBudgets) > 0) {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "credit plans cannot also configure CNY model budgets"})
			return
		}
		if modelCreditUnits > 0 && req.SaleState == "public" && !commercialCreditPlanSaleGatesOpen() {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "credit plans can only be public when CATSCO_CREDIT_PLAN_SALE_ENABLED is set and CATSCO_RELAY_CREDIT_PEER_SECRET configures relay credit settlement"})
			return
		}
		if err := h.validateOfficialPaidPlanSave(req.Slug, modelBudgets, existingPlan); err != nil {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		deploymentProfile, err := resolvePlanDeploymentProfile(existingPlan, req.CloudWorkerDeploymentProfile)
		if err != nil {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		billing, validBilling := types.NormalizeCloudWorkerBilling(req.CloudWorkerBillingMode)
		if !validBilling {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid cloud worker billing mode"})
			return
		}
		// A shared container has no cloud subscription to buy: the package window
		// is the only billing dimension. Collapse the field before the trial-only
		// rule so packed plans never carry an on-demand flag into the ECS path.
		billing = types.CloudWorkerBillingForProfile(deploymentProfile, billing)
		if billing == types.CloudWorkerOnDemand && req.SaleState != "hidden" {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "按量试用仅可用于隐藏的内部套餐"})
			return
		}
		// An absent auto_update_models keeps the plan's current setting; a new
		// plan follows the relay by default, matching the column default.
		autoUpdateModels := true
		if existingPlan != nil {
			autoUpdateModels = existingPlan.AutoUpdateModels
		}
		if req.AutoUpdateModels != nil {
			autoUpdateModels = *req.AutoUpdateModels
		}
		if req.CloudWorkerRetentionDays < 0 || req.CloudWorkerRetentionDays > 90 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "cloud worker retention days must be within 0-90"})
			return
		}
		// An absent flag keeps the plan's current setting; a new plan defaults to
		// token-only, matching the column default. Making the operator say it
		// explicitly is deliberate: accidentally minting machines is expensive,
		// accidentally not minting them is a support ticket.
		cloudWorkerIncluded := resolvePlanIncludesWorker(existingPlan, req.CloudWorkerIncluded)
		planTier := 0
		if existingPlan != nil {
			planTier = existingPlan.PlanTier
		}
		if req.PlanTier != nil {
			if *req.PlanTier < 0 {
				writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "plan tier must be non-negative"})
				return
			}
			planTier = *req.PlanTier
		}
		runtimePlan, runtimePlanErr := resolvePlanRuntimePlan(existingPlan, req.CloudWorkerRuntimePlan)
		if runtimePlanErr != nil {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported cloud worker runtime plan"})
			return
		}
		if !commercialRetailWorkerConfigurationValid(req.Slug, cloudWorkerIncluded, deploymentProfile, runtimePlan) {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "V1/V2/V3 retail plans must include a packed_shared light worker; machine upgrades are separate"})
			return
		}
		id, err := store.CreateCommercialPlan(&types.CommercialPlan{
			Slug:                         req.Slug,
			Name:                         req.Name,
			Description:                  req.Description,
			PriceFen:                     req.PriceFen,
			Currency:                     req.Currency,
			SaleState:                    req.SaleState,
			PurchaseLimit:                req.PurchaseLimit,
			MonthlyBudget:                req.MonthlyBudget,
			ModelCreditUnits:             modelCreditUnits,
			RealCostCNY:                  req.RealCostCNY,
			ModelBudgets:                 modelBudgets,
			InternalQuotaTokens:          req.InternalQuota,
			TokenQuota:                   req.TokenQuota,
			TokenQuotaDuration:           req.TokenQuotaDuration,
			CloudWorkerBillingMode:       billing,
			CloudWorkerDeploymentProfile: deploymentProfile,
			CloudWorkerRetentionDays:     req.CloudWorkerRetentionDays,
			CloudWorkerIncluded:          cloudWorkerIncluded,
			PlanTier:                     planTier,
			CloudWorkerRuntimePlan:       runtimePlan,
			DurationDays:                 req.DurationDays,
			State:                        req.State,
			SortOrder:                    req.SortOrder,
			AutoUpdateModels:             autoUpdateModels,
		})
		if err != nil {
			writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to save plan"})
			return
		}
		plans, _ := store.ListCommercialPlans(true)
		writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "id": id, "plans": plans})
	default:
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func (h *AccountAdminHandler) HandleCommercialInvites(w http.ResponseWriter, r *http.Request) {
	store, ok := h.requireCommercialStore(w, r)
	if !ok {
		return
	}
	switch r.Method {
	case http.MethodGet:
		invites, err := store.ListCommercialInviteCodes(80)
		if err != nil {
			writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list invite codes"})
			return
		}
		writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"invites": invites})
	case http.MethodPost:
		var req struct {
			Code               string `json:"code"`
			CreateOnly         bool   `json:"create_only"`
			ReplanOnly         bool   `json:"replan_only"`
			PlanID             int64  `json:"plan_id"`
			MaxRedemptions     int    `json:"max_redemptions"`
			Count              int    `json:"count"`
			CloudWorkerCredits *int   `json:"cloud_worker_credits"`
			// Gift credit is the invite's own amount; absent means "the default
			// 20-credit gift for a credit package, none for a legacy package".
			ModelCreditUnits       *int64 `json:"model_credit_units"`
			CloudWorkerProfile     string `json:"cloud_worker_profile"`
			CloudWorkerBillingMode string `json:"cloud_worker_billing_mode"`
			State                  int    `json:"state"`
			ExpiresAt              string `json:"expires_at"`
			Note                   string `json:"note"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid invite request"})
			return
		}
		count := req.Count
		if count == 0 {
			count = 1
		}
		if count < 0 || count > 50 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "count must be between 1 and 50"})
			return
		}
		code := strings.ToUpper(strings.TrimSpace(req.Code))
		if count > 1 && code != "" {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "batch generation does not accept a custom code"})
			return
		}
		if code == "" {
			req.CreateOnly = true
		} else if !commercialCodePattern.MatchString(code) {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid invite code"})
			return
		}
		if req.PlanID <= 0 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "plan_id is required"})
			return
		}
		plans, err := store.ListCommercialPlans(true)
		if err != nil {
			writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to validate invite plan"})
			return
		}
		planEnabled := false
		for _, plan := range plans {
			if plan != nil && plan.ID == req.PlanID && plan.State == 0 {
				planEnabled = true
				break
			}
		}
		if !planEnabled {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "plan_id must reference an enabled plan"})
			return
		}
		if req.ReplanOnly {
			if code == "" || req.CreateOnly || count != 1 {
				writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "replan requires one existing invite code"})
				return
			}
			plans, err := store.ListCommercialPlans(true)
			if err != nil {
				writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to validate invite plan"})
				return
			}
			planEnabled := false
			for _, plan := range plans {
				if plan != nil && plan.ID == req.PlanID && plan.State == 0 {
					planEnabled = true
					break
				}
			}
			if !planEnabled {
				writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "plan_id must reference an enabled plan"})
				return
			}
			updater, ok := store.(commercialInvitePlanUpdater)
			if !ok {
				writeAccountAdminJSON(w, http.StatusNotImplemented, map[string]string{"error": "invite replan is not supported by this store"})
				return
			}
			updated, err := updater.UpdateCommercialInvitePlan(code, req.PlanID)
			if err != nil {
				writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to replan invite"})
				return
			}
			if !updated {
				writeAccountAdminJSON(w, http.StatusNotFound, map[string]string{"error": "invite code not found"})
				return
			}
			writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "code": code, "plan_id": req.PlanID})
			return
		}
		if req.State != 0 && req.State != 1 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported invite state"})
			return
		}
		// A nil count means "inherit from the bound plan"; an explicit 0 means a
		// token-only invite. The old `int` field collapsed those two into 0, so a
		// ¥59/¥99/¥159/¥599 package could be handed out by an invite that forgot
		// to set the count and the buyer got no machine at all — silently, because
		// the redemption itself succeeded.
		credits, creditsInherit := 0, req.CloudWorkerCredits == nil
		if req.CloudWorkerCredits != nil {
			credits = *req.CloudWorkerCredits
		}
		if credits < 0 || credits > 100 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "cloud_worker_credits must be between 0 and 100"})
			return
		}
		// The invite's gift credit never inherits the plan's monthly allowance;
		// an absent amount means the default 20-credit gift for a credit package
		// and "no credit" for a legacy package.
		creditUnits, creditUnitsInherit := int64(0), req.ModelCreditUnits == nil
		if req.ModelCreditUnits != nil {
			creditUnits = *req.ModelCreditUnits
		}
		if creditUnits < 0 {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "model_credit_units must be non-negative"})
			return
		}
		var expiresAt *time.Time
		if strings.TrimSpace(req.ExpiresAt) != "" {
			parsed, err := time.Parse(time.RFC3339, strings.TrimSpace(req.ExpiresAt))
			if err != nil {
				writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "expires_at must be RFC3339"})
				return
			}
			expiresAt = &parsed
		}
		profile, valid := types.NormalizeCloudWorkerProfile(req.CloudWorkerProfile)
		if !valid {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid cloud worker profile"})
			return
		}
		// Empty means "inherit from the bound plan", so it must stay empty here;
		// the store re-derives and collapses it once the profile is resolved.
		billing := strings.TrimSpace(req.CloudWorkerBillingMode)
		if billing != "" {
			normalized, ok := types.NormalizeCloudWorkerBilling(billing)
			if !ok {
				writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid cloud worker billing mode"})
				return
			}
			// Shared containers have no cloud subscription; keep the invite free of
			// a machine-billing dimension that the create path would ignore anyway.
			billing = types.CloudWorkerBillingForProfile(profile, normalized)
		}
		createRequest := &types.CommercialInviteCode{
			CreateOnly:                req.CreateOnly,
			PlanID:                    req.PlanID,
			MaxRedemptions:            req.MaxRedemptions,
			CloudWorkerCredits:        credits,
			CloudWorkerCreditsInherit: creditsInherit,
			CloudWorkerProfile:        profile,
			CloudWorkerBillingMode:    billing,
			ModelCreditUnits:          creditUnits,
			ModelCreditUnitsInherit:   creditUnitsInherit,
			State:                     req.State,
			ExpiresAt:                 expiresAt,
			Note:                      req.Note,
		}
		codes := make([]string, 0, count)
		var id int64
		for index := 0; index < count; index++ {
			generated := code
			if generated == "" {
				var err error
				generated, err = generateCommercialInviteCode()
				if err != nil {
					writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to generate invite code"})
					return
				}
			}
			createRequest.Code = generated
			createdID, err := store.CreateCommercialInviteCode(createRequest)
			if err != nil {
				writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to save invite code"})
				return
			}
			id = createdID
			codes = append(codes, generated)
		}
		invites, _ := store.ListCommercialInviteCodes(80)
		writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "id": id, "code": codes[len(codes)-1], "codes": codes, "invites": invites})
	default:
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func generateCommercialInviteCode() (string, error) {
	var random [12]byte
	if _, err := rand.Read(random[:]); err != nil {
		return "", err
	}
	return "CC-" + strings.ToUpper(hex.EncodeToString(random[:])), nil
}

func (h *AccountAdminHandler) HandleCommercialGrant(w http.ResponseWriter, r *http.Request) {
	store, ok := h.requireCommercialStore(w, r)
	if !ok {
		return
	}
	if r.Method != http.MethodPost {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	var req struct {
		UID           int64   `json:"uid"`
		Model         string  `json:"model"`
		AmountCNY     float64 `json:"amount_cny"`
		ResetDuration string  `json:"reset_duration"`
		ExpiresAt     string  `json:"expires_at"`
		Note          string  `json:"note"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid grant request"})
		return
	}
	if req.UID <= 0 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "uid is required"})
		return
	}
	if req.AmountCNY <= 0 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "amount_cny must be positive"})
		return
	}
	summary, err := store.GetCommercialSummary(req.UID)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load current package"})
		return
	}
	legacy := commercialLegacyGrantEligible(summary, time.Now().UTC())
	model, expiresAt, err := resolveCommercialBonusGrant(summary, req.Model, req.ExpiresAt, time.Now().UTC())
	if legacy {
		options := h.commercialGrantOptions(r.Context(), req.UID, summary)
		model, expiresAt, err = resolveCommercialLegacyGrant(options, req.Model, req.ExpiresAt, time.Now().UTC())
	}
	if err != nil {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if !legacy && commercialImageLaneModel(model) {
		// The console only offers live catalog choices, but the API must not
		// accept a stale or hand-written image model name either.
		canonical, catalogErr := h.commercialImageGrantCatalogModel(r.Context(), req.UID, model)
		if catalogErr != nil {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": catalogErr.Error()})
			return
		}
		model = canonical
	}
	grant, err := store.GrantCommercialQuota(&types.CommercialQuotaGrant{
		UID:           req.UID,
		GrantType:     "bonus",
		Model:         model,
		AmountCNY:     req.AmountCNY,
		ResetDuration: req.ResetDuration,
		ExpiresAt:     &expiresAt,
		Note:          req.Note,
	})
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to grant quota"})
		return
	}
	if h.commercialRelaySyncer != nil {
		h.commercialRelaySyncer.Enqueue(req.UID)
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"ok": true, "grant": grant})
}

func resolveCommercialBonusGrant(summary *types.CommercialSummary, requestedModel, requestedExpiry string, now time.Time) (string, time.Time, error) {
	model := strings.TrimSpace(requestedModel)
	if model == "" || model == "*" {
		return "", time.Time{}, fmt.Errorf("model is required for a managed bonus")
	}
	if summary == nil {
		return "", time.Time{}, fmt.Errorf("an active package is required before granting a bonus")
	}

	activeEntitlementsByPlan := map[int64][]*types.CommercialEntitlement{}
	for _, entitlement := range summary.Entitlements {
		if entitlement == nil || entitlement.State != "active" || entitlement.StartsAt.After(now) || entitlement.ExpiresAt == nil || !entitlement.ExpiresAt.After(now) {
			continue
		}
		activeEntitlementsByPlan[entitlement.PlanID] = append(activeEntitlementsByPlan[entitlement.PlanID], entitlement)
	}
	if len(activeEntitlementsByPlan) == 0 {
		// Image add-ons may extend a package that carries no expiry (the Free
		// baseline); the operator supplies the add-on expiry explicitly. Only
		// entitlements that are active right now qualify: expired package rows
		// keep their state, so the date fields are checked instead.
		if commercialImageLaneModel(model) && commercialSummaryHasActiveEntitlement(summary, now) {
			expiresAt, err := commercialImageGrantExpiry(requestedExpiry, now)
			if err != nil {
				return "", time.Time{}, err
			}
			return model, expiresAt, nil
		}
		return "", time.Time{}, fmt.Errorf("an active package with an expiry is required before granting a bonus")
	}

	canonicalModel := ""
	var packageExpiry time.Time
	for _, plan := range summary.Plans {
		if plan == nil {
			continue
		}
		entitlements := activeEntitlementsByPlan[plan.ID]
		if len(entitlements) == 0 {
			continue
		}
		for planModel, amount := range plan.ModelBudgets {
			if amount > 0 && strings.EqualFold(strings.TrimSpace(planModel), model) {
				canonicalModel = strings.TrimSpace(planModel)
				for _, entitlement := range entitlements {
					if entitlement.ExpiresAt.After(packageExpiry) {
						packageExpiry = entitlement.ExpiresAt.UTC()
					}
				}
			}
		}
	}
	if canonicalModel == "" || packageExpiry.IsZero() {
		// Image add-ons can also be granted outside the package's model set.
		if commercialImageLaneModel(model) {
			expiresAt, err := commercialImageGrantExpiry(requestedExpiry, now)
			if err != nil {
				return "", time.Time{}, err
			}
			return model, expiresAt, nil
		}
		return "", time.Time{}, fmt.Errorf("model is not included in the user's active package")
	}

	expiresAt := packageExpiry
	if raw := strings.TrimSpace(requestedExpiry); raw != "" {
		parsed, err := time.Parse(time.RFC3339, raw)
		if err != nil {
			return "", time.Time{}, fmt.Errorf("expires_at must be RFC3339")
		}
		expiresAt = parsed.UTC()
	}
	if !expiresAt.After(now) {
		return "", time.Time{}, fmt.Errorf("expires_at must be in the future")
	}
	if expiresAt.After(packageExpiry) {
		return "", time.Time{}, fmt.Errorf("bonus expiry cannot exceed the current package expiry")
	}
	return canonicalModel, expiresAt, nil
}

// commercialSummaryHasActiveEntitlement reports whether any entitlement is
// active at the given moment. Entitlements are not flipped to "expired" by a
// background job, so the date fields must be checked instead of the state
// alone.
func commercialSummaryHasActiveEntitlement(summary *types.CommercialSummary, now time.Time) bool {
	if summary == nil {
		return false
	}
	for _, entitlement := range summary.Entitlements {
		if entitlement == nil || entitlement.State != "active" || entitlement.StartsAt.After(now) {
			continue
		}
		if entitlement.ExpiresAt == nil || entitlement.ExpiresAt.After(now) {
			return true
		}
	}
	return false
}

// commercialImageLaneModel reports whether a model is carried by the image
// lane. The relay classifies image models by name (the same test backs its
// routes_for_models split), so new image models keep working without a list.
func commercialImageLaneModel(model string) bool {
	return strings.Contains(strings.ToLower(strings.TrimSpace(model)), "image")
}

// commercialImageGrantExpiry validates the operator-supplied expiry for an
// image add-on that is not anchored to a package expiry.
func commercialImageGrantExpiry(raw string, now time.Time) (time.Time, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}, fmt.Errorf("image model grants require an explicit expires_at")
	}
	parsed, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return time.Time{}, fmt.Errorf("expires_at must be RFC3339")
	}
	expiresAt := parsed.UTC()
	if !expiresAt.After(now) {
		return time.Time{}, fmt.Errorf("expires_at must be in the future")
	}
	return expiresAt, nil
}

func (h *AccountAdminHandler) HandleCommercialUserSummary(w http.ResponseWriter, r *http.Request) {
	store, ok := h.requireCommercialStore(w, r)
	if !ok {
		return
	}
	if r.Method != http.MethodGet {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if r.URL.Query().Has("search_by") {
		h.handleCommercialUserFieldSearch(w, r)
		return
	}
	if query := strings.TrimSpace(r.URL.Query().Get("q")); query != "" {
		if h.users == nil {
			writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "user lookup unavailable"})
			return
		}
		// Use the admin lookup so numeric UIDs cannot be displaced by fuzzy
		// username matches, and exact emails resolve complete account records.
		users, err := h.searchUsers(query)
		if err != nil {
			writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to search users"})
			return
		}
		matches := make([]accountUserResponse, 0, len(users))
		for _, user := range users {
			if user != nil {
				matches = append(matches, accountUserPayload(user))
			}
		}
		writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"users": matches})
		return
	}
	uid, err := strconvParsePositiveInt64(r.URL.Query().Get("uid"))
	if err != nil {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid uid"})
		return
	}
	summary, err := store.GetCommercialSummary(uid)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load commercial summary"})
		return
	}
	if summary != nil {
		copy := *summary
		copy.CurrentEntitlement = types.PrimaryCommercialEntitlement(summary.Entitlements, time.Now().UTC())
		summary = &copy
	}
	payload := map[string]interface{}{"summary": summary}
	if r.URL.Query().Get("grant_options") == "1" {
		payload["grant_options"] = h.commercialGrantOptions(r.Context(), uid, summary)
	}
	if h.users != nil {
		if user, userErr := h.users.GetUser(uid); userErr == nil && user != nil {
			payload["user"] = accountUserPayload(user)
		}
	}
	writeAccountAdminJSON(w, http.StatusOK, payload)
}

func (h *AccountAdminHandler) HandleCommercialOrders(w http.ResponseWriter, r *http.Request) {
	store, ok := h.requireCommercialStore(w, r)
	if !ok {
		return
	}
	if r.Method != http.MethodGet {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	paymentStore, ok := store.(CommercialPaymentStore)
	if !ok {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "commercial payment store unavailable"})
		return
	}
	uid := int64(0)
	if raw := strings.TrimSpace(r.URL.Query().Get("uid")); raw != "" {
		parsed, err := strconvParsePositiveInt64(raw)
		if err != nil {
			writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid uid"})
			return
		}
		uid = parsed
	}
	_, _ = paymentStore.CloseExpiredCommercialOrders(100)
	orders, err := paymentStore.ListCommercialOrders(uid, 100)
	if err != nil {
		writeAccountAdminJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list commercial orders"})
		return
	}
	adminOrders := make([]map[string]interface{}, 0, len(orders))
	for _, order := range orders {
		if order == nil {
			continue
		}
		adminOrders = append(adminOrders, map[string]interface{}{
			"order_no":          order.OrderNo,
			"uid":               order.UID,
			"plan_name":         order.PlanName,
			"plan_slug":         order.PlanSlug,
			"amount_fen":        order.AmountFen,
			"channel":           order.Channel,
			"status":            order.Status,
			"provider_trade_no": order.ProviderTradeNo,
			"paid_at":           order.PaidAt,
			"fulfilled_at":      order.FulfilledAt,
			"expires_at":        order.ExpiresAt,
			"closed_at":         order.ClosedAt,
			"refund_request_no": order.RefundRequestNo,
			"refunded_at":       order.RefundedAt,
			"last_error":        order.LastError,
			"created_at":        order.CreatedAt,
		})
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{"orders": adminOrders})
}

func (h *AccountAdminHandler) HandleCommercialOrderRefund(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.requireCommercialStore(w, r); !ok {
		return
	}
	if r.Method != http.MethodPost {
		writeAccountAdminJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if h.commercialPayments == nil {
		writeAccountAdminJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "commercial refund service unavailable"})
		return
	}
	var req struct {
		OrderNo        string `json:"order_no"`
		ConfirmOrderNo string `json:"confirm_order_no"`
		Reason         string `json:"reason"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid refund request"})
		return
	}
	req.OrderNo = strings.TrimSpace(req.OrderNo)
	req.ConfirmOrderNo = strings.TrimSpace(req.ConfirmOrderNo)
	req.Reason = strings.TrimSpace(req.Reason)
	if req.OrderNo == "" || req.ConfirmOrderNo != req.OrderNo {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "confirm_order_no must exactly match order_no"})
		return
	}
	if len([]byte(req.Reason)) > 256 {
		writeAccountAdminJSON(w, http.StatusBadRequest, map[string]string{"error": "refund reason is too long"})
		return
	}
	if req.Reason == "" {
		req.Reason = "CatsCo operator approved full refund"
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	order, changed, err := h.commercialPayments.RefundOrder(ctx, req.OrderNo, req.Reason)
	if err != nil {
		status := http.StatusBadGateway
		switch {
		case errors.Is(err, errCommercialRefundInvalid):
			status = http.StatusBadRequest
		case errors.Is(err, errCommercialRefundNotFound):
			status = http.StatusNotFound
		case errors.Is(err, errCommercialRefundConflict):
			status = http.StatusConflict
		case errors.Is(err, errCommercialRefundUnavailable):
			status = http.StatusServiceUnavailable
		}
		writeAccountAdminJSON(w, status, map[string]interface{}{
			"error":  "commercial refund failed",
			"detail": err.Error(),
			"order":  order,
		})
		return
	}
	writeAccountAdminJSON(w, http.StatusOK, map[string]interface{}{
		"ok":      true,
		"changed": changed,
		"order":   order,
	})
}

func strconvParsePositiveInt64(raw string) (int64, error) {
	raw = strings.TrimSpace(raw)
	var n int64
	if _, err := fmt.Sscan(raw, &n); err != nil || n <= 0 {
		return 0, fmt.Errorf("invalid positive int64")
	}
	return n, nil
}
