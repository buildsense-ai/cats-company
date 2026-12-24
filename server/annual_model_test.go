package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/openchat/openchat/server/store/types"
)

func TestAnnualSelectedOwnerModel(t *testing.T) {
	var reveals atomic.Int32
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/internal/users/7/key/reveal" {
			t.Error("wrong billing account")
		}
		reveals.Add(1)
		w.Write([]byte(`{"configured":true,"key":{"state":"active","key":"owner-key"}}`))
	}))
	defer admin.Close()
	relay := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input struct{ Model string }
		json.NewDecoder(r.Body).Decode(&input)
		if input.Model != "MiniMax-M3" || r.Header.Get("x-api-key") != "owner-key" || r.URL.Path != "/anthropic/v1/messages" {
			t.Error("wrong model or key")
		}
		w.Write([]byte(`{"stop_reason":"end_turn","content":[{"type":"text","text":"first paragraph"}]}`))
	}))
	defer relay.Close()
	t.Setenv("CATS_RELAY_ANTHROPIC_BASE_URL", relay.URL+"/anthropic")
	t.Setenv(botModelEncryptionKeyEnv, strings.Repeat("11", 32))
	db := &botModelConfigTestStore{owners: map[int64]int64{43: 7}, models: map[int64]*types.BotModelConfig{43: {Kind: "catalog", ModelID: "minimax-m3", Revision: 6}}}
	h := NewBotModelConfigHandler(db, db)
	h.SetRelayUsageClient(&RelayAdminClient{baseURL: admin.URL, token: "test", client: admin.Client()})
	saved := annualRelayClient
	annualRelayClient = relay.Client()
	defer func() { annualRelayClient = saved }()
	ctx := context.Background()
	if writer, _ := h.annualWriter(ctx, 8, 43, nil); writer != nil {
		t.Fatal("accepted a foreign bot")
	}
	writer, err := h.annualWriter(ctx, 7, 43, nil)
	if err != nil || writer == nil || writer.info.Name != "MiniMax-M3" || writer.info.Revision != 6 || reveals.Load() != 0 {
		t.Fatal("selection should not reveal credentials or generate")
	}
	report, err := writer.write(ctx, []annualMoment{{Date: "2026-02-01 09:00", Title: "Test"}})
	if err != nil || !report.valid() || reveals.Load() != 1 {
		t.Fatal("owner relay generation")
	}
	for _, m := range []*types.BotModelConfig{nil, {Kind: "local", ModelID: "local"}, {Kind: "catalog", ModelID: "missing-test-model"}} {
		db.models[43] = m
		if writer, _ := h.annualWriter(ctx, 7, 43, nil); writer != nil {
			t.Fatal("unexpected fallback to a different model")
		}
	}
	for _, origin := range []string{"https://provider.example/v1", "http://provider.example/v1", "https://127.0.0.1/v1", "https://provider.example/v1?key=private"} {
		_, cipher, err := h.prepareCustomModelUpdate(43, &cloudCustomModelConfig{Protocol: "openai-chat-completions", Model: "my-model", APIKey: "demo-key", APIBase: origin}, nil)
		if err != nil {
			t.Fatal(err)
		}
		db.models[43] = &types.BotModelConfig{Kind: botModelKindCustom, CustomCiphertext: cipher}
		w, err := h.annualWriter(ctx, 7, 43, nil)
		if err != nil {
			t.Fatal(err)
		}
		if origin == "https://provider.example/v1" {
			if w == nil || w.info.Name != "my-model" || w.info.Host != "provider.example" {
				t.Fatal("custom selection")
			}
			b, _ := json.Marshal(w.info)
			if strings.Contains(string(b), "demo-key") {
				t.Fatal("exposed credential")
			}
		} else if w != nil {
			t.Fatal("unsafe custom endpoint accepted")
		}
	}
	if reveals.Load() != 1 {
		t.Fatal("custom selection used catalog billing")
	}
}

func TestAnnualProtocols(t *testing.T) {
	for _, tc := range []struct {
		protocol, path, body string
		ok                   bool
	}{
		{"openai-responses", "/v1/responses", `{"status":"completed","output":[{"type":"reasoning","content":[{"type":"output_text","text":"private"}]},{"type":"message","content":[{"type":"output_text","text":"hi"}]}]}`, true},
		{"openai-responses", "/v1/responses", `{"status":"incomplete","output":[{"type":"message","content":[{"type":"output_text","text":"partial"}]}]}`, false},
		{"openai-chat-completions", "/v1/chat/completions", `{"choices":[{"finish_reason":"stop","message":{"content":"hi","reasoning_content":"private"}}]}`, true},
		{"openai-chat-completions", "/v1/chat/completions", `{"choices":[{"finish_reason":"length","message":{"content":"partial"}}]}`, false},
		{"anthropic", "/v1/messages", `{"stop_reason":"max_tokens","content":[{"type":"text","text":"partial"}]}`, false},
	} {
		t.Run(tc.protocol, func(t *testing.T) {
			mock := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != tc.path || r.Method != "POST" {
					t.Error("unexpected endpoint")
				}
				if tc.protocol != "anthropic" && r.Header.Get("Authorization") != "Bearer user-token" {
					t.Error("missing custom auth")
				}
				w.Write([]byte(tc.body))
			}))
			defer mock.Close()
			a, err := requestAnnual(context.Background(), mock.Client(), mock.URL+"/v1", tc.protocol, "test-model", "user-token", []annualMoment{{Date: "2026-01-02"}})
			if (err == nil) != tc.ok || tc.ok && (!a.valid() || a.Pages[0][0] != "hi") {
				t.Fatal("unexpected completion")
			}
		})
	}
}

func TestAnnualDeviceAndAccountSelection(t *testing.T) {
	var reveals, calls atomic.Int32
	admin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/internal/users/7/key/reveal" {
			t.Errorf("wrong account or operation %s", r.URL.Path)
		}
		reveals.Add(1)
		w.Write([]byte(`{"configured":true,"key":{"state":"active","key":"viewer-only"}}`))
	}))
	defer admin.Close()
	relay := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var req struct{ Model string }
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.Model != deepSeekPublicModelID {
			t.Error("wrong input model")
		}
		switch r.URL.Path {
		case "/v1/responses":
			if r.Header.Get("Authorization") != "Bearer viewer-only" {
				t.Error("wrong account key")
			}
			w.Write([]byte(`{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"mock-letter"}]}]}`))
		case "/anthropic/v1/messages":
			if r.Header.Get("x-api-key") != "viewer-only" {
				t.Error("wrong account key")
			}
			w.Write([]byte(`{"stop_reason":"end_turn","content":[{"type":"text","text":"mock-letter"}]}`))
		default:
			t.Errorf("unexpected model endpoint %s", r.URL.Path)
		}
	}))
	defer relay.Close()
	saved := annualRelayClient
	annualRelayClient = relay.Client()
	defer func() { annualRelayClient = saved }()
	t.Setenv("CATS_RELAY_ANTHROPIC_BASE_URL", relay.URL+"/anthropic")
	t.Setenv("CATS_RELAY_OPENAI_BASE_URL", relay.URL+"/v1")
	db := &botModelConfigTestStore{owners: map[int64]int64{43: 7, 44: 8}, models: map[int64]*types.BotModelConfig{43: {Kind: "local", ModelID: "local"}, 44: {Kind: "custom", CustomCiphertext: "not-the-viewers"}}}
	models := NewBotModelConfigHandler(db, db)
	models.SetRelayUsageClient(&RelayAdminClient{baseURL: admin.URL, token: "demo", client: admin.Client()})
	active := func(bot, owner int64) (DeviceModelStatus, bool) {
		if bot != 43 || owner != 7 {
			t.Fatal("consulted someone else's device")
		}
		return DeviceModelStatus{Source: "relay", Model: "DeepSeek-flash"}, true
	}
	ctx := context.Background()
	device, err := models.annualWriter(ctx, 7, 43, active)
	if err != nil || device == nil || device.info.Name != deepSeekPublicModelID || device.info.Kind != "device" {
		t.Fatal("owner's device model missing")
	}
	if w, err := models.annualWriter(ctx, 7, 43, func(int64, int64) (DeviceModelStatus, bool) {
		return DeviceModelStatus{Source: "custom", Model: "deepseek-flash"}, true
	}); err != nil || w != nil {
		t.Fatal("local custom model silently replaced")
	}
	h := annualHandler{store: &annualFake{rows: map[int64]string{}}, choices: models.annualChoices,
		resolve: func(c context.Context, owner, bot int64) (*annualWriter, error) {
			return models.annualWriter(c, owner, bot, active)
		},
		list: func(_ context.Context, owner int64, _ bool) ([]*types.ConversationSummary, error) {
			if owner != 7 {
				t.Fatal("unexpected task source")
			}
			return []*types.ConversationSummary{{ID: "abc", IsBot: true, Name: "sample", TaskStatus: &types.ConversationTaskStatus{State: "completed", UpdatedAt: time.Date(2024, 2, 3, 0, 0, 0, 0, time.UTC)}}}, nil
		}}
	do := func(bot, method, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/annual-report?year=2024&uid="+bot, strings.NewReader(body))
		rec := httptest.NewRecorder()
		h.serve(rec, req.WithContext(context.WithValue(req.Context(), uidKey, int64(7))))
		return rec
	}
	if !strings.Contains(do("43", "GET", "").Body.String(), `"kind":"device"`) {
		t.Fatal("active model not offered")
	}
	for _, bot := range []string{"44", ""} {
		res := do(bot, "GET", "")
		var status struct {
			Enabled       bool
			AccountModels []annualModelInfo
		}
		if res.Code != 200 || json.Unmarshal(res.Body.Bytes(), &status) != nil || status.Enabled || !strings.Contains(res.Body.String(), deepSeekPublicModelID) {
			t.Fatal("account choices not offered")
		}
		for _, item := range status.AccountModels {
			if item.Kind != "account" || item.Host != "" {
				t.Fatal("foreign model in account list")
			}
		}
	}
	payload := `{"timeZone":"UTC","topics":["abc"],"confirmed":true,"model":{"kind":"account","name":"deepseek-flash","revision":0}}`
	for _, body := range []string{strings.Replace(payload, "account", "device", 1), strings.Replace(payload, "deepseek-flash", "unlisted", 1), strings.Replace(payload, "true", "false", 1)} {
		if do("44", "POST", body).Code != 409 {
			t.Fatal("unconfirmed or forged model accepted")
		}
	}
	if calls.Load() != 0 || reveals.Load() != 0 {
		t.Fatal("billed before confirmation")
	}
	if do("44", "POST", payload).Code != 202 {
		t.Fatal("explicit account selection rejected")
	}
	for end := time.Now().Add(4 * time.Second); time.Now().Before(end); {
		if strings.Contains(do("", "GET", "").Body.String(), "mock-letter") {
			if calls.Load() != 1 || reveals.Load() != 1 {
				t.Fatal("unexpected call count")
			}
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("missing letter")
}
