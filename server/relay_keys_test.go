package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/openchat/openchat/server/store/types"
)

type fixedCommercialQuotaStore struct {
	summary *types.CommercialSummary
	err     error
}

func (s fixedCommercialQuotaStore) GetCommercialSummary(_ int64) (*types.CommercialSummary, error) {
	return s.summary, s.err
}

func TestRelayKeyRouteRequiresHumanJWT(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-key-test-secret")

	userToken, err := GenerateToken(1, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}
	botToken, err := GenerateToken(2, "bot", "")
	if err != nil {
		t.Fatalf("GenerateToken bot: %v", err)
	}

	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer relay-admin-secret" {
			t.Fatalf("missing relay admin auth: %q", r.Header.Get("Authorization"))
		}
		if r.URL.Path != "/internal/users/1/key" {
			t.Fatalf("unexpected relay admin path: %s", r.URL.Path)
		}
		writeJSON(w, http.StatusOK, relayKeyResponse{Configured: false})
	}))
	defer admin.Close()

	t.Setenv("CATS_RELAY_ADMIN_URL", admin.URL)
	t.Setenv("CATS_RELAY_ADMIN_TOKEN", "relay-admin-secret")

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		1: {ID: 1, Username: "alice", AccountType: types.AccountHuman, State: 0},
		2: {ID: 2, Username: "bot", AccountType: types.AccountBot, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(NewRelayKeyHandlerFromEnv().HandleKey)

	cases := []struct {
		name          string
		authorization string
		wantStatus    int
	}{
		{name: "human jwt", authorization: "Bearer " + userToken, wantStatus: http.StatusOK},
		{name: "missing auth", authorization: "", wantStatus: http.StatusUnauthorized},
		{name: "bot api key", authorization: "ApiKey cc_2_fake", wantStatus: http.StatusUnauthorized},
		{name: "bot jwt", authorization: "Bearer " + botToken, wantStatus: http.StatusForbidden},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/api/relay/key", nil)
			if tc.authorization != "" {
				req.Header.Set("Authorization", tc.authorization)
			}
			rec := httptest.NewRecorder()

			handler(rec, req)

			if rec.Code != tc.wantStatus {
				t.Fatalf("status=%d want=%d body=%s", rec.Code, tc.wantStatus, rec.Body.String())
			}
		})
	}
}

func TestRelayKeyCreateAndRotateProxy(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-key-create-secret")

	userToken, err := GenerateToken(7, "charlie", "charlie@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}

	var seenCreateBody relayKeyProxyRequest
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer relay-admin-secret" {
			t.Fatalf("missing relay admin auth: %q", r.Header.Get("Authorization"))
		}
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/internal/users/7/key":
			if err := json.NewDecoder(r.Body).Decode(&seenCreateBody); err != nil {
				t.Fatalf("decode create body: %v", err)
			}
			writeJSON(w, http.StatusOK, relayKeyResponse{
				Configured: true,
				Key: &relayKeyInfo{
					ID:     "vk-1",
					Name:   "my key",
					Prefix: "sk-bf-cr...ated",
					State:  "active",
					Key:    "sk-bf-created",
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/internal/users/7/key/rotate":
			writeJSON(w, http.StatusOK, relayKeyResponse{
				Configured: true,
				Key: &relayKeyInfo{
					ID:     "vk-1",
					Name:   "my key",
					Prefix: "sk-bf-ro...ated",
					State:  "active",
					Key:    "sk-bf-rotated",
				},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/internal/users/7/key/reveal":
			writeJSON(w, http.StatusOK, relayKeyResponse{
				Configured: true,
				Key: &relayKeyInfo{
					ID:     "vk-1",
					Name:   "my key",
					Prefix: "sk-bf-cu...rent",
					State:  "active",
					Key:    "sk-bf-current",
				},
			})
		default:
			t.Fatalf("unexpected relay admin request: %s %s", r.Method, r.URL.Path)
		}
	}))
	defer admin.Close()

	t.Setenv("CATS_RELAY_ADMIN_URL", admin.URL)
	t.Setenv("CATS_RELAY_ADMIN_TOKEN", "relay-admin-secret")

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		7: {ID: 7, Username: "charlie", AccountType: types.AccountHuman, State: 0},
	}}
	keyHandler := NewRelayKeyHandlerFromEnv()
	var touchedUIDs []int64
	keyHandler.SetBotDefinitionToucher(func(uid int64) { touchedUIDs = append(touchedUIDs, uid) })

	createHandler := OwnerMiddlewareWithDB(store)(keyHandler.HandleKey)
	rotateHandler := OwnerMiddlewareWithDB(store)(keyHandler.HandleRotate)
	revealHandler := OwnerMiddlewareWithDB(store)(keyHandler.HandleReveal)

	createReq := httptest.NewRequest(http.MethodPost, "/api/relay/key", strings.NewReader(`{}`))
	createReq.Header.Set("Authorization", "Bearer "+userToken)
	createReq.Header.Set("Content-Type", "application/json")
	createRec := httptest.NewRecorder()

	createHandler(createRec, createReq)

	if createRec.Code != http.StatusOK {
		t.Fatalf("create status=%d body=%s", createRec.Code, createRec.Body.String())
	}
	if seenCreateBody.Name != "CatsCo API Key 7" || seenCreateBody.Username != "charlie" {
		t.Fatalf("unexpected create body: %+v", seenCreateBody)
	}
	if seenCreateBody.Email != "charlie@example.com" {
		t.Fatalf("unexpected email in create body: %+v", seenCreateBody)
	}
	if !strings.Contains(createRec.Body.String(), "sk-bf-created") {
		t.Fatalf("expected one-time key in create response, body=%s", createRec.Body.String())
	}
	if len(touchedUIDs) != 0 {
		t.Fatalf("creating a relay key must not bump bot definitions, got %v", touchedUIDs)
	}

	rotateReq := httptest.NewRequest(http.MethodPost, "/api/relay/key/rotate", nil)
	rotateReq.Header.Set("Authorization", "Bearer "+userToken)
	rotateRec := httptest.NewRecorder()

	rotateHandler(rotateRec, rotateReq)

	if rotateRec.Code != http.StatusOK {
		t.Fatalf("rotate status=%d body=%s", rotateRec.Code, rotateRec.Body.String())
	}
	if !strings.Contains(rotateRec.Body.String(), "sk-bf-rotated") {
		t.Fatalf("expected one-time key in rotate response, body=%s", rotateRec.Body.String())
	}
	if len(touchedUIDs) != 1 || touchedUIDs[0] != 7 {
		t.Fatalf("rotating a relay key must bump the owner's bot definitions (uid=7), got %v", touchedUIDs)
	}

	revealReq := httptest.NewRequest(http.MethodPost, "/api/relay/key/reveal", nil)
	revealReq.Header.Set("Authorization", "Bearer "+userToken)
	revealRec := httptest.NewRecorder()

	revealHandler(revealRec, revealReq)

	if revealRec.Code != http.StatusOK {
		t.Fatalf("reveal status=%d body=%s", revealRec.Code, revealRec.Body.String())
	}
	if !strings.Contains(revealRec.Body.String(), "sk-bf-current") {
		t.Fatalf("expected current key in reveal response, body=%s", revealRec.Body.String())
	}
}

func TestRelayUsageSummaryUsesCurrentUserRelayData(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-usage-secret")
	t.Setenv("CATS_RELAY_DEFAULT_MODEL", "MiniMax-M3")

	userToken, err := GenerateToken(7, "charlie", "charlie@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}

	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer relay-admin-secret" {
			t.Fatalf("missing relay admin auth: %q", r.Header.Get("Authorization"))
		}
		if r.Method != http.MethodGet || r.URL.Path != "/internal/usage/users" {
			t.Fatalf("unexpected relay admin request: %s %s", r.Method, r.URL.Path)
		}
		if got := r.URL.Query().Get("search"); got != "7" {
			t.Fatalf("search query = %q, want 7", got)
		}
		if got := r.URL.Query().Get("include_governance"); got != "1" {
			t.Fatalf("include_governance = %q, want 1", got)
		}
		if got := r.URL.Query().Get("include_summary"); got != "0" {
			t.Fatalf("include_summary = %q, want 0 (quota readback must not compute summary)", got)
		}
		if got := r.URL.Query().Get("include_usage"); got != "0" {
			t.Fatalf("include_usage = %q, want 0 (quota readback must not compute per-user usage)", got)
		}
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{
			{
				UID:        7,
				Username:   "charlie",
				Configured: true,
				Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
					{
						Provider: "minimax-m2-anthropic",
						Model:    "MiniMax-M2.7",
						Budget:   commercialRelayBudget{MaxLimit: 1000, CurrentUsage: 900, ResetDuration: "1M"},
					},
					{
						Provider: "minimax-m3-anthropic",
						Model:    "MiniMax-M3",
						Budget:   commercialRelayBudget{MaxLimit: 500, CurrentUsage: 250, ResetDuration: "1M", LastReset: "2026-06-08 03:29:30+00:00"},
					},
				}},
			},
		}})
	}))
	defer admin.Close()

	t.Setenv("CATS_RELAY_ADMIN_URL", admin.URL)
	t.Setenv("CATS_RELAY_ADMIN_TOKEN", "relay-admin-secret")

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		7: {ID: 7, Username: "charlie", AccountType: types.AccountHuman, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(NewRelayKeyHandlerFromEnv().HandleUsage)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage", nil)
	req.Header.Set("Authorization", "Bearer "+userToken)
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d want=200 body=%s", rec.Code, rec.Body.String())
	}
	var out relayUsageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode usage response: %v", err)
	}
	if !out.Configured || out.Summary == nil {
		t.Fatalf("expected configured usage summary, got %+v", out)
	}
	if out.Summary.Source != "relay" || out.Summary.Model != "MiniMax-M3" || out.Summary.Percent != 50 || out.Summary.RemainingPercent != 50 {
		t.Fatalf("unexpected usage summary: %+v", out.Summary)
	}
	for _, sensitive := range []string{"used_cny", "limit_cny", "remaining_cny"} {
		if strings.Contains(rec.Body.String(), sensitive) {
			t.Fatalf("usage response leaked %s: %s", sensitive, rec.Body.String())
		}
	}
	if out.Summary.ResetDuration != "1M" || out.Summary.LastReset == "" {
		t.Fatalf("expected reset metadata in usage summary, got %+v", out.Summary)
	}
}

func TestRelayUsageSummaryUsesRequestedModel(t *testing.T) {
	user := &commercialRelayUsageUser{
		UID:        8,
		Configured: true,
		Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
			{
				Provider:      "minimax-m2-anthropic",
				Model:         "MiniMax-M2.7",
				AllowedModels: []string{"MiniMax-M2.7"},
				Budget:        commercialRelayBudget{MaxLimit: 1000, CurrentUsage: 900, ResetDuration: "1M"},
			},
			{
				Provider:      "minimax-m3-anthropic",
				Model:         "MiniMax-M3",
				AllowedModels: []string{"minimax-m3"},
				Budget:        commercialRelayBudget{MaxLimit: 500, CurrentUsage: 100, ResetDuration: "1M"},
			},
		}},
	}

	out := buildRelayUsageResponse(user, "minimax_m3")

	if !out.Configured || out.Summary == nil {
		t.Fatalf("expected configured usage summary, got %+v", out)
	}
	if out.Summary.Source != "relay" || out.Summary.Model != "MiniMax-M3" || out.Summary.Percent != 20 || out.Summary.RemainingPercent != 80 {
		t.Fatalf("expected requested model summary, got %+v", out.Summary)
	}
}

func TestRelayTotalUsageDeduplicatesSharedPoolsAndIncludesFallbackUsage(t *testing.T) {
	user := &commercialRelayUsageUser{
		UID: 8, Configured: true,
		Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
			{
				Provider: "provider-a", Model: "gpt-5.6-terra", AllowedModels: []string{"gpt-5.6-terra", "gpt-5.6-sol"}, SharedBudget: true,
				Budget: commercialRelayBudget{MaxLimit: 300, CurrentUsage: 60, ResetDuration: "1M", LastReset: "2026-08-01T00:00:00Z"},
			},
			{
				Provider: "provider-a", Model: "gpt-5.6-sol", AllowedModels: []string{"gpt-5.6-sol", "gpt-5.6-terra"}, SharedBudget: true,
				Budget: commercialRelayBudget{MaxLimit: 300, CurrentUsage: 60, ResetDuration: "1M", LastReset: "2026-08-01T00:00:00Z"},
			},
			{
				Provider: "provider-b", Model: "gpt-5.6-terra", AllowedModels: []string{"gpt-5.6-terra", "gpt-5.6-sol"}, SharedBudget: true,
				Budget: commercialRelayBudget{MaxLimit: 300, CurrentUsage: 30, ResetDuration: "1M", LastReset: "2026-08-02T00:00:00Z"},
			},
			{
				Provider: "deepseek", Model: "deepseek-v4-flash", AllowedModels: []string{"deepseek-v4-flash"},
				Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 50, ResetDuration: "1M"},
			},
		}},
	}
	commercialSummary := &types.CommercialSummary{TotalsByModel: map[string]float64{
		"gpt-5.6-terra": 100,
		"gpt-5.6-sol":   200,
	}}

	out := buildRelayTotalUsageResponse(user, commercialSummary)
	if !out.Configured || out.Summary == nil {
		t.Fatalf("expected total usage summary, got %+v", out)
	}
	if out.Summary.Model != "套餐总额度" || out.Summary.LimitCNY != 300 || out.Summary.UsedCNY != 90 || out.Summary.Percent != 30 || out.Summary.RemainingPercent != 70 {
		t.Fatalf("unexpected total usage summary: %+v", out.Summary)
	}
	if out.Summary.LastReset != "2026-08-02T00:00:00Z" {
		t.Fatalf("expected newest reset metadata, got %+v", out.Summary)
	}
}

func TestRelaySharedUsageUsesAccountMonthlyBudget(t *testing.T) {
	user := &commercialRelayUsageUser{
		Configured: true,
		Limits: commercialRelayLimits{
			MonthlyBudget: commercialRelayBudget{MaxLimit: 33600, CurrentUsage: 3360, ResetDuration: "1M", LastReset: "2026-08-14T07:32:08Z"},
			ModelLimits: []commercialRelayModelLimit{{
				Provider: "openai", Model: "gpt-5.6-terra",
				Budget: commercialRelayBudget{MaxLimit: 31500, CurrentUsage: 900},
			}},
		},
	}

	out := buildRelaySharedUsageResponse(user, "gpt-5.6-terra")

	if out.Summary == nil || out.Summary.Source != "relay_shared" || out.Summary.Percent != 10 || out.Summary.RemainingPercent != 90 {
		t.Fatalf("shared quota did not use account monthly budget: %#v", out.Summary)
	}
	if out.Summary.LastReset != "2026-08-14T07:32:08Z" {
		t.Fatalf("shared quota lost its package cycle: %#v", out.Summary)
	}
}

func TestRelayUsageHandlerKeepsSharedQuotaGrayToAllowedUID(t *testing.T) {
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{
			{UID: 38, Configured: true, Limits: commercialRelayLimits{
				MonthlyBudget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 25, ResetDuration: "1M"},
				ModelLimits:   []commercialRelayModelLimit{{Model: "gpt-6.1-sol", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 90}}},
			}},
		}})
	}))
	defer admin.Close()
	store := fixedCommercialQuotaStore{summary: &types.CommercialSummary{TotalsByModel: map[string]float64{"gpt-6.1-sol": 100}}}
	handler := &RelayKeyHandler{admin: &RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()}}
	handler.SetCommercialQuotaSource(store, false, map[int64]bool{38: true})
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?model=gpt-6.1-sol", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()

	handler.HandleUsage(rec, req)

	var out relayUsageResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil || out.Summary == nil {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if out.Summary.Source != "relay_shared" || out.Summary.Percent != 25 {
		t.Fatalf("gray uid did not use shared pool: %#v", out.Summary)
	}
}

func TestRelayUsageHandlerKeepsLegacyQuotaVisibleDuringMigration(t *testing.T) {
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{
			Users: []commercialRelayUsageUser{
				{
					UID:        38,
					Configured: true,
					Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
						{Model: "MiniMax-M3", Budget: commercialRelayBudget{MaxLimit: 500, CurrentUsage: 50, ResetDuration: "1M"}},
					}},
				},
			},
		})
	}))
	defer admin.Close()
	handler := &RelayKeyHandler{admin: &RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()}}
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{summary: &types.CommercialSummary{TotalsByModel: map[string]float64{}}}, true, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?model=MiniMax-M3", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()

	handler.HandleUsage(rec, req)

	var out relayUsageResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil || out.Summary == nil {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if out.Summary.Source != "relay" || out.Summary.Percent != 10 {
		t.Fatalf("legacy quota disappeared during migration: %#v", out.Summary)
	}
}

func TestRelayUsageSummaryUsesCurrentDeviceModel(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-current-device-model-secret")

	userToken, err := GenerateToken(10, "frank", "frank@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}

	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID:        10,
			Configured: true,
			Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
				{
					Provider: "minimax-m2-anthropic",
					Model:    "MiniMax-M2.7",
					Budget:   commercialRelayBudget{MaxLimit: 1000, CurrentUsage: 900, ResetDuration: "1M"},
				},
				{
					Provider:      "minimax-m3-anthropic",
					Model:         "MiniMax-M3",
					AllowedModels: []string{"minimax-m3"},
					Budget:        commercialRelayBudget{MaxLimit: 500, CurrentUsage: 125, ResetDuration: "1M"},
				},
			}},
		}}})
	}))
	defer admin.Close()

	t.Setenv("CATS_RELAY_ADMIN_URL", admin.URL)
	t.Setenv("CATS_RELAY_ADMIN_TOKEN", "relay-admin-secret")
	t.Setenv("CATS_RELAY_DEFAULT_MODEL", "MiniMax-M2.7")

	keyHandler := NewRelayKeyHandlerFromEnv()
	keyHandler.SetDeviceModelStatusResolver(func(uid int64) (DeviceModelStatus, bool) {
		if uid != 10 {
			return DeviceModelStatus{}, false
		}
		return DeviceModelStatus{Source: "relay", Model: "MiniMax-M3", UpdatedAt: 1782790000000}, true
	})
	store := relayConfigOwnerStore{users: map[int64]*types.User{
		10: {ID: 10, Username: "frank", AccountType: types.AccountHuman, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(keyHandler.HandleUsage)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage", nil)
	req.Header.Set("Authorization", "Bearer "+userToken)
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d want=200 body=%s", rec.Code, rec.Body.String())
	}
	var out relayUsageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode usage response: %v", err)
	}
	if !out.Configured || out.Summary == nil {
		t.Fatalf("expected configured usage summary, got %+v", out)
	}
	if out.Summary.Model != "MiniMax-M3" || out.Summary.Percent != 25 || out.Summary.RemainingPercent != 75 {
		t.Fatalf("expected current device model summary, got %+v", out.Summary)
	}
}

func TestRelayUsageSummaryUsesCurrentCustomModel(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-current-custom-model-secret")

	userToken, err := GenerateToken(11, "grace", "grace@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}

	keyHandler := NewRelayKeyHandlerFromEnv()
	keyHandler.SetDeviceModelStatusResolver(func(uid int64) (DeviceModelStatus, bool) {
		if uid != 11 {
			return DeviceModelStatus{}, false
		}
		return DeviceModelStatus{Source: "custom", Model: "gpt-5.5", UpdatedAt: 1782790000000}, true
	})
	store := relayConfigOwnerStore{users: map[int64]*types.User{
		11: {ID: 11, Username: "grace", AccountType: types.AccountHuman, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(keyHandler.HandleUsage)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage", nil)
	req.Header.Set("Authorization", "Bearer "+userToken)
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d want=200 body=%s", rec.Code, rec.Body.String())
	}
	var out relayUsageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode usage response: %v", err)
	}
	if !out.Configured || out.Summary == nil {
		t.Fatalf("expected custom usage summary, got %+v", out)
	}
	if out.Summary.Source != "custom" || out.Summary.Model != "gpt-5.5" || out.Summary.QuotaConfigured {
		t.Fatalf("expected current custom summary without quota, got %+v", out.Summary)
	}
}

func TestRelayUsageSummarySkipsQuotaForCustomModel(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-custom-usage-secret")

	userToken, err := GenerateToken(9, "erin", "erin@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		9: {ID: 9, Username: "erin", AccountType: types.AccountHuman, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(NewRelayKeyHandlerFromEnv().HandleUsage)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?source=custom&model=gpt-5.5", nil)
	req.Header.Set("Authorization", "Bearer "+userToken)
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d want=200 body=%s", rec.Code, rec.Body.String())
	}
	var out relayUsageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("decode usage response: %v", err)
	}
	if !out.Configured || out.Summary == nil {
		t.Fatalf("expected custom usage summary, got %+v", out)
	}
	if out.Summary.Source != "custom" || out.Summary.Model != "gpt-5.5" || out.Summary.QuotaConfigured {
		t.Fatalf("expected custom summary without quota, got %+v", out.Summary)
	}
}

func TestRelayUsageSummaryMarksOverLimit(t *testing.T) {
	user := &commercialRelayUsageUser{
		UID:        8,
		Configured: true,
		Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
			{
				Provider: "minimax-m3-anthropic",
				Model:    "MiniMax-M3",
				Budget:   commercialRelayBudget{MaxLimit: 500, CurrentUsage: 745.63, ResetDuration: "1M"},
			},
		}},
	}

	out := buildRelayUsageResponse(user, "MiniMax-M3")

	if !out.Configured || out.Summary == nil {
		t.Fatalf("expected configured usage summary, got %+v", out)
	}
	if out.Summary.Status != "over_limit" || out.Summary.RemainingPercent != 0 {
		t.Fatalf("expected over-limit summary, got %+v", out.Summary)
	}
	if out.Summary.Percent <= 100 {
		t.Fatalf("expected percent over 100, got %+v", out.Summary)
	}
}

func TestRelayKeyGetStripsPlaintextFromAdminResponse(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-key-get-secret")

	userToken, err := GenerateToken(8, "dana", "dana@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}

	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/internal/users/8/key" {
			t.Fatalf("unexpected relay admin request: %s %s", r.Method, r.URL.Path)
		}
		writeJSON(w, http.StatusOK, map[string]interface{}{
			"configured": true,
			"key": map[string]interface{}{
				"id":                 "vk-unsafe",
				"name":               "unsafe admin response",
				"prefix":             "sk-bf-un...safe",
				"state":              "active",
				"key":                "sk-bf-should-not-leak",
				"bifrost_created_at": "2026-05-22T00:00:00Z",
				"bifrost_updated_at": "2026-05-22T00:00:00Z",
			},
		})
	}))
	defer admin.Close()

	t.Setenv("CATS_RELAY_ADMIN_URL", admin.URL)
	t.Setenv("CATS_RELAY_ADMIN_TOKEN", "relay-admin-secret")

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		8: {ID: 8, Username: "dana", AccountType: types.AccountHuman, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(NewRelayKeyHandlerFromEnv().HandleKey)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/key", nil)
	req.Header.Set("Authorization", "Bearer "+userToken)
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "sk-bf-should-not-leak") {
		t.Fatalf("GET response leaked plaintext key: %s", rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "bifrost_") {
		t.Fatalf("GET response leaked relay implementation fields: %s", rec.Body.String())
	}
}

func TestRelayKeyDeleteStripsPlaintextFromAdminResponse(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-key-delete-secret")

	userToken, err := GenerateToken(9, "erin", "erin@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}

	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodDelete || r.URL.Path != "/internal/users/9/key" {
			t.Fatalf("unexpected relay admin request: %s %s", r.Method, r.URL.Path)
		}
		writeJSON(w, http.StatusOK, relayKeyResponse{
			Configured: false,
			Key: &relayKeyInfo{
				ID:     "vk-deleted",
				Name:   "deleted key",
				Prefix: "sk-bf-de...eted",
				State:  "revoked",
				Key:    "sk-bf-delete-should-not-leak",
			},
		})
	}))
	defer admin.Close()

	t.Setenv("CATS_RELAY_ADMIN_URL", admin.URL)
	t.Setenv("CATS_RELAY_ADMIN_TOKEN", "relay-admin-secret")

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		9: {ID: 9, Username: "erin", AccountType: types.AccountHuman, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(NewRelayKeyHandlerFromEnv().HandleKey)
	req := httptest.NewRequest(http.MethodDelete, "/api/relay/key", nil)
	req.Header.Set("Authorization", "Bearer "+userToken)
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "sk-bf-delete-should-not-leak") {
		t.Fatalf("DELETE response leaked plaintext key: %s", rec.Body.String())
	}
}

func TestRelayKeyRouteReturnsServiceUnavailableWhenDisabled(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-key-disabled-secret")

	userToken, err := GenerateToken(1, "alice", "alice@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		1: {ID: 1, Username: "alice", AccountType: types.AccountHuman, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(NewRelayKeyHandlerFromEnv().HandleKey)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/key", nil)
	req.Header.Set("Authorization", "Bearer "+userToken)
	rec := httptest.NewRecorder()

	handler(rec, req)

	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
}

func TestRelayKeyForwardErrorsDoNotExposeUpstreamCommercialDetails(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-key-error-secret")

	userToken, err := GenerateToken(7, "charlie", "charlie@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error": "limit_cny=500 remaining_cny=0 context_window_tokens=128000 max_tokens=8192",
		})
	}))
	defer admin.Close()
	t.Setenv("CATS_RELAY_ADMIN_URL", admin.URL)
	t.Setenv("CATS_RELAY_ADMIN_TOKEN", "relay-admin-secret")

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		7: {ID: 7, Username: "charlie", AccountType: types.AccountHuman, State: 0},
	}}
	keyHandler := NewRelayKeyHandlerFromEnv()
	for _, tc := range []struct {
		name    string
		method  string
		path    string
		body    string
		handler http.HandlerFunc
	}{
		{name: "get", method: http.MethodGet, path: "/api/relay/key", handler: keyHandler.HandleKey},
		{name: "create", method: http.MethodPost, path: "/api/relay/key", body: `{"name":"my key"}`, handler: keyHandler.HandleKey},
		{name: "rotate", method: http.MethodPost, path: "/api/relay/key/rotate", handler: keyHandler.HandleRotate},
		{name: "reveal", method: http.MethodPost, path: "/api/relay/key/reveal", handler: keyHandler.HandleReveal},
		{name: "delete", method: http.MethodDelete, path: "/api/relay/key", handler: keyHandler.HandleKey},
	} {
		t.Run(tc.name, func(t *testing.T) {
			handler := OwnerMiddlewareWithDB(store)(tc.handler)
			req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
			req.Header.Set("Authorization", "Bearer "+userToken)
			req.Header.Set("Content-Type", "application/json")
			rec := httptest.NewRecorder()
			handler(rec, req)

			if rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), `"error":"relay admin request failed"`) {
				t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
			}
			for _, sensitive := range []string{"limit_cny", "remaining_cny", "context_window_tokens", "max_tokens", "500", "128000", "8192"} {
				if strings.Contains(rec.Body.String(), sensitive) {
					t.Fatalf("relay key error leaked %s: %s", sensitive, rec.Body.String())
				}
			}
		})
	}
}

func TestRelayUsageErrorDoesNotExposeUpstreamCommercialDetails(t *testing.T) {
	oldSecret := append([]byte(nil), jwtSecret...)
	defer func() { jwtSecret = oldSecret }()
	SetJWTSecret("relay-usage-error-secret")

	userToken, err := GenerateToken(7, "charlie", "charlie@example.com")
	if err != nil {
		t.Fatalf("GenerateToken human: %v", err)
	}
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "limit_cny=500 remaining_cny=0"})
	}))
	defer admin.Close()
	t.Setenv("CATS_RELAY_ADMIN_URL", admin.URL)
	t.Setenv("CATS_RELAY_ADMIN_TOKEN", "relay-admin-secret")

	store := relayConfigOwnerStore{users: map[int64]*types.User{
		7: {ID: 7, Username: "charlie", AccountType: types.AccountHuman, State: 0},
	}}
	handler := OwnerMiddlewareWithDB(store)(NewRelayKeyHandlerFromEnv().HandleUsage)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage", nil)
	req.Header.Set("Authorization", "Bearer "+userToken)
	rec := httptest.NewRecorder()
	handler(rec, req)

	if rec.Code != http.StatusTooManyRequests || !strings.Contains(rec.Body.String(), `"error":"relay admin request failed"`) {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	for _, sensitive := range []string{"limit_cny", "remaining_cny", "500"} {
		if strings.Contains(rec.Body.String(), sensitive) {
			t.Fatalf("relay error leaked %s: %s", sensitive, rec.Body.String())
		}
	}
}

// 按 credit 账本计费的模型不能显示旧额度百分比：即使 relay 那边还有一份超额
// 预算，也只能回答「使用账户点数」。零余额也仍是点数模式，不能据此回落。
func TestRelayUsageHandlerReportsCreditsForCreditBilledModel(t *testing.T) {
	relayCalls := 0
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		relayCalls++
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID: 38, Configured: true,
			Limits: commercialRelayLimits{
				MonthlyBudget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 250, ResetDuration: "1M"},
				ModelLimits: []commercialRelayModelLimit{
					{Model: "deepseek-flash", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 250, ResetDuration: "1M"}},
				},
			},
		}}})
	}))
	defer admin.Close()

	handler := &RelayKeyHandler{admin: &RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()}}
	handler.SetCommercialQuotaSource(&creditAwareQuotaStore{
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled:   true,
		allowance: 0,
	}, true, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?model=deepseek-flash", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()

	handler.HandleUsage(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	var out relayUsageResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil || out.Summary == nil {
		t.Fatalf("decode response: %v body=%s", err, rec.Body.String())
	}
	if !out.Configured || out.Summary.BillingMode != botModelBillingModeCredits || out.Summary.Status != "credits" {
		t.Fatalf("credit-billed model summary=%#v, want billing_mode=credits", out.Summary)
	}
	if out.Summary.Model != "deepseek-flash" {
		t.Fatalf("credit summary model=%q, want the applied model", out.Summary.Model)
	}
	if out.Summary.QuotaConfigured || out.Summary.Percent != 0 || out.Summary.RemainingPercent != 0 {
		t.Fatalf("credit summary leaked legacy quota: %#v", out.Summary)
	}
	if relayCalls != 0 {
		t.Fatalf("credit-billed model consulted the legacy relay budget %d times", relayCalls)
	}
}

// 当前有效的旧模型权益与 credit 重叠时旧额度优先：进了 credit 体系不代表要把
// 旧额度百分比换成点数，扣费方式每次调用只采用一种。
func TestRelayUsageHandlerKeepsLegacyPercentWhenCreditOverlaps(t *testing.T) {
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID: 38, Configured: true,
			Limits: commercialRelayLimits{
				MonthlyBudget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 25, ResetDuration: "1M"},
				ModelLimits: []commercialRelayModelLimit{
					{Model: "deepseek-flash", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 25, ResetDuration: "1M"}},
				},
			},
		}}})
	}))
	defer admin.Close()

	handler := &RelayKeyHandler{admin: &RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()}}
	handler.SetCommercialQuotaSource(&creditAwareQuotaStore{
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{"deepseek-flash": 500}},
		enabled:   true,
		allowance: 4_000,
	}, true, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?model=deepseek-flash", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()

	handler.HandleUsage(rec, req)

	var out relayUsageResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil || out.Summary == nil {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if out.Summary.BillingMode != "" || out.Summary.Status != "normal" || out.Summary.RemainingPercent != 75 {
		t.Fatalf("overlapping legacy quota lost priority: %#v", out.Summary)
	}
}

// credits 模式的线上形状不能带旧额度字段：percent/remaining_percent 的零值会被
// 前端当成「额度已用完」，quota_configured=false 会显示成「额度未配置」。这里
// 直接看原始 wire，避免只是把结构体解回来而漏掉多出来的字段。
func TestRelayUsageHandlerCreditSummaryOmitsLegacyWireFields(t *testing.T) {
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Errorf("credit-billed model must not consult the legacy relay budget")
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer admin.Close()

	handler := &RelayKeyHandler{admin: &RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()}}
	handler.SetCommercialQuotaSource(&creditAwareQuotaStore{
		summary: &types.CommercialSummary{TotalsByModel: map[string]float64{}},
		enabled: true,
	}, true, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?model=deepseek-flash", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()

	handler.HandleUsage(rec, req)

	body := rec.Body.String()
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, body)
	}
	for _, legacyField := range []string{"percent", "quota_configured", "reset_duration", "last_reset", "used_cny", "limit_cny", "remaining_cny"} {
		if strings.Contains(body, legacyField) {
			t.Fatalf("credits wire shape leaked legacy field %q: %s", legacyField, body)
		}
	}
	if !strings.Contains(body, `"billing_mode":"credits"`) || !strings.Contains(body, `"status":"credits"`) {
		t.Fatalf("credits wire shape lost the billing mode: %s", body)
	}
}

// legacy 真正的 0% 必须照常下发：不能为了让 credits 干净就给百分比加 omitempty，
// 那会把「一点都没用过」也变成「没有额度信息」。
func TestRelayUsageHandlerKeepsLegacyZeroPercentOnWire(t *testing.T) {
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID: 38, Configured: true,
			Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
				{Model: "deepseek-flash", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 0, ResetDuration: "1M"}},
			}},
		}}})
	}))
	defer admin.Close()

	handler := &RelayKeyHandler{admin: &RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()}}
	// 只实现套餐摘要、没有 credit 资格读取面的存储 = 老部署或老测试替身。
	handler.SetCommercialQuotaSource(fixedCommercialQuotaStore{}, false, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?model=deepseek-flash", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()

	handler.HandleUsage(rec, req)

	body := rec.Body.String()
	if rec.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", rec.Code, body)
	}
	if !strings.Contains(body, `"quota_configured":true,"percent":0,"remaining_percent":100,"status":"normal"`) {
		t.Fatalf("legacy zero percent must stay on the wire: %s", body)
	}
	if strings.Contains(body, "billing_mode") {
		t.Fatalf("legacy summary must not carry a billing mode: %s", body)
	}
}

// 计费资格或旧权益读不出来时不能回落旧额度百分比：宁可不报额度（前端显示
// 「额度未同步」），也不能把一个可能不属于这个模型的额度发给前端。唯一例外是
// 能证明该模型确实有有效的旧权益 —— 那时旧额度是真的，照旧下发。
func TestRelayUsageHandlerDoesNotInventQuotaWhenBillingCannotBeRead(t *testing.T) {
	cases := []struct {
		name              string
		store             *creditAwareQuotaStore
		wantLegacyPercent bool
	}{
		{
			name:  "eligibility read fails",
			store: &creditAwareQuotaStore{summary: &types.CommercialSummary{TotalsByModel: map[string]float64{}}, eligErr: errors.New("eligibility down")},
		},
		{
			name:  "legacy summary read fails",
			store: &creditAwareQuotaStore{summaryErr: errors.New("summary down"), enabled: true, allowance: 4_000},
		},
		{
			name:              "eligibility read fails but legacy grant proves ownership",
			store:             &creditAwareQuotaStore{summary: &types.CommercialSummary{TotalsByModel: map[string]float64{"deepseek-flash": 500}}, eligErr: errors.New("eligibility down")},
			wantLegacyPercent: true,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
					UID: 38, Configured: true,
					Limits: commercialRelayLimits{
						MonthlyBudget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 25, ResetDuration: "1M"},
						ModelLimits: []commercialRelayModelLimit{
							{Model: "deepseek-flash", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 25, ResetDuration: "1M"}},
						},
					},
				}}})
			}))
			defer admin.Close()

			handler := &RelayKeyHandler{admin: &RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()}}
			handler.SetCommercialQuotaSource(tc.store, true, nil)
			req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?model=deepseek-flash", nil)
			req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
			rec := httptest.NewRecorder()

			handler.HandleUsage(rec, req)

			body := rec.Body.String()
			if rec.Code != http.StatusOK {
				t.Fatalf("status=%d body=%s", rec.Code, body)
			}
			var out relayUsageResponse
			if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
				t.Fatalf("decode response: %v body=%s", err, body)
			}
			if !tc.wantLegacyPercent {
				if out.Configured || out.Summary != nil {
					t.Fatalf("unreadable billing must not report quota: %s", body)
				}
				if strings.Contains(body, "percent") || strings.Contains(body, "quota_configured") {
					t.Fatalf("unreadable billing fabricated legacy quota fields: %s", body)
				}
				return
			}
			if out.Summary == nil || out.Summary.RemainingPercent != 75 || out.Summary.BillingMode != "" {
				t.Fatalf("proven legacy grant must keep its real percent: %s", body)
			}
		})
	}
}

// 旧权益摘要只在模型是 credit 计价候选时才读：别的模型既不靠它判定，也不该多打
// 一次存储（coversModel 在资格读取之前，所以资格读取次数为 0 就说明整条链都没读）。
func TestRelayUsageHandlerSkipsCreditEligibilityForNonCreditModel(t *testing.T) {
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, commercialRelayUsageResponse{Users: []commercialRelayUsageUser{{
			UID: 38, Configured: true,
			Limits: commercialRelayLimits{ModelLimits: []commercialRelayModelLimit{
				{Model: "MiniMax-M2.7", Budget: commercialRelayBudget{MaxLimit: 100, CurrentUsage: 25, ResetDuration: "1M"}},
			}},
		}}})
	}))
	defer admin.Close()

	quotaStore := &creditAwareQuotaStore{
		summary:   &types.CommercialSummary{TotalsByModel: map[string]float64{"deepseek-flash": 500}},
		enabled:   true,
		allowance: 4_000,
	}
	handler := &RelayKeyHandler{admin: &RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()}}
	handler.SetCommercialQuotaSource(quotaStore, false, nil)
	req := httptest.NewRequest(http.MethodGet, "/api/relay/usage?model=MiniMax-M2.7", nil)
	req = req.WithContext(context.WithValue(req.Context(), uidKey, int64(38)))
	rec := httptest.NewRecorder()

	handler.HandleUsage(rec, req)

	var out relayUsageResponse
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil || out.Summary == nil {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if out.Summary.RemainingPercent != 75 || out.Summary.BillingMode != "" {
		t.Fatalf("non-credit model lost its legacy percent: %s", rec.Body.String())
	}
	if quotaStore.calls != 0 {
		t.Fatalf("non-credit model read the credit eligibility %d times", quotaStore.calls)
	}
}
