package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

const defaultRelayAdminTimeout = 15 * time.Second

type commercialQuotaSummaryStore interface {
	GetCommercialSummary(uid int64) (*types.CommercialSummary, error)
}

type RelayKeyHandler struct {
	admin                     *RelayAdminClient
	deviceModelStatusResolver func(uid int64) (DeviceModelStatus, bool)
	commercialStore           commercialQuotaSummaryStore
	commercialEnforceEnabled  bool
	commercialEnforceUIDs     map[int64]bool
	commercialSyncer          *CommercialRelaySyncer
	// botDefinitionToucher 在 relay key 轮换成功后，把该用户名下每个 bot 的
	// BotDefinition revision 推一格。否则 worker 会一直用物化时缓存的旧 key，
	// 直到有人手工删缓存或换模型（2026-11-06 事故）。
	botDefinitionToucher func(uid int64)
}

func (h *RelayKeyHandler) SetCommercialRelaySyncer(syncer *CommercialRelaySyncer) {
	if h != nil {
		h.commercialSyncer = syncer
	}
}

// SetBotDefinitionToucher 注册"relay key 轮换后强制 worker 重新物化模型配置"的回调。
func (h *RelayKeyHandler) SetBotDefinitionToucher(toucher func(uid int64)) {
	if h != nil {
		h.botDefinitionToucher = toucher
	}
}

type RelayAdminClient struct {
	baseURL string
	token   string
	client  *http.Client
}

type relayAdminError struct {
	status  int
	message string
}

func (e relayAdminError) Error() string {
	return e.message
}

type relayKeyRequest struct {
	Name string `json:"name,omitempty"`
}

type relayKeyProxyRequest struct {
	Name     string `json:"name,omitempty"`
	Username string `json:"username,omitempty"`
	Email    string `json:"email,omitempty"`
}

// defaultRelayKeyName is stable per CatsCompany user while remaining unique
// in Bifrost, where virtual-key names are globally unique.
func defaultRelayKeyName(uid int64) string {
	return fmt.Sprintf("CatsCo API Key %d", uid)
}

type relayKeyResponse struct {
	Configured bool          `json:"configured"`
	Key        *relayKeyInfo `json:"key,omitempty"`
}

type relayKeyInfo struct {
	ID        string  `json:"id"`
	Name      string  `json:"name"`
	Prefix    string  `json:"prefix,omitempty"`
	State     string  `json:"state"`
	Key       string  `json:"key,omitempty"`
	CreatedAt string  `json:"created_at,omitempty"`
	UpdatedAt string  `json:"updated_at,omitempty"`
	RevokedAt *string `json:"revoked_at,omitempty"`
}

type relayUsageResponse struct {
	Configured bool               `json:"configured"`
	Summary    *relayUsageSummary `json:"summary,omitempty"`
}

type relayUsageSummary struct {
	Source           string  `json:"source,omitempty"`
	Model            string  `json:"model"`
	Provider         string  `json:"provider,omitempty"`
	QuotaConfigured  bool    `json:"quota_configured"`
	Percent          float64 `json:"percent"`
	RemainingPercent float64 `json:"remaining_percent"`
	Status           string  `json:"status"`
	ResetDuration    string  `json:"reset_duration,omitempty"`
	LastReset        string  `json:"last_reset,omitempty"`
	// BillingMode 只在实际按 credit 账本计费时为 "credits"；此时百分比、超额
	// 状态和旧额度周期都不下发，前端显示「使用账户点数」。余额本身仍由
	// /api/relay/credits 面板负责，这里不重复展示。
	BillingMode  string  `json:"billing_mode,omitempty"`
	UsedCNY      float64 `json:"-"`
	LimitCNY     float64 `json:"-"`
	RemainingCNY float64 `json:"-"`
}

// MarshalJSON 让 credits 模式的摘要不下发旧额度字段。percent/remaining_percent
// 是没有 omitempty 的 float64（legacy 真正的 0% 必须照常下发），所以只能在
// credits 模式下换一份线上形状：这两个 0 会被前端当成「额度已用完」。
func (s relayUsageSummary) MarshalJSON() ([]byte, error) {
	type legacySummary relayUsageSummary
	if s.BillingMode != botModelBillingModeCredits {
		return json.Marshal(legacySummary(s))
	}
	return json.Marshal(struct {
		Source      string `json:"source,omitempty"`
		Model       string `json:"model"`
		Provider    string `json:"provider,omitempty"`
		Status      string `json:"status"`
		BillingMode string `json:"billing_mode,omitempty"`
	}{
		Source:      s.Source,
		Model:       s.Model,
		Provider:    s.Provider,
		Status:      s.Status,
		BillingMode: s.BillingMode,
	})
}

func NewRelayKeyHandlerFromEnv() *RelayKeyHandler {
	return &RelayKeyHandler{admin: NewRelayAdminClientFromEnv()}
}

func (h *RelayKeyHandler) SetDeviceModelStatusResolver(resolver func(uid int64) (DeviceModelStatus, bool)) {
	if h == nil {
		return
	}
	h.deviceModelStatusResolver = resolver
}

func (h *RelayKeyHandler) SetCommercialStore(store CommercialStore) {
	if h != nil {
		h.commercialStore = store
	}
}

func (h *RelayKeyHandler) SetCommercialQuotaSource(store commercialQuotaSummaryStore, enforceEnabled bool, enforceUIDs map[int64]bool) {
	if h == nil {
		return
	}
	h.commercialStore = store
	h.commercialEnforceEnabled = enforceEnabled
	h.commercialEnforceUIDs = copyCommercialUIDSet(enforceUIDs)
}

func (h *RelayKeyHandler) commercialQuotaEnforced(uid int64) bool {
	return h != nil && h.commercialStore != nil && uid > 0 && (h.commercialEnforceEnabled || h.commercialEnforceUIDs[uid])
}

func NewRelayAdminClientFromEnv() *RelayAdminClient {
	baseURL := strings.TrimRight(strings.TrimSpace(os.Getenv("CATS_RELAY_ADMIN_URL")), "/")
	token := strings.TrimSpace(os.Getenv("CATS_RELAY_ADMIN_TOKEN"))
	if baseURL == "" || token == "" {
		return nil
	}
	timeout := defaultRelayAdminTimeout
	if raw := strings.TrimSpace(os.Getenv("CATS_RELAY_ADMIN_TIMEOUT_SECONDS")); raw != "" {
		if seconds, err := strconv.Atoi(raw); err == nil && seconds > 0 {
			timeout = time.Duration(seconds) * time.Second
		}
	}
	return &RelayAdminClient{
		baseURL: baseURL,
		token:   token,
		client:  &http.Client{Timeout: timeout},
	}
}

func RelaySelfServiceEnabled() bool {
	return strings.TrimSpace(os.Getenv("CATS_RELAY_ADMIN_URL")) != "" &&
		strings.TrimSpace(os.Getenv("CATS_RELAY_ADMIN_TOKEN")) != ""
}

func (h *RelayKeyHandler) HandleKey(w http.ResponseWriter, r *http.Request) {
	if h.admin == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "relay self-service is not configured"})
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	switch r.Method {
	case http.MethodGet:
		h.forward(w, r, http.MethodGet, uid, "", nil, nil)
	case http.MethodPost:
		var req relayKeyRequest
		if r.Body != nil {
			_ = json.NewDecoder(r.Body).Decode(&req)
		}
		name := strings.TrimSpace(req.Name)
		if name == "" {
			name = defaultRelayKeyName(uid)
		}
		h.forward(w, r, http.MethodPost, uid, "", relayKeyProxyRequest{
			Name:     name,
			Username: UsernameFromContext(r.Context()),
			Email:    EmailFromContext(r.Context()),
		}, nil)
	case http.MethodDelete:
		h.forward(w, r, http.MethodDelete, uid, "", nil, nil)
	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
	}
}

func (h *RelayKeyHandler) HandleRotate(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if h.admin == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "relay self-service is not configured"})
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	h.forward(w, r, http.MethodPost, uid, "/rotate", nil, h.botDefinitionToucher)
}

func (h *RelayKeyHandler) HandleReveal(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	if h.admin == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "relay self-service is not configured"})
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	h.forward(w, r, http.MethodPost, uid, "/reveal", nil, nil)
}

func (h *RelayKeyHandler) HandleUsage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	uid := UIDFromContext(r.Context())
	if uid <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	source := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("source")))
	model := strings.TrimSpace(r.URL.Query().Get("model"))
	scope := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope")))
	if scope != "total" && source == "" && model == "" && h.deviceModelStatusResolver != nil {
		if status, ok := h.deviceModelStatusResolver(uid); ok {
			source = strings.ToLower(strings.TrimSpace(status.Source))
			model = strings.TrimSpace(status.Model)
		}
	}
	if scope != "total" && (source == "custom" || normalizeRelayModelName(model) == "custom" || strings.EqualFold(model, "自定义模型")) {
		customModel := model
		if customModel == "" || normalizeRelayModelName(customModel) == "custom" || strings.EqualFold(customModel, "自定义模型") {
			customModel = "自定义模型"
		}
		writeJSON(w, http.StatusOK, relayUsageResponse{
			Configured: true,
			Summary: &relayUsageSummary{
				Source: "custom",
				Model:  customModel,
				Status: "custom",
			},
		})
		return
	}
	if scope != "total" {
		if model == "" {
			model = relayEnv("CATS_RELAY_DEFAULT_MODEL", "MiniMax-M2.7")
		}
		switch relayBillingModeFor(r.Context(), h.commercialStore, uid, model) {
		case relayBillingCredits:
			// 实际按 credit 账本计费的模型没有旧额度百分比可言：只报「使用账户
			// 点数」，不去读 relay 的旧预算，也不会显示超额。余额在 credit 面板展示。
			writeJSON(w, http.StatusOK, relayUsageResponse{
				Configured: true,
				Summary:    relayCreditUsageSummary(model),
			})
			return
		case relayBillingUnknown:
			// 计费资格或旧权益读不出来时不能回落旧额度百分比：宁可报「额度未同步」
			// （不下发 summary），也不能把一个可能不属于这个模型的额度发给前端。
			writeJSON(w, http.StatusOK, relayUsageResponse{Configured: false})
			return
		}
	}
	if h.admin == nil {
		writeJSON(w, http.StatusOK, relayUsageResponse{Configured: false})
		return
	}
	user, err := fetchRelayUsageForUID(r.Context(), h.admin, uid)
	if err != nil {
		status := http.StatusBadGateway
		if relayErr, ok := err.(relayAdminError); ok {
			if relayErr.status >= 400 && relayErr.status < 500 {
				status = relayErr.status
			}
		}
		writeJSON(w, status, map[string]string{"error": "relay admin request failed"})
		return
	}
	if scope == "total" {
		var commercialSummary *types.CommercialSummary
		if h.commercialStore != nil {
			commercialSummary, err = h.commercialStore.GetCommercialSummary(uid)
			if err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load total quota"})
				return
			}
		}
		writeJSON(w, http.StatusOK, buildRelayTotalUsageResponse(user, commercialSummary))
		return
	}
	if h.commercialQuotaEnforced(uid) {
		summary, summaryErr := h.commercialStore.GetCommercialSummary(uid)
		if summaryErr != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "commercial quota is unavailable"})
			return
		}
		if !commercialSummaryHasQuota(summary) {
			writeJSON(w, http.StatusOK, buildRelayUsageResponse(user, model))
			return
		}
		if !commercialQuotaModelAllowed(summary, model) {
			writeJSON(w, http.StatusOK, relayUsageResponse{Configured: user != nil && user.Configured})
			return
		}
		writeJSON(w, http.StatusOK, buildRelaySharedUsageResponse(user, model))
		return
	}
	writeJSON(w, http.StatusOK, buildRelayUsageResponse(user, model))
}

func commercialSummaryHasQuota(summary *types.CommercialSummary) bool {
	if summary == nil {
		return false
	}
	for _, amount := range summary.TotalsByModel {
		if amount > 0 {
			return true
		}
	}
	return false
}

// relayBillingMode 是「这个模型的额度该怎么说」的三态结果。Unknown 专门用来
// 表达「读不到、不能确定」：这种情况下任何额度数字都是编的，调用方必须什么都不
// 报，而不是回落到旧额度百分比。
type relayBillingMode int

const (
	relayBillingLegacy  relayBillingMode = iota // 沿用旧模型额度（含没有 credit 资格读取面的老部署）
	relayBillingCredits                         // 实际按 credit 账本计费
	relayBillingUnknown                         // 计费资格或旧权益读取失败
)

// relayBillingModeFor 判定某个模型此刻按什么计费。判定直接复用 credit 资格的
// 既有规则（见 bot_model_config.go 的 botModelCreditPermission）：
//   - 身份只认存储给的 enabled（套餐过期/退订仍是 credit 身份）；
//   - 模型必须落在 credit 计价范围内（目前只有 DeepSeek Flash）；
//   - 与当前有效的旧模型权益重叠时旧额度优先，和模型目录一致。
//
// 余额、档位和套餐名字都不参与判定：零余额的 credit 账户依然是点数模式，
// 不能因为「余额看着还有额度」就回落到旧额度百分比。
//
// 旧权益摘要只在模型确实是 credit 计价候选时才读：其它模型既不需要它判定，
// 也不该为此多打一次存储。读失败时不会把「读不到」当成「没有旧权益」，而是
// 返回 Unknown，让调用方不报额度。
func relayBillingModeFor(ctx context.Context, store commercialQuotaSummaryStore, uid int64, model string) relayBillingMode {
	if store == nil || uid <= 0 || strings.TrimSpace(model) == "" {
		return relayBillingLegacy
	}
	reader, ok := store.(ModelCreditEligibilityReader)
	if !ok || reader == nil {
		// 只有套餐摘要、没有资格读取面的存储（老部署或测试替身）保持原行为。
		return relayBillingLegacy
	}
	permission := botModelCreditPermission{known: true, enabled: true}
	if !permission.coversModel(model) {
		return relayBillingLegacy
	}
	enabled, _, _, eligibilityErr := reader.GetModelCreditEligibility(ctx, uid)
	if eligibilityErr == nil && !enabled {
		return relayBillingLegacy
	}
	summary, summaryErr := readLegacyModelSummary(store, uid)
	if legacyQuotaModelAllowed(summary, model) {
		return relayBillingLegacy
	}
	if eligibilityErr != nil || summaryErr != nil {
		return relayBillingUnknown
	}
	return relayBillingCredits
}

// relayCreditUsageSummary 只说明「这个模型按账户点数计费」，不带旧额度百分比、
// 超额状态或周期：余额由 credit 面板负责，这里不重复展示，也不进入任何超额告警。
func relayCreditUsageSummary(model string) *relayUsageSummary {
	return &relayUsageSummary{
		Source:      "credits",
		Model:       model,
		Status:      "credits",
		BillingMode: botModelBillingModeCredits,
	}
}

func buildRelayTotalUsageResponse(user *commercialRelayUsageUser, commercialSummary *types.CommercialSummary) relayUsageResponse {
	if user == nil || !user.Configured {
		return relayUsageResponse{Configured: false}
	}
	if user.Limits.MonthlyBudget.MaxLimit > 0 {
		return relayUsageResponseForBudget("套餐总额度", user.Limits.MonthlyBudget)
	}

	commercialModels := map[string]bool{}
	totalLimit := 0.0
	if commercialSummary != nil {
		for model, amount := range commercialSummary.TotalsByModel {
			model = normalizeRelayModelName(model)
			if model == "" || model == "*" || amount <= 0 {
				continue
			}
			commercialModels[model] = true
			totalLimit += amount
		}
	}

	seen := map[string]bool{}
	totalUsed := 0.0
	fallbackLimit := 0.0
	resetDuration := ""
	lastReset := ""
	for _, limit := range user.Limits.ModelLimits {
		if limit.Budget.MaxLimit <= 0 || !relayLimitMatchesCommercialModels(limit, commercialModels) {
			continue
		}
		key := commercialManagedBudgetKey(limit.Provider, limit.AllowedModels)
		if len(limit.AllowedModels) == 0 {
			key += "\x00" + normalizeRelayModelName(limit.Model)
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		totalUsed += limit.Budget.CurrentUsage
		fallbackLimit = math.Max(fallbackLimit, limit.Budget.MaxLimit)
		if resetDuration == "" {
			resetDuration = limit.Budget.ResetDuration
		}
		if lastReset == "" || limit.Budget.LastReset > lastReset {
			lastReset = limit.Budget.LastReset
		}
	}
	if totalLimit <= 0 {
		totalLimit = fallbackLimit
	}
	return relayUsageResponseForBudget("套餐总额度", commercialRelayBudget{
		MaxLimit:      totalLimit,
		CurrentUsage:  totalUsed,
		ResetDuration: resetDuration,
		LastReset:     lastReset,
	})
}

func relayLimitMatchesCommercialModels(limit commercialRelayModelLimit, models map[string]bool) bool {
	if len(models) == 0 {
		return true
	}
	if models[normalizeRelayModelName(limit.Model)] {
		return true
	}
	for _, model := range limit.AllowedModels {
		if models[normalizeRelayModelName(model)] {
			return true
		}
	}
	return false
}

func relayUsageResponseForBudget(label string, budget commercialRelayBudget) relayUsageResponse {
	percent := 0.0
	remainingPercent := 0.0
	status := "normal"
	if budget.MaxLimit > 0 {
		percent = budget.CurrentUsage / budget.MaxLimit * 100
		remainingPercent = math.Max(0, 100-percent)
		if budget.CurrentUsage > budget.MaxLimit+0.000001 {
			status = "over_limit"
		} else if percent >= 90 {
			status = "high"
		}
	}
	return relayUsageResponse{
		Configured: true,
		Summary: &relayUsageSummary{
			Source:           "relay",
			Model:            label,
			QuotaConfigured:  budget.MaxLimit > 0,
			Percent:          percent,
			RemainingPercent: remainingPercent,
			UsedCNY:          budget.CurrentUsage,
			LimitCNY:         budget.MaxLimit,
			RemainingCNY:     math.Max(0, budget.MaxLimit-budget.CurrentUsage),
			Status:           status,
			ResetDuration:    budget.ResetDuration,
			LastReset:        budget.LastReset,
		},
	}
}

func (h *RelayKeyHandler) forward(w http.ResponseWriter, r *http.Request, method string, uid int64, suffix string, body interface{}, onSuccess func(uid int64)) {
	var out relayKeyResponse
	err := h.admin.Do(r.Context(), method, fmt.Sprintf("/internal/users/%d/key%s", uid, suffix), body, &out)
	if err != nil {
		status := http.StatusBadGateway
		if relayErr, ok := err.(relayAdminError); ok {
			if relayErr.status >= 400 && relayErr.status < 500 {
				status = relayErr.status
			} else if relayErr.status == http.StatusServiceUnavailable {
				status = http.StatusServiceUnavailable
			}
		}
		writeJSON(w, status, map[string]string{"error": "relay admin request failed"})
		return
	}
	if method == http.MethodGet || method == http.MethodDelete {
		stripRelayPlaintext(&out)
	}
	if method == http.MethodPost && suffix == "" && h.commercialSyncer != nil && h.commercialSyncer.EnforcedFor(uid) {
		h.commercialSyncer.Enqueue(uid)
	}
	if onSuccess != nil {
		onSuccess(uid)
	}
	writeJSON(w, http.StatusOK, out)
}

func stripRelayPlaintext(out *relayKeyResponse) {
	if out != nil && out.Key != nil {
		out.Key.Key = ""
	}
}

func fetchRelayUsageForUID(ctx context.Context, admin *RelayAdminClient, uid int64) (*commercialRelayUsageUser, error) {
	if admin == nil {
		return nil, nil
	}
	var out commercialRelayUsageResponse
	// 模型选择器的「额度同步中」和 /api/agents/quota 都只要 limits：这条内部读
	// 接口默认会顺带扫 logs.db 算逐用户用量与汇总（最贵两段，尾延迟到过 700ms）。
	// 显式跳过它们：调用方只解析 users[].limits，不消费 usage / summary。
	path := fmt.Sprintf(
		"/internal/usage/users?search=%d&limit=1&include_governance=1&include_summary=0&include_usage=0",
		uid,
	)
	err := admin.Do(ctx, http.MethodGet, path, nil, &out)
	if err != nil {
		return nil, err
	}
	for i := range out.Users {
		if out.Users[i].UID == uid {
			return &out.Users[i], nil
		}
	}
	return nil, nil
}

func fetchRelayLimitsForUID(ctx context.Context, admin *RelayAdminClient, uid int64) (*commercialRelayUsageUser, error) {
	if admin == nil {
		return nil, nil
	}
	var out commercialRelayUsageUser
	if err := admin.Do(ctx, http.MethodGet, fmt.Sprintf("/internal/users/%d/key/limits", uid), nil, &out); err != nil {
		return nil, err
	}
	out.UID = uid
	return &out, nil
}

func buildRelayUsageResponse(user *commercialRelayUsageUser, preferredModel string) relayUsageResponse {
	if user == nil || !user.Configured {
		return relayUsageResponse{Configured: false}
	}
	limit, ok := findRelayUsageModel(user.Limits.ModelLimits, preferredModel)
	if !ok {
		if strings.TrimSpace(preferredModel) != "" {
			return relayUsageResponse{Configured: true}
		}
		limit, ok = pickRelayUsageModel(user.Limits.ModelLimits)
		if !ok {
			return relayUsageResponse{Configured: true}
		}
	}
	used := limit.Budget.CurrentUsage
	maxLimit := limit.Budget.MaxLimit
	if trial := user.Limits.FreeTerraTrial; trial != nil && trial.Enabled && normalizeRelayModelName(limit.Model) == normalizeRelayModelName(commercialTerraTrialModel) {
		used, maxLimit = trial.CurrentUsage, trial.MaxLimit
		limit.Budget.ResetDuration = "never"
		limit.Budget.LastReset = ""
	}
	percent := 0.0
	remainingPercent := 0.0
	status := "normal"
	if maxLimit > 0 {
		percent = used / maxLimit * 100
		remainingPercent = math.Max(0, 100-percent)
		if used > maxLimit+0.000001 {
			status = "over_limit"
		} else if percent >= 90 {
			status = "high"
		}
	}
	return relayUsageResponse{
		Configured: true,
		Summary: &relayUsageSummary{
			Source:           "relay",
			Model:            limit.Model,
			Provider:         limit.Provider,
			QuotaConfigured:  maxLimit > 0,
			Percent:          percent,
			RemainingPercent: remainingPercent,
			UsedCNY:          used,
			LimitCNY:         maxLimit,
			RemainingCNY:     math.Max(0, maxLimit-used),
			Status:           status,
			ResetDuration:    limit.Budget.ResetDuration,
			LastReset:        limit.Budget.LastReset,
		},
	}
}

func buildRelaySharedUsageResponse(user *commercialRelayUsageUser, model string) relayUsageResponse {
	if user == nil || !user.Configured {
		return relayUsageResponse{Configured: false}
	}
	if trial := user.Limits.FreeTerraTrial; trial != nil && trial.Enabled && normalizeRelayModelName(model) == normalizeRelayModelName(commercialTerraTrialModel) {
		return buildRelayUsageResponse(user, model)
	}
	budget := user.Limits.MonthlyBudget
	maxLimit := budget.MaxLimit
	used := budget.CurrentUsage
	percent := 0.0
	remainingPercent := 0.0
	status := "normal"
	if maxLimit > 0 {
		percent = used / maxLimit * 100
		remainingPercent = math.Max(0, 100-percent)
		if used > maxLimit+0.000001 {
			status = "over_limit"
		} else if percent >= 90 {
			status = "high"
		}
	}
	return relayUsageResponse{
		Configured: true,
		Summary: &relayUsageSummary{
			Source:           "relay_shared",
			Model:            model,
			Provider:         "shared",
			QuotaConfigured:  maxLimit > 0,
			Percent:          percent,
			RemainingPercent: remainingPercent,
			UsedCNY:          used,
			LimitCNY:         maxLimit,
			RemainingCNY:     math.Max(0, maxLimit-used),
			Status:           status,
			ResetDuration:    budget.ResetDuration,
			LastReset:        budget.LastReset,
		},
	}
}

func commercialQuotaModelAllowed(summary *types.CommercialSummary, model string) bool {
	if target := types.RestrictedLegacyModel(model); target != "" {
		return restrictedLegacyQuota(summary, target, time.Now()) > 0
	}
	if summary == nil {
		return false
	}
	target := normalizeRelayModelName(model)
	if target == normalizeRelayModelName("deepseek-flash") && commercialRelayHasActivePackage(summary) {
		return true
	}
	// The retired GPT-5.6 family is never allowed, even when a historical
	// ledger row still carries the name; the successor is granted normally.
	if isRetiredCatalogModel(model) {
		return false
	}
	if target == normalizeRelayModelName(commercialTerraTrialModel) && commercialFreeTerraTrialEnabled(summary, time.Now().UTC()) {
		return true
	}
	for candidate, amount := range summary.TotalsByModel {
		if amount <= 0 {
			continue
		}
		candidate = strings.TrimSpace(candidate)
		if candidate == "*" || normalizeRelayModelName(candidate) == target {
			return true
		}
	}
	return false
}

func findRelayUsageModel(limits []commercialRelayModelLimit, model string) (commercialRelayModelLimit, bool) {
	target := normalizeRelayModelName(model)
	if target == "" {
		return commercialRelayModelLimit{}, false
	}
	for _, limit := range limits {
		if limit.Budget.MaxLimit <= 0 {
			continue
		}
		if normalizeRelayModelName(limit.Model) == target {
			return limit, true
		}
		for _, allowed := range limit.AllowedModels {
			if normalizeRelayModelName(allowed) == target {
				return limit, true
			}
		}
	}
	return commercialRelayModelLimit{}, false
}

func normalizeRelayModelName(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	var b strings.Builder
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

func pickRelayUsageModel(limits []commercialRelayModelLimit) (commercialRelayModelLimit, bool) {
	var best commercialRelayModelLimit
	found := false
	bestScore := -1.0
	for _, limit := range limits {
		model := strings.TrimSpace(limit.Model)
		if model == "" || model == "*" || limit.Budget.MaxLimit <= 0 {
			continue
		}
		score := limit.Budget.CurrentUsage / limit.Budget.MaxLimit
		if !found || score > bestScore {
			best = limit
			bestScore = score
			found = true
		}
	}
	return best, found
}

func (c *RelayAdminClient) Do(ctx context.Context, method string, path string, body interface{}, out interface{}) error {
	if c == nil || c.baseURL == "" || c.token == "" {
		return relayAdminError{status: http.StatusServiceUnavailable, message: "relay admin is not configured"}
	}

	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}

	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+c.token)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		message := "relay admin request failed"
		var parsed map[string]string
		if len(data) > 0 && json.Unmarshal(data, &parsed) == nil && parsed["error"] != "" {
			message = parsed["error"]
		}
		return relayAdminError{status: resp.StatusCode, message: message}
	}
	if out == nil || len(data) == 0 {
		return nil
	}
	return json.Unmarshal(data, out)
}
