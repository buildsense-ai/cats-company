package server

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

type botModelConfigTestStore struct {
	owners                map[int64]int64
	models                map[int64]*types.BotModelConfig
	bindings              map[string]*types.ConversationModelBinding
	groups                map[int64][]*types.GroupMember
	defaultRuntimeVersion string
}

func (s *botModelConfigTestStore) GetBotOwner(botUID int64) (int64, error) {
	owner, ok := s.owners[botUID]
	if !ok {
		return 0, store.ErrStaleBotModelRevision
	}
	return owner, nil
}

func (s *botModelConfigTestStore) GetBotDefinition(botUID int64) (*types.BotDefinitionRecord, error) {
	return &types.BotDefinitionRecord{
		Exists: true,
		DefaultPrompt: &types.BotDefaultPromptSnapshot{
			XiaoBaVersion: s.defaultRuntimeVersion,
		},
	}, nil
}

func (s *botModelConfigTestStore) GetBotModelConfig(botUID int64) (*types.BotModelConfig, error) {
	if config := s.models[botUID]; config != nil {
		copy := *config
		return &copy, nil
	}
	return &types.BotModelConfig{}, nil
}

func (s *botModelConfigTestStore) MarkBotModelRuntimeProtocol(botUID int64, protocol string) (*types.BotModelConfig, error) {
	config, _ := s.GetBotModelConfig(botUID)
	config.RuntimeProtocol = protocol
	config.RuntimeProtocolSeen = "2026-07-21T00:00:00Z"
	s.models[botUID] = config
	return config, nil
}

func (s *botModelConfigTestStore) SaveBotDesiredModelConfig(botUID int64, kind, modelID, reasoningEffort, customCiphertext string) (*types.BotModelConfig, error) {
	config, _ := s.GetBotModelConfig(botUID)
	config.Kind = kind
	config.ModelID = modelID
	config.ReasoningEffort = reasoningEffort
	if customCiphertext != "" {
		config.CustomCiphertext = customCiphertext
	}
	config.Revision++
	config.LastAttemptRevision = 0
	config.LastError = ""
	s.models[botUID] = config
	return config, nil
}

func (s *botModelConfigTestStore) AckBotModelConfig(botUID, revision int64, kind, modelID, reasoningEffort, applyError string) (*types.BotModelConfig, error) {
	config, _ := s.GetBotModelConfig(botUID)
	if config.Revision != revision {
		return nil, store.ErrStaleBotModelRevision
	}
	config.LastAttemptRevision = revision
	config.LastError = applyError
	if applyError == "" {
		config.AppliedKind = kind
		config.AppliedRevision = revision
		config.AppliedModelID = modelID
		config.AppliedReasoning = reasoningEffort
	}
	s.models[botUID] = config
	return config, nil
}

func conversationBindingTestKey(botUID int64, topicID string) string {
	return strconv.FormatInt(botUID, 10) + ":" + topicID
}

func (s *botModelConfigTestStore) GetConversationModelBinding(botUID int64, topicID string) (*types.ConversationModelBinding, error) {
	if s.bindings == nil {
		return nil, nil
	}
	binding := s.bindings[conversationBindingTestKey(botUID, topicID)]
	if binding == nil {
		return nil, nil
	}
	copy := *binding
	return &copy, nil
}

func (s *botModelConfigTestStore) SaveConversationModelBinding(botUID int64, topicID, kind, modelID, reasoningEffort string, updatedBy int64) (*types.ConversationModelBinding, error) {
	if s.bindings == nil {
		s.bindings = map[string]*types.ConversationModelBinding{}
	}
	key := conversationBindingTestKey(botUID, topicID)
	previous := s.bindings[key]
	revision := int64(1)
	if previous != nil {
		revision = previous.Revision + 1
	}
	binding := &types.ConversationModelBinding{
		Kind:            kind,
		ModelID:         modelID,
		ReasoningEffort: reasoningEffort,
		Revision:        revision,
		UpdatedBy:       updatedBy,
		UpdatedAt:       "2026-12-29T00:00:00Z",
	}
	s.bindings[key] = binding
	copy := *binding
	return &copy, nil
}

func (s *botModelConfigTestStore) DeleteConversationModelBinding(botUID int64, topicID string) error {
	if s.bindings != nil {
		delete(s.bindings, conversationBindingTestKey(botUID, topicID))
	}
	return nil
}

func (s *botModelConfigTestStore) GetGroupMembers(groupID int64) ([]*types.GroupMember, error) {
	return s.groups[groupID], nil
}

func enableBotModelEncryption(t *testing.T) {
	t.Helper()
	t.Setenv(botModelEncryptionKeyEnv, base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef")))
}

func TestLegacyModelConfigIncludesCatalogRuntimeDescriptor(t *testing.T) {
	t.Setenv(deepSeekAnthropicLanePercentEnv, "")
	t.Setenv(deepSeekAnthropicLaneBotsEnv, "")
	config := &types.BotModelConfig{Revision: 7, UpdatedAt: "2026-09-11T00:00:00Z"}
	desired := desiredModelConfigResponse(501, botModelKindCatalog, "deepseek-flash", "", config)
	runtime, ok := desired["runtime"].(*botModelRuntimeDescriptor)
	if !ok || runtime == nil {
		t.Fatalf("runtime descriptor missing: %#v", desired["runtime"])
	}
	if runtime.CatalogModelID != "deepseek-flash" || runtime.Model != "deepseek-flash" || runtime.Provider != "openai" {
		t.Fatalf("unexpected runtime descriptor: %+v", runtime)
	}
	if runtime.ContextWindowTokens != 1_000_000 || runtime.OpenAIAPIMode != "responses" {
		t.Fatalf("unexpected runtime metadata: %+v", runtime)
	}
}

func markTestBotModelRuntime(t *testing.T, db *botModelConfigTestStore, botUID int64) {
	t.Helper()
	if _, err := db.MarkBotModelRuntimeProtocol(botUID, botModelRuntimeProtocol); err != nil {
		t.Fatal(err)
	}
}

func TestOwnerCanSelectBotModelAndFriendCannot(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)

	req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"model_id":"deepseek-flash","reasoning_effort":"max"}`,
	))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	handler.HandleOwnerConfig(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner status=%d body=%s", rec.Code, rec.Body.String())
	}
	if got := db.models[43]; got == nil || got.ModelID != "deepseek-flash" || got.ReasoningEffort != "max" || got.Revision != 1 {
		t.Fatalf("saved config=%+v", got)
	}

	friendReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"model_id":"minimax-m2.7"}`,
	))
	friendReq = friendReq.WithContext(context.WithValue(friendReq.Context(), uidKey, int64(85)))
	friendRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(friendRec, friendReq)
	if friendRec.Code != http.StatusForbidden {
		t.Fatalf("friend status=%d body=%s, want 403", friendRec.Code, friendRec.Body.String())
	}
}

func TestCloudModelRolloutAllowsOnlyConfiguredOwners(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7, 44: 8},
		models: map[int64]*types.BotModelConfig{
			43: {},
			44: {Kind: botModelKindCatalog, ModelID: "minimax-m3", Revision: 2},
		},
	}
	handler := NewBotModelConfigHandler(db, db)
	handler.SetRollout(false, map[int64]bool{7: true})

	allowedReq := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43", nil)
	allowedReq = allowedReq.WithContext(context.WithValue(allowedReq.Context(), uidKey, int64(7)))
	allowedRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(allowedRec, allowedReq)
	if allowedRec.Code != http.StatusOK || !strings.Contains(allowedRec.Body.String(), `"management_enabled":true`) {
		t.Fatalf("allowed status=%d body=%s", allowedRec.Code, allowedRec.Body.String())
	}

	blockedReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=44", strings.NewReader(
		`{"kind":"catalog","model_id":"gpt-5.6-terra","reasoning_effort":"medium"}`,
	))
	blockedReq = blockedReq.WithContext(context.WithValue(blockedReq.Context(), uidKey, int64(8)))
	blockedRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(blockedRec, blockedReq)
	if blockedRec.Code != http.StatusForbidden {
		t.Fatalf("blocked status=%d body=%s", blockedRec.Code, blockedRec.Body.String())
	}
	if db.models[44].ModelID != "minimax-m3" || db.models[44].Revision != 2 {
		t.Fatalf("blocked owner changed model config: %+v", db.models[44])
	}

	runtimeReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeReq = runtimeReq.WithContext(context.WithValue(runtimeReq.Context(), uidKey, int64(44)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(runtimeRec, runtimeReq)
	if runtimeRec.Code != http.StatusOK ||
		!strings.Contains(runtimeRec.Body.String(), `"management_enabled":false`) ||
		!strings.Contains(runtimeRec.Body.String(), `"configured":false`) {
		t.Fatalf("runtime status=%d body=%s", runtimeRec.Code, runtimeRec.Body.String())
	}
}

func TestOldRuntimeCannotSwitchUntilItRegistersCloudModelProtocol(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	handler := NewBotModelConfigHandler(db, db)

	ownerGet := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43", nil)
	ownerGet = ownerGet.WithContext(context.WithValue(ownerGet.Context(), uidKey, int64(7)))
	ownerGetRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(ownerGetRec, ownerGet)
	if ownerGetRec.Code != http.StatusOK ||
		!strings.Contains(ownerGetRec.Body.String(), `"runtime_supported":false`) ||
		!strings.Contains(ownerGetRec.Body.String(), botModelRuntimeUnavailableReason) {
		t.Fatalf("owner get status=%d body=%s", ownerGetRec.Code, ownerGetRec.Body.String())
	}

	blockedPatch := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"kind":"catalog","model_id":"gpt-5.6-terra","reasoning_effort":"medium"}`,
	))
	blockedPatch = blockedPatch.WithContext(context.WithValue(blockedPatch.Context(), uidKey, int64(7)))
	blockedRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(blockedRec, blockedPatch)
	if blockedRec.Code != http.StatusConflict || db.models[43] != nil {
		t.Fatalf("old runtime patch status=%d body=%s config=%+v", blockedRec.Code, blockedRec.Body.String(), db.models[43])
	}

	runtimeGet := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeGet = runtimeGet.WithContext(context.WithValue(runtimeGet.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(runtimeRec, runtimeGet)
	if runtimeRec.Code != http.StatusOK || !botModelRuntimeSupported(db.models[43]) || db.models[43].Revision != 0 {
		t.Fatalf("runtime registration status=%d body=%s config=%+v", runtimeRec.Code, runtimeRec.Body.String(), db.models[43])
	}

	allowedPatch := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"kind":"catalog","model_id":"gpt-5.6-terra","reasoning_effort":"medium"}`,
	))
	allowedPatch = allowedPatch.WithContext(context.WithValue(allowedPatch.Context(), uidKey, int64(7)))
	allowedRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(allowedRec, allowedPatch)
	// The retired GPT-5.6 id resolves through the legacy alias and is stored as
	// the successor, so old clients keep working without a local update.
	if allowedRec.Code != http.StatusOK || db.models[43].ModelID != "gpt-6.1-sol" || db.models[43].Revision != 1 {
		t.Fatalf("new runtime patch status=%d body=%s config=%+v", allowedRec.Code, allowedRec.Body.String(), db.models[43])
	}
}

func TestGPTCatalogUsesRelayReasoningEfforts(t *testing.T) {
	model, effort, ok := normalizeBotModelSelection("gpt-6.1-sol", "xhigh")
	if !ok || model.ID != "gpt-6.1-sol" || model.Provider != "openai" || model.Protocol != "OpenAI Responses" || model.ContextWindowTokens != 256000 || effort != "xhigh" {
		t.Fatalf("selection model=%+v effort=%q ok=%v", model, effort, ok)
	}

	// The retired GPT-5.6 family resolves onto its successor, keeping stored
	// selections and old clients working.
	for _, retired := range gpt56RetiredModelIDs {
		resolved, resolvedEffort, valid := normalizeBotModelSelection(retired, "")
		if !valid || resolved.ID != "gpt-6.1-sol" || resolvedEffort != "medium" {
			t.Fatalf("retired %s must resolve to gpt-6.1-sol: model=%+v effort=%q valid=%v", retired, resolved, resolvedEffort, valid)
		}
	}

	for _, modelID := range []string{"gpt-6-sol", "gpt-6.1-sol"} {
		catalogModel, defaultEffort, valid := normalizeBotModelSelection(modelID, "")
		if !valid || catalogModel.ContextWindowTokens != 256000 || defaultEffort != "medium" {
			t.Fatalf("default selection for %s: model=%+v effort=%q valid=%v", modelID, catalogModel, defaultEffort, valid)
		}
	}

	if _, _, valid := normalizeBotModelSelection("gpt-6.1-sol", "max"); valid {
		t.Fatal("GPT must reject DeepSeek-only max effort")
	}
	if _, _, valid := normalizeBotModelSelection("deepseek-v4-flash", "xhigh"); valid {
		t.Fatal("DeepSeek must reject GPT-only xhigh effort")
	}
}

func TestDeepSeekCatalogUsesOpenAIResponsesAndVisionReasoningEfforts(t *testing.T) {
	model, effort, ok := normalizeBotModelSelection("deepseek-v4-flash", "")
	if !ok || model.Provider != "openai" || model.Protocol != "OpenAI Responses" || model.ContextWindowTokens != 1000000 || effort != "high" {
		t.Fatalf("selection model=%+v effort=%q ok=%v", model, effort, ok)
	}
	for _, value := range []string{"low", "high", "max", "disabled"} {
		if _, got, valid := normalizeBotModelSelection("deepseek-v4-flash", value); !valid || got != value {
			t.Fatalf("DeepSeek effort %q: valid=%v got=%q", value, valid, got)
		}
	}
	if _, _, valid := normalizeBotModelSelection("deepseek-v4-flash", "xhigh"); valid {
		t.Fatal("DeepSeek must reject GPT-only xhigh effort")
	}
}

func TestCatalogModelRuntimeShipsContextWindowTokens(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	handler := NewBotModelConfigHandler(db, db)

	// 注册 cloud runtime protocol（模拟旧运行时升级）
	runtimeRegister := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeRegister = runtimeRegister.WithContext(context.WithValue(runtimeRegister.Context(), uidKey, int64(43)))
	runtimeRegisterRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(runtimeRegisterRec, runtimeRegister)
	if runtimeRegisterRec.Code != http.StatusOK || !botModelRuntimeSupported(db.models[43]) {
		t.Fatalf("runtime registration status=%d body=%s", runtimeRegisterRec.Code, runtimeRegisterRec.Body.String())
	}

	// 选择 gpt-6-sol catalog 模型
	patch := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"kind":"catalog","model_id":"gpt-6-sol","reasoning_effort":"medium"}`,
	))
	patch = patch.WithContext(context.WithValue(patch.Context(), uidKey, int64(7)))
	patchRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(patchRec, patch)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("patch status=%d body=%s", patchRec.Code, patchRec.Body.String())
	}

	// 云端 runtime 响应必须带上 catalog 权威 context_window_tokens=256000，
	// 设备不再从本地 profile 猜测。
	runtimeReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeReq = runtimeReq.WithContext(context.WithValue(runtimeReq.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(runtimeRec, runtimeReq)
	if runtimeRec.Code != http.StatusOK ||
		!strings.Contains(runtimeRec.Body.String(), `"model_id":"gpt-6-sol"`) ||
		!strings.Contains(runtimeRec.Body.String(), `"context_window_tokens":256000`) {
		t.Fatalf("runtime status=%d body=%s", runtimeRec.Code, runtimeRec.Body.String())
	}

	// 自定义模型不受影响：catalog 只对 catalog kind 生效
	if _, ok := catalogContextWindowTokens("custom"); ok {
		t.Fatal("catalogContextWindowTokens must not resolve custom model ids")
	}
}

func TestDefaultModelIsDisplayOnlyUntilOwnerEnablesCloudManagement(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	handler := NewBotModelConfigHandler(db, db)

	getReq := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43", nil)
	getReq = getReq.WithContext(context.WithValue(getReq.Context(), uidKey, int64(7)))
	getRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(getRec, getReq)
	if getRec.Code != http.StatusOK || !strings.Contains(getRec.Body.String(), `"configured":false`) {
		t.Fatalf("get status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	if db.models[43] != nil {
		t.Fatal("reading the displayed default must not enable cloud management")
	}
	markTestBotModelRuntime(t, db, 43)

	patchReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"model_id":"minimax-m3"}`,
	))
	patchReq = patchReq.WithContext(context.WithValue(patchReq.Context(), uidKey, int64(7)))
	patchRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(patchRec, patchReq)
	if patchRec.Code != http.StatusOK || !strings.Contains(patchRec.Body.String(), `"configured":true`) {
		t.Fatalf("patch status=%d body=%s", patchRec.Code, patchRec.Body.String())
	}
	if db.models[43] == nil || db.models[43].Revision != 1 {
		t.Fatalf("saved config=%+v", db.models[43])
	}
}

func TestOwnerCanReturnBotToDeviceLocalModelConfiguration(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {ModelID: "minimax-m3", RuntimeProtocol: botModelRuntimeProtocol, Revision: 2},
		},
	}
	handler := NewBotModelConfigHandler(db, db)
	req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"model_id":"local"}`,
	))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	handler.HandleOwnerConfig(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"configured":false`) ||
		!strings.Contains(rec.Body.String(), `"model_id":"local"`) || !strings.Contains(rec.Body.String(), `"status":"pending"`) {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if db.models[43].Kind != botModelKindLocal || db.models[43].ModelID != botModelKindLocal || db.models[43].Revision != 3 {
		t.Fatalf("saved config=%+v", db.models[43])
	}

	runtimeReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeReq = runtimeReq.WithContext(context.WithValue(runtimeReq.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(runtimeRec, runtimeReq)
	if runtimeRec.Code != http.StatusOK || !strings.Contains(runtimeRec.Body.String(), `"configured":false`) ||
		!strings.Contains(runtimeRec.Body.String(), `"revision":3`) || !strings.Contains(runtimeRec.Body.String(), `"status":"pending"`) {
		t.Fatalf("runtime status=%d body=%s", runtimeRec.Code, runtimeRec.Body.String())
	}

	ackReq := httptest.NewRequest(http.MethodPost, "/api/bot/model-config/ack", strings.NewReader(
		`{"revision":3,"kind":"local","model_id":"local"}`,
	))
	ackReq = ackReq.WithContext(context.WithValue(ackReq.Context(), uidKey, int64(43)))
	ackRec := httptest.NewRecorder()
	handler.HandleRuntimeAck(ackRec, ackReq)
	if ackRec.Code != http.StatusOK || !strings.Contains(ackRec.Body.String(), `"status":"local"`) {
		t.Fatalf("ack status=%d body=%s", ackRec.Code, ackRec.Body.String())
	}
	if db.models[43].AppliedRevision != 3 || db.models[43].AppliedKind != "local" || db.models[43].AppliedModelID != "local" {
		t.Fatalf("acked config=%+v", db.models[43])
	}

	repeatReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(`{"model_id":"local"}`))
	repeatReq = repeatReq.WithContext(context.WithValue(repeatReq.Context(), uidKey, int64(7)))
	repeatRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(repeatRec, repeatReq)
	if repeatRec.Code != http.StatusOK || db.models[43].Revision != 3 {
		t.Fatalf("repeat status=%d body=%s config=%+v", repeatRec.Code, repeatRec.Body.String(), db.models[43])
	}
}

func TestOwnerRetryCreatesNewRevisionUntilSelectionIsApplied(t *testing.T) {
	tests := []struct {
		name         string
		config       *types.BotModelConfig
		wantRevision int64
	}{
		{
			name: "pending selection",
			config: &types.BotModelConfig{
				ModelID: "deepseek-flash", ReasoningEffort: "high", RuntimeProtocol: botModelRuntimeProtocol, Revision: 3,
			},
			wantRevision: 4,
		},
		{
			name: "failed selection",
			config: &types.BotModelConfig{
				ModelID: "deepseek-flash", ReasoningEffort: "high", RuntimeProtocol: botModelRuntimeProtocol, Revision: 3,
				LastAttemptRevision: 3, LastError: "runtime reload failed",
			},
			wantRevision: 4,
		},
		{
			name: "applied selection",
			config: &types.BotModelConfig{
				ModelID: "deepseek-flash", ReasoningEffort: "high", RuntimeProtocol: botModelRuntimeProtocol, Revision: 3,
				AppliedRevision: 3, AppliedModelID: "deepseek-flash", AppliedReasoning: "high",
			},
			wantRevision: 3,
		},
		{
			// A stored legacy V4 selection is rewritten once so the device
			// reloads onto the current catalog model.
			name: "legacy applied selection converts once",
			config: &types.BotModelConfig{
				ModelID: "deepseek-v4-flash", ReasoningEffort: "high", RuntimeProtocol: botModelRuntimeProtocol, Revision: 3,
				AppliedRevision: 3, AppliedModelID: "deepseek-v4-flash", AppliedReasoning: "high",
			},
			wantRevision: 4,
		},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			db := &botModelConfigTestStore{
				owners: map[int64]int64{43: 7},
				models: map[int64]*types.BotModelConfig{43: test.config},
			}
			handler := NewBotModelConfigHandler(db, db)
			req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
				`{"model_id":"deepseek-flash","reasoning_effort":"high"}`,
			))
			req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
			rec := httptest.NewRecorder()
			handler.HandleOwnerConfig(rec, req)

			if rec.Code != http.StatusOK {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
			if got := db.models[43].Revision; got != test.wantRevision {
				t.Fatalf("revision=%d, want %d", got, test.wantRevision)
			}
		})
	}
}

func TestRuntimeReadsOwnConfigAndAcknowledgesCurrentRevision(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {ModelID: "deepseek-v4-flash", ReasoningEffort: "high", Revision: 3},
		},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)

	getReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	getReq = getReq.WithContext(context.WithValue(getReq.Context(), uidKey, int64(43)))
	getRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(getRec, getReq)
	if getRec.Code != http.StatusOK {
		t.Fatalf("get status=%d body=%s", getRec.Code, getRec.Body.String())
	}
	var body map[string]interface{}
	if err := json.Unmarshal(getRec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if _, exposed := body["models"]; exposed {
		t.Fatal("runtime response should not include the owner model catalog")
	}
	if desired, ok := body["desired"].(map[string]interface{}); !ok || desired["model_id"] != "deepseek-flash" {
		t.Fatalf("legacy stored selection was not converted in desired payload: %#v", body["desired"])
	}

	ackReq := httptest.NewRequest(http.MethodPost, "/api/bot/model-config/ack", strings.NewReader(
		`{"revision":3,"model_id":"deepseek-v4-flash","reasoning_effort":"high"}`,
	))
	ackReq = ackReq.WithContext(context.WithValue(ackReq.Context(), uidKey, int64(43)))
	ackRec := httptest.NewRecorder()
	handler.HandleRuntimeAck(ackRec, ackReq)
	if ackRec.Code != http.StatusOK {
		t.Fatalf("ack status=%d body=%s", ackRec.Code, ackRec.Body.String())
	}
	if db.models[43].AppliedRevision != 3 || db.models[43].AppliedModelID != "deepseek-flash" {
		t.Fatalf("ack config=%+v", db.models[43])
	}
}

func TestOwnerLegacyAppliedSelectionDoesNotLookPending(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {
				Kind: botModelKindCatalog, ModelID: "deepseek-v4-flash", ReasoningEffort: "high",
				RuntimeProtocol: botModelRuntimeProtocol, Revision: 3,
				AppliedRevision: 3, AppliedKind: botModelKindCatalog, AppliedModelID: "deepseek-v4-flash", AppliedReasoning: "high",
			},
		},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)
	req := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	handler.HandleOwnerConfig(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var body map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body["status"] != "applied" {
		t.Fatalf("legacy applied selection status=%v body=%s", body["status"], rec.Body.String())
	}
	applied, _ := body["applied"].(map[string]interface{})
	if applied["model_id"] != "deepseek-flash" {
		t.Fatalf("applied model=%v", applied["model_id"])
	}
	desired, _ := body["desired"].(map[string]interface{})
	if desired["model_id"] != "deepseek-flash" {
		t.Fatalf("desired model=%v", desired["model_id"])
	}
}

func TestRuntimeRejectsStaleModelAcknowledgement(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {ModelID: "minimax-m3", Revision: 4},
		},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)
	req := httptest.NewRequest(http.MethodPost, "/api/bot/model-config/ack", strings.NewReader(
		`{"revision":3,"model_id":"deepseek-v4-flash","reasoning_effort":"high"}`,
	))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(43)))
	rec := httptest.NewRecorder()
	handler.HandleRuntimeAck(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("status=%d body=%s, want 409", rec.Code, rec.Body.String())
	}
}

func TestCustomModelSecretIsEncryptedAndOnlyReturnedToBotRuntime(t *testing.T) {
	enableBotModelEncryption(t)
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)

	patchReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(`{
		"kind":"custom",
		"custom":{
			"protocol":"openai-responses",
			"api_base":"https://models.example.com/v1/",
			"model":"gpt-6-sol",
			"api_key":"sk-super-secret",
			"context_window_tokens":1000000,
			"max_tokens":8192,
			"reasoning_effort":"high"
		}
	}`))
	patchReq = patchReq.WithContext(context.WithValue(patchReq.Context(), uidKey, int64(7)))
	patchRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("patch status=%d body=%s", patchRec.Code, patchRec.Body.String())
	}
	stored := db.models[43]
	if stored == nil || stored.Kind != botModelKindCustom || stored.ModelID != "gpt-6-sol" || stored.CustomCiphertext == "" {
		t.Fatalf("saved config=%+v", stored)
	}
	if strings.Contains(stored.CustomCiphertext, "sk-super-secret") {
		t.Fatal("plaintext API key was persisted")
	}
	if strings.Contains(patchRec.Body.String(), "sk-super-secret") {
		t.Fatal("owner response exposed plaintext API key")
	}
	if !strings.Contains(patchRec.Body.String(), `"api_key_configured":true`) || !strings.Contains(patchRec.Body.String(), `"api_key_hint":"****cret"`) {
		t.Fatalf("owner response does not contain a safe key hint: %s", patchRec.Body.String())
	}
	if !strings.Contains(patchRec.Body.String(), `"context_window_tokens":1000000`) || strings.Contains(patchRec.Body.String(), `"max_tokens"`) {
		t.Fatalf("owner response must expose the owner-set context window while hiding max_tokens: %s", patchRec.Body.String())
	}

	runtimeReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeReq = runtimeReq.WithContext(context.WithValue(runtimeReq.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(runtimeRec, runtimeReq)
	if runtimeRec.Code != http.StatusOK || !strings.Contains(runtimeRec.Body.String(), "sk-super-secret") || !strings.Contains(runtimeRec.Body.String(), `"context_window_tokens":1000000`) {
		t.Fatalf("runtime status=%d body=%s", runtimeRec.Code, runtimeRec.Body.String())
	}
}

func TestCustomModelKeyRotationPreservesServerManagedTokenLimits(t *testing.T) {
	enableBotModelEncryption(t)
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)

	patch := func(body string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
		rec := httptest.NewRecorder()
		handler.HandleOwnerConfig(rec, req)
		return rec
	}
	first := patch(`{"kind":"custom","custom":{"protocol":"anthropic","api_base":"https://models.example.com","model":"model-a","api_key":"secret-a","context_window_tokens":128000}}`)
	if first.Code != http.StatusOK {
		t.Fatalf("first patch status=%d body=%s", first.Code, first.Body.String())
	}
	preserved := cloudCustomModelConfig{
		Protocol: "anthropic", APIBase: "https://models.example.com", Model: "model-a", APIKey: "secret-a",
		ContextWindowTokens: 256000, MaxTokens: 4096,
	}
	plaintext, err := json.Marshal(preserved)
	if err != nil {
		t.Fatal(err)
	}
	ciphertext, err := handler.secretCodec.encrypt(43, plaintext)
	if err != nil {
		t.Fatal(err)
	}
	db.models[43].CustomCiphertext = ciphertext
	second := patch(`{"kind":"custom","custom":{"protocol":"anthropic","api_base":"https://models.example.com","model":"model-b","api_key":"secret-b"}}`)
	if second.Code != http.StatusOK {
		t.Fatalf("second patch status=%d body=%s", second.Code, second.Body.String())
	}

	runtimeReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeReq = runtimeReq.WithContext(context.WithValue(runtimeReq.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(runtimeRec, runtimeReq)
	if runtimeRec.Code != http.StatusOK ||
		!strings.Contains(runtimeRec.Body.String(), `"model":"model-b"`) ||
		!strings.Contains(runtimeRec.Body.String(), `"api_key":"secret-b"`) ||
		!strings.Contains(runtimeRec.Body.String(), `"context_window_tokens":256000`) ||
		!strings.Contains(runtimeRec.Body.String(), `"max_tokens":4096`) {
		t.Fatalf("runtime status=%d body=%s", runtimeRec.Code, runtimeRec.Body.String())
	}
}

func TestCustomModelUpdateWithoutAPIKeyKeepsExistingAPIKeyAndTokenLimits(t *testing.T) {
	enableBotModelEncryption(t)
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)

	patch := func(body string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
		rec := httptest.NewRecorder()
		handler.HandleOwnerConfig(rec, req)
		return rec
	}
	first := patch(`{"kind":"custom","custom":{"protocol":"anthropic","api_base":"https://models.example.com","model":"model-a","api_key":"secret-a"}}`)
	if first.Code != http.StatusOK {
		t.Fatalf("first patch status=%d body=%s", first.Code, first.Body.String())
	}
	preserved := cloudCustomModelConfig{
		Protocol: "anthropic", APIBase: "https://models.example.com", Model: "model-a", APIKey: "secret-a",
		ContextWindowTokens: 256000, MaxTokens: 4096,
	}
	plaintext, err := json.Marshal(preserved)
	if err != nil {
		t.Fatal(err)
	}
	ciphertext, err := handler.secretCodec.encrypt(43, plaintext)
	if err != nil {
		t.Fatal(err)
	}
	db.models[43].CustomCiphertext = ciphertext
	second := patch(`{"kind":"custom","custom":{"protocol":"anthropic","api_base":"https://models.example.com","model":"model-b"}}`)
	if second.Code != http.StatusOK {
		t.Fatalf("second patch status=%d body=%s", second.Code, second.Body.String())
	}

	runtimeReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeReq = runtimeReq.WithContext(context.WithValue(runtimeReq.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	handler.HandleRuntimeConfig(runtimeRec, runtimeReq)
	if runtimeRec.Code != http.StatusOK ||
		!strings.Contains(runtimeRec.Body.String(), `"model":"model-b"`) ||
		!strings.Contains(runtimeRec.Body.String(), `"api_key":"secret-a"`) ||
		!strings.Contains(runtimeRec.Body.String(), `"context_window_tokens":256000`) ||
		!strings.Contains(runtimeRec.Body.String(), `"max_tokens":4096`) {
		t.Fatalf("runtime status=%d body=%s", runtimeRec.Code, runtimeRec.Body.String())
	}
}

func TestOwnerConfigResponseRetainsCanonicalSavedCustomModelWhileCatalogIsActive(t *testing.T) {
	enableBotModelEncryption(t)
	handler := NewBotModelConfigHandler(nil, nil)
	custom := cloudCustomModelConfig{
		Protocol:            "openai-responses",
		APIBase:             "https://models.example.com/v1",
		Model:               "private-model",
		APIKey:              "secret-a",
		ContextWindowTokens: 128000,
		ReasoningEffort:     "high",
	}
	plaintext, err := json.Marshal(custom)
	if err != nil {
		t.Fatal(err)
	}
	ciphertext, err := handler.secretCodec.encrypt(43, plaintext)
	if err != nil {
		t.Fatal(err)
	}
	record := &types.BotDefinitionRecord{
		Definition: types.BotDefinition{
			Schema: types.BotDefinitionSchema,
			BotID:  "43",
			Model:  types.BotDefinitionModel{Kind: "catalog", ModelID: "minimax-m3"},
		},
		SavedCustomModel: &types.BotDefinitionSavedCustomModel{APIKeyCiphertext: ciphertext},
		Exists:           true,
	}

	config := legacyConfigForDefinition(record)
	response := handler.ownerConfigResponse(context.Background(), 7, 43, config, false)
	saved, ok := response["custom"].(ownerCustomModelConfig)
	if !ok {
		t.Fatalf("owner response custom=%#v", response["custom"])
	}
	if saved.Model != "private-model" ||
		saved.APIBase != "https://models.example.com/v1" ||
		!saved.APIKeyConfigured ||
		saved.APIKeyHint != "****et-a" ||
		saved.ContextWindowTokens != 128000 {
		t.Fatalf("saved custom=%+v", saved)
	}

	prepared, _, err := handler.prepareCustomModelUpdate(43, &cloudCustomModelConfig{
		Protocol: "openai-responses",
		APIBase:  saved.APIBase,
		Model:    saved.Model,
	}, config)
	if err != nil {
		t.Fatal(err)
	}
	if prepared.APIKey != "secret-a" {
		t.Fatal("saved custom API key was not reused")
	}
}

func TestCustomModelUpdateDoesNotExposeStoredConfigurationErrors(t *testing.T) {
	enableBotModelEncryption(t)
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)
	invalidStored := cloudCustomModelConfig{
		Protocol: "anthropic", APIBase: "https://models.example.com", Model: "model-a", APIKey: "secret-a",
		ContextWindowTokens: 5000000, MaxTokens: 1000001,
	}
	plaintext, err := json.Marshal(invalidStored)
	if err != nil {
		t.Fatal(err)
	}
	ciphertext, err := handler.secretCodec.encrypt(43, plaintext)
	if err != nil {
		t.Fatal(err)
	}
	db.models[43].CustomCiphertext = ciphertext

	for _, tc := range []struct {
		name string
		body string
	}{
		{name: "new key", body: `{"kind":"custom","custom":{"protocol":"anthropic","api_base":"https://models.example.com","model":"model-b","api_key":"secret-b"}}`},
		{name: "empty key", body: `{"kind":"custom","custom":{"protocol":"anthropic","api_base":"https://models.example.com","model":"model-b"}}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(tc.body))
			req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
			rec := httptest.NewRecorder()
			handler.HandleOwnerConfig(rec, req)

			if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), `"error":"custom model configuration could not be updated"`) {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
			for _, sensitive := range []string{"context window", "max tokens", "5000000", "1000001", "secret-a"} {
				if strings.Contains(strings.ToLower(rec.Body.String()), sensitive) {
					t.Fatalf("owner response leaked %s: %s", sensitive, rec.Body.String())
				}
			}
		})
	}
}

func TestCustomModelRequiresServerEncryptionButCatalogDoesNot(t *testing.T) {
	t.Setenv(botModelEncryptionKeyEnv, "")
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)

	customReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"kind":"custom","custom":{"protocol":"anthropic","api_base":"https://models.example.com","model":"model-a","api_key":"secret-a","context_window_tokens":128000}}`,
	))
	customReq = customReq.WithContext(context.WithValue(customReq.Context(), uidKey, int64(7)))
	customRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(customRec, customReq)
	if customRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("custom status=%d body=%s, want 503", customRec.Code, customRec.Body.String())
	}

	catalogReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(`{"kind":"catalog","model_id":"minimax-m3"}`))
	catalogReq = catalogReq.WithContext(context.WithValue(catalogReq.Context(), uidKey, int64(7)))
	catalogRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(catalogRec, catalogReq)
	if catalogRec.Code != http.StatusOK {
		t.Fatalf("catalog status=%d body=%s", catalogRec.Code, catalogRec.Body.String())
	}
}

func TestUnreadableSavedCustomSecretDoesNotBlockOfficialModelManagement(t *testing.T) {
	enableBotModelEncryption(t)
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {
				Kind: botModelKindCatalog, ModelID: "minimax-m3", Revision: 3,
				CustomCiphertext: "v1:corrupted",
			},
		},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)
	req := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	handler.HandleOwnerConfig(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"model_id":"minimax-m3"`) || !strings.Contains(rec.Body.String(), `"custom_unavailable_reason"`) {
		t.Fatalf("body=%s", rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "corrupted") {
		t.Fatal("owner response exposed encrypted storage material")
	}
}

func TestCustomModelAcknowledgementTracksKind(t *testing.T) {
	enableBotModelEncryption(t)
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)

	ownerReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"kind":"custom","custom":{"protocol":"openai-chat-completions","api_base":"https://models.example.com/v1","model":"model-a","api_key":"secret-a","context_window_tokens":128000,"reasoning_effort":"medium"}}`,
	))
	ownerReq = ownerReq.WithContext(context.WithValue(ownerReq.Context(), uidKey, int64(7)))
	ownerRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(ownerRec, ownerReq)
	if ownerRec.Code != http.StatusOK {
		t.Fatalf("owner status=%d body=%s", ownerRec.Code, ownerRec.Body.String())
	}

	failureReq := httptest.NewRequest(http.MethodPost, "/api/bot/model-config/ack", strings.NewReader(
		`{"revision":1,"kind":"custom","model_id":"model-a","reasoning_effort":"medium","error":"provider rejected secret-a; total_cny=500; context_window_tokens=128000"}`,
	))
	failureReq = failureReq.WithContext(context.WithValue(failureReq.Context(), uidKey, int64(43)))
	failureRec := httptest.NewRecorder()
	handler.HandleRuntimeAck(failureRec, failureReq)
	if failureRec.Code != http.StatusOK || db.models[43].LastError != "provider rejected [REDACTED]; total_cny=500; context_window_tokens=128000" {
		t.Fatalf("failure status=%d config=%+v", failureRec.Code, db.models[43])
	}
	ownerGetReq := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43", nil)
	ownerGetReq = ownerGetReq.WithContext(context.WithValue(ownerGetReq.Context(), uidKey, int64(7)))
	ownerGetRec := httptest.NewRecorder()
	handler.HandleOwnerConfig(ownerGetRec, ownerGetReq)
	if ownerGetRec.Code != http.StatusOK || !strings.Contains(ownerGetRec.Body.String(), `"last_error":"模型配置应用失败"`) {
		t.Fatalf("owner failure status=%d body=%s", ownerGetRec.Code, ownerGetRec.Body.String())
	}
	for _, sensitive := range []string{"total_cny", "context_window_tokens=128000", "provider rejected"} {
		if strings.Contains(ownerGetRec.Body.String(), sensitive) {
			t.Fatalf("owner failure response leaked %s: %s", sensitive, ownerGetRec.Body.String())
		}
	}

	ackReq := httptest.NewRequest(http.MethodPost, "/api/bot/model-config/ack", strings.NewReader(
		`{"revision":1,"kind":"custom","model_id":"model-a","reasoning_effort":"medium"}`,
	))
	ackReq = ackReq.WithContext(context.WithValue(ackReq.Context(), uidKey, int64(43)))
	ackRec := httptest.NewRecorder()
	handler.HandleRuntimeAck(ackRec, ackReq)
	if ackRec.Code != http.StatusOK {
		t.Fatalf("ack status=%d body=%s", ackRec.Code, ackRec.Body.String())
	}
	if db.models[43].AppliedKind != botModelKindCustom || db.models[43].AppliedModelID != "model-a" {
		t.Fatalf("ack config=%+v", db.models[43])
	}
}

func TestOwnerPendingModelConfigRedactsStaleLastError(t *testing.T) {
	rawError := "provider still reconciling; total_cny=500; context_window_tokens=128000; max_tokens=8192"
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {
				Kind:                botModelKindCatalog,
				ModelID:             "minimax-m3",
				RuntimeProtocol:     botModelRuntimeProtocol,
				Revision:            2,
				AppliedKind:         botModelKindCatalog,
				AppliedModelID:      "deepseek-v4-flash",
				AppliedRevision:     1,
				LastAttemptRevision: 1,
				LastError:           rawError,
			},
		},
	}
	handler := NewBotModelConfigHandler(db, db)
	req := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleOwnerConfig(rec, req)

	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"status":"pending"`) {
		t.Fatalf("owner pending status=%d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"last_error":"模型配置应用失败"`) {
		t.Fatalf("owner pending error was not normalized: %s", rec.Body.String())
	}
	for _, sensitive := range []string{"total_cny", "context_window_tokens=128000", "max_tokens=8192", "provider still reconciling"} {
		if strings.Contains(rec.Body.String(), sensitive) {
			t.Fatalf("owner pending response leaked %s: %s", sensitive, rec.Body.String())
		}
	}
	if db.models[43].LastError != rawError {
		t.Fatalf("internal diagnostic changed: %q", db.models[43].LastError)
	}
}

func TestOwnerModelCatalogIncludesPerModelQuotaFromSingleRelayRequest(t *testing.T) {
	requestCount := 0
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requestCount++
		if r.URL.Path != "/internal/usage/users" || r.URL.Query().Get("search") != "7" {
			t.Fatalf("unexpected relay request: %s", r.URL.String())
		}
		// 模型选择器的额度刷新只要 limits：不该再触发逐用户用量/汇总的 logs.db 扫描。
		if got := r.URL.Query().Get("include_summary"); got != "0" {
			t.Fatalf("include_summary = %q, want 0", got)
		}
		if got := r.URL.Query().Get("include_usage"); got != "0" {
			t.Fatalf("include_usage = %q, want 0", got)
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"users": []map[string]interface{}{{
				"uid": 7, "configured": true,
				"limits": map[string]interface{}{
					"model_limits": []map[string]interface{}{
						{
							"provider": "openai", "model": "gpt-6.1-sol",
							"budget": map[string]interface{}{"max_limit": 100.0, "current_usage": 25.0},
						},
						{
							"provider": "anthropic", "model": "deepseek-flash",
							"budget": map[string]interface{}{"max_limit": 50.0, "current_usage": 45.0},
						},
					},
				},
			}},
		})
	}))
	defer relay.Close()

	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	handler := NewBotModelConfigHandler(db, db)
	handler.SetRelayUsageClient(&RelayAdminClient{baseURL: relay.URL, token: "test-token", client: relay.Client()})
	req := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43&include_usage=1", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	handler.HandleOwnerConfig(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if requestCount != 1 {
		t.Fatalf("relay request count=%d, want 1", requestCount)
	}
	if !strings.Contains(rec.Body.String(), `"model":"gpt-6.1-sol"`) || !strings.Contains(rec.Body.String(), `"remaining_percent":75`) {
		t.Fatalf("GPT-6.1 Sol quota missing from response: %s", rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"model":"deepseek-flash"`) || !strings.Contains(rec.Body.String(), `"status":"high"`) {
		t.Fatalf("DeepSeek quota missing from response: %s", rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"context_window_tokens":256000`) ||
		!strings.Contains(rec.Body.String(), `"context_window_tokens":1000000`) {
		t.Fatalf("model context windows missing from owner response: %s", rec.Body.String())
	}
	for _, sensitive := range []string{"max_tokens", "used_cny", "limit_cny", "remaining_cny"} {
		if strings.Contains(rec.Body.String(), sensitive) {
			t.Fatalf("owner response leaked %s: %s", sensitive, rec.Body.String())
		}
	}
}

func TestOwnerModelCatalogUsesOneSharedQuotaForGrayUID(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"users": []map[string]interface{}{{
				"uid": 38, "configured": true,
				"limits": map[string]interface{}{
					"monthly_budget": map[string]interface{}{"max_limit": 33600.0, "current_usage": 3360.0, "reset_duration": "1M"},
					"model_limits": []map[string]interface{}{
						{"model": "gpt-6.1-sol", "budget": map[string]interface{}{"max_limit": 31500.0, "current_usage": 12000.0}},
					},
				},
			}},
		})
	}))
	defer relay.Close()
	summary := &types.CommercialSummary{TotalCNY: 33600, TotalsByModel: map[string]float64{
		"MiniMax-M2.7": 1000, "MiniMax-M3": 500, "deepseek-flash": 100,
		"gpt-6.1-sol": 15750, "gpt-6-sol": 15750, "glm-5.3-flash": 500,
	}}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetRelayUsageClient(&RelayAdminClient{baseURL: relay.URL, token: "test", client: relay.Client()})
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{summary: summary}, false, map[int64]bool{38: true})

	catalog, quotaError := handler.catalogWithUsage(context.Background(), 38, true)

	if quotaError != "" {
		t.Fatalf("quota error=%q", quotaError)
	}
	if len(catalog) != 6 {
		t.Fatalf("catalog length=%d, want 6 granted models: %#v", len(catalog), catalog)
	}
	// The paid plan grants the GPT-6 family, so the picker has to offer it. An
	// entry missing from botModelCatalog is invisible no matter what the plan
	// sells, which is how a model can reach every buyer's quota while staying out
	// of their model list.
	granted := map[string]bool{}
	for _, item := range catalog {
		granted[item.ID] = true
	}
	for _, model := range []string{"gpt-6-sol", "gpt-6.1-sol"} {
		if !granted[model] {
			t.Fatalf("catalog is missing %s, which the plan grants: %#v", model, catalog)
		}
	}
	// The retired family is never offered, regardless of any historical ledger row.
	for _, item := range catalog {
		if isRetiredCatalogModel(item.ID) {
			t.Fatalf("retired %s must not be shown in the model catalog", item.ID)
		}
	}
	for _, item := range catalog {
		if item.ID == "gpt-5.6-luna" {
			t.Fatal("ungranted Luna must not be exposed in the model catalog")
		}
		if !item.Available || item.Quota == nil || item.Quota.Source != "relay_shared" || item.Quota.Percent != 10 || item.Quota.RemainingPercent != 90 {
			t.Fatalf("model %s did not receive the shared quota: %#v", item.ID, item.Quota)
		}
	}
}

// TestCatalogPoolCoversEveryGPTModelAnyPlanGrants pins the candidate pool
// against the GPT names the plans actually carry. The pool is not the sellable
// list: it must cover every name any plan grants, and the per-plan filter hides
// the rest. Drifting the other way is just as broken - dropping a name the
// internal all-models plan grants hides the model from those users while their
// quota for it keeps being billed.
func TestCatalogPoolCoversEveryGPTModelAnyPlanGrants(t *testing.T) {
	// catsco-pro / catsco-personal sell gpt-6-sol and gpt-6.1-sol; the retired
	// GPT-5.6 family is carried by no plan any more.
	planModels := []string{"gpt-6-sol", "gpt-6.1-sol"}
	offered := map[string]bool{}
	for _, item := range botModelCatalog {
		if strings.HasPrefix(item.ID, "gpt-") {
			offered[item.ID] = true
		}
	}
	for _, model := range planModels {
		if !offered[model] {
			t.Fatalf("a plan grants %s but the candidate pool does not carry it: %v", model, offered)
		}
	}
	// A retired family id is denied even when a historical ledger row still
	// carries it; the successor is granted normally through TotalsByModel.
	legacy := &types.CommercialSummary{TotalsByModel: map[string]float64{
		"gpt-5.6-terra": 1000, "gpt-6-sol": 1000, "gpt-6.1-sol": 1000,
	}}
	if !commercialQuotaModelAllowed(legacy, "gpt-6-sol") || !commercialQuotaModelAllowed(legacy, "gpt-6.1-sol") {
		t.Fatal("granted GPT-6 models must stay selectable")
	}
	for _, retired := range gpt56RetiredModelIDs {
		if commercialQuotaModelAllowed(legacy, retired) {
			t.Fatalf("retired %s must never be allowed, even with a historical ledger row", retired)
		}
	}
}

func TestOwnerModelCatalogOnlyReturnsModelsIncludedInFreePlan(t *testing.T) {
	summary := &types.CommercialSummary{TotalsByModel: map[string]float64{
		"MiniMax-M2.7":   1000,
		"MiniMax-M3":     500,
		"deepseek-flash": 100,
		"glm-5.3-flash":  100,
	}}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{summary: summary}, true, nil)

	catalog, quotaError := handler.catalogWithUsage(context.Background(), 7, false)
	if quotaError != "" {
		t.Fatalf("quota error=%q", quotaError)
	}
	want := []string{"minimax-m2.7", "minimax-m3", "deepseek-flash", "glm-5.3-flash"}
	if len(catalog) != len(want) {
		t.Fatalf("catalog=%#v, want %v", catalog, want)
	}
	for index, item := range catalog {
		if item.ID != want[index] || !item.Available || item.UnavailableReason != "" {
			t.Fatalf("catalog item %d=%#v, want available %s", index, item, want[index])
		}
	}
}

func TestOwnerModelCatalogAddsDeepSeekFlashForActiveSharedPlan(t *testing.T) {
	summary := &types.CommercialSummary{
		TotalCNY: 1700,
		TotalsByModel: map[string]float64{
			"MiniMax-M2.7":      1000,
			"MiniMax-M3":        500,
			"deepseek-v4-flash": 100,
			"glm-5.3-flash":     100,
		},
		Entitlements: []*types.CommercialEntitlement{{PlanSlug: "catsco-pro", State: "active"}},
	}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{summary: summary}, true, nil)

	catalog, quotaError := handler.catalogWithUsage(context.Background(), 7, false)
	if quotaError != "" {
		t.Fatalf("quota error=%q", quotaError)
	}
	seenFlash := false
	for _, item := range catalog {
		if item.ID == "deepseek-flash" {
			seenFlash = true
			if !item.Available {
				t.Fatalf("DeepSeek Flash was exposed as unavailable: %#v", item)
			}
		}
	}
	if !seenFlash {
		t.Fatalf("active shared plan did not expose DeepSeek Flash: %#v", catalog)
	}
}

func TestOwnerModelCatalogKeepsCurrentRevokedModelVisibleButDisabled(t *testing.T) {
	summary := &types.CommercialSummary{TotalsByModel: map[string]float64{
		"MiniMax-M2.7":      1000,
		"MiniMax-M3":        500,
		"deepseek-v4-flash": 100,
	}}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{summary: summary}, true, nil)

	catalog, quotaError := handler.catalogWithUsageForCurrent(
		context.Background(), 7, 0, false, "gpt-5.6-terra",
	)
	if quotaError != "" {
		t.Fatalf("quota error=%q", quotaError)
	}
	// The stored retired id resolves through the legacy alias, so the current
	// model stays visible as its successor and is marked revoked.
	for _, item := range catalog {
		if item.ID != "gpt-6.1-sol" {
			continue
		}
		if item.Available || !strings.Contains(item.UnavailableReason, "当前套餐已不包含") {
			t.Fatalf("revoked current model=%#v", item)
		}
		return
	}
	t.Fatal("current revoked model was hidden")
}

func TestOwnerCannotSelectModelOutsideCommercialPlan(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {RuntimeProtocol: botModelRuntimeProtocol},
		},
	}
	handler := NewBotModelConfigHandler(db, db)
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{summary: &types.CommercialSummary{
		TotalsByModel: map[string]float64{"MiniMax-M3": 500},
	}}, true, nil)
	req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"model_id":"gpt-5.6-terra","reasoning_effort":"medium"}`,
	))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleOwnerConfig(rec, req)

	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), `"code":"model_not_in_plan"`) {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if db.models[43].Revision != 0 {
		t.Fatalf("forbidden selection changed config: %#v", db.models[43])
	}
}

func TestOwnerModelSelectionFailsClosedWhenCommercialQuotaCannotLoad(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {RuntimeProtocol: botModelRuntimeProtocol},
		},
	}
	handler := NewBotModelConfigHandler(db, db)
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{err: errors.New("database unavailable")}, true, nil)
	req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(
		`{"model_id":"minimax-m3"}`,
	))
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()

	handler.HandleOwnerConfig(rec, req)

	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"code":"model_entitlement_unavailable"`) {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestOwnerModelCatalogKeepsLegacyQuotaDuringSharedMigration(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"users": []map[string]interface{}{{
				"uid": 38, "configured": true,
				"limits": map[string]interface{}{
					"model_limits": []map[string]interface{}{{
						"model": "MiniMax-M3", "budget": map[string]interface{}{"max_limit": 500.0, "current_usage": 50.0},
					}},
				},
			}},
		})
	}))
	defer relay.Close()
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetRelayUsageClient(&RelayAdminClient{baseURL: relay.URL, token: "test", client: relay.Client()})
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{summary: &types.CommercialSummary{TotalsByModel: map[string]float64{}}}, true, nil)

	catalog, quotaError := handler.catalogWithUsage(context.Background(), 38, true)

	if !strings.Contains(quotaError, "迁移中") {
		t.Fatalf("migration state was not explained: %q", quotaError)
	}
	for _, item := range catalog {
		if item.ID == "minimax-m3" {
			if item.Quota == nil || item.Quota.Source != "relay" || item.Quota.Percent != 10 {
				t.Fatalf("legacy quota disappeared: %#v", item.Quota)
			}
			return
		}
	}
	t.Fatal("MiniMax M3 catalog item was not found")
}

func TestCustomModelUpdateWithNewKeySucceedsWhenStoredCiphertextCannotDecrypt(t *testing.T) {
	enableBotModelEncryption(t)
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	handler := NewBotModelConfigHandler(db, db)
	stored := &types.BotModelConfig{CustomCiphertext: "not-a-valid-ciphertext"}

	prepared, ciphertext, err := handler.prepareCustomModelUpdate(43, &cloudCustomModelConfig{
		Protocol: "openai-responses",
		APIBase:  "https://models.example.com/v1",
		Model:    "private-model",
		APIKey:   "secret-new",
	}, stored)
	if err != nil {
		t.Fatalf("a fresh api key must not be blocked by an undecryptable stored ciphertext: %v", err)
	}
	if prepared.APIKey != "secret-new" {
		t.Fatalf("expected the fresh key, got %q", prepared.APIKey)
	}
	if prepared.ContextWindowTokens == 0 {
		t.Fatal("expected server-managed context window tokens to be set")
	}
	if ciphertext == "" {
		t.Fatal("expected a fresh ciphertext for the new configuration")
	}
	plaintext, err := handler.secretCodec.decrypt(43, ciphertext)
	if err != nil {
		t.Fatalf("fresh ciphertext must be decryptable: %v", err)
	}
	var decoded cloudCustomModelConfig
	if err := json.Unmarshal(plaintext, &decoded); err != nil {
		t.Fatal(err)
	}
	if decoded.APIKey != "secret-new" {
		t.Fatalf("decrypted key mismatch: %q", decoded.APIKey)
	}
}

// creditAwareQuotaStore 同时提供老套餐摘要和 credit 资格读取（生产里的 PostgreSQL
// 适配器两样都有）。只有这种存储才会让 bot 目录/保存权限改按 credit 资格判定。
type creditAwareQuotaStore struct {
	summary    *types.CommercialSummary
	summaryErr error
	enabled    bool
	tier       int
	allowance  int64
	eligErr    error
	calls      int
}

func (s *creditAwareQuotaStore) GetCommercialSummary(int64) (*types.CommercialSummary, error) {
	return s.summary, s.summaryErr
}

func (s *creditAwareQuotaStore) GetModelCreditEligibility(context.Context, int64) (bool, int, int64, error) {
	s.calls++
	if s.eligErr != nil {
		return false, 0, 0, s.eligErr
	}
	return s.enabled, s.tier, s.allowance, nil
}

// 新规则：只有付费余额、没有套餐的 credit 用户按 tier1 可消费，但机器能选的模型
// 必须和 GetModelCreditEligibility 一致 —— 只有已开通 credit 计费的模型，不能因为
// 老额度路径「没有 quota」就把整个目录放出去。
func TestOwnerModelCatalogRestrictsPaidOnlyCreditUserToCreditModels(t *testing.T) {
	quota := &creditAwareQuotaStore{
		// 没有老套餐额度：旧逻辑在商业额度灰度里正是这样把全部模型放开的。
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled:   true,
		tier:      store.ModelCreditTaskPlanTierMin,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetCommercialQuotaSource(quota, true, nil)

	catalog, quotaError := handler.catalogWithUsage(context.Background(), 7, false)
	if quotaError != "" {
		t.Fatalf("quota error=%q", quotaError)
	}
	if len(catalog) != 1 || catalog[0].ID != deepSeekPublicModelID || !catalog[0].Available {
		t.Fatalf("paid-only credit catalog=%#v, want only %s available", catalog, deepSeekPublicModelID)
	}
	if quota.calls == 0 {
		t.Fatal("catalog did not consult credit eligibility for a credit account")
	}
	for _, model := range []string{"gpt-6.1-sol", "minimax-m3", "minimax-m2.7", "glm-5.3-flash"} {
		if allowed, err := handler.catalogModelAllowed(context.Background(), 7, model); err != nil || allowed {
			t.Fatalf("model %s allowed=%v err=%v, want denied for a credit-only account", model, allowed, err)
		}
	}
	if allowed, err := handler.catalogModelAllowed(context.Background(), 7, deepSeekPublicModelID); err != nil || !allowed {
		t.Fatalf("credit-billed model allowed=%v err=%v, want allowed", allowed, err)
	}
}

// Valid legacy quota survives independent credit enrollment. Overlapping
// DeepSeek uses legacy quota, alongside models that have no credit price.
func TestOwnerModelCatalogMixedLegacyPriorityAndSharedUsage(t *testing.T) {
	relayCalls := 0
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		relayCalls++
		writeJSON(w, http.StatusOK, map[string]interface{}{"users": []map[string]interface{}{{
			"uid": 38, "configured": true, "limits": map[string]interface{}{
				"monthly_budget": map[string]interface{}{"max_limit": 500, "current_usage": 125},
			},
		}}})
	}))
	defer relay.Close()

	quota := &creditAwareQuotaStore{
		// This is a current trusted summary, not historical entitlement data.
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{"MiniMax-M3": 500}},
		enabled:   true,
		tier:      store.ModelCreditTaskPlanTierMin,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetRelayUsageClient(&RelayAdminClient{baseURL: relay.URL, token: "test", client: relay.Client()})
	handler.SetCommercialQuotaSource(quota, true, nil)

	catalog, quotaError := handler.catalogWithUsage(context.Background(), 38, true)
	if quotaError != "" {
		t.Fatalf("quota error=%q, want a credit account to report no quota error", quotaError)
	}
	if relayCalls != 1 {
		t.Fatalf("mixed catalog hit relay %d times, want 1", relayCalls)
	}
	if len(catalog) != 2 {
		t.Fatalf("mixed catalog=%#v, want MiniMax and DeepSeek", catalog)
	}
	for _, item := range catalog {
		if !item.Available || item.BillingMode != "legacy" || item.Quota == nil || item.Quota.RemainingPercent != 75 {
			t.Fatalf("mixed legacy entry=%#v", item)
		}
	}
	// 全局目录是其它入口（relay 公开目录、严格按老套餐的响应）的来源，不能被
	// 这次 credit 调用写脏。
	for _, item := range botModelCatalog {
		if item.BillingMode != "" {
			t.Fatalf("global catalog entry %s was polluted with billing_mode=%q", item.ID, item.BillingMode)
		}
	}
	for _, item := range relayPublicModelCatalog(false, false) {
		if item.BillingMode != "" {
			t.Fatalf("relay public catalog entry %s leaked billing_mode=%q", item.ID, item.BillingMode)
		}
	}
}

// JSON 契约：credit 身份的 owner 响应里条目带 billing_mode=credits，且没有任何
// 编造的 relay 额度字段（前端据此显示“使用账户点数”而不是“额度未配置”）。
func TestOwnerModelConfigJSONMarksCreditBillingModeAndOmitsQuota(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 38},
		models: map[int64]*types.BotModelConfig{},
	}
	quota := &creditAwareQuotaStore{
		enabled:   true,
		tier:      store.ModelCreditTaskPlanTierMin,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	handler := NewBotModelConfigHandler(db, db)
	handler.SetCommercialQuotaSource(quota, true, nil)

	req := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43&include_usage=1", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()
	handler.HandleOwnerConfig(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if !strings.Contains(body, `"billing_mode":"credits"`) {
		t.Fatalf("credit billing mode missing from owner JSON: %s", body)
	}
	for _, invented := range []string{`"quota":`, `"quota_error"`, `"remaining_percent"`, `"percent":`} {
		if strings.Contains(body, invented) {
			t.Fatalf("credit owner JSON invented quota data (%s): %s", invented, body)
		}
	}
}

// 隔离：legacy（无 credit 资格读取）的 owner 依旧按 relay 额度显示百分比，条目
// 不带 billing_mode —— 本次改动不能把老用户也标成点数账户。
func TestOwnerModelConfigJSONKeepsLegacyQuotaWithoutBillingMode(t *testing.T) {
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"users": []map[string]interface{}{{
				"uid": 7, "configured": true,
				"limits": map[string]interface{}{
					"model_limits": []map[string]interface{}{
						{
							"provider": "openai", "model": "gpt-6.1-sol",
							"budget": map[string]interface{}{"max_limit": 100.0, "current_usage": 25.0},
						},
					},
				},
			}},
		})
	}))
	defer relay.Close()

	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{},
	}
	handler := NewBotModelConfigHandler(db, db)
	handler.SetRelayUsageClient(&RelayAdminClient{baseURL: relay.URL, token: "test", client: relay.Client()})
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{
		summary: &types.CommercialSummary{TotalsByModel: map[string]float64{}},
	}, false, nil)

	req := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43&include_usage=1", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	handler.HandleOwnerConfig(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	if strings.Contains(body, "billing_mode") {
		t.Fatalf("legacy owner must not be marked as a credits account: %s", body)
	}
	if !strings.Contains(body, `"remaining_percent":75`) {
		t.Fatalf("legacy per-model percentage missing: %s", body)
	}
}

// An expired credit identity with no effective legacy quota cannot reopen the catalog.
func TestOwnerModelCatalogDeniesExpiredCreditUser(t *testing.T) {
	quota := &creditAwareQuotaStore{
		summary: &types.CommercialSummary{},
		enabled: true,
		tier:    store.ModelCreditTaskPlanTierNone,
	}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetCommercialQuotaSource(quota, true, nil)

	catalog, quotaError := handler.catalogWithUsageForCurrent(context.Background(), 7, 0, false, "minimax-m3")
	if quotaError == "" {
		t.Fatal("an expired credit account must explain why the catalog is empty")
	}
	if len(catalog) != 1 || catalog[0].ID != "minimax-m3" {
		t.Fatalf("expired credit catalog=%#v, want only the current model", catalog)
	}
	if catalog[0].Available || !strings.Contains(catalog[0].UnavailableReason, "没有可用的模型额度") {
		t.Fatalf("expired current model=%#v, want disabled with a reason", catalog[0])
	}
	if allowed, err := handler.catalogModelAllowed(context.Background(), 7, deepSeekPublicModelID); err != nil || allowed {
		t.Fatalf("expired account allowed=%v err=%v, want denied", allowed, err)
	}
}

// 保存路径同样按 credit 资格：高级模型 403，已开通 credit 计费的模型可以保存。
func TestOwnerModelSelectionRequiresCreditPermission(t *testing.T) {
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{43: {RuntimeProtocol: botModelRuntimeProtocol}},
	}
	quota := &creditAwareQuotaStore{
		enabled:   true,
		tier:      2,
		allowance: 12_000 * store.ModelCreditUnitsPerCredit,
	}
	handler := NewBotModelConfigHandler(db, db)
	handler.SetCommercialQuotaSource(quota, true, nil)
	patch := func(body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
		rec := httptest.NewRecorder()
		handler.HandleOwnerConfig(rec, req)
		return rec
	}

	if rec := patch(`{"model_id":"gpt-6.1-sol","reasoning_effort":"medium"}`); rec.Code != http.StatusForbidden ||
		!strings.Contains(rec.Body.String(), `"code":"model_not_in_plan"`) {
		t.Fatalf("advanced model status=%d body=%s", rec.Code, rec.Body.String())
	}
	if db.models[43].Revision != 0 {
		t.Fatalf("forbidden selection changed config: %#v", db.models[43])
	}
	if rec := patch(`{"model_id":"deepseek-flash","reasoning_effort":"high"}`); rec.Code != http.StatusOK {
		t.Fatalf("credit model status=%d body=%s", rec.Code, rec.Body.String())
	}
	if got := db.models[43]; got.ModelID != deepSeekPublicModelID || got.Revision != 1 {
		t.Fatalf("credit model save=%#v, want the credit-billed model saved once", got)
	}
}

// 资格读不出来就失败关闭：目录仅保留当前模型（禁用），保存直接拒绝，不猜范围。
func TestOwnerModelPermissionsFailClosedWhenCreditEligibilityUnavailable(t *testing.T) {
	quota := &creditAwareQuotaStore{eligErr: errors.New("database unavailable")}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetCommercialQuotaSource(quota, true, nil)

	catalog, quotaError := handler.catalogWithUsageForCurrent(context.Background(), 7, 0, false, deepSeekPublicModelID)
	if quotaError == "" {
		t.Fatal("a failed eligibility read must be reported, not answered as a full catalog")
	}
	if len(catalog) != 1 || catalog[0].Available || !strings.Contains(catalog[0].UnavailableReason, "无法确认") {
		t.Fatalf("catalog=%#v, want the current model disabled", catalog)
	}
	if allowed, err := handler.catalogModelAllowed(context.Background(), 7, deepSeekPublicModelID); err == nil || allowed {
		t.Fatalf("allowed=%v err=%v, want a hard error so the save fails closed", allowed, err)
	}
}

// 存储不支持 credit 资格读取（legacy 部署/老 store）时保持原有全目录行为。
func TestOwnerModelCatalogKeepsLegacyPathWithoutCreditIdentity(t *testing.T) {
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{
		summary: &types.CommercialSummary{TotalsByModel: map[string]float64{}},
	}, true, nil)

	catalog, quotaError := handler.catalogWithUsage(context.Background(), 7, false)
	if quotaError != "" {
		t.Fatalf("quota error=%q", quotaError)
	}
	want := relayPublicModelCatalog(false, false)
	if len(catalog) != len(want) {
		t.Fatalf("legacy catalog=%d entries, want the unrestricted pool %d", len(catalog), len(want))
	}
	for _, item := range catalog {
		if types.IsGPT62Sol(item.ID) {
			t.Fatal("unrestricted legacy catalog leaked GPT-6.2 Sol")
		}
	}
}

// credit 资格的模型范围按档位/余额判定，任何一环不可信都失败关闭。
func TestBotModelCreditPermissionModelAllowed(t *testing.T) {
	cases := []struct {
		name       string
		permission botModelCreditPermission
		model      string
		want       bool
	}{
		{"paid only tier1", botModelCreditPermission{known: true, enabled: true, tier: 1, allowance: 4_000}, deepSeekPublicModelID, true},
		{"gift only grants nothing", botModelCreditPermission{known: true, enabled: true, tier: 0, allowance: 0}, deepSeekPublicModelID, false},
		{"expired plan grants nothing", botModelCreditPermission{known: true, enabled: true, tier: 0, allowance: 0}, deepSeekPublicModelID, false},
		{"trusted tier still denies advanced models", botModelCreditPermission{known: true, enabled: true, tier: 3, allowance: 1}, "gpt-6.1-sol", false},
		{"gpt62 is credit priced for paid plans", botModelCreditPermission{known: true, enabled: true, tier: 1, allowance: 4_000}, types.GPT62Sol, true},
		{"gpt62 credit requires spendable allowance", botModelCreditPermission{known: true, enabled: true, tier: 1, allowance: 0}, types.GPT62Sol, false},
		{"untrusted tier fails closed", botModelCreditPermission{known: true, enabled: true, tier: 0, allowance: 1}, deepSeekPublicModelID, false},
		{"legacy credit alias resolves", botModelCreditPermission{known: true, enabled: true, tier: 1, allowance: 1}, "deepseek-v4-flash", true},
	}
	for _, testCase := range cases {
		if got := testCase.permission.modelAllowed(testCase.model); got != testCase.want {
			t.Fatalf("%s: modelAllowed(%s)=%v, want %v", testCase.name, testCase.model, got, testCase.want)
		}
	}
}

func TestOwnerModelCatalogKeepsEffectiveLegacyWithZeroCreditBalance(t *testing.T) {
	quota := &creditAwareQuotaStore{enabled: true, summary: &types.CommercialSummary{
		TotalsByModel: map[string]float64{"MiniMax-M3": 500},
	}}
	handler := NewBotModelConfigHandler(nil, nil)
	// Legacy grants remain valid even outside the shared-budget rollout.
	handler.SetCommercialQuotaSource(quota, false, nil)
	catalog, quotaError := handler.catalogWithUsage(context.Background(), 7, false)
	if quotaError != "" || len(catalog) != 2 {
		t.Fatalf("catalog=%#v error=%s", catalog, quotaError)
	}
	for _, item := range catalog {
		if !item.Available || item.BillingMode != "legacy" {
			t.Fatalf("legacy entry=%#v", item)
		}
		if allowed, err := handler.catalogModelAllowed(context.Background(), 7, item.ID); err != nil || !allowed {
			t.Fatalf("model=%s allowed=%v err=%v", item.ID, allowed, err)
		}
	}
	quota.summary = &types.CommercialSummary{}
	if allowed, err := handler.catalogModelAllowed(context.Background(), 7, "minimax-m3"); err != nil || allowed {
		t.Fatalf("removed legacy quota allowed=%v err=%v", allowed, err)
	}
}

func TestOwnerModelSelectionMixedLegacyAndCreditTransitions(t *testing.T) {
	db := &botModelConfigTestStore{owners: map[int64]int64{43: 7}, models: map[int64]*types.BotModelConfig{43: {RuntimeProtocol: botModelRuntimeProtocol}}}
	quota := &creditAwareQuotaStore{enabled: true, tier: 1, allowance: 100, summary: &types.CommercialSummary{TotalsByModel: map[string]float64{"MiniMax-M3": 500}}}
	handler := NewBotModelConfigHandler(db, db)
	handler.SetCommercialQuotaSource(quota, true, nil)
	patch := func(model string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(`{"model_id":"`+model+`"}`))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
		rec := httptest.NewRecorder()
		handler.HandleOwnerConfig(rec, req)
		return rec
	}
	if rec := patch("minimax-m3"); rec.Code != http.StatusOK {
		t.Fatalf("valid unpriced legacy model status=%d body=%s", rec.Code, rec.Body.String())
	}
	quota.allowance = 0
	if rec := patch("minimax-m3"); rec.Code != http.StatusOK {
		t.Fatalf("zero credit valid legacy status=%d body=%s", rec.Code, rec.Body.String())
	}
	quota.summary = &types.CommercialSummary{}
	if rec := patch("minimax-m3"); rec.Code != http.StatusForbidden {
		t.Fatalf("removed legacy status=%d body=%s", rec.Code, rec.Body.String())
	}
	quota.allowance = 100
	if rec := patch(deepSeekPublicModelID); rec.Code != http.StatusOK {
		t.Fatalf("credit model status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := patch("minimax-m3"); rec.Code != http.StatusForbidden {
		t.Fatalf("credit cannot resurrect unpriced model status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestOwnerMixedPermissionsFailClosedOnLegacySummaryFailure(t *testing.T) {
	quota := &creditAwareQuotaStore{enabled: true, tier: 1, allowance: 100, summaryErr: errors.New("legacy summary unavailable")}
	handler := NewBotModelConfigHandler(nil, nil)
	handler.SetCommercialQuotaSource(quota, true, nil)
	catalog, quotaError := handler.catalogWithUsageForCurrent(context.Background(), 7, 0, false, "minimax-m3")
	if quotaError == "" || len(catalog) != 1 || catalog[0].Available {
		t.Fatalf("catalog=%#v error=%s", catalog, quotaError)
	}
	if allowed, err := handler.catalogModelAllowed(context.Background(), 7, "minimax-m3"); err == nil || allowed {
		t.Fatalf("allowed=%v err=%v", allowed, err)
	}
}
