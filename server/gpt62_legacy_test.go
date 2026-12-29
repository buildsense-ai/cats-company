package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store"
	"github.com/openchat/openchat/server/store/types"
)

func gpt62TestSummary(slug string, now time.Time) *types.CommercialSummary {
	start, end := now.Add(-time.Hour), now.Add(time.Hour)
	return &types.CommercialSummary{
		TotalCNY: 11000, TotalsByModel: map[string]float64{types.GPT62Sol: 5500, "gpt-6.1-sol": 5500},
		Plans:        []*types.CommercialPlan{{ID: 2, Slug: slug, ModelBudgets: map[string]float64{types.GPT62Sol: 5500}}},
		Entitlements: []*types.CommercialEntitlement{{PlanID: 2, PlanSlug: slug, Source: "operator", SourceRef: "package", State: "active", StartsAt: start, ExpiresAt: &end}},
		Grants:       []*types.CommercialQuotaGrant{{PlanID: 2, Model: types.GPT62Sol, GrantType: "operator_plan", SourceRef: "package", AmountCNY: 5500, EffectiveAt: start, ExpiresAt: &end}},
	}
}

func TestGPT62LegacyQuotaRequiresOwnActivePackage(t *testing.T) {
	now := time.Now()
	for _, slug := range []string{"catsco-personal", "catsco-pro", "catsco-internal-all-models-50k", "catsco-free", "catsco-trial-custom", "catsco-pro-v2", "CATSCO-PRO"} {
		t.Run(slug, func(t *testing.T) {
			want := slug == "catsco-personal" || slug == "catsco-pro" || slug == "catsco-internal-all-models-50k"
			if got := restrictedLegacyQuota(gpt62TestSummary(slug, now), types.GPT62Sol, now) > 0; got != want {
				t.Fatalf("allowed=%v want=%v", got, want)
			}
		})
	}
	for name, change := range map[string]func(*types.CommercialSummary){
		"wildcard":            func(s *types.CommercialSummary) { s.Grants[0].Model = "*" },
		"manual":              func(s *types.CommercialSummary) { s.Grants[0].GrantType = "manual" },
		"trial":               func(s *types.CommercialSummary) { s.Grants[0].GrantType = "trial"; s.Entitlements[0].Source = "trial" },
		"credit-only":         func(s *types.CommercialSummary) { s.Grants = nil },
		"unrelated source":    func(s *types.CommercialSummary) { s.Grants[0].SourceRef = "old-package" },
		"expired entitlement": func(s *types.CommercialSummary) { s.Entitlements[0].ExpiresAt = &now },
		"expired grant":       func(s *types.CommercialSummary) { s.Grants[0].ExpiresAt = &now },
		"revoked grant":       func(s *types.CommercialSummary) { s.Grants[0].RevokedAt = &now },
		"inactive plan":       func(s *types.CommercialSummary) { s.Plans[0].State = 1 },
		"removed from plan":   func(s *types.CommercialSummary) { s.Plans[0].ModelBudgets = nil },
	} {
		t.Run(name, func(t *testing.T) {
			summary := gpt62TestSummary("catsco-pro", now)
			change(summary)
			if amount := restrictedLegacyQuota(summary, types.GPT62Sol, now); amount != 0 {
				t.Fatalf("unexpected quota %v", amount)
			}
		})
	}
}

func TestGPT62CreditBillingDisplayAndLegacyPrecedence(t *testing.T) {
	now := time.Now()
	quota := &creditAwareQuotaStore{
		enabled:   true,
		tier:      1,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{}},
	}
	if got := relayBillingModeFor(context.Background(), quota, 7, types.GPT62Sol); got != relayBillingCredits {
		t.Fatalf("credit-only GPT-6.2 billing mode=%v, want credits", got)
	}
	// Zero allowance still displays credits: the plan scope owns the lane and
	// the credit panel shows insufficient balance rather than legacy quota.
	quota.allowance = 0
	if got := relayBillingModeFor(context.Background(), quota, 7, types.GPT62Sol); got != relayBillingCredits {
		t.Fatalf("zero-balance credit GPT-6.2 billing mode=%v, want credits", got)
	}
	// An active legacy GPT-6.2 package keeps its legacy quota lane even when
	// credit is also enabled.
	quota.summary = gpt62TestSummary("catsco-pro", now)
	if got := relayBillingModeFor(context.Background(), quota, 7, types.GPT62Sol); got != relayBillingLegacy {
		t.Fatalf("legacy GPT-6.2 billing mode=%v, want legacy", got)
	}
	// A plain advanced GPT model outside the approved credit catalog stays legacy.
	quota.summary = &types.CommercialSummary{TotalsByModel: map[string]float64{}}
	if got := relayBillingModeFor(context.Background(), quota, 7, "gpt-6.1-sol"); got != relayBillingLegacy {
		t.Fatalf("gpt-6.1 billing mode=%v, want legacy", got)
	}
}

func TestGPT62SelectorRuntimeAndRelayPeerFailClosed(t *testing.T) {
	const secret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	t.Setenv("CATSCO_RELAY_CREDIT_PEER_SECRET", secret)
	own := map[int64]int64{43: 7}
	models := &botModelConfigTestStore{owners: own, models: map[int64]*types.BotModelConfig{
		43: {Kind: botModelKindCatalog, ModelID: types.GPT62Sol, Revision: 3, RuntimeProtocol: botModelRuntimeProtocol},
	}}
	defs := &botDefinitionTestStore{owners: own, records: map[int64]*types.BotDefinitionRecord{
		43: {Definition: types.BotDefinition{Schema: types.BotDefinitionSchema, BotID: "43", Model: types.BotDefinitionModel{Kind: "catalog", ModelID: types.GPT62Sol}}, Runtime: types.BotDefinitionRuntime{DesiredRevision: 3}, Exists: true},
	}}
	quota := &creditAwareQuotaStore{enabled: true, summary: gpt62TestSummary("catsco-pro", time.Now())}
	bot := NewBotModelConfigHandler(models, models)
	bot.SetCommercialQuotaSource(quota, false, nil)
	def := NewBotDefinitionHandler(defs, defs, models, bot)
	desktop := NewRelayConfigHandler()
	desktop.SetBotModelConfig(bot)
	peer := NewModelCreditEligibilityHandler(quota)
	send := func(method, path, body string, uid int64, handler http.HandlerFunc) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req = req.WithContext(context.WithValue(req.Context(), uidKey, uid))
		rec := httptest.NewRecorder()
		handler(rec, req)
		return rec
	}
	check := func(t *testing.T, catalog *CommercialModelCatalog, allowed bool) {
		t.Helper()
		bot.SetCommercialModelCatalog(catalog)
		peer.SetCommercialModelCatalog(catalog)
		available := func(models []botModelCatalogItem) bool {
			for _, item := range models {
				if types.IsGPT62Sol(item.ID) {
					if !item.Available || item.Runtime == nil || item.Runtime.OpenAIAPIMode != "responses" {
						t.Fatalf("bad runtime descriptor: %+v", item)
					}
					return true
				}
			}
			return false
		}
		items, _ := bot.catalogWithUsageForCurrent(context.Background(), 7, 43, false, types.GPT62Sol)
		if available(items) != allowed {
			t.Fatalf("selector denied/allowed incorrectly: %+v", items)
		}
		rec := send(http.MethodGet, "/api/relay/config", "", 7, desktop.HandleConfig)
		var conf relayConfigResponse
		if err := json.Unmarshal(rec.Body.Bytes(), &conf); err != nil || available(conf.Models) != allowed {
			t.Fatalf("desktop catalog: %s (%v)", rec.Body, err)
		}
		rec = httptest.NewRecorder()
		peer.ServeHTTP(rec, eligibilityRequest(http.MethodPost, `{"uid":7}`, "Bearer "+secret))
		if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"gpt-6.2-sol"`) != allowed || !strings.Contains(rec.Body.String(), `"allowed":false`) {
			t.Fatalf("peer response: %d %s", rec.Code, rec.Body)
		}
		for path, handler := range map[string]http.HandlerFunc{"/api/bot/model-config": bot.HandleRuntimeConfig, "/api/bot/definition": def.HandleRuntimeDefinition} {
			rec := send(http.MethodGet, path, "", 43, handler)
			want := http.StatusForbidden
			if allowed {
				want = http.StatusOK
			}
			if rec.Code != want {
				t.Fatalf("%s: status=%d want=%d body=%s", path, rec.Code, want, rec.Body)
			}
		}
		save := send(http.MethodPatch, "/api/bots/model-config?uid=43", `{"kind":"catalog","model_id":"gpt-6.2-sol","reasoning_effort":"high"}`, 7, bot.HandleOwnerConfig)
		want := http.StatusForbidden
		if allowed {
			want = http.StatusOK
		}
		if save.Code != want {
			t.Fatalf("save status=%d want=%d body=%s", save.Code, want, save.Body)
		}
		if models.models[43].ModelID != types.GPT62Sol || defs.records[43].Definition.Model.ModelID != types.GPT62Sol {
			t.Fatal("saved selection was changed")
		}
		syncSummary := commercialRelaySummaryWithRestrictedModels(context.Background(), catalog, quota.summary)
		if (syncSummary.TotalsByModel[types.GPT62Sol] > 0) != allowed || commercialRelaySharedLimit(syncSummary) != 11000 {
			t.Fatalf("sync input mismatch: %+v", syncSummary)
		}
	}
	sellable := []string{"gpt-6.1-sol"}
	private := []string{types.GPT62Sol}
	live, _ := catalogTestServerWithInternal(t, sellable, private, http.StatusOK)
	liveCatalog := newTestCatalog(t, live)
	t.Run("private", func(t *testing.T) { check(t, liveCatalog, true) })
	t.Run("absent", func(t *testing.T) {
		missing, _ := catalogTestServerWithInternal(t, sellable, nil, http.StatusOK)
		check(t, newTestCatalog(t, missing), false)
	})
	t.Run("mixed", func(t *testing.T) {
		mixed, _ := catalogTestServerWithInternal(t, []string{"gpt-6.1-sol", types.GPT62Sol}, private, http.StatusOK)
		check(t, newTestCatalog(t, mixed), false)
	})
	t.Run("snapshot twice", func(t *testing.T) {
		down, _ := catalogTestServerWithInternal(t, sellable, nil, http.StatusServiceUnavailable)
		fallback := newTestCatalog(t, down)
		fallback.snapshotPath = liveCatalog.snapshotPath
		check(t, fallback, false)
		check(t, fallback, false)
	})
	t.Run("expired", func(t *testing.T) {
		now := time.Now()
		quota.summary.Entitlements[0].ExpiresAt = &now
		check(t, liveCatalog, false)
	})
}

func TestGPT62RelayScopeUsesExplicitQuotaAndClearsAfterRemoval(t *testing.T) {
	now := time.Now()
	summary := gpt62TestSummary("catsco-personal", now)
	live, _ := catalogTestServerWithInternal(t, []string{"gpt-6.1-sol"}, []string{types.GPT62Sol}, http.StatusOK)
	catalog := newTestCatalog(t, live)
	user := &commercialRelayUsageUser{}
	user.Limits.ModelLimits = []commercialRelayModelLimit{{Model: types.GPT62Sol, Provider: "openai", AllowedModels: []string{types.GPT62Sol}}}
	allowed := commercialRelaySummaryWithRestrictedModels(context.Background(), catalog, summary)
	updates, managed := commercialRelaySharedManagedPlan(7, allowed, user, nil)
	scopes := commercialRelayModelScopes(allowed, user, managed)
	if len(updates) != 1 || updates[0].MaxLimit != 11000 || len(scopes) != 1 || len(scopes[0].AllowedModels) != 1 {
		t.Fatalf("updates=%+v scopes=%+v", updates, scopes)
	}
	user.Limits.ModelScopes = scopes
	denied := commercialRelaySummaryWithRestrictedModels(context.Background(), nil, summary)
	scopes = commercialRelayModelScopes(denied, user, managed)
	if len(scopes) != 1 || len(scopes[0].AllowedModels) != 0 || len(scopes[0].ManagedModels) != 1 {
		t.Fatalf("did not remove GPT-6.2 access: %+v", scopes)
	}
}

func TestCreditUserRelayScopeAllowsApprovedCreditModels(t *testing.T) {
	gptFamily := []string{"gpt-6-sol", "gpt-6.1-sol", types.GPT62Sol, "gpt-image-2"}
	user := &commercialRelayUsageUser{Configured: true, Limits: commercialRelayLimits{ModelScopes: []commercialRelayModelScope{
		{ManagedModels: []string{deepSeekPublicModelID}, AllowedModels: []string{deepSeekPublicModelID}},
		{ManagedModels: gptFamily, AllowedModels: []string{"gpt-image-2"}},
	}}}
	summary := &types.CommercialSummary{UID: 1766, TotalsByModel: map[string]float64{
		deepSeekPublicModelID: 100, "glm-5.3-flash": 100, "gpt-image-2": 100,
	}}
	allowedFor := func(scopes []commercialRelayModelScope) []string {
		for _, scope := range scopes {
			if commercialRelayModelSetKey(scope.ManagedModels) == commercialRelayModelSetKey(gptFamily) {
				return scope.AllowedModels
			}
		}
		return nil
	}

	withCredit := allowedFor(commercialRelayModelScopes(summary, user, nil, deepSeekPublicModelID, types.GPT62Sol))
	if commercialRelayModelSetKey(withCredit) != commercialRelayModelSetKey([]string{"gpt-image-2", types.GPT62Sol}) {
		t.Fatalf("credit-approved GPT-6.2 missing from scope: %v", withCredit)
	}
	legacyOnly := allowedFor(commercialRelayModelScopes(summary, user, nil))
	if commercialRelayModelSetKey(legacyOnly) != commercialRelayModelSetKey([]string{"gpt-image-2"}) {
		t.Fatalf("credit-only model leaked without credit permission: %v", legacyOnly)
	}
}

func TestCreditRelayScopeModelsRequiresSpendableCredit(t *testing.T) {
	quota := &creditAwareQuotaStore{
		enabled:   true,
		tier:      store.ModelCreditTaskPlanTierMin,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	models, err := creditRelayScopeModels(context.Background(), quota, 1766, nil)
	if err != nil || commercialRelayModelSetKey(models) != commercialRelayModelSetKey([]string{deepSeekPublicModelID, types.GPT62Sol}) {
		t.Fatalf("spendable credit scope models=%v err=%v", models, err)
	}

	creditModels := []string{"deepseek-flash", "gpt-6.2-sol", "gpt-6.3-dynamic"}
	catalog := newTestCatalog(t, catalogServerWithCreditModels(t, creditModels, &creditModels))
	models, err = creditRelayScopeModels(context.Background(), quota, 1766, catalog)
	if err != nil || commercialRelayModelSetKey(models) != commercialRelayModelSetKey(creditModels) {
		t.Fatalf("live catalog credit scope models=%v err=%v", models, err)
	}

	quota.allowance = 0
	if models, err = creditRelayScopeModels(context.Background(), quota, 1766, catalog); err != nil || len(models) != 0 {
		t.Fatalf("zero allowance scope models=%v err=%v", models, err)
	}
	quota.allowance = 4_000 * store.ModelCreditUnitsPerCredit
	quota.enabled = false
	if models, err = creditRelayScopeModels(context.Background(), quota, 1766, catalog); err != nil || len(models) != 0 {
		t.Fatalf("legacy account scope models=%v err=%v", models, err)
	}
	if models, err = creditRelayScopeModels(context.Background(), struct{}{}, 1766, catalog); err != nil || len(models) != 0 {
		t.Fatalf("store without eligibility scope models=%v err=%v", models, err)
	}
	quota.enabled = true
	quota.eligErr = errors.New("eligibility down")
	if _, err = creditRelayScopeModels(context.Background(), quota, 1766, catalog); err == nil {
		t.Fatal("eligibility failure must not silently drop credit model scopes")
	}
}

type creditScopeRelaySyncStore struct {
	*commercialRelaySyncTestStore
	enabled   bool
	tier      int
	allowance int64
}

func (s *creditScopeRelaySyncStore) GetModelCreditEligibility(context.Context, int64) (bool, int, int64, error) {
	return s.enabled, s.tier, s.allowance, nil
}

func TestCommercialRelaySyncAddsCreditModelScopeForSpendableCredit(t *testing.T) {
	creditModels := []string{"deepseek-flash", "gpt-6.2-sol"}
	catalog := newTestCatalog(t, catalogServerWithCreditModels(t, creditModels, &creditModels))
	gptFamily := []string{"gpt-6-sol", "gpt-6.1-sol", "gpt-6.2-sol", "gpt-image-2"}
	store := &creditScopeRelaySyncStore{
		commercialRelaySyncTestStore: &commercialRelaySyncTestStore{summary: &types.CommercialSummary{
			UID: 1766, TotalsByModel: map[string]float64{"gpt-image-2": 100},
		}},
		enabled:   true,
		tier:      store.ModelCreditTaskPlanTierMin,
		allowance: 4_000 * store.ModelCreditUnitsPerCredit,
	}
	existing := []commercialRelayModelScope{
		{ManagedModels: []string{deepSeekPublicModelID}, AllowedModels: []string{deepSeekPublicModelID}},
		{ManagedModels: gptFamily, AllowedModels: []string{"gpt-image-2"}},
	}
	available := []commercialRelayModelLimit{
		{Provider: "gpt-upstream", Model: types.GPT62Sol, AllowedModels: gptFamily},
	}
	var posted struct {
		Scopes []commercialRelayModelScope `json:"model_scopes"`
	}
	applied := false
	relay := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			scopes := existing
			if applied {
				scopes = posted.Scopes
			}
			_ = json.NewEncoder(w).Encode(commercialRelayUsageUser{
				Configured: true,
				Key:        &commercialRelayKeySummary{State: "active"},
				Limits: commercialRelayLimits{
					ModelLimits: available, AvailableModelLimits: available, ModelScopes: scopes,
				},
			})
		case http.MethodPost:
			if err := json.NewDecoder(r.Body).Decode(&posted); err != nil {
				t.Fatal(err)
			}
			applied = true
			_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	defer relay.Close()

	syncer := NewCommercialRelaySyncer(
		store,
		&RelayAdminClient{baseURL: relay.URL, token: "test-token", client: relay.Client()},
		CommercialRelaySyncerOptions{ModelCatalog: catalog},
	)
	if _, err := syncer.SyncUID(context.Background(), 1766); err != nil {
		t.Fatal(err)
	}
	var gptAllowed []string
	for _, scope := range posted.Scopes {
		if commercialRelayModelSetKey(scope.ManagedModels) == commercialRelayModelSetKey(gptFamily) {
			gptAllowed = scope.AllowedModels
		}
	}
	if commercialRelayModelSetKey(gptAllowed) != commercialRelayModelSetKey([]string{"gpt-image-2", types.GPT62Sol}) {
		t.Fatalf("synced scopes did not enable credit GPT-6.2: posted=%+v", posted.Scopes)
	}
}

func TestMiniMaxM4SelectorAndRelayEligibility(t *testing.T) {
	const secret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	t.Setenv("CATSCO_RELAY_CREDIT_PEER_SECRET", secret)
	model := types.MiniMaxM4
	live, _ := catalogTestServerWithInternal(t, []string{"MiniMax-M3"}, []string{model}, http.StatusOK)
	catalog := newTestCatalog(t, live)
	now := time.Now()
	for _, slug := range []string{"catsco-personal", "catsco-pro", "catsco-internal-all-models-50k", "catsco-pro-v2", "catsco-free", "expired", "wildcard"} {
		t.Run(slug, func(t *testing.T) {
			plan := slug
			if slug == "expired" || slug == "wildcard" {
				plan = "catsco-pro"
			}
			summary := gpt62TestSummary(plan, now)
			delete(summary.TotalsByModel, types.GPT62Sol)
			summary.TotalsByModel[model] = 5500
			summary.Plans[0].ModelBudgets = map[string]float64{model: 5500}
			summary.Grants[0].Model = model
			if slug == "expired" {
				summary.Entitlements[0].ExpiresAt = &now
			}
			if slug == "wildcard" {
				summary.Grants[0].Model = "*"
			}
			allowed := types.GPT62SolLegacyPlan(slug)
			quota := &creditAwareQuotaStore{enabled: true, summary: summary}
			db := &botModelConfigTestStore{
				owners: map[int64]int64{43: 7},
				models: map[int64]*types.BotModelConfig{},
			}
			markTestBotModelRuntime(t, db, 43)
			bot := NewBotModelConfigHandler(db, db)
			bot.SetCommercialQuotaSource(quota, false, nil)
			bot.SetCommercialModelCatalog(catalog)
			items, _ := bot.catalogWithUsageForCurrent(context.Background(), 7, 43, false, model)
			visible := false
			for _, item := range items {
				if item.ID == model {
					visible = item.Available && item.Provider == "anthropic" && item.BillingMode == "legacy"
				}
			}
			if visible != allowed {
				t.Fatalf("selector allowed=%v want=%v", visible, allowed)
			}
			if !allowed {
				req := httptest.NewRequest(http.MethodPatch, "/api/bots/model-config?uid=43", strings.NewReader(`{"model_id":"MiniMax-M4","reasoning_effort":"low"}`))
				req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
				rec := httptest.NewRecorder()
				bot.HandleOwnerConfig(rec, req)
				if rec.Code != http.StatusForbidden {
					t.Fatalf("unauthorized save: %d %s", rec.Code, rec.Body)
				}
			}
			peer := NewModelCreditEligibilityHandler(quota)
			peer.SetCommercialModelCatalog(catalog)
			rec := httptest.NewRecorder()
			peer.ServeHTTP(rec, eligibilityRequest(http.MethodPost, `{"uid":7}`, "Bearer "+secret))
			if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"MiniMax-M4"`) != allowed || !strings.Contains(rec.Body.String(), `"allowed":false`) {
				t.Fatalf("peer response: %d %s", rec.Code, rec.Body)
			}
			syncSummary := commercialRelaySummaryWithRestrictedModels(context.Background(), catalog, summary)
			if (syncSummary.TotalsByModel[model] > 0) != allowed || commercialRelaySharedLimit(syncSummary) != 11000 {
				t.Fatalf("sync summary: %+v", syncSummary)
			}
		})
	}
}

func TestMiniMaxM4ReasoningEffortRoundTrip(t *testing.T) {
	model := types.MiniMaxM4
	live, _ := catalogTestServerWithInternal(t, []string{"MiniMax-M3"}, []string{model}, http.StatusOK)
	summary := gpt62TestSummary("catsco-pro", time.Now())
	summary.TotalsByModel = map[string]float64{model: 5500}
	summary.Plans[0].ModelBudgets = map[string]float64{model: 5500}
	summary.Grants[0].Model = model
	db := &botModelConfigTestStore{owners: map[int64]int64{43: 7}, models: map[int64]*types.BotModelConfig{}}
	markTestBotModelRuntime(t, db, 43)
	handler := NewBotModelConfigHandler(db, db)
	handler.SetCommercialQuotaSource(&creditAwareQuotaStore{enabled: true, summary: summary}, false, nil)
	handler.SetCommercialModelCatalog(newTestCatalog(t, live))

	const modelConfigURL = "/api/bots/model-config?uid=43"
	for _, effort := range []string{"", "low", "medium", "high", "xhigh", "max", "default", "none", "disabled", "minimal"} {
		t.Run(effort, func(t *testing.T) {
			before := db.models[43].Revision
			modelID := model
			if effort == "medium" {
				modelID = " minimax-m4 "
			}
			req := httptest.NewRequest(http.MethodPatch, modelConfigURL, strings.NewReader(`{"model_id":"`+modelID+`","reasoning_effort":"`+effort+`"}`))
			req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(7)))
			rec := httptest.NewRecorder()
			handler.HandleOwnerConfig(rec, req)
			if effort == "none" || effort == "disabled" || effort == "minimal" {
				if rec.Code != http.StatusBadRequest || db.models[43].Revision != before {
					t.Fatalf("invalid effort save: %d %s", rec.Code, rec.Body)
				}
				return
			}
			want := effort
			if want == "" || want == "default" {
				want = "max"
			}
			if rec.Code != http.StatusOK || db.models[43].ModelID != model || db.models[43].ReasoningEffort != want {
				t.Fatalf("save: %d %s", rec.Code, rec.Body)
			}
			runtimeReq := httptest.NewRequest(http.MethodGet, "/api/bot/model-config", nil)
			runtimeReq = runtimeReq.WithContext(context.WithValue(runtimeReq.Context(), uidKey, int64(43)))
			runtime := httptest.NewRecorder()
			handler.HandleRuntimeConfig(runtime, runtimeReq)
			if runtime.Code != http.StatusOK ||
				!strings.Contains(runtime.Body.String(), `"model_id":"MiniMax-M4"`) ||
				!strings.Contains(runtime.Body.String(), `"reasoning_effort":"`+want+`"`) ||
				!strings.Contains(runtime.Body.String(), `"context_window_tokens":1000000`) {
				t.Fatalf("runtime read: %d %s", runtime.Code, runtime.Body)
			}
		})
	}
}
