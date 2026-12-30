package server

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strconv"
	"strings"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

const (
	conversationModelSourceConversation = "conversation"
	conversationModelSourceBot          = "bot"

	conversationModelKindInherit = "inherit"

	conversationModelMinRuntimeVersion = "1.8.5"
)

type conversationModelUpdateRequest struct {
	Kind            string `json:"kind,omitempty"`
	ModelID         string `json:"model_id,omitempty"`
	ReasoningEffort string `json:"reasoning_effort,omitempty"`
}

type conversationGroupMembersReader interface {
	GetGroupMembers(groupID int64) ([]*types.GroupMember, error)
}

type conversationRuntimeVersionReader interface {
	GetBotDefinition(botUID int64) (*types.BotDefinitionRecord, error)
}

// ConversationModelHandler manages per-(bot, topic) model overrides. Any
// account whose bot catalog contains OpenAI Responses models can select them
// per conversation. Non-Responses models and runtimes predating per-
// conversation support stay on the legacy bot-level path.
type ConversationModelHandler struct {
	owners   botModelOwnershipStore
	models   store.BotModelConfigStore
	bindings store.ConversationModelStore
	config   *BotModelConfigHandler
	groups   conversationGroupMembersReader
}

func NewConversationModelHandler(
	owners botModelOwnershipStore,
	models store.BotModelConfigStore,
	bindings store.ConversationModelStore,
	config *BotModelConfigHandler,
) *ConversationModelHandler {
	handler := &ConversationModelHandler{
		owners:   owners,
		models:   models,
		bindings: bindings,
		config:   config,
	}
	if reader, ok := owners.(conversationGroupMembersReader); ok {
		handler.groups = reader
	} else if reader, ok := models.(conversationGroupMembersReader); ok {
		handler.groups = reader
	}
	return handler
}

func (h *ConversationModelHandler) runtimeVersionForBot(botUID int64) string {
	for _, candidate := range []interface{}{h.owners, h.models} {
		reader, ok := candidate.(conversationRuntimeVersionReader)
		if !ok {
			continue
		}
		record, err := reader.GetBotDefinition(botUID)
		if err != nil || record == nil || record.DefaultPrompt == nil {
			continue
		}
		if version := strings.TrimSpace(record.DefaultPrompt.XiaoBaVersion); version != "" {
			return version
		}
	}
	return ""
}

func conversationRuntimeVersionAtLeast(version string, wantMajor, wantMinor, wantPatch int) bool {
	version = strings.TrimSpace(version)
	version = strings.TrimPrefix(version, "v")
	if version == "" {
		return false
	}
	if build := strings.IndexByte(version, '+'); build >= 0 {
		version = version[:build]
	}
	if strings.Contains(version, "-") {
		// Pre-releases are not accepted as a stable conversation-model runtime.
		return false
	}
	parts := strings.Split(version, ".")
	if len(parts) != 3 {
		return false
	}
	numbers := make([]int, 3)
	for index, part := range parts {
		if part == "" {
			return false
		}
		parsed, err := strconv.Atoi(part)
		if err != nil || parsed < 0 {
			return false
		}
		numbers[index] = parsed
	}
	if numbers[0] != wantMajor {
		return numbers[0] > wantMajor
	}
	if numbers[1] != wantMinor {
		return numbers[1] > wantMinor
	}
	return numbers[2] >= wantPatch
}

func conversationModelRuntimeSupported(version string) bool {
	return conversationRuntimeVersionAtLeast(version, 1, 8, 5)
}

// HandleOwner serves GET/PATCH /api/conversations/model?uid=<bot>&topic_id=<topic>.
func (h *ConversationModelHandler) HandleOwner(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPatch {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	ownerUID := UIDFromContext(r.Context())
	if ownerUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	botUID, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("uid")), 10, 64)
	if err != nil || botUID <= 0 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid uid"})
		return
	}
	if h == nil || h.owners == nil || h.models == nil || h.config == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "conversation model configuration is unavailable"})
		return
	}
	actualOwner, err := h.owners.GetBotOwner(botUID)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "bot not found"})
		return
	}
	if actualOwner != ownerUID {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "not your bot"})
		return
	}
	topicID := strings.TrimSpace(r.URL.Query().Get("topic_id"))
	if topicID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "topic_id is required"})
		return
	}
	if !h.topicAllowedForOwner(topicID, ownerUID, botUID) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "topic does not belong to this bot conversation"})
		return
	}
	if r.Method == http.MethodPatch {
		h.handleOwnerPatch(w, r, ownerUID, botUID, topicID)
		return
	}
	response, _, err := h.buildResponse(r.Context(), ownerUID, botUID, topicID, false)
	if err != nil {
		log.Printf("conversation model owner read failed bot_uid=%d topic=%q: %v", botUID, topicID, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load conversation model configuration"})
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (h *ConversationModelHandler) handleOwnerPatch(
	w http.ResponseWriter,
	r *http.Request,
	ownerUID, botUID int64,
	topicID string,
) {
	if !h.config.managementEnabled(ownerUID) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "cloud bot model management is not enabled for this account"})
		return
	}
	if h.bindings == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "conversation model storage is unavailable"})
		return
	}
	var req conversationModelUpdateRequest
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid request"})
		return
	}
	kind := strings.ToLower(strings.TrimSpace(req.Kind))
	modelID := strings.TrimSpace(req.ModelID)
	if (kind == "" && modelID == "") || kind == conversationModelKindInherit || strings.EqualFold(modelID, conversationModelKindInherit) {
		if err := h.bindings.DeleteConversationModelBinding(botUID, topicID); err != nil {
			log.Printf("conversation model delete failed bot_uid=%d topic=%q: %v", botUID, topicID, err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to reset conversation model"})
			return
		}
		response, _, err := h.buildResponse(r.Context(), ownerUID, botUID, topicID, false)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load conversation model configuration"})
			return
		}
		writeJSON(w, http.StatusOK, response)
		return
	}
	if kind != "" && kind != botModelKindCatalog {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported model kind"})
		return
	}
	if _, err := h.config.creditPermission(r.Context(), ownerUID); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{
			"error": "model permission is unavailable",
			"code":  "model_entitlement_unavailable",
		})
		return
	}
	runtimeVersion := h.runtimeVersionForBot(botUID)
	if !conversationModelRuntimeSupported(runtimeVersion) {
		writeJSON(w, http.StatusConflict, map[string]interface{}{
			"error":                                  "current XiaoBa version does not support per-conversation model switching; update XiaoBa to " + conversationModelMinRuntimeVersion + " or later",
			"code":                                   "conversation_model_runtime_unsupported",
			"runtime_version":                        runtimeVersion,
			"runtime_conversation_model_min_version": conversationModelMinRuntimeVersion,
		})
		return
	}
	storedConfig, err := h.models.GetBotModelConfig(botUID)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load bot model configuration"})
		return
	}
	catalog, _ := h.config.catalogWithUsageForCurrent(
		r.Context(), ownerUID, botUID, false, botModelCurrentCatalogModelID(storedConfig),
	)
	conversationItems := conversationModelCatalogItems(catalog)
	item, found := findCatalogItemIn(conversationItems, modelID)
	if !found {
		if _, inCatalog := findCatalogItemIn(catalog, modelID); inCatalog {
			writeJSON(w, http.StatusBadRequest, map[string]string{
				"error": "model does not support per-conversation switching; only OpenAI Responses models can be selected per conversation",
				"code":  "conversation_model_unsupported",
			})
			return
		}
		if _, _, staticOK := normalizeBotModelSelection(modelID, req.ReasoningEffort); staticOK {
			writeJSON(w, http.StatusForbidden, map[string]string{
				"error": "model is not included in the current plan",
				"code":  "model_not_in_plan",
			})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported model or reasoning effort"})
		return
	}
	if !item.Available {
		writeJSON(w, http.StatusForbidden, map[string]string{
			"error": "model is not included in the current plan",
			"code":  "model_not_in_plan",
		})
		return
	}
	reasoning, ok := normalizeCatalogItemSelection(item, req.ReasoningEffort)
	if !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "unsupported model or reasoning effort"})
		return
	}
	if _, err := h.bindings.SaveConversationModelBinding(botUID, topicID, botModelKindCatalog, item.ID, reasoning, ownerUID); err != nil {
		log.Printf("conversation model save failed bot_uid=%d topic=%q: %v", botUID, topicID, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to save conversation model configuration"})
		return
	}
	response, _, err := h.buildResponse(r.Context(), ownerUID, botUID, topicID, false)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load conversation model configuration"})
		return
	}
	writeJSON(w, http.StatusOK, response)
}

// HandleRuntime serves GET /api/bot/conversation-model?topic_id=<topic> for a
// bot runtime authenticated with the bot API key.
func (h *ConversationModelHandler) HandleRuntime(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]string{"error": "method not allowed"})
		return
	}
	botUID := UIDFromContext(r.Context())
	if botUID <= 0 {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if h == nil || h.owners == nil || h.models == nil || h.config == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "conversation model configuration is unavailable"})
		return
	}
	ownerUID, err := h.owners.GetBotOwner(botUID)
	if err != nil {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "bot api key required"})
		return
	}
	topicID := strings.TrimSpace(r.URL.Query().Get("topic_id"))
	if topicID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "topic_id is required"})
		return
	}
	if !h.topicAllowedForBot(topicID, botUID) {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "topic does not belong to this bot"})
		return
	}
	response, _, err := h.buildResponse(r.Context(), ownerUID, botUID, topicID, true)
	if err != nil {
		log.Printf("conversation model runtime read failed bot_uid=%d topic=%q: %v", botUID, topicID, err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "failed to load conversation model configuration"})
		return
	}
	writeJSON(w, http.StatusOK, response)
}

func (h *ConversationModelHandler) buildResponse(
	ctx context.Context,
	ownerUID, botUID int64,
	topicID string,
	forRuntime bool,
) (map[string]interface{}, *botModelCreditPermission, error) {
	config, err := h.models.GetBotModelConfig(botUID)
	if err != nil {
		return nil, nil, err
	}
	managementEnabled := h.config.managementEnabled(ownerUID)
	var response map[string]interface{}
	var conversationItems []botModelCatalogItem
	if forRuntime {
		if !managementEnabled {
			response = botModelConfigResponse(botUID, nil)
			response["management_enabled"] = false
		} else {
			response, err = h.config.runtimeConfigResponse(botUID, config)
			if err != nil {
				return nil, nil, err
			}
			// Runtime reads need the same catalog authority as owner reads so a
			// revoked model or expired plan never runs through a stored override.
			catalog, _ := h.config.catalogWithUsageForCurrent(
				ctx, ownerUID, botUID, false, botModelCurrentCatalogModelID(config),
			)
			conversationItems = conversationModelCatalogItems(catalog)
		}
	} else {
		response = h.config.ownerConfigResponse(ctx, ownerUID, botUID, config, true)
		// Preserve the full bot-level catalog (legacy + credit) before the
		// conversation branch replaces models/desired with its override.
		response["bot_models"] = response["models"]
		response["bot_desired"] = response["desired"]
		if fullCatalog, ok := response["models"].([]botModelCatalogItem); ok {
			conversationItems = conversationModelCatalogItems(fullCatalog)
		}
	}

	credit, creditErr := h.config.creditPermission(ctx, ownerUID)
	switchingEnabled := managementEnabled && creditErr == nil && len(conversationItems) > 0
	runtimeVersion := h.runtimeVersionForBot(botUID)
	runtimeSupported := conversationModelRuntimeSupported(runtimeVersion)
	response["topic_id"] = topicID
	response["source"] = conversationModelSourceBot
	response["conversation_override"] = false
	response["conversation_revision"] = int64(0)
	response["session_model_switching_enabled"] = switchingEnabled
	response["runtime_version"] = runtimeVersion
	response["runtime_conversation_model_supported"] = runtimeSupported
	response["runtime_conversation_model_min_version"] = conversationModelMinRuntimeVersion
	if creditErr != nil {
		response["quota_error"] = "模型权限暂时无法同步"
	}
	if !forRuntime {
		response["management_enabled"] = managementEnabled
		if switchingEnabled {
			response["models"] = conversationItems
		}
	}

	if switchingEnabled && h.bindings != nil {
		binding, err := h.bindings.GetConversationModelBinding(botUID, topicID)
		if err != nil {
			return nil, nil, err
		}
		if binding != nil && strings.TrimSpace(binding.ModelID) != "" {
			if !runtimeSupported {
				// Keep the saved binding for a future runtime upgrade, but
				// report the bot-level selection as the effective model.
				response["conversation_binding_runtime_pending"] = true
			} else {
				item, ok := findCatalogItemIn(conversationItems, binding.ModelID)
				if !ok || !item.Available {
					// The model was retired, its plan entitlement ended, or its
					// credit pricing was revoked. Fall back to the bot-level
					// selection instead of running an unapproved model.
					response["conversation_binding_unavailable"] = true
				} else {
					desired := map[string]interface{}{
						"kind":             botModelKindCatalog,
						"model_id":         item.ID,
						"reasoning_effort": binding.ReasoningEffort,
						"revision":         binding.Revision,
						"updated_at":       binding.UpdatedAt,
					}
					if item.ContextWindowTokens > 0 {
						desired["context_window_tokens"] = item.ContextWindowTokens
					}
					runtime := item.Runtime
					if runtime == nil {
						runtime = catalogRuntimeDescriptor(item)
					}
					if runtime != nil {
						desired["runtime"] = runtime
					}
					response["desired"] = desired
					response["applied"] = map[string]interface{}{
						"kind":             botModelKindCatalog,
						"model_id":         item.ID,
						"reasoning_effort": binding.ReasoningEffort,
						"revision":         binding.Revision,
						"applied_at":       binding.UpdatedAt,
					}
					response["status"] = "applied"
					response["source"] = conversationModelSourceConversation
					response["conversation_override"] = true
					response["conversation_revision"] = binding.Revision
					response["conversation_binding"] = map[string]interface{}{
						"kind":             binding.Kind,
						"model_id":         binding.ModelID,
						"reasoning_effort": binding.ReasoningEffort,
						"revision":         binding.Revision,
						"updated_at":       binding.UpdatedAt,
					}
					delete(response, "conversation_binding_unavailable")
				}
			}
		}
	}
	return response, &credit, nil
}

func splitConversationSessionTopic(topicID string) (base, sessionID string, ok bool) {
	topicID = strings.TrimSpace(topicID)
	if topicID == "" || len(topicID) > 256 {
		return "", "", false
	}
	base = topicID
	if idx := strings.Index(topicID, "#bot:"); idx >= 0 {
		base = topicID[:idx]
		sessionID = topicID[idx+len("#bot:"):]
		if base == "" || strings.TrimSpace(sessionID) == "" {
			return "", "", false
		}
	}
	if strings.ContainsAny(base, " \t\r\n") {
		return "", "", false
	}
	return base, sessionID, true
}

func (h *ConversationModelHandler) topicAllowedForOwner(topicID string, ownerUID, botUID int64) bool {
	base, _, ok := splitConversationSessionTopic(topicID)
	if !ok {
		return false
	}
	if base == p2pTopicID(ownerUID, botUID) {
		return true
	}
	return h.groupTopicContains(base, ownerUID, botUID)
}

func (h *ConversationModelHandler) topicAllowedForBot(topicID string, botUID int64) bool {
	base, _, ok := splitConversationSessionTopic(topicID)
	if !ok {
		return false
	}
	parts := strings.Split(base, "_")
	if len(parts) == 3 && parts[0] == "p2p" {
		first, firstErr := strconv.ParseInt(parts[1], 10, 64)
		second, secondErr := strconv.ParseInt(parts[2], 10, 64)
		if firstErr != nil || secondErr != nil || first <= 0 || second <= 0 {
			return false
		}
		return first == botUID || second == botUID
	}
	if isGroupTopic(base) {
		groupID := extractGroupID(base)
		if groupID <= 0 || base != "grp_"+formatInt64(groupID) {
			return false
		}
		if h.groups == nil {
			return true
		}
		return h.groupTopicContains(base, botUID)
	}
	return false
}

func (h *ConversationModelHandler) groupTopicContains(base string, userIDs ...int64) bool {
	if !isGroupTopic(base) {
		return false
	}
	groupID := extractGroupID(base)
	if groupID <= 0 || base != "grp_"+formatInt64(groupID) {
		return false
	}
	if h.groups == nil {
		return false
	}
	members, err := h.groups.GetGroupMembers(groupID)
	if err != nil {
		return false
	}
	found := make(map[int64]bool, len(members))
	for _, member := range members {
		if member != nil {
			found[member.UserID] = true
		}
	}
	for _, uid := range userIDs {
		if !found[uid] {
			return false
		}
	}
	return true
}
