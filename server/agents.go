package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

// AgentHandler exposes the user-facing virtual employee roster.
type AgentHandler struct {
	db                        store.Store
	hub                       *Hub
	relayAdmin                *RelayAdminClient
	deviceModelStatusResolver func(uid int64, bodyID string) (DeviceModelStatus, bool)
	quotaMu                   sync.Mutex
	quotaCache                map[string]agentQuotaCacheEntry
	wikiMu                    sync.Mutex
	wikiTickets               map[string]wikiTicket
	wikiSessions              map[string]wikiSession
}

type wikiTicket struct {
	viewerUID, agentUID int64
	expiresAt           time.Time
}
type wikiSession struct {
	viewerUID, agentUID int64
	expiresAt           time.Time
}

const agentQuotaCacheTTL = 30 * time.Second

type agentQuotaResponse struct {
	Configured bool               `json:"configured"`
	Shared     bool               `json:"shared"`
	Summary    *agentQuotaSummary `json:"summary,omitempty"`
}

type agentQuotaSummary struct {
	Source           string  `json:"source,omitempty"`
	Model            string  `json:"model"`
	ReasoningEffort  string  `json:"reasoning_effort,omitempty"`
	RemainingPercent float64 `json:"remaining_percent"`
	Status           string  `json:"status"`
	ResetDuration    string  `json:"reset_duration,omitempty"`
	// BillingMode 只在实际按 credit 账本计费时为 "credits"。这类模型没有旧额度
	// 百分比，好友看到的摘要只有「使用账户点数」；余额不进这个响应。
	BillingMode string `json:"billing_mode,omitempty"`
}

// MarshalJSON 让 credits 模式的摘要不下发旧额度百分比。remaining_percent 是
// 没有 omitempty 的 float64（legacy 真正的 0% 必须照常下发），所以只能在
// credits 模式下换一份线上形状：这个 0 会被好友端当成「额度已用完」。
func (s agentQuotaSummary) MarshalJSON() ([]byte, error) {
	type legacySummary agentQuotaSummary
	if s.BillingMode != botModelBillingModeCredits {
		return json.Marshal(legacySummary(s))
	}
	return json.Marshal(struct {
		Source          string `json:"source,omitempty"`
		Model           string `json:"model"`
		ReasoningEffort string `json:"reasoning_effort,omitempty"`
		Status          string `json:"status"`
		BillingMode     string `json:"billing_mode,omitempty"`
	}{
		Source:          s.Source,
		Model:           s.Model,
		ReasoningEffort: s.ReasoningEffort,
		Status:          s.Status,
		BillingMode:     s.BillingMode,
	})
}

type agentQuotaCacheEntry struct {
	response  agentQuotaResponse
	expiresAt time.Time
}

type botModelConfigReader interface {
	GetBotModelConfig(botUID int64) (*types.BotModelConfig, error)
}

// NewAgentHandler creates an AgentHandler.
func NewAgentHandler(db store.Store, hub *Hub) *AgentHandler {
	return &AgentHandler{
		db:          db,
		hub:         hub,
		quotaCache:  make(map[string]agentQuotaCacheEntry),
		wikiTickets: make(map[string]wikiTicket), wikiSessions: make(map[string]wikiSession),
	}
}

// SetRelayUsageDependencies enables the friend-visible, sanitized agent quota summary.
func (h *AgentHandler) SetRelayUsageDependencies(admin *RelayAdminClient, resolver func(uid int64, bodyID string) (DeviceModelStatus, bool)) {
	if h == nil {
		return
	}
	h.relayAdmin = admin
	h.deviceModelStatusResolver = resolver
}

// AgentSummary is the lightweight roster item used by the WebApp.
type AgentSummary struct {
	ID                    int64      `json:"id"`
	UID                   int64      `json:"uid"`
	Username              string     `json:"username"`
	DisplayName           string     `json:"display_name"`
	AvatarURL             string     `json:"avatar_url,omitempty"`
	Relation              string     `json:"relation"`
	TopicID               string     `json:"topic_id"`
	IsBot                 bool       `json:"is_bot"`
	IsOnline              bool       `json:"is_online"`
	Visibility            string     `json:"visibility,omitempty"`
	DeploymentStatus      string     `json:"deployment_status,omitempty"`
	CloudArtifactsEnabled bool       `json:"cloud_artifacts_enabled,omitempty"`
	IsCloud               *bool      `json:"is_cloud,omitempty"`
	AddedAt               *time.Time `json:"added_at,omitempty"`
}

type openAgentRequest struct {
	AgentUID int64 `json:"agent_uid"`
}

// HandleListAgents handles GET /api/agents. With relation=owner, callers
// need only their own bots, without friend or picker metadata lookups.
func (h *AgentHandler) HandleListAgents(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	var agents []AgentSummary
	var err error
	if r.URL.Query().Get("relation") == "owner" {
		agents, err = h.ownedAgents(uid)
	} else {
		agents, err = h.visibleAgents(uid)
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to list agents"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"agents": agents})
}

// HandleKnowledgeWikiManifest returns the short-lived, account-bound runtime
// handoff used by the read-only Wiki page. The page never receives a filesystem
// path; the local Skill is queried through the selected Agent device.
func (h *AgentHandler) HandleKnowledgeWikiManifest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	viewerUID := UIDFromContext(r.Context())
	if viewerUID <= 0 {
		if sessionUID, ok := h.wikiSessionForRequest(r, agentUIDFromPath(r.URL.Path)); ok {
			viewerUID = sessionUID
		}
	}
	if viewerUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if len(parts) != 5 || parts[0] != "api" || parts[1] != "agents" || parts[3] != "knowledge" || parts[4] != "manifest" {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "knowledge_wiki_not_found"})
		return
	}
	agentUID, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil || agentUID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid agent uid"})
		return
	}
	if _, _, status, accessErr := accessibleAgentUser(h.db, viewerUID, agentUID); accessErr != nil {
		writeJSON(w, status, map[string]string{"error": accessErr.Error()})
		return
	}
	ownerUID, err := h.db.GetBotOwner(agentUID)
	bodyID, bodyErr := h.db.GetBotBodyID(agentUID)
	if err != nil || bodyErr != nil || ownerUID <= 0 || strings.TrimSpace(bodyID) == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "knowledge_runtime_unbound"})
		return
	}
	deviceID, online := h.knowledgeWikiDevice(ownerUID, agentUID, bodyID)
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"schema": "catsco.knowledge_wiki.handoff.v1", "agent_uid": agentUID,
		"owner_user_id": formatUID(ownerUID), "target_device_id": deviceID,
		"online": online,
	})
}

// BodyID is a persistent bot identity and may differ from the runtime
// DeviceID. Match the server-derived BotUID and body identity before using a
// live route, so one account's other Agent cannot be used. More than one live
// match is treated as ambiguous rather than selecting whichever was listed
// first.
func (h *AgentHandler) knowledgeWikiDevice(ownerUID, agentUID int64, bodyID string) (string, bool) {
	if h.hub == nil {
		return strings.TrimSpace(bodyID), false
	}
	now := nowForRoute(h.hub)
	boundBodyID := strings.TrimSpace(bodyID)
	var candidates []UserDevice
	for _, device := range h.hub.userDevices.activeDevices(ownerUID) {
		if device.BotUID != agentUID {
			continue
		}
		if !hasKnowledgeWikiCapabilities(device.Capabilities) {
			continue
		}
		route, target := h.hub.findDeviceRPCTarget(ownerUID, device)
		connected := target != nil && h.hub.isClientRegistered(target)
		if !connected {
			h.hub.mu.RLock()
			for client := range h.hub.clients[agentUID] {
				if client != nil && client.deviceOwnerUID == ownerUID && client.deviceID == device.DeviceID {
					connected = h.knowledgeWikiLeaseAllows(client)
					break
				}
			}
			h.hub.mu.RUnlock()
		}
		if !connected {
			connected = route.validAt(now) && h.hub.routeConnected(route)
		}
		if connected {
			candidates = append(candidates, device)
		}
	}
	if len(candidates) == 1 {
		return strings.TrimSpace(candidates[0].DeviceID), true
	}
	if len(candidates) > 1 && boundBodyID != "" {
		var exact []UserDevice
		for _, candidate := range candidates {
			if strings.TrimSpace(candidate.BodyID) == boundBodyID {
				exact = append(exact, candidate)
			}
		}
		if len(exact) == 1 {
			return strings.TrimSpace(exact[0].DeviceID), true
		}
	}
	return strings.TrimSpace(bodyID), false
}

func (h *AgentHandler) knowledgeWikiLeaseAllows(client *Client) bool {
	if client == nil || h == nil || h.hub == nil || h.hub.bodyLeases == nil {
		return client != nil
	}
	_, ok := h.hub.bodyLeases.status(client.uid)
	if !ok {
		return true
	}
	return h.hub.bodyLeases.isCurrent(client.uid, client.bodyID, client.connectionID)
}

func hasKnowledgeWikiCapabilities(capabilities []DeviceGrantOperation) bool {
	var list, read bool
	for _, capability := range capabilities {
		switch capability {
		case DeviceGrantKnowledgeDocumentList:
			list = true
		case DeviceGrantKnowledgeDocumentRead:
			read = true
		}
	}
	return list && read
}

func agentUIDFromPath(value string) int64 {
	parts := strings.Split(strings.Trim(value, "/"), "/")
	if len(parts) >= 3 {
		uid, _ := strconv.ParseInt(parts[2], 10, 64)
		return uid
	}
	return 0
}

// HandleKnowledgeWikiHandoff consumes the POSTed one-time handoff and sets a
// host-scoped cookie. The credential is never put in the Wiki URL.
func (h *AgentHandler) HandleKnowledgeWikiHandoff(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if err := r.ParseForm(); err != nil {
		http.Error(w, "invalid handoff", http.StatusBadRequest)
		return
	}
	token := strings.TrimSpace(r.FormValue("token"))
	if token == "" {
		http.Error(w, "invalid handoff", http.StatusBadRequest)
		return
	}
	h.wikiMu.Lock()
	ticket, ok := h.wikiTickets[token]
	if ok {
		delete(h.wikiTickets, token)
	}
	h.wikiMu.Unlock()
	if !ok || time.Now().After(ticket.expiresAt) {
		http.Error(w, "handoff expired", http.StatusUnauthorized)
		return
	}
	sessionBytes := make([]byte, 32)
	if _, err := rand.Read(sessionBytes); err != nil {
		http.Error(w, "handoff unavailable", http.StatusServiceUnavailable)
		return
	}
	session := hex.EncodeToString(sessionBytes)
	h.wikiMu.Lock()
	h.wikiSessions[session] = wikiSession{viewerUID: ticket.viewerUID, agentUID: ticket.agentUID, expiresAt: time.Now().Add(8 * time.Hour)}
	h.wikiMu.Unlock()
	http.SetCookie(w, &http.Cookie{Name: "catsco_wiki_session", Value: session, Path: "/api/agents/", HttpOnly: true, Secure: r.TLS != nil, SameSite: http.SameSiteLaxMode, MaxAge: 8 * 60 * 60})
	http.Redirect(w, r, "/wiki/agents/"+strconv.FormatInt(ticket.agentUID, 10), http.StatusSeeOther)
}

func (h *AgentHandler) IssueKnowledgeWikiHandoff(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	viewerUID := UIDFromContext(r.Context())
	agentUID := agentUIDFromPath(r.URL.Path)
	if viewerUID <= 0 || agentUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if _, _, status, err := accessibleAgentUser(h.db, viewerUID, agentUID); err != nil {
		writeJSON(w, status, map[string]string{"error": err.Error()})
		return
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "handoff_unavailable"})
		return
	}
	token := hex.EncodeToString(raw)
	h.wikiMu.Lock()
	h.wikiTickets[token] = wikiTicket{viewerUID: viewerUID, agentUID: agentUID, expiresAt: time.Now().Add(60 * time.Second)}
	h.wikiMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]string{"token": token, "agent_uid": strconv.FormatInt(agentUID, 10)})
}

// HandleKnowledgeWikiWebSocketTicket issues a short-lived, agent-scoped
// credential for the standalone Wiki page. It deliberately requires the
// handoff cookie so a copied URL or ordinary JWT cannot select another agent.
func (h *AgentHandler) HandleKnowledgeWikiWebSocketTicket(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	agentUID := agentUIDFromPath(r.URL.Path)
	viewerUID, ok := h.wikiSessionForRequest(r, agentUID)
	if !ok || viewerUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "wiki_session_required"})
		return
	}
	if _, _, status, err := accessibleAgentUser(h.db, viewerUID, agentUID); err != nil {
		writeJSON(w, status, map[string]string{"error": err.Error()})
		return
	}
	token, err := GenerateKnowledgeWikiWebSocketToken(viewerUID, agentUID)
	if err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "wiki_ws_unavailable"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"token": token, "agent_uid": agentUID, "expires_in": 300})
}

func (h *AgentHandler) wikiSessionForRequest(r *http.Request, agentUID int64) (int64, bool) {
	cookie, err := r.Cookie("catsco_wiki_session")
	if err != nil || cookie.Value == "" {
		return 0, false
	}
	h.wikiMu.Lock()
	session, ok := h.wikiSessions[cookie.Value]
	h.wikiMu.Unlock()
	return session.viewerUID, ok && session.agentUID == agentUID && time.Now().Before(session.expiresAt)
}

// WikiAuth accepts the ordinary JWT on same-origin development URLs and the
// host-scoped, single-account cookie after a cross-subdomain handoff.
func (h *AgentHandler) WikiAuth(next http.HandlerFunc, jwtFallback http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if uid, ok := h.wikiSessionForRequest(r, agentUIDFromPath(r.URL.Path)); ok {
			next(w, r.WithContext(context.WithValue(r.Context(), uidKey, uid)))
			return
		}
		jwtFallback(w, r)
	}
}

// HandleOpenAgent handles POST /api/agents/open.
func (h *AgentHandler) HandleOpenAgent(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	uid := UIDFromContext(r.Context())
	if uid == 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}

	var req openAgentRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}

	agent, status, err := h.accessibleAgent(uid, req.AgentUID)
	if err != nil {
		writeJSON(w, status, map[string]string{"error": err.Error()})
		return
	}

	if err := h.db.CreateTopic(agent.TopicID, "p2p", uid); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to open agent chat"})
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{"agent": agent, "topic": agent.TopicID})
}

// HandleAgentQuota handles GET /api/agents/quota?uid=<agent uid>.
// It deliberately exposes only the active model and remaining percentage.
func (h *AgentHandler) HandleAgentQuota(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}

	viewerUID := UIDFromContext(r.Context())
	if viewerUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	agentUID, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("uid")), 10, 64)
	if err != nil || agentUID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid agent uid"})
		return
	}
	if _, _, status, err := accessibleAgentUser(h.db, viewerUID, agentUID); err != nil {
		writeJSON(w, status, map[string]string{"error": err.Error()})
		return
	}

	ownerUID, err := h.db.GetBotOwner(agentUID)
	if err != nil || ownerUID <= 0 {
		writeJSON(w, http.StatusOK, agentQuotaResponse{Configured: false, Shared: true})
		return
	}
	deviceStatus, ok := h.resolveAgentModelStatus(agentUID, ownerUID)
	if !ok {
		writeJSON(w, http.StatusOK, agentQuotaResponse{Configured: false, Shared: true})
		return
	}

	source := strings.ToLower(strings.TrimSpace(deviceStatus.Source))
	model := strings.TrimSpace(deviceStatus.Model)
	if source == "custom" || normalizeRelayModelName(model) == "custom" || strings.EqualFold(model, "自定义模型") {
		customModel := model
		if customModel == "" || normalizeRelayModelName(customModel) == "custom" || strings.EqualFold(customModel, "自定义模型") {
			customModel = "自定义模型"
		}
		writeJSON(w, http.StatusOK, agentQuotaResponse{
			Configured: true,
			Shared:     false,
			Summary: &agentQuotaSummary{
				Source:          "custom",
				Model:           customModel,
				ReasoningEffort: deviceStatus.ReasoningEffort,
				Status:          "custom",
			},
		})
		return
	}
	// credit 计价的模型没有旧额度百分比：命中就只报「使用账户点数」，不去读
	// relay 的旧预算，也不会显示超额。这个摘要是好友可见的，所以只带计费方式，
	// 不带任何余额数字。
	switch relayBillingModeFor(r.Context(), h.creditQuotaStore(), ownerUID, model) {
	case relayBillingCredits:
		writeJSON(w, http.StatusOK, agentQuotaResponse{
			Configured: true,
			Summary: &agentQuotaSummary{
				Source:          "credits",
				Model:           model,
				ReasoningEffort: deviceStatus.ReasoningEffort,
				Status:          "credits",
				BillingMode:     botModelBillingModeCredits,
			},
		})
		return
	case relayBillingUnknown:
		// 计费资格或旧权益读不出来时不报额度：好友端显示「额度未同步」，
		// 而不是一个可能不属于这个模型的旧百分比。
		writeJSON(w, http.StatusOK, agentQuotaResponse{Configured: false, Shared: true})
		return
	}
	if h.relayAdmin == nil || model == "" {
		writeJSON(w, http.StatusOK, agentQuotaResponse{Configured: false, Shared: true})
		return
	}

	cacheKey := strconv.FormatInt(ownerUID, 10) + ":" + normalizeRelayModelName(model) + ":" + strings.ToLower(strings.TrimSpace(deviceStatus.ReasoningEffort))
	if cached, ok := h.cachedAgentQuota(cacheKey); ok {
		writeJSON(w, http.StatusOK, cached)
		return
	}
	usage, err := fetchRelayUsageForUID(r.Context(), h.relayAdmin, ownerUID)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "relay admin request failed"})
		return
	}
	response := sanitizeAgentQuota(buildRelayUsageResponse(usage, model))
	if response.Summary != nil {
		// A relay budget may cover multiple allowed models. Keep its quota values,
		// but expose the model actually applied by this bot rather than the
		// canonical model name of the shared billing bucket.
		response.Summary.Model = model
		response.Summary.ReasoningEffort = deviceStatus.ReasoningEffort
	}
	h.storeAgentQuota(cacheKey, response)
	writeJSON(w, http.StatusOK, response)
}

func (h *AgentHandler) resolveAgentModelStatus(agentUID, ownerUID int64) (DeviceModelStatus, bool) {
	if models, ok := h.db.(botModelConfigReader); ok {
		if config, err := models.GetBotModelConfig(agentUID); err == nil {
			if status, applied := appliedBotModelStatus(config); applied {
				return status, true
			}
		}
	}
	if h.deviceModelStatusResolver == nil {
		return DeviceModelStatus{}, false
	}
	bodyID, _ := h.db.GetBotBodyID(agentUID)
	return h.deviceModelStatusResolver(ownerUID, strings.TrimSpace(bodyID))
}

func appliedBotModelStatus(config *types.BotModelConfig) (DeviceModelStatus, bool) {
	if config == nil {
		return DeviceModelStatus{}, false
	}
	kind := strings.ToLower(strings.TrimSpace(config.AppliedKind))
	model := strings.TrimSpace(config.AppliedModelID)
	if kind == "" && model != "" {
		kind = botModelKindCatalog
	}
	switch kind {
	case botModelKindCatalog:
		if model == "" {
			return DeviceModelStatus{}, false
		}
		model = resolveLegacyCatalogModelID(model)
		return DeviceModelStatus{Source: "relay", Model: model, ReasoningEffort: strings.TrimSpace(config.AppliedReasoning)}, true
	case botModelKindCustom:
		if model == "" || normalizeRelayModelName(model) == "custom" || strings.EqualFold(model, "自定义模型") {
			model = "自定义模型"
		}
		return DeviceModelStatus{Source: "custom", Model: model, ReasoningEffort: strings.TrimSpace(config.AppliedReasoning)}, true
	default:
		return DeviceModelStatus{}, false
	}
}

// creditQuotaStore 在同一份存储上取老套餐摘要与 credit 资格读取的存储面。
// 生产里的 PostgreSQL 适配器两样都实现；只实现其中一个的存储（老部署或测试
// 替身）返回 nil，调用方保持原来的老额度行为。
func (h *AgentHandler) creditQuotaStore() commercialQuotaSummaryStore {
	if h == nil || h.db == nil {
		return nil
	}
	quotaStore, ok := h.db.(commercialQuotaSummaryStore)
	if !ok {
		return nil
	}
	return quotaStore
}

func sanitizeAgentQuota(usage relayUsageResponse) agentQuotaResponse {
	response := agentQuotaResponse{Configured: usage.Configured, Shared: true}
	if usage.Summary == nil {
		return response
	}
	remaining := 100 - usage.Summary.Percent
	if remaining < 0 {
		remaining = 0
	} else if remaining > 100 {
		remaining = 100
	}
	response.Summary = &agentQuotaSummary{
		Source:           usage.Summary.Source,
		Model:            usage.Summary.Model,
		RemainingPercent: remaining,
		Status:           usage.Summary.Status,
		ResetDuration:    usage.Summary.ResetDuration,
		BillingMode:      usage.Summary.BillingMode,
	}
	return response
}

func (h *AgentHandler) cachedAgentQuota(key string) (agentQuotaResponse, bool) {
	h.quotaMu.Lock()
	defer h.quotaMu.Unlock()
	entry, ok := h.quotaCache[key]
	if !ok || time.Now().After(entry.expiresAt) {
		delete(h.quotaCache, key)
		return agentQuotaResponse{}, false
	}
	return entry.response, true
}

func (h *AgentHandler) storeAgentQuota(key string, response agentQuotaResponse) {
	h.quotaMu.Lock()
	defer h.quotaMu.Unlock()
	if h.quotaCache == nil {
		h.quotaCache = make(map[string]agentQuotaCacheEntry)
	}
	h.quotaCache[key] = agentQuotaCacheEntry{response: response, expiresAt: time.Now().Add(agentQuotaCacheTTL)}
}

func (h *AgentHandler) ownedAgents(uid int64) ([]AgentSummary, error) {
	ownedBots, err := h.db.ListBotsByOwner(uid)
	if err != nil {
		return nil, err
	}
	agents := make([]AgentSummary, 0, len(ownedBots))
	for _, bot := range ownedBots {
		agent, ok := h.agentFromBotMap(uid, bot, "owner")
		if !ok {
			continue
		}
		agents = append(agents, agent)
	}
	return agents, nil
}

func (h *AgentHandler) visibleAgents(uid int64) ([]AgentSummary, error) {
	agents, err := h.ownedAgents(uid)
	if err != nil {
		return nil, err
	}
	seen := make(map[int64]struct{}, len(agents))
	for _, agent := range agents {
		seen[agent.UID] = struct{}{}
	}

	friends, err := h.db.GetFriends(uid)
	if err != nil {
		return nil, err
	}
	for _, friend := range friends {
		if friend == nil {
			continue
		}
		if _, ok := seen[friend.ID]; ok {
			continue
		}
		// BotDisclose also marks human accounts whose identity may be shown in
		// conversations; they are not agents and must not enter this roster.
		if friend.AccountType != types.AccountBot {
			continue
		}
		agent := h.agentFromUser(uid, friend, "friend")
		seen[agent.UID] = struct{}{}
		agents = append(agents, agent)
	}

	if metadataStore, ok := h.db.(store.AgentSelectionMetadataStore); ok {
		metadata, err := metadataStore.ListAgentSelectionMetadata(uid)
		if err != nil {
			return nil, err
		}
		for i := range agents {
			facts, ok := metadata[agents[i].UID]
			if !ok {
				continue
			}
			isCloud := facts.IsCloud
			agents[i].IsCloud = &isCloud
			if !facts.AddedAt.IsZero() {
				addedAt := facts.AddedAt
				agents[i].AddedAt = &addedAt
			}
		}
	}

	sort.SliceStable(agents, func(i, j int) bool {
		if agents[i].Relation != agents[j].Relation {
			return agents[i].Relation == "owner"
		}
		return agents[i].DisplayName < agents[j].DisplayName
	})
	return agents, nil
}

func (h *AgentHandler) accessibleAgent(uid, agentUID int64) (AgentSummary, int, error) {
	user, relation, status, err := accessibleAgentUser(h.db, uid, agentUID)
	if err != nil {
		return AgentSummary{}, status, err
	}

	return h.agentFromUser(uid, user, relation), 0, nil
}

func accessibleAgentUser(db store.Store, uid, agentUID int64) (*types.User, string, int, error) {
	if agentUID <= 0 {
		return nil, "", http.StatusBadRequest, errInvalidAgentUID{}
	}
	if db == nil {
		return nil, "", http.StatusInternalServerError, errAgentAccessCheck{}
	}

	user, err := db.GetUser(agentUID)
	if err != nil || user == nil {
		return nil, "", http.StatusNotFound, errAgentNotFound{}
	}
	if user.AccountType != types.AccountBot {
		return nil, "", http.StatusBadRequest, errNotAgent{}
	}

	relation := ""
	if ownerUID, err := db.GetBotOwner(agentUID); err == nil && ownerUID == uid {
		relation = "owner"
	}
	if relation == "" {
		areFriends, err := db.AreFriends(uid, agentUID)
		if err != nil {
			return nil, "", http.StatusInternalServerError, errAgentAccessCheck{}
		}
		if areFriends {
			relation = "friend"
		}
	}
	if relation == "" {
		return nil, "", http.StatusForbidden, errAgentForbidden{}
	}
	return user, relation, 0, nil
}

func validateAgentP2PMessageAccess(db store.Store, uid int64, accountType types.AccountType, peerUID int64) (int, string) {
	if db == nil || uid <= 0 || peerUID <= 0 || accountType == types.AccountBot {
		return 0, ""
	}
	peer, err := db.GetUser(peerUID)
	if err != nil || peer == nil || peer.AccountType != types.AccountBot {
		return 0, ""
	}
	if _, _, status, err := accessibleAgentUser(db, uid, peerUID); err != nil {
		return status, err.Error()
	}
	return 0, ""
}

func (h *AgentHandler) agentFromBotMap(viewerUID int64, bot map[string]interface{}, relation string) (AgentSummary, bool) {
	uid := mapID(bot["id"])
	if uid <= 0 {
		return AgentSummary{}, false
	}
	displayName := mapString(bot["display_name"])
	if displayName == "" {
		displayName = mapString(bot["username"])
	}
	isCloud := mapString(bot["tenant_name"]) != ""
	agent := AgentSummary{
		ID:                    uid,
		UID:                   uid,
		Username:              mapString(bot["username"]),
		DisplayName:           displayName,
		AvatarURL:             mapString(bot["avatar_url"]),
		Relation:              relation,
		TopicID:               p2pTopicID(viewerUID, uid),
		IsBot:                 true,
		IsOnline:              h.agentRuntimeOnline(uid),
		Visibility:            mapString(bot["visibility"]),
		DeploymentStatus:      mapString(bot["deployment_status"]),
		CloudArtifactsEnabled: true,
		IsCloud:               &isCloud,
	}
	return agent, true
}

func (h *AgentHandler) agentFromUser(viewerUID int64, user *types.User, relation string) AgentSummary {
	displayName := displayNameOrUsername(user.DisplayName, user.Username)
	return AgentSummary{
		ID:                    user.ID,
		UID:                   user.ID,
		Username:              user.Username,
		DisplayName:           displayName,
		AvatarURL:             user.AvatarURL,
		Relation:              relation,
		TopicID:               p2pTopicID(viewerUID, user.ID),
		IsBot:                 true,
		IsOnline:              h.agentRuntimeOnline(user.ID),
		CloudArtifactsEnabled: true,
	}
}

func (h *AgentHandler) agentRuntimeOnline(uid int64) bool {
	if h == nil || h.hub == nil {
		return false
	}
	return h.hub.BotRuntimeOnline(uid)
}

func mapString(value interface{}) string {
	switch v := value.(type) {
	case string:
		return v
	case []byte:
		return string(v)
	default:
		return ""
	}
}

type errInvalidAgentUID struct{}

func (errInvalidAgentUID) Error() string { return "invalid agent_uid" }

type errAgentNotFound struct{}

func (errAgentNotFound) Error() string { return "agent not found" }

type errNotAgent struct{}

func (errNotAgent) Error() string { return "user is not an agent" }

type errAgentForbidden struct{}

func (errAgentForbidden) Error() string { return "agent is not available to this user" }

type errAgentAccessCheck struct{}

func (errAgentAccessCheck) Error() string { return "failed to check agent access" }
