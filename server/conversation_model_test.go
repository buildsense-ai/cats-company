package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func catalogServerWithCreditModels(t *testing.T, models []string, creditModels *[]string) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != commercialModelCatalogPath {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		internalOnly := []string{}
		_ = json.NewEncoder(w).Encode(catalogPayload{
			Models:       models,
			Count:        len(models),
			InternalOnly: &internalOnly,
			CreditModels: creditModels,
			Source:       "adapter",
		})
	}))
	t.Cleanup(server.Close)
	return server
}

func TestCommercialModelCatalogCreditModelsLiveSnapshotAndLegacyFallback(t *testing.T) {
	credit := []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.3-dynamic"}
	live := catalogServerWithCreditModels(t, []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.3-dynamic"}, &credit)
	catalog := newTestCatalog(t, live)
	names, known, err := catalog.CreditModels(context.Background())
	if err != nil {
		t.Fatalf("CreditModels live failed: %v", err)
	}
	if !known || strings.Join(names, ",") != "deepseek-flash,gpt-6.2-sol,gpt-6.3-dynamic" {
		t.Fatalf("live credit models=%v known=%v", names, known)
	}

	// Snapshot fallback keeps the approved list when the relay is down.
	dead := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer dead.Close()
	restored := newTestCatalog(t, dead)
	restored.snapshotPath = catalog.snapshotPath
	names, known, err = restored.CreditModels(context.Background())
	if err != nil {
		t.Fatalf("CreditModels snapshot failed: %v", err)
	}
	if !known || strings.Join(names, ",") != "deepseek-flash,gpt-6.2-sol,gpt-6.3-dynamic" {
		t.Fatalf("snapshot credit models=%v known=%v", names, known)
	}

	// A relay predating credit_models answers known=false so cats falls back
	// to its legacy allowlist instead of treating the list as empty.
	legacy := catalogServerWithCreditModels(t, []string{"deepseek-flash"}, nil)
	legacyCatalog := newTestCatalog(t, legacy)
	names, known, err = legacyCatalog.CreditModels(context.Background())
	if err != nil {
		t.Fatalf("CreditModels legacy failed: %v", err)
	}
	if known || len(names) != 0 {
		t.Fatalf("legacy relay credit models=%v known=%v, want unknown/empty", names, known)
	}
}

func newCreditConversationHarness(t *testing.T, creditModels []string, quota *creditAwareQuotaStore) (*botModelConfigTestStore, *BotModelConfigHandler, *ConversationModelHandler) {
	t.Helper()
	models := append([]string{"deepseek-flash", "gpt-6.2-sol"}, creditModels...)
	relay := catalogServerWithCreditModels(t, models, &creditModels)
	catalog := newTestCatalog(t, relay)
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{
			43: {
				Kind:             botModelKindCatalog,
				ModelID:          deepSeekPublicModelID,
				ReasoningEffort:  "high",
				RuntimeProtocol:  botModelRuntimeProtocol,
				Revision:         1,
				AppliedRevision:  1,
				AppliedKind:      botModelKindCatalog,
				AppliedModelID:   deepSeekPublicModelID,
				AppliedReasoning: "high",
			},
		},
		bindings:              map[string]*types.ConversationModelBinding{},
		defaultRuntimeVersion: "1.8.5",
	}
	if quota == nil {
		quota = &creditAwareQuotaStore{
			summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{}},
			enabled:   true,
			tier:      store.ModelCreditTaskPlanTierMin,
			allowance: 4_000 * store.ModelCreditUnitsPerCredit,
		}
	}
	config := NewBotModelConfigHandler(db, db)
	config.SetCommercialQuotaSource(quota, true, nil)
	config.SetCommercialModelCatalog(catalog)
	conversation := NewConversationModelHandler(db, db, db, config)
	return db, config, conversation
}

func conversationOwnerRequest(method, topicID, body string, ownerUID int64) *http.Request {
	path := "/api/conversations/model?uid=43&topic_id=" + url.QueryEscape(topicID)
	var req *http.Request
	if body == "" {
		req = httptest.NewRequest(method, path, nil)
	} else {
		req = httptest.NewRequest(method, path, strings.NewReader(body))
	}
	return req.WithContext(context.WithValue(req.Context(), uidKey, ownerUID))
}

func conversationRuntimeRequest(topicID string, botUID int64) *http.Request {
	path := "/api/bot/conversation-model?topic_id=" + url.QueryEscape(topicID)
	req := httptest.NewRequest(http.MethodGet, path, nil)
	return req.WithContext(context.WithValue(req.Context(), uidKey, botUID))
}

func decodeConversationResponse(t *testing.T, rec *httptest.ResponseRecorder) map[string]interface{} {
	t.Helper()
	var body map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response failed: %v body=%s", err, rec.Body.String())
	}
	return body
}

func desiredMap(t *testing.T, body map[string]interface{}) map[string]interface{} {
	t.Helper()
	desired, ok := body["desired"].(map[string]interface{})
	if !ok {
		t.Fatalf("desired missing: %#v", body)
	}
	return desired
}

func runtimeMap(t *testing.T, desired map[string]interface{}) map[string]interface{} {
	t.Helper()
	runtime, ok := desired["runtime"].(map[string]interface{})
	if !ok {
		t.Fatalf("runtime descriptor missing: %#v", desired)
	}
	return runtime
}

func TestCreditCatalogUsesRelayApprovedResponsesModelsAndSyncsNewModel(t *testing.T) {
	quota := &creditAwareQuotaStore{
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled:   true,
		tier:      1,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	_, config, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.3-dynamic", "minimax-m3", "glm-5.3-flash"}, quota)
	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodGet, "p2p_7_43", "", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	models, _ := body["models"].([]interface{})
	ids := map[string]map[string]interface{}{}
	for _, raw := range models {
		item := raw.(map[string]interface{})
		id := item["id"].(string)
		ids[id] = item
	}
	for _, want := range []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.3-dynamic"} {
		item, ok := ids[want]
		if !ok {
			t.Fatalf("missing approved Responses model %s in %#v", want, ids)
		}
		if item["billing_mode"] != "credits" {
			t.Fatalf("model %s billing_mode=%v", want, item["billing_mode"])
		}
		runtime, _ := item["runtime"].(map[string]interface{})
		if runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" {
			t.Fatalf("model %s runtime=%#v", want, runtime)
		}
	}
	for _, reject := range []string{"minimax-m3", "glm-5.3-flash"} {
		if _, ok := ids[reject]; ok {
			t.Fatalf("non-Responses model %s leaked into credit catalog", reject)
		}
		if allowed, err := config.catalogModelAllowed(context.Background(), 7, reject); err != nil || allowed {
			t.Fatalf("non-Responses model %s allowed=%v err=%v", reject, allowed, err)
		}
	}
	if allowed, err := config.catalogModelAllowed(context.Background(), 7, "gpt-6.3-dynamic"); err != nil || !allowed {
		t.Fatalf("dynamic approved model allowed=%v err=%v", allowed, err)
	}
	if item := ids["gpt-6.3-dynamic"]; item["context_window_tokens"].(float64) != float64(dynamicResponsesContextWindowTokens) {
		t.Fatalf("dynamic context window=%v", item["context_window_tokens"])
	}

	// A model newly approved in relay-admin appears without a cats deploy.
	var mu sync.Mutex
	currentCredit := []string{"deepseek-flash", "gpt-6.2-sol"}
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		credit := append([]string(nil), currentCredit...)
		mu.Unlock()
		internal := []string{}
		_ = json.NewEncoder(w).Encode(catalogPayload{
			Models:       append([]string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.4-new"}, credit...),
			InternalOnly: &internal,
			CreditModels: &credit,
			Source:       "adapter",
		})
	}))
	defer relay.Close()
	updated := NewBotModelConfigHandler(nil, nil)
	updated.SetCommercialQuotaSource(quota, true, nil)
	updated.SetCommercialModelCatalog(newTestCatalog(t, relay))
	if items := updated.creditModelCatalogItems(context.Background()); len(items) != 2 {
		t.Fatalf("before relay approval items=%#v", items)
	}
	mu.Lock()
	currentCredit = []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.4-new"}
	mu.Unlock()
	// Use a fresh catalog instance as a new process would after the TTL.
	updated.SetCommercialModelCatalog(newTestCatalog(t, relay))
	items := updated.creditModelCatalogItems(context.Background())
	if len(items) != 3 || items[2].ID != "gpt-6.4-new" {
		t.Fatalf("new relay model did not appear automatically: %#v", items)
	}
}

func TestConversationModelSwitchIsPerTopicAndEpisodeBoundaryOnly(t *testing.T) {
	db, _, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.3-dynamic"}, nil)
	topicA := "p2p_7_43"
	topicB := "p2p_7_43#bot:session-2"

	// Before any override both sessions inherit the bot-level model.
	for _, topic := range []string{topicA, topicB} {
		rec := httptest.NewRecorder()
		conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodGet, topic, "", 7))
		if rec.Code != http.StatusOK {
			t.Fatalf("initial GET %s status=%d body=%s", topic, rec.Code, rec.Body.String())
		}
		body := decodeConversationResponse(t, rec)
		if body["source"] != conversationModelSourceBot || body["conversation_revision"].(float64) != 0 || body["session_model_switching_enabled"] != true {
			t.Fatalf("initial response %s: %#v", topic, body)
		}
		desired := desiredMap(t, body)
		if desired["model_id"] != deepSeekPublicModelID {
			t.Fatalf("initial model %s: desired=%#v", topic, desired)
		}
	}

	// Switching A does not touch B or the bot-level configuration.
	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topicA, `{"kind":"catalog","model_id":"gpt-6.2-sol","reasoning_effort":"medium"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH A status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceConversation || body["conversation_revision"].(float64) != 1 || body["conversation_override"] != true {
		t.Fatalf("PATCH A response=%#v", body)
	}
	desired := desiredMap(t, body)
	if desired["model_id"] != "gpt-6.2-sol" || desired["reasoning_effort"] != "medium" {
		t.Fatalf("PATCH A desired=%#v", desired)
	}
	runtime := runtimeMap(t, desired)
	if runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" || runtime["model"] != "gpt-6.2-sol" {
		t.Fatalf("PATCH A runtime=%#v", runtime)
	}
	if db.models[43].ModelID != deepSeekPublicModelID || db.models[43].Revision != 1 {
		t.Fatalf("bot-level config was changed by conversation switch: %#v", db.models[43])
	}

	// Runtime reads A and B independently; A's episode uses its own model.
	rec = httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest(topicA, 43))
	if rec.Code != http.StatusOK {
		t.Fatalf("runtime A status=%d body=%s", rec.Code, rec.Body.String())
	}
	body = decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceConversation || desiredMap(t, body)["model_id"] != "gpt-6.2-sol" {
		t.Fatalf("runtime A=%#v", body)
	}
	rec = httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest(topicB, 43))
	if rec.Code != http.StatusOK {
		t.Fatalf("runtime B status=%d body=%s", rec.Code, rec.Body.String())
	}
	body = decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceBot || desiredMap(t, body)["model_id"] != deepSeekPublicModelID {
		t.Fatalf("runtime B inherited A's switch: %#v", body)
	}

	// B switches to a dynamic relay model independently.
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topicB, `{"model_id":"gpt-6.3-dynamic","reasoning_effort":"high"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH B status=%d body=%s", rec.Code, rec.Body.String())
	}
	body = decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceConversation || body["conversation_revision"].(float64) != 1 {
		t.Fatalf("PATCH B response=%#v", body)
	}
	desired = desiredMap(t, body)
	if desired["model_id"] != "gpt-6.3-dynamic" || desired["context_window_tokens"].(float64) != float64(dynamicResponsesContextWindowTokens) {
		t.Fatalf("PATCH B desired=%#v", desired)
	}
	runtime = runtimeMap(t, desired)
	if runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" || runtime["model"] != "gpt-6.3-dynamic" {
		t.Fatalf("PATCH B runtime=%#v", runtime)
	}
	rec = httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest(topicA, 43))
	body = decodeConversationResponse(t, rec)
	if desiredMap(t, body)["model_id"] != "gpt-6.2-sol" {
		t.Fatalf("A changed after B switch: %#v", body)
	}

	// Reset A to inherit; B keeps its binding.
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topicA, `{"kind":"inherit"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("reset A status=%d body=%s", rec.Code, rec.Body.String())
	}
	body = decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceBot || body["conversation_revision"].(float64) != 0 || desiredMap(t, body)["model_id"] != deepSeekPublicModelID {
		t.Fatalf("reset A response=%#v", body)
	}
	rec = httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest(topicB, 43))
	body = decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceConversation || desiredMap(t, body)["model_id"] != "gpt-6.3-dynamic" {
		t.Fatalf("reset A changed B: %#v", body)
	}
}

func TestConversationModelRejectsInvalidSelectionAndTopic(t *testing.T) {
	_, _, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol"}, nil)
	cases := []struct {
		name     string
		topic    string
		ownerUID int64
		body     string
		status   int
		contains string
	}{
		{"other owner", "p2p_7_43", 8, `{"model_id":"gpt-6.2-sol"}`, http.StatusForbidden, "not your bot"},
		{"topic of another bot", "p2p_7_999", 7, `{"model_id":"gpt-6.2-sol"}`, http.StatusForbidden, "topic"},
		{"legacy minimax", "p2p_7_43", 7, `{"model_id":"minimax-m3"}`, http.StatusForbidden, "model_not_in_plan"},
		{"glm", "p2p_7_43", 7, `{"model_id":"glm-5.3-flash"}`, http.StatusForbidden, "model_not_in_plan"},
		{"unknown model", "p2p_7_43", 7, `{"model_id":"not-a-model"}`, http.StatusBadRequest, "unsupported"},
		{"missing topic", "", 7, `{"model_id":"gpt-6.2-sol"}`, http.StatusBadRequest, "topic_id"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, tc.topic, tc.body, tc.ownerUID))
			if rec.Code != tc.status || !strings.Contains(rec.Body.String(), tc.contains) {
				t.Fatalf("status=%d body=%s, want status=%d contains=%q", rec.Code, rec.Body.String(), tc.status, tc.contains)
			}
		})
	}
	// Runtime cannot read a topic that does not include this bot.
	rec := httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest("p2p_7_999", 43))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("runtime foreign topic status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestConversationModelLegacyPlanSupportsResponsesSwitches(t *testing.T) {
	quota := &creditAwareQuotaStore{
		summary: &types.CommercialSummary{TotalsByModel: map[string]float64{"*": 100}},
		enabled: false,
	}
	db, _, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol"}, quota)
	topic := "p2p_7_43"

	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodGet, topic, "", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("legacy GET status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceBot || body["session_model_switching_enabled"] != true {
		t.Fatalf("legacy GET=%#v", body)
	}
	models, _ := body["models"].([]interface{})
	ids := map[string]map[string]interface{}{}
	for _, raw := range models {
		item := raw.(map[string]interface{})
		ids[item["id"].(string)] = item
	}
	for _, want := range []string{"deepseek-flash", "gpt-6-sol", "gpt-6.1-sol"} {
		item, ok := ids[want]
		if !ok {
			t.Fatalf("legacy conversation models missing %s: %#v", want, ids)
		}
		runtime, _ := item["runtime"].(map[string]interface{})
		if runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" {
			t.Fatalf("legacy conversation model %s runtime=%#v", want, runtime)
		}
	}
	for _, reject := range []string{"minimax-m2.7", "minimax-m3", "glm-5.3-flash"} {
		if _, ok := ids[reject]; ok {
			t.Fatalf("legacy non-Responses model %s leaked into conversation models", reject)
		}
	}
	botModels, _ := body["bot_models"].([]interface{})
	botIDs := map[string]bool{}
	for _, raw := range botModels {
		botIDs[raw.(map[string]interface{})["id"].(string)] = true
	}
	for _, want := range []string{"minimax-m3", "glm-5.3-flash", "deepseek-flash"} {
		if !botIDs[want] {
			t.Fatalf("legacy bot_models missing %s: %#v", want, botIDs)
		}
	}

	// Non-Responses legacy models stay available as bot defaults but are not
	// silently accepted as conversation overrides.
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topic, `{"model_id":"minimax-m3"}`, 7))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "conversation_model_unsupported") {
		t.Fatalf("legacy minimax PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}
	if len(db.bindings) != 0 {
		t.Fatalf("legacy non-Responses model wrote a conversation binding: %#v", db.bindings)
	}

	// A valid legacy Responses model only writes the conversation override.
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topic, `{"kind":"catalog","model_id":"gpt-6.1-sol","reasoning_effort":"high"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("legacy PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}
	body = decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceConversation || body["conversation_override"] != true {
		t.Fatalf("legacy PATCH response=%#v", body)
	}
	desired := desiredMap(t, body)
	if desired["model_id"] != "gpt-6.1-sol" || desired["reasoning_effort"] != "high" {
		t.Fatalf("legacy PATCH desired=%#v", desired)
	}
	if runtime := runtimeMap(t, desired); runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" {
		t.Fatalf("legacy PATCH runtime=%#v", runtime)
	}
	if db.models[43].ModelID != deepSeekPublicModelID || db.models[43].Revision != 1 {
		t.Fatalf("legacy conversation switch changed bot default: %#v", db.models[43])
	}

	rec = httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest(topic, 43))
	if rec.Code != http.StatusOK {
		t.Fatalf("legacy runtime status=%d body=%s", rec.Code, rec.Body.String())
	}
	body = decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceConversation || desiredMap(t, body)["model_id"] != "gpt-6.1-sol" {
		t.Fatalf("legacy runtime=%#v", body)
	}

	// A restricted legacy model without an active legacy entitlement is denied.
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topic, `{"model_id":"gpt-6.2-sol"}`, 7))
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "model_not_in_plan") {
		t.Fatalf("legacy gpt-6.2 without entitlement status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestConversationModelOldRelayFallsBackToDeepSeekAllowlist(t *testing.T) {
	// Old relay answers models but has no credit_models field.
	oldRelay := catalogServerWithCreditModels(t, []string{"deepseek-flash", "gpt-6.2-sol"}, nil)
	quota := &creditAwareQuotaStore{
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled:   true,
		tier:      1,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	db := &botModelConfigTestStore{
		owners: map[int64]int64{43: 7},
		models: map[int64]*types.BotModelConfig{43: {
			Kind: botModelKindCatalog, ModelID: deepSeekPublicModelID, ReasoningEffort: "high",
			RuntimeProtocol: botModelRuntimeProtocol, Revision: 1,
			AppliedRevision: 1, AppliedKind: botModelKindCatalog, AppliedModelID: deepSeekPublicModelID, AppliedReasoning: "high",
		}},
		bindings:              map[string]*types.ConversationModelBinding{},
		defaultRuntimeVersion: "1.8.5",
	}
	config := NewBotModelConfigHandler(db, db)
	config.SetCommercialQuotaSource(quota, true, nil)
	config.SetCommercialModelCatalog(newTestCatalog(t, oldRelay))
	conversation := NewConversationModelHandler(db, db, db, config)

	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodGet, "p2p_7_43", "", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("old relay GET status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	models, _ := body["models"].([]interface{})
	if len(models) != 1 || models[0].(map[string]interface{})["id"] != deepSeekPublicModelID {
		t.Fatalf("old relay models=%#v, want deepseek fallback only", models)
	}
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, "p2p_7_43", `{"model_id":"gpt-6.2-sol"}`, 7))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("old relay unapproved gpt status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, "p2p_7_43", `{"model_id":"deepseek-flash","reasoning_effort":"high"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("old relay deepseek PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestConversationModelRevokedBindingFallsBackToBot(t *testing.T) {
	db, config, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol"}, nil)
	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, "p2p_7_43", `{"model_id":"gpt-6.2-sol"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}

	// Relay revokes gpt-6.2-sol credit approval; a fresh catalog instance sees it.
	relay := catalogServerWithCreditModels(t, []string{"deepseek-flash"}, func() *[]string {
		values := []string{"deepseek-flash"}
		return &values
	}())
	config.SetCommercialModelCatalog(newTestCatalog(t, relay))
	rec = httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest("p2p_7_43", 43))
	if rec.Code != http.StatusOK {
		t.Fatalf("revoked runtime status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	if body["source"] != conversationModelSourceBot || body["conversation_binding_unavailable"] != true || desiredMap(t, body)["model_id"] != deepSeekPublicModelID {
		t.Fatalf("revoked binding response=%#v", body)
	}
	_ = db
}

func TestConversationModelExpiredCreditCannotSwitch(t *testing.T) {
	quota := &creditAwareQuotaStore{
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled:   true,
		tier:      1,
		allowance: 0,
	}
	_, _, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol"}, quota)
	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodGet, "p2p_7_43", "", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	models, _ := body["models"].([]interface{})
	if len(models) == 0 || models[0].(map[string]interface{})["available"] != false {
		t.Fatalf("expired catalog models=%#v", models)
	}
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, "p2p_7_43", `{"model_id":"deepseek-flash"}`, 7))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expired PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestConversationModelGroupTopicRequiresMembership(t *testing.T) {
	db, _, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol"}, nil)
	db.groups = map[int64][]*types.GroupMember{
		88: {{GroupID: 88, UserID: 7}, {GroupID: 88, UserID: 43}},
		99: {{GroupID: 99, UserID: 8}, {GroupID: 99, UserID: 43}},
	}
	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, "grp_88#bot:group-session", `{"model_id":"gpt-6.2-sol"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("member group PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, "grp_99", `{"model_id":"gpt-6.2-sol"}`, 7))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("foreign group PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest("grp_88#bot:group-session", 43))
	if rec.Code != http.StatusOK {
		t.Fatalf("member group runtime status=%d body=%s", rec.Code, rec.Body.String())
	}
	if body := decodeConversationResponse(t, rec); body["source"] != conversationModelSourceConversation {
		t.Fatalf("group binding not read: %#v", body)
	}
}

func TestOwnerBotCatalogUsesRelayApprovedCreditResponsesModels(t *testing.T) {
	quota := &creditAwareQuotaStore{
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled:   true,
		tier:      1,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	db, config, _ := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.3-dynamic", "minimax-m3", "glm-5.3-flash"}, quota)
	req := httptest.NewRequest(http.MethodGet, "/api/bots/model-config?uid=43", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
	rec := httptest.NewRecorder()
	config.HandleOwnerConfig(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner config status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	models, _ := body["models"].([]interface{})
	ids := map[string]map[string]interface{}{}
	for _, raw := range models {
		item := raw.(map[string]interface{})
		ids[item["id"].(string)] = item
	}
	for _, want := range []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.3-dynamic"} {
		item, ok := ids[want]
		if !ok {
			t.Fatalf("owner bot catalog missing dynamic Responses model %s: %#v", want, ids)
		}
		if item["billing_mode"] != "credits" {
			t.Fatalf("model %s billing_mode=%v", want, item["billing_mode"])
		}
		runtime, _ := item["runtime"].(map[string]interface{})
		if runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" {
			t.Fatalf("model %s runtime=%#v", want, runtime)
		}
	}
	for _, reject := range []string{"minimax-m3", "glm-5.3-flash"} {
		if _, ok := ids[reject]; ok {
			t.Fatalf("non-Responses model %s leaked into owner credit catalog", reject)
		}
	}

	// Selecting and acknowledging a dynamic catalog model keeps the legacy
	// bot-level contract usable while XiaoBa is still on the old endpoint.
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(`{"model_id":"gpt-6.3-dynamic","reasoning_effort":"high"}`))
	patchReq = patchReq.WithContext(context.WithValue(patchReq.Context(), uidKey, int64(7)))
	patchRec := httptest.NewRecorder()
	config.HandleOwnerConfig(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("dynamic PATCH status=%d body=%s", patchRec.Code, patchRec.Body.String())
	}
	if got := db.models[43]; got.ModelID != "gpt-6.3-dynamic" || got.ReasoningEffort != "high" || got.Revision != 2 {
		t.Fatalf("dynamic selection save=%#v", got)
	}
	runtimeReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
	runtimeReq = runtimeReq.WithContext(context.WithValue(runtimeReq.Context(), uidKey, int64(43)))
	runtimeRec := httptest.NewRecorder()
	config.HandleRuntimeConfig(runtimeRec, runtimeReq)
	if runtimeRec.Code != http.StatusOK {
		t.Fatalf("runtime config status=%d body=%s", runtimeRec.Code, runtimeRec.Body.String())
	}
	runtimeBody := decodeConversationResponse(t, runtimeRec)
	desired := desiredMap(t, runtimeBody)
	if desired["model_id"] != "gpt-6.3-dynamic" || desired["context_window_tokens"].(float64) != float64(dynamicResponsesContextWindowTokens) {
		t.Fatalf("runtime desired=%#v", desired)
	}
	runtime := runtimeMap(t, desired)
	if runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" || runtime["model"] != "gpt-6.3-dynamic" {
		t.Fatalf("runtime descriptor=%#v", runtime)
	}
	ackReq := httptest.NewRequest(http.MethodPost, "/api/bot/model-config/ack", strings.NewReader(`{"revision":2,"model_id":"gpt-6.3-dynamic","reasoning_effort":"high"}`))
	ackReq = ackReq.WithContext(context.WithValue(ackReq.Context(), uidKey, int64(43)))
	ackRec := httptest.NewRecorder()
	config.HandleRuntimeAck(ackRec, ackReq)
	if ackRec.Code != http.StatusOK {
		t.Fatalf("dynamic ack status=%d body=%s", ackRec.Code, ackRec.Body.String())
	}
}

func TestConversationModelRuntimeVersionCapability(t *testing.T) {
	cases := []struct {
		version string
		want    bool
	}{
		{"", false},
		{"1.8.4", false},
		{"1.8", false},
		{"1.8.5-beta.1", false},
		{"v1.8.5", true},
		{"1.8.5", true},
		{"1.9.0", true},
		{"1.10.0", true},
		{"2.0.0", true},
		{"garbage", false},
	}
	for _, tc := range cases {
		if got := conversationModelRuntimeSupported(tc.version); got != tc.want {
			t.Fatalf("conversationModelRuntimeSupported(%q)=%v, want %v", tc.version, got, tc.want)
		}
	}
}

func TestConversationModelOldRuntimeFallsBackToBotAndRejectsSwitch(t *testing.T) {
	db, _, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol"}, nil)
	topic := "p2p_7_43"
	db.defaultRuntimeVersion = "1.8.4"

	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodGet, topic, "", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("old runtime GET status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	if body["runtime_version"] != "1.8.4" ||
		body["runtime_conversation_model_supported"] != false ||
		body["runtime_conversation_model_min_version"] != "1.8.5" ||
		body["session_model_switching_enabled"] != true ||
		body["source"] != conversationModelSourceBot ||
		desiredMap(t, body)["model_id"] != deepSeekPublicModelID {
		t.Fatalf("old runtime GET body=%#v", body)
	}

	// An old runtime only reads the bot-level selection, so do not write a
	// conversation override it would silently ignore.
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topic, `{"kind":"catalog","model_id":"gpt-6.2-sol","reasoning_effort":"medium"}`, 7))
	if rec.Code != http.StatusConflict || !strings.Contains(rec.Body.String(), "conversation_model_runtime_unsupported") {
		t.Fatalf("old runtime PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}
	if len(db.bindings) != 0 {
		t.Fatalf("old runtime wrote a binding: %#v", db.bindings)
	}

	// Upgrading to XiaoBa 1.8.5 enables per-conversation binding.
	db.defaultRuntimeVersion = "1.8.5"
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topic, `{"kind":"catalog","model_id":"gpt-6.2-sol","reasoning_effort":"medium"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("upgraded PATCH status=%d body=%s", rec.Code, rec.Body.String())
	}
	body = decodeConversationResponse(t, rec)
	if body["runtime_conversation_model_supported"] != true ||
		body["source"] != conversationModelSourceConversation ||
		desiredMap(t, body)["model_id"] != "gpt-6.2-sol" {
		t.Fatalf("upgraded PATCH body=%#v", body)
	}

	// Downgrading keeps the stored binding but reports the bot-level model as
	// effective until the runtime is upgraded again.
	db.defaultRuntimeVersion = "1.8.4"
	rec = httptest.NewRecorder()
	conversation.HandleRuntime(rec, conversationRuntimeRequest(topic, 43))
	body = decodeConversationResponse(t, rec)
	if body["runtime_conversation_model_supported"] != false ||
		body["conversation_binding_runtime_pending"] != true ||
		body["conversation_override"] != false ||
		body["source"] != conversationModelSourceBot ||
		desiredMap(t, body)["model_id"] != deepSeekPublicModelID {
		t.Fatalf("downgraded runtime GET body=%#v", body)
	}

	// Reset-to-inherit remains available even on an old runtime.
	rec = httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, topic, `{"kind":"inherit"}`, 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("old runtime inherit status=%d body=%s", rec.Code, rec.Body.String())
	}
	if len(db.bindings) != 0 {
		t.Fatalf("inherit did not clear binding: %#v", db.bindings)
	}
}

func TestConversationModelResponseKeepsBotCatalogForMixedPlans(t *testing.T) {
	quota := &creditAwareQuotaStore{
		summary: &types.CommercialSummary{TotalsByModel: map[string]float64{
			"MiniMax-M3":  500,
			"gpt-6.1-sol": 1000,
		}},
		enabled:   true,
		tier:      store.ModelCreditTaskPlanTierMin,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	db, _, conversation := newCreditConversationHarness(t, []string{"deepseek-flash", "gpt-6.2-sol"}, quota)
	rec := httptest.NewRecorder()
	conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodGet, "p2p_7_43", "", 7))
	if rec.Code != http.StatusOK {
		t.Fatalf("mixed GET status=%d body=%s", rec.Code, rec.Body.String())
	}
	body := decodeConversationResponse(t, rec)
	botModelsRaw, ok := body["bot_models"].([]interface{})
	if !ok || len(botModelsRaw) == 0 {
		t.Fatalf("bot_models missing: %#v", body)
	}
	byID := map[string]map[string]interface{}{}
	for _, raw := range botModelsRaw {
		item, ok := raw.(map[string]interface{})
		if !ok {
			t.Fatalf("invalid bot_models item: %#v", raw)
		}
		byID[item["id"].(string)] = item
	}
	for _, legacyID := range []string{"minimax-m3", "gpt-6.1-sol", "deepseek-flash"} {
		item, ok := byID[legacyID]
		if !ok {
			t.Fatalf("legacy model %s missing from bot_models: %#v", legacyID, byID)
		}
		if item["billing_mode"] != "legacy" || item["available"] != true {
			t.Fatalf("legacy model %s item=%#v", legacyID, item)
		}
	}
	conversationModels, ok := body["models"].([]interface{})
	if !ok || len(conversationModels) != 3 {
		t.Fatalf("conversation models=%#v", body["models"])
	}
	conversationIDs := map[string]map[string]interface{}{}
	for _, raw := range conversationModels {
		item := raw.(map[string]interface{})
		conversationIDs[item["id"].(string)] = item
	}
	if _, ok := conversationIDs["minimax-m3"]; ok {
		t.Fatalf("non-Responses model minimax-m3 leaked into conversation models: %#v", conversationIDs)
	}
	for _, legacyID := range []string{"deepseek-flash", "gpt-6.1-sol"} {
		item, ok := conversationIDs[legacyID]
		if !ok {
			t.Fatalf("legacy Responses model %s missing from conversation models: %#v", legacyID, conversationIDs)
		}
		if item["billing_mode"] != "legacy" {
			t.Fatalf("legacy conversation model %s billing_mode=%v", legacyID, item["billing_mode"])
		}
		runtime, _ := item["runtime"].(map[string]interface{})
		if runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" {
			t.Fatalf("legacy conversation model %s runtime=%#v", legacyID, runtime)
		}
	}
	creditOnly, ok := conversationIDs["gpt-6.2-sol"]
	if !ok || creditOnly["billing_mode"] != "credits" {
		t.Fatalf("credit conversation model gpt-6.2-sol=%#v", creditOnly)
	}
	if runtime, _ := creditOnly["runtime"].(map[string]interface{}); runtime["provider"] != "openai" || runtime["openaiApiMode"] != "responses" {
		t.Fatalf("credit conversation model runtime=%#v", runtime)
	}
	botDesired, ok := body["bot_desired"].(map[string]interface{})
	if !ok || botDesired["model_id"] != deepSeekPublicModelID {
		t.Fatalf("bot_desired=%#v", body["bot_desired"])
	}

	// Mixed accounts can switch both legacy-quota Responses models and
	// credit-only models per conversation without touching the bot default.
	for _, modelID := range []string{"gpt-6.1-sol", "gpt-6.2-sol"} {
		rec = httptest.NewRecorder()
		conversation.HandleOwner(rec, conversationOwnerRequest(http.MethodPatch, "p2p_7_43", `{"model_id":"`+modelID+`","reasoning_effort":"high"}`, 7))
		if rec.Code != http.StatusOK {
			t.Fatalf("mixed PATCH %s status=%d body=%s", modelID, rec.Code, rec.Body.String())
		}
		body = decodeConversationResponse(t, rec)
		if body["source"] != conversationModelSourceConversation || desiredMap(t, body)["model_id"] != modelID {
			t.Fatalf("mixed PATCH %s response=%#v", modelID, body)
		}
		if db.models[43].ModelID != deepSeekPublicModelID || db.models[43].Revision != 1 {
			t.Fatalf("mixed conversation switch changed bot default: %#v", db.models[43])
		}
	}
}
